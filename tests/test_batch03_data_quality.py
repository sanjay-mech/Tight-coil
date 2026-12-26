import datetime as dt
from zoneinfo import ZoneInfo

import pandas as pd

from admin_realtime import RealtimeCandleEngine
from data_quality import validate_ohlcv_frame
from instrument_master import validate_master_payload
from market_data_layer import NormalizedTick, TickValidator

UTC = dt.timezone.utc
IST = ZoneInfo("Asia/Kolkata")


def test_data_quality_rejects_inverted_ohlc_nan_volume_and_future_bar_h27():
    now = dt.datetime(2026, 12, 26, 15, 30, tzinfo=IST)
    idx = pd.to_datetime(["2026-12-24", "2026-12-27"])
    df = pd.DataFrame(
        {
            "open": [100.0, 100.0],
            "high": [105.0, 99.0],
            "low": [98.0, 110.0],
            "close": [102.0, 100.0],
            "volume": [1000.0, float("nan")],
        },
        index=idx,
    )
    ok, reasons = validate_ohlcv_frame("TEST", df, now_dt=now)
    assert ok is False
    assert "inverted_ohlc" in reasons
    assert "future_bar" in reasons
    assert "invalid_volume" in reasons


def test_tick_validator_rejects_future_skew_before_watermark_h28():
    v = TickValidator(max_age_seconds=120.0)
    rx = dt.datetime(2026, 12, 24, 6, 30, 0, tzinfo=UTC)
    future_tick = NormalizedTick(
        symbol="TEST",
        exchange="NSE",
        instrument_token="1",
        last_price=100.0,
        last_quantity=10,
        cumulative_volume=1000,
        exchange_timestamp=rx + dt.timedelta(hours=1),
        receive_timestamp=rx,
    )
    ok1, reason1 = v.validate(future_tick)
    assert ok1 is False
    assert reason1 == "future_timestamp"

    normal_tick = NormalizedTick(
        symbol="TEST",
        exchange="NSE",
        instrument_token="1",
        last_price=101.0,
        last_quantity=10,
        cumulative_volume=1010,
        exchange_timestamp=rx,
        receive_timestamp=rx,
    )
    ok2, reason2 = v.validate(normal_tick)
    assert ok2 is True
    assert reason2 == "ok"


def test_instrument_master_rejects_future_timestamp_and_missing_canonical_m28():
    now = dt.datetime(2026, 12, 26, 10, 0, 0, tzinfo=UTC)
    bad_ts = {
        "generated_at_utc": (now + dt.timedelta(hours=2)).isoformat(),
        "instruments": {"A": {"canonical_symbol": "A", "broker_tokens": {"kotak_neo": "1"}}},
    }
    ok, reason = validate_master_payload(bad_ts, min_symbols=1, now_utc=now)
    assert ok is False
    assert reason == "future_generated_at_utc"

    missing_sym = {
        "generated_at_utc": now.isoformat(),
        "instruments": {"A": {"canonical_symbol": "", "broker_tokens": {"kotak_neo": "1"}}},
    }
    ok2, reason2 = validate_master_payload(missing_sym, min_symbols=1, now_utc=now)
    assert ok2 is False
    assert reason2.startswith("missing_canonical_symbol")


def test_realtime_first_midday_cumulative_volume_sets_baseline_only_h40():
    eng = RealtimeCandleEngine()
    t1 = dt.datetime(2026, 12, 24, 12, 0, 0, tzinfo=IST)
    t2 = dt.datetime(2026, 12, 24, 12, 1, 0, tzinfo=IST)
    t3 = dt.datetime(2026, 12, 24, 12, 2, 0, tzinfo=IST)

    eng.ingest_tick(
        NormalizedTick(
            symbol="ACME", exchange="NSE", instrument_token="1",
            last_price=100.0, last_quantity=None, cumulative_volume=100000,
            exchange_timestamp=t1.astimezone(UTC), receive_timestamp=t1.astimezone(UTC),
        )
    )
    eng.ingest_tick(
        NormalizedTick(
            symbol="ACME", exchange="NSE", instrument_token="1",
            last_price=100.5, last_quantity=None, cumulative_volume=100500,
            exchange_timestamp=t2.astimezone(UTC), receive_timestamp=t2.astimezone(UTC),
        )
    )
    # Simulated counter reset (lower cumulative volume) must NOT inflate bar volume
    eng.ingest_tick(
        NormalizedTick(
            symbol="ACME", exchange="NSE", instrument_token="1",
            last_price=100.2, last_quantity=None, cumulative_volume=99000,
            exchange_timestamp=t3.astimezone(UTC), receive_timestamp=t3.astimezone(UTC),
        )
    )
    df15 = eng.get_dataframe("ACME", "15m", include_incomplete=True)
    assert len(df15) == 1
    assert float(df15["volume"].iloc[0]) == 500.0


def test_realtime_weekly_bar_only_closes_on_last_trading_day_h41(tmp_path):
    import json
    hol_p = tmp_path / "holidays.json"
    hol_p.write_text(json.dumps(["2026-12-25"]), encoding="utf-8")
    eng = RealtimeCandleEngine(holidays_path=hol_p)
    mon = dt.datetime(2026, 12, 21, 15, 0, 0, tzinfo=IST)
    eng.ingest_tick(
        NormalizedTick(
            symbol="INFY", exchange="NSE", instrument_token="2",
            last_price=1500.0, last_quantity=10, cumulative_volume=1000,
            exchange_timestamp=mon.astimezone(UTC), receive_timestamp=mon.astimezone(UTC),
        )
    )
    # Monday close must NOT finalize weekly bar
    eng.close_session(dt.date(2026, 12, 21))
    assert len(eng.get_dataframe("INFY", "1w", include_incomplete=False)) == 0
    # Thursday Dec 24 close (since Friday Dec 25 is holiday) SHOULD finalize weekly bar
    eng.close_session(dt.date(2026, 12, 24))
    assert len(eng.get_dataframe("INFY", "1w", include_incomplete=False)) == 1


def test_telegram_router_strict_private_target_h42():
    from admin_realtime import AdminSignalRecord, TelegramAlertRouter

    sent = []
    router = TelegramAlertRouter(
        private_chat_id="123456",
        public_channel_id="@tradematricx",
        sender_fn=lambda dest, msg: (sent.append(dest) or True),
    )
    sig = AdminSignalRecord(
        signal_id="sig-1",
        symbol="TCS",
        timeframe="15m",
        setup="breakout",
        candle_identity="2026-12-24",
        rule_version="v1",
        state="BREAKOUT",
        close=4000.0,
        breakout_level=3990.0,
        stop_loss=3950.0,
        reasons=["test"],
        updated_at_utc="2026-12-24T10:00:00Z",
    )
    r_bad = router.send_signal_alert(sig, is_delayed=False, target_chat_id="999999")
    assert r_bad["sent"] is False
    assert r_bad["reason"] == "blocked_realtime_non_private_target"
    r_ok = router.send_signal_alert(sig, is_delayed=False, target_chat_id="123456")
    assert r_ok["sent"] is True
    assert sent == ["123456"]
