"""
Companion Swing/Momentum Signals for TradeMatrix (separate from Tight-Coil rules).
Computes:
  1. Pocket Pivot (Early Accumulation)
  2. Rising 10/21 EMA Pullback (Trend Pullback)
  3. High Tight Flag (Power Flag)
  4. Catalyst Gap-Hold (Gap & Go)
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

IST = timezone(timedelta(hours=5, minutes=30))

SIGNAL_META = {
    "pocket_pivot": {
        "label": "Pocket Pivot",
        "desc": "Uptrend (Close > 21 & 50 EMA) + up-day volume > max down-day volume of prior 10 sessions.",
    },
    "ema_pullback": {
        "label": "10/21 EMA Pullback",
        "desc": "Stacked EMAs (10 > 21 > 50) + pullback near 10/21 EMA + close in top 35% of day's range.",
    },
    "high_tight_flag": {
        "label": "High Tight Flag",
        "desc": "+30%+ prior surge followed by a <=10% tight 10-day consolidation within 10% of 52W highs.",
    },
    "gap_hold": {
        "label": "Gap & Go Hold",
        "desc": ">=4% gap up on >=2x volume within last 5 sessions, holding above gap-day midpoint.",
    },
    "high_rs_pullback": {
        "label": "High-RS Re-Entry",
        "desc": "Leader (RS >= 85) in uptrend (Close > 50 EMA, rising 21 EMA) pulling back near 21 EMA, then reclaiming prior 3-5 day high with strong close (>=0.70) and >=1.2x volume.",
    },
}


def _ema_series(closes: List[float], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = [None] * len(closes)
    if len(closes) < period:
        return out
    sma = sum(closes[:period]) / period
    out[period - 1] = sma
    k = 2.0 / (period + 1)
    prev = sma
    for i in range(period, len(closes)):
        prev = closes[i] * k + prev * (1.0 - k)
        out[i] = prev
    return out


def _normalize_bars(raw_bars: Any) -> List[Dict[str, float]]:
    import math

    bars: List[Dict[str, float]] = []
    if not isinstance(raw_bars, list):
        return bars
    seen_times = set()
    for row in raw_bars:
        if isinstance(row, dict):
            o = row.get("open")
            h = row.get("high")
            l = row.get("low")
            c = row.get("close")
            v = row.get("volume", 0)
            t = str(row.get("time") or row.get("date") or "").strip()
        elif isinstance(row, (list, tuple)) and len(row) >= 5:
            t = str(row[0]).strip()
            o, h, l, c = row[1], row[2], row[3], row[4]
            v = row[5] if len(row) > 5 else 0
        else:
            continue
        if t and t in seen_times:
            continue
        try:
            of, hf, lf, cf = float(o), float(h), float(l), float(c)
            vf = float(v or 0)
        except (TypeError, ValueError):
            continue
        if not all(math.isfinite(x) for x in (of, hf, lf, cf, vf)):
            continue
        if of <= 0 or cf <= 0 or hf <= 0 or lf <= 0 or vf < 0:
            continue
        if hf < max(of, lf, cf) or lf > min(of, hf, cf):
            continue
        if t:
            seen_times.add(t)
        bars.append({"time": t, "open": of, "high": hf, "low": lf, "close": cf, "volume": vf})
    if all(b["time"] for b in bars):
        bars.sort(key=lambda b: b["time"])
    return bars


def evaluate_companion_signals_for_bars(
    symbol: str,
    raw_bars: Any,
    rs_rating: Optional[float] = None,
    sector: str = "",
    universe: str = "",
) -> List[Dict[str, Any]]:
    bars = _normalize_bars(raw_bars)
    if len(bars) < 55:
        return []

    closes = [b["close"] for b in bars]
    highs = [b["high"] for b in bars]
    lows = [b["low"] for b in bars]
    opens = [b["open"] for b in bars]
    vols = [b["volume"] for b in bars]

    ema10 = _ema_series(closes, 10)
    ema21 = _ema_series(closes, 21)
    ema50 = _ema_series(closes, 50)
    e10, e21, e50 = ema10[-1], ema21[-1], ema50[-1]
    if e10 is None or e21 is None or e50 is None:
        return []

    c = closes[-1]
    o = opens[-1]
    h = highs[-1]
    l = lows[-1]
    v = vols[-1]
    prev_c = closes[-2]
    pct_chg = ((c / prev_c) - 1.0) * 100.0 if prev_c > 0 else 0.0
    avg_vol20 = sum(vols[-21:-1]) / 20.0 if len(vols) >= 21 else (sum(vols) / max(1, len(vols)))
    rvol = (v / avg_vol20) if avg_vol20 > 0 else 0.0
    hi52 = max(highs[-252:])
    from_52w = ((c / hi52) - 1.0) * 100.0 if hi52 > 0 else 0.0

    results: List[Dict[str, Any]] = []

    def _add(sig_type: str, stop_px: float, reason: str) -> None:
        if stop_px <= 0 or stop_px >= c:
            return
        risk_ps = c - stop_px
        risk_pct = (risk_ps / c) * 100.0
        if risk_pct > 15.0:
            return
        results.append({
            "symbol": symbol,
            "signal_type": sig_type,
            "signal_label": SIGNAL_META[sig_type]["label"],
            "close": round(c, 2),
            "pct_change": round(pct_chg, 2),
            "stop": round(stop_px, 2),
            "target_2r": round(c + 2.0 * risk_ps, 2),
            "risk_pct": round(risk_pct, 2),
            "rvol_ratio": round(rvol, 2),
            "rs": round(float(rs_rating), 1) if rs_rating is not None else None,
            "pct_from_52w_high": round(from_52w, 2),
            "sector": sector,
            "universe": universe,
            "reason": reason,
        })

    # 1. Pocket Pivot
    if c > e21 and c > e50 and c > o and from_52w >= -20.0:
        down_vols = [vols[i] for i in range(-11, -1) if closes[i] < opens[i]]
        max_down_v = max(down_vols) if down_vols else 0.0
        if max_down_v > 0 and v > max_down_v:
            sl = min(lows[-5:])
            _add("pocket_pivot", sl, f"Vol {rvol:.2f}x > 10d max down-vol")

    import math as _math
    rs_finite: Optional[float] = None
    if rs_rating is not None:
        try:
            _rf = float(rs_rating)
            if _math.isfinite(_rf):
                rs_finite = _rf
        except (TypeError, ValueError):
            rs_finite = None

    # 2. Rising 10/21 EMA Pullback (require finite RS >= 75)
    rng = h - l
    close_pos = ((c - l) / rng) if rng > 0 else 0.0
    if (
        c > e50
        and e10 > e21 > e50
        and rs_finite is not None
        and rs_finite >= 75.0
        and l <= max(e10, e21) * 1.01
        and c >= e21 * 0.99
        and close_pos >= 0.65
    ):
        sl = min(lows[-3:]) * 0.995
        _add("ema_pullback", sl, f"Touch 10/21 EMA, close in top {int(round((1 - close_pos) * 100))}% range")

    # 3. High Tight Flag
    if len(bars) >= 35 and from_52w >= -10.0:
        prior_low = min(lows[-35:-15])
        prior_high = max(highs[-20:-5])
        impulse = ((prior_high / prior_low) - 1.0) if prior_low > 0 else 0.0
        flag_hi = max(highs[-10:])
        flag_lo = min(lows[-10:])
        flag_w = ((flag_hi - flag_lo) / flag_hi) if flag_hi > 0 else 1.0
        if impulse >= 0.30 and flag_w <= 0.10:
            _add("high_tight_flag", flag_lo, f"+{impulse * 100:.0f}% surge, {flag_w * 100:.1f}% 10d flag")

    # 4. Catalyst Gap-Hold (last 5 sessions)
    for idx in range(-5, 0):
        prev_bar_c = closes[idx - 1]
        if prev_bar_c <= 0:
            continue
        gap_pct = ((opens[idx] / prev_bar_c) - 1.0) * 100.0
        v_avg = sum(vols[max(0, len(vols) + idx - 20):len(vols) + idx]) / 20.0
        if gap_pct >= 4.0 and v_avg > 0 and vols[idx] >= 2.0 * v_avg:
            mid = (opens[idx] + closes[idx]) / 2.0
            # M-62: Reject gap-hold if any intervening close breached the gap-day low
            held_since_gap = all(closes[k] >= lows[idx] for k in range(idx, 0))
            if held_since_gap and c >= mid and c >= lows[idx]:
                _add("gap_hold", lows[idx], f"+{gap_pct:.1f}% gap on {vols[idx] / v_avg:.1f}x vol, holding mid")
                break

    # 5. High-RS Pullback / Re-Entry (require finite RS >= 85)
    e21_prev5 = ema21[-6] if len(ema21) >= 6 else None
    if (
        e21_prev5 is not None
        and rs_finite is not None
        and rs_finite >= 85.0
        and c > e50
        and e21 > e50
        and e21 > e21_prev5
        and close_pos >= 0.70
        and rvol >= 1.2
    ):
        pb_lows = lows[-6:-1]
        pb_closes = closes[-6:-1]
        held_ema21 = (min(pb_lows) <= e21 * 1.035) and (min(pb_closes) >= e21 * 0.97)
        prior_3b_hi = max(highs[-4:-1])
        prior_5b_hi = max(highs[-6:-1])
        reclaimed = c > prior_3b_hi
        if held_ema21 and reclaimed:
            sl = min(lows[-4:]) * 0.995
            tag = "5d high" if c > prior_5b_hi else "3d pullback high"
            _add("high_rs_pullback", sl, f"RS {rs_rating:.0f} held rising 21 EMA, reclaimed {tag}, Vol {rvol:.2f}x" if rs_rating is not None else f"Held rising 21 EMA, reclaimed {tag}, Vol {rvol:.2f}x")

    return results


def generate_from_data_dir(data_dir: Path) -> Dict[str, Any]:
    """Scan <data_dir>/charts/*.json + <data_dir>/sector/rs.json and write <data_dir>/companion_signals.json."""
    charts_dir = data_dir / "charts"
    rs_path = data_dir / "sector" / "rs.json"
    rs_stocks: Dict[str, Any] = {}
    if rs_path.exists():
        try:
            rs_stocks = (json.loads(rs_path.read_text(encoding="utf-8")).get("stocks")) or {}
        except Exception:
            rs_stocks = {}

    all_signals: List[Dict[str, Any]] = []
    if charts_dir.exists():
        for fp in sorted(charts_dir.glob("*.json")):
            try:
                doc = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
            sym = str(doc.get("symbol") or fp.stem).upper()
            tf1d = (doc.get("timeframes") or {}).get("1d") or (doc.get("timeframes") or {}).get("1D") or {}
            raw_bars = tf1d.get("candles") or tf1d.get("bars") or []
            rs_row = rs_stocks.get(sym) or {}
            rs_val = rs_row.get("rs")
            sector = str(rs_row.get("sector") or "")
            universe = str(doc.get("universe") or "")
            sigs = evaluate_companion_signals_for_bars(sym, raw_bars, rs_rating=rs_val, sector=sector, universe=universe)
            all_signals.extend(sigs)

    all_signals.sort(key=lambda r: (-(r.get("rs") or 0), -(r.get("rvol_ratio") or 0), r["symbol"]))
    counts: Dict[str, int] = {k: 0 for k in SIGNAL_META}
    for s in all_signals:
        counts[s["signal_type"]] = counts.get(s["signal_type"], 0) + 1

    payload = {
        "generated_at_ist": datetime.now(IST).strftime("%Y-%m-%d %H:%M IST"),
        "counts": counts,
        "total": len(all_signals),
        "meta": SIGNAL_META,
        "signals": all_signals,
    }
    out_path = data_dir / "companion_signals.json"
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


def generate_from_docs_charts(docs_dir: Path) -> Dict[str, Any]:
    return generate_from_data_dir(docs_dir / "data")


if __name__ == "__main__":
    res = generate_from_data_dir(Path("docs") / "data")
    print(f"Generated companion_signals.json: {res['total']} signals -> {res['counts']}")
