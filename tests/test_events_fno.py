"""Tests for F&O tagging, days_away, and fno_summary in events_export.py."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import events_export as ee


def test_build_events_tags_fno_and_computes_summary(tmp_path: Path) -> None:
    today = dt.date(2026, 12, 26)
    fno_file = tmp_path / "fno.txt"
    fno_file.write_text("INFY\nTCS\nRELIANCE\n", encoding="utf-8")

    earn_file = tmp_path / "earnings.json"
    earn_file.write_text(
        json.dumps({
            "INFY": {"date": "2026-12-26"},        # F&O, today (0d)
            "TCS": {"date": "2026-12-30"},         # F&O, 4d
            "RELIANCE": {"date": "2027-01-10"},    # F&O, 15d
            "SMALLCO": {"date": "2026-12-26"},     # Non-F&O, today (0d)
        }),
        encoding="utf-8",
    )

    payload = ee.build_events_payload(
        today=today,
        window_days=30,
        earnings_path=earn_file,
        lockin_path=tmp_path / "missing_lockin.json",
        ipo_lists_path=tmp_path / "missing_ipo.json",
        sector_dir=tmp_path / "missing_sector",
        fno_path=fno_file,
        fetch_live=False,
    )

    assert payload["fno_summary"] == {"today": 1, "next_7d": 2, "total_30d": 3}
    assert payload["counts"]["fno"] == 3

    # On 2026-12-26, F&O stock INFY must appear BEFORE non-F&O SMALLCO
    day0 = payload["groups"][0]["events"]
    assert day0[0]["symbol"] == "INFY"
    assert day0[0]["is_fno"] is True
    assert day0[0]["days_away"] == 0
    assert day0[1]["symbol"] == "SMALLCO"
    assert day0[1]["is_fno"] is False


def test_telegram_daily_summary_includes_fno_reminder() -> None:
    import daily_summary_telegram as dst

    events_data = {
        "groups": [
            {
                "date": "2026-12-26",
                "events": [
                    {"symbol": "INFY", "type": "results", "is_fno": True, "days_away": 0},
                    {"symbol": "SMALLCO", "type": "results", "is_fno": False, "days_away": 0},
                ],
            },
            {
                "date": "2026-12-30",
                "events": [
                    {"symbol": "TCS", "type": "results", "is_fno": True, "days_away": 4},
                ],
            },
            {
                "date": "2027-01-15",
                "events": [
                    {"symbol": "RELIANCE", "type": "results", "is_fno": True, "days_away": 20},
                ],
            },
        ]
    }
    fno_7d = dst.extract_fno_upcoming_events(events_data, max_days=7)
    assert [e["symbol"] for e in fno_7d] == ["INFY", "TCS"]

    msg = dst.format_daily_summary_message(
        trading_date="2026-12-26",
        breakouts=[],
        moved_ready=[],
        ready_is_first_day=False,
        neg_filings=[],
        cfg={"max_items_per_section": 8},
        fno_events=fno_7d,
    )
    assert "F&amp;O Events · Next 7 Days (2)" in msg
    assert "INFY" in msg and "TODAY" in msg
    assert "TCS" in msg and "in 4d" in msg
    assert "SMALLCO" not in msg
    assert "RELIANCE" not in msg
