"""
Bearish F&O Option-Buying Scanner (PE Setups) & Point-in-Time Backtester.

Detects explosive bearish breakdown setups on liquid NSE F&O stocks:
  1. Tight-Coil Breakdown (compression -> volume breakdown)
  2. Bear Flag / Pullback Rejection (drop -> weak bounce to EMA9/21 -> red rejection)
  3. Key Support / 20D Low Breakdown (flush on heavy volume, weak close)

Designed specifically for Put (PE) buying: avoids slow drifts by scoring
confluence (sector weakness, RS vs Nifty, RVol, 1D+1H alignment, weak close,
clean air below), flagging IV/results risk, flagging extended entries, and
enforcing a 2-session time-stop in the backtest.

Educational only — not investment advice.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

ROOT = Path(__file__).resolve().parent
DEFAULT_CONFIG_PATH = ROOT / "bearish_fno_config.json"
DEFAULT_FNO_LIST = ROOT / "docs" / "data" / "lists" / "fno_symbols.txt"
DEFAULT_CACHE_DIR = ROOT / "cache" / "yfinance"
DEFAULT_EVENTS_PATH = ROOT / "docs" / "data" / "events.json"
DEFAULT_SECTOR_RS_PATH = ROOT / "docs" / "data" / "sector" / "rs.json"
DEFAULT_OUT_PATH = ROOT / "docs" / "data" / "bearish_fno.json"
DEFAULT_BAN_PATH = ROOT / "docs" / "data" / "fno_ban.json"
DEFAULT_ALERT_STATE_PATH = ROOT / "docs" / "data" / "bearish_fno_alerts_state.json"
DEFAULT_TELEGRAM_STATUS_PATH = ROOT / "docs" / "data" / "telegram_status.json"
BEARISH_FNO_SITE_URL = "https://sanjay-mech.github.io/Tight-coil/?view=bearish_fno"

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
    """Convert daily OHLCV DataFrame into chronologically sorted bar dicts."""
    if df is None or df.empty:
        return []
    work = df.copy()
    col_map = {str(c).strip().lower(): c for c in work.columns}
    needed = ("open", "high", "low", "close", "volume")
    if not all(k in col_map for k in needed):
        return []
    work = work.sort_index()
    bars: List[Dict[str, Any]] = []
    seen = set()
    for idx, row in work.iterrows():
        date_str = pd.Timestamp(idx).strftime("%Y-%m-%d") if isinstance(idx, (pd.Timestamp, dt.datetime, dt.date)) else str(idx)[:10]
        if date_str in seen:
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
        seen.add(date_str)
        bars.append({"date": date_str, "open": round(o, 2), "high": round(h, 2), "low": round(l, 2), "close": round(c, 2), "volume": int(round(v))})
    return bars


def _is_nse_live_session(now_ist: dt.datetime) -> bool:
    if now_ist.weekday() >= 5:
        return False
    mins = now_ist.hour * 60 + now_ist.minute
    return (9 * 60 + 15) <= mins <= (15 * 60 + 30)


def _close_pos_in_range(bar: Dict[str, Any]) -> float:
    rng = float(bar["high"]) - float(bar["low"])
    if rng <= 0:
        return 0.5
    return (float(bar["close"]) - float(bar["low"])) / rng


def _rvol_at(bars: List[Dict[str, Any]], idx: int, lookback: int = 20) -> Optional[float]:
    start = max(0, idx - lookback)
    prev = bars[start:idx]
    if not prev:
        return None
    avg = sum(float(x["volume"]) for x in prev) / len(prev)
    if avg <= 0:
        return None
    return round(float(bars[idx]["volume"]) / avg, 2)


def _detect_setups_at(
    bars: List[Dict[str, Any]],
    idx: int,
    ema9: List[Optional[float]],
    ema20: List[Optional[float]],
    ema50: List[Optional[float]],
    cfg: Dict[str, Any],
    include_mod_vol: bool = False,
) -> Optional[Dict[str, Any]]:
    """
    Strictly causal check for bearish setups at bar ``idx`` using ONLY ``0..idx``.
    Returns dict with setup metadata if Triggered or Ready, else None.
    """
    if idx < 25:
        return None
    b = bars[idx]
    e9 = ema9[idx]
    e20 = ema20[idx]
    e50 = ema50[idx]
    if e20 is None or e50 is None or e9 is None:
        return None

    coil_n = int(cfg.get("coil_bars", 5))
    max_coil_w = float(cfg.get("max_coil_width_pct", 6.0))
    min_rvol_coil = float(cfg.get("min_rvol_coil", 1.8))
    min_rvol_supp = float(cfg.get("min_rvol_support", 1.5))
    mod_vol_min = float(cfg.get("mod_vol_min_rvol", 1.2))
    rvol_lb = int(cfg.get("rvol_lookback", 20))
    bf_drop_pct = float(cfg.get("bear_flag_drop_pct", 6.0))
    bf_drop_lb = int(cfg.get("bear_flag_drop_lookback", 12))
    bf_bounce_n = int(cfg.get("bear_flag_bounce_bars", 4))
    min_rvol_bf = float(cfg.get("min_rvol_bear_flag", 1.2))
    supp_lb = int(cfg.get("support_lookback", 20))
    bottom_pct = float(cfg.get("bottom_close_pct", 0.25))
    max_ext_pct = float(cfg.get("max_extension_pct", 2.5))
    max_risk_pct = float(cfg.get("max_risk_pct", 6.0))
    partial_r = float(cfg.get("partial_exit_r", 2.0))

    rvol = _rvol_at(bars, idx, rvol_lb)
    close_pos = _close_pos_in_range(b)
    downtrend = b["close"] < e20 and b["close"] < e50

    # --- Setup 1: Bearish Tight-Coil Breakdown ---
    coil_slice = bars[idx - coil_n : idx]
    if len(coil_slice) == coil_n:
        c_high = max(x["high"] for x in coil_slice)
        c_low = min(x["low"] for x in coil_slice)
        c_width = ((c_high - c_low) / c_low * 100.0) if c_low > 0 else 999.0
        prev_vol_slice = bars[max(0, idx - coil_n - 10) : idx - coil_n]
        coil_avg_vol = sum(x["volume"] for x in coil_slice) / len(coil_slice)
        prev_avg_vol = (sum(x["volume"] for x in prev_vol_slice) / len(prev_vol_slice)) if prev_vol_slice else coil_avg_vol
        vol_dry = coil_avg_vol <= prev_avg_vol

        if downtrend and c_width <= max_coil_w and vol_dry:
            # Triggered breakdown below coil low
            eff_coil_rvol = mod_vol_min if include_mod_vol else min_rvol_coil
            if b["close"] < c_low and rvol is not None and rvol >= eff_coil_rvol:
                entry = round(c_low, 2)
                stop = round(c_high, 2)
                risk_pct = (stop - entry) / entry * 100.0 if entry > 0 else 999.0
                if risk_pct > max_risk_pct:
                    stop = round(entry * (1.0 + max_risk_pct / 100.0), 2)
                    risk_pct = max_risk_pct
                risk_ps = stop - entry
                ext_pct = (entry - b["close"]) / entry * 100.0 if entry > 0 else 0.0
                return {
                    "setup": "Tight-Coil BD",
                    "status": "Triggered",
                    "entry": entry,
                    "stop": stop,
                    "target_2r": round(entry - partial_r * risk_ps, 2),
                    "risk_pct": round(risk_pct, 2),
                    "rvol": rvol,
                    "mod_vol": bool(rvol < min_rvol_coil),
                    "coil_width_pct": round(c_width, 2),
                    "close_pos": round(close_pos, 2),
                    "extension_pct": round(ext_pct, 2),
                    "extended": ext_pct > max_ext_pct,
                    "reason": f"Broke {coil_n}d coil low {entry:.2f} (width {c_width:.1f}%, RVol {rvol:.2f}x)",
                }
            # Ready setup: price sitting near coil low inside tight coil
            if b["close"] >= c_low and ((b["close"] - c_low) / c_low * 100.0) <= 2.0 and b["close"] <= c_high:
                entry = round(c_low, 2)
                stop = round(c_high, 2)
                risk_pct = (stop - entry) / entry * 100.0 if entry > 0 else 999.0
                if risk_pct > max_risk_pct:
                    stop = round(entry * (1.0 + max_risk_pct / 100.0), 2)
                    risk_pct = max_risk_pct
                risk_ps = stop - entry
                return {
                    "setup": "Tight-Coil BD",
                    "status": "Ready",
                    "entry": entry,
                    "stop": stop,
                    "target_2r": round(entry - partial_r * risk_ps, 2),
                    "risk_pct": round(risk_pct, 2),
                    "rvol": rvol,
                    "coil_width_pct": round(c_width, 2),
                    "close_pos": round(close_pos, 2),
                    "extension_pct": 0.0,
                    "extended": False,
                    "reason": f"Tight {coil_n}d coil ({c_width:.1f}%) below EMA20/50; watch break < {entry:.2f}",
                }

    # --- Setup 2: Bear Flag / Pullback Rejection ---
    if idx >= bf_drop_lb + bf_bounce_n and b["close"] < e50:
        impulse_slice = bars[idx - bf_drop_lb - bf_bounce_n : idx - bf_bounce_n + 1]
        bounce_slice = bars[idx - bf_bounce_n : idx]
        imp_high = max(x["high"] for x in impulse_slice)
        imp_low = min(x["low"] for x in impulse_slice)
        drop_pct = ((imp_high - imp_low) / imp_high * 100.0) if imp_high > 0 else 0.0
        b_high = max(x["high"] for x in bounce_slice + [b])
        imp_vol = sum(x["volume"] for x in impulse_slice) / len(impulse_slice)
        b_vol = sum(x["volume"] for x in bounce_slice) / len(bounce_slice)
        touched_ema = b_high >= min(e9, e20) * 0.995
        red_reject = b["close"] < b["open"] and b["close"] < bars[idx - 1]["low"] and close_pos <= 0.40
        eff_bf_rvol = mod_vol_min if include_mod_vol else min_rvol_bf
        if drop_pct >= bf_drop_pct and b_vol < imp_vol and touched_ema and red_reject and (rvol is not None and rvol >= eff_bf_rvol):
            entry = round(bars[idx - 1]["low"], 2)
            stop = round(max(b["high"], b_high), 2)
            risk_pct = (stop - entry) / entry * 100.0 if entry > 0 else 999.0
            if risk_pct > max_risk_pct:
                stop = round(entry * (1.0 + max_risk_pct / 100.0), 2)
                risk_pct = max_risk_pct
            risk_ps = stop - entry
            ext_pct = (entry - b["close"]) / entry * 100.0 if entry > 0 else 0.0
            return {
                "setup": "Bear Flag",
                "status": "Triggered",
                "entry": entry,
                "stop": stop,
                "target_2r": round(entry - partial_r * risk_ps, 2),
                "risk_pct": round(risk_pct, 2),
                "rvol": rvol,
                "mod_vol": bool(rvol < min_rvol_bf),
                "coil_width_pct": None,
                "close_pos": round(close_pos, 2),
                "extension_pct": round(ext_pct, 2),
                "extended": ext_pct > max_ext_pct,
                "reason": f"Rejected EMA9/21 after -{drop_pct:.1f}% drop; closed below prior low {entry:.2f}",
            }

    # --- Setup 3: Key Support / 20D Low Breakdown ---
    supp_slice = bars[idx - supp_lb : idx]
    if len(supp_slice) == supp_lb and b["close"] < e20:
        supp_low = min(x["low"] for x in supp_slice)
        eff_supp_rvol = mod_vol_min if include_mod_vol else min_rvol_supp
        if b["close"] < supp_low and rvol is not None and rvol >= eff_supp_rvol and close_pos <= bottom_pct:
            entry = round(supp_low, 2)
            stop = round(min(max(b["high"], entry * 1.03), entry * (1.0 + max_risk_pct / 100.0)), 2)
            risk_pct = (stop - entry) / entry * 100.0 if entry > 0 else 0.0
            risk_ps = max(stop - entry, 0.01)
            ext_pct = (entry - b["close"]) / entry * 100.0 if entry > 0 else 0.0
            return {
                "setup": "Support BD",
                "status": "Triggered",
                "entry": entry,
                "stop": stop,
                "target_2r": round(entry - partial_r * risk_ps, 2),
                "risk_pct": round(risk_pct, 2),
                "rvol": rvol,
                "mod_vol": bool(rvol < min_rvol_supp),
                "coil_width_pct": None,
                "close_pos": round(close_pos, 2),
                "extension_pct": round(ext_pct, 2),
                "extended": ext_pct > max_ext_pct,
                "reason": f"Broke {supp_lb}d low {entry:.2f} (RVol {rvol:.2f}x, close in bottom {int(close_pos*100)}%)",
            }

    return None


def _compute_rsi14(closes: List[float], idx: int) -> Optional[float]:
    if idx < 14:
        return None
    gains, losses = 0.0, 0.0
    for k in range(idx - 13, idx + 1):
        diff = closes[k] - closes[k - 1]
        if diff > 0:
            gains += diff
        else:
            losses -= diff
    if losses == 0:
        return 100.0
    rs = (gains / 14.0) / (losses / 14.0)
    return round(100.0 - (100.0 / (1.0 + rs)), 1)


def _compute_clean_air(bars: List[Dict[str, Any]], idx: int, entry: float, clean_air_pct: float) -> bool:
    """True if no prior 60d swing low lies within ``clean_air_pct`` below entry."""
    prior = bars[max(0, idx - 60) : max(0, idx - 5)]
    if not prior or entry <= 0:
        return True
    floor_lim = entry * (1.0 - clean_air_pct / 100.0)
    return not any(floor_lim <= float(x["low"]) < entry for x in prior)


def _compute_confluence_score(
    weak_sector: bool,
    rs_vs_nifty: Optional[float],
    rvol: Optional[float],
    tf_1h_align: bool,
    close_pos: float,
    clean_air: bool,
    cfg: Dict[str, Any],
) -> Tuple[int, List[str]]:
    w = cfg.get("score_weights") or {}
    score = 0
    tags: List[str] = []
    if weak_sector:
        score += int(w.get("weak_sector", 25))
        tags.append("Weak Sector")
    if rs_vs_nifty is not None and rs_vs_nifty < 0:
        score += int(w.get("negative_rs", 20))
        tags.append(f"RS {rs_vs_nifty:+.1f}%")
    if rvol is not None and rvol >= 2.0:
        score += int(w.get("high_rvol", 20))
        tags.append(f"RVol {rvol:.2f}x")
    if tf_1h_align:
        score += int(w.get("tf_1h_align", 15))
        tags.append("1D+1H ★")
    if close_pos <= float(cfg.get("bottom_close_pct", 0.25)):
        score += int(w.get("weak_close", 10))
        tags.append("Weak Close")
    if clean_air:
        score += int(w.get("clean_air", 10))
        tags.append("Clean Air")
    return min(100, score), tags


def compute_market_regime(nifty_bars: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not nifty_bars or len(nifty_bars) < 20:
        return None
    closes = [float(b["close"]) for b in nifty_bars]
    last_c = closes[-1]
    sma20 = sum(closes[-20:]) / 20.0
    sma50 = sum(closes[-50:]) / 50.0 if len(closes) >= 50 else None
    ret_10d = ((last_c - closes[-11]) / closes[-11] * 100.0) if len(closes) >= 11 and closes[-11] > 0 else 0.0
    above20 = last_c >= sma20
    above50 = (last_c >= sma50) if sma50 is not None else above20
    if not above20 and not above50:
        regime = "Risk-Off"
        pe_bias = "Favorable for PE"
    elif above20 and above50:
        regime = "Risk-On"
        pe_bias = "Be Selective"
    else:
        regime = "Caution"
        pe_bias = "Neutral / A+ Only"
    return {
        "regime": regime,
        "pe_bias": pe_bias,
        "close": round(last_c, 2),
        "sma20": round(sma20, 2),
        "sma50": round(sma50, 2) if sma50 is not None else None,
        "ret_10d_pct": round(ret_10d, 2),
        "asof": nifty_bars[-1]["date"],
    }


def _compute_rs_20d(bars: List[Dict[str, Any]], nifty_by_date: Dict[str, float]) -> Optional[float]:
    if len(bars) < 21 or not nifty_by_date:
        return None
    d0 = bars[-21]["date"]
    d1 = bars[-1]["date"]
    n0 = nifty_by_date.get(d0)
    n1 = nifty_by_date.get(d1)
    if n0 is None or n1 is None or n0 <= 0 or bars[-21]["close"] <= 0:
        return None
    s_ret = (bars[-1]["close"] - bars[-21]["close"]) / bars[-21]["close"] * 100.0
    n_ret = (n1 - n0) / n0 * 100.0
    return round(s_ret - n_ret, 1)


def _check_1h_alignment(bars_1h: List[Dict[str, Any]]) -> bool:
    """True when latest 1H close is below 1H EMA21."""
    if len(bars_1h) < 21:
        return False
    closes = [float(x["close"]) for x in bars_1h]
    e21 = _ema_series(closes, 21)[-1]
    return bool(e21 is not None and closes[-1] < e21)


def backtest_symbol(
    symbol: str,
    bars: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Strictly causal walk-forward backtest for triggered bearish setups.
    Enforces stop, 2R target, and 2-session time-stop (critical for PE buying).
    """
    c = cfg or load_config()
    if len(bars) < 30:
        return []
    closes = [float(x["close"]) for x in bars]
    ema9 = _ema_series(closes, 9)
    ema20 = _ema_series(closes, 20)
    ema50 = _ema_series(closes, 50)
    lb = int(c.get("backtest_lookback_bars", 120))
    fwd = int(c.get("backtest_forward_bars", 10))
    time_stop = int(c.get("time_stop_bars", 2))
    partial_r = float(c.get("partial_exit_r", 2.0))
    start_i = max(25, len(bars) - lb)

    signals: List[Dict[str, Any]] = []
    cooldown_until = -1
    for i in range(start_i, len(bars)):
        if i <= cooldown_until:
            continue
        det = _detect_setups_at(bars, i, ema9, ema20, ema50, c)
        if not det or det["status"] != "Triggered":
            continue
        entry = float(det["entry"])
        stop = float(det["stop"])
        target = float(det["target_2r"])
        risk_ps = max(stop - entry, 0.01)

        outcome = "Open"
        exit_date = None
        exit_price = None
        r_mult = None
        max_drop = 0.0
        drop_2d = None
        drop_5d = None

        end_j = min(len(bars) - 1, i + fwd)
        for j in range(i + 1, end_j + 1):
            bj = bars[j]
            age = j - i
            cur_drop = (entry - float(bj["low"])) / entry * 100.0
            if cur_drop > max_drop:
                max_drop = cur_drop
            if age == 2:
                drop_2d = round((entry - float(bj["close"])) / entry * 100.0, 2)
            if age == 5:
                drop_5d = round((entry - float(bj["close"])) / entry * 100.0, 2)

            if float(bj["high"]) >= stop:
                outcome = "Stop"
                exit_date = bj["date"]
                exit_price = stop
                r_mult = -1.0
                cooldown_until = j
                break
            if float(bj["low"]) <= target:
                outcome = "Target Hit"
                exit_date = bj["date"]
                exit_price = target
                r_mult = round(partial_r, 2)
                cooldown_until = j
                break
            if age == time_stop and float(bj["close"]) >= entry * 0.995:
                outcome = "Time Stop"
                exit_date = bj["date"]
                exit_price = float(bj["close"])
                r_mult = round((entry - exit_price) / risk_ps, 2)
                cooldown_until = j
                break
        else:
            if end_j > i:
                cooldown_until = end_j

        signals.append({
            "symbol": symbol,
            "setup": det["setup"],
            "date": bars[i]["date"],
            "entry": entry,
            "stop": stop,
            "target_2r": target,
            "rvol": det["rvol"],
            "outcome": outcome,
            "exit_date": exit_date,
            "exit_price": exit_price,
            "r_multiple": r_mult,
            "max_drop_pct": round(max_drop, 2),
            "drop_2d_pct": drop_2d,
            "drop_5d_pct": drop_5d,
        })
    return signals


