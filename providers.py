"""Market data providers, caching, rate limiting, symbol mapping, and WebSocket updater."""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import logging
import os
import random
import re
import ssl
import threading
import time
from abc import ABC, abstractmethod
from collections import deque
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests

IST = ZoneInfo("Asia/Kolkata")

SCRIP_MASTER_URL = (
    "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
)
NSE_FNO_CSV_URL = "https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv"
NSE_EQUITY_CSV_URL = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
TV_INDIA_SCANNER_URL = "https://scanner.tradingview.com/india/scan"
LIQUID_MIN_MCAP_CR = 300.0
LIQUID_MIN_TURNOVER_CR = 1.0

# Verified against Angel One SmartAPI historical candle documentation.
ANGEL_INTERVAL_MAP: Dict[str, str] = {
    "15m": "FIFTEEN_MINUTE",
    "1h": "ONE_HOUR",
    "1d": "ONE_DAY",
}

ANGEL_MAX_DAYS_PER_REQUEST: Dict[str, int] = {
    "15m": 200,
    "1h": 400,
    "1d": 2000,
}

TIMEFRAME_MINUTES: Dict[str, int] = {
    "15m": 15,
    "1h": 60,
    "1d": 1440,
    "1w": 10080,
}

NON_STOCK_FNO_UNDERLYINGS = {
    "NIFTY",
    "BANKNIFTY",
    "FINNIFTY",
    "MIDCPNIFTY",
    "NIFTYNXT50",
    "NIFTYFPI",
    "INDIAVIX",
}

logger = logging.getLogger("screener.providers")

_RUNTIME_SECRETS: set[str] = set()
_SECRET_LOCK = threading.Lock()
_SCRIP_MASTER_MEM_CACHE: Dict[Tuple[str, dt.date], Dict[str, str]] = {}
_SCRIP_MASTER_LOCK = threading.Lock()


def register_secret(value: Optional[str]) -> None:
    """Register a runtime secret (JWT, feed token, API key, etc.) for automatic log redaction."""
    if value and len(value.strip()) >= 4:
        with _SECRET_LOCK:
            _RUNTIME_SECRETS.add(value.strip())


class SecretRedactionFilter(logging.Filter):
    """Logging filter masking API keys, JWTs, TOTP codes, PINs, Telegram tokens, and auth headers."""

    _BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9\-_\.=+/]+")
    _TELEGRAM_RE = re.compile(r"\bbot\d+:[A-Za-z0-9_-]{16,}\b")
    _TELEGRAM_URL_RE = re.compile(r"https?://api\.telegram\.org/bot[^\s\"'<>]+", re.IGNORECASE)
    _KV_RE = re.compile(
        r"""(?i)(['"]?(?:x-api-key|x-feed-token|x-client-code|api_key|apiKey|feed_token|feedToken|access_token|refresh_token|jwtToken|totp(?:_code|_secret)?|pin|mpin|consumer_key|consumer_secret|neo_fin_key|view_token|session_token|sid|mobilenumber|ucc|secret_access_key|access_key_id|chat_id|TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID|TELEGRAM_ADMIN_CHAT_ID)['"]?\s*[:=]\s*['"]?)([^'"\s,}]+)"""
    )
    _SENSITIVE_ENV_VARS = (
        "ANGEL_API_KEY",
        "ANGEL_CLIENT_CODE",
        "ANGEL_PIN",
        "ANGEL_TOTP_SECRET",
        "KOTAK_CONSUMER_KEY",
        "KOTAK_CONSUMER_SECRET",
        "KOTAK_MOBILE",
        "KOTAK_UCC",
        "KOTAK_MPIN",
        "KOTAK_TOTP_SECRET",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_CHAT_ID",
        "TELEGRAM_ADMIN_CHAT_ID",
    )

    @classmethod
    def redact_text(cls, text: str) -> str:
        if not text:
            return text
        out = cls._BEARER_RE.sub("Bearer [REDACTED]", text)
        out = cls._TELEGRAM_URL_RE.sub("https://api.telegram.org/bot[REDACTED]", out)
        out = cls._TELEGRAM_RE.sub("bot[REDACTED]", out)
        out = cls._KV_RE.sub(r"\1[REDACTED]", out)
        secrets_to_mask: List[str] = []
        for var in cls._SENSITIVE_ENV_VARS:
            v = os.environ.get(var, "").strip()
            if len(v) >= 4:
                secrets_to_mask.append(v)
        with _SECRET_LOCK:
            secrets_to_mask.extend(_RUNTIME_SECRETS)
        for sec in sorted(set(secrets_to_mask), key=len, reverse=True):
            if sec in out:
                out = out.replace(sec, "[REDACTED]")
        return out

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
        except Exception:
            rendered = str(record.msg)
        redacted = self.redact_text(rendered)
        if redacted != rendered:
            record.msg = redacted
            record.args = ()
        return True


def install_secret_redaction_filter() -> None:
    """Attach SecretRedactionFilter to root, screener, provider, and SmartAPI loggers."""
    flt = SecretRedactionFilter()
    for name in (
        None,
        "screener",
        "screener.providers",
        "screener.market_data",
        "SmartApi",
        "SmartConnect",
        "neo_api_client",
        "kotakneoapi",
        "websocket",
        "urllib3",
        "requests",
    ):
        target_logger = logging.getLogger(name)
        if not any(isinstance(f, SecretRedactionFilter) for f in target_logger.filters):
            target_logger.addFilter(flt)
        for handler in target_logger.handlers:
            if not any(isinstance(f, SecretRedactionFilter) for f in handler.filters):
                handler.addFilter(flt)


install_secret_redaction_filter()


def now_ist() -> dt.datetime:
    """Return the current timezone-aware datetime in IST."""
    return dt.datetime.now(IST)


def last_session_close(now: dt.datetime) -> dt.datetime:
    """Return the timestamp of the most recent completed NSE weekday close (15:35 IST)."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=IST)
    else:
        now = now.astimezone(IST)
    d = now.date()
    while d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    close = dt.datetime.combine(d, dt.time(15, 35), tzinfo=IST)
    if now < close:
        d -= dt.timedelta(days=1)
        while d.weekday() >= 5:
            d -= dt.timedelta(days=1)
        close = dt.datetime.combine(d, dt.time(15, 35), tzinfo=IST)
    return close


def _resp_ok(resp: Any) -> bool:
    """Handle both SmartAPI response spellings (`status` on success, `success` on errors)."""
    if not isinstance(resp, dict):
        return False
    if "status" in resp:
        return bool(resp.get("status"))
    return bool(resp.get("success", False))


def _resp_code(resp: Any) -> str:
    """Extract uppercased SmartAPI error code across `errorcode` / `errorCode` spellings."""
    if not isinstance(resp, dict):
        return ""
    raw = resp.get("errorcode")
    if raw in (None, ""):
        raw = resp.get("errorCode", "")
    return str(raw or "").strip().upper()


def _resp_message(resp: Any) -> str:
    """Extract SmartAPI response message safely."""
    if isinstance(resp, dict):
        return str(resp.get("message", "") or "")
    return str(resp or "")


def split_date_ranges(
    start_dt: dt.datetime,
    end_dt: dt.datetime,
    max_days: int,
) -> List[Tuple[dt.datetime, dt.datetime]]:
    """Split [start_dt, end_dt] into chunks each spanning at most ``max_days`` days."""
    if max_days <= 0:
        raise ValueError("max_days must be positive")
    if start_dt > end_dt:
        return []

    chunks: List[Tuple[dt.datetime, dt.datetime]] = []
    cursor = start_dt
    step = dt.timedelta(days=max_days)
    while cursor <= end_dt:
        chunk_end = min(cursor + step - dt.timedelta(minutes=1), end_dt)
        if chunk_end < cursor:
            chunk_end = end_dt
        chunks.append((cursor, chunk_end))
        if chunk_end >= end_dt:
            break
        cursor = chunk_end + dt.timedelta(minutes=1)
    return chunks


def normalize_ohlcv_df(df: pd.DataFrame, timeframe: str) -> pd.DataFrame:
    """Normalize OHLCV DataFrame columns and IST DatetimeIndex."""
    if df is None or df.empty:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])

    out = df.copy()
    if isinstance(out.columns, pd.MultiIndex):
        out.columns = out.columns.get_level_values(0)

    col_map = {str(c).strip().lower(): c for c in out.columns}
    required = ["open", "high", "low", "close", "volume"]
    missing = [c for c in required if c not in col_map]
    if missing:
        raise ValueError(f"Missing OHLCV columns: {missing}")

    out = out[[col_map[c] for c in required]].copy()
    out.columns = required

    idx = pd.to_datetime(out.index)
    if idx.tz is None:
        idx = idx.tz_localize(IST)
    else:
        idx = idx.tz_convert(IST)
    if timeframe in ("1d", "1w"):
        idx = idx.normalize()
    out.index = idx
    out.index.name = "timestamp"

    for c in required:
        out[c] = pd.to_numeric(out[c], errors="coerce")
    out = out.dropna(subset=["open", "high", "low", "close"])
    out["volume"] = out["volume"].fillna(0.0)
    out = out.sort_index()
    out = out[~out.index.duplicated(keep="last")]
    return out


def resample_daily_to_weekly(daily_df: Optional[pd.DataFrame]) -> pd.DataFrame:
    """Aggregate daily IST OHLCV candles into Monday-anchored weekly candles."""
    cols = ["open", "high", "low", "close", "volume"]
    if daily_df is None or daily_df.empty:
        return pd.DataFrame(columns=cols)
    work = daily_df.sort_index()
    idx = work.index
    if idx.tz is None:
        idx = idx.tz_localize(IST)
    else:
        idx = idx.tz_convert(IST)
    week_starts = idx.normalize() - pd.to_timedelta(idx.weekday, unit="D")
    grouped = work.groupby(week_starts, sort=True)
    weekly = pd.DataFrame(
        {
            "open": grouped["open"].first(),
            "high": grouped["high"].max(),
            "low": grouped["low"].min(),
            "close": grouped["close"].last(),
            "volume": grouped["volume"].sum(),
        }
    )
    weekly.index.name = "timestamp"
    return weekly.dropna(subset=["open", "high", "low", "close"])


def merge_candles(existing: Optional[pd.DataFrame], new_df: Optional[pd.DataFrame], timeframe: str) -> pd.DataFrame:
    """Merge cached candles with newly fetched candles, replacing overlapping/forming bars."""
    if existing is None or existing.empty:
        return normalize_ohlcv_df(new_df, timeframe) if new_df is not None else pd.DataFrame(
            columns=["open", "high", "low", "close", "volume"]
        )
    if new_df is None or new_df.empty:
        return normalize_ohlcv_df(existing, timeframe)

    left = normalize_ohlcv_df(existing, timeframe)
    right = normalize_ohlcv_df(new_df, timeframe)
    combined = pd.concat([left, right], axis=0)
    combined = combined.sort_index()
    combined = combined[~combined.index.duplicated(keep="last")]
    return combined


def _strip_in_progress_daily_bar(df: Optional[pd.DataFrame], now: dt.datetime) -> pd.DataFrame:
    """Exclude today's still-open daily candle so partial ONE_DAY bars are never persisted to cache."""
    if df is None or df.empty:
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
    now_local = now.astimezone(IST) if now.tzinfo is not None else now.replace(tzinfo=IST)
    close_dt = dt.datetime.combine(now_local.date(), dt.time(15, 35), tzinfo=IST)
    if now_local < close_dt:
        mask = df.index.date < now_local.date()
        return df.loc[mask].copy()
    return df


