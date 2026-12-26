import datetime as dt
from pathlib import Path

import numpy as np
import pandas as pd

import admin_realtime as ar
import market_data_layer as mdl
from screener import CONFIG


def _make_breakout_df(n: int = 240, breakout_close: float = 125.0) -> pd.DataFrame:
    """Create deterministic uptrending coil + breakout DataFrame passing CONFIG rules."""
    idx = pd.date_range("2026-01-01", periods=n, freq="B", tz=ar.IST)
    base = np.linspace(80.0, 118.0, n)
    # Build a tight 10-bar coil at the end before breakout bar
    closes = base.copy()
    highs = base * 1.008
    lows = base * 0.992
    opens = base * 0.998
    vols = np.full(n, 100000.0)

    for i in range(n - 11, n - 1):
        closes[i] = 118.0 + ((i % 2) * 0.2)
        opens[i] = 117.9
        highs[i] = 118.6
        lows[i] = 117.5
        vols[i] = 60000.0  # dry volume inside coil

    # Breakout bar
    opens[-1] = 118.5
    highs[-1] = breakout_close + 0.3
    lows[-1] = 118.2
    closes[-1] = breakout_close
    vols[-1] = 250000.0
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=idx,
    )


def test_candle_construction_sessions_holidays_and_incomplete_bars():
    engine = ar.RealtimeCandleEngine(
        holidays_path=Path("nse_holidays.json"),
        special_sessions={"2026-11-08": (dt.time(18, 15), dt.time(19, 15))},
    )

    # Holiday tick (2026-12-25) ignored
    t_hol = dt.datetime(2026, 12, 25, 10, 0, tzinfo=ar.IST)
    assert engine.ingest_tick(
        mdl.NormalizedTick("NSE", "RELIANCE", "2885", 1300.0, 10, 1000, t_hol, t_hol)
    ) == []

    # Special session tick (2026-11-08 18:30 IST) accepted
    t_spec = dt.datetime(2026, 11, 8, 18, 30, tzinfo=ar.IST)
    assert len(engine.ingest_tick(
        mdl.NormalizedTick("NSE", "RELIANCE", "2885", 1300.0, 10, 1000, t_spec, t_spec)
    )) == 4

    # Normal trading day: 2 ticks in 09:15 15m bar, then 1 tick in 09:45 15m bar (skipping 09:30!)
    t1 = dt.datetime(2026, 12, 14, 9, 16, tzinfo=ar.IST)
    t2 = dt.datetime(2026, 12, 14, 9, 25, tzinfo=ar.IST)
    t3 = dt.datetime(2026, 12, 14, 9, 46, tzinfo=ar.IST)
    engine.ingest_tick(mdl.NormalizedTick("NSE", "TCS", "11536", 4100.0, 5, 5000, t1, t1))
    engine.ingest_tick(mdl.NormalizedTick("NSE", "TCS", "11536", 4110.0, 7, 7000, t2, t2))
    df_mid = engine.get_dataframe("TCS", "15m")
    assert len(df_mid) == 1
    assert bool(df_mid.iloc[0]["is_complete"]) is False

    # Next tick at 09:46 completes 09:15 bar and leaves 09:45 incomplete; 09:30 is NOT invented!
    engine.ingest_tick(mdl.NormalizedTick("NSE", "TCS", "11536", 4120.0, 3, 9000, t3, t3))
    df_15m = engine.get_dataframe("TCS", "15m")
    assert len(df_15m) == 2
    assert bool(df_15m.iloc[0]["is_complete"]) is True
    assert bool(df_15m.iloc[1]["is_complete"]) is False
    # H-40: first cumulative tick (5000) sets baseline only -> 09:15 bar delta = 7000 - 5000 = 2000
    assert df_15m.iloc[0]["volume"] == 2000.0
    assert df_15m.iloc[1]["volume"] == 2000.0

    # close_session marks active bar complete
    engine.close_session(dt.date(2026, 12, 14))
    df_closed = engine.get_dataframe("TCS", "15m", include_incomplete=False)
    assert len(df_closed) == 2


