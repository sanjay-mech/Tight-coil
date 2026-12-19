"""Unit tests for Slice 1: NSE EOD F&O Open Interest ingestion & storage."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any, Dict, List

import oi_export as oe
import oi_provider as op

UDIFF_HDR = (
    "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,"
    "FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,"
    "LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,"
    "TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty"
)


def _udiff_row(
    trad_dt: str,
    inst: str,
    sym: str,
    xpry: str,
    strike: str = "",
    opt: str = "",
    close: float = 100.0,
    prev: float = 98.0,
    und: float = 100.0,
    settle: float = 100.5,
    oi: int = 50000,
    chg_oi: int = 2000,
    vol: int = 1200,
    lot: int = 500,
) -> str:
    return (
        f"{trad_dt},{trad_dt},FO,NSE,{inst},1,INE000,{sym},,{xpry},{xpry},{strike},{opt},"
        f"{sym},{close},{close+1},{close-1},{close},{close},{prev},{und},{settle},{oi},{chg_oi},"
        f"{vol},{vol*close*lot},100,EOD,{lot}"
    )


def test_validate_udiff_valid_and_rejects_malformed() -> None:
    csv_ok = "\n".join([
        UDIFF_HDR,
        _udiff_row("2026-12-17", "STF", "SIEMENS", "2026-12-29", close=3800.0, und=3790.0, lot=275),
        _udiff_row("2026-12-17", "STO", "SIEMENS", "2026-12-29", strike="3800", opt="CE", close=95.0, und=3790.0, lot=275),
    ])
    ok, reason, rows = op.validate_udiff_bhavcopy(csv_ok, expected_date="2026-12-17")
    assert ok and reason == "ok"
    assert len(rows) == 2
    assert rows[0]["lot_size"] == 275

    # Missing column
    ok_m, r_m, _ = op.validate_udiff_bhavcopy("TradDt,TckrSymb\n2026-12-17,SIEMENS\n")
    assert not ok_m and r_m.startswith("missing_columns:")

    # Date mismatch
    ok_d, r_d, _ = op.validate_udiff_bhavcopy(csv_ok, expected_date="2026-12-18")
    assert not ok_d and r_d.startswith("date_mismatch:")

    # Duplicate contract
    dup = "\n".join([
        UDIFF_HDR,
        _udiff_row("2026-12-17", "STF", "SIEMENS", "2026-12-29"),
        _udiff_row("2026-12-17", "STF", "SIEMENS", "2026-12-29"),
    ])
    ok_dup, r_dup, _ = op.validate_udiff_bhavcopy(dup, expected_date="2026-12-17")
    assert not ok_dup and r_dup.startswith("duplicate_contract:")


def test_mwpl_secban_and_ind_close_parsers() -> None:
    mwpl_csv = (
        "Date,ISIN,Scrip Name,NSE Symbol,MWPL,Open Interest,Future Equivalent Open Interest,Limit for Next Day\n"
        "17-DEC-2026,INE1,BHEL,BHEL,100000,96000,95000,0\n"
    )
    ok_m, _, mwpl = op.validate_mwpl_csv(mwpl_csv)
    assert ok_m and mwpl["BHEL"]["mwpl_pct"] == 96.0

    ban_dt, ban_syms = op.parse_secban_csv("Securities in Ban For Trade Date 17-DEC-2026:\n1,BHEL\n")
    assert ban_dt == "2026-12-17"
    assert ban_syms == {"BHEL"}

    ind_csv = (
        "Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%)\n"
        "India VIX,17-12-2026,14.58,14.95,14.09,14.16,-0.42,-2.85\n"
        "Nifty 50,17-12-2026,24500,24600,24450,24550,50,0.20\n"
    )
    ok_i, _, ind = op.validate_ind_close_csv(ind_csv)
    assert ok_i and ind["India VIX"]["close"] == 14.16 and ind["Nifty 50"]["close"] == 24550.0


def test_oi_store_holiday_expiry_lot_change_idempotency_and_stale(tmp_path: Path) -> None:
    (tmp_path / "nse_holidays.json").write_text(json.dumps(["2026-12-16"]), encoding="utf-8")
    (tmp_path / "docs" / "data" / "lists").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs" / "data" / "lists" / "fno_symbols.txt").write_text("SIEMENS\nBHEL\nMISSINGCO\n", encoding="utf-8")

    class _StubOIProvider(op.OIDataSource):
        def __init__(self) -> None:
            self.calls: List[str] = []

        def fetch_day_bundle(self, trade_date: dt.date) -> Dict[str, Any]:
            d_iso = trade_date.isoformat()
            self.calls.append(d_iso)
            if d_iso == "2026-12-18":
                return {"date": d_iso, "ok": False, "errors": ["udiff_missing"], "files_loaded": [], "contracts": []}
            lot = 250 if d_iso >= "2026-12-17" else 500
            contracts = [
                # Expiry day + near/next/far futures
                {"trad_dt": d_iso, "inst_type": "STF", "symbol": "SIEMENS", "expiry": "2026-12-29", "strike": 0.0, "opt_type": "", "open": 3800, "high": 3820, "low": 3790, "close": 3810, "prev_close": 3780, "underlying": 3805, "settlement": 3812, "oi": 100000, "chg_oi": 5000, "volume": 2000, "turnover": 1000.0, "lot_size": lot},
                {"trad_dt": d_iso, "inst_type": "STF", "symbol": "SIEMENS", "expiry": "2027-01-26", "strike": 0.0, "opt_type": "", "open": 3820, "high": 3835, "low": 3810, "close": 3830, "prev_close": 3800, "underlying": 3805, "settlement": 3831, "oi": 40000, "chg_oi": 8000, "volume": 500, "turnover": 300.0, "lot_size": lot},
                {"trad_dt": d_iso, "inst_type": "STO", "symbol": "SIEMENS", "expiry": "2026-12-29", "strike": 3800.0, "opt_type": "CE", "open": 90, "high": 105, "low": 85, "close": 100, "prev_close": 80, "underlying": 3805, "settlement": 101, "oi": 250000, "chg_oi": 15000, "volume": 900, "turnover": 200.0, "lot_size": lot},
                {"trad_dt": d_iso, "inst_type": "STF", "symbol": "BHEL", "expiry": "2026-12-29", "strike": 0.0, "opt_type": "", "open": 250, "high": 255, "low": 248, "close": 252, "prev_close": 250, "underlying": 251, "settlement": 252, "oi": 800000, "chg_oi": -10000, "volume": 3000, "turnover": 500.0, "lot_size": 1000},
            ]
            return {
                "date": d_iso,
                "ok": True,
                "files_loaded": ["udiff_fo", "mwpl", "ind_close", "secban"],
                "errors": [],
                "contracts": contracts,
                "mwpl": {"BHEL": {"mwpl": 1000000, "open_interest": 960000, "fut_eq_oi": 950000, "next_day_limit": 0, "mwpl_pct": 96.0}},
                "indices": {"India VIX": {"date": d_iso, "close": 14.16, "pct_chg": -2.85}},
                "ban_symbols": ["BHEL"],
            }

    prov = _StubOIProvider()
    # Holiday 2026-12-16 should be skipped; 2026-12-15 & 2026-12-17 ingested
    h1 = oe.update_oi_store(
        tmp_path,
        provider=prov,
        dates=[dt.date(2026, 12, 15), dt.date(2026, 12, 16), dt.date(2026, 12, 17)],
        now_ist=dt.datetime(2026, 12, 17, 20, 0, tzinfo=oe.IST),
    )
    assert h1["state"] == "FINAL"
    assert h1["latest_date"] == "2026-12-17"
    assert h1["history_days"] == 2
    assert h1["symbols_missing"] == ["MISSINGCO"]
    assert "2026-12-16" not in prov.calls

    # Verify lot-size change reflected and near/next futures labeled
    doc_15 = oe.read_normalized_day(tmp_path / "cache" / "oi" / "normalized" / "2026-12-15.json.gz")
    doc_17 = oe.read_normalized_day(tmp_path / "cache" / "oi" / "normalized" / "2026-12-17.json.gz")
    assert doc_15["symbols"]["SIEMENS"]["lot_size"] == 500
    assert doc_17["symbols"]["SIEMENS"]["lot_size"] == 250
    assert doc_17["symbols"]["SIEMENS"]["futures"][0]["tag"] == "near"
    assert doc_17["symbols"]["SIEMENS"]["futures"][1]["tag"] == "next"
    assert doc_17["symbols"]["BHEL"]["in_ban"] is True
    assert "3800" in doc_17["symbols"]["SIEMENS"]["options"]["2026-12-29"]

    # Idempotency: re-running same dates makes 0 provider calls
    prov.calls.clear()
    h2 = oe.update_oi_store(
        tmp_path,
        provider=prov,
        dates=[dt.date(2026, 12, 15), dt.date(2026, 12, 17)],
        now_ist=dt.datetime(2026, 12, 17, 20, 30, tzinfo=oe.IST),
    )
    assert prov.calls == []
    assert h2["ingested_this_run"] == []

    # Missing expected EOD (2026-12-18 after 19:30 IST) marks STALE while keeping last good 2026-12-17
    h3 = oe.update_oi_store(
        tmp_path,
        provider=prov,
        dates=[dt.date(2026, 12, 18)],
        now_ist=dt.datetime(2026, 12, 18, 20, 0, tzinfo=oe.IST),
    )
    assert h3["state"] == "STALE"
    assert h3["latest_date"] == "2026-12-17"
    assert "missing_expected_eod:2026-12-18" in h3["stale_reason"]


def test_slice2_oi_metrics_formulas_and_edge_cases() -> None:
    import oi_metrics as om

    # 1. All 4 buildup classes + minimum threshold 'No clear signal'
    assert om.classify_futures_buildup(1.2, 5.0) == ("long_buildup", "Long Buildup")
    assert om.classify_futures_buildup(-1.2, 5.0) == ("short_buildup", "Short Buildup")
    assert om.classify_futures_buildup(1.2, -5.0) == ("short_covering", "Short Covering")
    assert om.classify_futures_buildup(-1.2, -5.0) == ("long_unwinding", "Long Unwinding")
    assert om.classify_futures_buildup(0.10, 5.0) == ("no_signal", "No clear signal")
    assert om.classify_futures_buildup(1.5, 0.5) == ("no_signal", "No clear signal")
    assert om.classify_futures_buildup(None, 5.0) == ("no_signal", "No clear signal")

    # 2. Hand-calculated Max Pain & PCR
    # Strikes 100 (CE=10, PE=0), 110 (CE=10, PE=20), 120 (CE=0, PE=30)
    # Loss at K=100: 10*0 + 20*(110-100) + 30*(120-100) = 200 + 600 = 800
    # Loss at K=110: 10*(110-100) + 30*(120-110) = 100 + 300 = 400 (minimum)
    # Loss at K=120: 10*(120-100) + 10*(120-110) = 300 -> wait: K=120 CE loss = 10*20 + 10*10 = 300! So 120 wins (300 < 400).
    strikes = {
        "100": {"strike": 100.0, "CE": {"oi": 10, "chg_oi": 1, "volume": 5}, "PE": {"oi": 0, "chg_oi": 0, "volume": 0}},
        "110": {"strike": 110.0, "CE": {"oi": 10, "chg_oi": 2, "volume": 10}, "PE": {"oi": 20, "chg_oi": 4, "volume": 15}},
        "120": {"strike": 120.0, "CE": {"oi": 0, "chg_oi": 0, "volume": 0}, "PE": {"oi": 30, "chg_oi": 5, "volume": 25}},
    }
    assert om.compute_max_pain(strikes) == 120.0
    assert om.compute_max_pain({}) is None

    # 3. Full symbol OI metrics (near+next rollover, basis/carry, expiry day DTE=0, MWPL ban/near-ban)
    cur_rec = {
        "underlying_price": 1000.0,
        "lot_size": 500,
        "futures": [
            {"expiry": "2026-12-17", "open": 1002, "high": 1010, "low": 998, "close": 1005, "prev_close": 995, "settlement": 1005.0, "oi": 60000, "chg_oi": 5000, "volume": 1000, "turnover": 500.0},
            {"expiry": "2027-01-26", "open": 1012, "high": 1020, "low": 1008, "close": 1015, "prev_close": 1005, "settlement": 1015.0, "oi": 40000, "chg_oi": 5000, "volume": 400, "turnover": 200.0},
        ],
        "options": {"2026-12-17": strikes},
        "mwpl": {"mwpl_pct": 85.0},
        "in_ban": False,
    }
    prev_rec = {"underlying_price": 980.0}
    m = om.compute_symbol_oi_metrics("TESTCO", cur_rec, prev_rec, "2026-12-17", cycle_rollover_history=[35.0, 45.0])
    assert m["price_chg_pct"] == 2.04
    assert m["fut_oi"] == 100000
    assert m["fut_oi_chg_pct"] == 11.11  # 10000 / 90000 * 100
    assert m["buildup_code"] == "long_buildup"
    assert m["rollover_pct"] == 40.0
    assert m["typical_rollover_pct"] == 40.0
    assert m["dte"] == 0
    assert m["basis_pct"] == 0.5
    assert m["annualized_carry_pct"] is None  # 13d: hidden when DTE < 5
    assert m["near_ban"] is True
    assert m["options"]["pcr_oi"] == 2.5  # 50 / 20
    assert m["options"]["pcr_vol"] == 2.67  # 40 / 15
    assert m["options"]["max_call_strike_all"] == 100.0
    assert m["options"]["max_call_strike"] is None  # 13c: all strikes < spot 1000.0
    assert m["options"]["max_put_strike"] == 120.0

    # Zero Call OI edge case
    zero_ce = om.compute_options_summary({"2026-12-17": {"100": {"strike": 100.0, "CE": {"oi": 0, "volume": 0}, "PE": {"oi": 10, "volume": 5}}}}, "2026-12-17")
    assert zero_ce["pcr_oi"] is None and zero_ce["pcr_vol"] is None

    # 4. Participant DoD change
    dod = om.compute_participant_dod(
        {"participants": {"FII": {"fut_idx_net": -90000, "fut_stk_net": 700000, "opt_call_net": -160000, "opt_put_net": 280000}}},
        {"participants": {"FII": {"fut_idx_net": -100000, "fut_stk_net": 650000, "opt_call_net": -150000, "opt_put_net": 250000}}},
    )
    assert dod["FII"]["fut_idx_net_chg"] == 10000
    assert dod["FII"]["opt_call_net_chg"] == -10000


def test_slice3_publish_oi_json_gating_and_compact_schema(tmp_path: Path) -> None:
    import oi_export as oe

    (tmp_path / "nse_holidays.json").write_text("[]", encoding="utf-8")
    (tmp_path / "docs" / "data" / "sector").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs" / "data" / "sector" / "sector_map.json").write_text(
        json.dumps({"symbols": {"SIEMENS": {"sector": "Industrials"}}}),
        encoding="utf-8",
    )

    norm_dir = tmp_path / "cache" / "oi" / "normalized"
    oe.write_normalized_day(norm_dir, {
        "schema_v": 1,
        "date": "2026-12-17",
        "source": oe.OI_SOURCE_LABEL,
        "files_loaded": ["udiff_fo"],
        "indices": {"India VIX": {"close": 14.16, "pct_chg": -2.85}},
        "symbols": {
            "SIEMENS": {
                "underlying_price": 3800.0,
                "lot_size": 275,
                "futures": [{"expiry": "2026-12-29", "tag": "near", "open": 3805, "high": 3820, "low": 3790, "close": 3810, "prev_close": 3750, "settlement": 3812, "oi": 100000, "chg_oi": 10000, "volume": 2000, "turnover": 500.0}],
                "options": {"2026-12-29": {"3800": {"strike": 3800.0, "CE": {"oi": 50000, "chg_oi": 2000, "volume": 500, "close": 95.0}, "PE": {"oi": 60000, "chg_oi": 3000, "volume": 600, "close": 80.0}}}},
                "mwpl": {"mwpl_pct": 42.0},
                "in_ban": False,
            }
        },
    })
    health = {"generated_at_ist": "2026-12-17 20:00 IST", "latest_date": "2026-12-17", "state": "FINAL"}
    owner_dir = tmp_path / "owner_oi"

    # 1. Public flag OFF -> public gets stub only, no symbols/*.json; owner_dir gets full derived tree
    res_off = oe.publish_oi_json_files(tmp_path, health=health, public_enabled=False, owner_dir=owner_dir)
    assert res_off["public_oi_enabled"] is False
    pub_sum = json.loads((tmp_path / "docs" / "data" / "oi" / "summary.json").read_text(encoding="utf-8"))
    assert pub_sum["public_oi_enabled"] is False
    assert "rows" not in pub_sum
    assert not (tmp_path / "docs" / "data" / "oi" / "symbols").exists()
    assert (owner_dir / "symbols" / "SIEMENS.json").exists()

    # 2. Public flag ON -> docs/data/oi gets full derived summary, leaders, and per-symbol JSON
    res_on = oe.publish_oi_json_files(tmp_path, health=health, public_enabled=True)
    assert res_on["public_oi_enabled"] is True and res_on["rows"] == 1
    full_sum = json.loads((tmp_path / "docs" / "data" / "oi" / "summary.json").read_text(encoding="utf-8"))
    assert full_sum["public_oi_enabled"] is True
    assert full_sum["rows"][0]["sector"] == "Industrials"
    assert full_sum["rows"][0]["buildup_code"] == "long_buildup"
    sym_doc = json.loads((tmp_path / "docs" / "data" / "oi" / "symbols" / "SIEMENS.json").read_text(encoding="utf-8"))
    assert len(sym_doc["oi_history"]) == 1
    assert sym_doc["option_chain"]["strikes"][0]["strike"] == 3800.0


def test_slice8_strike_activity_walls_and_multi_expiry() -> None:
    import oi_metrics as om

    # 1. All 4 strike activity classes + No clear signal + zero prev_close/prev_oi edge cases
    assert om.classify_option_strike_activity(110.0, 100.0, 55000, 5000)[:2] == ("fresh_buying", "Fresh Buying")
    assert om.classify_option_strike_activity(90.0, 100.0, 55000, 5000)[:2] == ("fresh_writing", "Fresh Writing")
    assert om.classify_option_strike_activity(110.0, 100.0, 45000, -5000)[:2] == ("short_covering", "Short Covering")
    assert om.classify_option_strike_activity(90.0, 100.0, 45000, -5000)[:2] == ("long_unwinding", "Long Unwinding")
    assert om.classify_option_strike_activity(100.5, 100.0, 55000, 5000)[:2] == ("no_signal", "No clear signal")
    assert om.classify_option_strike_activity(100.0, 0.0, 55000, 5000)[:2] == ("no_signal", "No clear signal")
    assert om.classify_option_strike_activity(110.0, 100.0, 5000, 5000)[:2] == ("no_signal", "No clear signal")

    # 2. Top 3 OI walls
    strikes_map = {
        "3700": {"strike": 3700.0, "CE": {"oi": 10000}, "PE": {"oi": 90000}},
        "3800": {"strike": 3800.0, "CE": {"oi": 40000}, "PE": {"oi": 60000}},
        "3900": {"strike": 3900.0, "CE": {"oi": 80000}, "PE": {"oi": 30000}},
        "4000": {"strike": 4000.0, "CE": {"oi": 50000}, "PE": {"oi": 5000}},
    }
    walls = om.top_oi_walls(strikes_map, top_n=3)
    assert [x["strike"] for x in walls["top_calls"]] == [3900.0, 4000.0, 3800.0]
    assert [x["strike"] for x in walls["top_puts"]] == [3700.0, 3800.0, 3900.0]


def test_slice9_unusual_activity_streaks_and_divergence() -> None:
    import oi_metrics as om

    # Short history (<5d) -> 20D ratio & 60D pct are None
    short_h = [
        {"fut_oi": 100000, "buildup_code": "long_buildup", "buildup_label": "Long Buildup", "price_chg_pct": 1.0, "oi_chg_pct": 3.0},
        {"fut_oi": 110000, "buildup_code": "long_buildup", "buildup_label": "Long Buildup", "price_chg_pct": 1.2, "oi_chg_pct": 4.0},
    ]
    res_short = om.compute_unusual_activity(short_h)
    assert res_short["sample_size"] == 2
    assert res_short["oi_20d_ratio"] is None and res_short["oi_60d_pct"] is None
    assert res_short["streak_days"] == 2 and res_short["streak_label"] == "Long Buildup"
    assert "divergence" not in res_short

    # 22-day history with 3d Short Covering streak + OI spike
    long_h = [
        {"fut_oi": 100000, "buildup_code": "no_signal", "buildup_label": "No clear signal", "price_chg_pct": 0.1, "oi_chg_pct": 0.2}
        for _ in range(19)
    ] + [
        {"fut_oi": 150000, "buildup_code": "short_covering", "buildup_label": "Short Covering", "price_chg_pct": 1.1, "oi_chg_pct": -2.0},
        {"fut_oi": 155000, "buildup_code": "short_covering", "buildup_label": "Short Covering", "price_chg_pct": 0.9, "oi_chg_pct": -1.5},
        {"fut_oi": 160000, "buildup_code": "short_covering", "buildup_label": "Short Covering", "price_chg_pct": 1.4, "oi_chg_pct": -3.0},
    ]
    res_long = om.compute_unusual_activity(long_h)
    assert res_long["sample_size"] == 22
    assert res_long["oi_20d_ratio"] > 1.4
    assert res_long["oi_60d_pct"] == 100.0
    assert res_long["streak_days"] == 3
    assert "divergence" not in res_long

    # Slice 10: contract_value = lot_size * underlying_price
    m = om.compute_symbol_oi_metrics(
        "SIEMENS",
        {"underlying_price": 3850.0, "lot_size": 275, "futures": [], "options": {}},
        None,
        "2026-12-17",
    )
    assert m["contract_value"] == 1058750.0


def test_slice5_signals_log_oi_columns(tmp_path):
    """Slice 5: signals_log.csv records oi_buildup_code/label and stays backward-compatible."""
    import csv
    from datetime import datetime
    from types import SimpleNamespace
    from screener import CONFIG, SIGNALS_LOG_FIELDS, append_signals_log

    csv_path = tmp_path / "signals_log.csv"
    # Pre-existing legacy CSV without oi_buildup_code/label columns
    with csv_path.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["timestamp", "timeframe", "symbol", "close", "confirmed"])
        w.writerow(["2026-12-16 15:30:00", "1d", "ABB", "5000.00", "True"])

    ev = SimpleNamespace(
        symbol="SIEMENS",
        timeframe="1d",
        timestamp=datetime(2026, 12, 17, 15, 30),
        close=3850.0,
        status="confirmed",
        is_forming=False,
        is_new=True,
        passed_required=True,
    )
    append_signals_log(
        csv_path,
        evals=[ev],
        recorded_keys=set(),
        scan_ts=datetime(2026, 12, 17, 15, 30),
        cfg=CONFIG,
        all_evals=[ev],
        market_context={"oi_map": {"SIEMENS": {"buildup_code": "long_buildup", "buildup_label": "Long Buildup"}}},
    )

    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 2
    assert set(SIGNALS_LOG_FIELDS).issubset(set(rows[0].keys()))
    assert rows[0]["symbol"] == "ABB" and rows[0]["oi_buildup_code"] == ""
    assert rows[1]["symbol"] == "SIEMENS"
    assert rows[1]["oi_buildup_code"] == "long_buildup"
    assert rows[1]["oi_buildup_label"] == "Long Buildup"


def test_slice6_iv_greeks_put_call_parity_and_guards():
    """Slice 6: Black-Scholes-Merton worked example, put-call parity, IV Rank, and n/a guards."""
    import math
    import oi_metrics as om

    S, K, dte, r, sigma = 24000.0, 24000.0, 30, 0.06, 0.18
    T = dte / 365.0
    ce = om.bs_price_and_greeks(S, K, T, r, sigma, "CE")
    pe = om.bs_price_and_greeks(S, K, T, r, sigma, "PE")
    assert ce is not None and pe is not None

    # Put-Call Parity: C - P = S - K * exp(-rT) (with q=0)
    lhs = ce["price"] - pe["price"]
    rhs = S - K * math.exp(-r * T)
    assert abs(lhs - rhs) < 1e-6

    # Greek signs & Delta put-call relation (Delta_C - Delta_P == 1 when q=0)
    assert 0.5 < ce["delta"] < 0.65
    assert -0.5 < pe["delta"] < -0.35
    assert abs((ce["delta"] - pe["delta"]) - 1.0) < 1e-6
    assert ce["gamma"] > 0 and ce["vega"] > 0 and ce["theta"] < 0

    # IV round-trip from theoretical settlement price
    iv_ce = om.implied_volatility(ce["price"], S, K, T, r, "CE")
    iv_pe = om.implied_volatility(pe["price"], S, K, T, r, "PE")
    assert iv_ce is not None and abs(iv_ce - sigma) < 1e-4
    assert iv_pe is not None and abs(iv_pe - sigma) < 1e-4

    # Edge-case guards -> None ("n/a")
    # 1. Expiry day (dte == 0)
    g_exp = om.compute_strike_iv_greeks(
        S, K, 0, {"oi": 1000, "volume": 500, "settlement": ce["price"]}, None
    )
    assert g_exp["ce_iv"] is None and g_exp["ce_delta"] is None

    # 2. Deep ITM / OTM (|ln(S/K)| > 0.35)
    assert om.implied_volatility(10.0, 24000.0, 12000.0, T, r, "PE") is None

    # 3. Zero OI and zero volume
    g_zero = om.compute_strike_iv_greeks(
        S, K, dte, {"oi": 0, "volume": 0, "settlement": ce["price"]}, None
    )
    assert g_zero["ce_iv"] is None

    # 4. Below-intrinsic quote
    assert om.implied_volatility(50.0, 24000.0, 23000.0, T, r, "CE") is None

    # IV Rank & Percentile: < 10 sessions -> None; >= 10 sessions -> exact rank/pct
    short_iv = om.compute_iv_rank_percentile([15.0, 18.0, 20.0])
    assert short_iv["iv_rank"] is None and short_iv["iv_pct"] is None and short_iv["iv_sample_size"] == 3

    hist_iv = [10.0, 12.0, 14.0, 16.0, 18.0, 20.0, 22.0, 24.0, 26.0, 20.0]
    ok_iv = om.compute_iv_rank_percentile(hist_iv)
    # min=10, max=26, cur=20 -> (20-10)/(26-10)*100 = 62.5; 7 of 10 <= 20 -> 70.0%
    assert ok_iv["iv_rank"] == 62.5
    assert ok_iv["iv_pct"] == 70.0
    assert ok_iv["iv_sample_size"] == 10


def test_slice12_research_report():
    """Slice 12: Exploratory research report computes 1d/3d/5d abs & rel returns, CIs, and splits."""
    import datetime as dt
    import oi_research as oir

    docs = []
    start = dt.date(2026, 11, 2)
    for idx in range(14):
        d_str = (start + dt.timedelta(days=idx)).isoformat()
        px_a = 100.0 + idx * 1.0
        px_b = 200.0 - idx * 0.5
        oi_a = 100000 + idx * 5000 + (80000 if idx == 7 else 0)
        oi_b = 100000 + idx * 3000
        docs.append({
            "date": d_str,
            "symbols": {
                "SYM_A": {
                    "underlying_price": px_a,
                    "lot_size": 100,
                    "futures": [
                        {"expiry": "2026-11-16", "oi": int(oi_a * 0.25), "chg_oi": 5000, "volume": 1000, "turnover": 6e8, "settlement": px_a},
                        {"expiry": "2026-12-31", "oi": int(oi_a * 0.75), "chg_oi": 1000, "volume": 500, "turnover": 2e8, "settlement": px_a + 1.0},
                    ],
                    "options": {},
                },
                "SYM_B": {
                    "underlying_price": px_b,
                    "lot_size": 100,
                    "futures": [
                        {"expiry": "2026-11-16", "oi": int(oi_b * 0.8), "chg_oi": 3000, "volume": 1000, "turnover": 6e8, "settlement": px_b},
                        {"expiry": "2026-12-31", "oi": int(oi_b * 0.2), "chg_oi": 500, "volume": 500, "turnover": 2e8, "settlement": px_b + 1.0},
                    ],
                    "options": {},
                },
            },
        })

    rep = oir.build_oi_research_report(docs)
    assert rep["days_loaded"] == 14
    assert "overlap" in rep["warning"].lower()
    lb = rep["by_buildup"]["long_buildup"]["horizons"]
    assert lb["1d"]["n"] >= 6
    assert lb["1d"]["mean_abs_pct"] > 0
    assert lb["1d"]["mean_rel_pct"] > 0
    assert lb["3d"]["ci95_abs_pct"] is not None
    assert lb["5d"]["earlier"]["n"] >= 1 and lb["5d"]["later"]["n"] >= 1

    spike = rep["by_oi_spike"]["spike_ge_1_5x"]["horizons"]["1d"]
    assert spike["n"] == 1

    roll = rep["by_rollover"]["rollover_ge_70pct_near_exp"]["horizons"]["1d"]
    assert roll["n"] >= 1

    md = oir.format_research_markdown(rep)
    assert "Futures Buildup Classes" in md
    assert "WARNING" in md


def test_slice7_oi_private_telegram_digest(tmp_path, monkeypatch):
    """Slice 7: EOD OI digest formats cleanly and sends strictly to TELEGRAM_ADMIN_CHAT_ID."""
    import oi_export as oe

    summary_doc = {
        "asof_date": "2026-12-17",
        "state": "FINAL",
        "counts_by_buildup": {"long_buildup": 1, "short_buildup": 1, "short_covering": 0, "long_unwinding": 0},
        "ban_symbols": ["SAIL"],
        "rows": [
            {"symbol": "SIEMENS", "liquid": True, "buildup_code": "long_buildup", "price_chg_pct": 2.4, "fut_oi_chg_pct": 6.1},
            {"symbol": "BHEL", "liquid": True, "buildup_code": "short_buildup", "price_chg_pct": -1.5, "fut_oi_chg_pct": 4.2},
        ],
    }
    leaders_doc = {"oi_gainers": [summary_doc["rows"][0]]}
    txt = oe.format_oi_telegram_digest(summary_doc, leaders_doc)
    assert "2026-12-17" in txt
    assert "SIEMENS" in txt and "BHEL" in txt and "SAIL" in txt
    assert "not investment advice" in txt.lower()

    sent_calls = []

    class _Resp:
        status_code = 200

    def _fake_post(url, json=None, timeout=None):
        sent_calls.append((url, json))
        return _Resp()

    (tmp_path / "docs" / "data").mkdir(parents=True)
    # Must NOT fall back to public TELEGRAM_CHAT_ID when TELEGRAM_ADMIN_CHAT_ID is missing
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "tok123")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "public_chan_999")
    monkeypatch.delenv("TELEGRAM_ADMIN_CHAT_ID", raising=False)
    assert oe.send_oi_private_digest(tmp_path, summary_doc, leaders_doc, post_fn=_fake_post) is False
    assert sent_calls == []

    # With TELEGRAM_ADMIN_CHAT_ID set, sends ONLY to private admin chat
    monkeypatch.setenv("TELEGRAM_ADMIN_CHAT_ID", "priv_admin_111")
    assert oe.send_oi_private_digest(tmp_path, summary_doc, leaders_doc, post_fn=_fake_post) is True
    assert len(sent_calls) == 1
    assert sent_calls[0][1]["chat_id"] == "priv_admin_111"


def test_slice13a_ban_list_date_match(tmp_path, monkeypatch):
    """13a: Ban list is only attached when its parsed date equals the trade date."""
    import datetime as dt
    import io, zipfile
    import oi_provider as op

    prov = op.NSEArchiveOIProvider(tmp_path / "raw", min_interval_s=0.0)
    trade_dt = dt.date(2026, 12, 10)
    udiff_csv = (
        "TradDt,FinInstrmTp,TckrSymb,XpryDt,StrkPric,OptnTp,OpnPric,HghPric,LwPric,ClsPric,"
        "LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,NewBrdLotQty\n"
        "2026-12-10,STF,RELIANCE,2026-12-29,0,,1250,1260,1240,1255,1255,1245,1246,1255,100000,5000,1000,100000000,500\n"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("fo.csv", udiff_csv)
    udiff_zip = buf.getvalue()
    # Stale/today's ban CSV dated 2026-12-18 when requesting 2026-12-10
    stale_ban_csv = b"Securities in Ban For Trade Date 18-DEC-2026:\n1,SAIL\n"

    def _fake_get(url):
        if "BhavCopy" in url:
            return udiff_zip
        if "fo_secban.csv" in url:
            return stale_ban_csv
        return None

    monkeypatch.setattr(prov, "_polite_get", _fake_get)
    bundle = prov.fetch_day_bundle(trade_dt)
    assert bundle["ban_symbols"] == []
    assert "ban_unavailable" in bundle.get("errors", [])
    assert "secban" not in bundle.get("files_loaded", [])


def test_slice13b_post_expiry_total_futures_oi():
    """13b: Buildup uses total futures OI across all expiries vs prev total OI + post_expiry flag."""
    import oi_metrics as om

    prev_rec = {
        "underlying_price": 100.0,
        "lot_size": 100,
        "futures": [
            {"expiry": "2026-11-26", "oi": 100000, "chg_oi": 0, "volume": 5000, "turnover": 6e8, "settlement": 100.0},
            {"expiry": "2026-12-29", "oi": 80000, "chg_oi": 0, "volume": 3000, "turnover": 4e8, "settlement": 101.0},
        ],
        "options": {},
    }
    # Next day after expiry: 2026-11-26 expired, 2026-12-29 is now near, 2027-01-28 is new far.
    # Total OI went 180000 -> 185000 (+2.78%), even though individual chg_oi sum is misleading.
    cur_rec = {
        "underlying_price": 102.0,
        "lot_size": 100,
        "futures": [
            {"expiry": "2026-12-29", "oi": 120000, "chg_oi": 40000, "volume": 6000, "turnover": 7e8, "settlement": 102.5},
            {"expiry": "2027-01-28", "oi": 65000, "chg_oi": 65000, "volume": 2000, "turnover": 2e8, "settlement": 103.5},
        ],
        "options": {},
    }
    m = om.compute_symbol_oi_metrics("TEST", cur_rec, prev_rec, "2026-11-27")
    assert m["post_expiry"] is True
    assert m["fut_oi"] == 185000
    assert m["fut_chg_oi"] == 5000
    assert m["fut_oi_chg_pct"] == round((5000 / 180000) * 100.0, 2)


def test_slice13c_support_resistance_otm_split():
    """13c: Resistance is highest Call OI >= spot; Support is highest Put OI <= spot."""
    import oi_metrics as om

    strikes_map = {
        "1200": {"strike": 1200.0, "CE": {"oi": 500, "volume": 100, "chg_oi": 0}, "PE": {"oi": 4000, "volume": 500, "chg_oi": 100}},
        "1250": {"strike": 1250.0, "CE": {"oi": 6000, "volume": 800, "chg_oi": 200}, "PE": {"oi": 3000, "volume": 400, "chg_oi": 50}},
        "1300": {"strike": 1300.0, "CE": {"oi": 9000, "volume": 900, "chg_oi": 300}, "PE": {"oi": 500, "volume": 100, "chg_oi": 0}},
        "1400": {"strike": 1400.0, "CE": {"oi": 2000, "volume": 200, "chg_oi": 0}, "PE": {"oi": 99999, "volume": 100, "chg_oi": 0}},
    }
    opt = om.compute_options_summary({"2026-12-29": strikes_map}, "2026-12-18", spot=1246.0)
    assert opt["max_call_strike"] == 1300.0
    assert opt["max_put_strike"] == 1200.0
    assert opt["max_put_strike_all"] == 1400.0
    walls = om.top_oi_walls(strikes_map, top_n=2, spot=1246.0)
    assert walls["top_calls"][0]["strike"] == 1300.0
    assert walls["top_puts"][0]["strike"] == 1200.0


def test_slice13d_annualized_carry_min_dte():
    """13d: Annualized carry is None (n/a) when DTE < 5 days."""
    import oi_metrics as om

    cur_rec = {
        "underlying_price": 1000.0,
        "lot_size": 100,
        "futures": [{"expiry": "2026-12-20", "oi": 100000, "chg_oi": 1000, "volume": 5000, "turnover": 6e8, "settlement": 1005.0}],
        "options": {},
    }
    m = om.compute_symbol_oi_metrics("TEST", cur_rec, None, "2026-12-18")
    assert m["dte"] == 2
    assert m["basis_pct"] == 0.5
    assert m["annualized_carry_pct"] is None


def test_slice13e_liquidity_turnover_threshold():
    """13e: Thin contract with turnover below configured minimum is marked not liquid."""
    import oi_metrics as om

    thin_rec = {
        "underlying_price": 100.0,
        "lot_size": 100,
        "futures": [{"expiry": "2026-12-29", "oi": 5000, "chg_oi": 100, "volume": 10, "turnover": 1e6, "settlement": 100.5}],
        "options": {},
    }
    m = om.compute_symbol_oi_metrics("THIN", thin_rec, None, "2026-12-18")
    assert m["liquid"] is False


def test_slice13f_index_excluded_from_stock_leaderboards(tmp_path):
    """13f: Index underlyings tagged as 'index' and excluded from stock OI leaderboards."""
    import oi_export as oe

    base = tmp_path
    norm_dir = base / "cache" / "oi" / "normalized"
    norm_dir.mkdir(parents=True)
    doc = {
        "date": "2026-12-18",
        "files_loaded": ["udiff_fo"],
        "symbols": {
            "NIFTY": {"underlying_price": 25000.0, "lot_size": 75, "futures": [{"expiry": "2026-12-29", "oi": 500000, "chg_oi": 90000, "volume": 50000, "turnover": 5e10, "settlement": 25050.0}], "options": {}},
            "RELIANCE": {"underlying_price": 1250.0, "lot_size": 500, "futures": [{"expiry": "2026-12-29", "oi": 200000, "chg_oi": 20000, "volume": 20000, "turnover": 2e9, "settlement": 1255.0}], "options": {}},
        },
        "indices": {},
    }
    oe.write_normalized_day(norm_dir, doc)
    oe.publish_oi_json_files(base, {"latest_date": "2026-12-18", "state": "FINAL", "generated_at_ist": "2026-12-18 18:00 IST"}, public_enabled=True)
    import json
    ldr = json.loads((base / "docs" / "data" / "oi" / "leaders.json").read_text(encoding="utf-8"))
    assert all(r["symbol"] != "NIFTY" for r in ldr["oi_gainers"])
    assert any(r["symbol"] == "RELIANCE" for r in ldr["oi_gainers"])
    sum_doc = json.loads((base / "docs" / "data" / "oi" / "summary.json").read_text(encoding="utf-8"))
    by_sym = {r["symbol"]: r for r in sum_doc["rows"]}
    assert by_sym["NIFTY"]["asset_type"] == "index"
    assert by_sym["RELIANCE"]["asset_type"] == "stock"


def test_slice13h_i_spike_excludes_today_and_no_divergence():
    """13h & 13i: 20D OI spike excludes today; misleading divergence field removed."""
    import oi_metrics as om

    hist = [{"fut_oi": 100000, "buildup_code": "no_signal", "buildup_label": "No clear signal"} for _ in range(20)] + [
        {"fut_oi": 150000, "buildup_code": "short_covering", "buildup_label": "Short Covering"},
        {"fut_oi": 150000, "buildup_code": "short_covering", "buildup_label": "Short Covering"},
    ]
    res = om.compute_unusual_activity(hist)
    # Prior 20 sessions mean = (19*100000 + 1*150000)/20 = 102500 -> ratio = 150000/102500 = 1.46
    assert res["oi_20d_ratio"] == round(150000 / 102500, 2)
    assert "divergence" not in res


def test_slice13j_research_date_level_ci():
    """13j: Research CIs are computed across dates (n_dates), not inflated stock-days."""
    import datetime as dt
    import oi_research as oir

    docs = []
    start = dt.date(2026, 11, 2)
    for idx in range(6):
        d_str = (start + dt.timedelta(days=idx)).isoformat()
        px_a = 100.0 + idx * 1.0
        docs.append({
            "date": d_str,
            "symbols": {
                f"SYM_{j}": {
                    "underlying_price": px_a,
                    "lot_size": 100,
                    "futures": [{"expiry": "2026-12-29", "oi": 100000 + idx * 5000, "chg_oi": 5000, "volume": 5000, "turnover": 6e8, "settlement": px_a}],
                    "options": {},
                }
                for j in range(10)
            },
        })
    rep = oir.build_oi_research_report(docs)
    lb_1d = rep["by_buildup"]["long_buildup"]["horizons"]["1d"]
    assert "n_dates" in lb_1d
    assert lb_1d["n_dates"] <= 6
    assert lb_1d["insufficient_history"] is True


def test_slice13k_l_m_assumptions_ua_and_strike_floor():
    """13k/l/m: Dated risk-free config, honest UA, and strike activity volume/OI floor."""
    import oi_metrics as om
    import oi_provider as op

    assert isinstance(om.RISK_FREE_RATE_CFG, dict)
    assert "last_verified" in om.RISK_FREE_RATE_CFG and "source_url" in om.RISK_FREE_RATE_CFG
    assert "Q4 2026" not in str(om.MODEL_ASSUMPTIONS)

    assert "Mozilla" not in op.NSE_ARCHIVE_HEADERS["User-Agent"]
    assert "TradeMatrix" in op.NSE_ARCHIVE_HEADERS["User-Agent"]

    # Thin strike (oi=10, vol=0) must return no_signal even with big % move
    code, lbl, _, _ = om.classify_option_strike_activity(12.0, 10.0, oi=10, chg_oi=5, volume=0)
    assert code == "no_signal" and lbl == "No clear signal"


def test_black76_forward_iv_round_trip():
    """Black-76 mode uses near-month futures forward (q=r) for consistent CE/PE IV."""
    import oi_metrics as om

    F, K, dte, r, sigma = 25820.0, 25800.0, 11, 0.06, 0.14
    T = dte / 365.0
    ce = om.bs_price_and_greeks(F, K, T, r, sigma, "CE", div_yield=r)
    pe = om.bs_price_and_greeks(F, K, T, r, sigma, "PE", div_yield=r)
    res = om.compute_strike_iv_greeks(
        spot=25730.0,
        strike=K,
        dte=dte,
        ce_rec={"oi": 1000, "volume": 100, "settlement": ce["price"]},
        pe_rec={"oi": 1000, "volume": 100, "settlement": pe["price"]},
        rate=r,
        forward=F,
    )
    assert res["ce_iv"] == res["pe_iv"] == 14.0