def compute_backtest_stats(signals: List[Dict[str, Any]]) -> Dict[str, Any]:
    def _bucket(items: List[Dict[str, Any]]) -> Dict[str, Any]:
        closed = [s for s in items if s.get("r_multiple") is not None]
        wins = [s for s in items if s.get("outcome") == "Target Hit"]
        stops = [s for s in items if s.get("outcome") == "Stop"]
        t_stops = [s for s in items if s.get("outcome") == "Time Stop"]
        d2 = [float(s["drop_2d_pct"]) for s in items if s.get("drop_2d_pct") is not None]
        d5 = [float(s["drop_5d_pct"]) for s in items if s.get("drop_5d_pct") is not None]
        return {
            "count": len(items),
            "wins": len(wins),
            "stops": len(stops),
            "time_stops": len(t_stops),
            "win_rate_pct": round(len(wins) / len(closed) * 100.0, 1) if closed else None,
            "avg_r": round(sum(float(s["r_multiple"]) for s in closed) / len(closed), 2) if closed else None,
            "avg_2d_drop_pct": round(sum(d2) / len(d2), 2) if d2 else None,
            "avg_5d_drop_pct": round(sum(d5) / len(d5), 2) if d5 else None,
        }

    return {
        "overall": _bucket(signals),
        "tight_coil_bd": _bucket([s for s in signals if s.get("setup") == "Tight-Coil BD"]),
        "bear_flag": _bucket([s for s in signals if s.get("setup") == "Bear Flag"]),
        "support_bd": _bucket([s for s in signals if s.get("setup") == "Support BD"]),
    }


