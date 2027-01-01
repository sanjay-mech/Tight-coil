"""
IPO Base Setup scanner, risk calculator, exit flags, and point-in-time backtester.

Reads editable thresholds from ``ipo_base_config.json`` and evaluates real daily
OHLCV data for NSE stocks listed in the last 12 months (Young IPOs).

No fake data and no hard-coded ticker rules.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

ROOT = Path(__file__).resolve().parent
DEFAULT_CONFIG_PATH = ROOT / "ipo_base_config.json"
DEFAULT_LIST_PATH = ROOT / "docs" / "data" / "lists" / "young_ipo_symbols.txt"
DEFAULT_META_PATH = ROOT / "docs" / "data" / "lists" / "young_ipo_meta.json"
DEFAULT_CACHE_DIR = ROOT / "cache" / "yfinance"
DEFAULT_OUT_SUMMARY = ROOT / "docs" / "data" / "ipo_base_summary.json"
DEFAULT_OUT_CHARTS_DIR = ROOT / "docs" / "data" / "ipo_base"

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def load_config(path: Optional[Path] = None) -> Dict[str, Any]:
    cfg_path = Path(path) if path else DEFAULT_CONFIG_PATH
    with cfg_path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _round2(val: Optional[float]) -> Optional[float]:
    if val is None or (isinstance(val, float) and (math.isnan(val) or math.isinf(val))):
        return None
    return round(float(val), 2)


def _ema_series(closes: List[float], period: int) -> List[Optional[float]]:
    n = len(closes)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    sma = sum(closes[:period]) / period
    out[period - 1] = sma
    k = 2.0 / (period + 1)
    prev = sma
    for i in range(period, n):
        prev = closes[i] * k + prev * (1.0 - k)
        out[i] = prev
    return out


def normalize_daily_df(df: pd.DataFrame) -> List[Dict[str, Any]]:
    """Convert a daily OHLCV DataFrame into chronologically sorted bar dicts."""
    if df is None or df.empty:
        return []
    work = df.copy()
    col_map = {str(c).strip().lower(): c for c in work.columns}
    needed = ("open", "high", "low", "close", "volume")
    if not all(k in col_map for k in needed):
        return []
    work = work.sort_index()
    bars: List[Dict[str, Any]] = []
    seen_dates = set()
    for idx, row in work.iterrows():
        if isinstance(idx, (pd.Timestamp, dt.datetime, dt.date)):
            date_str = pd.Timestamp(idx).strftime("%Y-%m-%d")
        else:
            date_str = str(idx)[:10]
        if date_str in seen_dates:
            continue
        try:
            o = float(row[col_map["open"]])
            h = float(row[col_map["high"]])
            l = float(row[col_map["low"]])
            c = float(row[col_map["close"]])
            v = float(row[col_map["volume"]] or 0.0)
        except (TypeError, ValueError):
            continue
        if any(math.isnan(x) or math.isinf(x) for x in (o, h, l, c, v)):
            continue
        if o <= 0 or c <= 0 or h <= 0 or l <= 0 or v < 0:
            continue
        if h < max(o, l, c) or l > min(o, h, c):
            continue
        seen_dates.add(date_str)
        bars.append(
            {
                "date": date_str,
                "open": round(o, 2),
                "high": round(h, 2),
                "low": round(l, 2),
                "close": round(c, 2),
                "volume": int(round(v)),
            }
        )
    return bars


def normalize_intraday_df(df: pd.DataFrame) -> List[Dict[str, Any]]:
    """Convert an hourly (1h) OHLCV DataFrame into chronologically sorted bar dicts."""
    if df is None or df.empty:
        return []
    work = df.copy()
    col_map = {str(c).strip().lower(): c for c in work.columns}
    needed = ("open", "high", "low", "close", "volume")
    if not all(k in col_map for k in needed):
        return []
    work = work.sort_index()
    bars: List[Dict[str, Any]] = []
    seen_ts = set()
    for idx, row in work.iterrows():
        if isinstance(idx, (pd.Timestamp, dt.datetime)):
            ts = pd.Timestamp(idx)
            if ts.tzinfo is None:
                ts = ts.tz_localize(IST)
            else:
                ts = ts.tz_convert(IST)
            date_str = ts.strftime("%Y-%m-%d %H:%M")
            session_date = ts.strftime("%Y-%m-%d")
            unix_ts = int(ts.timestamp())
        else:
            date_str = str(idx)[:16]
            session_date = str(idx)[:10]
            unix_ts = 0
        if date_str in seen_ts:
            continue
        try:
            o = float(row[col_map["open"]])
            h = float(row[col_map["high"]])
            l = float(row[col_map["low"]])
            c = float(row[col_map["close"]])
            v = float(row[col_map["volume"]] or 0.0)
        except (TypeError, ValueError):
            continue
        if any(math.isnan(x) or math.isinf(x) for x in (o, h, l, c, v)):
            continue
        if c <= 0 or h <= 0 or l <= 0:
            continue
        seen_ts.add(date_str)
        bars.append(
            {
                "date": date_str,
                "session_date": session_date,
                "time": unix_ts if unix_ts > 0 else date_str,
                "open": round(o, 2),
                "high": round(h, 2),
                "low": round(l, 2),
                "close": round(c, 2),
                "volume": int(round(max(v, 0.0))),
            }
        )
    return bars


def evaluate_bar_rules(
    bars: List[Dict[str, Any]],
    idx: int,
    cfg: Dict[str, Any],
    trading_day_override: Optional[int] = None,
) -> Dict[str, Any]:
    """Evaluate all IPO Base scanner rules at bar ``idx`` using ONLY bars ``0..idx``."""
    b = bars[idx]
    max_drop_pct = float(cfg.get("max_base_drop_pct", 25.0))
    vol_short_w = int(cfg.get("vol_short_window", 5))
    vol_long_w = int(cfg.get("vol_long_window", 20))
    quiet_min = int(cfg.get("quiet_min_lookback", 3))
    quiet_max = int(cfg.get("quiet_max_lookback", 10))
    range_w = int(cfg.get("tight_range_lookback", 10))
    fresh_max_day = int(cfg.get("fresh_ipo_max_day", 21))
    fresh_vol_short_w = int(cfg.get("fresh_ipo_vol_short_window", 3))

    trading_day_num = trading_day_override if trading_day_override is not None else (idx + 1)
    is_fresh_ipo = trading_day_num <= fresh_max_day

    # 1. Shallow base: drawdown from highest high since listing (up to idx)
    highest_high = max(x["high"] for x in bars[: idx + 1])
    base_drop_pct = ((highest_high - b["close"]) / highest_high * 100.0) if highest_high > 0 else 0.0
    shallow_base_ok = base_drop_pct <= max_drop_pct

    # 2. Volume contraction
    exclude_day1 = bool(cfg.get("fresh_ipo_exclude_day1_vol", True))
    if is_fresh_ipo:
        # Fresh IPO rule: avg volume of last 3 sessions < avg of earlier sessions
        # Exclude listing-day (Day 1) outlier volume when >= 2 earlier sessions exist.
        s_start = max(0, idx - fresh_vol_short_w + 1)
        vol_short = sum(x["volume"] for x in bars[s_start : idx + 1]) / (idx - s_start + 1)
        earlier = bars[:s_start]
        if exclude_day1 and len(earlier) >= 2:
            earlier = earlier[1:]
        if earlier:
            vol_long = sum(x["volume"] for x in earlier) / len(earlier)
            vol_contraction_ok = vol_short < vol_long
        else:
            vol_long = sum(x["volume"] for x in bars[: idx + 1]) / (idx + 1)
            vol_contraction_ok = False
    else:
        s_start = max(0, idx - vol_short_w + 1)
        l_start = max(0, idx - vol_long_w + 1)
        vol_short = sum(x["volume"] for x in bars[s_start : idx + 1]) / (idx - s_start + 1)
        vol_long = sum(x["volume"] for x in bars[l_start : idx + 1]) / (idx - l_start + 1)
        vol_contraction_ok = vol_short < vol_long

    # 3. Quiet day: lowest volume in flexible lookback 3..10 sessions (inclusive)
    max_avail_w = min(quiet_max, idx + 1)
    quiet_window = 0
    for w in range(max_avail_w, quiet_min - 1, -1):
        win_vols = [x["volume"] for x in bars[idx - w + 1 : idx + 1]]
        if b["volume"] <= min(win_vols):
            quiet_window = w
            break
    quiet_ok = quiet_window >= quiet_min
    quiet_label = f"{quiet_window}-day low volume" if quiet_ok else None

    # 4. Tight range: day's range (% of close) < avg of previous 10 sessions (or available)
    range_pct = ((b["high"] - b["low"]) / b["close"] * 100.0) if b["close"] > 0 else 0.0
    prev_start = max(0, idx - range_w)
    prev_bars = bars[prev_start:idx]
    if prev_bars:
        avg_prev_range_pct = sum(
            ((x["high"] - x["low"]) / x["close"] * 100.0) for x in prev_bars if x["close"] > 0
        ) / len(prev_bars)
        tight_range_ok = range_pct < avg_prev_range_pct
    else:
        avg_prev_range_pct = None
        tight_range_ok = False

    # Previous 20-day avg volume (excluding current bar) for breakout / caution checks
    pvol_start = max(0, idx - vol_long_w)
    prev_vol_bars = bars[pvol_start:idx]
    prev_vol_avg = (
        sum(x["volume"] for x in prev_vol_bars) / len(prev_vol_bars) if prev_vol_bars else None
    )
    vol_vs_prev20 = (b["volume"] / prev_vol_avg) if (prev_vol_avg and prev_vol_avg > 0) else None

    # Sharp rally / parabolic check (prior N bars up to idx-1 vs idx)
    parabolic_bars = int(cfg.get("parabolic_lookback_bars", 5))
    parabolic_pct = float(cfg.get("parabolic_rally_pct", 15.0))
    caution_bars = int(cfg.get("caution_rally_lookback_bars", 5))
    caution_pct = float(cfg.get("caution_rally_pct", 15.0))
    caution_mult = float(cfg.get("caution_vol_mult", 2.0))

    def _rally_pct(lookback: int) -> Optional[float]:
        if idx < 1:
            return None
        start = max(0, idx - lookback)
        base_low = min(x["low"] for x in bars[start:idx])
        if base_low <= 0:
            return None
        ref_price = max(b["high"], b["close"])
        return (ref_price - base_low) / base_low * 100.0

    rally_para = _rally_pct(parabolic_bars)
    is_parabolic = bool(rally_para is not None and rally_para >= parabolic_pct and b["close"] >= bars[idx - 1]["close"])

    rally_caut = _rally_pct(caution_bars)
    is_red = b["close"] < b["open"]
    is_caution = bool(
        is_red
        and vol_vs_prev20 is not None
        and vol_vs_prev20 >= caution_mult
        and rally_caut is not None
        and rally_caut >= caution_pct
    )

    is_quiet_day = bool(shallow_base_ok and vol_contraction_ok and quiet_ok and tight_range_ok)

    failed_rules: List[str] = []
    if not shallow_base_ok:
        failed_rules.append(f"Base drop {base_drop_pct:.1f}% > {max_drop_pct:.1f}%")
    if not vol_contraction_ok:
        if is_fresh_ipo:
            failed_rules.append(f"3d vol {vol_short:,.0f} >= earlier avg {vol_long:,.0f}")
        else:
            failed_rules.append(f"5d vol {vol_short:,.0f} >= 20d vol {vol_long:,.0f}")
    if not quiet_ok:
        failed_rules.append(f"Volume not lowest in {quiet_min}-{quiet_max}d")
    if not tight_range_ok:
        if avg_prev_range_pct is None:
            failed_rules.append("No prior sessions for range average")
        else:
            failed_rules.append(f"Range {range_pct:.2f}% >= avg {avg_prev_range_pct:.2f}%")

    return {
        "date": b["date"],
        "close": b["close"],
        "high": b["high"],
        "low": b["low"],
        "open": b["open"],
        "volume": b["volume"],
        "highest_high": _round2(highest_high),
        "base_drop_pct": _round2(base_drop_pct),
        "shallow_base_ok": shallow_base_ok,
        "vol_short": int(round(vol_short)),
        "vol_long": int(round(vol_long)),
        "vol_contraction_ratio": _round2(vol_short / vol_long) if vol_long > 0 else None,
        "vol_contraction_ok": vol_contraction_ok,
        "quiet_window": quiet_window,
        "quiet_ok": quiet_ok,
        "quiet_label": quiet_label,
        "range_pct": _round2(range_pct),
        "avg_prev_range_pct": _round2(avg_prev_range_pct),
        "tight_range_ok": tight_range_ok,
        "prev_vol_avg": int(round(prev_vol_avg)) if prev_vol_avg is not None else None,
        "vol_vs_prev20": _round2(vol_vs_prev20),
        "is_quiet_day": is_quiet_day,
        "is_parabolic": is_parabolic,
        "is_caution": is_caution,
        "trading_day_num": trading_day_num,
        "is_fresh_ipo": is_fresh_ipo,
        "failed_rules": failed_rules,
    }


def calculate_risk_position(
    capital: float,
    entry: float,
    stop_pct: Optional[float] = None,
    risk_pct: Optional[float] = None,
    cfg: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Calculate position size honoring max stop %, risk %, and 20% position cap."""
    c = cfg or load_config()
    eff_stop_pct = float(c.get("stop_default_pct", 5.0) if stop_pct is None else stop_pct)
    eff_risk_pct = float(c.get("risk_default_pct", 1.0) if risk_pct is None else risk_pct)
    stop_max = float(c.get("stop_max_pct", 6.0))
    cap_pct = float(c.get("position_cap_pct", 20.0))
    preplaced_range = c.get("stop_preplaced_range_pct", [3.0, 4.0])
    partial_r = float(c.get("partial_exit_r", 2.0))

    if not all(math.isfinite(x) for x in (capital, entry, eff_stop_pct, eff_risk_pct, stop_max, cap_pct)):
        return {"valid": False, "error": "Inputs must be finite numbers."}
    if capital <= 0 or entry <= 0 or eff_stop_pct <= 0 or eff_risk_pct <= 0:
        return {"valid": False, "error": "Capital, entry, stop %, and risk % must be positive."}
    if eff_stop_pct > stop_max:
        return {
            "valid": False,
            "error": f"Stop {eff_stop_pct:.2f}% exceeds maximum allowed {stop_max:.2f}%.",
            "stop_max_pct": stop_max,
        }

    stop_price = round(entry * (1.0 - eff_stop_pct / 100.0), 2)
    risk_per_share = entry - stop_price
    if risk_per_share <= 0:
        return {"valid": False, "error": "Stop price must be below entry price."}

    risk_budget = capital * (eff_risk_pct / 100.0)
    cap_amount = capital * (cap_pct / 100.0)
    qty_by_risk = math.floor(risk_budget / risk_per_share)
    qty_by_cap = math.floor(cap_amount / entry)
    quantity = max(0, min(qty_by_risk, qty_by_cap))
    amount_invested = round(quantity * entry, 2)
    planned_loss = round(quantity * risk_per_share, 2)
    target_price = round(entry + partial_r * risk_per_share, 2)

    return {
        "valid": True,
        "capital": round(capital, 2),
        "entry": round(entry, 2),
        "stop_pct": round(eff_stop_pct, 2),
        "risk_pct": round(eff_risk_pct, 2),
        "stop_price": stop_price,
        "risk_per_share": round(risk_per_share, 2),
        "quantity": quantity,
        "amount_invested": amount_invested,
        "position_pct": round((amount_invested / capital * 100.0), 2) if capital > 0 else 0.0,
        "planned_loss": planned_loss,
        "actual_risk_pct": round((planned_loss / capital * 100.0), 2) if capital > 0 else 0.0,
        "capped_by_position": qty_by_cap < qty_by_risk,
        "position_cap_pct": cap_pct,
        "partial_exit_r": partial_r,
        "partial_exit_target": target_price,
        "preplaced_stop_suggestion": f"{preplaced_range[0]:g}-{preplaced_range[1]:g}%",
    }


