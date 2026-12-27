from __future__ import annotations

import numpy as np
import pandas as pd

import market_regime_sma as mr


def test_f5_classify_exact_boundaries():
    assert mr.classify_sma_regime(70.0, 65.0, 95.0) == "Broad strength"
    assert mr.classify_sma_regime(60.0, 60.0, 90.0) == "Broad strength"
    assert mr.classify_sma_regime(70.0, 35.0, 95.0) == "Mixed"
    assert mr.classify_sma_regime(40.0, 39.0, 95.0) == "Mixed"
    assert mr.classify_sma_regime(39.9, 39.9, 95.0) == "Broad weakness"
    # Coverage gate below 90% forces Unknown
    assert mr.classify_sma_regime(80.0, 80.0, 89.9) == "Unknown"
    assert mr.classify_sma_regime(80.0, None, 95.0) == "Unknown"


def test_f5_compute_breadth_and_zero_decliners():
    idx = pd.date_range("2025-01-01", periods=205, freq="B")
    # All flat except A rose on final day -> 1 advance, 0 declines, 1 flat, ad_ratio=None
    a = np.full(205, 100.0)
    a[-1] = 105.0
    b = np.full(205, 100.0)
    df = pd.DataFrame({"A": a, "B": b}, index=idx)

    res = mr.compute_sma_market_regime(df)
    assert res["participation"] == {"advances": 1, "declines": 0, "flat": 1, "net": 1, "ad_ratio": None}
    assert res["b50_pct"] == 50.0
    assert res["b200_pct"] == 50.0
    assert res["regime"] == "Mixed"


def test_f5_missing_200_bars_returns_unknown():
    idx = pd.date_range("2026-01-01", periods=60, freq="B")
    df = pd.DataFrame({"A": np.linspace(100, 120, 60)}, index=idx)
    res = mr.compute_sma_market_regime(df)
    assert res["b50_pct"] == 100.0
    assert res["b200_pct"] is None
    assert res["regime"] == "Unknown"
