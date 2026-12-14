import datetime as dt
import io
import logging
import math

import pytest

import market_data_layer as mdl
from providers import SecretRedactionFilter, YFinanceProvider, install_secret_redaction_filter, register_secret


class FakeAngelWS:
    def __init__(self, fail_connects: int = 0):
        self.fail_connects = fail_connects
        self.connect_calls = 0
        self.subscribe_batches = []
        self.unsubscribe_batches = []
        self.closed = False

    def connect(self):
        self.connect_calls += 1
        if self.connect_calls <= self.fail_connects:
            raise ConnectionError("simulated drop")

    def close_connection(self):
        self.closed = True

    def subscribe(self, corr, mode, token_list):
        self.subscribe_batches.append((corr, mode, token_list))

    def unsubscribe(self, corr, mode, token_list):
        self.unsubscribe_batches.append((corr, mode, token_list))

    def ping(self):
        return True


class FakeKotakSFeed:
    def __init__(self, fail_connects: int = 0):
        self.fail_connects = fail_connects
        self.connect_calls = 0
        self.subscribe_batches = []
        self.unsubscribe_batches = []
        self.closed = False

    def connect(self):
        self.connect_calls += 1
        if self.connect_calls <= self.fail_connects:
            raise ConnectionError("kotak ws down")

    def close(self):
        self.closed = True

    def subscribe(self, instrument_tokens):
        self.subscribe_batches.append(list(instrument_tokens))

    def un_subscribe(self, instrument_tokens):
        self.unsubscribe_batches.append(list(instrument_tokens))

    def ping(self):
        return True


class FakeKotakClient:
    def __init__(self, sfeed):
        self.sfeed = sfeed
        self.login_calls = []
        self.validate_calls = []

    def totp_login(self, mobilenumber, ucc, totp):
        self.login_calls.append((mobilenumber, ucc, totp))
        return {"data": {"token": "FAKE_VIEW_TOK_1234", "sid": "FAKE_SID_9999"}}

    def totp_validate(self, mpin):
        self.validate_calls.append(mpin)
        return {"data": {"token": "FAKE_ACCESS_TOK_8888", "sid": "FAKE_FIN_KEY_7777"}}


def test_normalize_angelone_and_kotak_fixtures():
    rx = dt.datetime(2026, 12, 14, 10, 15, 5, tzinfo=mdl.IST)
    angel_adapter = mdl.AngelOneLiveAdapter(
        ws_client=FakeAngelWS(),
        token_map={"RELIANCE": "2885"},
    )
    ex_ms = int(dt.datetime(2026, 12, 14, 10, 15, 3, tzinfo=mdl.IST).timestamp() * 1000)
    angel_tick = angel_adapter.normalize_tick(
        {
            "token": "2885",
            "exchange_type": 1,
            "last_traded_price": 130450,  # paise -> 1304.50
            "last_traded_quantity": 25,
            "volume_trade_for_the_day": 1250000,
            "exchange_timestamp": ex_ms,
            "subscription_mode": 2,
        },
        receive_ts=rx,
    )
    assert angel_tick.exchange == "NSE"
    assert angel_tick.symbol == "RELIANCE"
    assert angel_tick.instrument_token == "2885"
    assert angel_tick.last_price == pytest.approx(1304.50)
    assert angel_tick.last_quantity == 25
    assert angel_tick.cumulative_volume == 1250000
    assert angel_tick.provider_meta["provider"] == "angelone"

    kotak_feed = FakeKotakSFeed()
    kotak = mdl.KotakNeoProvider(sfeed=kotak_feed, instrument_map={"TCS": "11536"})
    kotak_tick = kotak.normalize_tick(
        {
            "tk": "11536",
            "e": "nse_cm",
            "ts": "TCS-EQ",
            "ltp": "4120.75",
            "ltq": "10",
            "v": "980123",
            "ltt": "14/12/2026 10:15:02",
        },
        receive_ts=rx,
    )
    assert kotak_tick.exchange == "NSE"
    assert kotak_tick.symbol == "TCS"
    assert kotak_tick.instrument_token == "11536"
    assert kotak_tick.last_price == pytest.approx(4120.75)
    assert kotak_tick.last_quantity == 10
    assert kotak_tick.cumulative_volume == 980123
    assert kotak_tick.provider_meta["provider"] == "kotak_neo"


def test_batching_limits_angelone_and_kotak():
    angel_ws = FakeAngelWS()
    angel = mdl.AngelOneLiveAdapter(ws_client=angel_ws)
    angel_tokens = [{"instrument_token": str(i), "symbol": f"SYM{i}"} for i in range(2500)]
    batches_a = angel.subscribe(angel_tokens)
    assert [len(b) for b in batches_a] == [1000, 1000, 500]
    assert len(angel_ws.subscribe_batches) == 3

    kotak_feed = FakeKotakSFeed()
    kotak = mdl.KotakNeoProvider(sfeed=kotak_feed)
    kotak_tokens = [{"instrument_token": str(i), "exchange_segment": "nse_cm"} for i in range(250)]
    batches_k = kotak.subscribe(kotak_tokens)
    assert [len(b) for b in batches_k] == [100, 100, 50]
    assert len(kotak_feed.subscribe_batches) == 3


