from __future__ import annotations

import sector_burst_norm as sbn


def test_f6_raw_cutoff_coverage_gate_and_case_folding():
    movers = [
        {"symbol": "A", "industry": "Auto", "pct_chg": 2.0},
        {"symbol": "B", "industry": "auto", "pct_chg": 2.5},
        {"symbol": "C", "industry": "AUTO", "pct_chg": 3.0},
        {"symbol": "C", "industry": "AUTO", "pct_chg": 9.9},  # duplicate ignored
        {"symbol": "D", "industry": "Auto", "pct_chg": 1.999},  # below 2.0 raw cutoff
    ]
    res = sbn.compute_normalized_sector_bursts(movers, expected_counts_by_industry={"auto": 20})
    assert len(res) == 1
    r = res[0]
    assert r["n_valid"] == 4
    assert r["qualifying_count"] == 3
    assert r["coverage_pct"] == 20.0
    assert r["coverage_status"] == "insufficient"
    assert r["high_participation"] is False

    res_full = sbn.compute_normalized_sector_bursts(movers, expected_counts_by_industry={"auto": 4})
    assert res_full[0]["coverage_status"] == "sufficient"
    assert res_full[0]["high_participation"] is True


def test_f6_activity_share_delta():
    a = sbn.compute_activity_share_delta(200.0, 1000.0, prior_share_pct=15.0)
    assert a == {"share_pct": 20.0, "delta_pp": 5.0, "label": "activity_share"}
    assert sbn.compute_activity_share_delta(100.0, 0.0)["share_pct"] is None
