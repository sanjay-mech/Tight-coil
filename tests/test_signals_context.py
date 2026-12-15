from __future__ import annotations

import csv
import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import export_site
from screener import CONFIG, SIGNALS_LOG_FIELDS, RuleEval, append_signals_log

IST = ZoneInfo("Asia/Kolkata")


def _make_eval(symbol: str = "INFY", tf: str = "1d", close: float = 1500.0) -> RuleEval:
    ts = dt.datetime(2026, 12, 15, 15, 30, tzinfo=IST)
    return RuleEval(
        symbol=symbol,
        timeframe=tf,
        timestamp=ts,
        close=close,
        pct_change=1.8,
        ext_ema21_pct=2.1,
        breakout_level=close - 10.0,
        coil_width_pct=2.7,
        coil_bars=10,
        contraction_ratio=0.75,
        strong_close_ratio=0.85,
        vol_ratio=1.8,
        passed_required=True,
        failed_rules=[],
        rule_details={},
        bonuses={"hug_ema": True, "flat_top": True, "expansion": False, "volume": True},
        quality_score=8,
        is_new=True,
        setup_type="Breakout",
        wedge_coords=[],
        is_coiling_watchlist=False,
        dist_to_breakout_pct=0.0,
        is_forming=False,
        confirmed=True,
        rvol_ratio=1.9,
        coil_low=close - 50.0,
        risk_pct=3.3,
        coil_dry_vol=True,
        coil_vol_ratio=0.65,
        is_tight_coil=True,
        is_fresh=True,
        readiness_score=3,
        rsi14=66.0,
    )


def test_signals_log_backward_compatible_and_records_market_context(tmp_path: Path):
    csv_path = tmp_path / "signals_log.csv"
    csv_path.write_text(
        "timestamp,timeframe,symbol,close,confirmed\n"
        "2026-12-10 00:00:00+0530,1d,TCS,4100.00,True\n",
        encoding="utf-8",
    )

    ev = _make_eval("INFY", "1d", 1525.50)
    append_signals_log(
        csv_path,
        evals=[ev],
        scan_ts=ev.timestamp,
        cfg=CONFIG,
        market_context={
            "verdict": "Bullish",
            "p50": 64.2,
            "thrust": 61,
            "breadth_asof": "2026-12-15",
            "rs_by_symbol": {"INFY": 88},
            "industry_rank_by_symbol": {"INFY": 3},
        },
    )

    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        assert reader.fieldnames == SIGNALS_LOG_FIELDS
        rows = list(reader)

    assert len(rows) == 2
    old_row, new_row = rows[0], rows[1]
    assert old_row["symbol"] == "TCS"
    assert old_row["market_verdict"] == ""
    assert old_row["rs_rating"] == ""
    assert old_row["breadth_asof"] == ""

    assert new_row["symbol"] == "INFY"
    assert new_row["market_verdict"] == "Bullish"
    assert new_row["p50_dma"] == "64.2"
    assert new_row["thrust"] == "61"
    assert new_row["rs_rating"] == "88"
    assert new_row["industry_rank"] == "3"
    assert new_row["breadth_asof"] == "2026-12-15"


def test_load_signal_market_context_from_sector_dir(tmp_path: Path):
    sec_dir = tmp_path / "sector"
    sec_dir.mkdir(parents=True)
    (sec_dir / "read.json").write_text(
        json.dumps({
            "asof": "2026-12-14",
            "verdict": "Mixed",
            "today": {"p50": 48.7},
            "history": [{"date": "2026-12-14", "thrust": 52}],
        }),
        encoding="utf-8",
    )
    (sec_dir / "rs.json").write_text(
        json.dumps({"stocks": {"INFY": {"rs": 91}}}),
        encoding="utf-8",
    )
    (sec_dir / "sectors.json").write_text(
        json.dumps({"lookup_by_symbol": {"INFY": {"rank": 2}}}),
        encoding="utf-8",
    )

    ctx = export_site._load_signal_market_context(sec_dir)
    assert ctx["verdict"] == "Mixed"
    assert ctx["p50"] == 48.7
    assert ctx["thrust"] == 52
    assert ctx["breadth_asof"] == "2026-12-14"
    assert ctx["rs_by_symbol"]["INFY"] == 91
    assert ctx["industry_rank_by_symbol"]["INFY"] == 2