def test_forming_confirmed_fade_invalidation_and_stable_ids():
    scanner = ar.AdminLiveScanner(cfg=CONFIG)
    df_pass = _make_breakout_df(breakout_close=122.0)

    # 1. Forming breakout
    ev1, rec1, tr1 = scanner.evaluate_bars("ABB", "1d", df_pass, is_forming=True)
    assert ev1 is not None and ev1.passed_required is True
    assert rec1 is not None and rec1.state == "FORMING"
    assert tr1 == "FORMING"

    # 2. Same candle closes still passing -> FORMING->CONFIRMED with same signal_id
    ev2, rec2, tr2 = scanner.evaluate_bars("ABB", "1d", df_pass, is_forming=False)
    assert rec2 is not None and rec2.state == "CONFIRMED"
    assert rec2.signal_id == rec1.signal_id
    assert tr2 == "FORMING->CONFIRMED"

    # 3. Close drops below stop -> CONFIRMED->INVALIDATED
    df_drop = df_pass.copy()
    df_drop.iloc[-1, df_drop.columns.get_loc("close")] = rec2.stop_loss - 5.0
    df_drop.iloc[-1, df_drop.columns.get_loc("low")] = rec2.stop_loss - 5.0
    _, rec3, tr3 = scanner.evaluate_bars("ABB", "1d", df_drop, is_forming=False)
    assert rec3 is not None and rec3.state == "INVALIDATED"
    assert tr3 == "CONFIRMED->INVALIDATED"

    # 4. Separate symbol: FORMING -> FADED when candle closes below breakout level
    ev_f1, rec_f1, _ = scanner.evaluate_bars("INFY", "1d", df_pass, is_forming=True)
    assert rec_f1 is not None and rec_f1.state == "FORMING"
    df_fade = df_pass.copy()
    df_fade.iloc[-1, df_fade.columns.get_loc("close")] = 117.6
    _, rec_f2, tr_f2 = scanner.evaluate_bars("INFY", "1d", df_fade, is_forming=False)
    assert rec_f2 is not None and rec_f2.state == "FADED"
    assert tr_f2 == "FORMING->FADED"


def test_validation_mode_matches_static_scanner_on_identical_input():
    df = _make_breakout_df(breakout_close=122.0)
    report = ar.compare_live_vs_static({("ABB", "1d"): df}, cfg=CONFIG, is_forming=False)
    assert report["exact_match"] is True
    assert report["matched"] == 1
    assert report["field_diffs"] == []


def test_server_side_auth_and_public_isolation():
    engine = ar.RealtimeCandleEngine()
    scanner = ar.AdminLiveScanner()
    secret = "super_secret_admin_token_xyz"

    # Missing auth -> 401
    code1, body1 = ar.handle_http_request("GET", "/api/admin/realtime", {}, secret, engine, scanner)
    assert code1 == 401 and "quotes" not in body1

    # Wrong auth -> 401
    code2, body2 = ar.handle_http_request(
        "GET", "/api/admin/realtime", {"Authorization": "Bearer wrong_token"}, secret, engine, scanner
    )
    assert code2 == 401

    # Public endpoint -> 200 without admin data or REAL-TIME (ADMIN)
    code_pub, body_pub = ar.handle_http_request("GET", "/api/public/health", {}, secret, engine, scanner)
    assert code_pub == 200
    assert body_pub == {"status": "ok", "public": True}

    # Valid auth -> 200 with REAL-TIME (ADMIN)
    code_ok, body_ok = ar.handle_http_request(
        "GET", "/api/admin/realtime", {"Authorization": f"Bearer {secret}"}, secret, engine, scanner
    )
    assert code_ok == 200
    assert body_ok["label"] == "REAL-TIME (ADMIN)"


def test_telegram_destination_routing_dedup_and_followup():
    sent = []
    router = ar.TelegramAlertRouter(
        private_chat_id="999999",
        public_channel_id="@tradematricx",
        sender_fn=lambda chat, text: sent.append((chat, text)) or True,
    )
    sig = ar.AdminSignalRecord(
        signal_id="ABB|1d|breakout|2026-12-14|abc",
        symbol="ABB",
        timeframe="1d",
        setup="breakout",
        candle_identity="2026-12-14",
        rule_version="abc",
        state="FORMING",
        close=122.0,
        breakout_level=118.6,
        stop_loss=117.5,
        reasons=["trend", "breakout"],
        updated_at_utc="2026-12-14T04:45:00Z",
    )

    # Real-time alert blocked from public channel
    blocked = router.send_signal_alert(sig, is_delayed=False, target_chat_id="@tradematricx")
    assert blocked == {"sent": False, "reason": "blocked_realtime_to_public_channel"}

    # Real-time FORMING sent to private chat; duplicate blocked
    r1 = router.send_signal_alert(sig, is_delayed=False)
    r1_dup = router.send_signal_alert(sig, is_delayed=False)
    assert r1["sent"] is True and r1["dest"] == "999999" and "[FORMING]" in r1["text"]
    assert r1_dup == {"sent": False, "reason": "duplicate"}

    # Transition FORMING -> CONFIRMED triggers follow-up to private chat
    sig.state = "CONFIRMED"
    r2 = router.send_signal_alert(sig, is_delayed=False)
    assert r2["sent"] is True and "[CONFIRMED]" in r2["text"]

    # Delayed alert allowed on public @tradematricx
    r_pub = router.send_signal_alert(sig, is_delayed=True)
    assert r_pub["sent"] is True and r_pub["dest"] == "@tradematricx" and "DELAYED" in r_pub["text"]
