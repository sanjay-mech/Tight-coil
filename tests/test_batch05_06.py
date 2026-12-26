import math

import numpy as np
import pandas as pd

from nifty_outlook import compute_range_hit_rate
from participant_flows import reconcile_participant_changes
from positioning_composite import compute_tpbi
from sector_burst import compute_sector_bursts
from sector_export import compute_live_rs_payload
from sector_mm import compute_market_momentum_payload


def test_mm_asof_cutoff_no_future_leakage_h01():
    dates = pd.bdate_range("2025-01-01", periods=64)
    data = {"A": np.linspace(100, 140, 64), "B": np.linspace(100, 120, 64)}
    df = pd.DataFrame(data, index=[d.strftime("%Y-%m-%d") for d in dates])
    cutoff = dates[50].strftime("%Y-%m-%d")
    res = compute_market_momentum_payload(df, asof_ymd=cutoff, holidays=set())
    assert res["series_30d"], "Expected non-empty series"
    assert res["series_30d"][-1]["date"] <= cutoff


def test_mm_missing_quotes_do_not_fabricate_coverage_h02():
    dates = pd.bdate_range("2025-01-01", periods=55)
    df = pd.DataFrame(
        {"A": np.linspace(100, 110, 55), "B": np.linspace(100, 110, 55)},
        index=[d.strftime("%Y-%m-%d") for d in dates],
    )
    df.iloc[-1, :] = np.nan
    res = compute_market_momentum_payload(df, asof_ymd=df.index[-1], holidays=set())
    last = res["series_30d"][-1]
    assert last["valid_stocks"] == 0


def test_tpbi_nan_and_low_coverage_gate_h43():
    # NaN must not clamp to 100; single component (weight 0.20) must be Insufficient Data
    res1 = compute_tpbi(fii_long_pct=float("nan"), p50_dma=90.0)
    assert res1["score"] is None
    assert res1["zone"] == "Insufficient Data"
    assert res1["components"]["fii_long_pct"]["score"] is None

    # Full valid inputs compute expected score (61.5 Mixed)
    res2 = compute_tpbi(
        fii_long_pct=60.0,
        nifty_pcr=1.0,
        india_vix=20.0,
        p50_dma=70.0,
        fii_cash_5d_cr=7500.0,
    )
    assert res2["score"] == 61.5
    assert res2["zone"] == "Mixed / Neutral Context"


def test_range_hit_rate_rejects_inverted_actual_m45():
    recs = [
        {"range_low": 90, "range_high": 110, "actual_low": 150, "actual_high": 50},  # inverted
        {"range_low": 90, "range_high": 110, "actual_low": 95, "actual_high": 105},  # valid hit
    ]
    res = compute_range_hit_rate(recs)
    assert res["sample_size"] == 1
    assert res["hits"] == 1
    assert res["hit_pct"] == 100.0


def test_participant_reconcile_partial_groups_m44():
    # Only 1 of 6 instrument groups present
    cur = {"date": "2026-12-24", "participants": {p: {"fut_idx_long": 110, "fut_idx_short": 110} for p in ("FII", "DII", "CLIENT", "PRO")}}
    prev = {"date": "2026-12-23", "participants": {p: {"fut_idx_long": 100, "fut_idx_short": 100} for p in ("FII", "DII", "CLIENT", "PRO")}}
    res = reconcile_participant_changes(cur, prev)
    assert res["status"] == "partial"
    assert res["checked_groups"] == 1
    assert res["expected_groups"] == 6


def test_rs_ties_midrank_and_empty_liquid_cohort_h03_h31():
    dates = pd.bdate_range("2025-01-01", periods=255)
    vals = np.linspace(100, 150, 255)
    df1 = pd.DataFrame({"A": vals, "B": vals}, index=dates)
    df2 = pd.DataFrame({"B": vals, "A": vals}, index=dates)
    r1 = compute_live_rs_payload(df1, {"symbols": {}}, {}, asof_ymd="2025-12-31", liquid_symbols={"A", "B"})
    r2 = compute_live_rs_payload(df2, {"symbols": {}}, {}, asof_ymd="2025-12-31", liquid_symbols={"A", "B"})
    assert r1["stocks"]["A"]["rs"] == 50
    assert r1["stocks"]["B"]["rs"] == 50
    assert r2["stocks"]["A"]["rs"] == 50
    assert r2["stocks"]["B"]["rs"] == 50

    # Explicit empty liquid cohort must NOT fall back to ranking all stocks
    r_empty = compute_live_rs_payload(df1, {"symbols": {}}, {}, asof_ymd="2025-12-31", liquid_symbols=set(), liquid_only=True)
    assert r_empty["rated_count"] == 0
    assert r_empty["stocks"]["A"]["rs"] is None
    assert r_empty["stocks"]["B"]["rs"] is None


def test_sector_burst_dedupes_and_uses_unrounded_cutoff_h52():
    movers = [
        {"symbol": "AAA", "close": 100.0, "pct_chg": 1.999},
        {"symbol": "AAA", "close": 100.0, "pct_chg": 1.999},
        {"symbol": "AAA", "close": 100.0, "pct_chg": 1.999},
    ]
    smap = {"AAA": {"industry": "Auto", "sector": "Auto"}}
    bursts = compute_sector_bursts(movers, smap, min_up_count=3, min_pct_chg=2.0)
    assert bursts == []
