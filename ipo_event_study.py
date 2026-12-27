"""F7: IPO Rule Auditor & cohort event-study analytics.

Computes exact geometric excess returns relative to a matched benchmark,
cohort median/IQR across 5/10/20-session horizons, explicit N < 30 warnings,
and transparent listing-date provenance.
"""
from __future__ import annotations

import math
import statistics
from typing import Any, Dict, Iterable, List, Optional, Sequence


def geometric_excess_pct(stock_ret_pct: Optional[float], bench_ret_pct: Optional[float]) -> Optional[float]:
    """Compute exact geometric excess return: 100 * ((1+r)/(1+b) - 1)."""
    if stock_ret_pct is None or bench_ret_pct is None:
        return None
    r = float(stock_ret_pct) / 100.0
    b = float(bench_ret_pct) / 100.0
    if not (math.isfinite(r) and math.isfinite(b)) or (1.0 + b) <= 0.0:
        return None
    return round(((1.0 + r) / (1.0 + b) - 1.0) * 100.0, 2)


def _iqr(values: Sequence[float]) -> Optional[float]:
    if len(values) < 2:
        return None
    qs = statistics.quantiles(values, n=4, method="inclusive")
    return round(qs[2] - qs[0], 2)


def summarize_event_cohort(
    records: Iterable[Dict[str, Any]],
    *,
    horizon_days: int,
    min_sample_warning: int = 30,
) -> Dict[str, Any]:
    """Summarize gross and geometric-excess returns for one event-study horizon."""
    h_key = f"ret_{int(horizon_days)}d_pct"
    b_key = f"bench_{int(horizon_days)}d_pct"
    completed_gross: List[float] = []
    completed_excess: List[float] = []
    pending = 0
    unknown = 0

    for rec in records:
        st = str(rec.get(f"status_{int(horizon_days)}d") or "").lower()
        r = rec.get(h_key)
        b = rec.get(b_key)
        if st == "pending":
            pending += 1
            continue
        if r is None or not math.isfinite(float(r)):
            unknown += 1
            continue
        rf = float(r)
        completed_gross.append(rf)
        ex = geometric_excess_pct(rf, float(b) if b is not None and math.isfinite(float(b)) else None)
        if ex is not None:
            completed_excess.append(ex)

    n = len(completed_gross)
    return {
        "schema_version": "f7.v1",
        "horizon_days": int(horizon_days),
        "completed": n,
        "pending": pending,
        "unknown": unknown,
        "low_sample_warning": n < int(min_sample_warning),
        "median_gross_pct": round(statistics.median(completed_gross), 2) if n else None,
        "iqr_gross_pct": _iqr(completed_gross),
        "median_excess_pct": round(statistics.median(completed_excess), 2) if completed_excess else None,
        "iqr_excess_pct": _iqr(completed_excess),
    }


def audit_ipo_entry_record(
    *,
    symbol: str,
    listing_date: Optional[str],
    listing_date_source: str = "unverified",
    listing_close: Optional[float] = None,
    current_close: Optional[float] = None,
    since_listing_high: Optional[float] = None,
    coil_width_pct: Optional[float] = None,
) -> Dict[str, Any]:
    """Produce a transparent, non-fabricated rule audit record for an IPO."""
    from_listing_pct: Optional[float] = None
    if listing_close and current_close and listing_close > 0 and current_close > 0:
        from_listing_pct = round(((current_close / listing_close) - 1.0) * 100.0, 2)
    off_high_pct: Optional[float] = None
    if since_listing_high and current_close and since_listing_high > 0 and current_close > 0:
        off_high_pct = round(((current_close / since_listing_high) - 1.0) * 100.0, 2)

    return {
        "symbol": str(symbol).strip().upper(),
        "listing_date": listing_date,
        "listing_date_source": str(listing_date_source or "unverified"),
        "from_listing_pct": from_listing_pct,
        "off_since_listing_high_pct": off_high_pct,
        "coil_width_pct": None if coil_width_pct is None else round(float(coil_width_pct), 2),
        "note": "Since-listing high is distinct from a full 52-week high for young IPOs.",
    }
