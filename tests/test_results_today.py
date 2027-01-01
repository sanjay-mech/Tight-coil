from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import results_today_export as rte


def test_classify_result_verdict():
    assert rte.classify_result_verdict(20.0, 25.0) == ("Strong", "numbers")
    assert rte.classify_result_verdict(-3.0, 10.0) == ("Weak", "numbers")
    assert rte.classify_result_verdict(10.0, -15.0) == ("Weak", "numbers")
    assert rte.classify_result_verdict(8.0, 10.0) == ("Mixed", "numbers")
    assert rte.classify_result_verdict(None, None, "Positive") == ("Strong", "filing_sentiment")
    assert rte.classify_result_verdict(None, None, "Negative") == ("Weak", "filing_sentiment")
    assert rte.classify_result_verdict(None, None, "") == ("Pending", "awaiting_data")


def test_export_results_today_and_telegram_dedupe(tmp_path):
    today = dt.date(2026, 12, 30)
    ev = tmp_path / "events.json"
    ev.write_text(json.dumps({
        "events": [
            {"symbol": "INFY", "type": "results", "date": "2026-12-30", "note": "Q3 results"},
            {"symbol": "OLDCO", "type": "results", "date": "2026-11-01", "note": "Old"},
        ]
    }), encoding="utf-8")
    nw = tmp_path / "news.json"
    nw.write_text(json.dumps({
        "tabs": {
            "swing": [
                {
                    "symbol": "TCS",
                    "subject": "Financial Results for Q3",
                    "time_ist": "2026-12-30 16:05 IST",
                    "sentiment": "Positive",
                    "pdf_url": "https://example.com/tcs.pdf",
                }
            ]
        }
    }), encoding="utf-8")
    fdir = tmp_path / "fund"
    fdir.mkdir()
    (fdir / "INFY.json").write_text(json.dumps({
        "latest_quarter": "Q3 FY27",
        "metrics": {"sales_yoy_pct": 18.2, "pat_yoy_pct": 24.5, "opm_pct": 22.1},
    }), encoding="utf-8")
    fno = tmp_path / "fno.txt"
    fno.write_text("INFY\nTCS\n", encoding="utf-8")
    out = tmp_path / "results_today.json"

    res = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=fno, out_path=out, ref_date=today,
    )
    assert res["counts"]["today"] == 2
    assert res["counts"]["Strong"] == 2
    by_sym = {r["symbol"]: r for r in res["rows"]}
    assert by_sym["INFY"]["sales_yoy_pct"] == 18.2
    assert by_sym["TCS"]["pdf_url"] == "https://example.com/tcs.pdf"

    sent = []
    sf = tmp_path / "rt_alerts.json"
    ar1 = rte.send_results_today_telegram_alerts(res, state_path=sf, send_fn=lambda m: (sent.append(m) or True))
    assert ar1["sent"] is True and ar1["new_count"] == 2
    assert "INFY" in sent[0] and "TCS" in sent[0]

    ar2 = rte.send_results_today_telegram_alerts(res, state_path=sf, send_fn=lambda m: (sent.append(m) or True))
    assert ar2["sent"] is False and ar2["new_count"] == 0