def _load_events_risk_map(events_path: Path, ref_date: dt.date, days_ahead: int = 3) -> Dict[str, str]:
    if not events_path.exists():
        return {}
    out: Dict[str, str] = {}
    try:
        data = json.loads(events_path.read_text(encoding="utf-8"))
        items = data.get("events") or data.get("items") or (data if isinstance(data, list) else [])
        for it in items:
            if not isinstance(it, dict):
                continue
            sym = str(it.get("symbol") or "").upper()
            d_str = str(it.get("date") or it.get("ex_date") or "")[:10]
            purp = str(it.get("purpose") or it.get("category") or it.get("title") or "").lower()
            if not sym or not d_str or ("result" not in purp and "earning" not in purp):
                continue
            try:
                ed = dt.date.fromisoformat(d_str)
                delta = (ed - ref_date).days
                if 0 <= delta <= days_ahead:
                    out[sym] = f"Results in {delta}d" if delta > 0 else "Results today"
            except ValueError:
                continue
    except Exception:
        pass
    return out


def _load_weak_sector_symbols(sector_rs_path: Path) -> set[str]:
    if not sector_rs_path.exists():
        return set()
    weak = set()
    try:
        data = json.loads(sector_rs_path.read_text(encoding="utf-8"))
        stocks = data.get("stocks") or {}
        if isinstance(stocks, dict):
            for sym, info in stocks.items():
                if isinstance(info, dict):
                    rs_val = info.get("rs_rating") or info.get("rs")
                    if rs_val is not None and float(rs_val) < 40:
                        weak.add(str(sym).upper())
    except Exception:
        pass
    return weak


