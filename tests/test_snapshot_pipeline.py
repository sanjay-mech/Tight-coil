import datetime as dt
import json
from pathlib import Path

import pandas as pd

import export_site
import snapshot_pipeline as sp


def _make_summary_payload(ts_bar: str = "2026-12-14 10:00", gen_utc: str = "2026-12-14T04:40:00Z"):
    return {
        "generated_at_ist": "2026-12-14 10:10 IST",
        "generated_at_utc": gen_utc,
        "generated_iso": "2026-12-14T10:10:00+05:30",
        "scan_status": "ok",
        "last_ok": gen_utc,
        "is_holiday": False,
        "timeframes": ["1w", "1d", "1h", "15m"],
        "universe_counts": {"F&O": 218, "YoungIPO": 395, "AllNSE": 2615, "TotalUnique": 2615},
        "evaluated_count": 600,
        "skipped_count": 13,
        "early_entries": [],
        "rules": {"tight_coil": "box"},
        "results": {
            "1d": {
                "breakouts": [{"symbol": "RELIANCE", "timestamp": ts_bar, "close": 1300.0, "passed_required": True}],
                "watchlist": [{"symbol": "TCS", "timestamp": ts_bar, "close": 4100.0, "passed_required": False}],
                "near_misses": [],
            }
        },
        "recent_signals": [],
    }


def test_default_flags_are_off():
    root_cfg = sp.load_snapshot_config(Path("snapshot_config.json"))
    docs_cfg = json.loads(Path("docs/data/snapshot_config.json").read_text(encoding="utf-8"))
    assert root_cfg["PUBLIC_DELAYED_ENABLED"] is False
    assert docs_cfg["PUBLIC_DELAYED_ENABLED"] is False


def test_snapshot_generation_and_etag(tmp_path):
    payload = _make_summary_payload()
    cfg = sp.load_snapshot_config(Path("snapshot_config.json"))
    written = sp.write_snapshot_files(
        tmp_path,
        payload,
        tier_name="tier_1a",
        cfg=cfg,
        now_utc=dt.datetime(2026, 12, 14, 4, 40, tzinfo=dt.timezone.utc),
    )
    snap_sum = json.loads(written["snapshot_summary"].read_text(encoding="utf-8"))
    snap_prio = json.loads(written["snapshot_priority"].read_text(encoding="utf-8"))

    assert snap_sum["status"] == "DELAYED"
    assert snap_prio["status"] == "DELAYED"
    assert snap_sum["status"] != "LIVE"
    assert snap_prio["data_as_of_utc"] == "2026-12-14T04:30:00Z"
    assert snap_prio["etag"].startswith('"') and len(snap_prio["version"]) == 24
    assert snap_sum["priority_etag"] == snap_prio["etag"]
    assert snap_prio["results"]["1d"]["breakouts"][0]["symbol"] == "RELIANCE"

    # Same payload produces identical ETag; changed payload produces different ETag
    _, snap_prio_same = sp.build_snapshot_payloads(payload, "tier_1a", cfg=cfg)
    assert snap_prio_same["etag"] == snap_prio["etag"]
    payload2 = _make_summary_payload()
    payload2["results"]["1d"]["breakouts"][0]["close"] = 1305.0
    _, snap_prio_diff = sp.build_snapshot_payloads(payload2, "tier_1a", cfg=cfg)
    assert snap_prio_diff["etag"] != snap_prio["etag"]


def test_server_delay_enforcement_and_flag_off(tmp_path):
    payload = _make_summary_payload(ts_bar="2026-12-14 10:00", gen_utc="2026-12-14T04:31:00Z")
    cfg = sp.load_snapshot_config(Path("snapshot_config.json"))
    sp.write_snapshot_files(tmp_path, payload, tier_name="tier_1a", cfg=cfg)
    meta = json.loads((tmp_path / "snapshot_summary.json").read_text(encoding="utf-8"))

    # At 04:33:00Z (180s after 04:30:00Z), delay_seconds=360 must block public publish
    ok_early, reason_early = sp.can_publish_to_public(
        meta,
        now_utc=dt.datetime(2026, 12, 14, 4, 33, 0, tzinfo=dt.timezone.utc),
        delay_seconds=360,
    )
    assert ok_early is False
    assert reason_early.startswith("too_fresh:")

    # At 04:36:05Z (365s after 04:30:00Z), delay_seconds=360 allows public publish
    ok_ready, reason_ready = sp.can_publish_to_public(
        meta,
        now_utc=dt.datetime(2026, 12, 14, 4, 36, 5, tzinfo=dt.timezone.utc),
        delay_seconds=360,
    )
    assert ok_ready is True
    assert reason_ready == "ok"

    # Flag OFF must never upload
    called = []
    res_off = sp.publish_snapshots_to_r2(
        tmp_path,
        cfg={**cfg, "PUBLIC_DELAYED_ENABLED": False},
        now_utc=dt.datetime(2026, 12, 14, 4, 40, 0, tzinfo=dt.timezone.utc),
        uploader=lambda **kw: called.append(kw) or 200,
    )
    assert res_off == {"published": False, "reason": "PUBLIC_DELAYED_ENABLED_off"}
    assert called == []

    # Flag ON + too fresh must also refuse upload
    res_fresh = sp.publish_snapshots_to_r2(
        tmp_path,
        cfg={**cfg, "PUBLIC_DELAYED_ENABLED": True},
        now_utc=dt.datetime(2026, 12, 14, 4, 32, 0, tzinfo=dt.timezone.utc),
        uploader=lambda **kw: called.append(kw) or 200,
    )
    assert res_fresh["published"] is False
    assert res_fresh["reason"].startswith("too_fresh:")
    assert called == []


