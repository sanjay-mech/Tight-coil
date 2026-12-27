"""F3: Time-of-day normalized relative volume (RVOL) helpers.

Compares cumulative intraday volume through elapsed slot `s` against the median
cumulative volume at the exact same slot across prior completed sessions only.
"""
from __future__ import annotations

import math
import statistics
from typing import Any, Dict, Optional

import pandas as pd


def classify_rvol(rvol: Optional[float]) -> str:
    """Classify raw unrounded RVOL into high / elevated / normal / quiet / unknown."""
    if rvol is None or not math.isfinite(float(rvol)):
        return "unknown"
    v = float(rvol)
    if v >= 2.0:
        return "high"
    if v >= 1.5:
        return "elevated"
    if v <= 0.5:
        return "quiet"
    return "normal"


def compute_daily_rvol_median(
    volumes: pd.Series,
    *,
    lookback: int = 20,
    min_sessions: int = 15,
) -> Dict[str, Any]:
    """Compare latest completed daily volume to median of prior `lookback` completed days."""
    if volumes is None or len(volumes) < 2:
        return {"rvol": None, "label": "unknown", "sample_n": 0, "convention": "daily_median"}
    s = pd.to_numeric(volumes, errors="coerce")
    cur = s.iloc[-1]
    prior = s.iloc[max(0, len(s) - 1 - int(lookback)) : len(s) - 1].dropna()
    valid_prior = [float(v) for v in prior.tolist() if math.isfinite(float(v)) and float(v) >= 0]
    if pd.isna(cur) or not math.isfinite(float(cur)) or float(cur) < 0:
        return {"rvol": None, "label": "unknown", "sample_n": len(valid_prior), "convention": "daily_median"}
    if len(valid_prior) < int(min_sessions):
        return {"rvol": None, "label": "unknown", "sample_n": len(valid_prior), "convention": "daily_median"}
    med = float(statistics.median(valid_prior))
    if med <= 0.0:
        return {"rvol": None, "label": "unknown", "sample_n": len(valid_prior), "convention": "daily_median"}
    rvol = float(cur) / med
    return {
        "rvol": rvol,
        "rvol_display": round(rvol, 2),
        "label": classify_rvol(rvol),
        "sample_n": len(valid_prior),
        "median_baseline": med,
        "convention": "daily_median",
    }


def compute_intraday_cumulative_rvol(
    intraday_df: pd.DataFrame,
    *,
    asof_ts: Optional[pd.Timestamp] = None,
    lookback_sessions: int = 20,
    min_sessions: int = 15,
) -> Dict[str, Any]:
    """Compute cumulative intraday RVOL through `asof_ts` HH:MM slot vs prior complete sessions."""
    if intraday_df is None or intraday_df.empty or "volume" not in intraday_df.columns:
        return {"rvol": None, "label": "unknown", "sample_n": 0, "slot": None, "convention": "cum_tod_median"}

    df = intraday_df.sort_index()
    if asof_ts is not None:
        df = df.loc[df.index <= asof_ts]
    if df.empty:
        return {"rvol": None, "label": "unknown", "sample_n": 0, "slot": None, "convention": "cum_tod_median"}

    target_ts = df.index[-1]
    target_date = target_ts.date()
    slot_hm = target_ts.strftime("%H:%M")

    # Current session cumulative volume strictly <= target_ts
    cur_rows = df.loc[[i for i in df.index if i.date() == target_date and i <= target_ts], "volume"]
    cur_vals = pd.to_numeric(cur_rows, errors="coerce").dropna()
    if cur_vals.empty or (cur_vals < 0).any():
        return {"rvol": None, "label": "unknown", "sample_n": 0, "slot": slot_hm, "convention": "cum_tod_median"}
    cur_cum = float(cur_vals.sum())

    # Prior completed sessions strictly before target_date, cumulative volume <= slot_hm
    prior_dates = sorted({i.date() for i in df.index if i.date() < target_date})[-int(lookback_sessions) :]
    slot_cums = []
    for d in prior_dates:
        day_rows = df.loc[[i for i in df.index if i.date() == d and i.strftime("%H:%M") <= slot_hm], "volume"]
        dv = pd.to_numeric(day_rows, errors="coerce").dropna()
        if dv.empty or (dv < 0).any():
            continue
        # Require at least one bar actually reaching the slot to avoid shortened sessions
        has_slot = any(i.date() == d and i.strftime("%H:%M") == slot_hm for i in df.index)
        if not has_slot:
            continue
        slot_cums.append(float(dv.sum()))

    if len(slot_cums) < int(min_sessions):
        return {"rvol": None, "label": "unknown", "sample_n": len(slot_cums), "slot": slot_hm, "convention": "cum_tod_median"}
    med = float(statistics.median(slot_cums))
    if med <= 0.0:
        return {"rvol": None, "label": "unknown", "sample_n": len(slot_cums), "slot": slot_hm, "convention": "cum_tod_median"}

    rvol = cur_cum / med
    return {
        "rvol": rvol,
        "rvol_display": round(rvol, 2),
        "label": classify_rvol(rvol),
        "sample_n": len(slot_cums),
        "slot": slot_hm,
        "current_cum_volume": cur_cum,
        "median_cum_volume": med,
        "convention": "cum_tod_median",
    }
