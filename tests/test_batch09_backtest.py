import numpy as np
import pandas as pd

from screener_backtest import _compute_forward_frame, _summarize_returns


def test_backtest_missing_horizon_returns_none_not_zero_m18():
    recs = [{"ret_1": 1.5, "ret_3": np.nan, "max_dd_10": -0.5} for _ in range(5)]
    summary = _summarize_returns(recs, horizons=[1, 3])
    assert summary["avg_3"] is None
    assert summary["hit_3"] is None
    assert summary["med_3"] is None
    assert summary["ci95_3_lo"] is None
    assert summary["ci95_3_hi"] is None
    assert summary["avg_1"] == 1.5


def test_gap_excluded_return_matches_next_open_entry_h18():
    # Same day: bar 0 close=100, bar 1 open=110 close=112 -> next_open ret = 1.8182%, NOT 12%
    idx = pd.to_datetime([
        "2026-12-24 10:00",
        "2026-12-24 11:00",
        "2026-12-24 12:00",
    ])
    df = pd.DataFrame(
        {
            "open": [99.0, 110.0, 112.0],
            "high": [101.0, 113.0, 113.0],
            "low": [98.0, 109.0, 111.0],
            "close": [100.0, 112.0, 112.0],
            "volume": [1000, 1000, 1000],
        },
        index=idx,
    )
    fwd = _compute_forward_frame(df, timeframe="1h", horizons=[1], entry_mode="next_open", cost_bps=0.0)
    expected = (112.0 / 110.0 - 1.0) * 100.0
    assert np.isclose(fwd["ret_1"].iloc[0], expected, atol=1e-6)
    assert np.isclose(fwd["ret_excl_gap_1"].iloc[0], expected, atol=1e-6)


def test_close_mdd_separate_from_mae_h19():
    # Entry 100, closes 200 then 110, lows stay >= 100 -> MAE = 0, close peak-to-trough MDD = -45%
    idx = pd.date_range("2026-12-01", periods=3, freq="B")
    df = pd.DataFrame(
        {
            "open": [100.0, 100.0, 195.0],
            "high": [102.0, 205.0, 198.0],
            "low": [99.0, 100.0, 105.0],
            "close": [100.0, 200.0, 110.0],
            "volume": [1000, 1000, 1000],
        },
        index=idx,
    )
    fwd = _compute_forward_frame(df, timeframe="1d", horizons=[1, 2], entry_mode="next_open", cost_bps=0.0)
    assert np.isclose(fwd["max_mae_2"].iloc[0], 0.0, atol=1e-6)
    assert np.isclose(fwd["close_mdd_2"].iloc[0], -45.0, atol=1e-6)
