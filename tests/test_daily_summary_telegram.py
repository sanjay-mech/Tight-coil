"""Tests for Stage 7 daily Telegram summary poster."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import daily_summary_telegram as dst

IST = ZoneInfo("Asia/Kolkata")


def _write_json(path: Path, data: dict) -> Path:
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def _sample_files(tmp_path: Path, *, scan_status: str = "ok", gen_iso: str = "2026-12-23T16:10:00+05:30", trading_date: str = "2026-12-23", is_holiday: bool = False):
    summary = _write_json(
        tmp_path / "summary.json",
        {
            "scan_status": scan_status,
            "generated_iso": gen_iso,
            "daily_summary_date": trading_date,
            "is_holiday": is_holiday,
            "results": {
                "1d": {
                    "breakouts": [
                        {
                            "symbol": "DIVISLAB",
                            "status": "triggered_today",
                            "confirmed": True,
                            "close": 12880.0,
                            "pct_change": 3.4,
                            "rvol_ratio": 2.1,
                            "is_tight_coil": True,
                        },
                        {
                            "symbol": "OLDONE",
                            "status": "forming",
                            "confirmed": False,
                            "close": 500.0,
                            "pct_change": 1.0,
                        },
                    ]
                },
                "1w": {
                    "breakouts": [
                        {
                            "symbol": "WEEKLYBO",
                            "status": "triggered_today",
                            "confirmed": True,
                            "close": 410.5,
                            "pct_change": 5.2,
                            "rvol_ratio": 1.9,
                            "is_tight_coil": False,
                        }
                    ]
                },
            },
        },
    )
    ipo_lists = _write_json(
        tmp_path / "ipo_lists.json",
        {
            "changes": {
                "date": trading_date,
                "is_first_day": False,
                "skipped_holiday": False,
                "moved": [
                    {"symbol": "NEWREADY", "from": "watch", "to": "ready", "close": 512.0},
                    {"symbol": "STAYAVOID", "from": "watch", "to": "avoid", "close": 90.0},
                ],
                "added": [
                    {"symbol": "FRESHREADY", "to": "ready", "close": 220.5},
                ],
            }
        },
    )
    news_filings = _write_json(
        tmp_path / "news_filings.json",
        {
            "tabs": {
                "ipos": [
                    {
                        "symbol": "TONBO",
                        "an_dt": f"{trading_date} 10:30:00",
                        "subject": "Resignation of Director/KMP/SMP",
                        "sentiment": "Negative",
                    },
                    {
                        "symbol": "GOODCO",
                        "an_dt": f"{trading_date} 11:00:00",
                        "subject": "Bagging/Receiving of orders/contracts",
                        "sentiment": "Positive",
                    },
                ],
                "swing": [
                    {
                        "symbol": "TONBO",
                        "an_dt": f"{trading_date} 10:30:00",
                        "subject": "Resignation of Director/KMP/SMP",
                        "sentiment": "Negative",
                    },
                    {
                        "symbol": "OLDNEG",
                        "an_dt": "2026-12-10 09:00:00",
                        "subject": "Credit rating downgrade",
                        "sentiment": "Negative",
                    },
                ],
                "weekly": [],
            }
        },
    )
    holidays = _write_json(tmp_path / "holidays.json", {"holidays_2026_2027": ["2026-12-25"]})
    state = tmp_path / "state.json"
    return summary, ipo_lists, news_filings, holidays, state


def test_preview_builds_message_without_sending_or_writing_state(tmp_path: Path):
    s, i, n, h, st = _sample_files(tmp_path)
    sent_msgs = []
    now = dt.datetime(2026, 12, 23, 18, 0, tzinfo=IST)

    res = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=now,
        preview=True,
        send_fn=lambda m: (sent_msgs.append(m) or True),
    )

    assert res["eligible"] is True
    assert res["mode"] == "preview"
    assert res["sent"] is False
    assert sent_msgs == []
    assert not st.exists()
    assert res["counts"] == {"new_breakouts": 2, "ipos_moved_ready": 2, "negative_filings": 1}

    msg = res["message"]
    bo_msg = res.get("breakouts_message") or ""
    assert "DIVISLAB" in bo_msg
    assert "WEEKLYBO" in bo_msg
    assert "OLDONE" not in bo_msg
    assert "NEWREADY" in msg
    assert "FRESHREADY" in msg
    assert "STAYAVOID" not in msg
    assert "TONBO" in msg
    assert "GOODCO" not in msg
    assert "OLDNEG" not in msg
    assert "https://trade-matrix.pages.dev/" in msg
    assert "Education only, not investment advice, not SEBI-registered." in msg


def test_skips_holiday_and_weekend(tmp_path: Path):
    s, i, n, h, st = _sample_files(tmp_path, trading_date="2026-12-24", gen_iso="2026-12-24T16:00:00+05:30")
    sent = []

    res_hol = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=dt.datetime(2026, 12, 25, 16, 30, tzinfo=IST),
        send_fn=lambda m: (sent.append(m) or True),
    )
    assert res_hol["eligible"] is False
    assert res_hol["mode"] == "skipped"
    assert any("NSE holiday" in r for r in res_hol["skip_reasons"])

    res_wknd = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=dt.datetime(2026, 12, 26, 11, 0, tzinfo=IST),
        send_fn=lambda m: (sent.append(m) or True),
    )
    assert res_wknd["eligible"] is False
    assert any("weekend" in r for r in res_wknd["skip_reasons"])
    assert sent == []


def test_skips_failed_and_stale_builds(tmp_path: Path):
    now = dt.datetime(2026, 12, 23, 18, 0, tzinfo=IST)
    s_fail, i, n, h, st = _sample_files(tmp_path, scan_status="failed")
    res_fail = dst.post_daily_summary(
        summary_path=s_fail,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=now,
        send_fn=lambda _m: True,
    )
    assert res_fail["eligible"] is False
    assert "failed_build" in res_fail["skip_reasons"]
    assert res_fail["sent"] is False

    s_stale, i2, n2, h2, st2 = _sample_files(
        tmp_path,
        scan_status="ok",
        trading_date="2026-12-21",
        gen_iso="2026-12-21T10:00:00+05:30",
    )
    res_stale = dst.post_daily_summary(
        summary_path=s_stale,
        ipo_lists_path=i2,
        news_filings_path=n2,
        holidays_path=h2,
        state_path=st2,
        now_ist=now,
        send_fn=lambda _m: True,
    )
    assert res_stale["eligible"] is False
    assert any("stale_build" in r for r in res_stale["skip_reasons"])
    assert res_stale["sent"] is False


def test_deduplicates_repeat_send_for_same_date(tmp_path: Path):
    s, i, n, h, st = _sample_files(tmp_path)
    now = dt.datetime(2026, 12, 23, 18, 0, tzinfo=IST)
    calls = []

    first = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=now,
        send_fn=lambda m: (calls.append(m) or True),
    )
    assert first["sent"] is True
    assert first["mode"] == "sent"
    # Breakout Alerts and Daily Market Wrap are sent as 2 separate messages (e17f86f9)
    assert len(calls) == 2
    assert st.exists()

    second = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=now + dt.timedelta(minutes=30),
        send_fn=lambda m: (calls.append(m) or True),
    )
    assert second["sent"] is False
    assert second["mode"] == "skipped"
    assert any("duplicate_date" in r for r in second["skip_reasons"])
    assert len(calls) == 2


def test_failed_send_does_not_mark_state_sent(tmp_path: Path):
    s, i, n, h, st = _sample_files(tmp_path)
    now = dt.datetime(2026, 12, 23, 18, 0, tzinfo=IST)

    res = dst.post_daily_summary(
        summary_path=s,
        ipo_lists_path=i,
        news_filings_path=n,
        holidays_path=h,
        state_path=st,
        now_ist=now,
        send_fn=lambda _m: False,
    )
    assert res["sent"] is False
    assert res["mode"] == "send_failed"
    assert not st.exists()
