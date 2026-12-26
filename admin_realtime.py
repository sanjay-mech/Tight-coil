"""Stage 5: Admin-only real-time market-data engine, live scanner (reusing screener.py
formulas unchanged), live-vs-static validation mode, server-side authenticated Admin API,
and Telegram routing (real-time -> private chat only; delayed -> @tradematricx only).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import http.server
import json
import os
import signal
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple
import urllib.parse
from zoneinfo import ZoneInfo

import pandas as pd

from market_data_layer import LiveMarketDataAdapter, NormalizedTick, ProviderHealth
from observability import (
    MetricsRegistry,
    SlidingWindowRateLimiter,
    evaluate_operational_alerts,
    validate_symbol_param,
)
from screener import CONFIG, RuleEval, evaluate_latest_bar
from snapshot_pipeline import is_nse_trading_day, load_nse_holidays

IST = ZoneInfo("Asia/Kolkata")
UTC = dt.timezone.utc
SCANNER_TIMEFRAMES: Tuple[str, ...] = ("1w", "1d", "1h", "15m")
DEFAULT_SESSION_OPEN = dt.time(9, 15)
DEFAULT_SESSION_CLOSE = dt.time(15, 30)


def _rule_version(cfg: Dict[str, Any]) -> str:
    """Deterministic short hash of frozen CONFIG rule parameters."""
    raw = json.dumps(cfg, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:10]


@dataclass
class CandleBar:
    """Single OHLCV candle with explicit completeness flag (never invented)."""

    timestamp: pd.Timestamp
    open: float
    high: float
    low: float
    close: float
    volume: float
    is_complete: bool = False
    tick_count: int = 0


class RealtimeCandleEngine:
    """Builds 1w/1d/1h/15m candles from NormalizedTicks with IST session & holiday rules."""

    def __init__(
        self,
        holidays_path: Optional[Path] = Path("nse_holidays.json"),
        special_sessions: Optional[Dict[str, Tuple[dt.time, dt.time]]] = None,
        historical_seed: Optional[Dict[Tuple[str, str], pd.DataFrame]] = None,
    ) -> None:
        self.holidays_path = holidays_path
        self.special_sessions: Dict[str, Tuple[dt.time, dt.time]] = dict(special_sessions or {})
        self._lock = threading.Lock()
        self._candles: Dict[Tuple[str, str], Dict[pd.Timestamp, CandleBar]] = {}
        self._active_bucket: Dict[Tuple[str, str], pd.Timestamp] = {}
        self._last_day_vol: Dict[str, Tuple[dt.date, float]] = {}
        self._latest_quotes: Dict[str, Dict[str, Any]] = {}

        if historical_seed:
            for (sym, tf), df in historical_seed.items():
                self.seed_dataframe(sym, tf, df)

    def seed_dataframe(self, symbol: str, timeframe: str, df: pd.DataFrame) -> None:
        """Seed completed historical candles for a (symbol, timeframe) pair."""
        if timeframe not in SCANNER_TIMEFRAMES or df is None or df.empty:
            return
        sym = symbol.strip().upper()
        bucket_map: Dict[pd.Timestamp, CandleBar] = {}
        for idx, row in df.iterrows():
            ts = pd.Timestamp(idx)
            if ts.tzinfo is None:
                ts = ts.tz_localize(IST)
            else:
                ts = ts.tz_convert(IST)
            bucket_map[ts] = CandleBar(
                timestamp=ts,
                open=float(row["open"]),
                high=float(row["high"]),
                low=float(row["low"]),
                close=float(row["close"]),
                volume=float(row["volume"]),
                is_complete=True,
                tick_count=1,
            )
        with self._lock:
            self._candles[(sym, timeframe)] = bucket_map

    def session_bounds(self, ist_dt: dt.datetime) -> Optional[Tuple[dt.time, dt.time]]:
        """Return (open_time, close_time) if ist_dt is on a trading day or special session."""
        ymd = ist_dt.strftime("%Y-%m-%d")
        if ymd in self.special_sessions:
            return self.special_sessions[ymd]
        if not is_nse_trading_day(ist_dt, holidays_path=self.holidays_path):
            return None
        return DEFAULT_SESSION_OPEN, DEFAULT_SESSION_CLOSE

    def is_in_session(self, ts: dt.datetime) -> bool:
        ist_dt = ts.astimezone(IST) if ts.tzinfo else ts.replace(tzinfo=IST)
        bounds = self.session_bounds(ist_dt)
        if bounds is None:
            return False
        t = ist_dt.time().replace(tzinfo=None)
        return bounds[0] <= t <= bounds[1]

    @staticmethod
    def bucket_timestamp(
        ist_dt: dt.datetime,
        timeframe: str,
        session_open: Optional[dt.time] = None,
    ) -> Optional[pd.Timestamp]:
        """Compute canonical NSE bar start timestamp in IST anchored to actual session_open."""
        if timeframe not in SCANNER_TIMEFRAMES:
            return None
        if timeframe == "1d":
            return pd.Timestamp(ist_dt.date(), tz=IST)
        if timeframe == "1w":
            monday = ist_dt.date() - dt.timedelta(days=ist_dt.weekday())
            return pd.Timestamp(monday, tz=IST)
        open_t = session_open or DEFAULT_SESSION_OPEN
        open_m = open_t.hour * 60 + open_t.minute
        mins_since_open = (ist_dt.hour * 60 + ist_dt.minute) - open_m
        if mins_since_open < 0:
            return None
        if timeframe == "15m":
            slot = min(mins_since_open // 15, 24)
            total_m = open_m + slot * 15
            return pd.Timestamp(dt.datetime.combine(ist_dt.date(), dt.time(total_m // 60, total_m % 60)), tz=IST)
        if timeframe == "1h":
            slot = min(mins_since_open // 60, 6)
            total_m = open_m + slot * 60
            return pd.Timestamp(dt.datetime.combine(ist_dt.date(), dt.time(total_m // 60, total_m % 60)), tz=IST)
        return None

    def ingest_tick(self, tick: NormalizedTick) -> List[Tuple[str, str, bool]]:
        """Ingest a validated NormalizedTick. Returns list of (symbol, timeframe, closed_prev)."""
        ist_ex = tick.exchange_timestamp.astimezone(IST) if tick.exchange_timestamp.tzinfo else tick.exchange_timestamp.replace(tzinfo=IST)
        if not self.is_in_session(ist_ex):
            return []

        sym = tick.symbol.strip().upper()
        price = float(tick.last_price)
        rx_utc = tick.receive_timestamp.astimezone(UTC) if tick.receive_timestamp.tzinfo else tick.receive_timestamp.replace(tzinfo=UTC)
        ex_utc = ist_ex.astimezone(UTC)

        with self._lock:
            # Compute incremental volume delta from cumulative_volume when available.
            # First tick of a session (or counter reset) establishes baseline only (delta = 0).
            vol_delta = 0.0
            if tick.cumulative_volume is not None:
                cum_v = float(tick.cumulative_volume)
                prev_day_vol = self._last_day_vol.get(sym)
                if prev_day_vol is not None and prev_day_vol[0] == ist_ex.date() and cum_v >= prev_day_vol[1]:
                    vol_delta = cum_v - prev_day_vol[1]
                else:
                    vol_delta = 0.0
                self._last_day_vol[sym] = (ist_ex.date(), cum_v)
            elif tick.last_quantity is not None:
                vol_delta = max(0.0, float(tick.last_quantity))

            self._latest_quotes[sym] = {
                "symbol": sym,
                "exchange": tick.exchange,
                "last_price": price,
                "last_quantity": tick.last_quantity,
                "cumulative_volume": tick.cumulative_volume,
                "exchange_timestamp_utc": ex_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "receive_timestamp_utc": rx_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "tick_age_s": round(max(0.0, (rx_utc - ex_utc).total_seconds()), 2),
                "provider": tick.provider_meta.get("provider", "unknown"),
            }

            bounds = self.session_bounds(ist_ex)
            open_t = bounds[0] if bounds is not None else DEFAULT_SESSION_OPEN
            updated: List[Tuple[str, str, bool]] = []
            for tf in SCANNER_TIMEFRAMES:
                bts = self.bucket_timestamp(ist_ex, tf, session_open=open_t)
                if bts is None:
                    continue
                key = (sym, tf)
                bars = self._candles.setdefault(key, {})
                prev_bts = self._active_bucket.get(key)
                closed_prev = False
                if prev_bts is not None and prev_bts != bts and prev_bts in bars:
                    bars[prev_bts].is_complete = True
                    closed_prev = True

                bar = bars.get(bts)
                if bar is None:
                    bars[bts] = CandleBar(
                        timestamp=bts,
                        open=price,
                        high=price,
                        low=price,
                        close=price,
                        volume=vol_delta,
                        is_complete=False,
                        tick_count=1,
                    )
                else:
                    bar.high = max(bar.high, price)
                    bar.low = min(bar.low, price)
                    bar.close = price
                    bar.volume += vol_delta
                    bar.tick_count += 1
                self._active_bucket[key] = bts
                updated.append((sym, tf, closed_prev))
            return updated

    def _is_last_trading_day_of_week(self, d: dt.date) -> bool:
        """Return True when no later weekday in the same ISO week is a trading day."""
        friday = d + dt.timedelta(days=(4 - d.weekday()))
        cur = d + dt.timedelta(days=1)
        while cur <= friday:
            probe = dt.datetime.combine(cur, dt.time(10, 0), tzinfo=IST)
            if self.session_bounds(probe) is not None:
                return False
            cur += dt.timedelta(days=1)
        return True

    def close_session(self, session_date: Optional[dt.date] = None) -> List[Tuple[str, str]]:
        """Mark active candles for session_date complete; weekly bar only on week's last trading day."""
        closed: List[Tuple[str, str]] = []
        with self._lock:
            for (sym, tf), bts in list(self._active_bucket.items()):
                eff_date = session_date or bts.date()
                if tf == "1w":
                    # Only finalize weekly bar on the week's actual last trading day (H-41)
                    if bts.isocalendar()[:2] != eff_date.isocalendar()[:2]:
                        continue
                    if not self._is_last_trading_day_of_week(eff_date):
                        continue
                elif session_date is not None and bts.date() != session_date:
                    continue
                bar = (self._candles.get((sym, tf)) or {}).get(bts)
                if bar is not None and not bar.is_complete:
                    bar.is_complete = True
                    closed.append((sym, tf))
        return closed

    def get_dataframe(self, symbol: str, timeframe: str, include_incomplete: bool = True) -> pd.DataFrame:
        """Return OHLCV DataFrame (with is_complete column) without inventing missing bars."""
        key = (symbol.strip().upper(), timeframe)
        with self._lock:
            bars = list((self._candles.get(key) or {}).values())
        if not include_incomplete:
            bars = [b for b in bars if b.is_complete]
        if not bars:
            return pd.DataFrame(columns=["open", "high", "low", "close", "volume", "is_complete"])
        bars.sort(key=lambda b: b.timestamp)
        idx = pd.DatetimeIndex([b.timestamp for b in bars])
        return pd.DataFrame(
            {
                "open": [b.open for b in bars],
                "high": [b.high for b in bars],
                "low": [b.low for b in bars],
                "close": [b.close for b in bars],
                "volume": [b.volume for b in bars],
                "is_complete": [b.is_complete for b in bars],
            },
            index=idx,
        )

    def get_latest_quotes(self, now_utc: Optional[dt.datetime] = None) -> Dict[str, Dict[str, Any]]:
        now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
        with self._lock:
            out = {}
            for sym, q in self._latest_quotes.items():
                item = dict(q)
                ex_dt = dt.datetime.fromisoformat(item["exchange_timestamp_utc"].replace("Z", "+00:00"))
                item["current_age_s"] = round(max(0.0, (now - ex_dt).total_seconds()), 2)
                out[sym] = item
            return out