def sanitize_candles(
    df: Optional[pd.DataFrame],
    timeframe: str,
    special_session_dates: Optional[Iterable[dt.date]] = None,
) -> Tuple[pd.DataFrame, int]:
    """Drop out-of-hours rows (outside 09:15-15:29) and non-special weekend rows, returning (cleaned, dropped_count)."""
    if df is None or df.empty:
        return (
            pd.DataFrame(columns=["open", "high", "low", "close", "volume"]) if df is None else df,
            0,
        )
    idx = df.index
    if not isinstance(idx, pd.DatetimeIndex) or idx.tz is None:
        return df, 0

    special_set = set(special_session_dates or ())
    keep = np.ones(len(df), dtype=bool)

    if timeframe in ("15m", "1h"):
        minutes = idx.hour * 60 + idx.minute
        keep &= (minutes >= 9 * 60 + 15) & (minutes <= 15 * 60 + 29)

    # Identify weekend bars: keep only explicit special sessions or genuine multi-bar weekend trading sessions.
    weekdays = np.asarray(idx.weekday)
    is_weekend = weekdays >= 5
    if np.any(is_weekend):
        weekend_counts: Dict[dt.date, int] = {}
        for ts, ok_hours in zip(idx, keep):
            if ok_hours and ts.weekday() >= 5:
                weekend_counts[ts.date()] = weekend_counts.get(ts.date(), 0) + 1
        vols = pd.to_numeric(df["volume"], errors="coerce").fillna(0.0).to_numpy(dtype=float) if "volume" in df.columns else np.zeros(len(df))
        for i, (ts, wk) in enumerate(zip(idx, is_weekend)):
            if not wk:
                continue
            d = ts.date()
            if d in special_set:
                continue
            if timeframe in ("15m", "1h"):
                # Stray single weekend bar is dropped; multi-bar special Saturday/Sunday session (>=2 bars) is preserved.
                if weekend_counts.get(d, 0) < 2:
                    keep[i] = False
            else:
                # Daily weekend bar is kept only if it has positive volume (actual special trading day).
                if vols[i] <= 0:
                    keep[i] = False

    dropped = int(len(df) - int(np.sum(keep)))
    if dropped > 0:
        return df.loc[keep].copy(), dropped
    return df, 0


def validate_candles(
    df: pd.DataFrame,
    timeframe: str,
    check_intra_session_gaps: bool = True,
    recent_sessions_for_gap_check: int = 5,
    recent_bars_for_gap_check: Optional[int] = None,
    special_session_dates: Optional[Iterable[dt.date]] = None,
) -> Tuple[bool, str]:
    """Validate candle integrity after dropping out-of-hours/stray-weekend rows."""
    if df is None or df.empty:
        return False, "empty dataframe"

    if df.index.tz is None:
        return False, "timestamps missing timezone"

    cleaned, dropped = sanitize_candles(df, timeframe, special_session_dates=special_session_dates)
    if dropped > 0:
        logger.info("Dropped %d out-of-hours/non-session %s rows before validation", dropped, timeframe)

    if cleaned.empty:
        return False, "empty dataframe after filtering market hours"

    if not cleaned.index.is_monotonic_increasing:
        return False, "timestamps not sorted ascending"

    if cleaned.index.has_duplicates:
        return False, "duplicate timestamps present"

    for col in ("open", "high", "low", "close"):
        vals = cleaned[col].to_numpy(dtype=float)
        if not np.all(np.isfinite(vals)) or np.any(vals <= 0):
            return False, f"non-positive or non-finite values in {col}"

    if np.any(cleaned["high"].to_numpy(dtype=float) < cleaned["low"].to_numpy(dtype=float)):
        return False, "high < low"

    max_oc = np.maximum(cleaned["open"].to_numpy(dtype=float), cleaned["close"].to_numpy(dtype=float))
    min_oc = np.minimum(cleaned["open"].to_numpy(dtype=float), cleaned["close"].to_numpy(dtype=float))
    if np.any(cleaned["high"].to_numpy(dtype=float) + 1e-9 < max_oc):
        return False, "high < max(open, close)"
    if np.any(cleaned["low"].to_numpy(dtype=float) - 1e-9 > min_oc):
        return False, "low > min(open, close)"
    if np.any(cleaned["volume"].to_numpy(dtype=float) < 0):
        return False, "negative volume"

    idx = cleaned.index
    if timeframe == "15m":
        minutes = idx.hour * 60 + idx.minute
        valid_align = (idx.minute % 15 == 0) & (minutes >= 9 * 60 + 15) & (minutes <= 15 * 60 + 29)
        if not np.all(valid_align):
            bad = idx[~valid_align][:3].tolist()
            return False, f"misaligned 15m timestamps: {bad}"
        expected_step = dt.timedelta(minutes=15)
    elif timeframe == "1h":
        minutes = idx.hour * 60 + idx.minute
        valid_align = (idx.minute == 15) & (minutes >= 9 * 60 + 15) & (minutes <= 15 * 60 + 29)
        if not np.all(valid_align):
            bad = idx[~valid_align][:3].tolist()
            return False, f"misaligned 1h timestamps (expected :15): {bad}"
        expected_step = dt.timedelta(hours=1)
    else:
        expected_step = None

    if check_intra_session_gaps and expected_step is not None:
        dates = pd.Series(idx.date, index=idx)
        unique_dates = list(dict.fromkeys(dates.tolist()))
        check_dates = set(unique_dates[-recent_sessions_for_gap_check:]) if recent_sessions_for_gap_check > 0 else set()
        recent_cutoff_ts = (
            cleaned.index[-min(len(cleaned), recent_bars_for_gap_check)]
            if (recent_bars_for_gap_check is not None and recent_bars_for_gap_check > 0)
            else None
        )
        for day, group in cleaned.groupby(idx.date):
            if len(group) < 2:
                continue
            diffs = group.index.to_series().diff().dropna()
            bad_diffs = diffs[diffs != expected_step]
            if bad_diffs.empty:
                continue
            in_recent_sessions = day in check_dates
            in_recent_bars = recent_cutoff_ts is None or bool(bad_diffs.index[-1] >= recent_cutoff_ts)
            if in_recent_sessions and in_recent_bars:
                return False, f"intra-session gap on {day} ({bad_diffs.index[0].strftime('%H:%M')} delta={bad_diffs.iloc[0]})"
            logger.warning(
                "Older intra-session gap ignored for %s on %s (%s delta=%s)",
                timeframe,
                day,
                bad_diffs.index[0].strftime("%H:%M"),
                bad_diffs.iloc[0],
            )

    return True, "ok"


class RateLimiter:
    """Thread-safe global rate limiter enforcing min-delay, per-second, and per-minute limits."""

    def __init__(
        self,
        min_interval_sec: float = 0.40,
        max_per_second: int = 3,
        max_per_minute: int = 120,
        clock: Callable[[], float] = time.monotonic,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self.min_interval_sec = max(0.0, float(min_interval_sec))
        self.max_per_second = max(1, int(max_per_second))
        self.max_per_minute = max(1, int(max_per_minute))
        self._clock = clock
        self._sleep = sleeper
        self._lock = threading.Lock()
        self._sec_calls: deque[float] = deque()
        self._min_calls: deque[float] = deque()
        self._last_call: Optional[float] = None
        self.throttle_events: int = 0

    def acquire(self) -> float:
        """Block until a request slot is available. Returns total seconds waited."""
        waited = 0.0
        while True:
            sleep_for = 0.0
            with self._lock:
                now = self._clock()
                while self._sec_calls and now - self._sec_calls[0] >= 1.0:
                    self._sec_calls.popleft()
                while self._min_calls and now - self._min_calls[0] >= 60.0:
                    self._min_calls.popleft()

                if self._last_call is not None and self.min_interval_sec > 0:
                    since_last = now - self._last_call
                    if since_last < self.min_interval_sec:
                        sleep_for = max(sleep_for, self.min_interval_sec - since_last)

                if len(self._sec_calls) >= self.max_per_second:
                    sleep_for = max(sleep_for, 1.0 - (now - self._sec_calls[0]) + 0.005)

                if len(self._min_calls) >= self.max_per_minute:
                    sleep_for = max(sleep_for, 60.0 - (now - self._min_calls[0]) + 0.01)

                if sleep_for <= 0.0:
                    self._last_call = now
                    self._sec_calls.append(now)
                    self._min_calls.append(now)
                    return waited

                self.throttle_events += 1

            if sleep_for > 1.0:
                logger.info("Rate limiter throttling for %.2fs", sleep_for)
            self._sleep(sleep_for)
            waited += sleep_for


def _write_symbols_if_changed(output_path: Optional[Path], header_prefix: str, unique_syms: List[str]) -> None:
    """Write symbol list file only if symbols actually changed, avoiding timestamp-only git diffs."""
    if output_path is None:
        return
    if output_path.exists():
        try:
            existing = [
                ln.strip().upper()
                for ln in output_path.read_text(encoding="utf-8").splitlines()
                if ln.strip() and not ln.strip().startswith("#")
            ]
            if existing == unique_syms:
                return
        except OSError:
            pass
    output_path.parent.mkdir(parents=True, exist_ok=True)
    header = f"# {header_prefix} at {now_ist().strftime('%Y-%m-%d %H:%M:%S %Z')}\n"
    output_path.write_text(header + "\n".join(unique_syms) + "\n", encoding="utf-8")


def fetch_nse_fno_symbols(
    output_path: Optional[Path] = None,
    timeout: int = 20,
) -> List[str]:
    """Fetch current NSE F&O underlying equity symbols from NSE's published fo_mktlots.csv."""
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "text/csv,text/plain,*/*",
    }
    resp = requests.get(NSE_FNO_CSV_URL, headers=headers, timeout=timeout)
    resp.raise_for_status()

    rows = list(csv.reader(io.StringIO(resp.text)))
    if not rows:
        raise RuntimeError("NSE F&O CSV returned empty content")

    symbols: List[str] = []
    seen_stock_header = False
    for row in rows[1:]:
        if len(row) < 2:
            continue
        col0 = row[0].strip()
        sym = row[1].strip().upper()
        if not sym:
            continue
        if sym == "SYMBOL":
            seen_stock_header = True
            continue
        # Before the second header row, NSE lists index derivatives (NIFTY, BANKNIFTY, etc.)
        if not seen_stock_header and (sym in NON_STOCK_FNO_UNDERLYINGS or "NIFTY" in sym):
            continue
        if sym in NON_STOCK_FNO_UNDERLYINGS or col0.upper() == "DERIVATIVES ON INDIVIDUAL SECURITIES":
            continue
        symbols.append(sym)

    unique_syms = sorted(set(symbols))
    if not unique_syms:
        raise RuntimeError("Parsed zero equity symbols from NSE F&O CSV")

    _write_symbols_if_changed(
        output_path,
        f"NSE F&O equity symbols refreshed from {NSE_FNO_CSV_URL}",
        unique_syms,
    )

    return unique_syms


