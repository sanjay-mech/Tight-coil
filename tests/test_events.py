"""Unit tests for Stage 5 Events Calendar (30-day window, grouping, dedupe)."""
import datetime as dt
import json
import events_export as ee


def test_events_30_day_window_grouping_and_dedupe(tmp_path):
    today = dt.date(2026, 12, 26)
    earn_p = tmp_path / "earnings.json"
    earn_p.write_text(json.dumps({
        "AAA": {"date": "2026-12-28"},   # in window
        "BBB": {"date": "2027-01-20"},   # in window
        "OLD": {"date": "2026-12-20"},   # past -> excluded
        "FAR": {"date": "2027-02-15"},   # > 30d -> excluded
    }), encoding="utf-8")
    lock_p = tmp_path / "lockin_dates.json"
    lock_p.write_text(json.dumps({
        "dates": {
            "AAA": ["2026-12-28"],       # same date, different type -> kept
            "CCC": ["2027-01-05"],
        }
    }), encoding="utf-8")
    ipo_p = tmp_path / "ipo_lists.json"
    ipo_p.write_text(json.dumps({
        "lists": {"ready": [{"symbol": "AAA", "results_date": "2026-12-28"}]}  # dup results -> deduped
    }), encoding="utf-8")

    payload = ee.build_events_payload(
        today=today,
        window_days=30,
        earnings_path=earn_p,
        lockin_path=lock_p,
        ipo_lists_path=ipo_p,
        sector_dir=tmp_path,
        fetch_live=False,
    )
    assert payload["counts"] == {"total": 4, "results": 2, "lockin": 2, "fno": 0}
    dates = [g["date"] for g in payload["groups"]]
    assert dates == ["2026-12-28", "2027-01-05", "2027-01-20"]
    assert len(payload["groups"][0]["events"]) == 2