@dataclass
class AdminSignalRecord:
    """Tracked live scanner signal with stable ID, state transitions, and reasons."""

    signal_id: str
    symbol: str
    timeframe: str
    setup: str
    candle_identity: str
    rule_version: str
    state: str  # "FORMING" | "CONFIRMED" | "FADED" | "INVALIDATED"
    close: float
    breakout_level: float
    stop_loss: float
    reasons: List[str]
    updated_at_utc: str


class AdminLiveScanner:
    """Incremental live scanner reusing screener.py formulas unchanged."""

    def __init__(self, cfg: Optional[Dict[str, Any]] = None) -> None:
        self.cfg = dict(cfg or CONFIG)
        self.rule_ver = _rule_version(self.cfg)
        self._lock = threading.Lock()
        self._signals: Dict[str, AdminSignalRecord] = {}

    @staticmethod
    def make_signal_id(symbol: str, timeframe: str, setup: str, candle_identity: str, rule_version: str) -> str:
        return f"{symbol.upper()}|{timeframe}|{setup}|{candle_identity}|{rule_version}"

    def evaluate_bars(
        self,
        symbol: str,
        timeframe: str,
        df: pd.DataFrame,
        is_forming: bool,
        now_utc: Optional[dt.datetime] = None,
    ) -> Tuple[Optional[RuleEval], Optional[AdminSignalRecord], Optional[str]]:
        """Evaluate one (symbol, timeframe) using frozen evaluate_symbol_timeframe.

        Returns (RuleEval_or_None, AdminSignalRecord_or_None, transition_event_or_None).
        """
        if df is None or df.empty:
            return None, None, None
        ohlcv = df[["open", "high", "low", "close", "volume"]]
        ev = evaluate_latest_bar(
            df=ohlcv,
            symbol=symbol.upper(),
            timeframe=timeframe,
            cfg=self.cfg,
            closed_only=False,
        )
        if ev is None:
            return None, None, None

        now_str = (now_utc or dt.datetime.now(UTC)).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        candle_id = str(ev.timestamp)
        setup = "breakout" if ev.passed_required else ("watchlist" if ev.is_coiling_watchlist else "none")
        sig_id = self.make_signal_id(ev.symbol, ev.timeframe, "breakout", candle_id, self.rule_ver)
        reasons = [
            str(d.get("rule") or d.get("name"))
            for d in (getattr(ev, "rule_details", None) or [])
            if isinstance(d, dict) and d.get("passed")
        ] or list(getattr(ev, "bonuses", None) or [])

        with self._lock:
            existing = self._signals.get(sig_id)
            transition: Optional[str] = None

            if ev.passed_required:
                next_state = "FORMING" if is_forming else "CONFIRMED"
                if existing is None:
                    transition = next_state
                elif existing.state != next_state:
                    transition = f"{existing.state}->{next_state}"
                rec = AdminSignalRecord(
                    signal_id=sig_id,
                    symbol=ev.symbol,
                    timeframe=ev.timeframe,
                    setup="breakout",
                    candle_identity=candle_id,
                    rule_version=self.rule_ver,
                    state=next_state,
                    close=float(ev.close),
                    breakout_level=float(ev.breakout_level),
                    stop_loss=float(ev.coil_low),
                    reasons=reasons,
                    updated_at_utc=now_str,
                )
                self._signals[sig_id] = rec
                return ev, rec, transition

            # Signal no longer passes required rules on this candle
            if existing is not None:
                if existing.state == "FORMING" and not is_forming:
                    existing.state = "FADED"
                    existing.close = float(ev.close)
                    existing.updated_at_utc = now_str
                    transition = "FORMING->FADED"
                elif existing.state == "CONFIRMED" and float(ev.close) < float(existing.stop_loss):
                    existing.state = "INVALIDATED"
                    existing.close = float(ev.close)
                    existing.updated_at_utc = now_str
                    transition = "CONFIRMED->INVALIDATED"
                return ev, existing, transition

        return ev, None, None

    def get_signals(self) -> List[Dict[str, Any]]:
        with self._lock:
            return [
                {
                    "signal_id": r.signal_id,
                    "symbol": r.symbol,
                    "timeframe": r.timeframe,
                    "setup": r.setup,
                    "candle_identity": r.candle_identity,
                    "rule_version": r.rule_version,
                    "state": r.state,
                    "close": r.close,
                    "breakout_level": r.breakout_level,
                    "stop_loss": r.stop_loss,
                    "reasons": list(r.reasons),
                    "updated_at_utc": r.updated_at_utc,
                }
                for r in self._signals.values()
            ]