def export_bearish_fno(
    config_path: Path = DEFAULT_CONFIG_PATH,
    fno_list_path: Path = DEFAULT_FNO_LIST,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    events_path: Path = DEFAULT_EVENTS_PATH,
    sector_rs_path: Path = DEFAULT_SECTOR_RS_PATH,
    out_path: Path = DEFAULT_OUT_PATH,
) -> Dict[str, Any]:
    cfg = load_config(config_path)
    now_ist = dt.datetime.now(IST)
    today_d = now_ist.date()

    symbols: List[str] = []
    if fno_list_path.exists():
        seen = set()
        for line in fno_list_path.read_text(encoding="utf-8").splitlines():
            s = line.strip().upper()
            if s and not s.startswith("#") and s not in seen and re.fullmatch(r"[A-Z0-9&_-]{1,20}", s):
                seen.add(s)
                symbols.append(s)

    nifty_bars: List[Dict[str, Any]] = []
    for name in ("^NSEI_1d.parquet", "NIFTY_1d.parquet", "NSEI_1d.parquet"):
        p = cache_dir / name
        if p.exists():
            try:
                nifty_bars = normalize_daily_df(pd.read_parquet(p))
                if nifty_bars:
                    break
            except Exception:
                continue
    nifty_by_date = {b["date"]: float(b["close"]) for b in nifty_bars}
    market_regime = compute_market_regime(nifty_bars)

    iv_risk_map = _load_events_risk_map(events_path, today_d, int(cfg.get("iv_risk_days_ahead", 3)))
    weak_rs_set = _load_weak_sector_symbols(sector_rs_path)
    ban_set: set[str] = set()
    if DEFAULT_BAN_PATH.exists():
        try:
            ban_set = {str(s).upper() for s in (json.loads(DEFAULT_BAN_PATH.read_text(encoding="utf-8")).get("symbols") or [])}
        except Exception:
            ban_set = set()
    clean_air_pct = float(cfg.get("clean_air_pct", 2.5))
    time_stop_bars = int(cfg.get("time_stop_bars", 2))

    rows: List[Dict[str, Any]] = []
    all_signals: List[Dict[str, Any]] = []
    scanned = 0

    for sym in symbols:
        pq_1d = cache_dir / f"{sym}_1d.parquet"
        if not pq_1d.exists():
            continue
        try:
            bars_1d = normalize_daily_df(pd.read_parquet(pq_1d))
        except Exception:
            continue
        if len(bars_1d) < 26:
            continue
        scanned += 1

        closes = [float(x["close"]) for x in bars_1d]
        ema9 = _ema_series(closes, 9)
        ema20 = _ema_series(closes, 20)
        ema50 = _ema_series(closes, 50)
        ema200 = _ema_series(closes, 200)
        last_idx = len(bars_1d) - 1
        last_ema200 = ema200[last_idx]
        below_ema200 = bool(last_ema200 is not None and closes[last_idx] < last_ema200)

        det = _detect_setups_at(bars_1d, last_idx, ema9, ema20, ema50, cfg, include_mod_vol=True)
        all_signals.extend(backtest_symbol(sym, bars_1d, cfg))
        if not det:
            continue

        # Optional 1H alignment (keep full intraday timestamp bars)
        tf_1h_align = False
        pq_1h = cache_dir / f"{sym}_1h.parquet"
        if pq_1h.exists():
            try:
                df_1h = pd.read_parquet(pq_1h)
                if df_1h is not None and not df_1h.empty:
                    col_map = {str(c).strip().lower(): c for c in df_1h.columns}
                    if "close" in col_map:
                        closes_1h = [float(x) for x in df_1h.sort_index()[col_map["close"]].dropna().tolist()]
                        if len(closes_1h) >= 21:
                            e21_1h = _ema_series(closes_1h, 21)[-1]
                            tf_1h_align = bool(e21_1h is not None and closes_1h[-1] < e21_1h)
            except Exception:
                tf_1h_align = False

        rs_20d = _compute_rs_20d(bars_1d, nifty_by_date)
        weak_sector = sym in weak_rs_set
        clean_air = _compute_clean_air(bars_1d, last_idx, det["entry"], clean_air_pct)
        b_last = bars_1d[last_idx]
        b_rng = max(float(b_last["high"]) - float(b_last["low"]), 0.001)
        body_ratio = round((float(b_last["open"]) - float(b_last["close"])) / b_rng, 2)
        strong_body = bool(body_ratio >= 0.6)
        low_50d = min(float(x["low"]) for x in bars_1d[max(0, last_idx - 50) : last_idx]) if last_idx >= 10 else None
        brk_50d_low = bool(low_50d is not None and float(b_last["close"]) < low_50d)
        lwick_pct = round((min(float(b_last["open"]), float(b_last["close"])) - float(b_last["low"])) / b_rng * 100.0, 1)
        hammer_trap = bool(lwick_pct > 35.0)
        consec_red = 0
        for k in range(last_idx, max(-1, last_idx - 8), -1):
            if float(bars_1d[k]["close"]) < float(bars_1d[k]["open"]):
                consec_red += 1
            else:
                break
        exhaustion = bool(consec_red >= 4)
        rsi14 = _compute_rsi14(closes, last_idx)
        rsi_oversold = bool(rsi14 is not None and rsi14 < 30.0)
        prev_close = float(bars_1d[last_idx - 1]["close"]) if last_idx >= 1 else 0.0
        gap_down_pct = round((prev_close - float(b_last["open"])) / prev_close * 100.0, 1) if prev_close > 0 else 0.0
        gap_down_break = bool(gap_down_pct >= 3.0)
        is_sniper = bool(
            det["status"] == "Triggered"
            and det["rvol"] is not None
            and det["rvol"] >= 2.0
            and rs_20d is not None
            and rs_20d <= -5.0
            and below_ema200
        )
        score, tags = _compute_confluence_score(
            weak_sector=weak_sector,
            rs_vs_nifty=rs_20d,
            rvol=det["rvol"],
            tf_1h_align=tf_1h_align,
            close_pos=det["close_pos"],
            clean_air=clean_air,
            cfg=cfg,
        )
        # Quality tie-breakers: reward momentum/solid red body/tight coil; penalize Hammer Trap & exhaustion
        if rsi_oversold:
            score += 5
        if body_ratio >= 0.5:
            score += 5
        elif body_ratio < 0:
            score -= 5
        cw_pct = det.get("coil_width_pct")
        if cw_pct is not None and float(cw_pct) <= 4.0:
            score += 5
        if hammer_trap:
            score -= 15
        if exhaustion:
            score -= 5
        score = max(0, min(100, score))
        iv_msg = iv_risk_map.get(sym)
        if iv_msg:
            tags.append(f"IV Risk ({iv_msg})")
        if last_ema200 is not None:
            tags.append("< EMA200" if below_ema200 else "≥ EMA200")
        if brk_50d_low:
            tags.append("50D Low Brk")
        if strong_body:
            tags.append("Strong Body")
        if hammer_trap:
            tags.append("Hammer Trap")
        if exhaustion:
            tags.append(f"{consec_red} Red Days")
        if rsi_oversold:
            tags.append(f"RSI {rsi14:.0f}")
        if gap_down_break:
            tags.append(f"Gap Dn -{gap_down_pct:.1f}%")
        if is_sniper:
            tags.insert(0, "A++ Sniper")
        in_fno_ban = sym in ban_set
        if in_fno_ban:
            tags.insert(0, "F&O BAN")
        is_mod_vol = bool(det.get("mod_vol"))
        if is_mod_vol:
            tags.append("Mod Vol")

        rows.append({
            "symbol": sym,
            "setup": det["setup"],
            "status": det["status"],
            "score": score,
            "tags": tags,
            "date": bars_1d[-1]["date"],
            "close": bars_1d[-1]["close"],
            "entry": det["entry"],
            "stop": det["stop"],
            "target_2r": det["target_2r"],
            "risk_pct": det["risk_pct"],
            "rvol": det["rvol"],
            "mod_vol": is_mod_vol,
            "coil_width_pct": det["coil_width_pct"],
            "close_pos": det["close_pos"],
            "extension_pct": det["extension_pct"],
            "extended": det["extended"],
            "rs_20d_pct": rs_20d,
            "tf_1h_align": tf_1h_align,
            "weak_sector": weak_sector,
            "clean_air": clean_air,
            "ema200": _round2(last_ema200),
            "below_ema200": below_ema200 if last_ema200 is not None else None,
            "body_ratio": body_ratio,
            "strong_body": strong_body,
            "brk_50d_low": brk_50d_low,
            "is_sniper": is_sniper,
            "lower_wick_pct": lwick_pct,
            "hammer_trap": hammer_trap,
            "consec_red": consec_red,
            "exhaustion": exhaustion,
            "rsi14": rsi14,
            "rsi_oversold": rsi_oversold,
            "gap_down_pct": gap_down_pct,
            "gap_down_break": gap_down_break,
            "in_fno_ban": in_fno_ban,
            "iv_risk": bool(iv_msg),
            "iv_risk_label": iv_msg,
            "time_stop_bars": time_stop_bars,
            "strike_guide": "ATM / 1-strike ITM PE (next month if last 5 days of expiry)",
            "reason": det["reason"],
        })

    rows.sort(key=lambda r: (
        0 if r.get("is_sniper") else 1,
        0 if (r["status"] == "Triggered" and not r.get("mod_vol")) else (1 if r["status"] == "Triggered" else 2),
        -r["score"],
        r["extended"],
        r["symbol"],
    ))
    all_signals.sort(key=lambda s: (s.get("date") or "", s.get("symbol") or ""), reverse=True)
    counts = {
        "Triggered": sum(1 for r in rows if r["status"] == "Triggered" and not r.get("mod_vol")),
        "ModVol": sum(1 for r in rows if r.get("mod_vol")),
        "Ready": sum(1 for r in rows if r["status"] == "Ready"),
        "A_Plus": sum(1 for r in rows if r["score"] >= 70 and not r.get("mod_vol")),
        "Sniper": sum(1 for r in rows if r.get("is_sniper")),
    }

    payload = {
        "generated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "session_mode": "Live" if _is_nse_live_session(now_ist) else "EOD",
        "market_regime": market_regime,
        "universe_count": len(symbols),
        "scanned_count": scanned,
        "counts": counts,
        "backtest_stats": compute_backtest_stats(all_signals),
        "config": cfg,
        "rows": rows,
        "backtest_signals": all_signals[:300],
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


def _bfno_alert_key(row: Dict[str, Any]) -> str:
    sym = str(row.get("symbol") or "").upper()
    setup = str(row.get("setup") or "")
    st = str(row.get("status") or "")
    dt_ref = str(row.get("date") or "")
    return f"{sym}|{setup}|{st}|{dt_ref}"


def _format_bfno_alert_row(r: Dict[str, Any], icon: str) -> str:
    import html as _html
    sym = _html.escape(str(r.get("symbol") or "").upper(), quote=True)
    setup = _html.escape(str(r.get("setup") or ""), quote=True)
    entry = f"{r['entry']:.2f}" if r.get("entry") is not None else "—"
    stop = f"{r['stop']:.2f}" if r.get("stop") is not None else "—"
    tgt = f"{r['target_2r']:.2f}" if r.get("target_2r") is not None else "—"
    score = int(r.get("score") or 0)
    parts = [setup, f"Score {score}"]
    if r.get("is_sniper"):
        parts.insert(0, "🎯 A++ SNIPER")
    if r.get("in_fno_ban"):
        parts.insert(0, "🚫 F&O BAN (NO PE)")
    if r.get("brk_50d_low"):
        parts.append("50D Low Brk")
    if r.get("strong_body"):
        parts.append("Strong Body")
    if r.get("rsi_oversold") and r.get("rsi14") is not None:
        parts.append(f"🔥 RSI {r['rsi14']:.0f}")
    if r.get("gap_down_break") and r.get("gap_down_pct") is not None:
        parts.append(f"⚡ Gap Dn -{r['gap_down_pct']:.1f}%")
    if r.get("hammer_trap"):
        parts.append("⚠️ Hammer Trap")
    if r.get("exhaustion"):
        parts.append(f"⚠️ {r.get('consec_red', 4)}+ Red Days")
    if r.get("rvol") is not None:
        parts.append(f"RVol {r['rvol']:.2f}x")
    if r.get("tf_1h_align"):
        parts.append("1D+1H ★")
    if r.get("weak_sector"):
        parts.append("Weak Sec")
    if r.get("rs_20d_pct") is not None:
        parts.append(f"RS {r['rs_20d_pct']:+.1f}%")
    if r.get("below_ema200") is True:
        parts.append("< EMA200")
    elif r.get("below_ema200") is False:
        parts.append("≥ EMA200")
    if r.get("iv_risk"):
        parts.append(r.get("iv_risk_label") or "IV Risk")
    if r.get("extended") and r.get("extension_pct") is not None:
        parts.append(f"Ext -{r['extension_pct']:.1f}%")
    meta = _html.escape(" · ".join(parts), quote=True)
    return f"{icon} <b>{sym}</b> | E {entry} | SL {stop} | Tgt {tgt}\n   <i>{meta}</i>"


def format_bearish_fno_telegram_message(
    triggered: List[Dict[str, Any]],
    ready: List[Dict[str, Any]],
    asof_label: str = "",
    regime: Optional[Dict[str, Any]] = None,
) -> str:
    import html as _html
    div = "━━━━━━━━━━━━━━━━"
    lines = ["🐻 <b>Bearish F&amp;O Alerts (A+ PE Setups)</b>"]
    if asof_label:
        lines.append(f"📅 <i>{_html.escape(str(asof_label), quote=True)}</i>")
    if regime and regime.get("regime"):
        lines.append(
            f"🧭 Regime: <b>{_html.escape(str(regime['regime']), quote=True)}</b> "
            f"<i>({_html.escape(str(regime.get('pe_bias') or ''), quote=True)})</i>"
        )
    lines.append(div)
    if triggered:
        lines.append(f"\n🚨 <b>Triggered A+ Breakdowns ({len(triggered)})</b>")
        lines.extend(_format_bfno_alert_row(r, "🔻") for r in triggered)
    if ready:
        lines.append(f"\n👀 <b>Ready A+ Coils ({len(ready)})</b>")
        lines.extend(_format_bfno_alert_row(r, "🟡") for r in ready)
    lines.append(f"\n{div}")
    lines.append("⏱ <i>Rule: ATM / 1-strike ITM PE · 1.5R target · 3-session time stop</i>")
    lines.append(f'🌐 <a href="{BEARISH_FNO_SITE_URL}"><b>Open PE Setups →</b></a>')
    lines.append("⚠️ <i>Educational only — not investment advice, not SEBI-registered.</i>")
    return "\n".join(lines)


def send_bearish_fno_telegram_alerts(
    payload: Dict[str, Any],
    min_score: int = 70,
    state_path: Path = DEFAULT_ALERT_STATE_PATH,
    status_path: Path = DEFAULT_TELEGRAM_STATUS_PATH,
    send_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    """Send deduplicated Telegram alerts for A+ non-extended Bearish F&O PE setups."""
    seen: set[str] = set()
    if state_path.exists():
        try:
            st_data = json.loads(state_path.read_text(encoding="utf-8"))
            seen = set(str(k) for k in (st_data.get("sent_keys") or []))
        except Exception:
            seen = set()

    rows = payload.get("rows") or []
    triggered = [
        r for r in rows
        if r.get("status") == "Triggered"
        and not r.get("mod_vol")
        and int(r.get("score") or 0) >= min_score
        and _bfno_alert_key(r) not in seen
    ]
    ready = [
        r for r in rows
        if r.get("status") == "Ready"
        and not r.get("hammer_trap")
        and int(r.get("score") or 0) >= min_score
        and _bfno_alert_key(r) not in seen
    ]
    new_rows = triggered + ready
    if not new_rows:
        return {"sent": False, "new_count": 0, "message": ""}

    msg = format_bearish_fno_telegram_message(
        triggered=triggered,
        ready=ready,
        asof_label=str(payload.get("generated_at_ist") or ""),
        regime=payload.get("market_regime"),
    )
    if send_fn is None:
        from telegram_status import send_telegram_with_status
        ok = bool(send_telegram_with_status(msg, kind="bearish_fno", status_path=status_path, parse_mode="HTML"))
    else:
        ok = bool(send_fn(msg))

    if ok:
        new_keys = [_bfno_alert_key(r) for r in new_rows]
        merged = sorted(seen | set(new_keys))[-500:]
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(
            json.dumps({"updated_at_ist": payload.get("generated_at_ist"), "sent_keys": merged}, indent=2),
            encoding="utf-8",
        )
    return {"sent": ok, "new_count": len(new_rows), "message": msg}


def main() -> None:
    parser = argparse.ArgumentParser(description="Bearish F&O PE setup scanner & backtester.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--fno-list", type=Path, default=DEFAULT_FNO_LIST)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--send-alerts", action="store_true", help="Send deduplicated Telegram alerts for A+ setups.")
    parser.add_argument("--alert-state", type=Path, default=DEFAULT_ALERT_STATE_PATH)
    parser.add_argument("--min-alert-score", type=int, default=70)
    args = parser.parse_args()

    res = export_bearish_fno(
        config_path=args.config,
        fno_list_path=args.fno_list,
        cache_dir=args.cache_dir,
        out_path=args.out,
    )
    print(
        f"Exported Bearish F&O: scanned={res['scanned_count']}/{res['universe_count']} | "
        f"counts={res['counts']} | bt_signals={len(res['backtest_signals'])}"
    )
    if args.send_alerts:
        alert_res = send_bearish_fno_telegram_alerts(
            res, min_score=args.min_alert_score, state_path=args.alert_state
        )
        print(f"Telegram alerts: sent={alert_res['sent']} new_count={alert_res['new_count']}")


if __name__ == "__main__":
    main()