def _fetch_nse_equity_rows(timeout: int = 25) -> List[List[str]]:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "text/csv,text/plain,*/*",
    }
    resp = requests.get(NSE_EQUITY_CSV_URL, headers=headers, timeout=timeout)
    resp.raise_for_status()
    rows = list(csv.reader(io.StringIO(resp.text)))
    if len(rows) < 10:
        raise RuntimeError("NSE EQUITY_L.csv returned empty or unexpected content")
    return rows


def fetch_nse_all_equity_symbols(
    output_path: Optional[Path] = None,
    timeout: int = 25,
) -> List[str]:
    """Fetch all active NSE mainboard equity symbols (EQ + BE series) from NSE EQUITY_L.csv."""
    rows = _fetch_nse_equity_rows(timeout=timeout)
    symbols: List[str] = []
    for row in rows[1:]:
        if len(row) < 3:
            continue
        sym = row[0].strip().upper()
        series = row[2].strip().upper()
        if sym and series in {"EQ", "BE"}:
            symbols.append(sym)
    unique_syms = sorted(set(symbols))
    if not unique_syms:
        raise RuntimeError("Parsed zero EQ/BE symbols from NSE EQUITY_L.csv")
    _write_symbols_if_changed(
        output_path,
        f"All NSE EQ/BE equity symbols refreshed from {NSE_EQUITY_CSV_URL}",
        unique_syms,
    )
    return unique_syms


def fetch_nse_liquid_mcap_symbols(
    output_path: Optional[Path] = None,
    min_mcap_cr: float = LIQUID_MIN_MCAP_CR,
    min_turnover_cr: float = LIQUID_MIN_TURNOVER_CR,
    timeout: int = 25,
) -> List[str]:
    """
    Fetch active NSE EQ/BE equities with Market Cap > min_mcap_cr (Rs Cr)
    and 30-day average daily turnover >= min_turnover_cr (Rs Cr).
    """
    eq_rows = _fetch_nse_equity_rows(timeout=timeout)
    eq_be = {
        row[0].strip().upper()
        for row in eq_rows[1:]
        if len(row) >= 3 and row[0].strip() and row[2].strip().upper() in {"EQ", "BE"}
    }
    if not eq_be:
        raise RuntimeError("Parsed zero EQ/BE symbols from NSE EQUITY_L.csv")

    min_mcap_inr = float(min_mcap_cr) * 1e7  # 1 Cr = 10^7 INR
    min_turnover_inr = float(min_turnover_cr) * 1e7
    payload = {
        "filter": [
            {"left": "exchange", "operation": "equal", "right": "NSE"},
            {"left": "type", "operation": "equal", "right": "stock"},
            {"left": "market_cap_basic", "operation": "greater", "right": min_mcap_inr},
        ],
        "columns": ["name", "close", "market_cap_basic", "average_volume_30d_calc"],
        "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
        "range": [0, 3500],
    }
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
    }
    resp = requests.post(TV_INDIA_SCANNER_URL, json=payload, headers=headers, timeout=timeout)
    resp.raise_for_status()
    rows = (resp.json() or {}).get("data") or []

    liquid: List[str] = []
    for item in rows:
        vals = item.get("d") if isinstance(item, dict) else None
        if not isinstance(vals, (list, tuple)) or len(vals) < 4:
            continue
        sym = str(vals[0] or "").strip().upper()
        if sym not in eq_be:
            continue
        try:
            close_p = float(vals[1] or 0.0)
            mcap_inr = float(vals[2] or 0.0)
            avg_vol = float(vals[3] or 0.0)
        except (TypeError, ValueError):
            continue
        if mcap_inr <= min_mcap_inr:
            continue
        if min_turnover_inr > 0 and (close_p * avg_vol) < min_turnover_inr:
            continue
        liquid.append(sym)

    unique_syms = sorted(set(liquid))
    if not unique_syms:
        raise RuntimeError("Parsed zero liquid NSE equities for MCap filter")

    _write_symbols_if_changed(
        output_path,
        f"Liquid NSE EQ/BE symbols (MCap > Rs {min_mcap_cr:.0f} Cr, 30d avg turnover >= Rs {min_turnover_cr:.1f} Cr) refreshed",
        unique_syms,
    )
    return unique_syms


def fetch_nse_young_ipo_symbols(
    output_path: Optional[Path] = None,
    max_age_days: int = 365,
    timeout: int = 25,
    meta_path: Optional[Path] = None,
) -> List[str]:
    """Fetch NSE EQ equities listed within the last ``max_age_days`` days (Young IPOs).

    When ``meta_path`` is provided (or ``output_path`` is provided without overriding
    ``meta_path``), also persists a JSON mapping of symbol -> ISO listing date from
    NSE ``EQUITY_L.csv`` so downstream tools like IPO Base Setup can show exact ages.
    """
    rows = _fetch_nse_equity_rows(timeout=timeout)
    today = now_ist().date()
    cutoff = today - dt.timedelta(days=max_age_days)
    young: List[str] = []
    listing_dates: Dict[str, str] = {}
    for row in rows[1:]:
        if len(row) < 4:
            continue
        sym = row[0].strip().upper()
        series = row[2].strip().upper()
        listed_raw = row[3].strip()
        if not sym or series != "EQ" or not listed_raw:
            continue
        try:
            listed_dt = dt.datetime.strptime(listed_raw, "%d-%b-%Y").date()
        except Exception:
            continue
        # M-16: Enforce upper date bound so future-dated listings are excluded
        if cutoff <= listed_dt <= today:
            young.append(sym)
            listing_dates[sym] = listed_dt.isoformat()
    unique_syms = sorted(set(young))
    if not unique_syms:
        raise RuntimeError("Parsed zero Young IPO symbols from NSE EQUITY_L.csv")
    _write_symbols_if_changed(
        output_path,
        f"Young IPO NSE EQ symbols (listed last {max_age_days}d) refreshed from {NSE_EQUITY_CSV_URL}",
        unique_syms,
    )
    resolved_meta = meta_path
    if resolved_meta is None and output_path is not None:
        resolved_meta = Path(output_path).with_name("young_ipo_meta.json")
    if resolved_meta is not None:
        try:
            resolved_meta = Path(resolved_meta)
            resolved_meta.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "source": NSE_EQUITY_CSV_URL,
                "max_age_days": max_age_days,
                "updated_at_ist": now_ist().strftime("%Y-%m-%d %H:%M:%S IST"),
                "listing_dates": {s: listing_dates[s] for s in unique_syms if s in listing_dates},
            }
            resolved_meta.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
        except Exception as exc:
            logger.warning("Could not write Young IPO metadata to %s: %s", resolved_meta, exc)
    return unique_syms


def format_yf_ticker(symbol: str) -> str:
    """Format Yahoo Finance ticker while preserving explicit .NS / .BO suffixes and ^ indices."""
    clean = symbol.strip().upper()
    if clean.startswith("^") or "." in clean:
        return clean
    return f"{clean}.NS"