def _compute_lockin_info(
    listing_date: Optional[str],
    ref_date: Optional[dt.date] = None,
    warn_before: int = 10,
    warn_after: int = 7,
) -> Dict[str, Optional[str]]:
    """Compute approximate 30d and 90d anchor lock-in expiry dates and proximity alert."""
    if not listing_date:
        return {"lockin_30d_date": None, "lockin_90d_date": None, "lockin_alert": None}
    try:
        ld = dt.date.fromisoformat(str(listing_date)[:10])
    except ValueError:
        return {"lockin_30d_date": None, "lockin_90d_date": None, "lockin_alert": None}
    today = ref_date or dt.datetime.now(IST).date()
    d30 = ld + dt.timedelta(days=30)
    d90 = ld + dt.timedelta(days=90)
    alert = None
    for label, target in (("30d lock-in", d30), ("90d lock-in", d90)):
        delta = (target - today).days
        if -warn_after <= delta <= warn_before:
            if delta > 0:
                alert = f"{label} in {delta}d"
            elif delta == 0:
                alert = f"{label} today"
            else:
                alert = f"{label} {abs(delta)}d ago"
            break
    return {
        "lockin_30d_date": d30.isoformat(),
        "lockin_90d_date": d90.isoformat(),
        "lockin_alert": alert,
    }


def _is_nse_live_session(now_ist: dt.datetime) -> bool:
    """Return True if now_ist falls inside standard NSE cash hours (Mon-Fri 09:15-15:30 IST)."""
    if now_ist.weekday() >= 5:
        return False
    mins = now_ist.hour * 60 + now_ist.minute
    return (9 * 60 + 15) <= mins <= (15 * 60 + 30)


def _load_nifty_daily(cache_dir: Path) -> List[Dict[str, Any]]:
    """Best-effort load of cached Nifty 50 daily bars for RS & market regime."""
    for name in ("^NSEI_1d.parquet", "NIFTY_1d.parquet", "NSEI_1d.parquet"):
        p = cache_dir / name
        if p.exists():
            try:
                return normalize_daily_df(pd.read_parquet(p))
            except Exception:
                continue
    return []