def compare_live_vs_static(
    bars_by_sym_tf: Dict[Tuple[str, str], pd.DataFrame],
    cfg: Optional[Dict[str, Any]] = None,
    is_forming: bool = False,
) -> Dict[str, Any]:
    """Validation mode: compare live scanner output against static scanner on identical input."""
    conf = dict(cfg or CONFIG)
    live = AdminLiveScanner(cfg=conf)
    missing_in_live: List[str] = []
    extra_in_live: List[str] = []
    field_diffs: List[Dict[str, Any]] = []
    matched = 0

    for (sym, tf), df in sorted(bars_by_sym_tf.items()):
        static_ev = evaluate_latest_bar(df=df[["open", "high", "low", "close", "volume"]], symbol=sym, timeframe=tf, cfg=conf, closed_only=False)
        live_ev, _rec, _tr = live.evaluate_bars(sym, tf, df, is_forming=is_forming)
        key = f"{sym}|{tf}"
        if static_ev is None and live_ev is None:
            matched += 1
            continue
        if static_ev is not None and live_ev is None:
            missing_in_live.append(key)
            continue
        if static_ev is None and live_ev is not None:
            extra_in_live.append(key)
            continue
        diffs = {}
        for attr in ("passed_required", "is_coiling_watchlist", "is_tight_coil", "close", "breakout_level", "coil_low", "readiness_score"):
            sv = getattr(static_ev, attr)
            lv = getattr(live_ev, attr)
            if sv != lv:
                diffs[attr] = {"static": sv, "live": lv}
        if diffs:
            field_diffs.append({"key": key, "diffs": diffs})
        else:
            matched += 1

    return {
        "matched": matched,
        "missing_in_live": missing_in_live,
        "extra_in_live": extra_in_live,
        "field_diffs": field_diffs,
        "exact_match": not (missing_in_live or extra_in_live or field_diffs),
    }


