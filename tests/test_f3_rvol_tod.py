from __future__ import annotations

import pandas as pd

import rvol_tod as rt


def test_f3_classify_exact_thresholds():
    assert rt.classify_rvol(2.0) == "high"
    assert rt.classify_rvol(1.999) == "elevated"
    assert rt.classify_rvol(1.5) == "elevated"
    assert rt.classify_rvol(1.499) == "normal"
    assert rt.classify_rvol(0.5) == "quiet"
    assert rt.classify_rvol(None) == "unknown"


def test_f3_cumulative_intraday_rvol_ignores_future_and_short_samples():
    dates = pd.bdate_range("2026-11-01", periods=21, tz="Asia/Kolkata")
    rows = []
    for d_i, d in enumerate(dates):
        # Every prior day has 100k at 09:30 and 100k at 09:45 (cum 200k at 09:45)
        # Latest day has 200k at 09:30 and 200k at 09:45 (cum 400k -> RVOL 2.0 high)
        mult = 2.0 if d_i == 20 else 1.0
        rows.append((d.replace(hour=9, minute=30), 100000.0 * mult))
        rows.append((d.replace(hour=9, minute=45), 100000.0 * mult))
        rows.append((d.replace(hour=15, minute=15), 999999.0))  # Afternoon bar must NOT leak into 09:45 slot

    df = pd.DataFrame(
        {"volume": [v for _, v in rows]},
        index=pd.DatetimeIndex([t for t, _ in rows]),
    )
    asof = dates[-1].replace(hour=9, minute=45)
    res = rt.compute_intraday_cumulative_rvol(df, asof_ts=asof, lookback_sessions=20, min_sessions=15)
    assert res["slot"] == "09:45"
    assert res["sample_n"] == 20
    assert res["rvol"] == 2.0
    assert res["label"] == "high"

    # Insufficient sample (< 15) returns unknown
    short_df = df.loc[df.index >= dates[12]]
    res_short = rt.compute_intraday_cumulative_rvol(short_df, asof_ts=asof, min_sessions=15)
    assert res_short["label"] == "unknown"
    assert res_short["rvol"] is None
