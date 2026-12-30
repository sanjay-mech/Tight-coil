from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import fno_ban_export as fbe
import weekly_report_telegram as wrt


def test_parse_fo_secban_csv():
    sample = """Securities in Ban For Trade Date 30-DEC-2026:
1,BANDHANBNK
2,SAIL
3,PNB
"""
    assert fbe.parse_fo_secban_csv(sample) == ["BANDHANBNK", "PNB", "SAIL"]
    assert fbe.parse_fo_secban_csv("Securities in Ban For Trade Date 30-DEC-2026:\nNIL\n") == []


def test_weekly_report_build_and_dedupe(tmp_path):
    today = dt.date(2026, 12, 30)
    (tmp_path / "bullish_fno.json").write_text(json.dumps({
        "backtest_signals": [
            {"date": "2026-12-28", "outcome": "Target Hit", "r_multiple": 1.5},
            {"date": "2026-12-29", "outcome": "Stop", "r_multiple": -1.0},
            {"date": "2026-11-01", "outcome": "Target Hit", "r_multiple": 1.5},  # old, excluded
        ]
    }), encoding="utf-8")
    (tmp_path / "bearish_fno.json").write_text(json.dumps({
        "backtest_signals": [
            {"date": "2026-12-30", "outcome": "Target Hit", "r_multiple": 1.5},
        ]
    }), encoding="utf-8")
    (tmp_path / "ipo_base_summary.json").write_text(json.dumps({"backtest_signals": []}), encoding="utf-8")

    rep = wrt.build_weekly_report(data_dir=tmp_path, ref_date=today)
    assert rep["stats"]["ce"]["total"] == 2
    assert rep["stats"]["ce"]["wins"] == 1
    assert rep["stats"]["pe"]["wins"] == 1

    msg = wrt.format_weekly_report_message(rep)
    assert "TradeMatrix Weekly Report" in msg
    assert "66.7%" in msg

    sent = []
    sf = tmp_path / "weekly_state.json"
    res = wrt.send_weekly_report(data_dir=tmp_path, state_path=sf, force=True, send_fn=lambda m: (sent.append(m) or True))
    assert res["sent"] is True and len(sent) == 1
