"""Slice 5: Educational Nifty next-session option-implied reference ranges.

Uses explicit 252 trading-day convention (sqrt(1 / 252)) for 1-sigma daily moves.
All ranges are statistical estimates only — not forecasts or investment advice.
"""
from __future__ import annotations

import math
from typing import Any, Dict, Optional, Sequence

TRADING_DAYS_PER_YEAR = 252
STRADDLE_SCALE_FACTOR = 0.85  # Common 1-sigma approximation of ATM straddle


def compute_nifty_reference_ranges(
    spot: Optional[float],
    atm_iv_pct: Optional[float] = None,
    india_vix: Optional[float] = None,
    atm_strike: Optional[float] = None,
    atm_ce_px: Optional[float] = None,
    atm_pe_px: Optional[float] = None,
    dte: Optional[int] = None,
    asof_date: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute IV-based, VIX-based, and ATM straddle-based next-session reference ranges."""
    spot_v = float(spot) if (spot is not None and float(spot) > 0.0) else None
    sqrt_inv_n = math.sqrt(1.0 / TRADING_DAYS_PER_YEAR)

    def _range(move: Optional[float]) -> Optional[Dict[str, float]]:
        if spot_v is None or move is None or move <= 0.0:
            return None
        return {
            "move_pts": round(move, 2),
            "move_pct": round((move / spot_v) * 100.0, 2),
            "low": round(spot_v - move, 2),
            "high": round(spot_v + move, 2),
        }

    iv_range = None
    if spot_v is not None and atm_iv_pct is not None and float(atm_iv_pct) > 0.0 and (dte is None or int(dte) > 0):
        iv_range = _range(spot_v * (float(atm_iv_pct) / 100.0) * sqrt_inv_n)

    vix_range = None
    if spot_v is not None and india_vix is not None and float(india_vix) > 0.0:
        vix_range = _range(spot_v * (float(india_vix) / 100.0) * sqrt_inv_n)

    straddle_raw = None
    straddle_range = None
    if (
        spot_v is not None
        and atm_ce_px is not None
        and atm_pe_px is not None
        and float(atm_ce_px) > 0.0
        and float(atm_pe_px) > 0.0
        and (dte is None or int(dte) > 0)
    ):
        straddle_raw = round(float(atm_ce_px) + float(atm_pe_px), 2)
        straddle_range = _range(straddle_raw * STRADDLE_SCALE_FACTOR)

    iv_fallback_note = None
    if iv_range is None and vix_range is not None:
        iv_fallback_note = "ATM IV unavailable; using India VIX as volatility fallback."
    straddle_dte_note = None
    if straddle_range is not None and (dte is None or int(dte) > 1):
        straddle_dte_note = f"Straddle scale {STRADDLE_SCALE_FACTOR}x is a same-session heuristic and not normalized for DTE={dte}."

    return {
        "asof_date": asof_date,
        "spot": spot_v,
        "dte": dte,
        "atm_strike": atm_strike,
        "atm_straddle_px": straddle_raw,
        "day_count_n": TRADING_DAYS_PER_YEAR,
        "straddle_scale": STRADDLE_SCALE_FACTOR,
        "iv_range": iv_range,
        "vix_range": vix_range,
        "straddle_range": straddle_range,
        "iv_fallback_note": iv_fallback_note,
        "straddle_dte_note": straddle_dte_note,
        "formula_notes": (
            f"IV move = Spot * IV * sqrt(1/{TRADING_DAYS_PER_YEAR}); "
            f"VIX move = Spot * VIX * sqrt(1/{TRADING_DAYS_PER_YEAR}); "
            f"Straddle move = (ATM CE + ATM PE) * {STRADDLE_SCALE_FACTOR}."
        ),
        "disclaimer": "Statistical reference ranges only — not forecasts, targets, or investment advice.",
    }


def compute_range_hit_rate(records: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Tally how often next-session actual high/low stayed inside the computed reference range."""
    import math

    valid = []
    for r in records:
        vals = (r.get("range_low"), r.get("range_high"), r.get("actual_low"), r.get("actual_high"))
        if any(v is None for v in vals):
            continue
        try:
            rl, rh, al, ah = (float(v) for v in vals)
        except (TypeError, ValueError):
            continue
        if not all(math.isfinite(x) for x in (rl, rh, al, ah)):
            continue
        if rh < rl or ah < al:
            continue
        valid.append((rl, rh, al, ah))

    n = len(valid)
    if n == 0:
        return {"sample_size": 0, "hits": 0, "hit_pct": None}
    hits = sum(1 for rl, rh, al, ah in valid if al >= rl and ah <= rh)
    return {
        "sample_size": n,
        "hits": hits,
        "hit_pct": round((hits / n) * 100.0, 1),
    }
