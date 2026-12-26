"""Tests for weighted peer-relative fundamentals scoring, margin expansion, and turnaround detection."""
from __future__ import annotations

import fundamentals_export as fe


def test_weighted_peer_relative_scoring_differentiates_and_excludes_missing() -> None:
    peers = [
        {"sales_yoy_pct": 10.0, "growth_accel_pp": -2.0, "operating_leverage_pp": -5.0, "roe_trend_label": "Down", "roe_diff_pp": -1.0, "guidance_label": "Not clear"},
        {"sales_yoy_pct": 30.0, "growth_accel_pp": 8.0, "operating_leverage_pp": 15.0, "roe_trend_label": "Up", "roe_diff_pp": 2.0, "guidance_label": "Not clear"},
        {"sales_yoy_pct": 20.0, "growth_accel_pp": 3.0, "operating_leverage_pp": 5.0, "roe_trend_label": "Flat", "roe_diff_pp": 0.0, "guidance_label": "Not clear"},
    ]
    lo = fe.score_weighted_peer_relative(peers[0], peers)
    hi = fe.score_weighted_peer_relative(peers[1], peers)
    mid = fe.score_weighted_peer_relative(peers[2], peers)

    assert hi["method"] == "weighted_peer_relative"
    assert hi["score"] == 100
    assert lo["score"] == 0
    assert 0 < mid["score"] < 100
    assert hi["max_available"] == 85.0  # guidance (15) excluded cleanly


def test_compute_company_metrics_margin_expanding_and_turnaround() -> None:
    prof = {
        "symbol": "TURN",
        "name": "Turnaround Co",
        "quarters": [
            {"label": "Sep 2026", "date": "2026-09-30", "sales_cr": 100.0, "pat_cr": 10.0},
            {"label": "Jun 2026", "date": "2026-06-30", "sales_cr": 90.0, "pat_cr": 5.0},
            {"label": "Mar 2026", "date": "2026-03-31", "sales_cr": 85.0, "pat_cr": 2.0},
            {"label": "Dec 2025", "date": "2025-12-31", "sales_cr": 80.0, "pat_cr": 0.0},
            {"label": "Sep 2025", "date": "2025-09-30", "sales_cr": 80.0, "pat_cr": -5.0},
        ],
        "annuals": [],
    }
    m = fe.compute_company_metrics(prof, peer_sales_yoy_median=15.0, cfg={})
    assert m["margin_cur_pct"] == 10.0
    assert m["margin_yoy_pct"] == -6.25
    assert m["margin_expanding_label"] == "Yes"
    assert m["margin_diff_pp"] == 16.25
    assert m["operating_leverage_label"] == "Turnaround"
