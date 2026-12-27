"""Real-time momentum-breakout stock screener for NSE (India) stocks.

Supports Yahoo Finance (default) and Angel One SmartAPI (optional) across
15-minute, 1-hour, and daily timeframes.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import logging
import math
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
import pandas as pd
import requests

from providers import (
    IST,
    AngelOneProvider,
    MarketDataProvider,
    RateLimiter,
    YFinanceProvider,
    fetch_nse_all_equity_symbols,
    fetch_nse_fno_symbols,
    fetch_nse_young_ipo_symbols,
    install_secret_redaction_filter,
    now_ist,
    validate_candles,
)

# ---------------------------------------------------------------------------
# Central tunable configuration
# ---------------------------------------------------------------------------
CONFIG: Dict[str, Any] = {
    "ema_periods": (9, 21, 50, 200),
    "atr_period": 14,
    "min_bars": 210,
    "lookback_days": {
        "15m": 60,
        "1h": 180,
        "1d": 500,
        "1w": 1800,
    },
    "backtest_lookback_days": {
        "15m": 60,
        "1h": 365,
        "1d": 1000,
        "1w": 2500,
    },
    "backtest_60d_window_days": 60,
    # Backtest realism controls (Fix 13): entry timing, round-trip costs, and per-symbol cooldowns.
    "backtest": {
        "entry_mode": "next_open",   # "next_open" (bar after signal) or "close" (signal bar close)
        "cost_bps": 10.0,            # round-trip brokerage/slippage/STT deducted in bps (10 bps = 0.10%)
        "dedup_bars": {"1w": 4, "1d": 5, "1h": 8, "15m": 12},
        "nifty_symbol": "^NSEI",
    },
    "strong_close_min": 0.70,
    "contraction_ratio_max": 1.05,
    "contraction_baseline_bars": 30,
    "contraction_metric": "range",  # "range" (bar range) or "atr"
    "require_fresh_breakout": True,
    "fresh_breakout_lookback": 5,  # reject if any of the prior N bars already broke its N-bar high
    "breakout_mode": "both",       # "horizontal", "wedge", or "both"
    "watchlist_max_dist_pct": 2.0, # max % below breakout level for Coiling Watchlist
    # Require fresh_breakout inside Watchlist too so stale post-breakout names don't rank #1.
    "watchlist_require_fresh": True,
    "wedge": {
        "min_age": 4,
        "max_age": 60,
        "min_low_ratio": 0.995,          # late-half low >= 99.5% of early-half low (converging support)
        "max_range_contraction": 0.85,   # late-half avg bar range <= 85% of early-half avg bar range
    },
    "volume_mult_min": 1.5,
    "volume_avg_bars": 20,
    "bonus": {
        "ema_hug_pct": 1.0,           # % distance of coil closes from EMA9
        "ema_hug_min_fraction": 0.60, # fraction of coil bars hugging EMA9
        "ema_spread_max_pct": 1.0,    # |EMA9 - EMA21| / close %
        "flat_top_band_pct": 0.30,    # (max coil high - min coil high) / max coil high %
        "expansion_mult_min": 1.50,   # breakout range >= 1.5x avg coil range
    },
    "timeframes": {
        "15m": {
            "trend_mode": "ema_stack",  # EMA9 > EMA21 > EMA50 > EMA200
            "ema_rising_lookback": 10,
            "breakout_lookback": 40,
            "max_ext_ema21_pct": 3.0,
            "coil_bars": 12,
            "coil_max_range_pct": 1.5,
            "require_coil": True,
        },
        "1h": {
            "trend_mode": "ema_stack",  # EMA9 > EMA21 > EMA50 > EMA200
            "ema_rising_lookback": 10,
            "breakout_lookback": 20,
            "max_ext_ema21_pct": 6.0,
            "coil_bars": 8,
            "coil_max_range_pct": 3.5,
            "require_coil": True,
        },
        "1d": {
            "trend_mode": "close_above_50_200",  # close > EMA50 > EMA200
            "ema_rising_lookback": 5,
            "breakout_lookback": 60,
            "max_ext_ema21_pct": 13.0,
            "coil_bars": 10,
            "coil_max_range_pct": 6.0,
            "require_coil": False,  # Bonus on 1d by default, switchable here
        },
        "1w": {
            "trend_mode": "close_above_50_200",  # close > EMA50 > EMA200 (IPO fallback when < min_bars)
            "ema_rising_lookback": 4,
            "breakout_lookback": 26,
            "max_ext_ema21_pct": 25.0,
            "coil_bars": 6,
            "coil_max_range_pct": 12.0,
            "require_coil": False,  # Bonus on 1w by default, switchable here
        },
    },
    "rate_limit": {
        "min_interval_sec": 0.40,
        "max_per_second": 3,
        "max_per_minute": 120,
        "max_retries": 4,
        "retry_base_delay": 1.5,
    },
    "market_hours": {
        "open_hour": 9,
        "open_minute": 15,
        "close_hour": 15,
        "close_minute": 30,
    },
    "default_scan_interval_sec": 180,
    # Wait N seconds after a completed 15m/1h bar close before querying REST (limits per-boundary polling).
    "rest_bar_delay_seconds": 5,
    "cache_dir": "cache",
    "cache_format": "parquet",
    "signals_log_csv": "signals_log.csv",
    "default_fno_file": "docs/data/lists/fno_symbols.txt",
    # Separate universes (kept completely distinct from F&O):
    "default_all_nse_file": "all_nse_symbols.txt",
    "default_young_ipo_file": "docs/data/lists/young_ipo_symbols.txt",
    # Adaptive 3..N bar coil lookback minimum & Young IPO bar warmup thresholds.
    "coil_min_bars": 3,
    "min_daily_ipo_bars": 20,  # Allow fresh Young IPOs with >= 20 daily sessions on 1d using adaptive lookback
    "min_hourly_ipo_bars": 20,  # Allow fresh Young IPOs with >= 20 hourly bars on 1h using adaptive lookback
    "min_weekly_bars": 40,
}

DEFAULT_SYMBOLS: List[str] = [
    "HAL",
    "DIVISLAB",
    "TRENT",
    "FORCEMOT",
    "RELIANCE",
    "TCS",
    "HDFCBANK",
    "INFY",
    "ICICIBANK",
    "SBIN",
    "BHARTIARTL",
    "LT",
    "AXISBANK",
    "KOTAKBANK",
    "BAJFINANCE",
    "MARUTI",
    "SUNPHARMA",
    "TITAN",
    "ULTRACEMCO",
    "M&M",
    "NTPC",
    "POWERGRID",
    "TMPV",
    "TATASTEEL",
    "BEL",
    "MAZDOCK",
    "COCHINSHIP",
    "SOLARINDS",
    "PERSISTENT",
    "COFORGE",
    "DIXON",
    "POLYCAB",
    "CUMMINSIND",
    "ABB",
    "SIEMENS",
    "BHEL",
    "TVSMOTOR",
    "EICHERMOT",
    "INDIGO",
    "DLF",
    "ETERNAL",
    "APOLLOHOSP",
    "CHOLAFIN",
    "SHRIRAMFIN",
    "PFC",
    "RECLTD",
    "VBL",
    "MAXHEALTH",
    "MCX",
    "BSE",
    "MOTILALOFS",
    "UNOMINDA",
    "ENRIN",
    "ACUTAAS",
    "ATHERENERG",
]

logger = logging.getLogger("screener")


@dataclass
class RuleEval:
    """Evaluation result for a single symbol and timeframe on a given bar."""

    symbol: str
    timeframe: str
    timestamp: pd.Timestamp
    close: float
    pct_change: float
    ext_ema21_pct: float
    breakout_level: float
    coil_width_pct: float
    coil_bars: int
    contraction_ratio: Optional[float]
    strong_close_ratio: float
    vol_ratio: float
    passed_required: bool
    failed_rules: List[str] = field(default_factory=list)
    rule_details: Dict[str, str] = field(default_factory=dict)
    bonuses: Dict[str, bool] = field(default_factory=dict)
    quality_score: int = 0
    is_new: bool = False
    setup_type: str = "horizontal"
    wedge_coords: Optional[Dict[str, Any]] = None
    is_coiling_watchlist: bool = False
    dist_to_breakout_pct: float = 0.0
    is_forming: bool = False
    confirmed: Optional[bool] = None
    rvol_ratio: Optional[float] = None
    coil_low: float = 0.0
    risk_pct: float = 0.0
    coil_dry_vol: bool = False
    coil_vol_ratio: float = 1.0
    is_tight_coil: bool = False
    is_fresh: bool = True
    readiness_score: int = 0
    rsi14: Optional[float] = None


def setup_logging(verbose: bool = False) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    install_secret_redaction_filter()
    # Keep third-party HTTP/SDK chatter quiet unless verbose.
    if not verbose:
        logging.getLogger("urllib3").setLevel(logging.WARNING)
        logging.getLogger("yfinance").setLevel(logging.ERROR)


def load_symbols_file(path: Path) -> List[str]:
    """Read symbol list from text file (# comments, blank lines ignored)."""
    if not path.exists():
        raise FileNotFoundError(f"Symbols file not found: {path}")
    symbols: List[str] = []
    seen: Set[str] = set()
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip().upper()
        if not line:
            continue
        if line.endswith(".NS"):
            line = line[:-3]
        elif line.endswith("-EQ"):
            line = line[:-3]
        if line not in seen:
            seen.add(line)
            symbols.append(line)
    return symbols


def is_market_open(now: Optional[dt.datetime] = None, cfg: Dict[str, Any] = CONFIG) -> bool:
    """Return True if current IST time is within Mon-Fri 09:15-15:30."""
    cur = now or now_ist()
    if cur.weekday() >= 5:
        return False
    # M-12: Honor NSE holiday calendar when checking market hours
    try:
        from snapshot_pipeline import load_nse_holidays
        if cur.strftime("%Y-%m-%d") in load_nse_holidays(Path("nse_holidays.json")):
            return False
    except Exception:
        pass
    mh = cfg["market_hours"]
    cur_min = cur.hour * 60 + cur.minute
    open_min = mh["open_hour"] * 60 + mh["open_minute"]
    close_min = mh["close_hour"] * 60 + mh["close_minute"]
    return open_min <= cur_min <= close_min


def bar_close_dt(
    bar_ts: pd.Timestamp,
    timeframe: str,
    cfg: Dict[str, Any] = CONFIG,
) -> dt.datetime:
    """Return the IST datetime at which ``bar_ts`` completes closing."""
    last_dt = (
        bar_ts.to_pydatetime().replace(tzinfo=IST)
        if bar_ts.tzinfo is None
        else bar_ts.to_pydatetime().astimezone(IST)
    )
    mh = cfg["market_hours"]
    close_time = dt.time(mh["close_hour"], mh["close_minute"])

    if timeframe == "15m":
        return last_dt + dt.timedelta(minutes=15)
    if timeframe == "1h":
        if last_dt.hour == 15 and last_dt.minute == 15:
            return dt.datetime.combine(last_dt.date(), close_time, tzinfo=IST)
        return last_dt + dt.timedelta(hours=1)
    if timeframe == "1d":
        return dt.datetime.combine(last_dt.date(), close_time, tzinfo=IST)
    if timeframe == "1w":
        week_start = last_dt.date() - dt.timedelta(days=last_dt.weekday())
        week_friday = week_start + dt.timedelta(days=4)
        return dt.datetime.combine(week_friday, close_time, tzinfo=IST)
    raise ValueError(f"Unsupported timeframe: {timeframe}")


def is_bar_closed_at(
    bar_ts: pd.Timestamp,
    timeframe: str,
    now: Optional[dt.datetime] = None,
    cfg: Dict[str, Any] = CONFIG,
) -> bool:
    """Return True if ``bar_ts`` has completed closing as of ``now`` (IST)."""
    cur = now or now_ist()
    cur = cur.replace(tzinfo=IST) if cur.tzinfo is None else cur.astimezone(IST)
    return cur >= bar_close_dt(bar_ts, timeframe, cfg)


def drop_open_bar(
    df: pd.DataFrame,
    timeframe: str,
    now: Optional[dt.datetime] = None,
    cfg: Dict[str, Any] = CONFIG,
) -> pd.DataFrame:
    """Drop the latest bar if it is still forming as of ``now`` (IST).

    Handles NSE session boundaries explicitly:
    - 15m: bar at T covers [T, T+15m), closed when now >= T+15m.
    - 1h:  bars at 09:15..14:15 cover 60m; the 15:15 bar covers [15:15, 15:30) (15m).
    - 1d:  daily bar closes at 15:30 IST on that date.
    """
    if df is None or df.empty:
        return df
    if not is_bar_closed_at(df.index[-1], timeframe, now=now, cfg=cfg):
        return df.iloc[:-1]
    return df


def reconstruct_daily_asof(
    daily_df: pd.DataFrame,
    intraday_df: Optional[pd.DataFrame],
    asof: dt.datetime,
    intraday_timeframe: str = "1h",
    cfg: Dict[str, Any] = CONFIG,
) -> pd.DataFrame:
    """Rebuild the ``asof`` date daily bar from CLOSED intraday candles <= ``asof`` (H-07)."""
    if daily_df is None or daily_df.empty or intraday_df is None or intraday_df.empty:
        return daily_df
    asof_date = asof.date()
    cand = intraday_df[(intraday_df.index.date == asof_date) & (intraday_df.index <= pd.Timestamp(asof))]
    if cand.empty:
        return daily_df
    closed_mask = [is_bar_closed_at(ts, intraday_timeframe, now=asof, cfg=cfg) for ts in cand.index]
    day_intraday = cand.iloc[[i for i, ok in enumerate(closed_mask) if ok]]
    if day_intraday.empty:
        return daily_df
    day_ts = pd.Timestamp(asof_date, tz=IST)
    out = daily_df.copy()
    out.loc[day_ts, ["open", "high", "low", "close", "volume"]] = [
        float(day_intraday["open"].iloc[0]),
        float(day_intraday["high"].max()),
        float(day_intraday["low"].min()),
        float(day_intraday["close"].iloc[-1]),
        float(day_intraday["volume"].sum()),
    ]
    return out.sort_index()


def compute_indicators(df: pd.DataFrame, cfg: Dict[str, Any] = CONFIG) -> pd.DataFrame:
    """Add EMA 9/21/50/200 (ewm_v1, adjust=False seed), True Range, ATR(14), bar range, and 20-bar avg volume.

    Note (M-05): Scanner retains pandas ewm(adjust=False) seeding as canonical v1
    (distinct from SMA-seeded EMAs in IPO Base).
    """
    out = df.copy()
    for span in cfg["ema_periods"]:
        out[f"ema{span}"] = out["close"].ewm(span=span, adjust=False).mean()

    prev_close = out["close"].shift(1)
    tr = pd.concat(
        [
            out["high"] - out["low"],
            (out["high"] - prev_close).abs(),
            (out["low"] - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)
    out["tr"] = tr
    out["atr14"] = tr.ewm(alpha=1.0 / cfg["atr_period"], adjust=False).mean()
    out["bar_range"] = out["high"] - out["low"]
    out["vol_avg20"] = out["volume"].shift(1).rolling(cfg["volume_avg_bars"]).mean()

    delta = out["close"].diff()
    gain = delta.clip(lower=0.0).ewm(alpha=1.0 / 14.0, adjust=False).mean()
    loss = (-delta).clip(lower=0.0).ewm(alpha=1.0 / 14.0, adjust=False).mean()
    rs = gain / loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = rsi.where(loss > 0.0, np.where(gain > 0.0, 100.0, 50.0))
    out["rsi14"] = rsi
    return out


def _detect_wedge_breakout(
    df_ind: pd.DataFrame,
    idx: int,
    n_bo: int,
    cfg: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Detect a fresh close breaking above a descending wedge/flag upper trendline."""
    w_cfg = cfg.get("wedge", {})
    min_age = int(w_cfg.get("min_age", 4))
    max_age = int(w_cfg.get("max_age", 20))
    min_low_ratio = float(w_cfg.get("min_low_ratio", 0.995))
    max_rng_contr = float(w_cfg.get("max_range_contraction", 0.85))

    if idx < n_bo or idx < min_age + 2:
        return None

    sub_highs = df_ind["high"].iloc[idx - n_bo : idx].to_numpy(dtype=float)
    peak_rel = int(np.argmax(sub_highs))
    peak_idx = (idx - n_bo) + peak_rel
    age = idx - peak_idx
    if age < min_age or age > max_age:
        return None

    peak_h = float(df_ind["high"].iloc[peak_idx])
    best_slope: Optional[float] = None
    best_k = peak_idx + 2
    for k in range(peak_idx + 2, idx):
        slope = (float(df_ind["high"].iloc[k]) - peak_h) / (k - peak_idx)
        if best_slope is None or slope > best_slope:
            best_slope = slope
            best_k = k

    if best_slope is None or best_slope >= 0:
        return None

    trendline_today = peak_h + best_slope * age
    prev_line = peak_h + best_slope * (age - 1)
    c = float(df_ind["close"].iloc[idx])
    prev_c = float(df_ind["close"].iloc[idx - 1])
    prev_h = float(df_ind["high"].iloc[idx - 1])

    if not (c > trendline_today and c > prev_h and prev_c <= prev_line + 1e-6):
        return None

    mid = peak_idx + age // 2
    if mid <= peak_idx or mid >= idx:
        return None
    low_early = float(df_ind["low"].iloc[peak_idx:mid].min())
    low_late = float(df_ind["low"].iloc[mid:idx].min())
    if low_late < low_early * min_low_ratio:
        return None

    rng_early = float(df_ind["bar_range"].iloc[peak_idx:mid].mean())
    rng_late = float(df_ind["bar_range"].iloc[mid:idx].mean())
    rng_ratio = rng_late / rng_early if rng_early > 0 else float("inf")
    if rng_ratio > max_rng_contr:
        return None

    return {
        "line_today": trendline_today,
        "peak_idx": peak_idx,
        "peak_high": peak_h,
        "touch_idx": best_k,
        "low_early": low_early,
        "low_late": low_late,
        "rng_ratio": rng_ratio,
        "age": age,
    }


def compute_same_tod_rvol(
    intraday_15m: Optional[pd.DataFrame],
    target_ts: pd.Timestamp,
    sessions: int = 20,
) -> Optional[float]:
    """Compute time-of-day adjusted relative volume using cumulative 15m volume up to ``target_ts.time()``."""
    if intraday_15m is None or intraday_15m.empty or not isinstance(intraday_15m.index, pd.DatetimeIndex):
        return None
    ts_ist = target_ts.tz_localize(IST) if target_ts.tzinfo is None else target_ts.tz_convert(IST)
    t_date = ts_ist.date()
    t_time = ts_ist.time()

    # M-07: Normalize intraday index to IST before comparing .date / .time
    idx_ist = intraday_15m.index.tz_localize(IST) if intraday_15m.index.tz is None else intraday_15m.index.tz_convert(IST)
    sub = intraday_15m[(idx_ist.date <= t_date) & (idx_ist.time <= t_time)]
    if sub.empty:
        return None
    sub_idx_ist = idx_ist[(idx_ist.date <= t_date) & (idx_ist.time <= t_time)]
    daily_cum = sub["volume"].groupby(sub_idx_ist.date).sum()
    if t_date not in daily_cum.index:
        return None
    cur_cum = float(daily_cum.loc[t_date])
    prior = daily_cum[daily_cum.index < t_date].tail(max(1, int(sessions)))
    if prior.empty:
        return None
    mean_prior = float(prior.mean())
    if mean_prior <= 0:
        return None
    return cur_cum / mean_prior


def evaluate_bar_at(
    df_ind: pd.DataFrame,
    idx: int,
    symbol: str,
    timeframe: str,
    cfg: Dict[str, Any] = CONFIG,
    require_volume: bool = False,
    require_coil_override: Optional[bool] = None,
    eval_now: Optional[dt.datetime] = None,
    intraday_15m_df: Optional[pd.DataFrame] = None,
) -> Optional[RuleEval]:
    """Evaluate all required and bonus breakout rules at bar index ``idx`` without look-ahead."""
    tf_cfg = cfg["timeframes"][timeframe]
    coil_k = int(tf_cfg["coil_bars"])
    min_k = min(coil_k, max(2, int(cfg.get("coil_min_bars", 3))))
    base_bars = int(cfg["contraction_baseline_bars"])
    n_rise = int(tf_cfg["ema_rising_lookback"])
    tf_n_bo = int(tf_cfg["breakout_lookback"])
    if timeframe == "1d":
        min_bars_req = min(int(cfg["min_bars"]), int(cfg.get("min_daily_ipo_bars", 20)))
        n_bo = min(tf_n_bo, max(1, idx))
        needed = max(min_bars_req, min_k + 5 + 1, n_rise + 1)
    elif timeframe == "1h":
        min_bars_req = min(int(cfg["min_bars"]), int(cfg.get("min_hourly_ipo_bars", 20)))
        n_bo = min(tf_n_bo, max(1, idx))
        needed = max(min_bars_req, min_k + 5 + 1, n_rise + 1)
    elif timeframe == "1w":
        min_bars_req = min(int(cfg["min_bars"]), int(cfg.get("min_weekly_bars", 40)))
        n_bo = tf_n_bo
        needed = max(min_bars_req, min_k + base_bars + 1, n_bo + 1, n_rise + 1)
    else:
        min_bars_req = int(cfg["min_bars"])
        n_bo = tf_n_bo
        needed = max(min_bars_req, min_k + base_bars + 1, n_bo + 1, n_rise + 1)

    if idx < needed - 1 or idx >= len(df_ind):
        return None

    row = df_ind.iloc[idx]
    prev_row = df_ind.iloc[idx - 1]
    close = float(row["close"])
    high = float(row["high"])
    low = float(row["low"])
    volume = float(row["volume"])
    ema9 = float(row["ema9"])
    ema21 = float(row["ema21"])
    ema50 = float(row["ema50"])
    ema200 = float(row["ema200"])

    if close <= 0 or ema21 <= 0:
        return None

    pct_change = (close - float(prev_row["close"])) / float(prev_row["close"]) * 100.0
    ext_ema21_pct = (close - ema21) / ema21 * 100.0

    # 1. Trend (for Young IPOs/shorter histories on 1d/1w/1h < min_bars, validate against EMA50 / EMA21 cleanly)
    is_ipo_short = timeframe in ("1d", "1w", "1h") and (idx + 1 < int(cfg["min_bars"]))
    if tf_cfg["trend_mode"] == "ema_stack":
        if is_ipo_short:
            if idx + 1 >= 50:
                trend_ok = ema9 > ema21 > ema50
                trend_detail = f"EMA9={ema9:.2f},21={ema21:.2f},50={ema50:.2f} (IPO<{cfg['min_bars']}b)"
            else:
                trend_ok = close > ema21
                trend_detail = f"C={close:.2f},EMA21={ema21:.2f} (young<{cfg['min_bars']}b)"
        else:
            trend_ok = ema9 > ema21 > ema50 > ema200
            trend_detail = f"EMA9={ema9:.2f},21={ema21:.2f},50={ema50:.2f},200={ema200:.2f}"
    elif is_ipo_short:
        if idx + 1 >= 50:
            trend_ok = close > ema50
            trend_detail = f"C={close:.2f},EMA50={ema50:.2f} (IPO<{cfg['min_bars']}b)"
        else:
            trend_ok = close > ema21
            trend_detail = f"C={close:.2f},EMA21={ema21:.2f} (young<{cfg['min_bars']}b)"
    else:
        trend_ok = close > ema50 > ema200
        trend_detail = f"C={close:.2f},EMA50={ema50:.2f},EMA200={ema200:.2f}"

    # 2. EMAs rising (for very young IPOs < 50 bars, EMA50 isn't warmed up yet so check EMA21 slope only)
    ema21_prev = float(df_ind["ema21"].iloc[idx - n_rise])
    ema50_prev = float(df_ind["ema50"].iloc[idx - n_rise])
    if is_ipo_short and idx + 1 < 50:
        emas_rising_ok = ema21 > ema21_prev
        rising_detail = f"EMA21 {ema21_prev:.2f}->{ema21:.2f} ({n_rise}b, young<50b)"
    else:
        emas_rising_ok = (ema21 > ema21_prev) and (ema50 > ema50_prev)
        rising_detail = (
            f"EMA21 {ema21_prev:.2f}->{ema21:.2f}, EMA50 {ema50_prev:.2f}->{ema50:.2f} ({n_rise}b)"
        )

    # 3. Breakout: horizontal N-bar high and/or descending wedge/flag upper trendline
    horiz_level = float(df_ind["high"].iloc[idx - n_bo : idx].max())
    horiz_ok = close > horiz_level
    wedge_info = _detect_wedge_breakout(df_ind, idx, n_bo=n_bo, cfg=cfg)
    wedge_ok = wedge_info is not None

    b_mode = str(cfg.get("breakout_mode", "both")).lower()
    if b_mode == "horizontal":
        breakout_ok = horiz_ok
        setup_type = "horizontal"
        breakout_level = horiz_level
        breakout_detail = f"actual={close:.2f}, need > {n_bo}bH={horiz_level:.2f}"
    elif b_mode == "wedge":
        breakout_ok = wedge_ok
        setup_type = "wedge"
        breakout_level = float(wedge_info["line_today"]) if wedge_info else horiz_level
        breakout_detail = (
            f"actual={close:.2f}, wedgeLine={breakout_level:.2f} (peak={wedge_info['peak_high']:.2f}, contr={wedge_info['rng_ratio']:.2f})"
            if wedge_info
            else f"no converging wedge breakout (60/NbH={horiz_level:.2f})"
        )
    else:  # "both"
        if horiz_ok:
            breakout_ok = True
            setup_type = "horizontal"
            breakout_level = horiz_level
            breakout_detail = f"actual={close:.2f}, need > {n_bo}bH={horiz_level:.2f}"
        elif wedge_ok and wedge_info is not None:
            breakout_ok = True
            setup_type = "wedge"
            breakout_level = float(wedge_info["line_today"])
            breakout_detail = (
                f"actual={close:.2f} > wedgeLine={breakout_level:.2f} "
                f"(peak={wedge_info['peak_high']:.2f}, contr={wedge_info['rng_ratio']:.2f})"
            )
        else:
            breakout_ok = False
            setup_type = "horizontal"
            breakout_level = horiz_level
            breakout_detail = f"actual={close:.2f}, need > {n_bo}bH={horiz_level:.2f} or wedge"

    wedge_coords: Optional[Dict[str, Any]] = None
    if wedge_info is not None:
        p_idx = wedge_info["peak_idx"]
        wedge_coords = {
            "x_start": df_ind.index[p_idx],
            "x_end": df_ind.index[idx],
            "upper_y0": wedge_info["peak_high"],
            "upper_y1": wedge_info["line_today"],
            "lower_y0": wedge_info["low_early"],
            "lower_y1": wedge_info["low_late"],
        }

    # 3b. Fresh breakout check: ensure recent prior bars hadn't already broken out
    fresh_lb = int(cfg.get("fresh_breakout_lookback", 5))
    prior_bo_bar: Optional[str] = None
    if fresh_lb > 0 and idx >= fresh_lb + 5:
        for prev_i in range(max(5, idx - fresh_lb), idx):
            if prev_i - tf_n_bo < 0 and timeframe != "1d":
                continue
            prev_c = float(df_ind["close"].iloc[prev_i])
            prev_hi = float(df_ind["high"].iloc[max(0, prev_i - tf_n_bo) : prev_i].max())
            if prev_c > prev_hi:
                prior_bo_bar = df_ind.index[prev_i].strftime("%Y-%m-%d %H:%M") if timeframe not in ("1d", "1w") else df_ind.index[prev_i].strftime("%Y-%m-%d")
                break
    fresh_ok = prior_bo_bar is None
    fresh_detail = (
        f"no prior breakout in last {fresh_lb}b"
        if fresh_ok
        else f"already broke out on {prior_bo_bar}"
    )

    # 4. Not extended above EMA21
    max_ext = float(tf_cfg["max_ext_ema21_pct"])
    not_ext_ok = ext_ema21_pct <= max_ext
    ext_detail = f"actual={ext_ema21_pct:.2f}%, need <= {max_ext:.1f}%"

    # 5. Strong close
    bar_rng = high - low
    strong_close_ratio = (close - low) / bar_rng if bar_rng > 0 else 0.0
    strong_min = float(cfg["strong_close_min"])
    strong_ok = strong_close_ratio >= strong_min
    strong_detail = f"actual={strong_close_ratio:.2f}, need >= {strong_min:.2f}"

    # 6 & 7. Tight coil across adaptive 3..N bars (prefers full N if tight, else longest tight K in [3..N])
    max_coil_pct = float(tf_cfg["coil_max_range_pct"])
    max_contraction = float(cfg["contraction_ratio_max"])
    metric_col = "atr14" if cfg["contraction_metric"] == "atr" else "bar_range"
    max_valid_k = min(coil_k, max(min_k, idx - 5) if timeframe in ("1d", "1h") and idx < base_bars + min_k else (idx - base_bars))
    fallback_k = max(min_k, max_valid_k)

    def _eval_coil_window(k: int) -> Tuple[pd.DataFrame, pd.DataFrame, float, float, float, Optional[float], float, bool, bool]:
        c_df = df_ind.iloc[idx - k : idx]
        b_start = max(0, idx - k - base_bars)
        b_df = df_ind.iloc[b_start : idx - k]
        c_hi = float(c_df["high"].max())
        c_lo = float(c_df["low"].min())
        # M-04: Measure coil width against pre-breakout coil reference close (not breakout bar close)
        c_ref = float(c_df["close"].iloc[-1]) if "close" in c_df.columns and not c_df.empty else close
        c_denom = c_ref if c_ref > 0 else close
        c_w = (c_hi - c_lo) / c_denom * 100.0
        r_ok = c_w <= max_coil_pct
        c_m = float(c_df[metric_col].mean())
        b_m = float(b_df[metric_col].mean()) if not b_df.empty else 0.0
        raw_contr = c_m / b_m if b_m > 0 else None
        contr: Optional[float] = raw_contr if (raw_contr is not None and math.isfinite(raw_contr)) else None
        k_ok = bool(contr is not None and contr < max_contraction)
        return c_df, b_df, c_hi, c_lo, c_w, contr, float(c_df["high"].min()), r_ok, k_ok

    chosen = None
    for cand_k in range(max(min_k, max_valid_k), min_k - 1, -1):
        res_k = _eval_coil_window(cand_k)
        if cand_k == max(min_k, max_valid_k):
            default_res = (cand_k, res_k)
        if res_k[7] and res_k[8]:
            chosen = (cand_k, res_k)
            break

    if chosen is None:
        chosen_k, res_k = default_res
    else:
        chosen_k, res_k = chosen

    coil, baseline, coil_high, coil_low, coil_width_pct, contraction_ratio, coil_high_min, coil_range_ok, coil_contract_ok = res_k
    coil_k = chosen_k
    coil_range_detail = f"actual={coil_width_pct:.2f}%, need <= {max_coil_pct:.1f}% ({coil_k}b)"
    contract_detail = (
        f"actual={contraction_ratio:.2f}, need < {max_contraction:.2f}"
        if contraction_ratio is not None
        else f"actual=N/A (baseline range 0), need < {max_contraction:.2f}"
    )

    # Volume check (optional flag): on forming bars, prefer time-of-day adjusted RVol from 15m cumulative volume
    vol_avg = float(row["vol_avg20"]) if pd.notna(row["vol_avg20"]) else 0.0
    vol_ratio = volume / vol_avg if vol_avg > 0 else 0.0

    bar_ts = df_ind.index[idx]
    is_forming = (
        eval_now is not None
        and idx == len(df_ind) - 1
        and not is_bar_closed_at(bar_ts, timeframe, now=eval_now, cfg=cfg)
    )
    rvol_ratio: Optional[float] = None
    vol_src = df_ind if timeframe == "15m" else (intraday_15m_df if timeframe in ("1h", "1d") else None)
    if vol_src is not None and not vol_src.empty:
        if eval_now is not None and bar_ts.date() == (eval_now.astimezone(IST) if eval_now.tzinfo else eval_now.replace(tzinfo=IST)).date():
            close_cap = dt.datetime.combine(bar_ts.date(), dt.time(15, 29), tzinfo=IST)
            now_ist_dt = eval_now.astimezone(IST) if eval_now.tzinfo else eval_now.replace(tzinfo=IST)
            ref_ts = bar_ts if timeframe == "15m" else pd.Timestamp(min(now_ist_dt, close_cap))
        else:
            ref_ts = bar_ts if timeframe == "15m" else pd.Timestamp(dt.datetime.combine(bar_ts.date(), dt.time(15, 29), tzinfo=IST))
        rvol_ratio = compute_same_tod_rvol(vol_src, ref_ts, sessions=int(cfg["volume_avg_bars"]))

    effective_vol = rvol_ratio if (is_forming and rvol_ratio is not None) else vol_ratio
    vol_mult = float(cfg["volume_mult_min"])
    vol_ok = effective_vol > vol_mult
    if rvol_ratio is not None:
        vol_detail = f"RVol={rvol_ratio:.2f}x VolX={vol_ratio:.2f}x, need > {vol_mult:.1f}x"
    else:
        vol_detail = f"actual={vol_ratio:.2f}x, need > {vol_mult:.1f}x"

    # Bonus signals (3 structural bonuses -> quality score 0-3)
    bonus_cfg = cfg["bonus"]
    hug_pct = float(bonus_cfg["ema_hug_pct"])
    hug_frac = float(((coil["close"] - coil["ema9"]).abs() / coil["ema9"] * 100.0 <= hug_pct).mean())
    ema_spread_pct = abs(ema9 - ema21) / close * 100.0
    bonus_hug = (hug_frac >= float(bonus_cfg["ema_hug_min_fraction"])) and (
        ema_spread_pct <= float(bonus_cfg["ema_spread_max_pct"])
    )

    coil_high_min = float(coil["high"].min())
    flat_top_pct = (coil_high - coil_high_min) / coil_high * 100.0 if coil_high > 0 else float("inf")
    bonus_flat_top = flat_top_pct <= float(bonus_cfg["flat_top_band_pct"])

    avg_coil_range = float(coil["bar_range"].mean())
    expansion_ratio = bar_rng / avg_coil_range if avg_coil_range > 0 else 0.0
    bonus_expansion = expansion_ratio >= float(bonus_cfg["expansion_mult_min"])

    bonuses = {
        "hug_ema": bonus_hug,
        "flat_top": bonus_flat_top,
        "expansion": bonus_expansion,
        "volume": vol_ok,
    }
    if not (require_coil_override if require_coil_override is not None else tf_cfg["require_coil"]):
        bonuses["coil_range"] = coil_range_ok
        bonuses["coil_contraction"] = coil_contract_ok

    quality_score = int(bonus_hug) + int(bonus_flat_top) + int(bonus_expansion)

    require_coil = require_coil_override if require_coil_override is not None else bool(tf_cfg["require_coil"])
    checks: List[Tuple[str, bool, str]] = [
        ("trend", trend_ok, trend_detail),
        ("emas_rising", emas_rising_ok, rising_detail),
        ("breakout", breakout_ok, breakout_detail),
        ("not_extended", not_ext_ok, ext_detail),
        ("strong_close", strong_ok, strong_detail),
    ]
    if require_coil:
        checks.append(("coil_range", coil_range_ok, coil_range_detail))
        checks.append(("coil_contraction", coil_contract_ok, contract_detail))
    if cfg.get("require_fresh_breakout", False):
        checks.append(("fresh_breakout", fresh_ok, fresh_detail))
    if require_volume:
        checks.append(("volume", vol_ok, vol_detail))

    failed = [name for name, ok, _ in checks if not ok]
    # Note: breakout `volume` is optional unless --volume / require_volume=True is set,
    # and does NOT count toward `readiness_score` (Ready n/4 tracks only the 4 pre-breakout
    # coil tightness checks below). Format optional non-passing volume as WARN rather than FAIL
    # so rule_details stays consistent with failed_rules.
    vol_status = "PASS" if vol_ok else ("FAIL" if require_volume else "WARN (optional)")
    all_details = {
        "trend": f"{'PASS' if trend_ok else 'FAIL'} ({trend_detail})",
        "emas_rising": f"{'PASS' if emas_rising_ok else 'FAIL'} ({rising_detail})",
        "breakout": f"{'PASS' if breakout_ok else 'FAIL'} ({breakout_detail})",
        "fresh_breakout": f"{'PASS' if fresh_ok else 'FAIL'} ({fresh_detail})",
        "not_extended": f"{'PASS' if not_ext_ok else 'FAIL'} ({ext_detail})",
        "strong_close": f"{'PASS' if strong_ok else 'FAIL'} ({strong_detail})",
        "coil_range": f"{'PASS' if coil_range_ok else 'FAIL'} ({coil_range_detail})",
        "coil_contraction": f"{'PASS' if coil_contract_ok else 'FAIL'} ({contract_detail})",
        "volume": f"{vol_status} ({vol_detail})",
    }

    dist_to_breakout_pct = (breakout_level - close) / close * 100.0 if close > 0 else 0.0
    max_watch_dist = float(cfg.get("watchlist_max_dist_pct", 2.0))
    is_tight_coil = bool(coil_range_ok and coil_contract_ok)
    coil_avg_v = float(coil["volume"].mean()) if "volume" in coil.columns else 0.0
    base_avg_v = float(baseline["volume"].mean()) if "volume" in baseline.columns else 0.0
    coil_vol_ratio = coil_avg_v / base_avg_v if base_avg_v > 0 else 1.0
    coil_dry_vol = bool(base_avg_v > 0 and coil_avg_v < base_avg_v)

    entry_ref = close if breakout_ok else breakout_level
    risk_pct = (entry_ref - coil_low) / entry_ref * 100.0 if (entry_ref > 0 and coil_low > 0) else 0.0

    # Structural tightness readiness (0-4): quiet coil absorption + tight contraction + compact box + EMA9 hug.
    # Breakout volume is intentionally excluded from Ready n/4 (checked via vol_ratio/rvol_ratio separately).
    readiness_score = (
        int(contraction_ratio is not None and contraction_ratio <= 0.85)
        + int(coil_width_pct <= max_coil_pct * 0.80)
        + int(coil_dry_vol)
        + int(hug_frac >= float(bonus_cfg["ema_hug_min_fraction"]))
    )

    watch_fresh_ok = (not cfg.get("require_fresh_breakout", False)) or (not cfg.get("watchlist_require_fresh", True)) or fresh_ok
    is_coiling_watchlist = (
        (not breakout_ok)
        and trend_ok
        and emas_rising_ok
        and not_ext_ok
        and coil_range_ok
        and coil_contract_ok
        and watch_fresh_ok
        and (0.0 <= dist_to_breakout_pct <= max_watch_dist)
    )

    return RuleEval(
        symbol=symbol,
        timeframe=timeframe,
        timestamp=df_ind.index[idx],
        close=close,
        pct_change=pct_change,
        ext_ema21_pct=ext_ema21_pct,
        breakout_level=breakout_level,
        coil_width_pct=coil_width_pct,
        coil_bars=coil_k,
        contraction_ratio=contraction_ratio,
        strong_close_ratio=strong_close_ratio,
        vol_ratio=vol_ratio,
        passed_required=(len(failed) == 0),
        failed_rules=failed,
        rule_details=all_details,
        bonuses=bonuses,
        quality_score=quality_score,
        setup_type=setup_type,
        wedge_coords=wedge_coords,
        is_coiling_watchlist=is_coiling_watchlist,
        dist_to_breakout_pct=dist_to_breakout_pct,
        is_forming=is_forming,
        confirmed=(not is_forming),
        rvol_ratio=rvol_ratio,
        coil_low=coil_low,
        risk_pct=risk_pct,
        coil_dry_vol=coil_dry_vol,
        coil_vol_ratio=coil_vol_ratio,
        is_tight_coil=is_tight_coil,
        is_fresh=fresh_ok,
        readiness_score=readiness_score,
        rsi14=(float(row["rsi14"]) if "rsi14" in df_ind.columns and pd.notna(row["rsi14"]) else None),
    )


def evaluate_latest_bar(
    df: pd.DataFrame,
    symbol: str,
    timeframe: str,
    cfg: Dict[str, Any] = CONFIG,
    closed_only: bool = False,
    now: Optional[dt.datetime] = None,
    require_volume: bool = False,
    require_coil_override: Optional[bool] = None,
    intraday_15m_df: Optional[pd.DataFrame] = None,
) -> Optional[RuleEval]:
    """Drop open bar if requested, compute indicators, and evaluate the latest bar."""
    work = drop_open_bar(df, timeframe, now=now, cfg=cfg) if closed_only else df
    if timeframe == "1d":
        min_req = min(int(cfg["min_bars"]), int(cfg.get("min_daily_ipo_bars", 20)))
    elif timeframe == "1h":
        min_req = min(int(cfg["min_bars"]), int(cfg.get("min_hourly_ipo_bars", 20)))
    elif timeframe == "1w":
        min_req = min(int(cfg["min_bars"]), int(cfg.get("min_weekly_bars", 40)))
    else:
        min_req = int(cfg["min_bars"])
    if work is None or len(work) < min_req:
        return None
    df_ind = compute_indicators(work, cfg)
    return evaluate_bar_at(
        df_ind,
        len(df_ind) - 1,
        symbol=symbol,
        timeframe=timeframe,
        cfg=cfg,
        require_volume=require_volume,
        require_coil_override=require_coil_override,
        eval_now=now,
        intraday_15m_df=intraday_15m_df,
    )


def send_telegram_alert(text: str, parse_mode: Optional[str] = None) -> bool:
    """Send a Telegram notification if TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        logger.debug("Telegram alert skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set")
        return False
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "text": text,
        "disable_web_page_preview": True,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    try:
        resp = requests.post(url, json=payload, timeout=10)
        resp.raise_for_status()
        return True
    except Exception as exc:
        logger.warning("Telegram alert failed: %s", exc)
        return False


SIGNALS_LOG_FIELDS: List[str] = [
    "timestamp",
    "timeframe",
    "symbol",
    "close",
    "confirmed",
    "market_verdict",
    "p50_dma",
    "thrust",
    "rs_rating",
    "industry_rank",
    "breadth_asof",
]


def append_signals_log(
    csv_path: Path,
    evals: Sequence[RuleEval],
    recorded_keys: Optional[Set[Tuple[str, str, str]]] = None,
    scan_ts: Optional[dt.datetime] = None,
    cfg: Dict[str, Any] = CONFIG,
    all_evals: Optional[Sequence[RuleEval]] = None,
    market_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, List[Dict[str, str]]]:
    """Append newly triggered signals and reconcile forming -> True/faded confirmation status."""
    transitions: Dict[str, List[Dict[str, str]]] = {"confirmed": [], "faded": []}
    existing_rows: List[Dict[str, str]] = []
    existing_keys: Set[Tuple[str, str, str]] = set(recorded_keys or set())
    changed = False

    def _norm_conf(raw_val: Optional[str]) -> str:
        s = str(raw_val or "").strip()
        if not s:
            return "True"
        if s.lower() == "true":
            return "True"
        if s.lower() == "false":
            return "False"
        if s.lower() == "faded":
            return "faded"
        return s

    _conf_rank = {"True": 3, "False": 2, "faded": 1}

    if csv_path.exists():
        try:
            deduped: Dict[Tuple[str, str, str], Dict[str, str]] = {}
            raw_count = 0
            with csv_path.open("r", encoding="utf-8", newline="") as fh:
                reader = csv.DictReader(fh)
                for r in reader:
                    raw_count += 1
                    conf_norm = _norm_conf(r.get("confirmed"))
                    if r.get("confirmed") is None or str(r.get("confirmed", "")).strip() != conf_norm:
                        changed = True
                    row_d = {
                        "timestamp": str(r.get("timestamp", "")).strip(),
                        "timeframe": str(r.get("timeframe", "")).strip(),
                        "symbol": str(r.get("symbol", "")).strip(),
                        "close": str(r.get("close", "")).strip(),
                        "confirmed": conf_norm,
                        "market_verdict": str(r.get("market_verdict") or "").strip(),
                        "p50_dma": str(r.get("p50_dma") or "").strip(),
                        "thrust": str(r.get("thrust") or "").strip(),
                        "rs_rating": str(r.get("rs_rating") or "").strip(),
                        "industry_rank": str(r.get("industry_rank") or "").strip(),
                        "breadth_asof": str(r.get("breadth_asof") or "").strip(),
                    }
                    key = (row_d["timestamp"], row_d["timeframe"], row_d["symbol"])
                    prev = deduped.get(key)
                    if prev is None:
                        deduped[key] = row_d
                    else:
                        changed = True
                        if _conf_rank.get(conf_norm, 0) >= _conf_rank.get(prev.get("confirmed", ""), 0):
                            deduped[key] = row_d
                    existing_keys.add(key)
                    if recorded_keys is not None:
                        recorded_keys.add(key)
            existing_rows = list(deduped.values())
            if len(existing_rows) < raw_count:
                changed = True
        except Exception:
            existing_rows = []

    if scan_ts is not None or all_evals is not None:
        eval_pool = list(all_evals if all_evals is not None else evals)
        by_tf_sym: Dict[Tuple[str, str], RuleEval] = {(e.timeframe, e.symbol): e for e in eval_pool}
        by_exact: Dict[Tuple[str, str, str], RuleEval] = {
            (e.timestamp.strftime("%Y-%m-%d %H:%M:%S%z"), e.timeframe, e.symbol): e for e in eval_pool
        }
        cur_dt = scan_ts or now_ist()
        for row_d in existing_rows:
            if row_d.get("confirmed") != "False":
                continue
            try:
                r_ts = pd.Timestamp(dt.datetime.strptime(row_d["timestamp"], "%Y-%m-%d %H:%M:%S%z"))
            except Exception:
                continue
            tf = row_d["timeframe"]
            sym = row_d["symbol"]
            if not is_bar_closed_at(r_ts, tf, now=cur_dt, cfg=cfg):
                continue
            exact_ev = by_exact.get((row_d["timestamp"], tf, sym))
            if exact_ev is not None:
                if exact_ev.passed_required:
                    row_d["confirmed"] = "True"
                    row_d["close"] = f"{exact_ev.close:.2f}"
                    transitions["confirmed"].append(dict(row_d))
                else:
                    row_d["confirmed"] = "faded"
                    row_d["close"] = f"{exact_ev.close:.2f}"
                    transitions["faded"].append(dict(row_d))
                changed = True
            elif (tf, sym) in by_tf_sym:
                cur_ev = by_tf_sym[(tf, sym)]
                # M-13: Missing closed-bar observation is distinct from an observed faded signal
                if cur_ev.timestamp > r_ts:
                    row_d["confirmed"] = "unobserved"
                    changed = True

    ctx = market_context or {}
    ctx_verdict = str(ctx.get("verdict") or "").strip()
    ctx_p50 = "" if ctx.get("p50") is None or ctx.get("p50") == "" else f"{float(ctx['p50']):.1f}"
    ctx_thrust = "" if ctx.get("thrust") is None or ctx.get("thrust") == "" else str(int(round(float(ctx["thrust"]))))
    ctx_asof = str(ctx.get("breadth_asof") or "").strip()
    rs_map = ctx.get("rs_by_symbol") or {}
    rank_map = ctx.get("industry_rank_by_symbol") or {}

    new_rows = [e for e in evals if e.is_new and e.passed_required]
    for e in new_rows:
        ts_str = e.timestamp.strftime("%Y-%m-%d %H:%M:%S%z")
        key = (ts_str, e.timeframe, e.symbol)
        if key in existing_keys:
            continue
        existing_keys.add(key)
        if recorded_keys is not None:
            recorded_keys.add(key)
        sym_rs = rs_map.get(e.symbol)
        sym_rank = rank_map.get(e.symbol)
        existing_rows.append(
            {
                "timestamp": ts_str,
                "timeframe": e.timeframe,
                "symbol": e.symbol,
                "close": f"{e.close:.2f}",
                "confirmed": "False" if e.is_forming else "True",
                "market_verdict": ctx_verdict,
                "p50_dma": ctx_p50,
                "thrust": ctx_thrust,
                "rs_rating": "" if sym_rs is None or sym_rs == "" else str(sym_rs),
                "industry_rank": "" if sym_rank is None or sym_rank == "" else str(sym_rank),
                "breadth_asof": ctx_asof,
            }
        )
        changed = True

    if changed:
        def _csv_safe(val: object) -> object:
            if not isinstance(val, str) or not val:
                return val
            ch = val[0]
            if ch in ("=", "@", "\t", "\r"):
                return "'" + val
            if ch in ("+", "-"):
                try:
                    float(val)
                    return val
                except ValueError:
                    return "'" + val
            return val

        safe_rows = [{k: _csv_safe(v) for k, v in r.items()} for r in existing_rows]
        tmp = csv_path.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=SIGNALS_LOG_FIELDS, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(safe_rows)
        tmp.replace(csv_path)

    return transitions


def _format_bonuses(ev: RuleEval) -> str:
    tags = []
    if ev.bonuses.get("hug_ema"):
        tags.append("HUG")
    if ev.bonuses.get("flat_top"):
        tags.append("FLAT")
    if ev.bonuses.get("expansion"):
        tags.append("EXP")
    if ev.bonuses.get("volume"):
        tags.append("VOL")
    return ",".join(tags) if tags else "-"


def format_scan_report(
    results_by_tf: Dict[str, List[RuleEval]],
    timeframes: List[str],
    near_mode: bool = False,
    volume_mode: bool = False,
    closed_only: bool = False,
    scan_ts: Optional[dt.datetime] = None,
    no_data_symbols: Optional[List[str]] = None,
    skipped_short: Optional[Dict[str, List[str]]] = None,
    invalid_symbols: Optional[Dict[str, str]] = None,
    cfg: Dict[str, Any] = CONFIG,
) -> str:
    """Format multi-timeframe summary and per-timeframe tables for console output."""
    lines: List[str] = []
    ts_str = (scan_ts or now_ist()).strftime("%Y-%m-%d %H:%M:%S %Z")
    mode_str = "CLOSED-BARS" if closed_only else "LIVE-FORMING"
    lines.append(f"\n=== Tight-Coil Breakout Screener ({ts_str} | {mode_str}) ===")
    if volume_mode and not closed_only:
        lines.append("Note: --volume active on forming bars; current bar volume is partial.")

    passing_by_sym: Dict[str, List[str]] = {}
    for tf in timeframes:
        for ev in results_by_tf.get(tf, []):
            if ev.passed_required:
                passing_by_sym.setdefault(ev.symbol, []).append(tf)

    n_tf = len(timeframes)
    all_tf = sorted(s for s, tfs in passing_by_sym.items() if len(tfs) == n_tf and n_tf > 1)
    three_tf = sorted((s, tfs) for s, tfs in passing_by_sym.items() if len(tfs) == 3 and n_tf > 3)
    two_tf = sorted((s, tfs) for s, tfs in passing_by_sym.items() if len(tfs) == 2 and n_tf > 2)
    one_tf = sorted((s, tfs) for s, tfs in passing_by_sym.items() if len(tfs) == 1)

    lines.append("\n--- Multi-Timeframe Summary ---")
    if n_tf > 1:
        lines.append(f"All {n_tf} TFs : {', '.join(all_tf) if all_tf else 'None'}")
    if n_tf > 3:
        three_str = ", ".join(f"{s} ({'+'.join(tfs)})" for s, tfs in three_tf)
        lines.append(f"3 TFs    : {three_str if three_str else 'None'}")
    if n_tf > 2:
        two_str = ", ".join(f"{s} ({'+'.join(tfs)})" for s, tfs in two_tf)
        lines.append(f"2 TFs    : {two_str if two_str else 'None'}")
    one_str = ", ".join(f"{s} ({'+'.join(tfs)})" for s, tfs in one_tf)
    lines.append(f"1 TF     : {one_str if one_str else 'None'}")

    for tf in timeframes:
        ev_list = [e for e in results_by_tf.get(tf, []) if e.passed_required]
        ev_list.sort(key=lambda e: (-e.quality_score, -int(e.is_tight_coil), e.ext_ema21_pct, -e.pct_change))
        req_coil = cfg["timeframes"][tf]["require_coil"]
        lines.append(f"\n--- {tf} Breakouts ({len(ev_list)}) [coil={'REQ' if req_coil else 'BONUS'}] ---")
        if ev_list:
            header = (
                f"{'Symbol':<12} {'Setup':<6} {'Coil':<5} {'Close':>9} {'Chg%':>7} {'>EMA21%':>8} "
                f"{'Breakout':>9} {'Stop':>9} {'Risk%':>6} {'CoilW%':>7} {'CoilB':>5} {'Score':>5} {'VolX':>6} {'RVol':>6} {'Bonuses':<16} {'NEW'}"
            )
            lines.append(header)
            lines.append("-" * len(header))
            for e in ev_list:
                rvol_str = f"{e.rvol_ratio:>5.2f}x" if e.rvol_ratio is not None else "    - "
                coil_tag = "TIGHT" if e.is_tight_coil else "WIDE"
                new_tag = ("NEW(F)" if e.is_forming else "NEW") if e.is_new else ("(F)" if e.is_forming else "")
                lines.append(
                    f"{e.symbol:<12} {e.setup_type[:5].upper():<6} {coil_tag:<5} {e.close:>9.2f} {e.pct_change:>6.2f}% {e.ext_ema21_pct:>7.2f}% "
                    f"{e.breakout_level:>9.2f} {e.coil_low:>9.2f} {e.risk_pct:>5.2f}% {e.coil_width_pct:>6.2f}% {e.coil_bars:>5d} "
                    f"{e.quality_score:>3d}/3 {e.vol_ratio:>5.2f}x {rvol_str} {_format_bonuses(e):<16} {new_tag}"
                )
        else:
            lines.append("No stocks passed all required rules.")

        coil_watch = [e for e in results_by_tf.get(tf, []) if e.is_coiling_watchlist]
        coil_watch.sort(key=lambda e: (-e.readiness_score, e.dist_to_breakout_pct, e.contraction_ratio if e.contraction_ratio is not None else float("inf")))
        lines.append(f"  Coiling Watchlist ({len(coil_watch)}, ready within {cfg.get('watchlist_max_dist_pct', 2.0):.1f}% of trigger):")
        if coil_watch:
            for e in coil_watch:
                dry_tag = f"DryVol({e.coil_vol_ratio:.2f}x)" if e.coil_dry_vol else f"Vol({e.coil_vol_ratio:.2f}x)"
                contr_str = f"{e.contraction_ratio:.2f}" if e.contraction_ratio is not None else "N/A"
                lines.append(
                    f"    {e.symbol:<12} Close={e.close:.2f} Trigger={e.breakout_level:.2f} "
                    f"Stop={e.coil_low:.2f} (Risk={e.risk_pct:.2f}%) "
                    f"({e.dist_to_breakout_pct:.2f}% away) CoilW={e.coil_width_pct:.2f}% "
                    f"Contr={contr_str} Ready={e.readiness_score}/4 {dry_tag}"
                )
        else:
            lines.append("    None")

        if near_mode:
            near_list = [e for e in results_by_tf.get(tf, []) if len(e.failed_rules) == 1]
            near_list.sort(key=lambda e: (-e.quality_score, e.failed_rules[0], e.symbol))
            lines.append(f"  Near misses ({len(near_list)}, failed exactly 1 required rule):")
            if near_list:
                for e in near_list:
                    rule_name = e.failed_rules[0]
                    detail = e.rule_details.get(rule_name, "")
                    lines.append(
                        f"    {e.symbol:<12} Close={e.close:.2f} Score={e.quality_score}/3 "
                        f"Failed={rule_name} -> {detail}"
                    )
            else:
                lines.append("    None")

    if no_data_symbols:
        lines.append(f"\nNo data returned ({len(no_data_symbols)}): {', '.join(sorted(set(no_data_symbols)))}")
    if skipped_short:
        for tf, syms in skipped_short.items():
            if syms:
                lines.append(f"Skipped (<{cfg['min_bars']} bars) on {tf} ({len(syms)}): {', '.join(sorted(set(syms)))}")
    if invalid_symbols:
        lines.append("Skipped irregular candles:")
        for key, reason in sorted(invalid_symbols.items()):
            lines.append(f"  {key}: {reason}")

    return "\n".join(lines)


def build_provider(
    provider_name: str,
    cfg: Dict[str, Any] = CONFIG,
    use_ws: bool = False,
) -> MarketDataProvider:
    cache_dir = Path(cfg["cache_dir"])
    fmt = str(cfg.get("cache_format", "parquet"))
    if provider_name == "angelone":
        rl_cfg = cfg["rate_limit"]
        limiter = RateLimiter(
            min_interval_sec=float(rl_cfg["min_interval_sec"]),
            max_per_second=int(rl_cfg["max_per_second"]),
            max_per_minute=int(rl_cfg["max_per_minute"]),
        )
        return AngelOneProvider(
            cache_dir=cache_dir,
            rate_limiter=limiter,
            max_retries=int(rl_cfg["max_retries"]),
            retry_base_delay=float(rl_cfg["retry_base_delay"]),
            cache_format=fmt,
            use_websocket=use_ws,
            bar_boundary_delay_seconds=int(cfg.get("rest_bar_delay_seconds", 5)),
        )
    if provider_name == "yfinance":
        return YFinanceProvider(cache_dir=cache_dir, cache_format=fmt)
    raise ValueError(f"Unknown provider: {provider_name}")


def make_cli_progress_bar(prefix: str = "Scanning", stream: Any = None) -> Callable[[int, int, str], None]:
    """Return a progress callback that renders a percentage bar to the terminal."""
    out = stream or sys.stderr
    is_tty = hasattr(out, "isatty") and out.isatty()
    last_milestone = [-1]

    def _callback(done: int, total: int, label: str = "") -> None:
        if total <= 0:
            return
        pct = min(100, int(done * 100 / total))
        bar_len = 24
        filled = int(bar_len * done / total)
        bar = "#" * filled + "-" * (bar_len - filled)
        msg = f"{prefix} [{bar}] {pct:3d}% ({done}/{total}) {label:<12}"
        if is_tty:
            end = "\n" if done >= total else "\r"
            out.write(msg + end)
            out.flush()
        else:
            milestone = (pct // 25) * 25
            if done == 1 or done >= total or milestone > last_milestone[0]:
                last_milestone[0] = milestone
                out.write(msg.rstrip() + "\n")
                out.flush()

    return _callback


def classify_missing_today_bars(stats: Dict[str, Any], saw_today: bool) -> str:
    """Classify why today's bars were absent: 'ok', 'holiday', or 'error'."""
    if saw_today:
        return "ok"
    successes = int(stats.get("fetch_successes", 0))
    errors = int(stats.get("fetch_errors", 0))
    # M-11: Do not classify partial outages as holidays (require 0 errors or <=5% error rate on >=20 successes)
    if successes > 0 and (errors == 0 or (successes >= 20 and errors * 20 <= successes)):
        return "holiday"
    return "error"


def run_scan_once(
    provider: MarketDataProvider,
    symbols: List[str],
    timeframes: List[str],
    cfg: Dict[str, Any] = CONFIG,
    refresh_cache: bool = False,
    closed_only: bool = False,
    volume_mode: bool = False,
    asof: Optional[dt.datetime] = None,
    prev_passing: Optional[Set[Tuple[str, str]]] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    stats_out: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, List[RuleEval]], List[str], Dict[str, List[str]], Dict[str, str], bool]:
    """Execute one scan pass across all symbols and timeframes."""
    eval_now = asof or now_ist()
    results_by_tf: Dict[str, List[RuleEval]] = {tf: [] for tf in timeframes}
    no_data_symbols: List[str] = []
    skipped_short: Dict[str, List[str]] = {tf: [] for tf in timeframes}
    invalid_symbols: Dict[str, str] = {}
    saw_today_bar = False
    today_date = eval_now.date()
    fetch_errors = 0
    fetch_successes = 0
    first_fetch_error: Optional[str] = None

    # Fetch intraday timeframes before 1d so AngelOne can rebuild today's forming daily bar without extra calls.
    ordered_tfs = sorted(timeframes, key=lambda t: {"15m": 0, "1h": 1, "1d": 2, "1w": 3}.get(t, 9))
    intraday_cache_for_asof: Dict[str, pd.DataFrame] = {}
    intraday_15m_by_sym: Dict[str, pd.DataFrame] = {}

    provider.reset_scan_stats()
    try:
        provider.prefetch_scan(
            symbols,
            ordered_tfs,
            cfg["lookback_days"],
            refresh_cache=refresh_cache,
            asof=asof,
        )
    except Exception as exc:
        logger.warning("Provider batch prefetch failed (falling back to per-symbol fetch): %s", exc)

    total_syms = len(symbols)
    for idx_sym, sym in enumerate(symbols, start=1):
        sym_no_data_all = True
        for tf in ordered_tfs:
            lookback = int(cfg["lookback_days"][tf])
            try:
                df = provider.fetch_ohlcv(
                    sym,
                    tf,
                    lookback_days=lookback,
                    refresh_cache=refresh_cache,
                    asof=asof,
                )
                fetch_successes += 1
            except Exception as exc:
                fetch_errors += 1
                if first_fetch_error is None:
                    first_fetch_error = f"{sym} [{tf}]: {exc}"
                logger.warning("Fetch failed for %s [%s]: %s", sym, tf, exc)
                invalid_symbols[f"{sym}:{tf}"] = f"fetch error: {exc}"
                continue

            if df is None or df.empty:
                continue

            sym_no_data_all = False
            if tf == "15m":
                intraday_15m_by_sym[sym] = df
                intraday_cache_for_asof[sym] = df
            elif tf == "1h":
                intraday_cache_for_asof[sym] = df
            elif asof is not None and tf == "1d" and sym in intraday_cache_for_asof:
                mh = cfg["market_hours"]
                asof_min = asof.hour * 60 + asof.minute
                if mh["open_hour"] * 60 + mh["open_minute"] <= asof_min < mh["close_hour"] * 60 + mh["close_minute"]:
                    df = reconstruct_daily_asof(df, intraday_cache_for_asof[sym], asof)

            if df.index[-1].date() == today_date:
                saw_today_bar = True

            ok, reason = validate_candles(
                df,
                tf,
                check_intra_session_gaps=True,
                recent_bars_for_gap_check=int(cfg["min_bars"]),
            )
            if not ok:
                logger.warning("Skipping %s [%s] due to irregular candles: %s", sym, tf, reason)
                invalid_symbols[f"{sym}:{tf}"] = reason
                continue

            ev = evaluate_latest_bar(
                df,
                symbol=sym,
                timeframe=tf,
                cfg=cfg,
                closed_only=closed_only,
                now=eval_now,
                require_volume=volume_mode,
                intraday_15m_df=intraday_15m_by_sym.get(sym),
            )
            if ev is None:
                skipped_short[tf].append(sym)
                continue

            if ev.passed_required:
                key = (tf, sym)
                if prev_passing is None or key not in prev_passing:
                    ev.is_new = True
            results_by_tf[tf].append(ev)

        if sym_no_data_all:
            no_data_symbols.append(sym)
        if progress_callback is not None:
            progress_callback(idx_sym, total_syms, sym)

    if stats_out is not None:
        p_stats = provider.get_scan_stats()
        stats_out.clear()
        stats_out.update(
            {
                "fetch_successes": fetch_successes,
                "fetch_errors": fetch_errors,
                "first_fetch_error": first_fetch_error,
                "rest_calls": int(p_stats.get("rest_calls", 0)),
                "throttle_events": int(p_stats.get("throttle_events", 0)),
            }
        )

    return results_by_tf, no_data_symbols, skipped_short, invalid_symbols, saw_today_bar


def run_asof_validation(
    provider: MarketDataProvider,
    symbols: List[str],
    timeframes: List[str],
    asof: dt.datetime,
    cfg: Dict[str, Any] = CONFIG,
    closed_only: bool = False,
    volume_mode: bool = False,
    refresh_cache: bool = False,
) -> str:
    """Replay scan at ``asof`` and print per-rule pass/fail breakdown for each symbol & timeframe."""
    results_by_tf, no_data, skipped_short, invalid_syms, _ = run_scan_once(
        provider,
        symbols=symbols,
        timeframes=timeframes,
        cfg=cfg,
        refresh_cache=refresh_cache,
        closed_only=closed_only,
        volume_mode=volume_mode,
        asof=asof,
    )
    lines: List[str] = [
        f"\n=== Replay Validation as of {asof.strftime('%Y-%m-%d %H:%M %Z')} "
        f"({'CLOSED-ONLY' if closed_only else 'LIVE-FORMING'}) ==="
    ]
    for sym in symbols:
        lines.append(f"\n[{sym}]")
        for tf in timeframes:
            match = next((e for e in results_by_tf.get(tf, []) if e.symbol == sym), None)
            if match is None:
                reason = invalid_syms.get(f"{sym}:{tf}", "insufficient/no data")
                lines.append(f"  {tf:<3}: SKIPPED ({reason})")
                continue
            status = "PASS" if match.passed_required else f"FAIL ({', '.join(match.failed_rules)})"
            lines.append(
                f"  {tf:<3} bar={match.timestamp.strftime('%Y-%m-%d %H:%M')} "
                f"close={match.close:.2f} -> {status} | Score={match.quality_score}/3 "
                f"Bonuses={_format_bonuses(match)}"
            )
            for rname, detail in match.rule_details.items():
                lines.append(f"      - {rname:<16}: {detail}")
    if no_data:
        lines.append(f"\nNo data: {', '.join(no_data)}")
    if any(skipped_short.values()):
        lines.append(f"\nShort history: {skipped_short}")
    return "\n".join(lines)


# Re-exported from screener_backtest.py (extracted without behaviour change)
import screener_backtest as _screener_backtest
_screener_backtest._bind_screener_refs(CONFIG, compute_indicators, evaluate_bar_at)
from screener_backtest import (
    SWEEP_GRID,
    _bootstrap_mean_ci95,
    _build_baseline_summary,
    _candidate_bar_indices,
    _compute_forward_frame,
    _evaluate_backtest_window,
    _evaluate_backtest_windows,
    _format_backtest_section,
    _load_nifty_benchmark,
    _prepare_backtest_frames,
    _summarize_returns,
    run_backtest,
    run_backtest_suite,
    run_parameter_sweep,
)

def parse_asof(value: Optional[str]) -> Optional[dt.datetime]:
    if not value:
        return None
    parsed = dt.datetime.strptime(value.strip(), "%Y-%m-%d %H:%M")
    return parsed.replace(tzinfo=IST)


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="NSE tight-coil momentum-breakout stock screener")
    p.add_argument("--tf", default="15m,1h,1d,1w", help="Comma-separated timeframes (default: 15m,1h,1d,1w)")
    p.add_argument("--symbols", type=Path, default=None, help="Path to text file of NSE symbols")
    p.add_argument("--refresh-fno", nargs="?", const=CONFIG["default_fno_file"], default=None,
                   help="Download NSE F&O symbols list to file (default: fno_symbols.txt) and use it")
    p.add_argument("--all-nse", action="store_true",
                   help="Use separate All NSE EQ universe (all_nse_symbols.txt, auto-downloads if missing)")
    p.add_argument("--young-ipo", action="store_true",
                   help="Use separate Young IPO (< 1 year) NSE EQ universe (young_ipo_symbols.txt)")
    p.add_argument("--refresh-all-nse", action="store_true",
                   help="Refresh all_nse_symbols.txt from NSE EQUITY_L.csv before scanning")
    p.add_argument("--refresh-young-ipo", action="store_true",
                   help="Refresh young_ipo_symbols.txt from NSE EQUITY_L.csv before scanning")
    p.add_argument("--interval", type=int, default=CONFIG["default_scan_interval_sec"],
                   help="Scan loop interval in seconds (default: 180)")
    p.add_argument("--once", action="store_true", help="Run a single scan and exit")
    p.add_argument("--closed-only", action="store_true", help="Drop in-progress bar and evaluate only closed bars")
    p.add_argument("--near", action="store_true", help="Also list near-miss stocks failing exactly 1 required rule")
    p.add_argument("--volume", action="store_true", help="Require latest bar volume > 1.5x 20-bar average")
    p.add_argument("--always", action="store_true", help="Scan even outside NSE market hours")
    p.add_argument("--provider", choices=["angelone", "yfinance"], default="yfinance",
                   help="Market data provider (default: yfinance)")
    p.add_argument("--refresh-cache", action="store_true", help="Force re-download of cached historical data")
    p.add_argument("--ws", action="store_true", help="Enable Phase 2 SmartWebSocketV2 live bar updates")
    p.add_argument("--backtest", action="store_true", help="Run historical backtest (full + 60-day report)")
    p.add_argument("--backtest-days", type=int, default=None,
                   help="Optional custom lookback evaluation window in days for --backtest (e.g. 60)")
    p.add_argument("--entry", choices=["next_open", "close"], default=CONFIG["backtest"]["entry_mode"],
                   help="Backtest entry timing: next_open (default) or close")
    p.add_argument("--cost-bps", type=float, default=CONFIG["backtest"]["cost_bps"],
                   help="Round-trip transaction cost in basis points deducted in --backtest (default: 10)")
    p.add_argument("--historical-symbols", type=Path, default=None,
                   help="Optional past-date constituent symbols file for --backtest to avoid survivorship bias")
    p.add_argument("--sweep", action="store_true",
                   help="Run parameter grid sweep (contraction_ratio & coil width) with first-half/second-half split")
    p.add_argument("--asof", type=str, default=None, help='Replay scan at past IST time "YYYY-MM-DD HH:MM"')
    p.add_argument("--telegram", action="store_true", help="Send Telegram alerts on new signals")
    p.add_argument("--telegram-confirm", action="store_true",
                   help="Send Telegram follow-up when a previously forming signal confirms or fades on bar close")
    p.add_argument("--verbose", action="store_true", help="Enable debug logging")
    return p


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_arg_parser().parse_args(argv)
    setup_logging(args.verbose)

    timeframes = [t.strip().lower() for t in args.tf.split(",") if t.strip()]
    for tf in timeframes:
        if tf not in CONFIG["timeframes"]:
            print(f"Unsupported timeframe '{tf}'. Valid choices: 15m, 1h, 1d, 1w", file=sys.stderr)
            return 2

    if args.refresh_fno is not None:
        fno_path = Path(args.refresh_fno)
        fno_syms = fetch_nse_fno_symbols(output_path=fno_path)
        print(f"Refreshed {len(fno_syms)} NSE F&O symbols -> {fno_path}")
        symbols = fno_syms if args.symbols is None else load_symbols_file(args.symbols)
    elif args.refresh_young_ipo or args.young_ipo:
        ipo_path = Path(CONFIG["default_young_ipo_file"])
        is_today = ipo_path.exists() and dt.datetime.fromtimestamp(ipo_path.stat().st_mtime, tz=IST).date() >= now_ist().date()
        if args.refresh_young_ipo or not is_today:
            ipo_syms = fetch_nse_young_ipo_symbols(output_path=ipo_path)
            print(f"Fetched {len(ipo_syms)} Young IPO NSE EQ symbols live from NSE -> {ipo_path}")
        else:
            ipo_syms = load_symbols_file(ipo_path)
        symbols = ipo_syms if args.symbols is None else load_symbols_file(args.symbols)
    elif args.refresh_all_nse or args.all_nse:
        all_path = Path(CONFIG["default_all_nse_file"])
        is_today = all_path.exists() and dt.datetime.fromtimestamp(all_path.stat().st_mtime, tz=IST).date() >= now_ist().date()
        if args.refresh_all_nse or not is_today:
            all_syms = fetch_nse_all_equity_symbols(output_path=all_path)
            print(f"Fetched {len(all_syms)} All NSE EQ symbols live from NSE -> {all_path}")
        else:
            all_syms = load_symbols_file(all_path)
        symbols = all_syms if args.symbols is None else load_symbols_file(args.symbols)
    elif args.symbols is not None:
        symbols = load_symbols_file(args.symbols)
    else:
        symbols = list(DEFAULT_SYMBOLS)

    asof_dt = parse_asof(args.asof)
    provider = build_provider(args.provider, cfg=CONFIG, use_ws=(args.ws and args.provider == "angelone"))
    valid_symbols, _ = provider.prepare(symbols, refresh_cache=args.refresh_cache)
    if not valid_symbols:
        print("No valid symbols to scan.", file=sys.stderr)
        return 1

    try:
        if args.sweep:
            sweep_report, _ = run_parameter_sweep(
                provider,
                symbols=valid_symbols,
                cfg=CONFIG,
                refresh_cache=args.refresh_cache,
                timeframes=timeframes,
                progress_callback=make_cli_progress_bar("Sweep"),
            )
            print(sweep_report)
            return 0

        if args.backtest:
            bt_syms = valid_symbols
            universe_note: Optional[str] = None
            if args.historical_symbols is not None:
                raw_hist = load_symbols_file(args.historical_symbols)
                bt_syms, _ = provider.prepare(raw_hist, refresh_cache=args.refresh_cache)
                universe_note = f"past-date constituents from {args.historical_symbols}"
            report, _ = run_backtest_suite(
                provider,
                symbols=bt_syms,
                cfg=CONFIG,
                refresh_cache=args.refresh_cache,
                include_60d=True,
                custom_window_days=args.backtest_days,
                progress_callback=make_cli_progress_bar("Backtest"),
                entry_mode=args.entry,
                cost_bps=args.cost_bps,
                universe_note=universe_note,
            )
            print(report)
            return 0

        if asof_dt is not None:
            report = run_asof_validation(
                provider,
                symbols=valid_symbols,
                timeframes=timeframes,
                asof=asof_dt,
                cfg=CONFIG,
                closed_only=args.closed_only,
                volume_mode=args.volume,
                refresh_cache=args.refresh_cache,
            )
            print(report)
            return 0

        prev_passing: Optional[Set[Tuple[str, str]]] = None
        recorded_keys: Set[Tuple[str, str, str]] = set()
        log_path = Path(CONFIG["signals_log_csv"])
        holiday_checked_date: Optional[dt.date] = None

        while True:
            cur = now_ist()
            if not args.once and not args.always and not is_market_open(cur, CONFIG):
                logger.info("Outside NSE market hours (%s). Waiting 60s...", cur.strftime("%a %H:%M:%S"))
                time.sleep(60)
                continue

            t0 = time.perf_counter()
            scan_stats: Dict[str, Any] = {}
            results_by_tf, no_data, skipped_short, invalid_syms, saw_today = run_scan_once(
                provider,
                symbols=valid_symbols,
                timeframes=timeframes,
                cfg=CONFIG,
                refresh_cache=args.refresh_cache if prev_passing is None else False,
                closed_only=args.closed_only,
                volume_mode=args.volume,
                prev_passing=prev_passing,
                progress_callback=make_cli_progress_bar("Scanning"),
                stats_out=scan_stats,
            )
            elapsed = time.perf_counter() - t0

            # Holiday vs connectivity/auth check during market hours (after 09:25 IST)
            if (
                not args.once
                and not args.always
                and is_market_open(cur, CONFIG)
                and (cur.hour * 60 + cur.minute) >= (9 * 60 + 25)
                and not saw_today
            ):
                missing_kind = classify_missing_today_bars(scan_stats, saw_today)
                if missing_kind == "holiday":
                    if holiday_checked_date != cur.date():
                        logger.info("No bars received for %s during market hours; likely an NSE holiday.", cur.date())
                        holiday_checked_date = cur.date()
                    time.sleep(max(args.interval, 300))
                    continue
                else:
                    logger.error(
                        "Scan saw no today bars due to %d fetch errors (successes=%d, first_error=%s); retrying login.",
                        scan_stats.get("fetch_errors", 0),
                        scan_stats.get("fetch_successes", 0),
                        scan_stats.get("first_fetch_error") or "none",
                    )
                    if hasattr(provider, "login"):
                        try:
                            provider.login(force=True)
                        except Exception as exc:
                            logger.error("Forced re-login failed: %s", exc)
                    time.sleep(min(args.interval, 30))
                    continue

            all_evals: List[RuleEval] = []
            passing_evals: List[RuleEval] = []
            current_passing: Set[Tuple[str, str]] = set()
            for tf in timeframes:
                for ev in results_by_tf.get(tf, []):
                    all_evals.append(ev)
                    if ev.passed_required:
                        current_passing.add((tf, ev.symbol))
                        passing_evals.append(ev)

            transitions = append_signals_log(
                log_path,
                passing_evals,
                recorded_keys=recorded_keys,
                scan_ts=cur,
                cfg=CONFIG,
                all_evals=all_evals,
            )
            if args.telegram:
                new_sigs = [e for e in passing_evals if e.is_new]
                if new_sigs:
                    msg_lines = ["New NSE Tight-Coil Breakouts:"]
                    for e in new_sigs:
                        status_tag = " (forming)" if e.is_forming else " (confirmed)"
                        vol_tag = f" RVol={e.rvol_ratio:.2f}x" if e.rvol_ratio is not None else f" VolX={e.vol_ratio:.2f}x"
                        msg_lines.append(
                            f"{e.symbol} [{e.timeframe}]{status_tag} C={e.close:.2f} "
                            f"Score={e.quality_score}/3 Coil={e.coil_width_pct:.2f}%{vol_tag}"
                        )
                    send_telegram_alert("\n".join(msg_lines))
                if args.telegram_confirm and (transitions["confirmed"] or transitions["faded"]):
                    follow_lines = ["NSE Signal Close Updates:"]
                    for r in transitions["confirmed"]:
                        follow_lines.append(f"CONFIRMED: {r['symbol']} [{r['timeframe']}] bar={r['timestamp']} C={r['close']}")
                    for r in transitions["faded"]:
                        follow_lines.append(f"FADED: {r['symbol']} [{r['timeframe']}] bar={r['timestamp']}")
                    send_telegram_alert("\n".join(follow_lines))

            prev_passing = current_passing
            report = format_scan_report(
                results_by_tf,
                timeframes=timeframes,
                near_mode=args.near,
                volume_mode=args.volume,
                closed_only=args.closed_only,
                scan_ts=cur,
                no_data_symbols=no_data,
                skipped_short=skipped_short,
                invalid_symbols=invalid_syms,
                cfg=CONFIG,
            )
            print(report)
            print(
                f"\nScan completed in {elapsed:.2f}s across {len(valid_symbols)} symbols "
                f"| REST calls={scan_stats.get('rest_calls', 0)} "
                f"| Throttle events={scan_stats.get('throttle_events', 0)}."
            )
            if not args.once and elapsed > args.interval:
                logger.warning(
                    "Scan took %.2fs, exceeding configured --interval %ds; consider --ws or longer interval.",
                    elapsed,
                    args.interval,
                )

            if args.once:
                break

            sleep_sec = max(1.0, args.interval - elapsed)
            time.sleep(sleep_sec)

    except KeyboardInterrupt:
        print("\nStopped by user.")
    finally:
        if isinstance(provider, AngelOneProvider):
            provider.stop()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