def compute_market_regime(nifty_bars: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Compute simple Risk-On / Caution / Risk-Off regime from Nifty 50 daily closes."""
    if not nifty_bars or len(nifty_bars) < 20:
        return None
    closes = [float(b["close"]) for b in nifty_bars]
    last_c = closes[-1]
    sma20 = sum(closes[-20:]) / 20.0
    sma50 = sum(closes[-50:]) / 50.0 if len(closes) >= 50 else None
    ret_10d = ((last_c - closes[-11]) / closes[-11] * 100.0) if len(closes) >= 11 and closes[-11] > 0 else 0.0
    above20 = last_c >= sma20
    above50 = (last_c >= sma50) if sma50 is not None else above20
    if above20 and above50:
        regime = "Risk-On"
    elif not above20 and not above50:
        regime = "Risk-Off"
    else:
        regime = "Caution"
    return {
        "regime": regime,
        "close": round(last_c, 2),
        "sma20": round(sma20, 2),
        "sma50": round(sma50, 2) if sma50 is not None else None,
        "ret_10d_pct": round(ret_10d, 2),
        "asof": nifty_bars[-1]["date"],
    }


def compute_rs_vs_nifty(bars: List[Dict[str, Any]], nifty_by_date: Dict[str, float]) -> Optional[float]:
    """Stock % return since first bar minus Nifty 50 % return over the same date span."""
    if not bars or len(bars) < 2 or not nifty_by_date:
        return None
    d0 = str(bars[0]["date"])[:10]
    d1 = str(bars[-1]["date"])[:10]
    n0 = nifty_by_date.get(d0)
    n1 = nifty_by_date.get(d1)
    if n0 is None or n1 is None or n0 <= 0 or bars[0]["close"] <= 0:
        return None
    stock_ret = (bars[-1]["close"] - bars[0]["close"]) / bars[0]["close"] * 100.0
    nifty_ret = (n1 - n0) / n0 * 100.0
    rs = round(stock_ret - nifty_ret, 1)
    if abs(rs) > 500.0:
        return None
    return rs


def detect_golden_zone(bars: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Detect fresh-IPO Impulse -> Fib 0.5-0.618 Golden Zone pullback bounce.

    Returns dict with golden_zone (bool), golden_zone_label, fib_50, fib_618.
    """
    empty = {"golden_zone": False, "golden_zone_label": None, "fib_50": None, "fib_618": None}
    if not bars or len(bars) < 4:
        return empty
    curr = bars[-1]
    prev = bars[-2]
    # Impulse leg ends before the pullback candle (or up to prev candle)
    leg = bars[:-2] if len(bars) >= 5 else bars[:-1]
    if len(leg) < 2:
        return empty
    imp_hi_idx = max(range(len(leg)), key=lambda i: float(leg[i]["high"]))
    imp_hi = float(leg[imp_hi_idx]["high"])
    # Swing low must precede (or equal) the swing high
    low_pool = leg[: imp_hi_idx + 1]
    imp_lo = min(float(x["low"]) for x in low_pool)
    if imp_lo <= 0 or (imp_hi - imp_lo) / imp_lo < 0.08:
        return empty
    span = imp_hi - imp_lo
    fib_50 = round(imp_hi - 0.500 * span, 2)
    fib_618 = round(imp_hi - 0.618 * span, 2)
    zone_lo = fib_618 * 0.985
    zone_hi = fib_50 * 1.015
    touched = (zone_lo <= float(prev["low"]) <= zone_hi) or (zone_lo <= float(curr["low"]) <= zone_hi)
    bounced = float(curr["close"]) >= fib_618 and float(curr["close"]) > float(curr["open"])
    if touched and bounced:
        return {
            "golden_zone": True,
            "golden_zone_label": f"GZ {fib_618:.0f}–{fib_50:.0f}",
            "fib_50": fib_50,
            "fib_618": fib_618,
        }
    return empty


def _ema_last(values: List[float], period: int) -> Optional[float]:
    if len(values) < period:
        return None
    k = 2.0 / (period + 1)
    ema = sum(values[:period]) / period
    for v in values[period:]:
        ema = v * k + ema * (1.0 - k)
    return ema


def detect_ipo_uturn(
    symbol: str,
    bars: List[Dict[str, Any]],
    min_turnover_cr: float = 10.0,
) -> Optional[Dict[str, Any]]:
    """Detect Priority-2 IPO U-turn setup (10-year test rules).

    1. Broke listing-day low (L) within first 40 sessions.
    2. Day 11 or later: close back above listing-day low, EMA10, and EMA20.
    3. Tight zone (Q): last 3 days range <= 6%, last candle range <= 4%,
       volume <= 40% of avg volume since listing, avg turnover >= Rs 10 Cr/day.
    4. Triggered when current bar crosses prior bar's 3-day tight high (skip >5% gap up).
       SL = -3.0% below entry; exit rule = 100% on first daily close < EMA10.
    """
    if not bars or len(bars) < 11:
        return None
    listing_low = float(bars[0]["low"])
    if listing_low <= 0:
        return None
    first_40 = bars[1 : min(len(bars), 41)]
    broke_bar = next((x for x in first_40 if float(x["low"]) < listing_low), None)
    if broke_bar is None:
        return None
    broke_date = str(broke_bar["date"])[:10]

    closes = [float(x["close"]) for x in bars]
    ema10 = _ema_last(closes, 10)
    ema20 = _ema_last(closes, 20) if len(closes) >= 20 else _ema_last(closes, min(len(closes), 15))
    curr = bars[-1]
    c_close = float(curr["close"])
    c_open = float(curr["open"])
    c_high = float(curr["high"])

    t_pool = bars[1:][-10:]
    avg_turn_cr = (
        sum(float(x["close"]) * float(x.get("volume") or 0.0) for x in t_pool) / len(t_pool) / 1e7
        if t_pool else 0.0
    )
    low_liq = avg_turn_cr < min_turnover_cr

    def _avg_vol_excl_d1(sub: List[Dict[str, Any]]) -> float:
        pool = sub[1:] if len(sub) >= 3 else sub
        vs = [float(x.get("volume") or 0.0) for x in pool if float(x.get("volume") or 0.0) > 0]
        return (sum(vs) / len(vs)) if vs else 0.0

    def _is_tight_q(idx: int) -> Tuple[bool, float, float, float, float, float]:
        if idx < 2:
            return False, 0.0, 0.0, 0.0, 0.0, 0.0
        win = bars[idx - 2 : idx + 1]
        t_hi = max(float(x["high"]) for x in win)
        t_lo = min(float(x["low"]) for x in win)
        t3_pct = ((t_hi - t_lo) / t_lo * 100.0) if t_lo > 0 else 999.0
        b_i = bars[idx]
        c_pct = ((float(b_i["high"]) - float(b_i["low"])) / float(b_i["low"]) * 100.0) if float(b_i["low"]) > 0 else 999.0
        avg_v = _avg_vol_excl_d1(bars[: idx + 1])
        v_pct = (float(b_i.get("volume") or 0.0) / avg_v * 100.0) if avg_v > 0 else 999.0
        c_sub = closes[: idx + 1]
        e10_i = _ema_last(c_sub, 10)
        e20_i = _ema_last(c_sub, 20) if len(c_sub) >= 20 else _ema_last(c_sub, min(len(c_sub), 15))
        reclaimed = (
            float(b_i["close"]) > listing_low
            and (e10_i is not None and float(b_i["close"]) > e10_i)
            and (e20_i is not None and float(b_i["close"]) > e20_i)
        )
        ok = reclaimed and (t3_pct <= 6.0) and (c_pct <= 4.0) and (v_pct <= 40.0)
        return ok, t_hi, t_lo, t3_pct, c_pct, v_pct

    prev_ok, p_hi, p_lo, p_t3, p_c, p_v = _is_tight_q(len(bars) - 2)
    if prev_ok and (c_close > p_hi or (c_high > p_hi and c_close > float(bars[-2]["close"]))):
        entry = round(p_hi, 2)
        stop = round(entry * 0.97, 2)
        gap_pct = round((c_open - entry) / entry * 100.0, 2) if entry > 0 else 0.0
        return {
            "symbol": symbol,
            "uturn_status": "Triggered",
            "date": str(curr["date"])[:10],
            "age_sessions": len(bars),
            "day_badge": f"Day {len(bars)}",
            "broke_low_date": broke_date,
            "listing_low": round(listing_low, 2),
            "close": round(c_close, 2),
            "entry": entry,
            "stop": stop,
            "ema10": round(ema10, 2) if ema10 is not None else None,
            "tight_3d_pct": round(p_t3, 2),
            "last_candle_pct": round(p_c, 2),
            "vol_pct_avg": round(p_v, 1),
            "avg_turnover_cr": round(avg_turn_cr, 2),
            "low_liquidity": low_liq,
            "gap_skip": bool(gap_pct > 5.0),
            "gap_pct": gap_pct,
            "exit_rule": "100% exit on first close < 10 EMA",
        }

    cur_ok, t_hi, t_lo, t3_pct, c_pct, v_pct = _is_tight_q(len(bars) - 1)
    if cur_ok:
        entry = round(t_hi, 2)
        stop = round(entry * 0.97, 2)
        return {
            "symbol": symbol,
            "uturn_status": "Ready",
            "date": str(curr["date"])[:10],
            "age_sessions": len(bars),
            "day_badge": f"Day {len(bars)}",
            "broke_low_date": broke_date,
            "listing_low": round(listing_low, 2),
            "close": round(c_close, 2),
            "entry": entry,
            "stop": stop,
            "ema10": round(ema10, 2) if ema10 is not None else None,
            "tight_3d_pct": round(t3_pct, 2),
            "last_candle_pct": round(c_pct, 2),
            "vol_pct_avg": round(v_pct, 1),
            "avg_turnover_cr": round(avg_turn_cr, 2),
            "low_liquidity": low_liq,
            "gap_skip": False,
            "gap_pct": 0.0,
            "exit_rule": "100% exit on first close < 10 EMA",
        }

    if c_close > listing_low:
        return {
            "symbol": symbol,
            "uturn_status": "Watch",
            "date": str(curr["date"])[:10],
            "age_sessions": len(bars),
            "day_badge": f"Day {len(bars)}",
            "broke_low_date": broke_date,
            "listing_low": round(listing_low, 2),
            "close": round(c_close, 2),
            "entry": round(t_hi, 2) if len(bars) >= 3 else None,
            "stop": round(t_hi * 0.97, 2) if len(bars) >= 3 else None,
            "ema10": round(ema10, 2) if ema10 is not None else None,
            "tight_3d_pct": round(t3_pct, 2),
            "last_candle_pct": round(c_pct, 2),
            "vol_pct_avg": round(v_pct, 1),
            "avg_turnover_cr": round(avg_turn_cr, 2),
            "low_liquidity": low_liq,
            "gap_skip": False,
            "gap_pct": 0.0,
            "exit_rule": "Wait for >10/20 EMA + 3d tight ≤6% + Vol ≤40%",
        }
    return None


def _compute_liquidity_vdu_circuit(
    bars: List[Dict[str, Any]],
    cfg: Dict[str, Any],
) -> Dict[str, Any]:
    """Compute Avg Turnover (Cr), Low Liq flag, Volume Dry-Up %, and near-circuit risk."""
    if not bars:
        return {"avg_turnover_cr": None, "low_liquidity": False, "vdu_pct": None, "near_circuit": None}
    min_turn = float(cfg.get("min_avg_turnover_cr", 10.0))
    # Avg turnover over last 10 sessions (exclude Day 1 spike if >= 2 bars)
    turn_pool = bars[1:] if len(bars) >= 2 else bars
    turn_slice = turn_pool[-10:]
    avg_turn_cr = sum((float(x["close"]) * float(x["volume"])) / 1e7 for x in turn_slice) / len(turn_slice)
    avg_turn_cr = round(avg_turn_cr, 2)
    low_liq = bool(avg_turn_cr < min_turn)

    # VDU %: today's volume as % of previous 10 sessions avg (excluding Day 1 if >= 2 prior)
    vdu_pct = None
    prior = bars[:-1]
    if len(prior) >= 2:
        prior_base = prior[1:][-10:] if len(prior) >= 3 else prior[-10:]
        avg_prev_vol = sum(float(x["volume"]) for x in prior_base) / len(prior_base)
        if avg_prev_vol > 0:
            vdu_pct = round(float(bars[-1]["volume"]) / avg_prev_vol * 100.0, 0)

    # Near UC / LC / locked circuit heuristic
    near_circuit = None
    if len(bars) >= 2 and bars[-2]["close"] > 0:
        b = bars[-1]
        prev_c = float(bars[-2]["close"])
        chg = (float(b["close"]) - prev_c) / prev_c * 100.0
        locked = abs(float(b["high"]) - float(b["low"])) <= 1e-6
        if locked and chg >= 4.5:
            near_circuit = "UC Lock"
        elif locked and chg <= -4.5:
            near_circuit = "LC Lock"
        elif chg >= 18.5:
            near_circuit = "Near UC"
        elif chg <= -18.5:
            near_circuit = "Near LC"

    return {
        "avg_turnover_cr": avg_turn_cr,
        "low_liquidity": low_liq,
        "vdu_pct": int(vdu_pct) if vdu_pct is not None else None,
        "near_circuit": near_circuit,
    }


def compute_backtest_stats(signals: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """Aggregate win-rate, avg R, and avg max gain by volume, listing day, and base depth."""
    def _bucket_stats(items: List[Dict[str, Any]]) -> Dict[str, Any]:
        closed = [s for s in items if s.get("r_multiple") is not None]
        wins = [s for s in items if s.get("outcome") == "Target Hit"]
        fails = [s for s in items if s.get("outcome") == "Failed"]
        gains = [float(s["max_gain_pct"]) for s in items if s.get("max_gain_pct") is not None]
        decided = len(wins) + len(fails)
        return {
            "count": len(items),
            "wins": len(wins),
            "fails": len(fails),
            "win_rate_pct": round(len(wins) / decided * 100.0, 1) if decided > 0 else None,
            "avg_r": round(sum(float(s["r_multiple"]) for s in closed) / len(closed), 2) if closed else None,
            "avg_max_gain_pct": round(sum(gains) / len(gains), 1) if gains else None,
        }

    return {
        "vol_confirmed": _bucket_stats([s for s in signals if s.get("volume_confirmed")]),
        "vol_unconfirmed": _bucket_stats([s for s in signals if not s.get("volume_confirmed")]),
        "day_3_10": _bucket_stats([s for s in signals if (s.get("trading_day_num") or 999) <= 10]),
        "day_11_21": _bucket_stats([s for s in signals if 11 <= (s.get("trading_day_num") or 0) <= 21]),
        "day_22_plus": _bucket_stats([s for s in signals if (s.get("trading_day_num") or 0) >= 22]),
        "base_lt_10": _bucket_stats([s for s in signals if s.get("base_drop_pct") is not None and float(s["base_drop_pct"]) < 10.0]),
        "base_10_25": _bucket_stats([s for s in signals if s.get("base_drop_pct") is not None and float(s["base_drop_pct"]) >= 10.0]),
    }


def compute_setup_grade(row: Dict[str, Any]) -> Tuple[str, int]:
    """Compute strict A+/A/B/C setup grade (0-100) for an IPO Base row.

    A+ requires score >= 85 AND all hard quality gates:
      - Status in (Ready, Triggered) (Forming capped at B)
      - Liquid (low_liquidity=False; Low Liq capped at B)
      - Shallow base (base_drop_pct <= 12%)
      - Healthy RS vs Nifty (0% <= rs <= 500%, if available)
      - No imminent lock-in alert
      - Triggered breakouts must be volume_confirmed
    """
    status = str(row.get("status") or "")
    drop = row.get("base_drop_pct")
    drop_val = float(drop) if drop is not None else None
    low_liq = bool(row.get("low_liquidity"))
    lockin_alert = bool(row.get("lockin_alert"))
    rs_raw = row.get("rs_vs_nifty_pct")
    rs_val: Optional[float] = None
    if rs_raw is not None:
        try:
            cand = float(rs_raw)
            if abs(cand) <= 500.0:
                rs_val = cand
        except (TypeError, ValueError):
            rs_val = None

    score = 0
    # 1. Base tightness (0-25)
    if drop_val is not None:
        if drop_val <= 12.0:
            score += 25
        elif drop_val <= 18.0:
            score += 15
        elif drop_val <= 25.0:
            score += 5
    # 2. Volume quality (0-20)
    if status == "Triggered":
        if row.get("volume_confirmed"):
            score += 20
    else:
        vdu = row.get("vdu_pct")
        if vdu is not None and float(vdu) <= 50.0:
            score += 20
        elif row.get("vol_contraction_ratio") is not None and float(row["vol_contraction_ratio"]) < 1.0:
            score += 8
    # 3. Multi-timeframe confluence (0-15)
    if row.get("confluence_1d_1h"):
        score += 15
    # 4. Liquidity (0-15)
    if not low_liq:
        score += 15
    # 5. Clean setup (0-10)
    clean = (
        not row.get("caution")
        and not row.get("has_caution_since_bo")
        and not row.get("near_circuit")
        and not row.get("chase_warning")
        and not row.get("gap_chase_warning")
        and not lockin_alert
    )
    if clean:
        score += 10
    # 6. Relative strength vs Nifty (-10 to +15)
    if rs_val is not None:
        if rs_val >= 5.0:
            score += 15
        elif rs_val >= 0.0:
            score += 8
        elif rs_val < -5.0:
            score -= 10

    score = max(0, min(100, score))

    if status in ("Failed", "Watching", "Not enough data"):
        return "C", score

    aplus_gates = (
        status in ("Ready", "Triggered")
        and not low_liq
        and drop_val is not None
        and drop_val <= 12.0
        and (rs_val is None or rs_val >= 0.0)
        and not lockin_alert
        and (status != "Triggered" or bool(row.get("volume_confirmed")))
    )

    if status == "Forming" or low_liq:
        # Cap unconfirmed / illiquid setups at B
        return ("B" if score >= 45 else "C"), score

    if score >= 85 and aplus_gates:
        return "A+", score
    if score >= 65:
        return "A", score
    if score >= 45:
        return "B", score
    return "C", score


def sort_rows_priority(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Default priority order:
      1. Fresh IPOs breaking out (Triggered)
      2. Fresh IPOs Ready
      3. Fresh IPOs Forming
      4. Older IPO bases (> fresh_ipo_max_day)
      5. Watching / Not enough data
      6. Failed setups at the bottom
    Within each group: fewest listing days first, then longest quiet window.
    """
    def _group(r: Dict[str, Any]) -> int:
        st = r.get("status")
        is_fresh = bool(r.get("is_fresh_ipo"))
        if st == "Failed":
            return 5
        if st in ("Watching", "Not enough data"):
            return 4
        if is_fresh:
            if st == "Triggered":
                return 0
            if st == "Ready":
                return 1
            if st == "Forming":
                return 2
        return 3

    grade_rank = {"A+": 0, "A": 1, "B": 2, "C": 3}
    return sorted(
        rows,
        key=lambda r: (
            _group(r),
            grade_rank.get(str(r.get("setup_grade") or ""), 4),
            r.get("trading_day_num") if r.get("trading_day_num") is not None else 99999,
            -(r.get("quiet_window") or 0),
            r.get("base_drop_pct") if r.get("base_drop_pct") is not None else 999.0,
            str(r.get("symbol") or ""),
        ),
    )


def scan_symbol(
    symbol: str,
    bars: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
    listing_date: Optional[str] = None,
    timeframe: str = "1d",
    session_day_map: Optional[Dict[str, int]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any], List[Dict[str, Any]]]:
    """
    Scan a single symbol's daily (or 1h) bars point-in-time.

    Returns ``(summary_row, chart_payload, backtest_signals)``.
    """
    c = cfg or load_config()
    fresh_max_day = int(c.get("fresh_ipo_max_day", 21))
    scan_start_day = int(c.get("fresh_ipo_scan_start_day", 3))
    max_drop_pct = float(c.get("max_base_drop_pct", 25.0))
    breakout_mult = float(c.get("breakout_vol_mult", 2.0))
    chase_warn_pct = float(c.get("chase_warn_pct", 5.0))
    stop_default_pct = float(c.get("stop_default_pct", 5.0))
    partial_r = float(c.get("partial_exit_r", 2.0))
    max_ready_age = int(c.get("max_ready_age_bars", 10))
    max_triggered_age = int(c.get("max_triggered_age_bars", 15))
    fresh_bo_max_age = int(c.get("fresh_bo_max_age_bars", 2))
    lockin_before = int(c.get("lockin_warn_days_before", 10))
    lockin_after = int(c.get("lockin_warn_days_after", 7))
    bt_forward = int(c.get("backtest_forward_bars", 20))
    ema_periods = [int(p) for p in c.get("ema_periods", [9, 21, 50])]

    # Compute session day number (1-indexed trading day since listing/first bar)
    if session_day_map:
        bar_days = [session_day_map.get(b.get("session_date") or b["date"][:10], 0) for b in bars]
        # Fallback if a date is missing from map
        distinct_seen: Dict[str, int] = {}
        fallback_count = 0
        for idx_b, b in enumerate(bars):
            sd = b.get("session_date") or b["date"][:10]
            if sd not in distinct_seen:
                fallback_count += 1
                distinct_seen[sd] = fallback_count
            if bar_days[idx_b] <= 0:
                bar_days[idx_b] = distinct_seen[sd]
    else:
        distinct_seen = {}
        bar_days = []
        count = 0
        for b in bars:
            sd = b.get("session_date") or b["date"][:10]
            if sd not in distinct_seen:
                count += 1
                distinct_seen[sd] = count
            bar_days.append(distinct_seen[sd])

    last_day_num = bar_days[-1] if bar_days else 0
    is_fresh_ipo = bool(0 < last_day_num <= fresh_max_day)
    day_badge = f"Day {last_day_num}" if last_day_num > 0 else None
    risk_label = "Short history - higher risk" if is_fresh_ipo else None
    recommended_trail = "prev_low" if is_fresh_ipo else "ema21"

    if not bars:
        row = {
            "symbol": symbol,
            "timeframe": timeframe,
            "status": "Not enough data",
            "bars": 0,
            "trading_day_num": 0,
            "day_badge": None,
            "is_fresh_ipo": False,
            "risk_label": None,
            "recommended_trail": "ema21",
            "listing_date": listing_date,
            "listing_date_source": "nse" if listing_date else "none",
            "last_date": None,
            "close": None,
            "base_drop_pct": None,
            "highest_high": None,
            "quiet_window": 0,
            "quiet_label": None,
            "quiet_date": None,
            "entry": None,
            "stop": None,
            "target_2r": None,
            "volume_confirmed": False,
            "breakout_vol_ratio": None,
            "chase_pct": None,
            "chase_warning": False,
            "vol_contraction_ratio": None,
            "range_pct": None,
            "caution": False,
            "parabolic": False,
            "status_reason": f"No {timeframe} bars available.",
        }
        chart = {
            "symbol": symbol,
            "timeframe": timeframe,
            "listing_date": row["listing_date"],
            "listing_date_source": row["listing_date_source"],
            "bars": [],
            "emas": {},
            "markers": [],
            "levels": {},
            "eval": [],
            "row": row,
        }
        return row, chart, []

    if last_day_num < scan_start_day:
        last_bar = bars[-1]
        prev_bar = bars[-2] if len(bars) >= 2 else None
        row = {
            "symbol": symbol,
            "timeframe": timeframe,
            "status": "Watching",
            "bars": len(bars),
            "trading_day_num": last_day_num,
            "day_badge": day_badge,
            "is_fresh_ipo": is_fresh_ipo,
            "risk_label": risk_label,
            "recommended_trail": recommended_trail,
            "listing_date": listing_date or bars[0]["date"][:10],
            "listing_date_source": "nse" if listing_date else "first_bar",
            "last_date": last_bar["date"],
            "close": last_bar["close"],
            "prev_day_low": prev_bar["low"] if prev_bar else None,
            "base_drop_pct": None,
            "highest_high": max(x["high"] for x in bars),
            "quiet_window": 0,
            "quiet_label": None,
            "quiet_date": None,
            "entry": None,
            "stop": None,
            "target_2r": None,
            "volume_confirmed": False,
            "breakout_vol_ratio": None,
            "chase_pct": None,
            "chase_warning": False,
            "vol_contraction_ratio": None,
            "range_pct": None,
            "caution": False,
            "parabolic": False,
            "status_reason": f"Day {last_day_num} — Watching (scans begin on Day {scan_start_day}).",
        }
        chart = {
            "symbol": symbol,
            "timeframe": timeframe,
            "listing_date": row["listing_date"],
            "listing_date_source": row["listing_date_source"],
            "status": "Watching",
            "status_reason": row["status_reason"],
            "bars": bars,
            "emas": {},
            "markers": [],
            "levels": {"base_high": row["highest_high"]},
            "backtest_signals": [],
            "row": row,
        }
        return row, chart, []

    closes = [x["close"] for x in bars]
    emas = {f"ema{p}": [_round2(v) for v in _ema_series(closes, p)] for p in ema_periods}

    evals = [
        evaluate_bar_rules(bars, i, c, trading_day_override=bar_days[i])
        for i in range(len(bars))
    ]

    # Walk forward state machine (strictly causal at each step i)
    status = "Forming"
    status_reason = ""
    active_q_idx: Optional[int] = None
    active_trig_idx: Optional[int] = None
    entry_price: Optional[float] = None
    stop_price: Optional[float] = None
    target_price: Optional[float] = None
    breakout_vol_ratio: Optional[float] = None
    volume_confirmed = False
    markers: List[Dict[str, Any]] = []
    signals: List[Dict[str, Any]] = []
    open_signal: Optional[Dict[str, Any]] = None

    for i, ev in enumerate(evals):
        b = bars[i]
        if bar_days[i] < scan_start_day:
            continue

        if ev["is_caution"]:
            markers.append(
                {
                    "date": b["date"],
                    "type": "caution",
                    "label": "Caution",
                    "detail": f"Heavy-vol red candle ({ev['vol_vs_prev20']:.1f}x avg vol)",
                }
            )

        # Update open backtest signal outcome strictly while trade is still open (H-37)
        if open_signal is not None and not open_signal["_closed"]:
            age = i - open_signal["_trig_idx"]
            if b["high"] > open_signal["max_high"]:
                open_signal["max_high"] = b["high"]
                open_signal["max_gain_pct"] = _round2(
                    (b["high"] - open_signal["entry"]) / open_signal["entry"] * 100.0
                )
            if b["low"] <= open_signal["stop"]:
                open_signal["outcome"] = "Failed"
                open_signal["exit_date"] = b["date"]
                open_signal["exit_price"] = open_signal["stop"]
                open_signal["r_multiple"] = -1.0
                open_signal["_closed"] = True
            elif open_signal.get("target_2r") and b["high"] >= open_signal["target_2r"]:
                open_signal["outcome"] = "Target Hit"
                open_signal["exit_date"] = b["date"]
                open_signal["exit_price"] = open_signal["target_2r"]
                open_signal["r_multiple"] = round(partial_r, 2)
                open_signal["_closed"] = True
            elif age >= bt_forward:
                risk_ps = open_signal["entry"] - open_signal["stop"]
                open_signal["outcome"] = "Open/Time Exit"
                open_signal["exit_date"] = b["date"]
                open_signal["exit_price"] = b["close"]
                open_signal["r_multiple"] = _round2((b["close"] - open_signal["entry"]) / risk_ps) if risk_ps > 0 else None
                open_signal["_closed"] = True

        # State transitions
        if status == "Ready" and active_q_idx is not None:
            q_ev = evals[active_q_idx]
            if i - active_q_idx > max_ready_age:
                status = "Forming"
                status_reason = "Prior quiet setup expired; monitoring base"
                active_q_idx = None
            elif ev["base_drop_pct"] is not None and ev["base_drop_pct"] > max_drop_pct:
                status = "Failed"
                status_reason = f"Base broke {max_drop_pct:.0f}% limit ({ev['base_drop_pct']:.1f}%)"
                active_q_idx = None
                markers.append(
                    {
                        "date": b["date"],
                        "type": "failed",
                        "label": "Failed",
                        "detail": status_reason,
                    }
                )
            elif b["high"] > bars[active_q_idx]["high"]:
                # Breakout triggered! On gap-up open, fill at max(quiet_high, open) (H-36)
                trigger_px = float(bars[active_q_idx]["high"])
                entry_price = round(max(trigger_px, float(b["open"])), 2)
                stop_price = round(entry_price * (1.0 - stop_default_pct / 100.0), 2)
                risk_ps = entry_price - stop_price
                target_price = round(entry_price + partial_r * risk_ps, 2)
                breakout_vol_ratio = ev["vol_vs_prev20"]
                volume_confirmed = bool(
                    breakout_vol_ratio is not None and breakout_vol_ratio >= breakout_mult
                )
                active_trig_idx = i
                status = "Triggered"
                status_reason = (
                    f"Broke quiet-day high {entry_price:.2f} on {b['date']}"
                    + (" (Volume confirmed)" if volume_confirmed else "")
                )
                markers.append(
                    {
                        "date": b["date"],
                        "type": "breakout",
                        "label": "BO ✓" if volume_confirmed else "BO",
                        "detail": status_reason,
                    }
                )
                sig = {
                    "symbol": symbol,
                    "quiet_date": bars[active_q_idx]["date"],
                    "quiet_window": q_ev["quiet_window"],
                    "quiet_label": q_ev["quiet_label"],
                    "breakout_date": b["date"],
                    "trading_day_num": bar_days[i],
                    "base_drop_pct": q_ev["base_drop_pct"],
                    "entry": entry_price,
                    "stop": stop_price,
                    "target_2r": target_price,
                    "breakout_vol_ratio": breakout_vol_ratio,
                    "volume_confirmed": volume_confirmed,
                    "max_high": b["high"],
                    "max_gain_pct": _round2((b["high"] - entry_price) / entry_price * 100.0),
                    "outcome": "Open",
                    "exit_date": None,
                    "exit_price": None,
                    "r_multiple": None,
                    "_trig_idx": i,
                    "_closed": False,
                }
                signals.append(sig)
                open_signal = sig
                # Same-session stop-hit whipsaw guard (e.g. MEHTAHITEC broke 244 then crashed to 218 same day)
                if stop_price is not None and float(b["low"]) <= stop_price:
                    sig["outcome"] = "Failed"
                    sig["exit_date"] = b["date"]
                    sig["exit_price"] = stop_price
                    sig["r_multiple"] = -1.0
                    sig["_closed"] = True
                    status = "Failed"
                    status_reason = f"Hit stop {stop_price:.2f} same session after entry {entry_price:.2f} on {b['date']}"
                    markers.append(
                        {
                            "date": b["date"],
                            "type": "failed",
                            "label": "Stop",
                            "detail": status_reason,
                        }
                    )
            elif ev["is_quiet_day"]:
                active_q_idx = i
                entry_price = round(b["high"], 2)
                stop_price = round(entry_price * (1.0 - stop_default_pct / 100.0), 2)
                target_price = round(entry_price + partial_r * (entry_price - stop_price), 2)
                status = "Ready"
                status_reason = f"Quiet day: {ev['quiet_label']} + tight range"
                markers.append(
                    {
                        "date": b["date"],
                        "type": "quiet",
                        "label": f"Q{ev['quiet_window']}",
                        "detail": status_reason,
                    }
                )

        elif status == "Triggered" and active_trig_idx is not None:
            if stop_price is not None and b["low"] <= stop_price:
                status = "Failed"
                status_reason = f"Hit stop {stop_price:.2f} after entry on {b['date']}"
                markers.append(
                    {
                        "date": b["date"],
                        "type": "failed",
                        "label": "Stop",
                        "detail": status_reason,
                    }
                )
            elif ev["is_caution"] and entry_price is not None and b["close"] < entry_price:
                status = "Failed"
                status_reason = f"Heavy-vol red reversal below entry {entry_price:.2f} on {b['date']}"
                markers.append(
                    {
                        "date": b["date"],
                        "type": "failed",
                        "label": "Rev",
                        "detail": status_reason,
                    }
                )
            elif ev["base_drop_pct"] is not None and ev["base_drop_pct"] > max_drop_pct:
                status = "Failed"
                status_reason = f"Base broke {max_drop_pct:.0f}% limit ({ev['base_drop_pct']:.1f}%)"
            elif ev["is_quiet_day"]:
                active_q_idx = i
                active_trig_idx = None
                entry_price = round(b["high"], 2)
                stop_price = round(entry_price * (1.0 - stop_default_pct / 100.0), 2)
                target_price = round(entry_price + partial_r * (entry_price - stop_price), 2)
                breakout_vol_ratio = None
                volume_confirmed = False
                status = "Ready"
                status_reason = f"New quiet day: {ev['quiet_label']} + tight range"
                markers.append(
                    {
                        "date": b["date"],
                        "type": "quiet",
                        "label": f"Q{ev['quiet_window']}",
                        "detail": status_reason,
                    }
                )
            elif target_price is not None and b["high"] >= target_price:
                status = "Forming"
                status_reason = f"Hit {partial_r:g}R target {target_price:.2f} on {b['date']}; waiting for new base"
                active_q_idx = None
                active_trig_idx = None
                breakout_vol_ratio = None
                volume_confirmed = False
            elif i - active_trig_idx >= max_triggered_age:
                status = "Forming"
                status_reason = f"Prior breakout aged out ({max_triggered_age} bars); waiting for new base"
                active_q_idx = None
                active_trig_idx = None
                breakout_vol_ratio = None
                volume_confirmed = False
        else:
            if ev["is_quiet_day"]:
                active_q_idx = i
                active_trig_idx = None
                entry_price = round(b["high"], 2)
                stop_price = round(entry_price * (1.0 - stop_default_pct / 100.0), 2)
                target_price = round(entry_price + partial_r * (entry_price - stop_price), 2)
                breakout_vol_ratio = None
                volume_confirmed = False
                status = "Ready"
                status_reason = f"Quiet day: {ev['quiet_label']} + tight range"
                markers.append(
                    {
                        "date": b["date"],
                        "type": "quiet",
                        "label": f"Q{ev['quiet_window']}",
                        "detail": status_reason,
                    }
                )
            elif not ev["shallow_base_ok"]:
                status = "Failed" if status == "Failed" else "Forming"
                status_reason = f"Base drop {ev['base_drop_pct']:.1f}% > {max_drop_pct:.0f}% limit"
            else:
                status = "Forming"
                status_reason = "Inside shallow base; waiting for quiet day"

    # Strip internal fields from backtest signals
    clean_signals: List[Dict[str, Any]] = []
    for s in signals:
        out = {k: v for k, v in s.items() if not k.startswith("_")}
        if out["outcome"] == "Open":
            risk_ps = out["entry"] - out["stop"]
            out["current_r"] = _round2((bars[-1]["close"] - out["entry"]) / risk_ps) if risk_ps > 0 else None
        clean_signals.append(out)

    last_ev = evals[-1]
    last_bar = bars[-1]
    prev_bar = bars[-2] if len(bars) >= 2 else None
    q_idx_for_row = active_q_idx
    quiet_date = bars[q_idx_for_row]["date"] if q_idx_for_row is not None else None
    quiet_window = evals[q_idx_for_row]["quiet_window"] if q_idx_for_row is not None else last_ev["quiet_window"]
    quiet_label = evals[q_idx_for_row]["quiet_label"] if q_idx_for_row is not None else last_ev["quiet_label"]

    chase_pct = (
        _round2((last_bar["close"] - entry_price) / entry_price * 100.0)
        if (entry_price and entry_price > 0 and status == "Triggered")
        else None
    )
    chase_warning = bool(chase_pct is not None and chase_pct > chase_warn_pct)
    breakout_age_bars = (
        (len(bars) - 1 - active_trig_idx)
        if (status == "Triggered" and active_trig_idx is not None)
        else None
    )
    is_fresh_bo = bool(breakout_age_bars is not None and breakout_age_bars <= fresh_bo_max_age)
    current_r = None
    if status == "Triggered" and entry_price is not None and stop_price is not None and entry_price > stop_price:
        current_r = _round2((last_bar["close"] - entry_price) / (entry_price - stop_price))
    gap_chase_warning = False
    if status == "Triggered" and active_trig_idx is not None and active_q_idx is not None:
        trig_ref = float(bars[active_q_idx]["high"])
        bo_open = float(bars[active_trig_idx]["open"])
        if trig_ref > 0 and ((bo_open - trig_ref) / trig_ref * 100.0) > chase_warn_pct:
            gap_chase_warning = True
    bo_date_str = bars[active_trig_idx]["date"] if active_trig_idx is not None else None
    has_caution_since_bo = bool(
        status == "Triggered"
        and bo_date_str
        and any(m.get("type") == "caution" and str(m.get("date") or "") >= bo_date_str for m in markers)
    )
    ref_d_for_lockin: Optional[dt.date] = None
    try:
        ref_d_for_lockin = dt.date.fromisoformat(str(last_bar["date"])[:10])
    except ValueError:
        ref_d_for_lockin = None
    lockin_info = _compute_lockin_info(
        listing_date or bars[0]["date"][:10],
        ref_date=ref_d_for_lockin,
        warn_before=lockin_before,
        warn_after=lockin_after,
    )
    liq_info = _compute_liquidity_vdu_circuit(bars, c)
    base_num = (
        max(1, len(clean_signals))
        if status == "Triggered"
        else len(clean_signals) + 1
    )
    base_label = f"Base #{base_num}"

    row = {
        "symbol": symbol,
        "timeframe": timeframe,
        "status": status,
        "status_reason": status_reason,
        "bars": len(bars),
        "trading_day_num": last_day_num,
        "day_badge": day_badge,
        "is_fresh_ipo": is_fresh_ipo,
        "risk_label": risk_label,
        "recommended_trail": recommended_trail,
        "listing_date": listing_date or bars[0]["date"][:10],
        "listing_date_source": "nse" if listing_date else "first_bar",
        "last_date": last_bar["date"],
        "close": last_bar["close"],
        "prev_day_low": prev_bar["low"] if prev_bar else None,
        "highest_high": last_ev["highest_high"],
        "base_drop_pct": last_ev["base_drop_pct"],
        "quiet_window": quiet_window,
        "quiet_label": quiet_label,
        "quiet_date": quiet_date,
        "entry": entry_price,
        "stop": stop_price,
        "target_2r": target_price,
        "breakout_date": bo_date_str,
        "breakout_age_bars": breakout_age_bars,
        "is_fresh_bo": is_fresh_bo,
        "current_r": current_r,
        "breakout_vol_ratio": breakout_vol_ratio,
        "volume_confirmed": volume_confirmed,
        "chase_pct": chase_pct,
        "chase_warning": chase_warning,
        "gap_chase_warning": gap_chase_warning,
        "has_caution_since_bo": has_caution_since_bo,
        "lockin_30d_date": lockin_info["lockin_30d_date"],
        "lockin_90d_date": lockin_info["lockin_90d_date"],
        "lockin_alert": lockin_info["lockin_alert"],
        "avg_turnover_cr": liq_info["avg_turnover_cr"],
        "low_liquidity": liq_info["low_liquidity"],
        "vdu_pct": liq_info["vdu_pct"],
        "near_circuit": liq_info["near_circuit"],
        "base_num": base_num,
        "base_label": base_label,
        "rs_vs_nifty_pct": None,
        "vol_contraction_ratio": last_ev["vol_contraction_ratio"],
        "range_pct": last_ev["range_pct"],
        "avg_prev_range_pct": last_ev["avg_prev_range_pct"],
        "caution": last_ev["is_caution"],
        "parabolic": last_ev["is_parabolic"],
        "ema9": emas.get("ema9", [None])[-1] if emas.get("ema9") else None,
        "ema21": emas.get("ema21", [None])[-1] if emas.get("ema21") else None,
        "ema50": emas.get("ema50", [None])[-1] if emas.get("ema50") else None,
        "signal_count": len(clean_signals),
    }

    levels = {
        "base_high": last_ev["highest_high"],
        "quiet_date": quiet_date,
        "entry": entry_price,
        "stop": stop_price,
        "target_2r": target_price,
        "breakout_date": row["breakout_date"],
        "prev_day_low": prev_bar["low"] if prev_bar else None,
    }

    chart_payload = {
        "symbol": symbol,
        "timeframe": timeframe,
        "listing_date": row["listing_date"],
        "listing_date_source": row["listing_date_source"],
        "status": status,
        "status_reason": status_reason,
        "bars": bars,
        "emas": emas,
        "markers": markers,
        "levels": levels,
        "backtest_signals": clean_signals,
        "row": row,
    }
    return row, chart_payload, clean_signals


def _load_symbols(list_path: Path) -> List[str]:
    if not list_path.exists():
        return []
    syms: List[str] = []
    seen = set()
    for line in list_path.read_text(encoding="utf-8").splitlines():
        s = line.strip().upper()
        if not s or s.startswith("#") or s in seen:
            continue
        seen.add(s)
        syms.append(s)
    return syms


def _load_listing_dates(meta_path: Path) -> Dict[str, str]:
    """Load symbol -> YYYY-MM-DD listing dates (supports flat dict and legacy nested format)."""
    if not meta_path.exists():
        return {}
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {}
        nested = data.get("listing_dates")
        if isinstance(nested, dict):
            return {str(k).upper(): str(v)[:10] for k, v in nested.items() if v}
        out: Dict[str, str] = {}
        for k, v in data.items():
            if isinstance(v, str) and len(v) >= 10 and v[4] == "-" and v[7] == "-":
                out[str(k).upper()] = v[:10]
        return out
    except Exception:
        return {}


def _fetch_missing_ipo_bars(symbol: str, cache_dir: Path, period_1d: str = "3mo", period_1h: str = "1mo") -> bool:
    """Download real NSE bars from Yahoo Finance for a newly listed IPO missing from cache."""
    try:
        import yfinance as yf
    except Exception:
        return False

    ticker = f"{symbol}.NS"
    cache_dir.mkdir(parents=True, exist_ok=True)
    pq_1d = cache_dir / f"{symbol}_1d.parquet"
    pq_1h = cache_dir / f"{symbol}_1h.parquet"
    fetched = False

    try:
        df_1d = yf.download(ticker, period=period_1d, interval="1d", progress=False, auto_adjust=False)
        if df_1d is not None and not df_1d.empty:
            if isinstance(df_1d.columns, pd.MultiIndex):
                df_1d.columns = [c[0] for c in df_1d.columns]
            df_1d.to_parquet(pq_1d)
            fetched = True
    except Exception:
        pass

    if fetched and not pq_1h.exists():
        try:
            df_1h = yf.download(ticker, period=period_1h, interval="1h", progress=False, auto_adjust=False)
            if df_1h is not None and not df_1h.empty:
                if isinstance(df_1h.columns, pd.MultiIndex):
                    df_1h.columns = [c[0] for c in df_1h.columns]
                df_1h.to_parquet(pq_1h)
        except Exception:
            pass

    return fetched


def _backfill_daily_from_1h(
    bars_1d: List[Dict[str, Any]],
    bars_1h: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Backfill missing daily bars from real 1h bars when Yahoo's 1d feed is truncated."""
    if not bars_1h:
        return bars_1d
    by_date: Dict[str, Dict[str, Any]] = {str(b["date"]): b for b in bars_1d if b.get("date")}
    grouped_1h: Dict[str, List[Dict[str, Any]]] = {}
    for b in bars_1h:
        d = str(b.get("date") or "")[:10]
        if d:
            grouped_1h.setdefault(d, []).append(b)
    added = False
    for d, day_bars in grouped_1h.items():
        if d in by_date or not day_bars:
            continue
        by_date[d] = {
            "date": d,
            "open": float(day_bars[0]["open"]),
            "high": max(float(x["high"]) for x in day_bars),
            "low": min(float(x["low"]) for x in day_bars),
            "close": float(day_bars[-1]["close"]),
            "volume": sum(float(x.get("volume") or 0.0) for x in day_bars),
        }
        added = True
    if not added:
        return bars_1d
    return [by_date[d] for d in sorted(by_date)]


def export_ipo_base(
    config_path: Path = DEFAULT_CONFIG_PATH,
    list_path: Path = DEFAULT_LIST_PATH,
    meta_path: Path = DEFAULT_META_PATH,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    out_summary: Path = DEFAULT_OUT_SUMMARY,
    out_charts_dir: Path = DEFAULT_OUT_CHARTS_DIR,
    fetch_missing: bool = False,
) -> Dict[str, Any]:
    """Scan all cached Young IPO daily parquets and write summary + chart JSONs."""
    cfg = load_config(config_path)
    symbols = _load_symbols(list_path)
    listing_dates = _load_listing_dates(meta_path)
    max_trading_days = int(cfg.get("max_trading_days", 42))
    max_age_days = int(cfg.get("max_age_days", 60))

    # Ensure brand-new IPOs present in NSE listing metadata (young_ipo_meta.json)
    # are never missed even if young_ipo_symbols.txt is stale.
    today_d = dt.datetime.now(IST).date()
    seen_syms = set(symbols)
    added_from_meta = 0
    for sym_m, ld_str in sorted(listing_dates.items()):
        if sym_m in seen_syms:
            continue
        try:
            ld = dt.date.fromisoformat(ld_str[:10])
        except ValueError:
            continue
        age_d = (today_d - ld).days
        if 0 <= age_d <= max_age_days:
            symbols.append(sym_m)
            seen_syms.add(sym_m)
            added_from_meta += 1

    out_charts_dir.mkdir(parents=True, exist_ok=True)
    out_summary.parent.mkdir(parents=True, exist_ok=True)

    rows: List[Dict[str, Any]] = []
    rows_1h: List[Dict[str, Any]] = []
    uturn_rows: List[Dict[str, Any]] = []
    all_signals: List[Dict[str, Any]] = []
    nifty_bars = _load_nifty_daily(cache_dir)
    nifty_by_date = {str(b["date"])[:10]: float(b["close"]) for b in nifty_bars if b.get("date")}
    market_regime = compute_market_regime(nifty_bars)
    missing_cache = 0
    skipped_older = 0
    fetched_missing = 0

    import re as _re
    for sym in symbols:
        if not _re.fullmatch(r"[A-Z0-9&_-]{1,20}", str(sym or "").strip().upper()):
            missing_cache += 1
            continue
        pq = cache_dir / f"{sym}_1d.parquet"
        pq_1h = cache_dir / f"{sym}_1h.parquet"
        bars_1d: List[Dict[str, Any]] = []
        session_day_map: Dict[str, int] = {}

        if not pq.exists() and fetch_missing:
            # Only fetch missing bars for recent IPOs (listed <= max_age_days) to stay fast.
            ld_str = listing_dates.get(sym)
            should_fetch = False
            if ld_str:
                try:
                    age_d = (today_d - dt.date.fromisoformat(ld_str[:10])).days
                    should_fetch = 0 <= age_d <= max_age_days
                except ValueError:
                    should_fetch = False
            if should_fetch and _fetch_missing_ipo_bars(sym, cache_dir):
                fetched_missing += 1

        if not pq.exists():
            missing_cache += 1
            continue
        try:
            df = pd.read_parquet(pq)
            bars_1d = normalize_daily_df(df)
        except Exception:
            continue

        # Load 1h bars early so truncated 1d feeds (e.g. LALBABA) are backfilled from real 1h sessions
        bars_1h: List[Dict[str, Any]] = []
        if pq_1h.exists():
            try:
                df_1h = pd.read_parquet(pq_1h)
                bars_1h = normalize_intraday_df(df_1h)
            except Exception:
                bars_1h = []
        if bars_1h:
            bars_1d = _backfill_daily_from_1h(bars_1d, bars_1h)

        session_day_map = {b["date"]: idx_d + 1 for idx_d, b in enumerate(bars_1d)}

        if not bars_1d:
            continue
        # Enforce max_age_days via known NSE listing date even if cache is truncated (H-38)
        ld_known = listing_dates.get(sym)
        if ld_known and max_age_days > 0:
            try:
                if (today_d - dt.date.fromisoformat(ld_known[:10])).days > max_age_days:
                    skipped_older += 1
                    continue
            except ValueError:
                pass
        if max_trading_days > 0 and len(bars_1d) > max_trading_days:
            skipped_older += 1
            continue

        row, chart_payload, sigs = scan_symbol(
            sym, bars_1d, cfg=cfg, listing_date=listing_dates.get(sym), timeframe="1d", session_day_map=session_day_map
        )
        row["rs_vs_nifty_pct"] = compute_rs_vs_nifty(bars_1d, nifty_by_date)
        row.update(detect_golden_zone(bars_1d))
        ut = detect_ipo_uturn(sym, bars_1d, min_turnover_cr=float(cfg.get("min_avg_turnover_cr", 10.0)))
        if ut is not None:
            ut["rs_vs_nifty_pct"] = row.get("rs_vs_nifty_pct")
            row["uturn_status"] = ut["uturn_status"]
            row["uturn_entry"] = ut.get("entry")
            row["uturn_stop"] = ut.get("stop")
            uturn_rows.append(ut)
        rows.append(row)
        all_signals.extend(sigs)

        # Evaluate 1h timeframe using updated daily session_day_map
        row_1h, chart_1h, _ = scan_symbol(
            sym, bars_1h, cfg=cfg, listing_date=listing_dates.get(sym), timeframe="1h", session_day_map=session_day_map or None
        )
        rows_1h.append(row_1h)

        # Attach compact 1h payload onto the same symbol JSON (backward-compatible)
        chart_payload["row_1h"] = row_1h
        chart_payload["bars_1h"] = bars_1h[-250:]
        chart_payload["emas_1h"] = {k: v[-250:] for k, v in (chart_1h.get("emas") or {}).items()}
        chart_payload["markers_1h"] = chart_1h.get("markers") or []
        chart_payload["levels_1h"] = chart_1h.get("levels") or {}
        # Atomic write to avoid truncated JSON on crash/interruption
        _chart_path = out_charts_dir / f"{sym}.json"
        _tmp_path = _chart_path.with_suffix(".json.tmp")
        _tmp_path.write_text(json.dumps(chart_payload, separators=(",", ":")), encoding="utf-8")
        _tmp_path.replace(_chart_path)

    rows = sort_rows_priority(rows)
    rows_1h = sort_rows_priority(rows_1h)
    all_signals.sort(key=lambda s: (s.get("breakout_date") or "", s.get("symbol") or ""), reverse=True)

    # Cross-link 1D and 1H confluence (both Ready or Triggered)
    status_1d_map = {r["symbol"]: r.get("status") for r in rows}
    status_1h_map = {r["symbol"]: r.get("status") for r in rows_1h}
    active_set = {"Ready", "Triggered"}
    for r in rows:
        st_h = status_1h_map.get(r["symbol"])
        r["other_tf_status"] = st_h
        r["confluence_1d_1h"] = bool(r.get("status") in active_set and st_h in active_set)
        g, gs = compute_setup_grade(r)
        r["setup_grade"] = g
        r["setup_score"] = gs
    for r in rows_1h:
        st_d = status_1d_map.get(r["symbol"])
        r["other_tf_status"] = st_d
        r["confluence_1d_1h"] = bool(r.get("status") in active_set and st_d in active_set)
        g, gs = compute_setup_grade(r)
        r["setup_grade"] = g
        r["setup_score"] = gs
    rows = sort_rows_priority(rows)
    rows_1h = sort_rows_priority(rows_1h)
    _ut_ord = {"Triggered": 0, "Ready": 1, "Watch": 2}
    uturn_rows.sort(key=lambda u: (_ut_ord.get(u["uturn_status"], 3), 1 if u.get("low_liquidity") else 0, 1 if u.get("gap_skip") else 0, u["tight_3d_pct"], u["symbol"]))
    counts_uturn: Dict[str, int] = {}
    for u in uturn_rows:
        counts_uturn[u["uturn_status"]] = counts_uturn.get(u["uturn_status"], 0) + 1

    counts: Dict[str, int] = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    counts_1h: Dict[str, int] = {}
    for r in rows_1h:
        counts_1h[r["status"]] = counts_1h.get(r["status"], 0) + 1

    fresh_rows = [r for r in rows if r.get("is_fresh_ipo") and r.get("status") in ("Triggered", "Ready", "Forming")]
    fresh_rows_1h = [r for r in rows_1h if r.get("is_fresh_ipo") and r.get("status") in ("Triggered", "Ready", "Forming")]

    now_ist = dt.datetime.now(IST)
    session_mode = "Live" if _is_nse_live_session(now_ist) else "EOD"
    backtest_stats = compute_backtest_stats(all_signals)
    summary = {
        "generated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "session_mode": session_mode,
        "market_regime": market_regime,
        "data_source": "yfinance 1d + 1h OHLCV cache",
        "universe_count": len(rows),
        "skipped_older_count": skipped_older,
        "missing_cache_count": missing_cache,
        "fetched_missing_count": fetched_missing,
        "added_from_meta_count": added_from_meta,
        "max_trading_days": max_trading_days,
        "listing_dates_source": "nse_meta" if listing_dates else "first_bar_fallback",
        "counts": counts,
        "counts_1h": counts_1h,
        "counts_uturn": counts_uturn,
        "fresh_priority_count": len(fresh_rows),
        "fresh_priority_count_1h": len(fresh_rows_1h),
        "backtest_stats": backtest_stats,
        "config": cfg,
        "rows": rows,
        "rows_1h": rows_1h,
        "uturn_rows": uturn_rows,
        "backtest_signals": all_signals,
    }
    out_summary.write_text(json.dumps(summary, separators=(",", ":")), encoding="utf-8")
    return summary


DEFAULT_ALERT_STATE_PATH = Path("docs/data/ipo_base_alerts_state.json")
DEFAULT_TELEGRAM_STATUS_PATH = Path("docs/data/telegram_status.json")
IPO_BASE_SITE_URL = "https://sanjay-mech.github.io/Tight-coil/?view=ipo_base"


def _alert_key(row: Dict[str, Any]) -> str:
    sym = str(row.get("symbol") or "").upper()
    st = str(row.get("status") or "")
    dt_ref = str(row.get("breakout_date") or row.get("quiet_date") or row.get("last_date") or "")
    return f"{sym}|{st}|{dt_ref}"


def _format_alert_row(r: Dict[str, Any], icon: str) -> str:
    import html as _html
    sym = _html.escape(str(r.get("symbol") or "").upper(), quote=True)
    day_badge = r.get("day_badge") or (f"Day {r['trading_day']}" if r.get("trading_day") else "")
    entry = f"₹{r['entry']:.2f}" if r.get("entry") is not None else "—"
    stop = f"₹{r['stop']:.2f}" if r.get("stop") is not None else "—"
    drop = f"{r['base_drop_pct']:.1f}%" if r.get("base_drop_pct") is not None else "—"
    q_lbl = r.get("quiet_label") or ""
    flags = []
    if r.get("volume_confirmed"):
        vr = r.get("breakout_vol_ratio")
        flags.append(f"Vol ✓ ({vr:.2f}x)" if vr is not None else "Vol ✓")
    elif r.get("status") == "Triggered":
        flags.append("Low Vol")
    if r.get("confluence_1d_1h"):
        flags.append("1D+1H ★")
    if r.get("gap_chase_warning"):
        flags.append("Gap Risk")
    if r.get("chase_warning"):
        flags.append(f"Don't chase (+{r.get('chase_pct', 0):.1f}%)")
    if r.get("caution") or r.get("has_caution_since_bo"):
        flags.append("Caution")
    if r.get("lockin_alert"):
        flags.append(r["lockin_alert"])
    if r.get("risk_label"):
        flags.append("Short history")
    meta = _html.escape(" · ".join(x for x in [day_badge, f"Drop {drop}", q_lbl, *flags] if x), quote=True)
    return f"{icon} <b>{sym}</b> | Entry {entry} | Stop {stop}\n   <i>{meta}</i>"


def format_ipo_base_telegram_message(
    fresh_triggered: List[Dict[str, Any]],
    fresh_ready: List[Dict[str, Any]],
    older_triggered: List[Dict[str, Any]],
    asof_label: str = "",
    fresh_max_days: int = 21,
    max_age_days: int = 60,
) -> str:
    """Build concise HTML Telegram message for new IPO Base signals (Fresh IPOs first)."""
    import html as _html
    div = "━━━━━━━━━━━━━━━━"
    lines = ["📊 <b>IPO Base Setup Alerts</b>"]
    if asof_label:
        lines.append(f"📅 <i>{_html.escape(str(asof_label), quote=True)}</i>")
    lines.append(div)
    if fresh_triggered:
        lines.append(f"\n🚨 <b>Fresh IPO Breakouts · Day ≤ {int(fresh_max_days)} ({len(fresh_triggered)})</b>")
        lines.extend(_format_alert_row(r, "🚀") for r in fresh_triggered)
    if fresh_ready:
        lines.append(f"\n👀 <b>Fresh IPOs Ready · Quiet Day ({len(fresh_ready)})</b>")
        lines.extend(_format_alert_row(r, "🟢") for r in fresh_ready)
    if older_triggered:
        lines.append(f"\n⚡ <b>Other IPO Base Breakouts · ≤ {int(max_age_days)}D ({len(older_triggered)})</b>")
        lines.extend(_format_alert_row(r, "📈") for r in older_triggered)
    lines.append(f"\n{div}")
    lines.append(f'🌐 <a href="{IPO_BASE_SITE_URL}"><b>Open IPO Base Scanner →</b></a>')
    lines.append("⚠️ <i>Educational only — not investment advice, not SEBI-registered.</i>")
    return "\n".join(lines)


def send_ipo_base_telegram_alerts(
    summary: Dict[str, Any],
    state_path: Path = DEFAULT_ALERT_STATE_PATH,
    status_path: Path = DEFAULT_TELEGRAM_STATUS_PATH,
    send_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    """Send deduplicated Telegram alerts for new Triggered and Fresh Ready IPO Base setups."""
    seen: set[str] = set()
    if state_path.exists():
        try:
            old = json.loads(state_path.read_text(encoding="utf-8"))
            seen = {str(x) for x in (old.get("sent_keys") or [])}
        except Exception:
            seen = set()

    rows = summary.get("rows") or []
    fresh_triggered = [
        r for r in rows
        if r.get("is_fresh_ipo") and r.get("status") == "Triggered" and _alert_key(r) not in seen
    ]
    fresh_ready = [
        r for r in rows
        if r.get("is_fresh_ipo") and r.get("status") == "Ready" and _alert_key(r) not in seen
    ]
    older_triggered = [
        r for r in rows
        if not r.get("is_fresh_ipo") and r.get("status") == "Triggered" and _alert_key(r) not in seen
    ]

    new_rows = fresh_triggered + fresh_ready + older_triggered
    if not new_rows:
        return {"sent": False, "new_count": 0, "reason": "no_new_signals"}

    msg = format_ipo_base_telegram_message(
        fresh_triggered,
        fresh_ready,
        older_triggered,
        asof_label=str(summary.get("generated_at_ist") or ""),
    )

    if send_fn is None:
        from telegram_status import send_telegram_with_status
        ok = bool(send_telegram_with_status(msg, kind="ipo_base", status_path=status_path, parse_mode="HTML"))
    else:
        ok = bool(send_fn(msg))

    if ok:
        new_keys = [_alert_key(r) for r in new_rows]
        merged = sorted(seen | set(new_keys))[-500:]
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(
            json.dumps({"updated_at_ist": summary.get("generated_at_ist"), "sent_keys": merged}, indent=2),
            encoding="utf-8",
        )
    return {"sent": ok, "new_count": len(new_rows), "message": msg}


def main() -> None:
    parser = argparse.ArgumentParser(description="Export IPO Base Setup scanner & backtest JSON.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--list", type=Path, default=DEFAULT_LIST_PATH)
    parser.add_argument("--meta", type=Path, default=DEFAULT_META_PATH)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--out-summary", type=Path, default=DEFAULT_OUT_SUMMARY)
    parser.add_argument("--out-charts-dir", type=Path, default=DEFAULT_OUT_CHARTS_DIR)
    parser.add_argument("--fetch-missing", action="store_true", help="Download Yahoo bars for newly listed IPOs missing from cache.")
    parser.add_argument("--send-alerts", action="store_true", help="Send deduplicated Telegram alerts for new setups.")
    parser.add_argument("--alert-state", type=Path, default=DEFAULT_ALERT_STATE_PATH)
    args = parser.parse_args()

    summary = export_ipo_base(
        config_path=args.config,
        list_path=args.list,
        meta_path=args.meta,
        cache_dir=args.cache_dir,
        out_summary=args.out_summary,
        out_charts_dir=args.out_charts_dir,
        fetch_missing=args.fetch_missing,
    )
    print(
        f"Exported IPO Base Setup: {summary['universe_count']} symbols | "
        f"added_from_meta={summary.get('added_from_meta_count', 0)} "
        f"fetched_missing={summary.get('fetched_missing_count', 0)} | "
        f"counts={summary['counts']} | backtest_signals={len(summary['backtest_signals'])}"
    )
    if args.send_alerts:
        alert_res = send_ipo_base_telegram_alerts(summary, state_path=args.alert_state)
        print(f"Telegram alerts: sent={alert_res['sent']} new_count={alert_res['new_count']}")


if __name__ == "__main__":
    main()
