from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import export_site

IST = ZoneInfo("Asia/Kolkata")


def test_heartbeat_skips_outside_market_hours_and_on_holidays(tmp_path: Path):
    hol_path = tmp_path / "nse_holidays.json"
    hol_path.write_text(json.dumps(["2026-12-25"]), encoding="utf-8")

    # Weekend
    res_wk = export_site.check_pipeline_heartbeat(
        tmp_path,
        now_ist_dt=dt.datetime(2026, 12, 13, 11, 0, tzinfo=IST),
        holidays_path=hol_path,
    )
    assert res_wk["ok"] is True
    assert res_wk["market_open"] is False

    # NSE holiday
    res_hol = export_site.check_pipeline_heartbeat(
        tmp_path,
        now_ist_dt=dt.datetime(2026, 12, 25, 11, 0, tzinfo=IST),
        holidays_path=hol_path,
    )
    assert res_hol["ok"] is True
    assert res_hol["market_open"] is False


def test_heartbeat_passes_when_fresh_and_alerts_private_when_overdue(tmp_path: Path, monkeypatch):
    hol_path = tmp_path / "nse_holidays.json"
    hol_path.write_text(json.dumps([]), encoding="utf-8")
    now = dt.datetime(2026, 12, 15, 11, 30, tzinfo=IST)

    calls = []

    def _fake_send(text, kind, status_path, private_only=False):
        calls.append({"text": text, "kind": kind, "private_only": private_only})
        return True

    monkeypatch.setattr(export_site, "send_telegram_with_status", _fake_send)

    # Fresh summary (10 min old)
    fresh_utc = (now - dt.timedelta(minutes=10)).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    (tmp_path / "summary.json").write_text(
        json.dumps({"generated_at_utc": fresh_utc, "scan_status": "ok", "evaluated_count": 100}),
        encoding="utf-8",
    )
    res_ok = export_site.check_pipeline_heartbeat(tmp_path, max_age_minutes=45, now_ist_dt=now, holidays_path=hol_path)
    assert res_ok["ok"] is True
    assert res_ok["alert_sent"] is False
    assert len(calls) == 0

    # Overdue summary (75 min old)
    old_utc = (now - dt.timedelta(minutes=75)).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    (tmp_path / "summary.json").write_text(
        json.dumps({"generated_at_utc": old_utc, "scan_status": "ok"}),
        encoding="utf-8",
    )
    res_stale = export_site.check_pipeline_heartbeat(tmp_path, max_age_minutes=45, now_ist_dt=now, holidays_path=hol_path)
    assert res_stale["ok"] is False
    assert res_stale["alert_sent"] is True
    assert len(calls) == 1
    assert calls[0]["private_only"] is True
