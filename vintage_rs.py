"""F2: Point-in-time vintage universe & comparable RS cohorts.

Separates Mature (251+ closes) and Emerging (64-250 closes) cohorts, excludes
future IPOs and delisted names at decision date `t`, and ranks ties with
midrank percentiles mapped to 1..99 (returns None when N < 2).
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, List, Optional, Sequence

import pandas as pd


def midrank_percentiles_1_99(scores: Dict[str, float]) -> Dict[str, Optional[float]]:
    """Map raw scores to midrank percentiles in [1, 99]; returns None when N < 2."""
    clean = {str(k): float(v) for k, v in scores.items() if v is not None and math.isfinite(float(v))}
    n = len(clean)
    if n < 2:
        return {k: None for k in clean}

    ordered = sorted(clean.items(), key=lambda kv: (kv[1], kv[0]))
    out: Dict[str, Optional[float]] = {}
    i = 0
    while i < n:
        val = ordered[i][1]
        j = i
        while j + 1 < n and ordered[j + 1][1] == val:
            j += 1
        avg_rank = (i + j) / 2.0  # 0-based midrank
        pct = round(1.0 + (avg_rank / (n - 1)) * 98.0, 2)
        for k in range(i, j + 1):
            out[ordered[k][0]] = pct
        i = j + 1
    return out


def _ret(vals: List[float], lag: int) -> Optional[float]:
    if len(vals) <= lag:
        return None
    prev = vals[-(lag + 1)]
    cur = vals[-1]
    if prev <= 0 or not math.isfinite(prev) or not math.isfinite(cur):
        return None
    return (cur / prev) - 1.0


def compute_vintage_rs_cohorts(
    close_df: pd.DataFrame,
    *,
    decision_date: str,
    listing_dates: Optional[Dict[str, str]] = None,
    delist_dates: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Compute point-in-time Mature and Emerging RS cohorts strictly <= decision_date."""
    t_date = dt.date.fromisoformat(str(decision_date)[:10])
    if close_df is None or close_df.empty:
        return {
            "schema_version": "f2.v1",
            "decision_date": t_date.isoformat(),
            "mature": {"count": 0, "low_confidence": True, "scores": {}, "ranks": {}},
            "emerging": {"count": 0, "low_confidence": True, "scores": {}, "ranks": {}},
            "excluded": {},
        }

    # Cut strictly <= decision_date (no future leakage)
    idx_dates = [dt.date.fromisoformat(str(d)[:10]) for d in close_df.index]
    keep = [i for i, d in enumerate(idx_dates) if d <= t_date]
    sliced = close_df.iloc[keep].sort_index() if keep else close_df.iloc[0:0]

    list_map = {str(k).upper(): str(v)[:10] for k, v in (listing_dates or {}).items() if v}
    delist_map = {str(k).upper(): str(v)[:10] for k, v in (delist_dates or {}).items() if v}

    mature_scores: Dict[str, float] = {}
    emerging_scores: Dict[str, float] = {}
    excluded: Dict[str, str] = {}

    for col in sliced.columns:
        sym = str(col).strip().upper()
        ld_s = list_map.get(sym)
        if ld_s:
            try:
                if dt.date.fromisoformat(ld_s) > t_date:
                    excluded[sym] = "future_listing"
                    continue
            except ValueError:
                pass
        dd_s = delist_map.get(sym)
        if dd_s:
            try:
                if dt.date.fromisoformat(dd_s) <= t_date:
                    excluded[sym] = "delisted"
                    continue
            except ValueError:
                pass

        series = pd.to_numeric(sliced[col], errors="coerce").dropna()
        vals = [float(v) for v in series.tolist() if math.isfinite(float(v)) and float(v) > 0]
        if len(vals) >= 251:
            r63 = _ret(vals, 63)
            r126 = _ret(vals, 126)
            r189 = _ret(vals, 189)
            r250 = _ret(vals, 250)
            if None not in (r63, r126, r189, r250):
                mature_scores[sym] = 0.4 * r63 + 0.2 * r126 + 0.2 * r189 + 0.2 * r250
            else:
                excluded[sym] = "insufficient_valid_mature"
        elif len(vals) >= 64:
            r63 = _ret(vals, 63)
            if r63 is not None:
                emerging_scores[sym] = r63
            else:
                excluded[sym] = "insufficient_valid_emerging"
        else:
            excluded[sym] = "short_history"

    m_ranks = midrank_percentiles_1_99(mature_scores)
    e_ranks = midrank_percentiles_1_99(emerging_scores)

    return {
        "schema_version": "f2.v1",
        "decision_date": t_date.isoformat(),
        "mature": {
            "count": len(mature_scores),
            "low_confidence": len(mature_scores) < 20,
            "scores": {k: round(v * 100.0, 2) for k, v in mature_scores.items()},
            "ranks": m_ranks,
        },
        "emerging": {
            "count": len(emerging_scores),
            "low_confidence": len(emerging_scores) < 20,
            "scores": {k: round(v * 100.0, 2) for k, v in emerging_scores.items()},
            "ranks": e_ranks,
        },
        "excluded": excluded,
    }