def test_reconnect_backoff_jitter_and_resubscribe():
    sleeps = []
    policy = mdl.ReconnectPolicy(
        base_delay_s=1.0,
        max_delay_s=5.0,
        multiplier=2.0,
        max_attempts=4,
        rng=lambda lo, hi: 1.0,
    )
    assert [policy.compute_delay(i) for i in range(4)] == [1.0, 2.0, 4.0, 5.0]

    feed = FakeKotakSFeed(fail_connects=2)  # initial connect ok? No, fail 1st & 2nd reconnect attempt
    client = FakeKotakClient(feed)
    kotak = mdl.KotakNeoProvider(
        client=client,
        sfeed=feed,
        reconnect_policy=policy,
        sleep_fn=lambda s: sleeps.append(s),
    )
    # Subscribe before disconnect/reconnect
    kotak.subscribe([{"instrument_token": "11536", "exchange_segment": "nse_cm"}])
    feed.subscribe_batches.clear()

    # Reconnect fails twice (attempts 1 & 2) then succeeds on 3rd (connect_calls == 3)
    feed.fail_connects = 2
    ok = kotak.reconnect()
    assert ok is True
    assert sleeps == [1.0, 2.0, 4.0]
    assert len(feed.subscribe_batches) == 1
    assert feed.subscribe_batches[0][0]["instrument_token"] == "11536"
    assert kotak.health_status().connected is True
    assert kotak.health_status().reconnect_attempts == 3


def test_bad_tick_validation_malformed_duplicate_out_of_order_stale():
    received = []
    feed = FakeKotakSFeed()
    kotak = mdl.KotakNeoProvider(
        sfeed=feed,
        instrument_map={"INFY": "1594"},
        validator=mdl.TickValidator(max_age_seconds=60.0),
    )
    kotak.add_tick_listener(lambda t: received.append(t))

    t0 = dt.datetime(2026, 12, 14, 10, 0, 10, tzinfo=mdl.IST)
    # 1. Valid tick
    assert kotak.on_raw_tick({"tk": "1594", "ltp": 1800.0, "ltq": 5, "v": 1000, "ltt": t0.isoformat()}, receive_ts=t0) is not None
    # 2. Duplicate tick -> rejected
    assert kotak.on_raw_tick({"tk": "1594", "ltp": 1800.0, "ltq": 5, "v": 1000, "ltt": t0.isoformat()}, receive_ts=t0) is None
    # 3. Out-of-order tick (older exchange timestamp) -> rejected
    t_old = t0 - dt.timedelta(seconds=5)
    assert kotak.on_raw_tick({"tk": "1594", "ltp": 1799.0, "ltq": 2, "v": 990, "ltt": t_old.isoformat()}, receive_ts=t0) is None
    # 4. Stale tick (exchange ts 90s behind receive ts, > 60s max age) -> rejected
    t_now = t0 + dt.timedelta(seconds=120)
    t_stale_ex = t_now - dt.timedelta(seconds=90)
    assert kotak.on_raw_tick({"tk": "1594", "ltp": 1805.0, "ltq": 1, "v": 1100, "ltt": t_stale_ex.isoformat()}, receive_ts=t_now) is None
    # 5. Malformed ticks (<= 0 price, NaN, missing ltp) -> rejected
    assert kotak.on_raw_tick({"tk": "1594", "ltp": -10.0, "ltt": t_now.isoformat()}, receive_ts=t_now) is None
    assert kotak.on_raw_tick({"tk": "1594", "ltp": math.nan, "ltt": t_now.isoformat()}, receive_ts=t_now) is None
    assert kotak.on_raw_tick({"tk": "1594", "ltt": t_now.isoformat()}, receive_ts=t_now) is None

    assert len(received) == 1
    assert kotak.validator.stats == {
        "accepted": 1,
        "rejected_malformed": 3,
        "rejected_duplicate": 1,
        "rejected_out_of_order": 1,
        "rejected_stale": 1,
    }


def test_secret_redaction_on_kotak_and_angel_logs(monkeypatch):
    monkeypatch.setenv("KOTAK_CONSUMER_KEY", "fake_kotak_ck_987654")
    monkeypatch.setenv("KOTAK_MOBILE", "9999988888")
    monkeypatch.setenv("KOTAK_UCC", "UCC_FAKE_77")
    monkeypatch.setenv("KOTAK_MPIN", "432199")
    monkeypatch.setenv("KOTAK_TOTP_SECRET", "JBSWY3DPEHPK3PXP")

    feed = FakeKotakSFeed()
    client = FakeKotakClient(feed)
    kotak = mdl.KotakNeoProvider(client=client, sfeed=feed)
    assert kotak.authenticate() is True

    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    test_logger = logging.getLogger("screener.market_data")
    test_logger.addHandler(handler)
    install_secret_redaction_filter()
    try:
        register_secret("CUSTOM_RUNTIME_SECRET_XYZ")
        test_logger.warning(
            "Auth debug consumer_key=fake_kotak_ck_987654 mpin=432199 "
            "access_token=FAKE_ACCESS_TOK_8888 Bearer FAKE_BEARER_TOKEN_123 "
            "extra=CUSTOM_RUNTIME_SECRET_XYZ"
        )
        out = buf.getvalue()
    finally:
        test_logger.removeHandler(handler)

    for forbidden in (
        "fake_kotak_ck_987654",
        "432199",
        "FAKE_ACCESS_TOK_8888",
        "FAKE_BEARER_TOKEN_123",
        "CUSTOM_RUNTIME_SECRET_XYZ",
    ):
        assert forbidden not in out
    assert "[REDACTED]" in out


def test_provider_selection_and_unverified_historical_isolation():
    assert isinstance(mdl.select_provider("yfinance"), YFinanceProvider)
    assert isinstance(mdl.select_provider("angelone"), mdl.AngelOneLiveAdapter)
    k = mdl.select_provider("kotak_neo")
    assert isinstance(k, mdl.KotakNeoProvider)
    with pytest.raises(NotImplementedError):
        k.fetch_ohlcv("RELIANCE", "1d", 100)