class TelegramAlertRouter:
    """Routes real-time alerts to private chat ONLY and delayed alerts to @tradematricx."""

    def __init__(
        self,
        private_chat_id: str,
        public_channel_id: str = "@tradematricx",
        sender_fn: Optional[Callable[[str, str], bool]] = None,
    ) -> None:
        self.private_chat_id = str(private_chat_id or "").strip()
        self.public_channel_id = str(public_channel_id or "@tradematricx").strip()
        self._sender = sender_fn or (lambda _chat, _text: True)
        self._sent_keys: Set[Tuple[str, str, str]] = set()
        self.sent_log: List[Dict[str, Any]] = []

    def send_signal_alert(
        self,
        signal: AdminSignalRecord,
        is_delayed: bool,
        target_chat_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Dispatch alert enforcing destination rules, tags, and deduplication."""
        dest = str(target_chat_id or (self.public_channel_id if is_delayed else self.private_chat_id)).strip()
        if not dest:
            return {"sent": False, "reason": "missing_destination"}
        if not is_delayed:
            # Strict equality to configured private chat ID (H-42)
            if dest == self.public_channel_id:
                return {"sent": False, "reason": "blocked_realtime_to_public_channel"}
            if not self.private_chat_id or dest != self.private_chat_id:
                return {"sent": False, "reason": "blocked_realtime_non_private_target"}

        dedup_key = (dest, signal.signal_id, signal.state)
        if dedup_key in self._sent_keys:
            return {"sent": False, "reason": "duplicate"}

        tag = f"[{signal.state}]"
        delay_note = "DELAYED" if is_delayed else "REAL-TIME (ADMIN)"
        msg = (
            f"{tag} {signal.symbol} ({signal.timeframe.upper()}) · {delay_note}\n"
            f"Close={signal.close:.2f} | Trigger={signal.breakout_level:.2f} | Stop={signal.stop_loss:.2f}\n"
            f"Why: {', '.join(signal.reasons) or '-'}"
        )
        ok = bool(self._sender(dest, msg))
        if ok:
            self._sent_keys.add(dedup_key)
            self.sent_log.append({"dest": dest, "signal_id": signal.signal_id, "state": signal.state, "is_delayed": is_delayed, "text": msg})
        return {"sent": ok, "dest": dest, "state": signal.state, "text": msg}


def is_authorized_bearer(auth_header: Optional[str], admin_secret: str) -> bool:
    """Constant-time Bearer token check for server-side admin endpoints (ASCII-safe, fail-closed)."""
    if not admin_secret or not auth_header:
        return False
    parts = str(auth_header).strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return False
    token = parts[1].strip()
    if not token or len(token) > 512:
        return False
    try:
        token_b = token.encode("ascii")
        secret_b = str(admin_secret).encode("ascii")
    except UnicodeEncodeError:
        return False
    return hmac.compare_digest(token_b, secret_b)


def build_admin_realtime_payload(
    engine: RealtimeCandleEngine,
    scanner: AdminLiveScanner,
    adapter: Optional[LiveMarketDataAdapter] = None,
    now_utc: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Build the REAL-TIME (ADMIN) API payload (never exposed on public routes)."""
    now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
    health: Optional[ProviderHealth] = adapter.health_status() if adapter is not None else None
    quotes = engine.get_latest_quotes(now_utc=now)
    max_tick_age = max((q.get("current_age_s", 0.0) for q in quotes.values()), default=None)
    return {
        "label": "REAL-TIME (ADMIN)",
        "generated_at_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "provider": health.provider if health else "kotak_neo",
        "connection_state": "connected" if (health and health.connected) else "disconnected",
        "authenticated": bool(health and health.authenticated),
        "subscribed_count": health.subscribed_count if health else 0,
        "reconnect_attempts": health.reconnect_attempts if health else 0,
        "tick_age_s": max_tick_age,
        "quotes": quotes,
        "signals": scanner.get_signals(),
    }


DEFAULT_ALLOWED_ORIGINS = (
    "https://trade-matrix.pages.dev",
    "http://localhost:8765",
    "http://127.0.0.1:8765",
)


def handle_http_request(
    method: str,
    path: str,
    headers: Dict[str, str],
    admin_secret: str,
    engine: RealtimeCandleEngine,
    scanner: AdminLiveScanner,
    adapter: Optional[LiveMarketDataAdapter] = None,
    shutting_down: bool = False,
    require_connected: bool = False,
    rate_limiter: Optional[SlidingWindowRateLimiter] = None,
    client_ip: str = "unknown",
    metrics: Optional[MetricsRegistry] = None,
) -> Tuple[int, Dict[str, Any]]:
    """Framework-agnostic HTTP router enforcing server-side auth, rate limits & input validation."""
    if "?" in path:
        clean_path, qs = path.split("?", 1)
        params = urllib.parse.parse_qs(qs, keep_blank_values=False)
    else:
        clean_path, params = path, {}

    if clean_path == "/healthz":
        if shutting_down:
            return 503, {"status": "shutting_down"}
        return 200, {"status": "alive"}

    if clean_path == "/readyz":
        if shutting_down:
            return 503, {"status": "not_ready", "reason": "shutting_down"}
        if require_connected and (adapter is None or not adapter.health_status().connected):
            return 503, {"status": "not_ready", "reason": "upstream_disconnected"}
        return 200, {"status": "ready"}

    if clean_path == "/api/public/health":
        return 200, {"status": "ok", "public": True}

    if clean_path.startswith("/api/admin/"):
        if rate_limiter is not None:
            allowed, _rem = rate_limiter.allow(client_ip)
            if not allowed:
                if metrics is not None:
                    metrics.inc("rate_limit_blocked")
                return 429, {"error": "Too Many Requests"}

        auth_val = headers.get("Authorization") or headers.get("authorization")
        if not is_authorized_bearer(auth_val, admin_secret):
            return 401, {"error": "Unauthorized"}

        sym_raw = (params.get("symbol") or [""])[0]
        ok_sym, sym_norm = validate_symbol_param(sym_raw)
        if not ok_sym:
            return 400, {"error": sym_norm}

        if clean_path == "/api/admin/realtime" and method.upper() == "GET":
            payload = build_admin_realtime_payload(engine, scanner, adapter=adapter)
            if sym_norm:
                payload["quotes"] = {k: v for k, v in payload["quotes"].items() if k == sym_norm}
                payload["signals"] = [s for s in payload["signals"] if s.get("symbol") == sym_norm]
            return 200, payload
        if clean_path == "/api/admin/metrics" and method.upper() == "GET":
            snap = metrics.snapshot() if metrics is not None else {}
            return 200, {"metrics": snap, "alerts": evaluate_operational_alerts(snap)}
        return 404, {"error": "Not found"}

    return 404, {"error": "Not found"}


def create_admin_server(
    host: str = "127.0.0.1",
    port: int = 8080,
    admin_secret: str = "",
    engine: Optional[RealtimeCandleEngine] = None,
    scanner: Optional[AdminLiveScanner] = None,
    adapter: Optional[LiveMarketDataAdapter] = None,
    allowed_origins: Sequence[str] = DEFAULT_ALLOWED_ORIGINS,
    require_connected: bool = False,
    rate_limiter: Optional[SlidingWindowRateLimiter] = None,
    metrics: Optional[MetricsRegistry] = None,
) -> Tuple[http.server.ThreadingHTTPServer, Dict[str, Any]]:
    """Create a ThreadingHTTPServer with CORS restriction and graceful shutdown state."""
    eng = engine or RealtimeCandleEngine()
    scn = scanner or AdminLiveScanner()
    limiter = rate_limiter or SlidingWindowRateLimiter(max_requests=120, window_seconds=60.0)
    reg = metrics or MetricsRegistry()
    state = {"shutting_down": False}
    origins_set = {o.strip() for o in allowed_origins if o and o.strip() and o.strip() != "*"}

    class _Handler(http.server.BaseHTTPRequestHandler):
        def _send_cors(self) -> None:
            origin = self.headers.get("Origin", "").strip()
            if origin and origin in origins_set:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self) -> None:
            hdrs = {k: v for k, v in self.headers.items()}
            code, payload = handle_http_request(
                "GET",
                self.path,
                hdrs,
                admin_secret=admin_secret,
                engine=eng,
                scanner=scn,
                adapter=adapter,
                shutting_down=bool(state["shutting_down"]),
                require_connected=require_connected,
                rate_limiter=limiter,
                client_ip=self.client_address[0] if self.client_address else "unknown",
                metrics=reg,
            )
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self._send_cors()
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt: str, *args: Any) -> None:
            return None

    httpd = http.server.ThreadingHTTPServer((host, int(port)), _Handler)
    return httpd, state


def main() -> int:
    host = os.environ.get("ADMIN_HOST", "0.0.0.0")
    port = int(os.environ.get("ADMIN_PORT", "8080"))
    secret = os.environ.get("ADMIN_API_SECRET", "")
    origins_raw = os.environ.get("ALLOWED_ORIGINS", ",".join(DEFAULT_ALLOWED_ORIGINS))
    origins = [o.strip() for o in origins_raw.split(",") if o.strip()]
    httpd, state = create_admin_server(host=host, port=port, admin_secret=secret, allowed_origins=origins)

    def _graceful_stop(_signum: int, _frame: Any) -> None:
        state["shutting_down"] = True
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _graceful_stop)
    signal.signal(signal.SIGINT, _graceful_stop)
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