def test_real_grouped_events_and_an_dt_news_schema(tmp_path):
    today = dt.date(2026, 12, 31)
    ev = tmp_path / "events.json"
    ev.write_text(json.dumps({
        "groups": [
            {
                "date": "2026-12-31",
                "events": [
                    {"symbol": "HEGAM", "type": "results", "date": "2026-12-31", "note": "Board meeting / financial results"},
                ],
            }
        ]
    }), encoding="utf-8")
    nw = tmp_path / "news.json"
    nw.write_text(json.dumps({
        "tabs": {
            "ipos": [
                {
                    "symbol": "LASERPOWER",
                    "an_dt": "2026-12-31 16:58:00",
                    "time_ist": "31 Dec 2026, 04:58 PM IST",
                    "subject": "Outcome of Board Meeting",
                    "description": "Financial Results approved",
                    "url": "https://nsearchives.nseindia.in/corporate/LASER.pdf",
                    "sentiment": "Neutral",
                },
                {
                    "symbol": "NOISECO",
                    "an_dt": "2026-12-31 17:00:00",
                    "time_ist": "31 Dec 2026, 05:00 PM IST",
                    "subject": "Outcome of Board Meeting",
                    "description": "Appointment of Mr. X as Compliance Officer",
                    "url": "https://nsearchives.nseindia.in/corporate/NOISE.pdf",
                    "sentiment": "Negative",
                },
            ]
        }
    }), encoding="utf-8")
    fdir = tmp_path / "fund"
    fdir.mkdir()
    fno = tmp_path / "fno.txt"
    fno.write_text("", encoding="utf-8")
    out = tmp_path / "results_today.json"

    res = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=fno, out_path=out, ref_date=today,
    )
    assert res["counts"]["today"] == 2
    by_sym = {r["symbol"]: r for r in res["rows"]}
    assert "HEGAM" in by_sym
    assert "LASERPOWER" in by_sym
    assert "NOISECO" not in by_sym
    assert by_sym["LASERPOWER"]["pdf_url"] == "https://nsearchives.nseindia.in/corporate/LASER.pdf"
    assert by_sym["LASERPOWER"]["result_date"] == "2026-12-31"


def test_phase1_excludes_newspaper_clarification_and_exports_upcoming(tmp_path):
    today = dt.date(2027, 1, 1)
    ev = tmp_path / "events.json"
    ev.write_text(json.dumps({
        "groups": [
            {"date": "2027-01-07", "events": [{"symbol": "ANANDRATHI", "type": "results", "date": "2027-01-07", "is_fno": True}]},
            {"date": "2027-01-02", "events": [{"symbol": "GUJVICTORY", "type": "results", "date": "2027-01-02", "is_fno": False}]},
            {"date": "2027-01-25", "events": [{"symbol": "FAROUT", "type": "results", "date": "2027-01-25"}]},
        ]
    }), encoding="utf-8")
    nw = tmp_path / "news.json"
    nw.write_text(json.dumps({
        "tabs": {
            "ipos": [
                {"symbol": "INTEGRIS", "an_dt": "2027-01-01 10:00:00", "subject": "Clarification - Financial Results", "description": "Clarification"},
                {"symbol": "MONOMARK", "an_dt": "2026-12-31 18:00:00", "subject": "Copy of Newspaper Publication", "description": "Financial results published"},
            ]
        }
    }), encoding="utf-8")
    fdir = tmp_path / "fund"
    fdir.mkdir()
    fno = tmp_path / "fno.txt"
    fno.write_text("ANANDRATHI\n", encoding="utf-8")
    res = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=fno, out_path=tmp_path / "out.json", ref_date=today,
    )
    assert res["counts"]["total"] == 0
    assert res["counts"]["upcoming"] == 2
    assert res["counts"]["upcoming_fno"] == 1
    assert [u["symbol"] for u in res["upcoming"]] == ["GUJVICTORY", "ANANDRATHI"]


