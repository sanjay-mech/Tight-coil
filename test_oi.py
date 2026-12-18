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