def load_or_refresh_scrip_master(
    cache_dir: Path,
    refresh: bool = False,
    timeout: int = 60,
) -> Dict[str, str]:
    """Download/cache OpenAPIScripMaster.json daily (plus in-memory date cache) and map NSE equity symbol -> token."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    master_path = cache_dir / "scrip_master.json"
    today = now_ist().date()
    mem_key = (str(cache_dir.resolve()), today)

    if not refresh:
        with _SCRIP_MASTER_LOCK:
            cached_mem = _SCRIP_MASTER_MEM_CACHE.get(mem_key)
            if cached_mem is not None:
                return dict(cached_mem)

    need_download = refresh or not master_path.exists()
    if not need_download:
        mtime = dt.datetime.fromtimestamp(master_path.stat().st_mtime, tz=IST).date()
        if mtime < today:
            need_download = True

    if need_download:
        logger.info("Downloading Angel One ScripMaster JSON...")
        resp = requests.get(SCRIP_MASTER_URL, timeout=timeout)
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, list) or len(data) < 100:
            raise RuntimeError("Unexpected ScripMaster payload")
        tmp_path = master_path.with_suffix(".tmp")
        tmp_path.write_text(resp.text, encoding="utf-8")
        tmp_path.replace(master_path)
    else:
        data = json.loads(master_path.read_text(encoding="utf-8"))

    mapping: Dict[str, str] = {}
    for row in data:
        if row.get("exch_seg") != "NSE":
            continue
        sym = str(row.get("symbol", "")).strip().upper()
        tok = str(row.get("token", "")).strip()
        if not sym or not tok:
            continue
        if sym.endswith("-EQ"):
            base = sym[:-3]
            mapping[base] = tok
            mapping[sym] = tok

    with _SCRIP_MASTER_LOCK:
        # Evict previous dates so memory stays bounded to current session date
        stale_keys = [k for k in _SCRIP_MASTER_MEM_CACHE if k[1] != today]
        for k in stale_keys:
            del _SCRIP_MASTER_MEM_CACHE[k]
        _SCRIP_MASTER_MEM_CACHE[mem_key] = dict(mapping)
    return mapping


class CandleDiskCache:
    """Per-provider, per-symbol, per-timeframe disk cache using parquet with CSV fallback."""

    def __init__(self, cache_dir: Path, fmt: str = "parquet") -> None:
        self.cache_dir = cache_dir
        self.fmt = fmt
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._meta_lock = threading.Lock()
        self._history_starts_path = self.cache_dir / "history_starts.json"
        self._empty_cooldowns_path = self.cache_dir / "empty_cooldowns.json"

    def _history_key(self, symbol: str, timeframe: str) -> str:
        return f"{symbol.strip().upper()}:{timeframe}"

    def _read_history_starts(self) -> Dict[str, str]:
        if not self._history_starts_path.exists():
            return {}
        try:
            data = json.loads(self._history_starts_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def get_history_start(self, symbol: str, timeframe: str) -> Optional[dt.datetime]:
        """Return persisted earliest available bar timestamp when full lookback did not exist."""
        with self._meta_lock:
            raw = self._read_history_starts().get(self._history_key(symbol, timeframe))
        if not raw:
            return None
        try:
            parsed = dt.datetime.fromisoformat(raw)
            return parsed.astimezone(IST) if parsed.tzinfo is not None else parsed.replace(tzinfo=IST)
        except Exception:
            return None

    def set_history_start(self, symbol: str, timeframe: str, first_ts: dt.datetime) -> None:
        """Persist earliest available bar timestamp for newly listed/limited-history symbols."""
        ts = first_ts.astimezone(IST) if first_ts.tzinfo is not None else first_ts.replace(tzinfo=IST)
        key = self._history_key(symbol, timeframe)
        with self._meta_lock:
            data = self._read_history_starts()
            data[key] = ts.isoformat()
            tmp = self._history_starts_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
            tmp.replace(self._history_starts_path)

    def _read_empty_cooldowns(self) -> Dict[str, str]:
        if not self._empty_cooldowns_path.exists():
            return {}
        try:
            data = json.loads(self._empty_cooldowns_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    # M-21: Reduce empty-fetch cooldown from 12h to 2h so transient Yahoo blips recover same-day
    def is_empty_cooled_down(self, symbol: str, timeframe: str, now: dt.datetime, hours: int = 2) -> bool:
        """Return True if a ticker previously returned no data within the cooldown window."""
        with self._meta_lock:
            raw = self._read_empty_cooldowns().get(self._history_key(symbol, timeframe))
        if not raw:
            return False
        try:
            ts = dt.datetime.fromisoformat(raw)
            ts = ts.astimezone(IST) if ts.tzinfo is not None else ts.replace(tzinfo=IST)
            return (now - ts).total_seconds() < hours * 3600
        except Exception:
            return False

    def mark_empty_checked(self, pairs: Iterable[Tuple[str, str]], now: dt.datetime) -> None:
        """Persist cooldown timestamps for bulk-scan tickers that returned no bars."""
        pair_list = list(pairs)
        if not pair_list:
            return
        iso = now.isoformat()
        with self._meta_lock:
            data = self._read_empty_cooldowns()
            for sym, tf in pair_list:
                data[self._history_key(sym, tf)] = iso
            tmp = self._empty_cooldowns_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
            tmp.replace(self._empty_cooldowns_path)

    def _path_for(self, symbol: str, timeframe: str) -> Path:
        safe = symbol.replace("/", "_").replace(":", "_")
        ext = "parquet" if self.fmt == "parquet" else "csv"
        return self.cache_dir / f"{safe}_{timeframe}.{ext}"

    def mtime(self, symbol: str, timeframe: str) -> Optional[dt.datetime]:
        safe = symbol.replace("/", "_").replace(":", "_")
        for path in (self._path_for(symbol, timeframe), self.cache_dir / f"{safe}_{timeframe}.csv"):
            if path.exists():
                return dt.datetime.fromtimestamp(path.stat().st_mtime, tz=IST)
        return None

    def load(self, symbol: str, timeframe: str) -> Optional[pd.DataFrame]:
        path = self._path_for(symbol, timeframe)
        safe = symbol.replace("/", "_").replace(":", "_")
        csv_path = self.cache_dir / f"{safe}_{timeframe}.csv"
        if path.exists() and self.fmt == "parquet":
            try:
                df = pd.read_parquet(path)
                return normalize_ohlcv_df(df, timeframe)
            except Exception as exc:
                logger.warning("Failed reading parquet cache %s: %s", path, exc)
        if csv_path.exists():
            try:
                df = pd.read_csv(csv_path, index_col=0, parse_dates=True)
                return normalize_ohlcv_df(df, timeframe)
            except Exception as exc:
                logger.warning("Failed reading csv cache %s: %s", csv_path, exc)
        return None

    def save(self, symbol: str, timeframe: str, df: pd.DataFrame, mtime: Optional[dt.datetime] = None) -> None:
        if df is None or df.empty:
            return
        norm = normalize_ohlcv_df(df, timeframe)
        path = self._path_for(symbol, timeframe)
        written_path: Optional[Path] = None
        if self.fmt == "parquet":
            try:
                norm.to_parquet(path)
                written_path = path
            except Exception as exc:
                logger.warning("Parquet save failed (%s), falling back to CSV", exc)
        if written_path is None:
            safe = symbol.replace("/", "_").replace(":", "_")
            csv_path = self.cache_dir / f"{safe}_{timeframe}.csv"
            norm.to_csv(csv_path)
            written_path = csv_path
        if mtime is not None and written_path is not None and written_path.exists():
            ts = (mtime.astimezone(IST) if mtime.tzinfo is not None else mtime.replace(tzinfo=IST)).timestamp()
            os.utime(written_path, (ts, ts))


class MarketDataProvider(ABC):
    """Abstract provider interface for NSE OHLCV market data."""

    name: str = "base"

    @abstractmethod
    def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
        """Initialize provider and map symbols. Returns (valid_symbols, unmapped_symbols)."""

    @abstractmethod
    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> pd.DataFrame:
        """Fetch normalized, validated OHLCV DataFrame in IST."""

    def prefetch_scan(
        self,
        symbols: List[str],
        timeframes: List[str],
        lookback_by_tf: Dict[str, int],
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> None:
        """Optional batch prefetch hook before per-symbol scan evaluation."""
        return None

    def get_scan_stats(self) -> Dict[str, int]:
        """Return REST/throttle counters for diagnostics."""
        return {"rest_calls": 0, "throttle_events": 0}

    def reset_scan_stats(self) -> None:
        """Reset per-scan counters."""
        return None


class TickAggregator:
    """Thread-safe tick aggregator building 15m/1h/1d bars using cumulative-day-volume deltas."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._bars: Dict[Tuple[str, str], Dict[pd.Timestamp, Dict[str, float]]] = {}
        self._last_day_vol: Dict[str, Tuple[dt.date, float]] = {}

    @staticmethod
    def _bar_timestamp(ts: dt.datetime, timeframe: str) -> Optional[pd.Timestamp]:
        ts_ist = ts.astimezone(IST) if ts.tzinfo is not None else ts.replace(tzinfo=IST)
        if timeframe == "1d":
            return pd.Timestamp(ts_ist.date(), tz=IST)
        minute_of_day = ts_ist.hour * 60 + ts_ist.minute
        if minute_of_day < 9 * 60 + 15 or minute_of_day > 15 * 60 + 29:
            return None
        step = 15 if timeframe == "15m" else 60
        offset = ((minute_of_day - (9 * 60 + 15)) // step) * step
        bar_min = 9 * 60 + 15 + offset
        return pd.Timestamp(dt.datetime.combine(ts_ist.date(), dt.time(bar_min // 60, bar_min % 60)), tz=IST)

    def on_tick(self, symbol: str, tick: dict) -> None:
        ltp = float(tick.get("ltp") or 0.0)
        if ltp <= 0:
            return
        raw_ts = tick.get("ts") or now_ist()
        ts = raw_ts.astimezone(IST) if raw_ts.tzinfo is not None else raw_ts.replace(tzinfo=IST)
        cum_vol = float(tick.get("volume") or 0.0)
        fallback_qty = max(0.0, float(tick.get("last_qty") or 0.0))

        with self._lock:
            prev = self._last_day_vol.get(symbol)
            if prev is None or prev[0] != ts.date() or cum_vol < prev[1]:
                # First tick of session or counter reset establishes baseline only (H-08)
                delta_vol = 0.0 if cum_vol > 0 else fallback_qty
            else:
                delta_vol = max(0.0, cum_vol - prev[1])
            self._last_day_vol[symbol] = (ts.date(), cum_vol)

            for tf in ("15m", "1h"):
                bar_ts = self._bar_timestamp(ts, tf)
                if bar_ts is None:
                    continue
                bucket = self._bars.setdefault((symbol, tf), {})
                existing = bucket.get(bar_ts)
                if existing is None:
                    bucket[bar_ts] = {
                        "open": ltp,
                        "high": ltp,
                        "low": ltp,
                        "close": ltp,
                        "volume": delta_vol,
                    }
                    # Keep at most recent 16 bars in memory per symbol/timeframe
                    if len(bucket) > 16:
                        oldest = sorted(bucket.keys())[:-16]
                        for k in oldest:
                            del bucket[k]
                else:
                    existing["high"] = max(existing["high"], ltp)
                    existing["low"] = min(existing["low"], ltp)
                    existing["close"] = ltp
                    existing["volume"] += delta_vol

            # Daily bar uses session open/high/low and cumulative daily volume when available
            d_ts = pd.Timestamp(ts.date(), tz=IST)
            d_bucket = self._bars.setdefault((symbol, "1d"), {})
            d_existing = d_bucket.get(d_ts)
            t_open = float(tick.get("open") or ltp)
            t_high = max(float(tick.get("high") or ltp), ltp)
            t_low = min(float(tick.get("low") or ltp), ltp)
            if d_existing is None:
                d_bucket[d_ts] = {
                    "open": t_open,
                    "high": t_high,
                    "low": t_low,
                    "close": ltp,
                    "volume": cum_vol if cum_vol > 0 else delta_vol,
                }
            else:
                d_existing["high"] = max(d_existing["high"], t_high, ltp)
                d_existing["low"] = min(d_existing["low"], t_low, ltp)
                d_existing["close"] = ltp
                d_existing["volume"] = cum_vol if cum_vol > 0 else (d_existing["volume"] + delta_vol)

    def merge_into_df(self, symbol: str, timeframe: str, df: pd.DataFrame, now: dt.datetime) -> pd.DataFrame:
        """Overlay in-memory aggregated bar(s) onto REST DataFrame without mutating disk cache."""
        with self._lock:
            bars_map = dict(self._bars.get((symbol, timeframe), {}))
        if not bars_map:
            return df

        out = df.copy() if df is not None and not df.empty else pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
        current_bar_ts = self._bar_timestamp(now, timeframe)

        for bar_ts in sorted(bars_map.keys()):
            b = bars_map[bar_ts]
            if timeframe == "1d":
                if bar_ts in out.index:
                    out.loc[bar_ts, "high"] = max(float(out.loc[bar_ts, "high"]), b["high"])
                    out.loc[bar_ts, "low"] = min(float(out.loc[bar_ts, "low"]), b["low"])
                    out.loc[bar_ts, "close"] = b["close"]
                    if b["volume"] > 0:
                        out.loc[bar_ts, "volume"] = max(float(out.loc[bar_ts, "volume"]), b["volume"])
                else:
                    row = pd.DataFrame([b], index=pd.DatetimeIndex([bar_ts], name="timestamp"))
                    out = pd.concat([out, row])
            else:
                # Completed historical bars already seeded by REST take precedence; only update forming/unseeded bars
                if bar_ts in out.index:
                    if current_bar_ts is not None and bar_ts >= current_bar_ts:
                        out.loc[bar_ts, "high"] = max(float(out.loc[bar_ts, "high"]), b["high"])
                        out.loc[bar_ts, "low"] = min(float(out.loc[bar_ts, "low"]), b["low"])
                        out.loc[bar_ts, "close"] = b["close"]
                        out.loc[bar_ts, "volume"] = max(float(out.loc[bar_ts, "volume"]), b["volume"])
                elif current_bar_ts is None or bar_ts <= current_bar_ts:
                    row = pd.DataFrame([b], index=pd.DatetimeIndex([bar_ts], name="timestamp"))
                    out = pd.concat([out, row])

        return normalize_ohlcv_df(out, timeframe)


class _VerifiedSmartWebSocketV2:
    """Wrapper around SmartWebSocketV2 enforcing TLS certificate verification and tick capture."""

    def __init__(
        self,
        auth_token: str,
        api_key: str,
        client_code: str,
        feed_token: str,
        token_to_symbol: Dict[str, str],
        on_tick: Callable[[str, dict], None],
    ) -> None:
        from SmartApi.smartWebSocketV2 import SmartWebSocketV2

        class VerifiedWS(SmartWebSocketV2):
            def connect(inner_self) -> None:  # noqa: N805
                import websocket

                headers = {
                    "Authorization": inner_self.auth_token,
                    "x-api-key": inner_self.api_key,
                    "x-client-code": inner_self.client_code,
                    "x-feed-token": inner_self.feed_token,
                }
                inner_self.wsapp = websocket.WebSocketApp(
                    inner_self.ROOT_URI,
                    header=headers,
                    on_open=inner_self._on_open,
                    on_error=inner_self._on_error,
                    on_close=inner_self._on_close,
                    on_data=inner_self._on_data,
                    on_ping=inner_self._on_ping,
                    on_pong=inner_self._on_pong,
                )
                # Enforce TLS certificate verification explicitly (unlike upstream SDK default).
                inner_self.wsapp.run_forever(
                    sslopt={"cert_reqs": ssl.CERT_REQUIRED},
                    ping_interval=inner_self.HEART_BEAT_INTERVAL,
                )

        self.token_to_symbol = token_to_symbol
        self.on_tick = on_tick
        self.ws = VerifiedWS(auth_token, api_key, client_code, feed_token, max_retry_attempt=3)
        self._thread: Optional[threading.Thread] = None
        self.connected = threading.Event()

        def _on_open(wsapp: Any) -> None:
            tokens = list(self.token_to_symbol.keys())
            if tokens:
                self.ws.subscribe("tightcoil1", self.ws.QUOTE, [{"exchangeType": self.ws.NSE_CM, "tokens": tokens}])
            self.connected.set()

        def _on_data(wsapp: Any, data: dict) -> None:
            tok = str(data.get("token", "")).strip()
            sym = self.token_to_symbol.get(tok)
            if not sym:
                return
            ltp_raw = data.get("last_traded_price")
            if ltp_raw is None:
                return
            # M-17: Prefer exchange_timestamp (ms epoch) when present; fall back to receipt time
            ex_ts_raw = data.get("exchange_timestamp")
            tick_ts = None
            ts_source = "receipt"
            if ex_ts_raw is not None:
                try:
                    ex_ms = float(ex_ts_raw)
                    if ex_ms > 0:
                        tick_ts = dt.datetime.fromtimestamp(ex_ms / 1000.0, tz=dt.timezone.utc).astimezone(IST)
                        ts_source = "exchange"
                except (TypeError, ValueError, OSError):
                    tick_ts = None
            if tick_ts is None:
                tick_ts = now_ist()
            tick = {
                "ltp": float(ltp_raw) / 100.0,
                "open": float(data.get("open_price_of_the_day", ltp_raw)) / 100.0,
                "high": float(data.get("high_price_of_the_day", ltp_raw)) / 100.0,
                "low": float(data.get("low_price_of_the_day", ltp_raw)) / 100.0,
                "volume": float(data.get("volume_trade_for_the_day", 0.0)),
                "last_qty": float(data.get("last_traded_quantity", 0.0)),
                "ts": tick_ts,
                "ts_source": ts_source,
            }
            self.on_tick(sym, tick)

        def _on_error(*args: Any) -> None:
            logger.warning("WebSocket error: %s", args)

        def _on_close(wsapp: Any) -> None:
            self.connected.clear()

        self.ws.on_open = _on_open
        self.ws.on_data = _on_data
        self.ws.on_error = _on_error
        self.ws.on_close = _on_close

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self.ws.connect, daemon=True, name="smartapi-ws")
        self._thread.start()
        self.connected.wait(timeout=10)

    def stop(self) -> None:
        try:
            self.ws.close_connection()
        except Exception:
            pass


def _totp_now(secret: str) -> str:
    """Return current 6-digit TOTP code via pyotp, with RFC 6238 stdlib fallback."""
    try:
        import pyotp

        return pyotp.TOTP(secret).now()
    except ImportError:
        import base64
        import hashlib
        import hmac
        import struct

        padded = secret.strip().upper().replace(" ", "")
        padded += "=" * (-len(padded) % 8)
        key = base64.b32decode(padded, casefold=True)
        counter = int(time.time() // 30)
        digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
        offset = digest[-1] & 0x0F
        code = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
        return f"{code:06d}"


class AngelOneProvider(MarketDataProvider):
    """Angel One SmartAPI market data provider with throttling, retries, and disk cache."""

    name = "angelone"

    def __init__(
        self,
        cache_dir: Path,
        rate_limiter: Optional[RateLimiter] = None,
        max_retries: int = 4,
        retry_base_delay: float = 1.5,
        cache_format: str = "parquet",
        client_factory: Optional[Callable[[str], Any]] = None,
        use_websocket: bool = False,
        bar_boundary_delay_seconds: int = 5,
    ) -> None:
        self.cache_dir = cache_dir / "angelone"
        self.cache = CandleDiskCache(self.cache_dir, fmt=cache_format)
        self.rate_limiter = rate_limiter or RateLimiter()
        self.max_retries = max_retries
        self.retry_base_delay = retry_base_delay
        self._client_factory = client_factory
        self.use_websocket = use_websocket
        self.bar_boundary_delay_seconds = max(0, int(bar_boundary_delay_seconds))

        self._client: Any = None
        self._login_date: Optional[dt.date] = None
        self._jwt_token: Optional[str] = None
        self._feed_token: Optional[str] = None
        self._api_key: Optional[str] = None
        self._client_code: Optional[str] = None

        self.symbol_tokens: Dict[str, str] = {}
        self.unmapped_symbols: List[str] = []
        self._daily_fetched_date: Optional[dt.date] = None
        self._latest_intraday: Dict[str, pd.DataFrame] = {}
        self._tick_aggregator = TickAggregator()
        self._ws_ticks: Dict[str, dict] = {}
        self._ws_lock = threading.Lock()
        self._ws_updater: Optional[_VerifiedSmartWebSocketV2] = None
        self._batch_ohlc_quotes: Dict[str, Tuple[dt.date, dict]] = {}
        self._rest_calls: int = 0
        self._throttle_events_base: int = 0
        self._stats_lock = threading.Lock()

    def _load_credentials(self) -> Tuple[str, str, str, str]:
        api_key = os.environ.get("ANGEL_API_KEY", "").strip()
        client_code = os.environ.get("ANGEL_CLIENT_CODE", "").strip()
        pin = os.environ.get("ANGEL_PIN", "").strip()
        totp_secret = os.environ.get("ANGEL_TOTP_SECRET", "").strip()
        missing = [
            name
            for name, val in [
                ("ANGEL_API_KEY", api_key),
                ("ANGEL_CLIENT_CODE", client_code),
                ("ANGEL_PIN", pin),
                ("ANGEL_TOTP_SECRET", totp_secret),
            ]
            if not val
        ]
        if missing:
            raise RuntimeError(
                f"Missing Angel One credentials in environment variables: {', '.join(missing)}"
            )
        return api_key, client_code, pin, totp_secret

    def login(self, force: bool = False) -> None:
        today = now_ist().date()
        if not force and self._client is not None and self._login_date == today:
            return

        api_key, client_code, pin, totp_secret = self._load_credentials()
        register_secret(api_key)
        register_secret(pin)
        register_secret(totp_secret)
        totp_code = _totp_now(totp_secret)
        register_secret(totp_code)
        if self._client_factory is not None:
            client = self._client_factory(api_key)
        else:
            from SmartApi import SmartConnect

            client = SmartConnect(api_key=api_key, disable_ssl=False)
        resp = client.generateSession(client_code, pin, totp_code)
        if not _resp_ok(resp):
            msg = _resp_message(resp)
            raise RuntimeError(f"Angel One login failed: {msg}")

        data = resp.get("data") or {}
        raw_jwt = str(data.get("jwtToken", ""))
        if raw_jwt.startswith("Bearer "):
            raw_jwt = raw_jwt[len("Bearer "):]
        self._client = client
        self._jwt_token = raw_jwt or getattr(client, "access_token", None)
        self._feed_token = data.get("feedToken") or getattr(client, "feed_token", None)
        register_secret(self._jwt_token)
        register_secret(self._feed_token)
        self._api_key = api_key
        self._client_code = client_code
        self._login_date = today
        install_secret_redaction_filter()
        logger.info("Authenticated with Angel One SmartAPI for %s", today.isoformat())

    def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
        self.login()
        master = load_or_refresh_scrip_master(self.cache_dir.parent, refresh=refresh_cache)
        valid: List[str] = []
        unmapped: List[str] = []
        for sym in symbols:
            clean = sym.strip().upper()
            tok = master.get(clean) or master.get(f"{clean}-EQ")
            if tok:
                self.symbol_tokens[clean] = tok
                valid.append(clean)
            else:
                unmapped.append(clean)
        self.unmapped_symbols = unmapped
        if unmapped:
            print(f"[AngelOne] Unmapped symbols ({len(unmapped)}): {', '.join(unmapped)}")

        if self.use_websocket and valid and self._jwt_token and self._feed_token:
            self._start_websocket(valid)

        return valid, unmapped

    def _start_websocket(self, symbols: List[str]) -> None:
        if self._ws_updater is not None:
            return
        tok_to_sym = {self.symbol_tokens[s]: s for s in symbols if s in self.symbol_tokens}
        if not tok_to_sym:
            return

        def on_tick(sym: str, tick: dict) -> None:
            with self._ws_lock:
                self._ws_ticks[sym] = tick
            self._tick_aggregator.on_tick(sym, tick)

        try:
            updater = _VerifiedSmartWebSocketV2(
                auth_token=self._jwt_token or "",
                api_key=self._api_key or "",
                client_code=self._client_code or "",
                feed_token=self._feed_token or "",
                token_to_symbol=tok_to_sym,
                on_tick=on_tick,
            )
            updater.start()
            self._ws_updater = updater
            logger.info("SmartWebSocketV2 started for %d symbols", len(tok_to_sym))
        except Exception as exc:
            logger.warning("Failed starting SmartWebSocketV2 (continuing with REST): %s", exc)

    def stop(self) -> None:
        if self._ws_updater is not None:
            self._ws_updater.stop()
            self._ws_updater = None

    @staticmethod
    def _is_token_error(resp: Any, exc: Optional[Exception] = None) -> bool:
        if exc is not None:
            txt = str(exc).lower()
            if "ag8001" in txt or "invalid token" in txt or "tokenexception" in txt:
                return True
        if isinstance(resp, dict):
            code = _resp_code(resp)
            msg = _resp_message(resp).lower()
            if code == "AG8001" or "invalid token" in msg:
                return True
        return False

    @staticmethod
    def _is_rate_limit_error(resp: Any, exc: Optional[Exception] = None) -> bool:
        rate_msgs = (
            "exceeding access rate",
            "access denied because of exceeding access rate",
            "too many requests",
            "rate limit exceeded",
            "403 forbidden",
            "429 too many requests",
            "http 403",
            "http 429",
            "status 403",
            "status 429",
            "status code 403",
            "status code 429",
        )
        if exc is not None:
            status_code = getattr(exc, "status_code", None)
            if status_code is None and getattr(exc, "response", None) is not None:
                status_code = getattr(exc.response, "status_code", None)
            if status_code in (403, 429):
                return True
            txt = str(exc).lower()
            if "ab1010" in txt or any(m in txt for m in rate_msgs):
                return True
        if isinstance(resp, dict):
            if resp.get("http_status") in (403, 429) or resp.get("status_code") in (403, 429):
                return True
            code = _resp_code(resp)
            msg = _resp_message(resp).lower()
            if code == "AB1010" or any(m in msg for m in rate_msgs):
                return True
        return False

    def _call_get_candle_data(self, params: Dict[str, Any]) -> List[list]:
        """Call getCandleData with daily session check, AG8001 re-login, and backoff retries."""
        self.login()
        relogged = False

        for attempt in range(self.max_retries + 1):
            self.rate_limiter.acquire()
            with self._stats_lock:
                self._rest_calls += 1
            resp = None
            exc_caught: Optional[Exception] = None
            try:
                resp = self._client.getCandleData(params)
            except Exception as exc:
                exc_caught = exc

            if self._is_token_error(resp, exc_caught) and not relogged:
                logger.warning("Received AG8001 / token error; re-logging into Angel One SmartAPI...")
                self.login(force=True)
                relogged = True
                continue

            if self._is_rate_limit_error(resp, exc_caught):
                if attempt >= self.max_retries:
                    err_msg = _resp_message(resp) if isinstance(resp, dict) else str(exc_caught)
                    raise RuntimeError(f"Rate limit persisted after {self.max_retries} retries: {err_msg}")
                delay = self.retry_base_delay * (2 ** attempt) + random.uniform(0.1, 0.5)
                logger.warning(
                    "Angel One rate limit hit (attempt %d/%d); backing off %.2fs",
                    attempt + 1,
                    self.max_retries,
                    delay,
                )
                time.sleep(delay)
                continue

            if exc_caught is not None:
                if attempt >= self.max_retries:
                    raise exc_caught
                delay = self.retry_base_delay * (2 ** attempt)
                logger.warning("Transient SmartAPI exception (%s); retrying in %.2fs", exc_caught, delay)
                time.sleep(delay)
                continue

            if _resp_ok(resp):
                return resp.get("data") or []

            msg = _resp_message(resp)
            code = _resp_code(resp)
            # Empty candle range can return status=True data=[] or status=False "Something Went Wrong" on transient glitches.
            if attempt < self.max_retries and code in {"AB1004", "AB2001", ""}:
                delay = self.retry_base_delay * (2 ** attempt)
                logger.warning("SmartAPI getCandleData failed (%s %s); retrying in %.2fs", code, msg, delay)
                time.sleep(delay)
                continue
            raise RuntimeError(f"SmartAPI getCandleData error [{code}]: {msg}")

        return []

    def _fetch_range(self, symbol: str, token: str, timeframe: str, start_dt: dt.datetime, end_dt: dt.datetime) -> pd.DataFrame:
        interval = ANGEL_INTERVAL_MAP[timeframe]
        max_days = ANGEL_MAX_DAYS_PER_REQUEST[timeframe]
        chunks = split_date_ranges(start_dt, end_dt, max_days)
        rows: List[list] = []
        for c_start, c_end in chunks:
            params = {
                "exchange": "NSE",
                "symboltoken": token,
                "interval": interval,
                "fromdate": c_start.strftime("%Y-%m-%d %H:%M"),
                "todate": c_end.strftime("%Y-%m-%d %H:%M"),
            }
            data = self._call_get_candle_data(params)
            if data:
                rows.extend(data)
        if not rows:
            return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
        df = pd.DataFrame(rows, columns=["timestamp", "open", "high", "low", "close", "volume"])
        df["timestamp"] = pd.to_datetime(df["timestamp"])
        df = df.set_index("timestamp")
        return normalize_ohlcv_df(df, timeframe)

    def reset_scan_stats(self) -> None:
        with self._stats_lock:
            self._rest_calls = 0
            self._throttle_events_base = self.rate_limiter.throttle_events

    def get_scan_stats(self) -> Dict[str, int]:
        with self._stats_lock:
            return {
                "rest_calls": self._rest_calls,
                "throttle_events": max(0, self.rate_limiter.throttle_events - self._throttle_events_base),
            }

    def _call_get_market_data(self, tokens: List[str]) -> List[dict]:
        """Call SmartAPI getMarketData('OHLC') for up to 50 tokens with retry handling."""
        if not tokens:
            return []
        self.login()
        relogged = False
        for attempt in range(self.max_retries + 1):
            self.rate_limiter.acquire()
            with self._stats_lock:
                self._rest_calls += 1
            resp = None
            exc_caught: Optional[Exception] = None
            try:
                resp = self._client.getMarketData("OHLC", {"NSE": tokens})
            except Exception as exc:
                exc_caught = exc

            if self._is_token_error(resp, exc_caught) and not relogged:
                self.login(force=True)
                relogged = True
                continue
            if self._is_rate_limit_error(resp, exc_caught):
                if attempt >= self.max_retries:
                    break
                delay = self.retry_base_delay * (2 ** attempt) + random.uniform(0.1, 0.5)
                time.sleep(delay)
                continue
            if exc_caught is not None:
                if attempt >= self.max_retries:
                    logger.debug("Batch OHLC quote failed: %s", exc_caught)
                    return []
                time.sleep(self.retry_base_delay * (2 ** attempt))
                continue
            if _resp_ok(resp):
                return (resp.get("data") or {}).get("fetched") or []
            break
        return []

    def prefetch_scan(
        self,
        symbols: List[str],
        timeframes: List[str],
        lookback_by_tf: Dict[str, int],
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> None:
        """Batch-fetch OHLC quotes (50 tokens/call) when scanning daily bars live without intraday fetch."""
        if asof is not None or "1d" not in timeframes:
            return
        now = now_ist()
        if now.weekday() >= 5 or (now.hour * 60 + now.minute) < (9 * 60 + 15):
            return
        # If intraday timeframes are also scanned, _rebuild_forming_daily_bar reuses _latest_intraday first.
        if any(tf in timeframes for tf in ("15m", "1h")):
            return
        tokens_to_fetch: List[str] = []
        tok_to_sym: Dict[str, str] = {}
        for s in symbols:
            clean = s.strip().upper()
            tok = self.symbol_tokens.get(clean)
            if tok and tok not in tok_to_sym:
                tok_to_sym[tok] = clean
                tokens_to_fetch.append(tok)
        for i in range(0, len(tokens_to_fetch), 50):
            chunk = tokens_to_fetch[i : i + 50]
            fetched_items = self._call_get_market_data(chunk)
            for item in fetched_items:
                tok = str(item.get("symbolToken") or item.get("token") or "").strip()
                sym = tok_to_sym.get(tok)
                if not sym:
                    tsym = str(item.get("tradingSymbol") or "").strip().upper()
                    sym = tsym[:-3] if tsym.endswith("-EQ") else tsym
                if sym:
                    self._batch_ohlc_quotes[sym] = (now.date(), item)

    def _apply_ws_tick(self, symbol: str, df: pd.DataFrame, timeframe: str, now: Optional[dt.datetime] = None) -> pd.DataFrame:
        if df is None or df.empty:
            return df
        return self._tick_aggregator.merge_into_df(symbol, timeframe, df, now or now_ist())

    def _rebuild_forming_daily_bar(self, symbol: str, daily_df: pd.DataFrame, now: dt.datetime) -> pd.DataFrame:
        """Rebuild or update today's forming daily candle from intraday bars or batch/single market quote."""
        today_ts = pd.Timestamp(now.date(), tz=IST)
        intraday = self._latest_intraday.get(symbol)
        if intraday is not None and not intraday.empty:
            today_bars = intraday[intraday.index.date == now.date()]
            if not today_bars.empty:
                row = pd.DataFrame(
                    {
                        "open": [float(today_bars["open"].iloc[0])],
                        "high": [float(today_bars["high"].max())],
                        "low": [float(today_bars["low"].min())],
                        "close": [float(today_bars["close"].iloc[-1])],
                        "volume": [float(today_bars["volume"].sum())],
                    },
                    index=pd.DatetimeIndex([today_ts], name="timestamp"),
                )
                return merge_candles(daily_df, row, "1d")

        # Batch OHLC quote cache (50 tokens/call), else single-symbol quote fallback
        item: Optional[dict] = None
        cached_q = self._batch_ohlc_quotes.get(symbol)
        if cached_q is not None and cached_q[0] == now.date():
            item = cached_q[1]
        elif self._client is not None and (9 * 60 + 15) <= (now.hour * 60 + now.minute):
            tok = self.symbol_tokens.get(symbol)
            if tok:
                try:
                    fetched = self._call_get_market_data([tok])
                    if fetched:
                        item = fetched[0]
                except Exception as exc:
                    logger.debug("OHLC quote fallback failed for %s: %s", symbol, exc)

        if item is not None:
            ltp = float(item.get("ltp") or item.get("close") or 0)
            o = float(item.get("open") or ltp)
            h = float(item.get("high") or ltp)
            l = float(item.get("low") or ltp)
            v = float(item.get("tradeVolume") or item.get("volume") or 0.0)
            if ltp > 0 and o > 0 and h >= l:
                row = pd.DataFrame(
                    {"open": [o], "high": [h], "low": [l], "close": [ltp], "volume": [v]},
                    index=pd.DatetimeIndex([today_ts], name="timestamp"),
                )
                return merge_candles(daily_df, row, "1d")

        return daily_df

    @staticmethod
    def latest_completed_bar_boundary(timeframe: str, now: dt.datetime, delay_seconds: int = 5) -> dt.datetime:
        """Return timestamp of the latest completed intraday bar boundary (+ delay) for `now`."""
        now_local = now.astimezone(IST) if now.tzinfo is not None else now.replace(tzinfo=IST)
        if now_local.weekday() >= 5:
            return last_session_close(now_local)
        open_dt = dt.datetime.combine(now_local.date(), dt.time(9, 15), tzinfo=IST)
        close_dt = dt.datetime.combine(now_local.date(), dt.time(15, 30), tzinfo=IST)
        if now_local < open_dt:
            return last_session_close(now_local)
        if now_local >= close_dt + dt.timedelta(seconds=delay_seconds):
            return close_dt + dt.timedelta(minutes=1)  # 15:31 IST for completed session check

        step = TIMEFRAME_MINUTES[timeframe]
        # Completed intraday boundaries for today (9:15 + k*step up to 15:30)
        elapsed_min = int((now_local - open_dt).total_seconds() // 60)
        k = elapsed_min // step
        while k >= 1:
            boundary = min(open_dt + dt.timedelta(minutes=k * step), close_dt)
            ready_at = boundary + dt.timedelta(seconds=delay_seconds)
            if now_local >= ready_at:
                return ready_at
            k -= 1
        return last_session_close(now_local)

    @classmethod
    def _can_skip_intraday_fetch(
        cls,
        cached: pd.DataFrame,
        timeframe: str,
        now: dt.datetime,
        cache_mtime: Optional[dt.datetime] = None,
        delay_seconds: int = 5,
    ) -> bool:
        if cached is None or cached.empty or cache_mtime is None:
            return False
        now_local = now.astimezone(IST) if now.tzinfo is not None else now.replace(tzinfo=IST)
        mtime_local = cache_mtime.astimezone(IST) if cache_mtime.tzinfo is not None else cache_mtime.replace(tzinfo=IST)
        last_ts = cached.index[-1].to_pydatetime()

        # Outside market hours after today's final bar is cached AND refreshed strictly after 15:31 IST
        if now_local.weekday() < 5 and (now_local.hour * 60 + now_local.minute) > (15 * 60 + 30):
            final_bar_saved_after_close = mtime_local > dt.datetime.combine(now_local.date(), dt.time(15, 31), tzinfo=IST)
            if final_bar_saved_after_close and last_ts.date() == now_local.date() and last_ts.hour == 15 and last_ts.minute == 15:
                return True
            if now_local >= dt.datetime.combine(now_local.date(), dt.time(15, 31), tzinfo=IST):
                # Do not skip if 15:15 was cached before 15:31!
                if not final_bar_saved_after_close and last_ts.date() == now_local.date():
                    return False

        boundary = cls.latest_completed_bar_boundary(timeframe, now_local, delay_seconds=delay_seconds)
        # Ensure cached bar date itself is not stale behind the expected boundary (H-17)
        last_ts_local = last_ts.astimezone(IST) if last_ts.tzinfo is not None else last_ts.replace(tzinfo=IST)
        if last_ts_local.date() < boundary.date():
            return False
        return mtime_local >= boundary

    @staticmethod
    def _strip_in_progress_intraday_bar(df: pd.DataFrame, timeframe: str, now: dt.datetime) -> pd.DataFrame:
        if df is None or df.empty or timeframe not in ("15m", "1h"):
            return df
        current_bar_ts = TickAggregator._bar_timestamp(now, timeframe)
        if current_bar_ts is None:
            return df
        mask = df.index < current_bar_ts
        return df.loc[mask].copy()

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> pd.DataFrame:
        symbol = symbol.strip().upper()
        if timeframe == "1w":
            daily_df = self.fetch_ohlcv(
                symbol,
                "1d",
                lookback_days=lookback_days,
                refresh_cache=refresh_cache,
                asof=asof,
            )
            return resample_daily_to_weekly(daily_df)
        token = self.symbol_tokens.get(symbol)
        if not token:
            raise KeyError(f"Symbol {symbol} has no Angel One token mapping")

        now = now_ist()
        end_dt = min(asof, now) if asof is not None else now
        cached = None if refresh_cache else self.cache.load(symbol, timeframe)
        cache_mtime = None if refresh_cache else self.cache.mtime(symbol, timeframe)
        recorded_start = None if refresh_cache else self.cache.get_history_start(symbol, timeframe)

        if cached is not None and not cached.empty:
            first_ts = cached.index[0].to_pydatetime()
            last_ts = cached.index[-1].to_pydatetime()
            needed_start = end_dt - dt.timedelta(days=lookback_days)
            if recorded_start is not None and first_ts <= recorded_start + dt.timedelta(days=7):
                need_backfill = False
            else:
                need_backfill = first_ts > needed_start + dt.timedelta(days=7)
        else:
            need_backfill = True
            last_ts = None

        df = cached
        if df is None or df.empty or need_backfill:
            start_dt = end_dt - dt.timedelta(days=lookback_days)
            fetched = self._fetch_range(symbol, token, timeframe, start_dt, end_dt)
            df = merge_candles(df, fetched, timeframe)
            if df is not None and not df.empty:
                earliest = df.index[0].to_pydatetime()
                if earliest > start_dt + dt.timedelta(days=7):
                    self.cache.set_history_start(symbol, timeframe, earliest)
            if timeframe == "1d":
                to_save = _strip_in_progress_daily_bar(df, end_dt)
                self.cache.save(symbol, timeframe, to_save, mtime=now)
                if asof is None and (end_dt.hour * 60 + end_dt.minute) >= (9 * 60 + 15) and end_dt.weekday() < 5:
                    df = self._rebuild_forming_daily_bar(symbol, df, end_dt)
            else:
                to_save = self._strip_in_progress_intraday_bar(df, timeframe, end_dt) if self.use_websocket else df
                self.cache.save(symbol, timeframe, to_save, mtime=now)
        else:
            if timeframe == "1d":
                need_daily_rest = cache_mtime is None or cache_mtime < last_session_close(end_dt)
                if need_daily_rest:
                    fetch_from = dt.datetime.combine(end_dt.date() - dt.timedelta(days=7), dt.time(9, 15), tzinfo=IST)
                    fetched = self._fetch_range(symbol, token, timeframe, fetch_from, end_dt)
                    df = merge_candles(df, fetched, timeframe)
                    to_save = _strip_in_progress_daily_bar(df, end_dt)
                    self.cache.save(symbol, timeframe, to_save, mtime=now)
                if asof is None and (end_dt.hour * 60 + end_dt.minute) >= (9 * 60 + 15) and end_dt.weekday() < 5:
                    df = self._rebuild_forming_daily_bar(symbol, df, end_dt)
            else:
                if not self._can_skip_intraday_fetch(
                    df,
                    timeframe,
                    end_dt,
                    cache_mtime=cache_mtime,
                    delay_seconds=self.bar_boundary_delay_seconds,
                ):
                    fetch_from = max(
                        last_ts - dt.timedelta(minutes=TIMEFRAME_MINUTES[timeframe]),
                        end_dt - dt.timedelta(days=lookback_days),
                    )
                    fetched = self._fetch_range(symbol, token, timeframe, fetch_from, end_dt)
                    df = merge_candles(df, fetched, timeframe)
                    to_save = self._strip_in_progress_intraday_bar(df, timeframe, end_dt) if self.use_websocket else df
                    self.cache.save(symbol, timeframe, to_save, mtime=now)

        if self.use_websocket and asof is None:
            df = self._apply_ws_tick(symbol, df, timeframe, now=end_dt)

        if timeframe in ("15m", "1h") and df is not None and not df.empty:
            self._latest_intraday[symbol] = df

        if asof is not None and df is not None and not df.empty:
            asof_d = asof.date()
            if timeframe == "1d":
                df = df[df.index <= pd.Timestamp(asof_d, tz=IST)]
            elif timeframe == "1w":
                # Only keep completed weekly bars (Monday-anchored bar ends Friday = +4 days) (H-15)
                keep_w = [
                    (pd.Timestamp(ts).date() + dt.timedelta(days=4)) <= asof_d
                    for ts in df.index
                ]
                df = df.iloc[[i for i, ok in enumerate(keep_w) if ok]]
            else:
                df = df[df.index <= pd.Timestamp(asof)]

        return df


class YFinanceProvider(MarketDataProvider):
    """Fallback Yahoo Finance provider (.NS suffix, auto_adjust=False) behind the same interface."""

    name = "yfinance"

    def __init__(self, cache_dir: Path, cache_format: str = "parquet", batch_size: int = 40) -> None:
        self.cache_dir = cache_dir / "yfinance"
        self.cache = CandleDiskCache(self.cache_dir, fmt=cache_format)
        self.batch_size = max(1, int(batch_size))
        self._rest_calls = 0
        self._prefetched_in_scan: set[Tuple[str, str]] = set()

    def reset_scan_stats(self) -> None:
        self._rest_calls = 0
        self._prefetched_in_scan.clear()

    def get_scan_stats(self) -> Dict[str, int]:
        return {"rest_calls": self._rest_calls, "throttle_events": 0}

    def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
        return [s.strip().upper() for s in symbols if s.strip()], []

    @staticmethod
    def _effective_days(timeframe: str, lookback_days: int) -> int:
        if timeframe == "15m":
            return min(lookback_days, 59)
        if timeframe == "1h":
            return min(lookback_days, 720)
        return lookback_days

    def _plan_fetch(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool,
        now: dt.datetime,
        end_dt: dt.datetime,
    ) -> Tuple[Optional[pd.DataFrame], bool, bool, int]:
        effective_days = self._effective_days(timeframe, lookback_days)
        cached = None if refresh_cache else self.cache.load(symbol, timeframe)
        cache_mtime = None if refresh_cache else self.cache.mtime(symbol, timeframe)
        recorded_start = None if refresh_cache else self.cache.get_history_start(symbol, timeframe)
        need_backfill = cached is None or cached.empty
        need_recent = False

        if need_backfill and not refresh_cache and self.cache.is_empty_cooled_down(symbol, timeframe, now):
            return cached, False, False, effective_days

        if not need_backfill:
            first_ts = cached.index[0].to_pydatetime()
            last_ts = cached.index[-1].to_pydatetime()
            expected_start = end_dt - dt.timedelta(days=effective_days - 14)
            if recorded_start is not None and first_ts <= recorded_start + dt.timedelta(days=7):
                need_backfill = False
            elif first_ts > expected_start:
                need_backfill = True
            if not need_backfill:
                market_open_now = (
                    end_dt.weekday() < 5
                    and dt.time(9, 15) <= end_dt.time() < dt.time(15, 32)
                )
                if not market_open_now:
                    last_close = last_session_close(end_dt)
                    close_ref = dt.datetime.combine(last_close.date(), dt.time(15, 32), tzinfo=IST)
                    if timeframe == "1w":
                        week_anchor = last_close.date() - dt.timedelta(days=last_close.date().weekday())
                        bar_stale = last_ts.date() < week_anchor
                    else:
                        bar_stale = last_ts.date() < last_close.date()
                    if cache_mtime is None or cache_mtime < close_ref or bar_stale:
                        need_recent = True
                else:
                    if cache_mtime is None or (now - cache_mtime).total_seconds() >= 60:
                        need_recent = True
        return cached, need_backfill, need_recent, effective_days

    @staticmethod
    def _extract_ticker_slice(raw: pd.DataFrame, ticker: str) -> pd.DataFrame:
        if raw is None or raw.empty:
            return pd.DataFrame()
        if not isinstance(raw.columns, pd.MultiIndex):
            return raw
        lvl0 = set(map(str, raw.columns.get_level_values(0)))
        lvl1 = set(map(str, raw.columns.get_level_values(1)))
        if ticker in lvl0:
            sub = raw[ticker]
        elif ticker in lvl1:
            sub = raw.xs(ticker, axis=1, level=1)
        else:
            return pd.DataFrame()
        if isinstance(sub, pd.Series):
            return pd.DataFrame()
        return sub.dropna(how="all")

    @staticmethod
    def _reset_yf_crumb(toggle_strategy: bool = False) -> None:
        try:
            from yfinance.data import YfData
            d = YfData()
            d._crumb = None
            d._cookie = None
            if toggle_strategy and hasattr(d, "_set_cookie_strategy"):
                cur = getattr(d, "_cookie_strategy", "basic")
                d._set_cookie_strategy("csrf" if cur == "basic" else "basic")
        except Exception:
            pass

    def prefetch_scan(
        self,
        symbols: List[str],
        timeframes: List[str],
        lookback_by_tf: Dict[str, int],
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> None:
        """Batch yfinance downloads (~40 tickers per call) and populate per-symbol disk cache."""
        import warnings
        import yfinance as yf

        now = now_ist()
        end_dt = min(asof, now) if asof is not None else now
        for tf in timeframes:
            lookback_days = int(lookback_by_tf.get(tf, 60))
            eff_days = self._effective_days(tf, lookback_days)
            recent_days = 14 if tf == "1w" else 5
            yf_interval = "1wk" if tf == "1w" else tf
            groups: Dict[int, List[Tuple[str, Optional[pd.DataFrame], bool]]] = {}
            for raw_sym in symbols:
                sym = raw_sym.strip().upper()
                if not sym:
                    continue
                cached, need_backfill, need_recent, _ = self._plan_fetch(
                    sym, tf, lookback_days, refresh_cache, now, end_dt
                )
                if need_backfill or need_recent:
                    fetch_days = max(eff_days, recent_days) if need_backfill else recent_days
                    groups.setdefault(fetch_days, []).append((sym, cached, need_backfill))
                else:
                    self._prefetched_in_scan.add((sym, tf))

            # Record batch-checked misses on bulk universe scans (>25 symbols) so missing .NS tickers skip slow sequential retries
            if not hasattr(self, "_batch_missed"):
                self._batch_missed: set[Tuple[str, str]] = set()
            mark_bulk_misses = len(symbols) > 25
            newly_missed_pairs: List[Tuple[str, str]] = []
            consecutive_empty_batches = 0
            for fetch_days, items in groups.items():
                period = f"{fetch_days}d"
                for i in range(0, len(items), self.batch_size):
                    chunk = items[i : i + self.batch_size]
                    tickers = [format_yf_ticker(s) for s, _, _ in chunk]
                    arg = tickers[0] if len(tickers) == 1 else tickers
                    self._rest_calls += 1
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore")
                        raw = yf.download(
                            arg,
                            period=period,
                            interval=yf_interval,
                            group_by="ticker",
                            auto_adjust=False,
                            progress=False,
                            threads=True,
                        )
                    if (raw is None or raw.empty) and len(tickers) > 1:
                        self._reset_yf_crumb(toggle_strategy=True)
                        time.sleep(1.5)
                        self._rest_calls += 1
                        with warnings.catch_warnings():
                            warnings.simplefilter("ignore")
                            raw = yf.download(
                                arg,
                                period=period,
                                interval=yf_interval,
                                group_by="ticker",
                                auto_adjust=False,
                                progress=False,
                                threads=False,
                            )
                    if raw is None or raw.empty:
                        consecutive_empty_batches += 1
                        if consecutive_empty_batches >= 3:
                            logger.warning("yfinance %s: 3 consecutive empty/401 batches; stopping prefetch early to preserve cached data", tf)
                            break
                    else:
                        consecutive_empty_batches = 0
                    for sym, cached_df, is_backfill in chunk:
                        ticker = format_yf_ticker(sym)
                        sub = (raw if len(tickers) == 1 else self._extract_ticker_slice(raw, ticker)) if (raw is not None and not raw.empty) else pd.DataFrame()
                        if sub is None or sub.empty:
                            if mark_bulk_misses:
                                self._batch_missed.add((sym, tf))
                                newly_missed_pairs.append((sym, tf))
                            continue
                        try:
                            norm = normalize_ohlcv_df(sub, tf)
                        except ValueError:
                            if mark_bulk_misses:
                                self._batch_missed.add((sym, tf))
                                newly_missed_pairs.append((sym, tf))
                            continue
                        if norm.empty:
                            if mark_bulk_misses:
                                self._batch_missed.add((sym, tf))
                                newly_missed_pairs.append((sym, tf))
                            continue
                        self._batch_missed.discard((sym, tf))
                        merged = merge_candles(cached_df, norm, tf)
                        if is_backfill and not merged.empty:
                            requested_start = end_dt - dt.timedelta(days=eff_days)
                            earliest = merged.index[0].to_pydatetime()
                            if earliest > requested_start + dt.timedelta(days=7):
                                self.cache.set_history_start(sym, tf, earliest)
                        self.cache.save(sym, tf, merged, mtime=now)
                        self._prefetched_in_scan.add((sym, tf))
            if newly_missed_pairs:
                self.cache.mark_empty_checked(newly_missed_pairs, now)

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> pd.DataFrame:
        import warnings
        import yfinance as yf

        symbol = symbol.strip().upper()
        ticker = format_yf_ticker(symbol)
        now = now_ist()
        end_dt = min(asof, now) if asof is not None else now

        cached, need_backfill, need_recent, effective_days = self._plan_fetch(
            symbol, timeframe, lookback_days, refresh_cache, now, end_dt
        )

        df = cached
        skip_seq = (
            not refresh_cache
            and (
                (symbol, timeframe) in getattr(self, "_batch_missed", set())
                or (symbol, timeframe) in getattr(self, "_prefetched_in_scan", set())
            )
        )
        if (need_backfill or need_recent) and not skip_seq:
            recent_days = 14 if timeframe == "1w" else 5
            fetch_days = max(effective_days, recent_days) if need_backfill else recent_days
            period = f"{fetch_days}d"
            yf_interval = "1wk" if timeframe == "1w" else timeframe
            self._rest_calls += 1
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                raw = yf.download(
                    ticker,
                    period=period,
                    interval=yf_interval,
                    auto_adjust=False,
                    progress=False,
                    threads=False,
                )
            # Do NOT silently fall back from NSE (.NS) to BSE (.BO) under the same symbol identity (H-16)
            if raw is not None and not raw.empty:
                norm = normalize_ohlcv_df(raw, timeframe)
                df = merge_candles(df, norm, timeframe)
                if need_backfill and not df.empty:
                    requested_start = end_dt - dt.timedelta(days=effective_days)
                    earliest = df.index[0].to_pydatetime()
                    if earliest > requested_start + dt.timedelta(days=7):
                        self.cache.set_history_start(symbol, timeframe, earliest)
                self.cache.save(symbol, timeframe, df, mtime=now)
            elif df is None:
                df = pd.DataFrame(columns=["open", "high", "low", "close", "volume"])

        if asof is not None and df is not None and not df.empty:
            asof_d = asof.date()
            if timeframe == "1d":
                df = df[df.index <= pd.Timestamp(asof_d, tz=IST)]
            elif timeframe == "1w":
                # Only keep completed weekly bars (Monday-anchored bar ends Friday = +4 days) (H-15)
                keep_w = [
                    (pd.Timestamp(ts).date() + dt.timedelta(days=4)) <= asof_d
                    for ts in df.index
                ]
                df = df.iloc[[i for i, ok in enumerate(keep_w) if ok]]
            else:
                df = df[df.index <= pd.Timestamp(asof)]
        return df if df is not None else pd.DataFrame(columns=["open", "high", "low", "close", "volume"])