def test_phase2_pdf_ai_enrichment_and_caching(tmp_path):
    today = dt.date(2027, 1, 7)
    ev = tmp_path / "events.json"
    ev.write_text(json.dumps({"groups": []}), encoding="utf-8")
    nw = tmp_path / "news.json"
    nw.write_text(json.dumps({
        "tabs": {
            "swing": [
                {
                    "symbol": "ANANDRATHI",
                    "an_dt": "2027-01-07 16:10:00",
                    "subject": "Financial Results Q3 FY27",
                    "description": "Unaudited financial results",
                    "url": "https://nsearchives.nseindia.com/corporate/ANAND.pdf",
                }
            ]
        }
    }), encoding="utf-8")
    fdir = tmp_path / "fund"
    fdir.mkdir()
    fno = tmp_path / "fno.txt"
    fno.write_text("ANANDRATHI\n", encoding="utf-8")
    ai_cache = tmp_path / "results_ai_cache.json"
    calls = {"pdf": 0, "ai": 0}

    def fake_pdf(url):
        calls["pdf"] += 1
        return "Consolidated Revenue up 22% YoY, PAT up 28% YoY, OPM 41%."

    def fake_ai(sym, txt):
        calls["ai"] += 1
        return {
            "quarter": "Q3 FY27",
            "sales_yoy_pct": 22.0,
            "pat_yoy_pct": 28.0,
            "opm_pct": 41.0,
            "eps_yoy_pct": 26.5,
            "verdict": "Strong",
            "ai_summary": "Strong Q3 beat: Sales +22% YoY, PAT +28% YoY, OPM 41%.",
        }

    r1 = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=fno, out_path=tmp_path / "out.json", ai_cache_path=ai_cache,
        ref_date=today, pdf_text_fn=fake_pdf, ai_analyze_fn=fake_ai,
    )
    assert calls == {"pdf": 1, "ai": 1}
    row = r1["rows"][0]
    assert row["verdict"] == "Strong" and row["verdict_basis"] == "numbers"
    assert row["sales_yoy_pct"] == 22.0 and row["pat_yoy_pct"] == 28.0 and row["opm_pct"] == 41.0
    assert row["summary_source"] == "ai"
    assert "Strong Q3 beat" in row["summary"]

    # Second run must hit cache without re-fetching PDF or re-calling Gemini
    r2 = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=fno, out_path=tmp_path / "out.json", ai_cache_path=ai_cache,
        ref_date=today, pdf_text_fn=fake_pdf, ai_analyze_fn=fake_ai,
    )
    assert calls == {"pdf": 1, "ai": 1}
    assert r2["rows"][0]["summary_source"] == "ai"


def test_phase3_classify_pead_signal():
    assert rte.classify_pead_signal("Strong", 5.2, 3.4, 2.5) == "PEAD Long"
    assert rte.classify_pead_signal("Strong", 4.1, 0.5, 2.0) == "PEAD Long"
    assert rte.classify_pead_signal("Weak", -4.5, -3.2, 2.8) == "PEAD Short"
    assert rte.classify_pead_signal("Strong", 5.2, 3.4, 1.5) is None  # RVol < 2.0
    assert rte.classify_pead_signal("Mixed", 6.0, 4.0, 3.0) is None   # Verdict not Strong/Weak
    assert rte.classify_pead_signal("Weak", -1.0, -0.5, 2.5) is None  # Reaction too small


def test_excludes_earnings_conference_call_invite(tmp_path):
    today = dt.date(2027, 1, 1)
    ev = tmp_path / "events.json"
    ev.write_text(json.dumps({"groups": []}), encoding="utf-8")
    nw = tmp_path / "news.json"
    nw.write_text(json.dumps({
        "tabs": {
            "swing": [
                {
                    "symbol": "ANANDRATHI",
                    "an_dt": "2027-01-01 18:00:00",
                    "subject": "Analysts/Institutional Investor Meet/Con. Call Updates",
                    "description": "Anand Rathi Wealth announced its Q3 and 9M FY27 earnings conference call.",
                    "url": "https://nsearchives.nseindia.com/corporate/ANAND_CALL.pdf",
                }
            ]
        }
    }), encoding="utf-8")
    fdir = tmp_path / "fund"
    fdir.mkdir()
    res = rte.export_results_today(
        events_path=ev, news_path=nw, fund_dir=fdir, cache_dir=tmp_path / "nocache",
        fno_list_path=tmp_path / "fno.txt", out_path=tmp_path / "out.json", ref_date=today,
    )
    assert res["counts"]["total"] == 0
