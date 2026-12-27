from __future__ import annotations

import ipo_event_study as ies


def test_f7_geometric_excess_exact_example():
    assert ies.geometric_excess_pct(10.0, 3.0) == 6.8
    assert ies.geometric_excess_pct(10.0, None) is None
    assert ies.geometric_excess_pct(10.0, -100.0) is None


def test_f7_cohort_summary_and_low_sample_warning():
    recs = [
        {"ret_5d_pct": 10.0, "bench_5d_pct": 3.0},
        {"ret_5d_pct": 5.0, "bench_5d_pct": 1.0},
        {"ret_5d_pct": -2.0, "bench_5d_pct": 0.0},
        {"status_5d": "pending"},
        {"ret_5d_pct": None},
    ]
    out = ies.summarize_event_cohort(recs, horizon_days=5)
    assert out["completed"] == 3
    assert out["pending"] == 1
    assert out["unknown"] == 1
    assert out["low_sample_warning"] is True
    assert out["median_gross_pct"] == 5.0
    assert out["iqr_gross_pct"] == 6.0


def test_f7_audit_ipo_record_provenance():
    rec = ies.audit_ipo_entry_record(
        symbol="LALBABA",
        listing_date="2026-12-18",
        listing_date_source="nse_official",
        listing_close=100.0,
        current_close=110.0,
        since_listing_high=125.0,
        coil_width_pct=5.66,
    )
    assert rec["from_listing_pct"] == 10.0
    assert rec["off_since_listing_high_pct"] == -12.0
    assert rec["listing_date_source"] == "nse_official"
