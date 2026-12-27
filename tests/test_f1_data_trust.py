from __future__ import annotations

import data_trust as dt_mod


def test_f1_boundary_490_green_and_489_amber():
    g = dt_mod.compute_data_trust(
        expected_count=500,
        valid_count=490,
        missing_count=10,
        decision_utc="2026-12-27T10:05:00Z",
        latest_bar_end_utc="2026-12-27T10:00:00Z",
        source_observed_utc="2026-12-27T10:00:00Z",
        published_utc="2026-12-27T10:05:00Z",
        scan_status="ok",
    )
    assert g["coverage_pct"] == 98.0
    assert g["band"] == "green"
    assert g["trusted"] is True
    assert g["lag_minutes"] == 5.0

    a = dt_mod.compute_data_trust(
        expected_count=500,
        valid_count=489,
        missing_count=11,
        decision_utc="2026-12-27T10:05:00Z",
        latest_bar_end_utc="2026-12-27T10:00:00Z",
        scan_status="ok",
    )
    assert a["coverage_pct"] == 97.8
    assert a["band"] == "amber"
    assert a["trusted"] is False


def test_f1_zero_expected_unknown():
    u = dt_mod.compute_data_trust(expected_count=0, valid_count=0, scan_status="holiday")
    assert u["band"] == "unknown"
    assert u["coverage_pct"] is None
    assert u["trusted"] is False


def test_f1_critical_invalid_and_future_and_delay_block():
    inv = dt_mod.compute_data_trust(expected_count=100, valid_count=99, critical_invalid=1, scan_status="ok")
    assert inv["band"] == "red"
    assert inv["trusted"] is False

    fut = dt_mod.compute_data_trust(
        expected_count=100,
        valid_count=100,
        decision_utc="2026-12-27T10:00:00Z",
        latest_bar_end_utc="2026-12-27T10:15:00Z",
        scan_status="ok",
    )
    assert fut["band"] == "red"
    assert fut["future_timestamp"] is True

    dly = dt_mod.compute_data_trust(
        expected_count=100,
        valid_count=100,
        source_observed_utc="2026-12-27T10:00:00Z",
        published_utc="2026-12-27T10:02:00Z",
        min_public_delay_min=5.0,
        session_open=True,
        scan_status="ok",
    )
    assert dly["band"] == "red"
    assert dly["delay_violation"] is True


def test_f1_from_summary_helper():
    s = {
        "evaluated_count": 495,
        "skipped_count": 5,
        "provider": "yahoo",
        "scan_status": "ok",
        "data_as_of_utc": "2026-12-26T10:00:00Z",
        "generated_at_utc": "2026-12-26T10:06:00Z",
    }
    res = dt_mod.compute_trust_from_summary(s, decision_utc="2026-12-26T10:10:00Z")
    assert res["band"] == "green"
    assert res["counts"]["expected"] == 500
    assert res["counts"]["missing"] == 5