def test_stale_marking():
    meta = {"scan_status": "ok", "data_as_of_utc": "2026-12-14T04:30:00Z"}
    assert sp.is_snapshot_stale(
        meta,
        now_utc=dt.datetime(2026, 12, 14, 4, 45, 0, tzinfo=dt.timezone.utc),
        stale_after_seconds=2700,
    ) is False
    assert sp.is_snapshot_stale(
        meta,
        now_utc=dt.datetime(2026, 12, 14, 5, 20, 0, tzinfo=dt.timezone.utc),
        stale_after_seconds=2700,
    ) is True
    assert sp.is_snapshot_stale(
        {"scan_status": "failed", "data_as_of_utc": "2026-12-14T04:30:00Z"},
        now_utc=dt.datetime(2026, 12, 14, 4, 35, 0, tzinfo=dt.timezone.utc),
        stale_after_seconds=2700,
    ) is True


def test_nse_holiday_and_ist_session_logic():
    hpath = Path("nse_holidays.json")
    # 2026-12-25 is a Friday in nse_holidays.json -> closed all day
    christmas_ist = dt.datetime(2026, 12, 25, 11, 0, tzinfo=sp.IST)
    assert sp.is_nse_trading_day(christmas_ist, hpath) is False
    assert sp.is_nse_market_open(christmas_ist, hpath) is False

    # 2026-12-14 is a Monday non-holiday
    mon_open_ist = dt.datetime(2026, 12, 14, 10, 30, tzinfo=sp.IST)
    mon_after_ist = dt.datetime(2026, 12, 14, 15, 45, tzinfo=sp.IST)
    sat_ist = dt.datetime(2026, 12, 12, 11, 0, tzinfo=sp.IST)
    assert sp.is_nse_trading_day(mon_open_ist, hpath) is True
    assert sp.is_nse_market_open(mon_open_ist, hpath) is True
    assert sp.is_nse_market_open(mon_after_ist, hpath) is False
    assert sp.is_nse_trading_day(sat_ist, hpath) is False


def test_two_pass_15m_snapshot_only_skips_charts_and_scopes_15m(tmp_path, monkeypatch):
    fetched_15m = []

    class DummyProvider:
        def fetch_ohlcv(self, symbol, timeframe, lookback_days=180, refresh_cache=False):
            if timeframe == "15m":
                fetched_15m.append(symbol)
            idx = pd.date_range("2026-12-01 09:15", periods=40, freq="D", tz=sp.IST)
            return pd.DataFrame(
                {
                    "open": [100.0] * 40,
                    "high": [101.0] * 40,
                    "low": [99.0] * 40,
                    "close": [100.5] * 40,
                    "volume": [100000] * 40,
                },
                index=idx,
            )

    def fake_run_scan_once(provider, symbols, timeframes, cfg, **kwargs):
        res = {}
        for tf in timeframes:
            if tf == "1d":
                # Only SYM_A is in 1d watchlist/breakout; SYM_B is not
                res[tf] = [
                    export_site.RuleEval(
                        symbol="SYM_A",
                        timeframe=tf,
                        passed_required=False,
                        is_coiling_watchlist=True,
                        is_tight_coil=True,
                        close=100.0,
                        pct_change=1.2,
                        ext_ema21_pct=2.0,
                        coil_width_pct=3.5,
                        coil_bars=8,
                        contraction_ratio=0.5,
                        strong_close_ratio=0.7,
                        vol_ratio=1.1,
                        breakout_level=102.0,
                        coil_low=98.0,
                        risk_pct=3.9,
                        timestamp=pd.Timestamp("2026-12-14 10:00", tz=sp.IST),
                    ),
                    export_site.RuleEval(
                        symbol="SYM_B",
                        timeframe=tf,
                        passed_required=False,
                        is_coiling_watchlist=False,
                        is_tight_coil=False,
                        close=50.0,
                        pct_change=0.4,
                        ext_ema21_pct=1.0,
                        coil_width_pct=8.0,
                        coil_bars=8,
                        contraction_ratio=0.9,
                        strong_close_ratio=0.4,
                        vol_ratio=0.8,
                        breakout_level=55.0,
                        coil_low=45.0,
                        risk_pct=18.0,
                        timestamp=pd.Timestamp("2026-12-14 10:00", tz=sp.IST),
                    ),
                ]
            elif tf == "15m":
                for s in symbols:
                    provider.fetch_ohlcv(s, "15m")
                res[tf] = []
            else:
                res[tf] = []
        return res, [], {}, [], True

    monkeypatch.setattr(export_site, "run_scan_once", fake_run_scan_once)
    export_site.run_export(
        output_dir=tmp_path,
        base_dir=tmp_path,
        timeframes=["1d", "15m"],
        explicit_symbols=["SYM_A", "SYM_B"],
        provider=DummyProvider(),
        snapshot_only=True,
        tier="tier_1a",
        two_pass_15m=True,
    )

    assert fetched_15m == ["SYM_A"]
    assert (tmp_path / "snapshot_summary.json").exists()
    assert (tmp_path / "snapshot_priority.json").exists()
    assert not (tmp_path / "summary.json").exists()
    assert not (tmp_path / "charts").exists()
