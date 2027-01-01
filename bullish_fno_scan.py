"""
Bullish F&O Option-Buying Scanner (CE Setups) & Point-in-Time Backtester.

Detects explosive bullish breakout setups on liquid NSE F&O stocks:
  1. Tight-Coil Breakout (compression -> volume breakout)
  2. Bull Flag / Pullback Breakout (rally -> low-vol pullback to EMA9/20 -> green BO)
  3. 20D High Breakout (heavy volume close in top 25% of range)

Mirror of bearish_fno_scan.py tuned with backtest-proven defaults:
  - RVol >= 2.0x, 1.5R target, 3-session time-stop
  - Highlights: 50D High Brk, Strong Body >= 60%, RSI > 70, Gap Up >= 3%
  - Trap warning: Shooting Star (upper wick > 35%)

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
DEFAULT_CONFIG_PATH = ROOT / "bullish_fno_config.json"
DEFAULT_FNO_LIST = ROOT / "docs" / "data" / "lists" / "fno_symbols.txt"
DEFAULT_CACHE_DIR = ROOT / "cache" / "yfinance"
DEFAULT_EVENTS_PATH = ROOT / "docs" / "data" / "events.json"
DEFAULT_SECTOR_RS_PATH = ROOT / "docs" / "data" / "sector" / "rs.json"
DEFAULT_OUT_PATH = ROOT / "docs" / "data" / "bullish_fno.json"
DEFAULT_BAN_PATH = ROOT / "docs" / "data" / "fno_ban.json"
DEFAULT_ALERT_STATE_PATH = ROOT / "docs" / "data" / "bullish_fno_alerts_state.json"
DEFAULT_TELEGRAM_STATUS_PATH = ROOT / "docs" / "data" / "telegram_status.json"
BULLISH_FNO_SITE_URL = "https://sanjay-mech.github.io/Tight-coil/?view=bullish_fno"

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


def normalize_daily_df(df: pd.DataFrame) -> List[Dict[str, Any]]:
    if df is None or df.empty:
        return []
    work = df.copy()
    col_map = {str(c).strip().lower(): c for c in work.columns}
    if not all(k in col_map for k in ("open", "high", "low", "close", "volume")):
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
        if any(math.isnan(x) or math.isinf(x) for x in (o, h, l, c, v)) or o <= 0 or c <= 0 or h <= 0 or l <= 0 or v < 0:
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
    prev = bars[max(0, idx - lookback) : idx]
    if not prev:
        return None
    avg = sum(float(x["volume"]) for x in prev) / len(prev)
    return round(float(bars[idx]["volume"]) / avg, 2) if avg > 0 else None


def _detect_setups_at(
    bars: List[Dict[str, Any]],
    idx: int,
    ema9: List[Optional[float]],
    ema20: List[Optional[float]],
    ema50: List[Optional[float]],
    cfg: Dict[str, Any],
    include_mod_vol: bool = False,
) -> Optional[Dict[str, Any]]:
    if idx < 25:
        return None
    b = bars[idx]
    e9, e20, e50 = ema9[idx], ema20[idx], ema50[idx]
    if e9 is None or e20 is None or e50 is None:
        return None

    coil_n = int(cfg.get("coil_bars", 5))
    max_coil_w = float(cfg.get("max_coil_width_pct", 6.0))
    min_rvol_coil = float(cfg.get("min_rvol_coil", 2.0))
    min_rvol_high = float(cfg.get("min_rvol_high", 2.0))
    min_rvol_bf = float(cfg.get("min_rvol_bull_flag", 2.0))
    mod_vol_min = float(cfg.get("mod_vol_min_rvol", 1.2))
    rvol_lb = int(cfg.get("rvol_lookback", 20))
    bf_gain_pct = float(cfg.get("bull_flag_gain_pct", 6.0))
    bf_gain_lb = int(cfg.get("bull_flag_gain_lookback", 12))
    bf_pb_n = int(cfg.get("bull_flag_pullback_bars", 4))
    high_lb = int(cfg.get("high_lookback", 20))
    top_pct = float(cfg.get("top_close_pct", 0.75))
    max_ext_pct = float(cfg.get("max_extension_pct", 2.5))
    max_risk_pct = float(cfg.get("max_risk_pct", 6.0))
    partial_r = float(cfg.get("partial_exit_r", 1.5))

    rvol = _rvol_at(bars, idx, rvol_lb)
    close_pos = _close_pos_in_range(b)
    uptrend = b["close"] > e20 and b["close"] > e50

    # --- Setup 1: Bullish Tight-Coil Breakout ---
    cs = bars[idx - coil_n : idx]
    if len(cs) == coil_n:
        ch = max(x["high"] for x in cs)
        cl = min(x["low"] for x in cs)
        cw = ((ch - cl) / cl * 100.0) if cl > 0 else 999.0
        pv = bars[max(0, idx - coil_n - 10) : idx - coil_n]
        vdry = (sum(x["volume"] for x in cs) / len(cs)) <= ((sum(x["volume"] for x in pv) / len(pv)) if pv else 1e18)
        if uptrend and cw <= max_coil_w and vdry:
            eff_coil_rvol = mod_vol_min if include_mod_vol else min_rvol_coil
            if b["close"] > ch and rvol is not None and rvol >= eff_coil_rvol:
                entry = round(ch, 2)
                stop = round(max(cl, entry * (1.0 - max_risk_pct / 100.0)), 2)
                risk_ps = max(entry - stop, 0.01)
                ext_pct = (b["close"] - entry) / entry * 100.0 if entry > 0 else 0.0
                return {
                    "setup": "Tight-Coil BO",
                    "status": "Triggered",
                    "entry": entry,
                    "stop": stop,
                    "target_r": round(entry + partial_r * risk_ps, 2),
                    "risk_pct": round((entry - stop) / entry * 100.0, 2),
                    "rvol": rvol,
                    "mod_vol": bool(rvol < min_rvol_coil),
                    "coil_width_pct": round(cw, 2),
                    "close_pos": round(close_pos, 2),
                    "extension_pct": round(ext_pct, 2),
                    "extended": ext_pct > max_ext_pct,
                    "reason": f"Broke {coil_n}d coil high {entry:.2f} (width {cw:.1f}%, RVol {rvol:.2f}x)",
                }
            if b["close"] <= ch and ((ch - b["close"]) / ch * 100.0) <= 2.0 and b["close"] >= cl:
                entry = round(ch, 2)
                stop = round(max(cl, entry * (1.0 - max_risk_pct / 100.0)), 2)
                risk_ps = max(entry - stop, 0.01)
                return {
                    "setup": "Tight-Coil BO",
                    "status": "Ready",
                    "entry": entry,
                    "stop": stop,
                    "target_r": round(entry + partial_r * risk_ps, 2),
                    "risk_pct": round((entry - stop) / entry * 100.0, 2),
                    "rvol": rvol,
                    "coil_width_pct": round(cw, 2),
                    "close_pos": round(close_pos, 2),
                    "extension_pct": 0.0,
                    "extended": False,
                    "reason": f"Tight {coil_n}d coil ({cw:.1f}%) above EMA20/50; watch break > {entry:.2f}",
                }

    # --- Setup 2: Bull Flag / Pullback Breakout ---
    if idx >= bf_gain_lb + bf_pb_n and b["close"] > e50:
        imp = bars[idx - bf_gain_lb - bf_pb_n : idx - bf_pb_n + 1]
        pb = bars[idx - bf_pb_n : idx]
        ih = max(x["high"] for x in imp)
        il = min(x["low"] for x in imp)
        gain_pct = ((ih - il) / il * 100.0) if il > 0 else 0.0
        pb_low = min(x["low"] for x in pb + [b])
        imp_v = sum(x["volume"] for x in imp) / len(imp)
        pb_v = sum(x["volume"] for x in pb) / len(pb)
        touched = pb_low <= max(e9, e20) * 1.005
        green_bo = b["close"] > b["open"] and b["close"] > bars[idx - 1]["high"] and close_pos >= 0.60
        eff_bf_rvol = mod_vol_min if include_mod_vol else min_rvol_bf
        if gain_pct >= bf_gain_pct and pb_v < imp_v and touched and green_bo and (rvol is not None and rvol >= eff_bf_rvol):
            entry = round(bars[idx - 1]["high"], 2)
            stop = round(max(min(b["low"], pb_low), entry * (1.0 - max_risk_pct / 100.0)), 2)
            risk_ps = max(entry - stop, 0.01)
            ext_pct = (b["close"] - entry) / entry * 100.0 if entry > 0 else 0.0
            return {
                "setup": "Bull Flag",
                "status": "Triggered",
                "entry": entry,
                "stop": stop,
                "target_r": round(entry + partial_r * risk_ps, 2),
                "risk_pct": round((entry - stop) / entry * 100.0, 2),
                "rvol": rvol,
                "mod_vol": bool(rvol < min_rvol_bf),
                "coil_width_pct": None,
                "close_pos": round(close_pos, 2),
                "extension_pct": round(ext_pct, 2),
                "extended": ext_pct > max_ext_pct,
                "reason": f"Bounced off EMA9/20 after +{gain_pct:.1f}% rally; broke prior high {entry:.2f}",
            }

    # --- Setup 3: 20D High Breakout ---
    hs = bars[idx - high_lb : idx]
    if len(hs) == high_lb and b["close"] > e20:
        h20 = max(x["high"] for x in hs)
        eff_hi_rvol = mod_vol_min if include_mod_vol else min_rvol_high
        if b["close"] > h20 and rvol is not None and rvol >= eff_hi_rvol and close_pos >= top_pct:
            entry = round(h20, 2)
            stop = round(max(min(b["low"], entry * 0.97), entry * (1.0 - max_risk_pct / 100.0)), 2)
            risk_ps = max(entry - stop, 0.01)
            ext_pct = (b["close"] - entry) / entry * 100.0 if entry > 0 else 0.0
            return {
                "setup": "20D High BO",
                "status": "Triggered",
                "entry": entry,
                "stop": stop,
                "target_r": round(entry + partial_r * risk_ps, 2),
                "risk_pct": round((entry - stop) / entry * 100.0, 2),
                "rvol": rvol,
                "mod_vol": bool(rvol < min_rvol_high),
                "coil_width_pct": None,
                "close_pos": round(close_pos, 2),
                "extension_pct": round(ext_pct, 2),
                "extended": ext_pct > max_ext_pct,
                "reason": f"Broke {high_lb}d high {entry:.2f} (RVol {rvol:.2f}x, close in top {int((1-close_pos)*100)+1}%)",
            }

    return None


def _compute_clean_air(bars: List[Dict[str, Any]], idx: int, entry: float, clean_air_pct: float) -> bool:
    prior = bars[max(0, idx - 60) : max(0, idx - 5)]
    if not prior or entry <= 0:
        return True
    ceil_lim = entry * (1.0 + clean_air_pct / 100.0)
    return not any(entry < float(x["high"]) <= ceil_lim for x in prior)


def _compute_confluence_score(
    strong_sector: bool,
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
    if strong_sector:
        score += int(w.get("strong_sector", 25))
        tags.append("Strong Sec")
    if rs_vs_nifty is not None and rs_vs_nifty > 0:
        score += int(w.get("positive_rs", 20))
        tags.append(f"RS {rs_vs_nifty:+.1f}%")
    if rvol is not None and rvol >= 2.0:
        score += int(w.get("high_rvol", 20))
        tags.append(f"RVol {rvol:.2f}x")
    if tf_1h_align:
        score += int(w.get("tf_1h_align", 15))
        tags.append("1D+1H ★")
    if close_pos >= float(cfg.get("top_close_pct", 0.75)):
        score += int(w.get("strong_close", 10))
        tags.append("Strong Close")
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
    if above20 and above50:
        regime, ce_bias = "Risk-On", "Favorable for CE"
    elif not above20 and not above50:
        regime, ce_bias = "Risk-Off", "Be Selective"
    else:
        regime, ce_bias = "Caution", "Neutral / A+ Only"
    return {
        "regime": regime,
        "ce_bias": ce_bias,
        "close": round(last_c, 2),
        "sma20": round(sma20, 2),
        "sma50": round(sma50, 2) if sma50 is not None else None,
        "ret_10d_pct": round(ret_10d, 2),
        "asof": nifty_bars[-1]["date"],
    }


def _compute_rs_20d(bars: List[Dict[str, Any]], nifty_by_date: Dict[str, float]) -> Optional[float]:
    if len(bars) < 21 or not nifty_by_date:
        return None
    n0 = nifty_by_date.get(bars[-21]["date"])
    n1 = nifty_by_date.get(bars[-1]["date"])
    if not n0 or not n1 or bars[-21]["close"] <= 0:
        return None
    return round((bars[-1]["close"] / bars[-21]["close"] - n1 / n0) * 100.0, 1)


def backtest_symbol(symbol: str, bars: List[Dict[str, Any]], cfg: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    c = cfg or load_config()
    if len(bars) < 30:
        return []
    closes = [float(x["close"]) for x in bars]
    e9, e20, e50 = _ema_series(closes, 9), _ema_series(closes, 20), _ema_series(closes, 50)
    lb = int(c.get("backtest_lookback_bars", 120))
    fwd = int(c.get("backtest_forward_bars", 10))
    time_stop = int(c.get("time_stop_bars", 3))
    partial_r = float(c.get("partial_exit_r", 1.5))

    signals: List[Dict[str, Any]] = []
    cd = -1
    for i in range(max(25, len(bars) - lb), len(bars)):
        if i <= cd:
            continue
        det = _detect_setups_at(bars, i, e9, e20, e50, c)
        if not det or det["status"] != "Triggered":
            continue
        entry, stop, target = float(det["entry"]), float(det["stop"]), float(det["target_r"])
        risk_ps = max(entry - stop, 0.01)
        outcome, exit_date, exit_price, r_mult = "Open", None, None, None
        max_gain, gain_2d, gain_5d = 0.0, None, None
        end_j = min(len(bars) - 1, i + fwd)
        for j in range(i + 1, end_j + 1):
            bj = bars[j]
            age = j - i
            cur_g = (float(bj["high"]) - entry) / entry * 100.0
            if cur_g > max_gain:
                max_gain = cur_g
            if age == 2:
                gain_2d = round((float(bj["close"]) - entry) / entry * 100.0, 2)
            if age == 5:
                gain_5d = round((float(bj["close"]) - entry) / entry * 100.0, 2)
            if float(bj["low"]) <= stop:
                outcome, exit_date, exit_price, r_mult, cd = "Stop", bj["date"], stop, -1.0, j
                break
            if float(bj["high"]) >= target:
                outcome, exit_date, exit_price, r_mult, cd = "Target Hit", bj["date"], target, round(partial_r, 2), j
                break
            if age == time_stop and float(bj["close"]) <= entry * 1.005:
                outcome, exit_date, exit_price, r_mult, cd = "Time Stop", bj["date"], float(bj["close"]), round((float(bj["close"]) - entry) / risk_ps, 2), j
                break
        else:
            if end_j > i:
                cd = end_j
        signals.append({
            "symbol": symbol, "setup": det["setup"], "date": bars[i]["date"],
            "entry": entry, "stop": stop, "target_r": target, "rvol": det["rvol"],
            "outcome": outcome, "exit_date": exit_date, "exit_price": exit_price,
            "r_multiple": r_mult, "max_gain_pct": round(max_gain, 2),
            "gain_2d_pct": gain_2d, "gain_5d_pct": gain_5d,
        })
    return signals


def compute_backtest_stats(signals: List[Dict[str, Any]]) -> Dict[str, Any]:
    def _bucket(items: List[Dict[str, Any]]) -> Dict[str, Any]:
        closed = [s for s in items if s.get("r_multiple") is not None]
        wins = [s for s in items if s.get("outcome") == "Target Hit"]
        stops = [s for s in items if s.get("outcome") == "Stop"]
        t_stops = [s for s in items if s.get("outcome") == "Time Stop"]
        g2 = [float(s["gain_2d_pct"]) for s in items if s.get("gain_2d_pct") is not None]
        g5 = [float(s["gain_5d_pct"]) for s in items if s.get("gain_5d_pct") is not None]
        return {
            "count": len(items), "wins": len(wins), "stops": len(stops), "time_stops": len(t_stops),
            "win_rate_pct": round(len(wins) / len(closed) * 100.0, 1) if closed else None,
            "avg_r": round(sum(float(s["r_multiple"]) for s in closed) / len(closed), 2) if closed else None,
            "avg_2d_gain_pct": round(sum(g2) / len(g2), 2) if g2 else None,
            "avg_5d_gain_pct": round(sum(g5) / len(g5), 2) if g5 else None,
        }
    return {
        "overall": _bucket(signals),
        "tight_coil_bo": _bucket([s for s in signals if s.get("setup") == "Tight-Coil BO"]),
        "bull_flag": _bucket([s for s in signals if s.get("setup") == "Bull Flag"]),
        "high_20d_bo": _bucket([s for s in signals if s.get("setup") == "20D High BO"]),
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
                delta = (dt.date.fromisoformat(d_str) - ref_date).days
                if 0 <= delta <= days_ahead:
                    out[sym] = f"Results in {delta}d" if delta > 0 else "Results today"
            except ValueError:
                continue
    except Exception:
        pass
    return out


def _load_strong_sector_symbols(sector_rs_path: Path) -> set[str]:
    if not sector_rs_path.exists():
        return set()
    strong = set()
    try:
        stocks = (json.loads(sector_rs_path.read_text(encoding="utf-8")) or {}).get("stocks") or {}
        for sym, info in stocks.items():
            if isinstance(info, dict):
                rs_val = info.get("rs_rating") or info.get("rs")
                if rs_val is not None and float(rs_val) >= 70:
                    strong.add(str(sym).upper())
    except Exception:
        pass
    return strong


def export_bullish_fno(
    config_path: Path = DEFAULT_CONFIG_PATH,
    fno_list_path: Path = DEFAULT_FNO_LIST,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    events_path: Path = DEFAULT_EVENTS_PATH,
    sector_rs_path: Path = DEFAULT_SECTOR_RS_PATH,
    out_path: Path = DEFAULT_OUT_PATH,
) -> Dict[str, Any]:
    cfg = load_config(config_path)
    now_ist = dt.datetime.now(IST)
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
    iv_risk_map = _load_events_risk_map(events_path, now_ist.date(), int(cfg.get("iv_risk_days_ahead", 3)))
    strong_rs_set = _load_strong_sector_symbols(sector_rs_path)
    ban_set: set[str] = set()
    if DEFAULT_BAN_PATH.exists():
        try:
            ban_set = {str(s).upper() for s in (json.loads(DEFAULT_BAN_PATH.read_text(encoding="utf-8")).get("symbols") or [])}
        except Exception:
            ban_set = set()
    clean_air_pct = float(cfg.get("clean_air_pct", 2.5))
    time_stop_bars = int(cfg.get("time_stop_bars", 3))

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
        e9, e20, e50, e200 = _ema_series(closes, 9), _ema_series(closes, 20), _ema_series(closes, 50), _ema_series(closes, 200)
        last_idx = len(bars_1d) - 1
        last_e200 = e200[last_idx]
        above_e200 = bool(last_e200 is not None and closes[last_idx] > last_e200)

        det = _detect_setups_at(bars_1d, last_idx, e9, e20, e50, cfg, include_mod_vol=True)
        all_signals.extend(backtest_symbol(sym, bars_1d, cfg))
        if not det:
            continue

        tf_1h_align = False
        pq_1h = cache_dir / f"{sym}_1h.parquet"
        if pq_1h.exists():
            try:
                df_1h = pd.read_parquet(pq_1h)
                col_map = {str(c).strip().lower(): c for c in df_1h.columns}
                if "close" in col_map:
                    c1h = [float(x) for x in df_1h.sort_index()[col_map["close"]].dropna().tolist()]
                    if len(c1h) >= 21:
                        e21_1h = _ema_series(c1h, 21)[-1]
                        tf_1h_align = bool(e21_1h is not None and c1h[-1] > e21_1h)
            except Exception:
                tf_1h_align = False

        rs_20d = _compute_rs_20d(bars_1d, nifty_by_date)
        strong_sector = sym in strong_rs_set
        clean_air = _compute_clean_air(bars_1d, last_idx, det["entry"], clean_air_pct)
        b_last = bars_1d[last_idx]
        b_rng = max(float(b_last["high"]) - float(b_last["low"]), 0.001)
        body_ratio = round((float(b_last["close"]) - float(b_last["open"])) / b_rng, 2)
        strong_body = bool(body_ratio >= 0.6)
        uwick_pct = round((float(b_last["high"]) - max(float(b_last["open"]), float(b_last["close"]))) / b_rng * 100.0, 1)
        shooting_star = bool(uwick_pct > 35.0)
        h50 = max(float(x["high"]) for x in bars_1d[max(0, last_idx - 50) : last_idx]) if last_idx >= 10 else None
        brk_50d_high = bool(h50 is not None and float(b_last["close"]) > h50)
        rsi14 = _compute_rsi14(closes, last_idx)
        rsi_hot = bool(rsi14 is not None and rsi14 > 70.0)
        prev_c = float(bars_1d[last_idx - 1]["close"]) if last_idx >= 1 else 0.0
        gap_up_pct = round((float(b_last["open"]) - prev_c) / prev_c * 100.0, 1) if prev_c > 0 else 0.0
        gap_up_break = bool(gap_up_pct >= 3.0)

        score, tags = _compute_confluence_score(strong_sector, rs_20d, det["rvol"], tf_1h_align, det["close_pos"], clean_air, cfg)
        # Quality tie-breakers: reward momentum, solid green body & tight coil; penalize doji/rejection
        if rsi_hot:
            score += 5
        if body_ratio >= 0.5:
            score += 5
        elif body_ratio < 0:
            score -= 5
        cw_pct = det.get("coil_width_pct")
        if cw_pct is not None and float(cw_pct) <= 4.0:
            score += 5
        if shooting_star:
            score -= 10
        score = max(0, min(100, score))
        if last_e200 is not None:
            tags.append("> EMA200" if above_e200 else "≤ EMA200")
        if brk_50d_high:
            tags.append("50D High Brk")
        if strong_body:
            tags.append("Strong Body")
        if rsi_hot:
            tags.append(f"RSI {rsi14:.0f}")
        if gap_up_break:
            tags.append(f"Gap Up +{gap_up_pct:.1f}%")
        if shooting_star:
            tags.append("Shooting Star")
        iv_msg = iv_risk_map.get(sym)
        if iv_msg:
            tags.append(f"IV Risk ({iv_msg})")
        in_fno_ban = sym in ban_set
        if in_fno_ban:
            tags.insert(0, "F&O BAN")
        is_mod_vol = bool(det.get("mod_vol"))
        if is_mod_vol:
            tags.append("Mod Vol")

        rows.append({
            "symbol": sym, "setup": det["setup"], "status": det["status"], "score": score, "tags": tags,
            "date": bars_1d[-1]["date"], "close": bars_1d[-1]["close"], "entry": det["entry"],
            "stop": det["stop"], "target_r": det["target_r"], "risk_pct": det["risk_pct"],
            "rvol": det["rvol"], "mod_vol": is_mod_vol, "coil_width_pct": det["coil_width_pct"], "close_pos": det["close_pos"],
            "extension_pct": det["extension_pct"], "extended": det["extended"], "rs_20d_pct": rs_20d,
            "tf_1h_align": tf_1h_align, "strong_sector": strong_sector, "clean_air": clean_air,
            "ema200": _round2(last_e200), "above_ema200": above_e200 if last_e200 is not None else None,
            "body_ratio": body_ratio, "strong_body": strong_body, "upper_wick_pct": uwick_pct,
            "shooting_star": shooting_star, "brk_50d_high": brk_50d_high,
            "rsi14": rsi14, "rsi_hot": rsi_hot, "gap_up_pct": gap_up_pct, "gap_up_break": gap_up_break, "in_fno_ban": in_fno_ban,
            "iv_risk": bool(iv_msg), "iv_risk_label": iv_msg, "time_stop_bars": time_stop_bars,
            "strike_guide": "ATM / 1-strike ITM CE (next month if last 5 days of expiry)",
            "reason": det["reason"],
        })

    rows.sort(key=lambda r: (
        0 if (r["status"] == "Triggered" and not r.get("mod_vol")) else (1 if r["status"] == "Triggered" else 2),
        0 if r.get("gap_up_break") else 1,
        0 if r.get("brk_50d_high") else 1,
        -r["score"],
        r["symbol"],
    ))
    all_signals.sort(key=lambda s: (s.get("date") or "", s.get("symbol") or ""), reverse=True)
    counts = {
        "Triggered": sum(1 for r in rows if r["status"] == "Triggered" and not r.get("mod_vol")),
        "ModVol": sum(1 for r in rows if r.get("mod_vol")),
        "Ready": sum(1 for r in rows if r["status"] == "Ready"),
        "A_Plus": sum(1 for r in rows if r["score"] >= 70 and not r.get("mod_vol")),
        "High50": sum(1 for r in rows if r.get("brk_50d_high")),
        "GapUp": sum(1 for r in rows if r.get("gap_up_break")),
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


def _bfno_alert_key(r: Dict[str, Any]) -> str:
    return f"{str(r.get('symbol') or '').upper()}|{r.get('setup')}|{r.get('status')}|{r.get('date')}"


def _format_alert_row(r: Dict[str, Any], icon: str) -> str:
    import html as _html
    sym = _html.escape(str(r.get("symbol") or "").upper(), quote=True)
    entry = f"{r['entry']:.2f}" if r.get("entry") is not None else "—"
    stop = f"{r['stop']:.2f}" if r.get("stop") is not None else "—"
    tgt = f"{r['target_r']:.2f}" if r.get("target_r") is not None else "—"
    parts = [str(r.get("setup") or ""), f"Score {int(r.get('score') or 0)}"]
    if r.get("in_fno_ban"):
        parts.insert(0, "🚫 F&O BAN (NO CE)")
    if r.get("rvol") is not None:
        parts.append(f"RVol {r['rvol']:.2f}x")
    if r.get("brk_50d_high"):
        parts.append("50D High Brk")
    if r.get("strong_body"):
        parts.append("Strong Body")
    if r.get("gap_up_break") and r.get("gap_up_pct") is not None:
        parts.append(f"⚡ Gap Up +{r['gap_up_pct']:.1f}%")
    if r.get("rsi_hot") and r.get("rsi14") is not None:
        parts.append(f"🔥 RSI {r['rsi14']:.0f}")
    if r.get("tf_1h_align"):
        parts.append("1D+1H ★")
    if r.get("shooting_star"):
        parts.append("⚠️ Shooting Star")
    if r.get("iv_risk"):
        parts.append(r.get("iv_risk_label") or "IV Risk")
    meta = _html.escape(" · ".join(parts), quote=True)
    return f"{icon} <b>{sym}</b> | E {entry} | SL {stop} | Tgt {tgt}\n   <i>{meta}</i>"


def send_bullish_fno_telegram_alerts(
    payload: Dict[str, Any],
    min_score: int = 70,
    state_path: Path = DEFAULT_ALERT_STATE_PATH,
    status_path: Path = DEFAULT_TELEGRAM_STATUS_PATH,
    send_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    import html as _html
    seen: set[str] = set()
    if state_path.exists():
        try:
            seen = set(str(k) for k in (json.loads(state_path.read_text(encoding="utf-8")).get("sent_keys") or []))
        except Exception:
            seen = set()
    rows = payload.get("rows") or []
    triggered = [r for r in rows if r.get("status") == "Triggered" and not r.get("mod_vol") and int(r.get("score") or 0) >= min_score and _bfno_alert_key(r) not in seen]
    ready = [r for r in rows if r.get("status") == "Ready" and int(r.get("score") or 0) >= min_score and _bfno_alert_key(r) not in seen]
    new_rows = triggered + ready
    if not new_rows:
        return {"sent": False, "new_count": 0, "message": ""}
    div = "━━━━━━━━━━━━━━━━"
    lines = ["🐂 <b>Bullish F&amp;O Alerts (A+ CE Setups)</b>"]
    if payload.get("generated_at_ist"):
        lines.append(f"📅 <i>{_html.escape(str(payload['generated_at_ist']), quote=True)}</i>")
    mr = payload.get("market_regime")
    if mr and mr.get("regime"):
        lines.append(f"🧭 Regime: <b>{_html.escape(str(mr['regime']), quote=True)}</b> <i>({_html.escape(str(mr.get('ce_bias') or ''), quote=True)})</i>")
    lines.append(div)
    if triggered:
        lines.append(f"\n🚀 <b>Triggered A+ Breakouts ({len(triggered)})</b>")
        lines.extend(_format_alert_row(r, "🟢") for r in triggered)
    if ready:
        lines.append(f"\n👀 <b>Ready A+ Coils ({len(ready)})</b>")
        lines.extend(_format_alert_row(r, "🟡") for r in ready)
    lines.append(f"\n{div}")
    lines.append("⏱ <i>Rule: ATM / 1-strike ITM CE · 1.5R target · 3-session time stop</i>")
    lines.append(f'🌐 <a href="{BULLISH_FNO_SITE_URL}"><b>Open CE Setups →</b></a>')
    lines.append("⚠️ <i>Educational only — not investment advice, not SEBI-registered.</i>")
    msg = "\n".join(lines)
    if send_fn is None:
        from telegram_status import send_telegram_with_status
        ok = bool(send_telegram_with_status(msg, kind="bullish_fno", status_path=status_path, parse_mode="HTML"))
    else:
        ok = bool(send_fn(msg))
    if ok:
        merged = sorted(seen | {_bfno_alert_key(r) for r in new_rows})[-500:]
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(json.dumps({"updated_at_ist": payload.get("generated_at_ist"), "sent_keys": merged}, indent=2), encoding="utf-8")
    return {"sent": ok, "new_count": len(new_rows), "message": msg}


def main() -> None:
    parser = argparse.ArgumentParser(description="Bullish F&O CE setup scanner & backtester.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--fno-list", type=Path, default=DEFAULT_FNO_LIST)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--send-alerts", action="store_true")
    parser.add_argument("--alert-state", type=Path, default=DEFAULT_ALERT_STATE_PATH)
    parser.add_argument("--min-alert-score", type=int, default=70)
    args = parser.parse_args()
    res = export_bullish_fno(config_path=args.config, fno_list_path=args.fno_list, cache_dir=args.cache_dir, out_path=args.out)
    print(f"Exported Bullish F&O: scanned={res['scanned_count']}/{res['universe_count']} | counts={res['counts']} | bt_signals={len(res['backtest_signals'])}")
    if args.send_alerts:
        ar = send_bullish_fno_telegram_alerts(res, min_score=args.min_alert_score, state_path=args.alert_state)
        print(f"Telegram alerts: sent={ar['sent']} new_count={ar['new_count']}")


if __name__ == "__main__":
    main()
