"""F11: Verified event/catalyst calendar & comparable fundamental-source helpers.

Enforces currency/basis/period comparability, revision precedence, non-misleading
growth handling for zero/negative priors, and explicit source provenance.
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, Iterable, List, Optional


def compute_days_to_event(event_date: Optional[str], asof_date: str) -> Dict[str, Any]:
    """Compute calendar days to event and bucket relative to asof_date."""
    if not event_date:
        return {"days_to_event": None, "bucket": "unknown"}
    try:
        ev = dt.date.fromisoformat(str(event_date)[:10])
        asof = dt.date.fromisoformat(str(asof_date)[:10])
    except ValueError:
        return {"days_to_event": None, "bucket": "unknown"}
    delta = (ev - asof).days
    if delta == 0:
        bucket = "today"
    elif 0 < delta <= 7:
        bucket = "upcoming_7d"
    elif delta > 7:
        bucket = "future"
    else:
        bucket = "past"
    return {"days_to_event": delta, "bucket": bucket}


def resolve_latest_event_revision(events: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep the latest available_at revision per (symbol, event_type, fiscal_period)."""
    best: Dict[tuple[str, str, str], Dict[str, Any]] = {}
    for ev in events:
        if not isinstance(ev, dict):
            continue
        key = (
            str(ev.get("symbol") or "").strip().upper(),
            str(ev.get("event_type") or "").strip().lower(),
            str(ev.get("fiscal_period") or "").strip().upper(),
        )
        cur = best.get(key)
        if cur is None or str(ev.get("available_at") or "") >= str(cur.get("available_at") or ""):
            best[key] = dict(ev)
    return sorted(best.values(), key=lambda r: (str(r.get("event_date") or "9999-99-99"), str(r.get("symbol") or "")))


def compute_comparable_yoy_metrics(
    *,
    current_revenue: Optional[float],
    prior_revenue: Optional[float],
    current_op_profit: Optional[float] = None,
    prior_op_profit: Optional[float] = None,
    current_currency: str = "INR",
    prior_currency: str = "INR",
    current_basis: str = "consolidated",
    prior_basis: str = "consolidated",
    current_period: str = "",
    prior_period: str = "",
    source_ref: Optional[str] = None,
    available_at: Optional[str] = None,
    verified: bool = True,
) -> Dict[str, Any]:
    """Compute comparable YoY revenue growth, operating margin%, and margin delta pp."""
    comparable = (
        str(current_currency).upper() == str(prior_currency).upper()
        and str(current_basis).lower() == str(prior_basis).lower()
        and (not current_period or not prior_period or str(current_period).upper() == str(prior_period).upper())
    )
    if not comparable:
        return {
            "schema_version": "f11.v1",
            "comparable": False,
            "reason": "currency_basis_or_period_mismatch",
            "revenue_yoy_pct": None,
            "revenue_abs_change": None,
            "op_margin_pct": None,
            "prior_op_margin_pct": None,
            "op_margin_delta_pp": None,
            "source_ref": source_ref,
            "available_at": available_at,
            "verified": bool(verified),
        }

    rev_yoy: Optional[float] = None
    rev_abs: Optional[float] = None
    if current_revenue is not None and prior_revenue is not None:
        cr, pr = float(current_revenue), float(prior_revenue)
        if math.isfinite(cr) and math.isfinite(pr):
            rev_abs = round(cr - pr, 2)
            if pr > 0:
                rev_yoy = round(100.0 * ((cr / pr) - 1.0), 2)

    op_margin: Optional[float] = None
    if current_op_profit is not None and current_revenue is not None and float(current_revenue) > 0:
        op_margin = round(100.0 * float(current_op_profit) / float(current_revenue), 2)

    prior_op_margin: Optional[float] = None
    if prior_op_profit is not None and prior_revenue is not None and float(prior_revenue) > 0:
        prior_op_margin = round(100.0 * float(prior_op_profit) / float(prior_revenue), 2)

    margin_delta_pp: Optional[float] = None
    if op_margin is not None and prior_op_margin is not None:
        margin_delta_pp = round(op_margin - prior_op_margin, 2)

    return {
        "schema_version": "f11.v1",
        "comparable": True,
        "revenue_yoy_pct": rev_yoy,
        "revenue_abs_change": rev_abs,
        "op_margin_pct": op_margin,
        "prior_op_margin_pct": prior_op_margin,
        "op_margin_delta_pp": margin_delta_pp,
        "source_ref": source_ref,
        "available_at": available_at,
        "verified": bool(verified),
        "disclaimer": "Factual filing context only; not a trading recommendation.",
    }
