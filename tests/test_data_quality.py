from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import pandas as pd

import data_quality

IST = ZoneInfo("Asia/Kolkata")


def _make_df(closes, volumes=None, end_date="2026-12-15"):
    idx = pd.bdate_range(end=end_date, periods=len(closes))
    data = {
        "open": closes,
        "high": [c * 1.01 for c in closes],
        "low": [c * 0.99 for c in closes],
        "close": closes,
        "volume": volumes if volumes is not None else [100_000] * len(closes),
    }
    return pd.DataFrame(data, index=idx)


def test_quality_guards_flag_all_bad_conditions():
    now = dt.datetime(2026, 12, 15, 15, 30, tzinfo=IST)

    # 1. Valid clean frame
    ok_clean, r_clean = data_quality.validate_ohlcv_frame("INFY", _make_df([1500.0, 1510.0, 1520.0]), now_dt=now)
    assert ok_clean is True and r_clean == []

    # 2. Zero / negative price
    ok_zero, r_zero = data_quality.validate_ohlcv_frame("BADPX", _make_df([100.0, 0.0, 102.0]), now_dt=now)
    assert ok_zero is False and "non_positive_price" in r_zero

    # 3. Zero volume on latest bar
    ok_vol, r_vol = data_quality.validate_ohlcv_frame("ZVOL", _make_df([100.0, 101.0], volumes=[50000, 0]), now_dt=now)
    assert ok_vol is False and "zero_volume" in r_vol

    # 4. Missing recent candles (stale > 10 days)
    ok_old, r_old = data_quality.validate_ohlcv_frame("OLD", _make_df([100.0, 101.0], end_date="2026-11-20"), now_dt=now)
    assert ok_old is False and "missing_recent_candles" in r_old

    # 5. Known 2:1 unadjusted split case (-50% single-day drop)
    ok_split, r_split = data_quality.validate_ohlcv_frame("SPLITCO", _make_df([1000.0, 1010.0, 505.0]), now_dt=now)
    assert ok_split is False and "suspected_split_or_bonus" in r_split

    # 6. Suspicious one-day upward jump (+60%)
    ok_jump, r_jump = data_quality.validate_ohlcv_frame("JUMPCO", _make_df([100.0, 160.0]), now_dt=now)
    assert ok_jump is False and "suspicious_jump" in r_jump

    # 7. Secondary source disagreement (>5%)
    ok_diff, r_diff = data_quality.validate_ohlcv_frame(
        "DIFFCO",
        _make_df([100.0, 101.0]),
        reference_close=120.0,
        now_dt=now,
    )
    assert ok_diff is False and "source_disagreement" in r_diff


def test_close_matrix_broad_failure_and_filtering():
    now = dt.datetime(2026, 12, 15, 15, 30, tzinfo=IST)
    idx = pd.bdate_range(end="2026-12-15", periods=3)
    mat = pd.DataFrame(
        {
            "GOOD1": [100.0, 101.0, 102.0],
            "GOOD2": [200.0, 202.0, 204.0],
            "SPLIT": [500.0, 500.0, 250.0],
            "ZERO": [100.0, 0.0, 100.0],
        },
        index=idx,
    )
    res = data_quality.validate_close_matrix(mat, broad_failure_ratio=0.25, now_dt=now)
    assert res["broad_failure"] is True  # 2/4 = 50% > 25%
    assert set(res["flagged_symbols"].keys()) == {"SPLIT", "ZERO"}
    assert list(res["clean_df"].columns) == ["GOOD1", "GOOD2"]
