"""F6: Normalized sector burst & participation analytics.

Prevents large industry counts from dominating burst rankings and prevents
raw turnover share from being conflated with net money inflow.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence


def compute_normalized_sector_bursts(
    movers: Sequence[Dict[str, Any]],
    expected_counts_by_industry: Optional[Dict[str, int]] = None,
    *,
    min_pct_chg: float = 2.0,
    min_qualifying: int = 3,
    min_coverage_pct: float = 80.0,
    min_breadth_pct: float = 50.0,
) -> List[Dict[str, Any]]:
    """Aggregate unique symbol returns by case-insensitive industry with coverage & breadth."""
    exp_map = {str(k).strip().lower(): max(0, int(v)) for k, v in (expected_counts_by_industry or {}).items()}
    seen = set()
    groups: Dict[str, Dict[str, Any]] = {}

    for m in movers:
        sym = str(m.get("symbol") or "").strip().upper()
        ind_raw = str(m.get("industry") or "").strip()
        ind_key = ind_raw.lower()
        if not sym or sym in seen or not ind_key:
            continue
        pct_raw = m.get("pct_chg")
        if pct_raw is None:
            continue
        try:
            pct = float(pct_raw)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(pct):
            continue
        seen.add(sym)
        g = groups.setdefault(ind_key, {"industry": ind_raw, "pcts": []})
        g["pcts"].append(pct)

    out: List[Dict[str, Any]] = []
    for ind_key, g in sorted(groups.items()):
        pcts = g["pcts"]
        n_valid = len(pcts)
        if n_valid == 0:
            continue
        b = sum(1 for v in pcts if v >= float(min_pct_chg))
        if b < int(min_qualifying):
            continue
        n_up = sum(1 for v in pcts if v > 0.0)
        n_exp = exp_map.get(ind_key, n_valid)
        coverage = round(100.0 * n_valid / n_exp, 2) if n_exp > 0 else None
        breadth = round(100.0 * n_up / n_valid, 2)
        qual_share = round(100.0 * b / n_valid, 2)
        eq_mean = round(sum(pcts) / n_valid, 4)
        cov_ok = coverage is not None and coverage >= float(min_coverage_pct)
        high_part = bool(cov_ok and breadth >= float(min_breadth_pct))
        out.append({
            "industry": g["industry"],
            "n_valid": n_valid,
            "n_expected": n_exp,
            "qualifying_count": b,
            "qualification_share_pct": qual_share,
            "breadth_pct": breadth,
            "coverage_pct": coverage,
            "coverage_status": "sufficient" if cov_ok else "insufficient",
            "high_participation": high_part,
            "eq_mean_return_pct": eq_mean,
        })

    out.sort(key=lambda r: (not r["high_participation"], -(r["qualification_share_pct"] or 0.0), -r["eq_mean_return_pct"], r["industry"]))
    return out


def compute_activity_share_delta(
    group_turnover: float,
    total_turnover: float,
    prior_share_pct: Optional[float] = None,
) -> Dict[str, Any]:
    """Compute share of market turnover (activity share, NOT net inflow) and Δpp."""
    if not math.isfinite(group_turnover) or not math.isfinite(total_turnover) or total_turnover <= 0:
        return {"share_pct": None, "delta_pp": None, "label": "activity_share"}
    share = round(100.0 * float(group_turnover) / float(total_turnover), 2)
    delta = round(share - float(prior_share_pct), 2) if prior_share_pct is not None and math.isfinite(float(prior_share_pct)) else None
    return {"share_pct": share, "delta_pp": delta, "label": "activity_share"}
