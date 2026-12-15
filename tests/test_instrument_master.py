import datetime as dt
import json
from pathlib import Path

import instrument_master as im


def test_mapping_and_normalization_across_brokers():
    angel_rows = [
        {"exch_seg": "NSE", "symbol": "RELIANCE-EQ", "token": "2885", "lotsize": "1", "isin": "INE002A01018"},
        {"exch_seg": "NSE", "symbol": "ZOMATO-EQ", "token": "5097", "lotsize": "1"},
        {"exch_seg": "NSE", "symbol": "TEST-BE", "token": "9999", "lotsize": "1"},  # non-EQ skipped
    ]
    kotak_rows = [
        {"pExchSeg": "nse_cm", "pTrdSymbol": "RELIANCE-EQ", "pSymbol": "2885", "lLotSize": "1"},
        {"pExchSeg": "nse_cm", "pTrdSymbol": "TCS-EQ", "pSymbol": "11536", "lLotSize": "1"},
    ]
    changes = {"ZOMATO": "ETERNAL"}
    recs = im.parse_angelone_scrip_master(angel_rows, symbol_changes=changes)
    im.merge_kotak_scrip_master(recs, kotak_rows, symbol_changes=changes)

    assert "RELIANCE" in recs
    assert recs["RELIANCE"].broker_tokens == {"angelone": "2885", "kotak_neo": "2885"}
    assert "ETERNAL" in recs  # ZOMATO normalized via symbol_changes
    assert "ZOMATO" not in recs
    assert "TEST" not in recs
    assert recs["TCS"].broker_tokens == {"kotak_neo": "11536"}  # angelone token never guessed
    assert im.normalize_symbol("reliance.ns") == "RELIANCE"
    assert im.normalize_symbol("zomato-eq", symbol_changes=changes) == "ETERNAL"


def test_stale_file_detection():
    now = dt.datetime(2026, 12, 14, 10, 0, tzinfo=im.UTC)
    fresh = {"generated_at_utc": "2026-12-14T04:00:00Z"}
    old = {"generated_at_utc": "2026-12-12T04:00:00Z"}
    assert im.is_master_stale(fresh, now_utc=now, max_age_hours=24) is False
    assert im.is_master_stale(old, now_utc=now, max_age_hours=24) is True
    assert im.is_master_stale({}, now_utc=now, max_age_hours=24) is True


def test_safe_refresh_keeps_last_good_and_rollback(tmp_path):
    target = tmp_path / "instrument_master.json"

    def build_v1():
        return {
            "generated_at_utc": "2026-12-14T03:30:00Z",
            "instruments": {
                f"SYM{i}": im.InstrumentRecord(
                    canonical_symbol=f"SYM{i}",
                    broker_tokens={"angelone": str(1000 + i)},
                ).to_dict()
                for i in range(60)
            },
        }

    r1 = im.safe_refresh_instrument_master(target, build_v1, min_symbols=50)
    assert r1["refreshed"] is True and r1["count"] == 60

    # Invalid refresh (too few symbols) must fail and preserve v1
    r_bad = im.safe_refresh_instrument_master(
        target,
        lambda: {"generated_at_utc": "2026-12-14T04:00:00Z", "instruments": {"SYM0": {"broker_tokens": {"angelone": "1"}}}},
        min_symbols=50,
    )
    assert r_bad["refreshed"] is False and r_bad["kept_last_good"] is True
    assert len(json.loads(target.read_text(encoding="utf-8"))["instruments"]) == 60

    # Valid v2 refresh creates backup v1 and updates target
    def build_v2():
        p = build_v1()
        p["generated_at_utc"] = "2026-12-14T05:00:00Z"
        p["instruments"]["EXTRA"] = im.InstrumentRecord("EXTRA", broker_tokens={"angelone": "9999"}).to_dict()
        return p

    r2 = im.safe_refresh_instrument_master(target, build_v2, min_symbols=50)
    assert r2["refreshed"] is True and r2["count"] == 61 and r2["backup_created"] is True
    assert "EXTRA" in json.loads(target.read_text(encoding="utf-8"))["instruments"]

    # Rollback restores v1 (60 symbols)
    assert im.rollback_instrument_master(target) is True
    assert len(json.loads(target.read_text(encoding="utf-8"))["instruments"]) == 60


def test_live_universe_mapping_and_unsubscribable_reporting(tmp_path: Path):
    lists_dir = tmp_path / "docs" / "data" / "lists"
    lists_dir.mkdir(parents=True)
    fno = [f"FNO{i}" for i in range(220)]
    ipo = [f"IPO{i}" for i in range(380)]
    liq = fno[:100] + [f"LIQ{i}" for i in range(1700)]
    (lists_dir / "fno_symbols.txt").write_text("\n".join(fno), encoding="utf-8")
    (lists_dir / "young_ipo_symbols.txt").write_text("\n".join(ipo), encoding="utf-8")
    (lists_dir / "liquid_mcap_300_symbols.txt").write_text("\n".join(liq), encoding="utf-8")

    uni = im.resolve_live_universe(tmp_path)
    assert uni["filter_coverage"]["F&O"]["realtime_covered"] is True
    assert uni["filter_coverage"]["YoungIPO"]["realtime_covered"] is True
    assert uni["filter_coverage"]["ALL"]["realtime_covered"] is False
    assert uni["live_count"] == 600
    assert uni["scheduled_only_count"] == 1700

    master = {
        "generated_at_utc": "2026-12-14T03:30:00Z",
        "instruments": {
            "RELIANCE": im.InstrumentRecord("RELIANCE", broker_tokens={"kotak_neo": "2885"}).to_dict(),
            "TCS": im.InstrumentRecord("TCS", broker_tokens={"angelone": "11536"}).to_dict(),
            "OLD_FUT": im.InstrumentRecord(
                "OLD_FUT", exchange="NFO", instrument_type="FUT", expiry="2026-11-26", broker_tokens={"kotak_neo": "777"}
            ).to_dict(),
        },
    }
    plan = im.plan_broker_subscriptions(
        ["RELIANCE", "TCS", "OLD_FUT", "UNKNOWN_SYM"],
        master_payload=master,
        broker_name="kotak_neo",
        asof_date=dt.date(2026, 12, 14),
    )
    assert [x["symbol"] for x in plan["subscribable"]] == ["RELIANCE"]
    assert plan["unsubscribable"] == [
        {"symbol": "TCS", "reason": "missing_kotak_neo_token"},
        {"symbol": "OLD_FUT", "reason": "expired"},
        {"symbol": "UNKNOWN_SYM", "reason": "not_in_master"},
    ]
