"""F5: SMA-based Market Regime & Participation analytics.

Separate from the existing EMA market banner and MM zones: computes SMA50/SMA200
breadth, advance/decline participation, coverage gating, and educational regime
labels with no predictive claims.
"""
from __future__ import annotations

import math
from typing import Any, Dict, Optional

import pandas as pd


def classify_sma_regime(
    b50_pct: Optional[float],
    b200_pct: Optional[float],
    coverage_pct: Optional[float],
    *,
    min_coverage_pct: float = 90.0,
) -> str:
    """Classify educational SMA breadth regime at exact 40/60 boundaries."""
    if (
        b50_pct is None
        or b200_pct is None
        or coverage_pct is None
        or not (math.isfinite(b50_pct) and math.isfinite(b200_pct) and math.isfinite(coverage_pct))
        or coverage_pct < float(min_coverage_pct)
    ):
        return "Unknown"
    if b50_pct >= 60.0 and b200_pct >= 60.0:
        return "Broad strength"
    if b50_pct < 40.0 and b200_pct < 40.0:
        return "Broad weakness"
    return "Mixed"


def compute_sma_market_regime(
    close_df: pd.DataFrame,
    *,
    expected_universe_count: Optional[int] = None,
    min_coverage_pct: float = 90.0,
    basis_label: str = "daily_final",
) -> Dict[str, Any]:
    """Compute SMA50/SMA200 breadth, A/D participation, and regime label from daily closes."""
    if close_df is None or close_df.empty:
        return {
            "schema_version": "f5.v1",
            "basis": basis_label,
            "asof": None,
            "regime": "Unknown",
            "coverage_pct": None,
            "b50_pct": None,
            "b200_pct": None,
            "counts": {"expected": 0, "valid_today": 0, "n_50": 0, "n_200": 0},
            "participation": {"advances": 0, "declines": 0, "flat": 0, "net": 0, "ad_ratio": None},
        }

    df = close_df.sort_index()
    asof = str(df.index[-1])[:10]
    last_row = pd.to_numeric(df.iloc[-1], errors="coerce")
    valid_cols = last_row[last_row.notna() & (last_row > 0)].index.tolist()
    valid_today = len(valid_cols)
    expected = int(expected_universe_count) if expected_universe_count is not None else len(df.columns)
    coverage_pct = round(100.0 * valid_today / expected, 2) if expected > 0 else None

    # Advance / Decline / Flat against immediately preceding row
    adv = dec = flat = 0
    if len(df) >= 2 and valid_cols:
        prev_row = pd.to_numeric(df.iloc[-2], errors="coerce")
        for col in valid_cols:
            c_cur = float(last_row[col])
            c_prev = prev_row.get(col)
            if c_prev is None or pd.isna(c_prev) or float(c_prev) <= 0:
                continue
            if c_cur > float(c_prev):
                adv += 1
            elif c_cur < float(c_prev):
                dec += 1
            else:
                flat += 1
    ad_ratio: Optional[float] = round(adv / dec, 2) if dec > 0 else None

    def _breadth(window: int) -> tuple[Optional[float], int]:
        if len(df) < window or not valid_cols:
            return None, 0
        tail = df[valid_cols].tail(window).apply(pd.to_numeric, errors="coerce")
        eligible = tail.count() == window
        cols_ok = eligible[eligible].index.tolist()
        if not cols_ok:
            return None, 0
        sma = tail[cols_ok].mean()
        cur = last_row[cols_ok]
        above = int((cur > sma).sum())
        n_ok = len(cols_ok)
        return round(100.0 * above / n_ok, 2), n_ok

    b50_pct, n50 = _breadth(50)
    b200_pct, n200 = _breadth(200)
    regime = classify_sma_regime(b50_pct, b200_pct, coverage_pct, min_coverage_pct=min_coverage_pct)

    return {
        "schema_version": "f5.v1",
        "basis": basis_label,
        "asof": asof,
        "regime": regime,
        "coverage_pct": coverage_pct,
        "b50_pct": b50_pct,
        "b200_pct": b200_pct,
        "counts": {"expected": expected, "valid_today": valid_today, "n_50": n50, "n_200": n200},
        "participation": {
            "advances": adv,
            "declines": dec,
            "flat": flat,
            "net": adv - dec,
            "ad_ratio": ad_ratio,
        },
        "disclaimer": "Educational SMA breadth labels only; not predictive or investment advice.",
    }
