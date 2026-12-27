from __future__ import annotations

import catalyst_fundamentals as cf


def test_f11_days_to_event_and_revision_precedence():
    assert cf.compute_days_to_event("2026-12-27", "2026-12-27") == {"days_to_event": 0, "bucket": "today"}
    assert cf.compute_days_to_event("2026-12-30", "2026-12-27") == {"days_to_event": 3, "bucket": "upcoming_7d"}
    assert cf.compute_days_to_event("2026-12-25", "2026-12-27") == {"days_to_event": -2, "bucket": "past"}
    assert cf.compute_days_to_event(None, "2026-12-27") == {"days_to_event": None, "bucket": "unknown"}

    events = [
        {"symbol": "TCS", "event_type": "earnings", "fiscal_period": "Q3FY27", "event_date": "2027-01-10", "available_at": "2026-12-20T10:00:00Z"},
        {"symbol": "TCS", "event_type": "earnings", "fiscal_period": "Q3FY27", "event_date": "2027-01-14", "available_at": "2026-12-26T10:00:00Z"},
    ]
    resolved = cf.resolve_latest_event_revision(events)
    assert len(resolved) == 1
    assert resolved[0]["event_date"] == "2027-01-14"


def test_f11_comparable_yoy_and_mismatch_guard():
    ok = cf.compute_comparable_yoy_metrics(
        current_revenue=120.0,
        prior_revenue=100.0,
        current_op_profit=18.0,
        prior_op_profit=12.0,
        source_ref="NSE_Q3FY27_p4",
    )
    assert ok["comparable"] is True
    assert ok["revenue_yoy_pct"] == 20.0
    assert ok["op_margin_pct"] == 15.0
    assert ok["op_margin_delta_pp"] == 3.0

    # Negative prior suppresses misleading growth %
    neg = cf.compute_comparable_yoy_metrics(current_revenue=50.0, prior_revenue=-10.0)
    assert neg["revenue_yoy_pct"] is None
    assert neg["revenue_abs_change"] == 60.0

    # Basis mismatch blocked
    bad = cf.compute_comparable_yoy_metrics(
        current_revenue=120.0,
        prior_revenue=100.0,
        current_basis="consolidated",
        prior_basis="standalone",
    )
    assert bad["comparable"] is False
    assert bad["revenue_yoy_pct"] is None
