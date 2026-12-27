from __future__ import annotations

import numpy as np
import pandas as pd

import vintage_rs as vrs


def test_f2_midrank_ties_exact_example():
    ranks = vrs.midrank_percentiles_1_99({"A": 0.0, "B": 22.0, "C": 22.0, "D": 40.0})
    assert ranks == {"A": 1.0, "B": 50.0, "C": 50.0, "D": 99.0}
    assert vrs.midrank_percentiles_1_99({"ONLY": 10.0}) == {"ONLY": None}


def test_f2_vintage_cohorts_exclude_future_and_delisted():
    idx = pd.date_range("2025-01-01", periods=260, freq="B")
    df = pd.DataFrame(
        {
            "MATURE_A": np.linspace(100, 150, 260),
            "MATURE_B": np.linspace(100, 110, 260),
            "EMERGING": np.concatenate([np.full(180, np.nan), np.linspace(100, 130, 80)]),
            "FUTURE": np.linspace(50, 80, 260),
            "DELISTED": np.linspace(50, 60, 260),
            "SHORT": np.concatenate([np.full(240, np.nan), np.linspace(50, 55, 20)]),
        },
        index=idx,
    )
    decision = str(idx[-1])[:10]
    out = vrs.compute_vintage_rs_cohorts(
        df,
        decision_date=decision,
        listing_dates={"FUTURE": "2027-01-01"},
        delist_dates={"DELISTED": decision},
    )
    assert out["excluded"]["FUTURE"] == "future_listing"
    assert out["excluded"]["DELISTED"] == "delisted"
    assert out["excluded"]["SHORT"] == "short_history"
    assert out["mature"]["count"] == 2
    assert out["mature"]["ranks"]["MATURE_A"] == 99.0
    assert out["mature"]["ranks"]["MATURE_B"] == 1.0
    assert out["emerging"]["count"] == 1
    assert out["emerging"]["ranks"]["EMERGING"] is None
