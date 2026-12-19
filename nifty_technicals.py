"""Slice 6: Nifty 50 daily moving averages and Ichimoku (9, 26, 52) panel.

Hourly Ichimoku is intentionally omitted (no approved public intraday feed).
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence


def _sma(vals: Sequence[float], period: int) -> Optional[float]:
    if len(vals) < period or period <= 0:
        return None
    return sum(vals[-period:]) / period


def _ema(vals: Sequence[float], period: int) -> Optional[float]:
    if len(vals) < period or period <= 0:
        return None
    k = 2.0 / (period + 1.0)
    cur = sum(vals[:period]) / period
    for v in vals[period:]:
        cur = (v - cur) * k + cur
    return cur


def _midpoint(highs: Sequence[float], lows: Sequence[float], period: int) -> Optional[float]:
    if len(highs) < period or len(lows) < period or period <= 0:
        return None
    return (max(highs[-period:]) + min(lows[-period:])) / 2.0


def _rel_pos(close: float, level: Optional[float]) -> Optional[str]:
    if level is None:
        return None
    if close > level:
        return "above"
    if close < level:
        return "below"
    return "at"


def compute_nifty_technicals(bars: Sequence[Dict[str, Any]], asof_date: Optional[str] = None) -> Dict[str, Any]:
    """Compute Nifty 50 close vs EMAs (3,5,10,50,100,200), 20 SMA, and daily Ichimoku (9,26,52)."""
    closes = [float(b["close"]) for b in bars if b.get("close") is not None]
    highs = [float(b.get("high", b["close"])) for b in bars if b.get("close") is not None]
    lows = [float(b.get("low", b["close"])) for b in bars if b.get("close") is not None]

    if not closes:
        return {"asof_date": asof_date, "bars_count": 0, "close": None, "mas": [], "ichimoku": None}

    close = closes[-1]
    ma_specs = [
        ("EMA 3", _ema(closes, 3)),
        ("EMA 5", _ema(closes, 5)),
        ("EMA 10", _ema(closes, 10)),
        ("SMA 20", _sma(closes, 20)),
        ("EMA 50", _ema(closes, 50)),
        ("EMA 100", _ema(closes, 100)),
        ("EMA 200", _ema(closes, 200)),
    ]
    mas: List[Dict[str, Any]] = [
        {
            "label": lbl,
            "value": round(val, 2) if val is not None else None,
            "position": _rel_pos(close, val),
        }
        for lbl, val in ma_specs
    ]

    tl = _midpoint(highs, lows, 9)   # Conversion Line (Tenkan-sen / TL)
    sl = _midpoint(highs, lows, 26)  # Base Line (Kijun-sen / SL)
    span_a = ((tl + sl) / 2.0) if (tl is not None and sl is not None) else None
    span_b = _midpoint(highs, lows, 52)
    cloud_pos: Optional[str] = None
    if span_a is not None and span_b is not None:
        c_top, c_bot = max(span_a, span_b), min(span_a, span_b)
        if close > c_top:
            cloud_pos = "above_cloud"
        elif close < c_bot:
            cloud_pos = "below_cloud"
        else:
            cloud_pos = "inside_cloud"

    ichimoku = {
        "tenkan_tl": round(tl, 2) if tl is not None else None,
        "kijun_sl": round(sl, 2) if sl is not None else None,
        "span_a": round(span_a, 2) if span_a is not None else None,
        "span_b": round(span_b, 2) if span_b is not None else None,
        "close_vs_tl": _rel_pos(close, tl),
        "close_vs_sl": _rel_pos(close, sl),
        "close_vs_cloud": cloud_pos,
        "settings": "9, 26, 52 (TL = Conversion Line, SL = Base Line)",
    }

    return {
        "asof_date": asof_date,
        "bars_count": len(closes),
        "close": round(close, 2),
        "mas": mas,
        "ichimoku": ichimoku,
        "hourly_ichimoku_note": "Skipped: no approved public intraday Nifty feed.",
    }
