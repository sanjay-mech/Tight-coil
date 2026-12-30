"""Synthetic unit tests for screener rules, open-bar logic, cache merging, splitting, and throttling."""

from __future__ import annotations

import datetime as dt
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import pytest

_LEGACY_DIR = Path(__file__).resolve().parent.parent / "legacy"
if str(_LEGACY_DIR) not in sys.path:
    sys.path.insert(0, str(_LEGACY_DIR))

from providers import (
    IST,
    AngelOneProvider,
    CandleDiskCache,
    MarketDataProvider,
    RateLimiter,
    TickAggregator,
    YFinanceProvider,
    last_session_close,
    merge_candles,
    sanitize_candles,
    split_date_ranges,
    validate_candles,
)
from export_site import compute_pivot_levels
try:
    from dashboard import (
        backtest_summary_to_dataframe,
        build_chart_figure,
        build_lightweight_chart_payload,
        coiling_watchlist_to_dataframe,
        compute_pivot_levels as _dash_compute_pivot_levels,
        evals_to_dataframe,
        near_misses_to_dataframe,
        resolve_universe,
    )
    _HAS_LEGACY_DASHBOARD = True
except ImportError:
    _HAS_LEGACY_DASHBOARD = False
from screener import (
    CONFIG,
    append_signals_log,
    classify_missing_today_bars,
    compute_same_tod_rvol,
    drop_open_bar,
    evaluate_latest_bar,
    format_scan_report,
    make_cli_progress_bar,
    run_backtest_suite,
    run_parameter_sweep,
    run_scan_once,
)


def _make_timestamps(n: int, freq: str = "15min", start: str = "2026-10-01 09:15") -> pd.DatetimeIndex:
    if freq == "1d":
        return pd.bdate_range(start="2025-11-01", periods=n, tz=IST)
    # Build valid NSE 15m bars (25 bars/day from 09:15 to 15:15)
    bars: List[pd.Timestamp] = []
    cur_date = pd.Timestamp(start).date()
    while len(bars) < n:
        if cur_date.weekday() < 5:
            t = dt.datetime.combine(cur_date, dt.time(9, 15), tzinfo=IST)
            end_t = dt.datetime.combine(cur_date, dt.time(15, 15), tzinfo=IST)
            while t <= end_t and len(bars) < n:
                bars.append(pd.Timestamp(t))
                t += dt.timedelta(minutes=15)
        cur_date += dt.timedelta(days=1)
    return pd.DatetimeIndex(bars, name="timestamp")


def _make_coiled_breakout_df(
    n_trend: int = 230,
    coil_bars: int = 12,
    loose_coil: bool = False,
) -> pd.DataFrame:
    """Create a synthetic 15m OHLCV series with established uptrend, coil, and breakout."""
    total = n_trend + coil_bars + 1
    idx = _make_timestamps(total, freq="15min")

    opens = np.zeros(total)
    highs = np.zeros(total)
    lows = np.zeros(total)
    closes = np.zeros(total)
    volumes = np.full(total, 10000.0)

    # Strong steady uptrend with moderate volatility (~1.0% bar range)
    price = 100.0
    for i in range(n_trend):
        step = 0.25 if i < n_trend - 1 else 0.10
        o = price
        c = price + step
        # Larger swings across the baseline 30 bars + ATR warmup so ATR(14) starts high
        swing = 2.8 if i >= n_trend - 55 else 0.7
        h = max(o, c) + swing
        l = min(o, c) - swing
        opens[i], highs[i], lows[i], closes[i] = o, h, l, c
        price = c

    # Coil: K bars under resistance
    res_level = price + 0.40
    for j in range(coil_bars):
        i = n_trend + j
        if not loose_coil:
            # Very tight coil (< 0.5% width) hugging EMAs with flat top near res_level
            o = price - 0.05 + (0.04 if j % 2 == 0 else -0.02)
            c = price + 0.05
            h = res_level - 0.02 if j % 2 == 0 else res_level - 0.05
            l = price - 0.15
            volumes[i] = 6000.0
        else:
            # Loose choppy coil (> 3% width and wide volatile bars)
            swing = 3.5 if j % 2 == 0 else -3.2
            o = price
            c = price + swing * 0.4
            h = price + 4.5
            l = price - 4.5
            volumes[i] = 12000.0
        opens[i], highs[i], lows[i], closes[i] = o, h, l, c

    # Breakout bar: closes above res_level and previous 40-bar highs, near high, within 3% of EMA21
    i = total - 1
    prev_40_high = float(np.max(highs[i - 40 : i]))
    bo_open = price
    bo_low = price - 0.10
    bo_close = prev_40_high + 1.20
    bo_high = bo_close + 0.10
    opens[i], highs[i], lows[i], closes[i] = bo_open, bo_high, bo_low, bo_close
    volumes[i] = 25000.0

    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": volumes},
        index=idx,
    )


def test_coiled_breakout_passes() -> None:
    df = _make_coiled_breakout_df(loose_coil=False)
    ev = evaluate_latest_bar(df, symbol="TEST", timeframe="15m", cfg=CONFIG, closed_only=False)
    assert ev is not None
    assert ev.passed_required, f"Expected pass, failed: {ev.failed_rules}, details={ev.rule_details}"
    assert ev.failed_rules == []
    assert ev.quality_score >= 2
    assert ev.bonuses["flat_top"] is True
    assert ev.bonuses["expansion"] is True


def test_loose_choppy_breakout_fails_coil_rules() -> None:
    df = _make_coiled_breakout_df(loose_coil=True)
    ev = evaluate_latest_bar(df, symbol="CHOP", timeframe="15m", cfg=CONFIG, closed_only=False)
    assert ev is not None
    assert not ev.passed_required
    assert "coil_range" in ev.failed_rules
    assert "coil_contraction" in ev.failed_rules


def test_downtrend_and_flat_fail() -> None:
    idx = _make_timestamps(250, freq="15min")

    # Downtrend
    down_close = np.linspace(300.0, 150.0, 250)
    df_down = pd.DataFrame(
        {
            "open": down_close + 0.5,
            "high": down_close + 1.0,
            "low": down_close - 1.0,
            "close": down_close,
            "volume": np.full(250, 1000.0),
        },
        index=idx,
    )
    ev_down = evaluate_latest_bar(df_down, symbol="DOWN", timeframe="15m", cfg=CONFIG)
    assert ev_down is not None
    assert not ev_down.passed_required
    assert "trend" in ev_down.failed_rules
    assert "emas_rising" in ev_down.failed_rules

    # Flat series
    flat_close = np.full(250, 100.0)
    df_flat = pd.DataFrame(
        {
            "open": flat_close,
            "high": flat_close + 0.5,
            "low": flat_close - 0.5,
            "close": flat_close,
            "volume": np.full(250, 1000.0),
        },
        index=idx,
    )
    ev_flat = evaluate_latest_bar(df_flat, symbol="FLAT", timeframe="15m", cfg=CONFIG)
    assert ev_flat is not None
    assert not ev_flat.passed_required
    assert "trend" in ev_flat.failed_rules
    assert "breakout" in ev_flat.failed_rules


def test_too_little_data_returns_none() -> None:
    df = _make_coiled_breakout_df(n_trend=100, coil_bars=12)
    assert len(df) < CONFIG["min_bars"]
    ev = evaluate_latest_bar(df, symbol="SHORT", timeframe="15m", cfg=CONFIG)
    assert ev is None


def test_drop_open_bar_15m_1h_1515_and_1d() -> None:
    # 15m: bar at 13:15 is open at 13:20, closed at 13:30
    idx_15 = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-02 13:00", tz=IST),
            pd.Timestamp("2026-12-02 13:15", tz=IST),
        ]
    )
    df_15 = pd.DataFrame({"open": [1, 2], "high": [2, 3], "low": [1, 2], "close": [2, 3], "volume": [10, 10]}, index=idx_15)
    assert len(drop_open_bar(df_15, "15m", now=dt.datetime(2026, 12, 2, 13, 20, tzinfo=IST))) == 1
    assert len(drop_open_bar(df_15, "15m", now=dt.datetime(2026, 12, 2, 13, 30, tzinfo=IST))) == 2

    # 1h: regular 14:15 bar and special 15:15-15:30 closing bar
    idx_1h = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-02 14:15", tz=IST),
            pd.Timestamp("2026-12-02 15:15", tz=IST),
        ]
    )
    df_1h = pd.DataFrame({"open": [1, 2], "high": [2, 3], "low": [1, 2], "close": [2, 3], "volume": [10, 10]}, index=idx_1h)
    # At 15:25, 15:15 bar is still forming -> dropped; 14:15 closed at 15:15 -> kept
    assert len(drop_open_bar(df_1h, "1h", now=dt.datetime(2026, 12, 2, 15, 25, tzinfo=IST))) == 1
    # At 15:30, 15:15 bar is closed -> kept!
    assert len(drop_open_bar(df_1h, "1h", now=dt.datetime(2026, 12, 2, 15, 30, tzinfo=IST))) == 2

    # 1d: daily bar before and after 15:30 close
    idx_1d = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-01 00:00", tz=IST),
            pd.Timestamp("2026-12-02 00:00", tz=IST),
        ]
    )
    df_1d = pd.DataFrame({"open": [1, 2], "high": [2, 3], "low": [1, 2], "close": [2, 3], "volume": [10, 10]}, index=idx_1d)
    assert len(drop_open_bar(df_1d, "1d", now=dt.datetime(2026, 12, 2, 15, 29, tzinfo=IST))) == 1
    assert len(drop_open_bar(df_1d, "1d", now=dt.datetime(2026, 12, 2, 15, 30, tzinfo=IST))) == 2


def test_cache_merging_replaces_forming_and_appends(tmp_path: Path) -> None:
    cache = CandleDiskCache(tmp_path, fmt="csv")
    idx1 = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-02 09:15", tz=IST),
            pd.Timestamp("2026-12-02 09:30", tz=IST),
        ]
    )
    df1 = pd.DataFrame(
        {"open": [100.0, 101.0], "high": [102.0, 103.0], "low": [99.0, 100.5], "close": [101.0, 101.5], "volume": [100, 50]},
        index=idx1,
    )
    cache.save("HAL", "15m", df1)

    idx2 = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-02 09:30", tz=IST),  # updated forming bar
            pd.Timestamp("2026-12-02 09:45", tz=IST),  # newly appended bar
        ]
    )
    df2 = pd.DataFrame(
        {"open": [101.0, 104.0], "high": [104.5, 106.0], "low": [100.5, 103.5], "close": [104.0, 105.5], "volume": [220, 180]},
        index=idx2,
    )
    loaded = cache.load("HAL", "15m")
    merged = merge_candles(loaded, df2, "15m")
    assert len(merged) == 3
    assert merged.loc[pd.Timestamp("2026-12-02 09:30", tz=IST), "close"] == pytest.approx(104.0)
    assert merged.loc[pd.Timestamp("2026-12-02 09:30", tz=IST), "volume"] == pytest.approx(220.0)
    assert merged.loc[pd.Timestamp("2026-12-02 09:45", tz=IST), "close"] == pytest.approx(105.5)


def test_split_date_ranges_for_long_history() -> None:
    start = dt.datetime(2025, 1, 1, 9, 15, tzinfo=IST)
    end = dt.datetime(2026, 6, 15, 15, 30, tzinfo=IST)
    chunks = split_date_ranges(start, end, max_days=200)
    assert len(chunks) == 3
    assert chunks[0][0] == start
    assert chunks[-1][1] == end
    for c_start, c_end in chunks:
        assert c_start <= c_end
        assert (c_end - c_start) <= dt.timedelta(days=200)
    for i in range(len(chunks) - 1):
        assert chunks[i][1] < chunks[i + 1][0]


def test_rate_limiter_and_retry_with_mocked_angel_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANGEL_API_KEY", "k")
    monkeypatch.setenv("ANGEL_CLIENT_CODE", "c")
    monkeypatch.setenv("ANGEL_PIN", "1234")
    monkeypatch.setenv("ANGEL_TOTP_SECRET", "JBSWY3DPEHPK3PXP")

    sleeps: List[float] = []
    fake_now = [0.0]

    def fake_clock() -> float:
        return fake_now[0]

    def fake_sleep(sec: float) -> None:
        sleeps.append(sec)
        fake_now[0] += sec

    limiter = RateLimiter(min_interval_sec=0.5, max_per_second=2, max_per_minute=10, clock=fake_clock, sleeper=fake_sleep)
    limiter.acquire()
    limiter.acquire()
    limiter.acquire()
    assert len(sleeps) >= 2
    assert sum(sleeps) >= 1.0

    # Mock SmartConnect client with AG8001 then 403 rate-limit then success
    class FakeClient:
        login_calls = 0
        candle_calls = 0

        def generateSession(self, client_code: str, pin: str, totp: str) -> Dict[str, Any]:
            FakeClient.login_calls += 1
            return {
                "status": True,
                "data": {"jwtToken": f"jwt_{FakeClient.login_calls}", "feedToken": "feed1"},
            }

        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            FakeClient.candle_calls += 1
            if FakeClient.candle_calls == 1:
                return {"status": False, "errorcode": "AG8001", "message": "Invalid Token"}
            if FakeClient.candle_calls == 2:
                return {"status": False, "errorcode": "AB1010", "message": "Access denied because of exceeding access rate"}
            return {
                "status": True,
                "message": "SUCCESS",
                "data": [
                    ["2026-12-02T09:15:00+05:30", 100.0, 102.0, 99.5, 101.5, 5000],
                    ["2026-12-02T09:30:00+05:30", 101.5, 103.0, 101.0, 102.5, 4200],
                ],
            }

    monkeypatch.setattr("time.sleep", lambda s: sleeps.append(s))
    provider = AngelOneProvider(
        cache_dir=tmp_path,
        rate_limiter=RateLimiter(min_interval_sec=0.0, max_per_second=100, max_per_minute=1000),
        max_retries=3,
        retry_base_delay=0.1,
        cache_format="csv",
        client_factory=lambda api_key: FakeClient(),
    )
    provider.symbol_tokens["HAL"] = "2303"
    provider._login_date = None
    df = provider.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert FakeClient.login_calls == 2  # initial login + AG8001 re-login
    assert FakeClient.candle_calls == 3  # AG8001 + rate limit + success
    assert len(df) == 2
    assert df["close"].iloc[-1] == pytest.approx(102.5)


def test_validate_candles_catches_irregular_data() -> None:
    idx = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-02 09:15", tz=IST),
            pd.Timestamp("2026-12-02 11:15", tz=IST),  # skipped 10:15!
        ]
    )
    df = pd.DataFrame(
        {"open": [100.0, 101.0], "high": [102.0, 103.0], "low": [99.0, 100.0], "close": [101.0, 102.0], "volume": [10, 10]},
        index=idx,
    )
    ok, reason = validate_candles(df, "1h", check_intra_session_gaps=True)
    assert not ok
    assert "gap" in reason


@pytest.mark.skipif(not _HAS_LEGACY_DASHBOARD, reason="legacy dashboard deps (streamlit/plotly) not installed in CI")
def test_dashboard_helpers_and_chart_builder() -> None:
    df_pass = _make_coiled_breakout_df(loose_coil=False)
    ev_pass = evaluate_latest_bar(df_pass, symbol="TESTPASS", timeframe="15m", cfg=CONFIG)
    assert ev_pass is not None

    df_fail = _make_coiled_breakout_df(loose_coil=True)
    ev_fail = evaluate_latest_bar(df_fail, symbol="TESTFAIL", timeframe="15m", cfg=CONFIG)
    assert ev_fail is not None

    pass_df = evals_to_dataframe([ev_pass, ev_fail])
    assert list(pass_df["Symbol"]) == ["TESTPASS"]

    near_df = near_misses_to_dataframe([ev_pass, ev_fail])
    assert isinstance(near_df, pd.DataFrame)

    fig = build_chart_figure(df_pass, symbol="TESTPASS", timeframe="15m", cfg=CONFIG, ev=ev_pass)
    assert len(fig.data) >= 6  # Candlestick + 4 EMAs + Volume (+ Vol Avg20)

    custom = resolve_universe("Custom List", custom_text="HAL, DIVISLAB-EQ\n# comment\nTRENT.NS\nhal")
    assert custom == ["HAL", "DIVISLAB", "TRENT"]


def test_progress_bar_and_60d_backtest_report() -> None:
    import io
    from providers import MarketDataProvider

    # Verify CLI percentage progress bar output
    buf = io.StringIO()
    cb = make_cli_progress_bar("Scanning", stream=buf)
    cb(1, 4, "HAL")
    cb(2, 4, "TRENT")
    cb(4, 4, "DIVISLAB")
    txt = buf.getvalue()
    assert " 25% (1/4)" in txt
    assert " 50% (2/4)" in txt
    assert "100% (4/4)" in txt

    # Mock provider for run_scan_once progress + 60-day backtest suite
    df_15m = _make_coiled_breakout_df(n_trend=350, coil_bars=12)
    # Build 400 daily bars up to today so the 60-day window has signals after EMA200 warmup
    end_d = dt.datetime.now(IST).date()
    idx_1d = pd.bdate_range(end=pd.Timestamp(end_d, tz=IST), periods=400)
    closes = np.linspace(100.0, 260.0, 400)
    df_1d = pd.DataFrame(
        {
            "open": closes - 0.5,
            "high": closes + 0.8,
            "low": closes - 0.8,
            "close": closes,
            "volume": np.full(400, 10000.0),
        },
        index=idx_1d,
    )

    class MockProvider(MarketDataProvider):
        name = "mock"

        def prepare(self, symbols, refresh_cache=False):
            return symbols, []

        def fetch_ohlcv(self, symbol, timeframe, lookback_days, refresh_cache=False, asof=None):
            if timeframe == "1d":
                return df_1d.copy()
            return df_15m.copy()

    prov = MockProvider()
    scan_steps: List[tuple] = []
    run_scan_once(
        prov,
        symbols=["HAL", "TRENT"],
        timeframes=["15m"],
        cfg=CONFIG,
        progress_callback=lambda d, t, s: scan_steps.append((d, t, s)),
    )
    assert scan_steps == [(1, 2, "HAL"), (2, 2, "TRENT")]

    bt_steps: List[tuple] = []
    report_txt, structured = run_backtest_suite(
        prov,
        symbols=["HAL"],
        cfg=CONFIG,
        include_60d=True,
        progress_callback=lambda d, t, lbl: bt_steps.append((d, t, lbl)),
    )
    assert "Full History" in report_txt
    assert "Last 60 Days Report" in report_txt
    assert "full" in structured and "60d" in structured
    assert bt_steps[-1][0] == bt_steps[-1][1]
    if _HAS_LEGACY_DASHBOARD:
        df_60 = backtest_summary_to_dataframe(structured["60d"])
        assert not df_60.empty
        assert "1d" in set(df_60["Timeframe"])


def test_fresh_breakout_rejects_already_broken_out_continuation() -> None:
    df_day1 = _make_coiled_breakout_df(loose_coil=False)
    ev1 = evaluate_latest_bar(df_day1, symbol="FRESH", timeframe="15m", cfg=CONFIG)
    assert ev1 is not None and ev1.passed_required

    # Append a follow-through bar making another new high -> should fail fresh_breakout
    last_ts = df_day1.index[-1]
    next_ts = last_ts + dt.timedelta(minutes=15)
    prev_c = float(df_day1["close"].iloc[-1])
    follow_row = pd.DataFrame(
        {
            "open": [prev_c],
            "high": [prev_c + 1.0],
            "low": [prev_c - 0.1],
            "close": [prev_c + 0.9],
            "volume": [20000.0],
        },
        index=pd.DatetimeIndex([next_ts], name="timestamp"),
    )
    df_day2 = pd.concat([df_day1, follow_row])
    ev2 = evaluate_latest_bar(df_day2, symbol="FRESH", timeframe="15m", cfg=CONFIG)
    assert ev2 is not None
    assert not ev2.passed_required
    assert "fresh_breakout" in ev2.failed_rules


def test_wedge_coil_breakout_passes() -> None:
    # Build a synthetic uptrend + 10-bar converging wedge (lower highs, higher lows, contracting range) + breakout
    n_trend = 225
    n_wedge = 10
    total = n_trend + n_wedge + 1
    idx = _make_timestamps(total, freq="1d")

    opens = np.zeros(total)
    highs = np.zeros(total)
    lows = np.zeros(total)
    closes = np.zeros(total)
    volumes = np.full(total, 10000.0)

    price = 100.0
    for i in range(n_trend):
        c = price + 0.5
        opens[i], highs[i], lows[i], closes[i] = price, c + 1.0, price - 1.0, c
        price = c

    # Flagpole peak at first bar of wedge, then converging lower highs & higher lows
    for j in range(n_wedge):
        i = n_trend + j
        hi = price + 8.0 - j * 0.65
        lo = price - 3.0 + j * 0.25
        mid = (hi + lo) / 2.0
        opens[i], highs[i], lows[i], closes[i] = mid - 0.3, hi, lo, mid + 0.2

    # Breakout bar closes above descending upper trendline and previous high, but still below flagpole peak
    i = total - 1
    bo_c = price + 3.5
    opens[i], highs[i], lows[i], closes[i] = price, bo_c + 0.3, price - 0.2, bo_c

    df_wedge = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": volumes},
        index=idx,
    )
    ev = evaluate_latest_bar(df_wedge, symbol="WEDGE", timeframe="1d", cfg=CONFIG)
    assert ev is not None
    assert ev.passed_required, f"Expected wedge pass, failed: {ev.failed_rules}, details={ev.rule_details}"
    assert ev.setup_type == "wedge"
    assert ev.wedge_coords is not None


@pytest.mark.skipif(not _HAS_LEGACY_DASHBOARD, reason="legacy dashboard deps (streamlit/plotly) not installed in CI")
def test_lightweight_charts_payload_and_watchlist() -> None:
    df_15m = _make_coiled_breakout_df(loose_coil=False)
    ev = evaluate_latest_bar(df_15m, symbol="HAL", timeframe="15m", cfg=CONFIG)
    assert ev is not None

    payload = build_lightweight_chart_payload(df_15m, symbol="HAL", timeframe="15m", cfg=CONFIG, ev=ev)
    assert len(payload) == 2
    price_pane, vol_pane = payload[0], payload[1]
    assert price_pane["series"][0]["type"] == "Candlestick"
    assert isinstance(price_pane["series"][0]["data"][0]["time"], int)
    assert vol_pane["series"][0]["type"] == "Histogram"
    assert len(price_pane["series"]) >= 7  # Candlestick + 4 EMAs + Coil High/Low + Trigger

    watch_df = coiling_watchlist_to_dataframe([ev])
    assert isinstance(watch_df, pd.DataFrame)


def test_pivot_points_and_chart_overlays() -> None:
    # Two sessions: day 1 H=110, L=90, C=100 -> P=100, R1=110, S1=90, R2=120, S2=80
    idx = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-01 09:15", tz=IST),
            pd.Timestamp("2026-12-01 10:15", tz=IST),
            pd.Timestamp("2026-12-02 09:15", tz=IST),
        ]
    )
    df = pd.DataFrame(
        {
            "open": [95.0, 102.0, 101.0],
            "high": [110.0, 105.0, 104.0],
            "low": [90.0, 98.0, 99.0],
            "close": [102.0, 100.0, 103.0],
            "volume": [1000.0, 1200.0, 900.0],
        },
        index=idx,
    )
    piv = compute_pivot_levels(df, "1h", pivot_mode="Auto")
    assert piv is not None
    assert piv["mode"] == "Daily"
    assert piv["P"] == pytest.approx(100.0)
    assert piv["R1"] == pytest.approx(110.0)
    assert piv["S1"] == pytest.approx(90.0)
    assert piv["R2"] == pytest.approx(120.0)
    assert piv["S2"] == pytest.approx(80.0)
    assert compute_pivot_levels(df, "1h", pivot_mode="Off") is None

    if _HAS_LEGACY_DASHBOARD:
        tv_with = build_lightweight_chart_payload(df, "TEST", "1h", CONFIG, pivot_mode="Auto")
        tv_off = build_lightweight_chart_payload(df, "TEST", "1h", CONFIG, pivot_mode="Off")
        assert len(tv_with[0]["series"]) == len(tv_off[0]["series"]) + 5

        fig_with = build_chart_figure(df, "TEST", "1h", CONFIG, pivot_mode="Auto")
        fig_off = build_chart_figure(df, "TEST", "1h", CONFIG, pivot_mode="Off")
        assert len(fig_with.data) == len(fig_off.data) + 5


def _make_provider_with_fake_client(tmp_path: Path, client: Any) -> AngelOneProvider:
    prov = AngelOneProvider(
        cache_dir=tmp_path,
        cache_format="csv",
        rate_limiter=RateLimiter(min_interval_sec=0.0, max_per_second=100, max_per_minute=10000),
        retry_base_delay=0.0,
    )
    prov._api_key = "k"
    prov._client_code = "c"
    prov._pin = "1234"
    prov._totp_secret = "JBSWY3DPEHPK3PXP"
    prov._client = client
    prov._login_date = dt.date(2026, 12, 1)
    prov._jwt_token = "jwt"
    prov._feed_token = "feed"
    prov.symbol_tokens = {"HAL": "2303", "NEWCO": "9999"}
    return prov


def test_daily_refresh_uses_mtime_vs_last_session_close_and_skips_after_holiday(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import providers as prov_mod

    # Dec 1 (Tue) complete, Dec 2 (Wed) holiday, Dec 3 (Thu) scans
    assert last_session_close(dt.datetime(2026, 12, 3, 10, 0, tzinfo=IST)) == dt.datetime(2026, 12, 2, 15, 35, tzinfo=IST)
    assert last_session_close(dt.datetime(2026, 12, 3, 15, 40, tzinfo=IST)) == dt.datetime(2026, 12, 3, 15, 35, tzinfo=IST)

    clock = [dt.datetime(2026, 12, 2, 14, 0, tzinfo=IST)]
    monkeypatch.setattr(prov_mod, "now_ist", lambda: clock[0])

    # Seed partial yesterday (Dec 2) daily bar saved intraday at 14:00
    days = pd.bdate_range("2026-11-15", "2026-12-02", tz=IST)
    df_seed = pd.DataFrame(
        {"open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 1000.0},
        index=days,
    )
    calls = {"1d": 0}

    class FakeClient:
        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            if params["interval"] == "ONE_DAY":
                calls["1d"] += 1
                rows = [
                    [d.strftime("%Y-%m-%dT00:00:00+05:30"), 100.0, 105.0, 99.0, 104.5 if d.date() == dt.date(2026, 12, 2) else 101.0, 2000]
                    for d in days
                ]
                # If intraday on Dec 3, simulate API returning in-progress Dec 3 candle
                if clock[0].date() == dt.date(2026, 12, 3) and clock[0].hour < 16:
                    rows.append(["2026-12-03T00:00:00+05:30", 104.0, 106.0, 103.5, 105.5, 500])
                return {"status": True, "data": rows}
            return {"status": True, "data": []}

        def ltpData(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
            return {"status": False}

    prov = _make_provider_with_fake_client(tmp_path, FakeClient())
    prov._login_date = dt.date(2026, 12, 2)
    prov.cache.save("HAL", "1d", df_seed, mtime=dt.datetime(2026, 12, 2, 14, 0, tzinfo=IST))

    # Next morning Dec 3 09:30 -> partial Dec 2 bar must be refetched and updated (101.0 -> 104.5), and in-progress Dec 3 NOT saved to cache
    clock[0] = dt.datetime(2026, 12, 3, 9, 30, tzinfo=IST)
    prov._login_date = clock[0].date()
    df_morning = prov.fetch_ohlcv("HAL", "1d", lookback_days=30)
    assert calls["1d"] == 1
    assert df_morning.loc[pd.Timestamp("2026-12-02", tz=IST), "close"] == pytest.approx(104.5)
    on_disk = prov.cache.load("HAL", "1d")
    assert on_disk is not None and pd.Timestamp("2026-12-03", tz=IST) not in on_disk.index

    # Post-holiday test: Dec 3 holiday (last bar Dec 2 saved at Dec 2 16:00). Three consecutive scans on Dec 4 -> at most 1 daily REST call!
    prov.cache.save("HAL", "1d", df_seed, mtime=dt.datetime(2026, 12, 2, 16, 0, tzinfo=IST))
    calls["1d"] = 0
    for minute in (15, 30, 45):
        clock[0] = dt.datetime(2026, 12, 4, 10, minute, tzinfo=IST)
        prov._login_date = clock[0].date()
        prov.fetch_ohlcv("HAL", "1d", lookback_days=30)
    assert calls["1d"] <= 1


def test_newly_listed_symbol_backfills_only_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod

    now = dt.datetime(2026, 12, 3, 16, 0, tzinfo=IST)
    monkeypatch.setattr(prov_mod, "now_ist", lambda: now)

    bars_120 = pd.bdate_range(end="2026-12-03", periods=80, tz=IST)  # ~120 calendar days
    full_fetch_calls = {"count": 0}

    class FakeClient:
        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            from_dt = dt.datetime.strptime(params["fromdate"], "%Y-%m-%d %H:%M").replace(tzinfo=IST)
            if (now - from_dt).days > 180:
                full_fetch_calls["count"] += 1
            rows = [[d.strftime("%Y-%m-%dT00:00:00+05:30"), 100.0, 102.0, 99.0, 101.0, 5000] for d in bars_120]
            return {"status": True, "data": rows}

    prov = _make_provider_with_fake_client(tmp_path, FakeClient())
    prov._login_date = now.date()

    # Scan 1: triggers 365-day backfill once and persists history start
    prov.fetch_ohlcv("NEWCO", "1d", lookback_days=365)
    # Scan 2 & 3 on same post-close day: must NOT re-trigger full backfill
    prov.fetch_ohlcv("NEWCO", "1d", lookback_days=365)
    prov.fetch_ohlcv("NEWCO", "1d", lookback_days=365)
    assert full_fetch_calls["count"] == 1

    # Also test YFinanceProvider records history_start and does not re-backfill
    import yfinance as yf

    yf_backfills = {"count": 0}
    raw_df = pd.DataFrame(
        {"Open": 100.0, "High": 102.0, "Low": 99.0, "Close": 101.0, "Volume": 5000.0},
        index=bars_120,
    )

    def fake_download(*args: Any, **kwargs: Any) -> pd.DataFrame:
        if kwargs.get("period") == "365d":
            yf_backfills["count"] += 1
        return raw_df

    monkeypatch.setattr(yf, "download", fake_download)
    yprov = YFinanceProvider(cache_dir=tmp_path)
    yprov.fetch_ohlcv("NEWCO", "1d", lookback_days=365)
    yprov.fetch_ohlcv("NEWCO", "1d", lookback_days=365)
    assert yf_backfills["count"] == 1


def test_final_15m_bar_refetched_if_cached_before_1531(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod

    now = dt.datetime(2026, 12, 3, 15, 35, tzinfo=IST)
    monkeypatch.setattr(prov_mod, "now_ist", lambda: now)

    idx = _make_timestamps(50, freq="15min", start="2026-12-01 09:15")
    # Append 2026-12-03 15:15 bar saved at 15:20 (partial)
    bar_ts = pd.Timestamp("2026-12-03 15:15", tz=IST)
    full_idx = idx.append(pd.DatetimeIndex([bar_ts]))
    df_cached = pd.DataFrame(
        {"open": 100.0, "high": 101.0, "low": 99.5, "close": 100.2, "volume": 1000.0},
        index=full_idx,
    )

    fetches = {"count": 0}

    class FakeClient:
        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            fetches["count"] += 1
            return {"status": True, "data": [["2026-12-03T15:15:00+05:30", 100.0, 102.0, 99.5, 101.8, 3500]]}

    prov = _make_provider_with_fake_client(tmp_path, FakeClient())
    prov._login_date = now.date()
    prov.cache.save("HAL", "15m", df_cached, mtime=dt.datetime(2026, 12, 3, 15, 20, tzinfo=IST))

    df_out = prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert fetches["count"] == 1
    assert df_out.loc[bar_ts, "close"] == pytest.approx(101.8)

    # Now mtime is 15:35 (> 15:31): subsequent call at 15:40 should skip REST
    now = dt.datetime(2026, 12, 3, 15, 40, tzinfo=IST)
    prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert fetches["count"] == 1


def test_error_handling_camelcase_and_no_substring_rate_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod

    now = dt.datetime(2026, 12, 3, 10, 0, tzinfo=IST)
    monkeypatch.setattr(prov_mod, "now_ist", lambda: now)

    for variant in (
        {"status": False, "errorcode": "AG8001", "message": "Invalid Token"},
        {"success": False, "errorCode": "ag8001", "message": "Invalid Token"},
    ):
        assert AngelOneProvider._is_token_error(variant) is True

    for rl_variant in (
        {"status": False, "errorcode": "AB1010", "message": "Exceeding access rate"},
        {"success": False, "errorCode": "ab1010", "message": "Access denied because of exceeding access rate"},
    ):
        assert AngelOneProvider._is_rate_limit_error(rl_variant) is True

    # Order ID 14032 / 14290 must NOT trigger rate limit!
    assert AngelOneProvider._is_rate_limit_error(None, RuntimeError("Order rejected for order id 14032 and 14290")) is False
    http_429 = RuntimeError("Too Many Requests")
    setattr(http_429, "status_code", 429)
    assert AngelOneProvider._is_rate_limit_error(None, http_429) is True

    # End-to-end camelCase AG8001 + camelCase rate-limit retry succeeds
    state = {"calls": 0, "logins": 0}

    class CamelClient:
        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            state["calls"] += 1
            if state["calls"] == 1:
                return {"success": False, "errorCode": "AG8001", "message": "Invalid Token"}
            if state["calls"] == 2:
                return {"success": False, "errorCode": "AB1010", "message": "Exceeding access rate"}
            return {"success": True, "data": [["2026-12-03T09:15:00+05:30", 100, 102, 99, 101, 1000]]}

    prov = _make_provider_with_fake_client(tmp_path, CamelClient())
    prov._login_date = now.date()
    monkeypatch.setattr(prov, "login", lambda force=False: state.__setitem__("logins", state["logins"] + (1 if force else 0)))
    rows = prov._call_get_candle_data({"exchange": "NSE", "symboltoken": "2303", "interval": "FIFTEEN_MINUTE", "fromdate": "2026-12-03 09:15", "todate": "2026-12-03 09:30"})
    assert len(rows) == 1
    assert state["logins"] == 1
    assert state["calls"] == 3


def test_validate_candles_drops_ooh_allows_special_session_and_old_gaps(caplog: pytest.LogCaptureFixture) -> None:
    # 6 weekdays of clean 1h bars, plus an old gap 6 sessions ago (ignored with warning) and a 15:30 stray bar (dropped)
    bars: List[pd.Timestamp] = []
    dates = [dt.date(2026, 11, 23), dt.date(2026, 11, 24), dt.date(2026, 11, 25), dt.date(2026, 11, 26), dt.date(2026, 11, 27), dt.date(2026, 11, 30)]
    for d in dates:
        for h in (9, 10, 11, 12, 13, 14, 15):
            if d == dates[0] and h == 11:
                continue  # older gap (>5 sessions ago)
            bars.append(pd.Timestamp(dt.datetime.combine(d, dt.time(h, 15)), tz=IST))
    # Append stray 15:30 closing print and single bogus Sunday bar
    bars.append(pd.Timestamp("2026-11-30 15:30", tz=IST))
    bars.append(pd.Timestamp("2026-11-29 10:15", tz=IST))
    bars = sorted(bars)

    df = pd.DataFrame(
        {"open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 100.0},
        index=pd.DatetimeIndex(bars),
    )
    caplog.set_level("INFO")
    ok, reason = validate_candles(df, "1h", check_intra_session_gaps=True)
    assert ok, f"Expected validation pass after dropping OOH & ignoring old gap, got: {reason}"
    assert "Dropped 2 out-of-hours" in caplog.text

    # Special Saturday session (multi-bar 09:15..12:15) must also validate cleanly
    sat_bars = [pd.Timestamp(dt.datetime.combine(dt.date(2026, 11, 28), dt.time(h, 15)), tz=IST) for h in (9, 10, 11, 12)]
    df_sat = pd.DataFrame(
        {"open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 500.0},
        index=pd.DatetimeIndex(sat_bars),
    )
    ok_sat, reason_sat = validate_candles(df_sat, "1h", check_intra_session_gaps=True)
    assert ok_sat, reason_sat

    # Hard error on non-positive prices still rejected
    df_bad = df_sat.copy()
    df_bad.iloc[0, df_bad.columns.get_loc("close")] = 0.0
    ok_bad, _ = validate_candles(df_bad, "1h", check_intra_session_gaps=True)
    assert not ok_bad


def test_tick_aggregator_ws_memory_merge_and_sdk_attrs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod
    try:
        from SmartApi.smartWebSocketV2 import SmartWebSocketV2
    except ImportError:
        SmartWebSocketV2 = None

    if SmartWebSocketV2 is not None:
        # SDK private-attribute guard for pinned smartapi-python==1.5.5
        ws_obj = SmartWebSocketV2("jwt", "key", "client", "feed", max_retry_attempt=1)
        for attr in (
            "ROOT_URI",
            "HEART_BEAT_INTERVAL",
            "auth_token",
            "api_key",
            "client_code",
            "feed_token",
            "wsapp",
            "subscribe",
            "close_connection",
            "QUOTE",
            "NSE_CM",
            "_on_open",
            "_on_error",
            "_on_close",
            "_on_data",
            "_on_ping",
            "_on_pong",
        ):
            assert hasattr(ws_obj, attr), f"SmartWebSocketV2 missing expected attribute: {attr}"

    # TickAggregator volume delta + reset handling
    agg = TickAggregator()
    t1 = dt.datetime(2026, 12, 3, 10, 16, tzinfo=IST)
    t2 = dt.datetime(2026, 12, 3, 10, 20, tzinfo=IST)
    t3 = dt.datetime(2026, 12, 3, 10, 31, tzinfo=IST)  # new 15m bar & counter reset test
    agg.on_tick("HAL", {"ltp": 100.0, "volume": 1000.0, "ts": t1})
    agg.on_tick("HAL", {"ltp": 102.0, "volume": 1250.0, "ts": t2})
    agg.on_tick("HAL", {"ltp": 103.0, "volume": 200.0, "ts": t3})  # volume < prev (reset)

    idx = _make_timestamps(40, freq="15min", start="2026-12-01 09:15")
    base_df = pd.DataFrame(
        {"open": 99.0, "high": 100.5, "low": 98.5, "close": 100.0, "volume": 500.0},
        index=idx,
    )
    now = dt.datetime(2026, 12, 3, 10, 35, tzinfo=IST)
    monkeypatch.setattr(prov_mod, "now_ist", lambda: now)

    merged = agg.merge_into_df("HAL", "15m", base_df, now)
    bar_1015 = pd.Timestamp("2026-12-03 10:15", tz=IST)
    bar_1030 = pd.Timestamp("2026-12-03 10:30", tz=IST)
    assert merged.loc[bar_1015, "open"] == pytest.approx(100.0)
    assert merged.loc[bar_1015, "high"] == pytest.approx(102.0)
    # H-08: first cumulative tick (1000) & reset (200) establish baseline only -> deltas are 250 and 0
    assert merged.loc[bar_1015, "volume"] == pytest.approx(250.0)
    assert merged.loc[bar_1030, "close"] == pytest.approx(103.0)
    assert merged.loc[bar_1030, "volume"] == pytest.approx(0.0)

    # Forming bar via WS must NOT be saved to disk cache
    prov = _make_provider_with_fake_client(tmp_path, object())
    prov.use_websocket = True
    prov._ws_updater = object()  # type: ignore[assignment]
    # Include a current-session bar so H-17 bar-date freshness matches 2026-12-03
    base_df.loc[pd.Timestamp("2026-12-03 10:15", tz=IST)] = [99.0, 100.5, 98.5, 100.0, 500.0]
    prov.cache.save("HAL", "15m", base_df, mtime=dt.datetime(2026, 12, 3, 10, 31, tzinfo=IST))
    prov._tick_aggregator.on_tick("HAL", {"ltp": 105.0, "volume": 1500.0, "ts": dt.datetime(2026, 12, 3, 10, 32, tzinfo=IST)})
    prov._tick_aggregator.on_tick("HAL", {"ltp": 106.0, "volume": 1700.0, "ts": dt.datetime(2026, 12, 3, 10, 34, tzinfo=IST)})

    out1 = prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    out2 = prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    # H-08: first tick (1500) sets baseline -> 1700 - 1500 = 200.0 delta
    assert out1.loc[bar_1030, "volume"] == pytest.approx(200.0)
    assert out2.loc[bar_1030, "volume"] == pytest.approx(200.0)  # no duplicate _apply_ws_tick doubling
    disk_df = prov.cache.load("HAL", "15m")
    assert disk_df is not None and bar_1030 not in disk_df.index


def test_bar_boundary_skip_and_batch_ohlc_quotes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod

    clock = [dt.datetime(2026, 12, 3, 10, 20, tzinfo=IST)]
    monkeypatch.setattr(prov_mod, "now_ist", lambda: clock[0])

    idx = _make_timestamps(40, freq="15min", start="2026-12-01 09:15")
    df_seed = pd.DataFrame(
        {"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.5, "volume": 1000.0},
        index=idx,
    )
    # Include a current-session bar so H-17 bar-date freshness matches 2026-12-03
    df_seed.loc[pd.Timestamp("2026-12-03 10:00", tz=IST)] = [100.0, 101.0, 99.0, 100.5, 1000.0]
    quote_chunks: List[int] = []

    class FakeBatchClient:
        def getCandleData(self, params: Dict[str, Any]) -> Dict[str, Any]:
            return {"status": True, "data": [["2026-12-03T10:15:00+05:30", 100.0, 102.0, 99.5, 101.0, 1200]]}

        def getMarketData(self, mode: str, payload: Dict[str, Any]) -> Dict[str, Any]:
            tokens = payload["NSE"]
            quote_chunks.append(len(tokens))
            return {
                "status": True,
                "data": {
                    "fetched": [
                        {"symbolToken": t, "open": 100.0, "high": 105.0, "low": 99.0, "ltp": 104.0, "tradeVolume": 5000}
                        for t in tokens
                    ]
                },
            }

    prov = _make_provider_with_fake_client(tmp_path, FakeBatchClient())
    prov._login_date = clock[0].date()
    prov.cache.save("HAL", "15m", df_seed, mtime=dt.datetime(2026, 12, 3, 10, 16, tzinfo=IST))

    # At 10:20 (cache saved at 10:16 after 10:15:05 boundary): 0 REST calls
    prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert prov.get_scan_stats()["rest_calls"] == 0

    # At 10:30:02 (inside 5s delay): still 0 REST calls; at 10:30:06 -> 1 REST call
    clock[0] = dt.datetime(2026, 12, 3, 10, 30, 2, tzinfo=IST)
    prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert prov.get_scan_stats()["rest_calls"] == 0
    clock[0] = dt.datetime(2026, 12, 3, 10, 30, 6, tzinfo=IST)
    prov.fetch_ohlcv("HAL", "15m", lookback_days=5)
    assert prov.get_scan_stats()["rest_calls"] == 1

    # Batch OHLC quote chunking (75 symbols -> chunks of 50 + 25)
    prov.symbol_tokens = {f"SYM{i}": str(1000 + i) for i in range(75)}
    syms = list(prov.symbol_tokens.keys())
    prov.reset_scan_stats()
    prov.prefetch_scan(syms, ["1d"], {"1d": 30})
    assert quote_chunks == [50, 25]
    assert prov.get_scan_stats()["rest_calls"] == 2

    # Rebuilding daily bar from prefetched cache makes 0 additional REST calls
    days = pd.bdate_range("2026-11-10", "2026-12-02", tz=IST)
    d_df = pd.DataFrame({"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "volume": 1000.0}, index=days)
    out_d = prov._rebuild_forming_daily_bar("SYM0", d_df, clock[0])
    assert out_d.loc[pd.Timestamp("2026-12-03", tz=IST), "close"] == pytest.approx(104.0)
    assert prov.get_scan_stats()["rest_calls"] == 2


def test_yfinance_batch_download_chunks_and_warms_cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import providers as prov_mod
    import yfinance as yf

    now = dt.datetime(2026, 12, 3, 16, 0, tzinfo=IST)
    monkeypatch.setattr(prov_mod, "now_ist", lambda: now)

    days = pd.bdate_range("2026-11-01", "2026-12-03", tz=IST)
    syms = ["HAL", "TCS", "INFY"]
    download_calls: List[Any] = []

    def fake_download(tickers: Any, **kwargs: Any) -> pd.DataFrame:
        download_calls.append((tickers, kwargs.get("group_by"), kwargs.get("threads")))
        cols = pd.MultiIndex.from_product([[f"{s}.NS" for s in syms], ["Open", "High", "Low", "Close", "Volume"]])
        data = np.tile([100.0, 102.0, 99.0, 101.0, 5000.0], (len(days), len(syms)))
        return pd.DataFrame(data, index=days, columns=cols)

    monkeypatch.setattr(yf, "download", fake_download)
    yprov = YFinanceProvider(cache_dir=tmp_path, batch_size=40)
    yprov.prefetch_scan(syms, ["1d"], {"1d": 60})
    assert len(download_calls) == 1
    assert download_calls[0][1] == "ticker"
    assert download_calls[0][2] is True

    # Subsequent fetch_ohlcv reads warmed disk cache with 0 extra yf.download calls
    for s in syms:
        df = yprov.fetch_ohlcv(s, "1d", lookback_days=60)
        assert not df.empty
    assert len(download_calls) == 1


def test_holiday_detection_distinguishes_errors_from_holidays(tmp_path: Path) -> None:
    assert classify_missing_today_bars({"fetch_successes": 50, "fetch_errors": 0}, saw_today=False) == "holiday"
    assert classify_missing_today_bars({"fetch_successes": 2, "fetch_errors": 48}, saw_today=False) == "error"
    assert classify_missing_today_bars({"fetch_successes": 0, "fetch_errors": 5}, saw_today=False) == "error"
    assert classify_missing_today_bars({"fetch_successes": 10, "fetch_errors": 0}, saw_today=True) == "ok"

    class FailingProvider(MarketDataProvider):
        name = "failing"

        def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
            return symbols, []

        def fetch_ohlcv(self, symbol: str, timeframe: str, lookback_days: int, refresh_cache: bool = False, asof=None):
            raise RuntimeError("session expired boom")

    stats: Dict[str, Any] = {}
    _, _, _, _, saw_today = run_scan_once(
        FailingProvider(),
        symbols=["HAL", "TCS"],
        timeframes=["15m"],
        cfg=CONFIG,
        stats_out=stats,
    )
    assert stats["fetch_errors"] == 2
    assert stats["fetch_successes"] == 0
    assert "session expired boom" in (stats["first_fetch_error"] or "")
    assert classify_missing_today_bars(stats, saw_today) == "error"


def test_signals_log_confirmation_and_faded_transitions(tmp_path: Path) -> None:
    import csv as csv_mod

    df = _make_coiled_breakout_df(loose_coil=False)
    bar_ts = df.index[-1]
    forming_now = bar_ts.to_pydatetime() + dt.timedelta(minutes=5)
    closed_now = bar_ts.to_pydatetime() + dt.timedelta(minutes=20)

    ev_forming = evaluate_latest_bar(df, symbol="HAL", timeframe="15m", cfg=CONFIG, now=forming_now)
    assert ev_forming is not None and ev_forming.passed_required and ev_forming.is_forming
    ev_forming.is_new = True

    ev_fade = evaluate_latest_bar(df, symbol="TCS", timeframe="15m", cfg=CONFIG, now=forming_now)
    assert ev_fade is not None and ev_fade.passed_required and ev_fade.is_forming
    ev_fade.is_new = True

    csv_path = tmp_path / "signals_log.csv"
    recorded: set = set()
    append_signals_log(csv_path, [ev_forming, ev_fade], recorded_keys=recorded, scan_ts=forming_now, cfg=CONFIG)

    with csv_path.open("r", encoding="utf-8") as fh:
        rows = list(csv_mod.DictReader(fh))
    assert len(rows) == 2
    assert all(r["confirmed"] == "False" for r in rows)

    # Bar closes: HAL still passes -> True; TCS pulled back -> faded
    ev_hal_closed = evaluate_latest_bar(df, symbol="HAL", timeframe="15m", cfg=CONFIG, now=closed_now)
    assert ev_hal_closed is not None and ev_hal_closed.passed_required and not ev_hal_closed.is_forming

    df_fade = df.copy()
    df_fade.iloc[-1, df_fade.columns.get_loc("close")] = df_fade.iloc[-2]["close"] * 0.98  # failed close
    ev_tcs_faded = evaluate_latest_bar(df_fade, symbol="TCS", timeframe="15m", cfg=CONFIG, now=closed_now)
    assert ev_tcs_faded is not None and not ev_tcs_faded.passed_required

    transitions = append_signals_log(
        csv_path,
        [ev_hal_closed],
        recorded_keys=recorded,
        scan_ts=closed_now,
        cfg=CONFIG,
        all_evals=[ev_hal_closed, ev_tcs_faded],
    )
    assert len(transitions["confirmed"]) == 1 and transitions["confirmed"][0]["symbol"] == "HAL"
    assert len(transitions["faded"]) == 1 and transitions["faded"][0]["symbol"] == "TCS"

    with csv_path.open("r", encoding="utf-8") as fh:
        rows_after = {r["symbol"]: r for r in csv_mod.DictReader(fh)}
    assert rows_after["HAL"]["confirmed"] == "True"
    assert rows_after["TCS"]["confirmed"] == "faded"


def test_tod_rvol_used_on_forming_bars_and_reported(tmp_path: Path) -> None:
    df = _make_coiled_breakout_df(loose_coil=False)
    bar_ts = df.index[-1]
    # Make today's cumulative 15m volume through bar_ts.time() 3x higher than previous sessions
    df_rvol = df.copy()
    mask_prev = df_rvol.index.date < bar_ts.date()
    mask_today = df_rvol.index.date == bar_ts.date()
    df_rvol.loc[mask_prev, "volume"] = 100.0
    df_rvol.loc[mask_today, "volume"] = 300.0
    # Make the single forming bar's volume smaller than vol_avg20 * 1.5 so raw VolX <= 1.5 while cumulative RVol ~ 3.0!
    df_rvol.iloc[-1, df_rvol.columns.get_loc("volume")] = 50.0

    forming_now = bar_ts.to_pydatetime() + dt.timedelta(minutes=5)
    rvol = compute_same_tod_rvol(df_rvol, bar_ts, sessions=20)
    assert rvol is not None and rvol > 2.0

    ev = evaluate_latest_bar(df_rvol, symbol="HAL", timeframe="15m", cfg=CONFIG, now=forming_now, require_volume=True)
    assert ev is not None
    assert ev.vol_ratio < 1.5  # raw VolX is low
    assert ev.rvol_ratio is not None and ev.rvol_ratio > 2.0
    assert ev.passed_required  # passed via time-of-day RVol!
    assert "RVol" in ev.rule_details["volume"]

    report = format_scan_report({"15m": [ev]}, timeframes=["15m"], cfg=CONFIG)
    assert "VolX" in report and "RVol" in report


def test_parameter_sweep_keeps_config_and_splits_halves() -> None:
    # Verify existing CONFIG thresholds were NOT altered
    assert CONFIG["contraction_ratio_max"] == 1.05
    assert CONFIG["timeframes"]["1h"]["coil_max_range_pct"] == 3.5
    assert CONFIG["timeframes"]["15m"]["coil_max_range_pct"] == 1.5

    class MockSweepProvider(MarketDataProvider):
        name = "mock_sweep"

        def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
            return symbols, []

        def fetch_ohlcv(self, symbol: str, timeframe: str, lookback_days: int, refresh_cache: bool = False, asof=None):
            base = _make_coiled_breakout_df(n_trend=350, loose_coil=False)
            tail_idx = _make_timestamps(len(base) + 10, freq="15min", start="2026-10-01 09:15")[-10:]
            last_c = float(base["close"].iloc[-1])
            tail_df = pd.DataFrame(
                {
                    "open": [last_c + i * 0.5 for i in range(10)],
                    "high": [last_c + i * 0.5 + 1.0 for i in range(10)],
                    "low": [last_c + i * 0.5 - 0.5 for i in range(10)],
                    "close": [last_c + (i + 1) * 0.5 for i in range(10)],
                    "volume": [1000.0] * 10,
                },
                index=tail_idx,
            )
            return pd.concat([base, tail_df])

    report, structured = run_parameter_sweep(MockSweepProvider(), symbols=["HAL"], timeframes=["15m"])
    assert "First-Half vs Second-Half Split" in report
    assert "H1_N" in report and "H2_N" in report
    assert "15m" in structured and len(structured["15m"]) == 4 * 3  # 4 contraction_ratios x 3 15m widths


def test_backtest_next_open_cost_dedup_ci_nifty_and_overnight_gap_split() -> None:
    from screener import _compute_forward_frame

    # 1. Entry mode next_open vs close + cost_bps + ExclGap across overnight gap
    idx = pd.DatetimeIndex(
        [
            pd.Timestamp("2026-12-01 15:00", tz=IST),
            pd.Timestamp("2026-12-01 15:15", tz=IST),
            pd.Timestamp("2026-12-02 09:15", tz=IST),  # +10% overnight gap from Dec 1 15:15 close!
            pd.Timestamp("2026-12-02 09:30", tz=IST),
        ]
    )
    df_gap = pd.DataFrame(
        {
            "open": [100.0, 100.0, 110.0, 112.0],
            "high": [101.0, 101.0, 113.0, 115.0],
            "low": [99.0, 99.0, 109.0, 111.0],
            "close": [100.0, 100.0, 112.0, 114.0],
            "volume": [1000.0] * 4,
        },
        index=idx,
    )
    fwd_open = _compute_forward_frame(df_gap, "15m", horizons=(1, 2), entry_mode="next_open", cost_bps=10.0)
    fwd_close = _compute_forward_frame(df_gap, "15m", horizons=(1, 2), entry_mode="close", cost_bps=0.0)
    # Signal at idx=1 (Dec 1 15:15 close=100, open[2]=110 -> close[2]=112 -> +1.818% - 0.10% = +1.718%)
    assert fwd_open["ret_1"].iloc[1] == pytest.approx(((112.0 - 110.0) / 110.0 * 100.0) - 0.10, abs=1e-4)
    # Close entry includes overnight gap (+12.0% gross) while ExclGap isolates intraday move (+1.818%)
    assert fwd_close["ret_1"].iloc[1] == pytest.approx(12.0, abs=1e-4)
    assert fwd_close["ret_excl_gap_1"].iloc[1] == pytest.approx((112.0 / 110.0 - 1.0) * 100.0, abs=1e-4)

    # 2. Dedup window, CI95, N<30 warning, survivorship warning, Nifty benchmark relative return
    df_15m = _make_coiled_breakout_df(n_trend=350, coil_bars=12)
    tail_idx = _make_timestamps(len(df_15m) + 15, freq="15min", start="2026-10-01 09:15")[-15:]
    last_c = float(df_15m["close"].iloc[-1])
    tail_df = pd.DataFrame(
        {
            "open": [last_c + i * 0.4 for i in range(15)],
            "high": [last_c + i * 0.4 + 0.8 for i in range(15)],
            "low": [last_c + i * 0.4 - 0.2 for i in range(15)],
            "close": [last_c + (i + 1) * 0.4 for i in range(15)],
            "volume": [1000.0] * 15,
        },
        index=tail_idx,
    )
    full_15m = pd.concat([df_15m, tail_df])
    nifty_flat = full_15m.copy()
    nifty_flat[["open", "high", "low", "close"]] = 24000.0  # 0% benchmark move

    class BtMockProvider(MarketDataProvider):
        name = "mock_bt"

        def prepare(self, symbols: List[str], refresh_cache: bool = False):
            return symbols, []

        def fetch_ohlcv(self, symbol: str, timeframe: str, lookback_days: int, refresh_cache: bool = False, asof=None):
            if symbol == "^NSEI":
                return nifty_flat.copy()
            return full_15m.copy()

    report_txt, structured = run_backtest_suite(
        BtMockProvider(),
        symbols=["HAL"],
        cfg=CONFIG,
        include_60d=False,
        custom_window_days=365,
        entry_mode="next_open",
        cost_bps=25.0,
    )
    assert "survivorship bias" in report_txt.lower()
    assert "CI95=[" in report_txt
    assert "low sample" in report_txt.lower()
    assert "vsNifty=" in report_txt
    assert "ExclGap=" in report_txt
    sig_15m = structured["custom"]["timeframes"]["15m"]["variants"]["With Coil Rules"]["signal"]
    assert sig_15m["count"] <= 2  # dedup window collapsed clustered adjacent bars
    assert sig_15m["low_sample_warning"] is True


def test_dashboard_config_drift_fno_fallback_rvol_columns_and_scrip_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import providers as prov_mod

    if _HAS_LEGACY_DASHBOARD:
        from dashboard import _build_runtime_config, config_differs
        import dashboard as dash_mod

        # 1. Config-drift detection
        cfg_a = _build_runtime_config("both", "range", 1.05, 0.70, False, True, 1.5, 3.5, 13.0)
        cfg_b = _build_runtime_config("wedge", "range", 0.90, 0.70, False, True, 1.5, 3.5, 13.0)
        assert config_differs(None, cfg_a) is False
        assert config_differs(cfg_a, cfg_a) is False
        assert config_differs(cfg_a, cfg_b) is True

        # 2. NSE F&O download failure falls back gracefully with clear warning
        monkeypatch.setattr(dash_mod, "fetch_nse_fno_symbols", lambda output_path=None: (_ for _ in ()).throw(RuntimeError("NSE 403")))
        warns: List[str] = []
        fallback_syms = resolve_universe("NSE F&O", fno_path=tmp_path / "missing_fno.txt", warnings_out=warns)
        assert len(fallback_syms) > 0
        assert any("NSE F&O download failed" in w for w in warns)

        # 3. evals_to_dataframe & coiling_watchlist_to_dataframe include Status & RVol
        df = _make_coiled_breakout_df(loose_coil=False)
        ev = evaluate_latest_bar(df, "HAL", "15m", CONFIG, now=df.index[-1].to_pydatetime() + dt.timedelta(minutes=5))
        assert ev is not None
        pass_df = evals_to_dataframe([ev])
        assert "Status" in pass_df.columns and "RVol" in pass_df.columns
        assert pass_df["Status"].iloc[0] == "Forming"

    # 4. In-memory date-keyed scrip master cache avoids re-reading JSON on repeated calls
    today = prov_mod.now_ist().date()
    master_file = tmp_path / "scrip_master.json"
    fake_payload = [{"exch_seg": "NSE", "symbol": f"SYM{i}-EQ", "token": str(1000 + i)} for i in range(120)]
    import json

    master_file.write_text(json.dumps(fake_payload), encoding="utf-8")
    read_calls = {"n": 0}
    orig_read_text = Path.read_text

    def counted_read_text(self: Path, *args: Any, **kwargs: Any) -> str:
        if self == master_file:
            read_calls["n"] += 1
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counted_read_text)
    prov_mod._SCRIP_MASTER_MEM_CACHE.clear()
    m1 = prov_mod.load_or_refresh_scrip_master(tmp_path)
    m2 = prov_mod.load_or_refresh_scrip_master(tmp_path)
    assert m1["SYM0"] == "1000" and m2["SYM0"] == "1000"
    assert read_calls["n"] == 1
    assert (str(tmp_path.resolve()), today) in prov_mod._SCRIP_MASTER_MEM_CACHE


def test_secret_redaction_filter_masks_credentials_and_tokens(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    import logging
    from providers import SecretRedactionFilter, install_secret_redaction_filter, register_secret

    monkeypatch.setenv("ANGEL_API_KEY", "SECRET_API_KEY_9876")
    monkeypatch.setenv("ANGEL_PIN", "9876")
    monkeypatch.setenv("ANGEL_TOTP_SECRET", "JBSWY3DPEHPK3PXP")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11")
    register_secret("LIVE_FEED_TOKEN_XYZ")
    install_secret_redaction_filter()

    sdk_logger = logging.getLogger("SmartApi")
    with caplog.at_level(logging.INFO):
        sdk_logger.info(
            "headers x-api-key=SECRET_API_KEY_9876 Authorization: Bearer eyJhbGci.payload.sig "
            "totp=654321 pin=9876 feed_token=LIVE_FEED_TOKEN_XYZ "
            "https://api.telegram.org/bot123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11/sendMessage"
        )
    msg = caplog.text
    for leak in (
        "SECRET_API_KEY_9876",
        "eyJhbGci.payload.sig",
        "654321",
        "LIVE_FEED_TOKEN_XYZ",
        "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    ):
        assert leak not in msg, f"Secret leaked in log output: {leak}"
    assert "[REDACTED]" in msg

    # Verify SRI integrity attribute present on html2canvas in dashboard source
    dash_src = (Path(__file__).resolve().parent.parent / "legacy" / "dashboard.py").read_text(encoding="utf-8")
    assert 'integrity="sha384-' in dash_src
    assert "time.sleep(" not in dash_src


def test_watchlist_freshness_readiness_stop_risk_coil_badge_and_confluence() -> None:
    from export_site import compute_confluence_map as export_confluence_map

    # 1. Passing breakout populates Stop, Risk%, Coil badge (TIGHT/WIDE), DryVol, and Confluence
    df_tight = _make_coiled_breakout_df(loose_coil=False)
    ev_tight = evaluate_latest_bar(df_tight, "HAL", "15m", CONFIG)
    assert ev_tight is not None and ev_tight.passed_required
    assert ev_tight.is_tight_coil is True
    assert ev_tight.coil_low > 0 and 0 < ev_tight.risk_pct < 5.0

    # Wide breakout when require_coil=False shows WIDE badge cleanly
    df_wide = _make_coiled_breakout_df(loose_coil=True)
    cfg_wide = {
        **CONFIG,
        "timeframes": {
            **CONFIG["timeframes"],
            "15m": {**CONFIG["timeframes"]["15m"], "require_coil": False, "coil_max_range_pct": 1.0, "max_ext_ema21_pct": 5.0},
        },
    }
    ev_wide = evaluate_latest_bar(df_wide, "WIDECO", "15m", cfg_wide)
    assert ev_wide is not None and ev_wide.passed_required and ev_wide.is_tight_coil is False

    site_conf = export_confluence_map({"15m": [ev_tight], "1h": [ev_tight]}, current_tf="15m")
    assert site_conf["HAL"] == "1h"

    if _HAS_LEGACY_DASHBOARD:
        from dashboard import compute_confluence_map

        conf_map = compute_confluence_map({"15m": [ev_tight], "1h": [ev_tight]}, current_tf="15m")
        assert conf_map["HAL"] == "1h:PASS"
        df_out = evals_to_dataframe([ev_tight, ev_wide], confluence_by_sym=conf_map)
        by_sym = df_out.set_index("Symbol")
        assert by_sym.loc["HAL", "Coil"] == "TIGHT"
        assert by_sym.loc["WIDECO", "Coil"] == "WIDE"
        assert by_sym.loc["HAL", "Confluence"] == "1h:PASS"
        assert "Stop" in df_out.columns and "Risk%" in df_out.columns and "DryVol" in df_out.columns

    # 2. Watchlist setup with quiet coil volume (< baseline) gets DryVol & Readiness, while stale prior-breakout is excluded
    df_watch = _make_coiled_breakout_df(loose_coil=False).copy()
    # Lower last close just below trigger (within 2%) while keeping coil intact
    trigger_lvl = float(df_watch["high"].iloc[-41:-1].max())
    df_watch.iloc[-1, df_watch.columns.get_loc("close")] = trigger_lvl * 0.995
    df_watch.iloc[-1, df_watch.columns.get_loc("high")] = trigger_lvl * 0.998
    df_watch.iloc[-1, df_watch.columns.get_loc("low")] = trigger_lvl * 0.990
    # Lower coil volume vs baseline to test DryVol
    df_watch.iloc[-43:-13, df_watch.columns.get_loc("volume")] = 5000.0
    df_watch.iloc[-13:-1, df_watch.columns.get_loc("volume")] = 2000.0
    cfg_horiz = {**CONFIG, "breakout_mode": "horizontal"}
    ev_w = evaluate_latest_bar(df_watch, "APOL", "15m", cfg_horiz)
    assert ev_w is not None and ev_w.is_coiling_watchlist
    assert ev_w.coil_dry_vol is True
    assert ev_w.readiness_score >= 2

    if _HAS_LEGACY_DASHBOARD:
        watch_df = coiling_watchlist_to_dataframe([ev_w], confluence_by_sym={"APOL": "1h:WATCH"})
        assert watch_df.iloc[0]["Confluence"] == "1h:WATCH"
        assert str(watch_df.iloc[0]["Ready"]).endswith("/4")
        assert str(watch_df.iloc[0]["DryVol"]).startswith("Yes")

    # 3. Stale prior breakout inside fresh_breakout_lookback is excluded from Watchlist
    df_stale = df_watch.copy()
    df_stale.iloc[-3, df_stale.columns.get_loc("close")] = trigger_lvl * 1.01  # broke out 2 bars ago
    ev_stale = evaluate_latest_bar(df_stale, "MARICO", "15m", cfg_horiz)
    assert ev_stale is not None and ev_stale.is_fresh is False
    assert ev_stale.is_coiling_watchlist is False


def test_bse_suffix_young_ipo_3_to_n_coil_and_separate_universes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import providers as prov_mod
    from providers import format_yf_ticker, fetch_nse_all_equity_symbols, fetch_nse_young_ipo_symbols

    # 1. Yahoo ticker formatting preserves .BO and ^indices while adding .NS only when unsuffixed
    assert format_yf_ticker("HAL") == "HAL.NS"
    assert format_yf_ticker("PPEL.BO") == "PPEL.BO"
    assert format_yf_ticker("^NSEI") == "^NSEI"

    # 2. Young IPO 1d evaluation (<210 bars, >=60 bars) + 3..N adaptive coil window
    idx_ipo = pd.bdate_range("2026-08-01", periods=86, tz=IST)
    closes = np.linspace(500.0, 900.0, 86)
    opens = closes - 3.0
    highs = closes + 5.0
    lows = closes - 5.0
    vols = np.full(86, 50000.0)
    # Two sharp bars at -10, -9 before an 8-bar tight coil (-8..-1 excluded by breakout bar)
    highs[-10] = closes[-10] + 60.0
    lows[-10] = closes[-10] - 60.0
    highs[-9] = closes[-9] + 55.0
    lows[-9] = closes[-9] - 55.0
    # Tight 7-bar coil right before breakout
    base_c = closes[-9] + 30.0
    for j in range(-8, -1):
        opens[j] = base_c - 1.0
        closes[j] = base_c + 1.0
        highs[j] = base_c + 4.0
        lows[j] = base_c - 4.0
        vols[j] = 20000.0
    # Breakout bar
    prev_hi = float(np.max(highs[-61:-1]))
    opens[-1] = base_c
    lows[-1] = base_c - 2.0
    closes[-1] = max(base_c + 15.0, prev_hi + 2.0)
    highs[-1] = closes[-1] + 2.0
    vols[-1] = 100000.0

    df_ipo = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=idx_ipo,
    )
    ev_ipo = evaluate_latest_bar(df_ipo, "PPEL.BO", "1d", CONFIG)
    assert ev_ipo is not None
    assert ev_ipo.passed_required
    assert 3 <= ev_ipo.coil_bars < 10
    assert ev_ipo.is_tight_coil is True

    # 3. EQUITY_L.csv parser separates All NSE EQ vs Young IPOs without touching F&O
    sample_csv = [
        ["SYMBOL", "NAME OF COMPANY", " SERIES", " DATE OF LISTING", " PAID UP VALUE", " MARKET LOT", " ISIN NUMBER", " FACE VALUE"],
        ["OLDCO", "Old Co Ltd", "EQ", "01-JAN-2015", "10", "1", "INE1", "10"],
        ["NEWIPO", "New IPO Ltd", "EQ", "01-OCT-2026", "10", "1", "INE2", "10"],
        ["SMESTOCK", "SME Ltd", "SM", "01-NOV-2026", "10", "1", "INE3", "10"],
    ]
    monkeypatch.setattr(prov_mod, "_fetch_nse_equity_rows", lambda timeout=25: sample_csv)
    all_path = tmp_path / "all_nse.txt"
    ipo_path = tmp_path / "young_ipo.txt"
    assert fetch_nse_all_equity_symbols(output_path=all_path) == ["NEWIPO", "OLDCO"]
    assert fetch_nse_young_ipo_symbols(output_path=ipo_path) == ["NEWIPO"]
    if _HAS_LEGACY_DASHBOARD:
        assert resolve_universe("All NSE Stocks", fno_path=all_path) == ["NEWIPO", "OLDCO"]
        assert resolve_universe("Young IPOs (< 1 Year)", fno_path=ipo_path) == ["NEWIPO"]
    # Verify sidebar remains clean (no extra sliders added)
    assert "coil_min_bars" not in (Path(__file__).resolve().parent.parent / "legacy" / "dashboard.py").read_text(encoding="utf-8")


def test_export_site_generates_summary_and_charts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import export_site

    idx = pd.bdate_range("2025-10-01", periods=250, tz=IST)
    closes = np.linspace(100.0, 220.0, 250)
    opens = closes - 0.5
    highs = closes + 1.5
    lows = closes - 1.5
    vols = np.full(250, 100000.0)
    # 7-bar tight coil followed by a clean breakout
    base = 220.0
    for j in range(-8, -1):
        opens[j] = base - 0.3
        closes[j] = base + 0.3
        highs[j] = base + 0.8
        lows[j] = base - 0.8
        vols[j] = 35000.0
    prev_hi = float(np.max(highs[-61:-1]))
    opens[-1] = base
    lows[-1] = base - 0.4
    closes[-1] = max(base + 3.0, prev_hi + 1.0)
    highs[-1] = closes[-1] + 0.5
    vols[-1] = 220000.0

    df_synth = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=idx,
    )

    class _StubProvider:
        def reset_scan_stats(self):
            pass

        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}

        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []

        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if timeframe == "1d" and symbol == "COILBK":
                return df_synth.copy()
            return pd.DataFrame()

    # Pre-seed stale chart file to confirm exporter prunes outdated charts
    out_dir = tmp_path / "site_data"
    stale = out_dir / "charts" / "STALECO.json"
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_text("{}", encoding="utf-8")

    monkeypatch.setattr(export_site, "now_ist", lambda: idx[-1].to_pydatetime().replace(hour=16, minute=0))
    summary = export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1d",),
        explicit_symbols=("COILBK",),
        provider=_StubProvider(),
        bars_to_show=60,
    )

    assert (out_dir / "summary.json").exists()
    assert not stale.exists(), "Stale chart JSON files should be pruned"
    assert summary["results"]["1d"]["breakout_count"] == 1
    assert summary["results"]["1d"]["breakouts"][0]["symbol"] == "COILBK"

    chart_file = out_dir / "charts" / "COILBK.json"
    assert chart_file.exists()
    chart_json = json.loads(chart_file.read_text(encoding="utf-8"))
    tf_1d = chart_json["timeframes"]["1d"]
    assert tf_1d.get("fmt") == "c2"
    assert len(tf_1d["bars"]) == 60
    assert any(b[6] is not None for b in tf_1d["bars"])  # ema9 populated
    assert tf_1d["pivots"] is not None
    assert tf_1d["coil_box"] is not None
    assert tf_1d["eval"]["passed_required"] is True


def test_phase1_volume_consistency_signals_dedup_and_summary_rules(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import csv
    import export_site

    # 1. Volume rule consistency: optional volume failure uses WARN (optional), never FAIL unless require_volume=True
    df_bk = _make_coiled_breakout_df(n_trend=230, coil_bars=12)
    df_bk.iloc[-1, df_bk.columns.get_loc("volume")] = float(df_bk["volume"].iloc[-20:-1].mean() * 0.5)
    ev_opt = evaluate_latest_bar(df_bk, "VOLOPT", "15m", CONFIG, require_volume=False)
    assert ev_opt is not None
    assert ev_opt.passed_required is True
    assert "volume" not in ev_opt.failed_rules
    assert ev_opt.rule_details["volume"].startswith("WARN (optional)")

    ev_req = evaluate_latest_bar(df_bk, "VOLREQ", "15m", CONFIG, require_volume=True)
    assert ev_req is not None
    assert ev_req.passed_required is False
    assert "volume" in ev_req.failed_rules
    assert ev_req.rule_details["volume"].startswith("FAIL")

    # 2. signals_log.csv deduplicates existing duplicate rows on load + prevents re-appending
    log_csv = tmp_path / "signals_log.csv"
    log_csv.write_text(
        "timestamp,timeframe,symbol,close,confirmed\n"
        "2026-12-03 00:00:00+0530,1d,SONACOMS,966.55,True\n"
        "2026-12-03 00:00:00+0530,1d,SONACOMS,967.45,False\n"
        "2026-12-04 15:00:00+0530,15m,BSE,4126.90,\n",
        encoding="utf-8",
    )
    append_signals_log(log_csv, evals=[], cfg=CONFIG)
    deduped = list(csv.DictReader(log_csv.open(encoding="utf-8")))
    assert len(deduped) == 2
    assert deduped[0]["symbol"] == "SONACOMS" and deduped[0]["confirmed"] == "True"
    assert deduped[1]["symbol"] == "BSE" and deduped[1]["confirmed"] == "True"

    # 3. summary.json metadata: rules, evaluated_count, skipped_symbols, generated_at_utc, breakout status
    class _StubProvider2:
        def reset_scan_stats(self):
            pass

        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}

        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []

        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if timeframe == "15m" and symbol == "VOLOPT":
                return df_bk.copy()
            return pd.DataFrame()

    now_closed = df_bk.index[-1].to_pydatetime() + dt.timedelta(minutes=20)
    monkeypatch.setattr(export_site, "now_ist", lambda: now_closed)
    sent_alerts: List[str] = []
    monkeypatch.setattr(export_site, "send_telegram_alert", lambda txt: sent_alerts.append(txt) or True)
    summary = export_site.run_export(
        output_dir=tmp_path / "site_data",
        base_dir=tmp_path,
        timeframes=("15m",),
        explicit_symbols=("VOLOPT", "MISSINGCO"),
        provider=_StubProvider2(),
        bars_to_show=60,
    )
    assert summary["evaluated_count"] == 1
    assert summary["skipped_count"] == 1
    assert summary["skipped_symbols"] == ["MISSINGCO"]
    assert summary["generated_at_utc"].endswith("Z")
    assert "rules" in summary and len(summary["rules"]["rules"]) == 9
    assert "Ready" in summary["rules"]["terms"]
    bk_row = summary["results"]["15m"]["breakouts"][0]
    assert bk_row["status"] == "triggered_today"
    assert not sent_alerts  # first export creates baseline summary without spamming

    # Second run with a newly appearing breakout sends Telegram alert cleanly
    class _StubProvider3(_StubProvider2):
        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if timeframe == "15m" and symbol in ("VOLOPT", "NEWBK"):
                return df_bk.copy()
            return pd.DataFrame()

    summary2 = export_site.run_export(
        output_dir=tmp_path / "site_data",
        base_dir=tmp_path,
        timeframes=("15m",),
        explicit_symbols=("VOLOPT", "NEWBK"),
        provider=_StubProvider3(),
        bars_to_show=60,
    )
    assert len(sent_alerts) == 1
    assert "NEWBK" in sent_alerts[0] and "Risk <b>" in sent_alerts[0]
    assert summary2["evaluated_count"] == 2


def test_phase8_rsi_targets_nifty_rs_outcomes_and_daily_wrap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import export_site

    df_bk = _make_coiled_breakout_df(n_trend=230, coil_bars=12)
    # Match 1d dates cleanly against ^NSEI flat benchmark
    idx_1d = pd.bdate_range(end="2026-12-09", periods=len(df_bk), tz=IST)
    df_sym_1d = df_bk.copy()
    df_sym_1d.index = idx_1d
    df_nifty_1d = pd.DataFrame(
        {
            "open": [100.0] * len(idx_1d),
            "high": [101.0] * len(idx_1d),
            "low": [99.0] * len(idx_1d),
            "close": [100.0] * len(idx_1d),
            "volume": [1_000_000.0] * len(idx_1d),
        },
        index=idx_1d,
    )

    # Historical winning signal 8 bars ago in signals_log.csv
    sig_bar = idx_1d[-9]
    sig_close = float(df_sym_1d.loc[sig_bar, "close"])
    (tmp_path / "signals_log.csv").write_text(
        f"timestamp,timeframe,symbol,close,confirmed\n{sig_bar.strftime('%Y-%m-%d 00:00:00+0530')},1d,COILBK,{sig_close:.2f},True\n",
        encoding="utf-8",
    )

    class _StubRsProvider:
        name = "stub"

        def reset_scan_stats(self):
            pass

        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}

        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []

        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if timeframe == "1d":
                if symbol == "^NSEI":
                    return df_nifty_1d.copy()
                if symbol == "COILBK":
                    return df_sym_1d.copy()
            return pd.DataFrame()

    # Seed prior summary so Telegram new breakout + daily wrap fire cleanly on post-close Wednesday 15:45 IST
    out_dir = tmp_path / "site_data"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "summary.json").write_text(
        json.dumps({"results": {"1d": {"breakouts": [{"symbol": "OTHER", "timestamp": "2026-12-08"}]}}, "daily_summary_date": "2026-12-08"}),
        encoding="utf-8",
    )
    alerts: List[str] = []
    import screener as scr_mod
    fake_now = dt.datetime(2026, 12, 9, 15, 45, tzinfo=IST)
    monkeypatch.setattr(export_site, "send_telegram_alert", lambda txt: alerts.append(txt) or True)
    monkeypatch.setattr(export_site, "now_ist", lambda: fake_now)
    monkeypatch.setattr(scr_mod, "now_ist", lambda: fake_now)

    summary = export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1d",),
        explicit_symbols=("COILBK",),
        provider=_StubRsProvider(),
        bars_to_show=60,
    )

    bk = summary["results"]["1d"]["breakouts"][0]
    assert bk["rsi14"] is not None and 0.0 <= bk["rsi14"] <= 100.0
    assert bk["target_2r"] > bk["close"]
    assert bk["target_3r"] > bk["target_2r"]
    assert bk["rs_nifty_pct"] is not None
    assert summary["signal_outcomes"]["evaluated_signals"] == 2
    assert summary["signal_outcomes"]["by_timeframe"]["1d"]["count"] == 1
    assert summary["daily_summary_date"] == "2026-12-09"
    assert len(alerts) == 2
    assert "@tradematricx" in alerts[0] and "2R <b>" in alerts[0]
    assert "Daily Close Wrap" in alerts[1]

    chart_json = json.loads((out_dir / "charts" / "COILBK.json").read_text(encoding="utf-8"))
    tf_1d = chart_json["timeframes"]["1d"]
    assert tf_1d.get("fmt") == "c2"
    assert any(b[10] is not None for b in tf_1d["bars"])  # rsi14 populated


def test_phase9_high52w_early_entries_and_earnings_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import export_site

    # 1D frame: coiling watchlist (bar right before breakout, dist ~1.75% below 60bH)
    df_1d = _make_coiled_breakout_df(n_trend=230, coil_bars=12).iloc[:-1].copy()
    idx_1d = pd.bdate_range(end="2026-12-09", periods=len(df_1d), tz=IST)
    df_1d.index = idx_1d

    # 15M frame: active breakout
    df_15m = _make_coiled_breakout_df(n_trend=230, coil_bars=12)

    # Seed cache/earnings.json with 1 symbol reporting in 3 days and 1 far away (30d)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    (cache_dir / "earnings.json").write_text(
        json.dumps(
            {
                "EARLYCO": {"checked": "2026-12-09", "date": "2026-12-12"},
                "FARCO": {"checked": "2026-12-09", "date": "2027-01-10"},
            }
        ),
        encoding="utf-8",
    )

    class _StubEarlyProvider:
        name = "stub"

        def reset_scan_stats(self):
            pass

        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}

        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []

        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if symbol == "EARLYCO":
                if timeframe == "1d":
                    return df_1d.copy()
                if timeframe == "15m":
                    return df_15m.copy()
            return pd.DataFrame()

    monkeypatch.setattr(export_site, "now_ist", lambda: dt.datetime(2026, 12, 9, 15, 45, tzinfo=IST))
    summary = export_site.run_export(
        output_dir=tmp_path / "site_data",
        base_dir=tmp_path,
        timeframes=("1d", "15m"),
        explicit_symbols=("EARLYCO",),
        provider=_StubEarlyProvider(),
        bars_to_show=60,
    )

    wl_1d = summary["results"]["1d"]["watchlist"][0]
    assert wl_1d["symbol"] == "EARLYCO"
    assert wl_1d["high_52w"] == pytest.approx(round(float(df_1d["high"].max()), 2))
    assert wl_1d["pct_from_52w_high"] <= 0.0
    assert wl_1d["earnings_days"] == 3
    assert wl_1d["earnings_date"] == "2026-12-12"
    assert wl_1d["early_entry_tfs"] == ["15m"]

    assert len(summary["early_entries"]) == 1
    ee = summary["early_entries"][0]
    assert ee["symbol"] == "EARLYCO" and ee["trigger_tf"] == "15m" and ee["earnings_days"] == 3

    earn_far = export_site._resolve_earnings_map(["FARCO"], cache_dir, _StubEarlyProvider(), dt.date(2026, 12, 9))
    assert earn_far == {}


def test_phase10_7d_forward_testing_trades(tmp_path):
    """7-day forward testing ledger computes SL, 2R target, % gain after BO, and hit outcomes."""
    import export_site

    dates = pd.bdate_range("2026-10-01", periods=30, tz=IST)

    def _make_1d_bars(coil_low: float, trig_close: float, post_closes, post_highs, post_lows):
        rows = []
        for i, d in enumerate(dates):
            if i < 15:
                rows.append((100.0, 102.0, 99.0, 101.0, 100000))
            elif i < 20:
                rows.append((coil_low + 1.0, coil_low + 3.0, coil_low, coil_low + 2.0, 80000))
            elif i == 20:
                rows.append((trig_close - 2.0, trig_close + 0.5, trig_close - 2.5, trig_close, 250000))
            else:
                k = i - 21
                if k < len(post_closes):
                    rows.append((post_closes[k] - 0.5, post_highs[k], post_lows[k], post_closes[k], 150000))
                else:
                    rows.append((trig_close, trig_close + 1.0, trig_close - 0.5, trig_close, 120000))
        return pd.DataFrame(rows, index=dates, columns=["open", "high", "low", "close", "volume"])

    # TARGETWIN: SL=98.0, price=104.0 -> 2R target=116.0. Day 3 hits 117.0!
    df_win = _make_1d_bars(
        98.0,
        104.0,
        [106.0, 109.0, 115.0, 114.0, 116.0, 118.0, 120.0],
        [107.0, 110.0, 117.0, 116.0, 117.0, 119.0, 121.0],
        [103.0, 105.0, 108.0, 112.0, 113.0, 115.0, 117.0],
    )
    # SLHIT: SL=96.0, price=102.0 -> 2R target=114.0. Day 2 hits low 95.0!
    df_sl = _make_1d_bars(
        96.0,
        102.0,
        [101.0, 96.0, 95.0, 97.0, 98.0, 97.5, 96.5],
        [102.5, 101.0, 97.0, 98.5, 99.0, 98.5, 97.5],
        [100.0, 95.0, 94.0, 95.5, 96.5, 96.0, 95.5],
    )
    # OPEN2D: signal near end with only 2 forward sessions, neither target nor SL hit
    dates_short = dates[:23]
    df_open = _make_1d_bars(
        98.0,
        104.0,
        [105.0, 106.5],
        [106.0, 107.5],
        [103.0, 104.0],
    ).iloc[:23]

    sig_ts_win = dates[20].isoformat()
    sig_ts_open = dates_short[20].isoformat()
    csv_path = tmp_path / "signals_log.csv"
    csv_path.write_text(
        "timestamp,timeframe,symbol,close,breakout_level,stop,coil_width_pct,contraction_ratio,vol_ratio,confirmed\n"
        f"{sig_ts_win},1d,TARGETWIN,104.0,103.0,98.0,3.0,0.7,2.0,True\n"
        f"{sig_ts_win},1d,SLHIT,102.0,101.0,96.0,4.0,0.75,1.8,True\n"
        f"{sig_ts_open},1d,OPEN2D,104.0,103.0,98.0,3.0,0.7,1.9,True\n"
        f"{sig_ts_win},1d,FADEDONE,104.0,103.0,98.0,3.0,0.7,1.9,faded\n",
        encoding="utf-8",
    )

    class _StubFwdProvider:
        def fetch_ohlcv(self, sym, tf, lookback_days=300, refresh_cache=False):
            return {"TARGETWIN": df_win, "SLHIT": df_sl, "OPEN2D": df_open}.get(sym, pd.DataFrame())

    out = export_site.compute_signal_outcomes(
        csv_path,
        recent_rows=[],
        provider=_StubFwdProvider(),
        lookback_map={"1d": 260, "1h": 60, "15m": 25},
        max_eval=20,
    )

    by_sym = {t["symbol"]: t for t in out["forward_trades"]}
    assert set(by_sym.keys()) == {"TARGETWIN", "SLHIT", "OPEN2D"}

    w = by_sym["TARGETWIN"]
    assert w["date"] == dates[20].date().isoformat()
    assert w["price"] == 104.0
    assert w["sl"] == 98.0
    assert w["target"] == 116.0
    assert w["days_tracked"] == 7
    assert w["outcome"] == "TARGET HIT"
    assert w["hit_day"] == 3
    assert w["gain_7d_pct"] == pytest.approx((120.0 / 104.0 - 1.0) * 100.0, abs=0.02)
    assert w["peak_7d_pct"] == pytest.approx((121.0 / 104.0 - 1.0) * 100.0, abs=0.02)

    s = by_sym["SLHIT"]
    assert s["sl"] == 96.0
    assert s["target"] == 114.0
    assert s["outcome"] == "SL HIT"
    assert s["hit_day"] == 2
    assert s["days_tracked"] == 7

    o = by_sym["OPEN2D"]
    assert o["days_tracked"] == 2
    assert o["outcome"] == "TRACKING 2/7"
    assert o["gain_7d_pct"] == pytest.approx((106.5 / 104.0 - 1.0) * 100.0, abs=0.02)

    assert out["overall"]["target_hits"] == 1
    assert out["overall"]["sl_hits"] == 1
    # H-21: only resolved trades (TARGETWIN, SLHIT) count in win_rate_7d_pct -> 1/2 = 50.0%
    assert out["overall"]["win_rate_7d_pct"] == pytest.approx(50.0, abs=0.2)


def test_phase11_weekly_timeframe(tmp_path, monkeypatch):
    """Weekly (1w) bars resample cleanly, respect Friday 15:30 close, avoid Tue-Fri staleness loops, and export."""
    import export_site
    from providers import resample_daily_to_weekly

    # 1. Resampling 5 daily bars of a week into 1 Monday-anchored weekly bar
    days = pd.date_range("2026-12-07 00:00", periods=5, freq="D", tz=IST)
    daily_one_wk = pd.DataFrame(
        {
            "open": [100.0, 102.0, 103.0, 104.0, 106.0],
            "high": [103.0, 105.0, 108.0, 107.0, 111.0],
            "low": [99.0, 101.0, 102.0, 103.0, 105.0],
            "close": [102.0, 103.0, 104.0, 106.0, 110.0],
            "volume": [1000, 1200, 1100, 900, 1500],
        },
        index=days,
    )
    wk_df = resample_daily_to_weekly(daily_one_wk)
    assert len(wk_df) == 1
    assert wk_df.index[0].date() == dt.date(2026, 12, 7)
    assert float(wk_df["open"].iloc[0]) == 100.0
    assert float(wk_df["high"].iloc[0]) == 111.0
    assert float(wk_df["low"].iloc[0]) == 99.0
    assert float(wk_df["close"].iloc[0]) == 110.0
    assert float(wk_df["volume"].iloc[0]) == 5700.0

    # 2. Weekly bar closes Friday 15:30 IST
    w_idx = pd.to_datetime(["2026-11-30", "2026-12-07"]).tz_localize(IST)
    w_two = pd.DataFrame(
        {"open": [100.0, 104.0], "high": [105.0, 112.0], "low": [98.0, 103.0], "close": [104.0, 110.0], "volume": [1000, 1200]},
        index=w_idx,
    )
    assert len(drop_open_bar(w_two, "1w", now=dt.datetime(2026, 12, 10, 14, 0, tzinfo=IST))) == 1
    assert len(drop_open_bar(w_two, "1w", now=dt.datetime(2026, 12, 11, 15, 30, tzinfo=IST))) == 2

    # 3. YFinance _plan_fetch does not consider a Monday-anchored 1w bar stale on Tuesday evening after refresh
    yp = YFinanceProvider(tmp_path / "yf_cache")
    tue_evening = dt.datetime(2026, 12, 8, 16, 0, tzinfo=IST)
    long_w_idx = pd.date_range("2020-01-06", periods=280, freq="W-MON", tz=IST)
    long_w = pd.DataFrame(
        {"open": 100.0, "high": 105.0, "low": 99.0, "close": 102.0, "volume": 50000},
        index=long_w_idx[:-1].append(pd.DatetimeIndex([pd.Timestamp("2026-12-07", tz=IST)])),
    )
    yp.cache.save("WKSYM", "1w", long_w, mtime=tue_evening)
    _, need_bf, need_rec, _ = yp._plan_fetch("WKSYM", "1w", 1800, False, tue_evening, tue_evening)
    assert not need_bf and not need_rec

    # 4. Evaluate weekly coiled breakout + export JSON with "1w"
    wk_dates = pd.date_range("2025-01-06", periods=70, freq="W-MON", tz=IST)
    rows = []
    for i in range(70):
        if i < 63:
            c = 100.0 + i * 1.2
            rows.append((c - 4.0, c + 6.0, c - 6.0, c, 500000))
        elif i < 69:
            rows.append((174.0, 177.0, 171.0, 175.0, 300000))
        else:
            rows.append((175.5, 195.0, 175.0, 194.0, 1400000))
    df_1w = pd.DataFrame(rows, index=wk_dates, columns=["open", "high", "low", "close", "volume"])
    ev_1w = evaluate_latest_bar(df_1w, symbol="WKSYM", timeframe="1w", cfg=CONFIG, now=wk_dates[-1].to_pydatetime() + dt.timedelta(days=5))
    assert ev_1w is not None and ev_1w.passed_required and ev_1w.is_tight_coil

    class _Stub1wProvider:
        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []
        def reset_scan_stats(self):
            pass
        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}
        def prefetch_scan(self, *args, **kwargs):
            pass
        def fetch_ohlcv(self, sym, tf, lookback_days=300, refresh_cache=False, asof=None):
            if sym == "WKSYM" and tf == "1w":
                return df_1w
            return pd.DataFrame()

    import screener as scr_mod
    fake_1w_now = wk_dates[-1].to_pydatetime() + dt.timedelta(days=5)
    monkeypatch.setattr(export_site, "now_ist", lambda: fake_1w_now)
    monkeypatch.setattr(scr_mod, "now_ist", lambda: fake_1w_now)
    monkeypatch.setattr(export_site, "send_telegram_alert", lambda txt: False)
    summary = export_site.run_export(
        output_dir=tmp_path / "site_1w",
        base_dir=tmp_path,
        timeframes=("1w",),
        explicit_symbols=("WKSYM",),
        provider=_Stub1wProvider(),
        bars_to_show=60,
    )
    assert summary["results"]["1w"]["breakout_count"] == 1
    assert summary["results"]["1w"]["breakouts"][0]["symbol"] == "WKSYM"


def test_track_record_chart_json_retained(tmp_path, monkeypatch):
    """Historical Track Record / signals_log symbols keep their chart JSON even when absent from today's tables."""
    import export_site

    dates = pd.bdate_range("2026-10-01", periods=30, tz=IST)
    df_hist = pd.DataFrame(
        {
            "open": [100.0 + i * 0.5 for i in range(30)],
            "high": [102.0 + i * 0.5 for i in range(30)],
            "low": [99.0 + i * 0.5 for i in range(30)],
            "close": [101.0 + i * 0.5 for i in range(30)],
            "volume": [100000] * 30,
        },
        index=dates,
    )
    df_main = _make_coiled_breakout_df(loose_coil=False)
    sig_csv = tmp_path / "signals_log.csv"
    sig_csv.write_text(
        "timestamp,timeframe,symbol,close,breakout_level,stop,coil_width_pct,contraction_ratio,vol_ratio,confirmed\n"
        f"{dates[20].isoformat()},1d,OLDHIST,111.0,110.0,108.0,3.0,0.7,1.8,True\n",
        encoding="utf-8",
    )

    class _StubRetainProvider:
        def prepare(self, symbols, refresh_cache=False):
            return list(symbols), []
        def reset_scan_stats(self):
            pass
        def get_scan_stats(self):
            return {"rest_calls": 0, "throttle_events": 0}
        def prefetch_scan(self, *args, **kwargs):
            pass
        def fetch_ohlcv(self, sym, tf, lookback_days=300, refresh_cache=False, asof=None):
            if sym == "OLDHIST" and tf == "1d":
                return df_hist
            if sym == "MAINBK" and tf == "15m":
                return df_main
            return pd.DataFrame()

    import screener as scr_mod
    fake_ret_now = df_main.index[-1].to_pydatetime() + dt.timedelta(minutes=16)
    monkeypatch.setattr(export_site, "now_ist", lambda: fake_ret_now)
    monkeypatch.setattr(scr_mod, "now_ist", lambda: fake_ret_now)
    monkeypatch.setattr(export_site, "send_telegram_alert", lambda txt: False)
    out_dir = tmp_path / "site_retain"
    summary = export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1d", "15m"),
        explicit_symbols=("MAINBK",),
        provider=_StubRetainProvider(),
        bars_to_show=60,
    )
    assert any(t["symbol"] == "OLDHIST" for t in summary["signal_outcomes"]["forward_trades"])
    assert (out_dir / "charts" / "OLDHIST.json").exists()


def test_sector_export_parsers_and_lookup():
    import sector_export

    bhav_csv = (
        "SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE\n"
        "TCS, EQ, 10-Dec-2026, 4000.0, 4010.0, 4080.0, 3995.0, 4060.0, 4060.0\n"
        "TCS, BE, 10-Dec-2026, 4000.0, 4000.0, 4000.0, 4000.0, 3990.0, 3990.0\n"
        "INFY, EQ, 10-Dec-2026, 1800.0, 1810.0, 1825.0, 1795.0, 1818.0, 1818.0\n"
    )
    bhav = sector_export.parse_bhavcopy_csv(bhav_csv)
    assert bhav["TCS"]["close"] == 4060.0
    assert bhav["TCS"]["series"] == "EQ"
    assert bhav["TCS"]["chg_pct"] == 1.5
    assert bhav["INFY"]["chg_pct"] == 1.0

    w52_csv = (
        "\"CM - 52 WEEK HIGH/LOW\"\n"
        "\"SYMBOL\",\"SERIES\",\"52_WEEK_HIGH_DT\",\"52_WEEK_LOW_DT\"\n"
        "\"TCS\",\"EQ\",\"10-Dec-2026\",\"-\"\n"
        "\"OLD\",\"EQ\",\"-\",\"10-Dec-2026\"\n"
    )
    hl = sector_export.parse_52w_high_low_csv(w52_csv)
    assert hl == {"h52": 1, "l52": 1}

    top = [
        {"rank": 1, "sector": "Nifty IT", "score": 88.5, "stocks": [{"sym": "tcs"}]},
    ]
    lookup = sector_export.build_symbol_sector_lookup(
        top,
        existing_lookup={"RELIANCE": {"sector": "Nifty Oil & Gas", "rank": 12, "score": 41.0, "in_top7": False}},
    )
    assert lookup["TCS"] == {"sector": "Nifty IT", "rank": 1, "score": 88.5, "in_top7": True}
    assert lookup["RELIANCE"]["in_top7"] is False

    existing_news = {"asof": "2026-12-09", "items": {"TCS": [["2026-12-09", "Old headline", "NSE", ""]]}}
    merged = sector_export.merge_corporate_announcements(
        existing_news,
        [
            {"symbol": "TCS", "an_dt": "2026-12-10 18:00", "desc": "Board Meeting", "attchmntText": "Dividend"},
            {"symbol": "TCS", "an_dt": "2026-12-10 18:00", "desc": "Board Meeting", "attchmntText": "Dividend"},
        ],
        "2026-12-10",
    )
    assert len(merged["items"]["TCS"]) == 2
    assert "Board Meeting" in merged["items"]["TCS"][0][1]


def test_sector_reference_schemas_and_join():
    import json
    from pathlib import Path

    sec_dir = Path("docs/data/sector")
    expected = [
        "read.json",
        "sessions.json",
        "sectors.json",
        "rrg.json",
        "setups-daily.json",
        "setups-weekly.json",
        "highs-lows.json",
        "indices.json",
        "rs.json",
        "news.json",
    ]
    for name in expected:
        p = sec_dir / name
        assert p.exists(), f"Missing sector JSON: {p}"
        data = json.loads(p.read_text(encoding="utf-8"))
        assert "asof" in data

    sectors = json.loads((sec_dir / "sectors.json").read_text(encoding="utf-8"))
    assert len(sectors["top_sectors"]) == 7
    assert len(sectors["lookup_by_symbol"]) > 100
    # Verify any Top-7 leader has in_top7=True and matching rank badge
    first_leader = sectors["top_sectors"][0]["stocks"][0]["sym"]
    badge = sectors["lookup_by_symbol"][first_leader]
    assert badge["rank"] == 1
    assert badge["in_top7"] is True


def test_yfinance_premarket_skips_redundant_recent_fetch(tmp_path: Path):
    import datetime as dt
    import pandas as pd
    from providers import IST, YFinanceProvider

    yp = YFinanceProvider(tmp_path / "yf_premarket")
    idx = pd.date_range("2026-10-01", "2026-12-10", freq="B", tz=IST)
    df = pd.DataFrame(
        {"open": 100.0, "high": 105.0, "low": 99.0, "close": 102.0, "volume": 50000},
        index=idx,
    )
    saved_at = dt.datetime(2026, 12, 10, 16, 0, tzinfo=IST)
    yp.cache.save("RELIANCE", "1d", df, mtime=saved_at)
    yp.cache.set_history_start("RELIANCE", "1d", idx[0].to_pydatetime())

    pre_market = dt.datetime(2026, 12, 11, 1, 58, tzinfo=IST)
    _, need_bf, need_rec, _ = yp._plan_fetch("RELIANCE", "1d", 500, False, pre_market, pre_market)
    assert not need_bf and not need_rec

    yp.cache.mark_empty_checked([("DEADCO", "1d")], pre_market)
    assert yp.cache.is_empty_cooled_down("DEADCO", "1d", pre_market + dt.timedelta(hours=1))
    _, dead_bf, dead_rec, _ = yp._plan_fetch("DEADCO", "1d", 500, False, pre_market + dt.timedelta(hours=1), pre_market + dt.timedelta(hours=1))
    assert not dead_bf and not dead_rec


def test_young_ipo_20_to_35_daily_bars_evaluated_for_watchlist_and_breakout():
    import numpy as np
    import pandas as pd
    from providers import IST
    from screener import CONFIG, evaluate_latest_bar

    idx = pd.bdate_range("2026-10-23", periods=34, tz=IST)
    opens = np.linspace(170.0, 200.0, 34)
    highs = opens + 6.0
    lows = opens - 5.0
    closes = opens + 1.5
    vols = np.full(34, 400000.0)

    # Prior peak 8 bars before watchlist (-9) at 207.0, followed by flat-top tight coil below 207.0
    highs[-9] = 207.0
    closes[-9] = 202.0
    for j in range(-8, -1):
        opens[j] = 202.0
        lows[j] = 200.5
        highs[j] = 206.5 if j % 2 == 0 else 206.0
        closes[j] = 203.5
        vols[j] = 220000.0
    # Watchlist bar (-2): close at 204.0 right below 207.0 (~1.47% Dist%)
    opens[-2] = 203.0
    lows[-2] = 202.0
    highs[-2] = 205.5
    closes[-2] = 204.0
    vols[-2] = 250000.0

    # Breakout bar (-1): closes decisively > 207.0 without overextending >13% above EMA21
    opens[-1] = 204.5
    lows[-1] = 204.0
    highs[-1] = 211.0
    closes[-1] = 210.2
    vols[-1] = 900000.0

    df = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=idx,
    )
    ev_watch = evaluate_latest_bar(df.iloc[:-1], "NEWZET", "1d", CONFIG)
    assert ev_watch is not None
    assert ev_watch.is_coiling_watchlist is True
    assert ev_watch.is_tight_coil is True

    ev_bk = evaluate_latest_bar(df, "NEWZET", "1d", CONFIG)
    assert ev_bk is not None
    assert ev_bk.passed_required is True


def test_sector_desk_six_bug_invariants():
    import json
    from pathlib import Path
    import sector_export

    sec_dir = Path("docs/data/sector")

    # 1. Nifty vs 52W High present in read.json
    read_doc = json.loads((sec_dir / "read.json").read_text(encoding="utf-8"))
    assert read_doc["nifty_pct_from_high"] is not None
    assert float(read_doc["nifty_pct_from_high"]) < 0

    # 2. Clean Top 7 sector header copy in docs/sector.js (no "Streak ...</strong>d")
    sector_js = Path("docs/sector.js").read_text(encoding="utf-8")
    assert "Streak <strong>" not in sector_js
    assert ">d " not in sector_js

    # 3. Sectors read.json tracks its own breadth universe separately from Scanner's summary.json
    assert read_doc["total_stocks"] >= 1000

    # 4. Canonical sector_map.json maps symbols -> { sector (broad), industry (fine) }
    smap = json.loads((sec_dir / "sector_map.json").read_text(encoding="utf-8"))
    assert smap["count"] >= 3000
    assert smap["symbols"]["TCS"]["sector"] == "IT"
    assert smap["symbols"]["TCS"]["sub_industry"] == "Information Technology"
    assert smap["symbols"]["RELIANCE"]["sector"] == "Energy"
    assert smap["symbols"]["RELIANCE"]["sub_industry"] == "Oil Gas & Consumable Fuels"
    assert sector_export.map_nse_index_to_parent_sector("Nifty IT", smap) == "IT"

    # 5. Last Sessions ordered chronologically ascending and ending at read_doc["asof"]
    sessions = json.loads((sec_dir / "sessions.json").read_text(encoding="utf-8"))["sessions"]
    dates = [s["date"] for s in sessions]
    assert dates == sorted(dates)
    assert dates[-1] == read_doc["asof"]
    assert len(dates) >= 250

    # 6. Unique deterministic ranks (-score, -1M, -1W, name) in Top 7 & NSE Indices + parse_nse_all_indices
    idx_doc = json.loads((sec_dir / "indices.json").read_text(encoding="utf-8"))
    idx_rows = idx_doc["indices"]
    ranks = [r["rank"] for r in idx_rows]
    assert ranks == list(range(1, len(idx_rows) + 1))
    assert len(idx_rows) >= 5
    assert all(r.get("score") is not None for r in idx_rows), "indices.json must not have null scores"
    assert all(r.get("parent_sector") for r in idx_rows), "indices.json rows must have parent_sector"

    tied_out = sector_export.parse_nse_all_indices(
        {
            "data": [
                {"key": "SECTOR", "index": "NIFTY PSU BANK", "percentChange": 0.5, "perChange30d": 9.9, "perChange365d": 12.0, "yearHigh": 100.0, "last": 98.0, "advances": 6, "declines": 6},
                {"key": "SECTOR", "index": "NIFTY TEXTILES", "percentChange": 0.3, "perChange30d": 13.2, "perChange365d": 18.0, "yearHigh": 100.0, "last": 99.5, "advances": 9, "declines": 3},
            ]
        },
        {
            "asof": "2026-12-09",
            "indices": [
                {"sector": "NIFTY PSU BANK", "rank": 1},
                {"sector": "NIFTY TEXTILES", "rank": 2},
            ],
        },
        "2026-12-10",
    )
    assert [x["sector"] for x in tied_out["indices"]] == ["NIFTY TEXTILES", "NIFTY PSU BANK"]
    assert [x["rank"] for x in tied_out["indices"]] == [1, 2]
    assert all(x["score"] is not None and 0.0 <= x["score"] <= 100.0 for x in tied_out["indices"])
    assert tied_out["indices"][0]["parent_sector"] in ("Other", "Consumer")
    assert tied_out["indices"][1]["parent_sector"] == "Financials"
    assert tied_out["indices"][0]["near_52w"] == "At High"
    assert tied_out["indices"][0]["was_rank"] == 2 and tied_out["indices"][0]["delta"] == 1
    # Same-day re-run must NOT carry stale delta/was_rank
    same_day = sector_export.parse_nse_all_indices(
        {"data": [{"key": "SECTOR", "index": "NIFTY PSU BANK", "percentChange": 0.5, "perChange30d": 9.9, "perChange365d": 12.0, "yearHigh": 100.0, "last": 98.0, "advances": 6, "declines": 6}]},
        {"asof": "2026-12-10", "indices": [{"sector": "NIFTY PSU BANK", "rank": 1}]},
        "2026-12-10",
    )
    assert same_day["indices"][0]["was_rank"] is None and same_day["indices"][0]["delta"] is None


def test_sector_join_filter_and_track_record_stats():
    import json
    import subprocess
    from pathlib import Path

    sec_dir = Path("docs/data/sector")
    sector_js_path = Path("docs/sector.js").resolve()
    app_js = Path("docs/app.js").read_text(encoding="utf-8")
    alerts_js = Path("docs/alerts.js").read_text(encoding="utf-8")
    index_html = Path("docs/index.html").read_text(encoding="utf-8")
    style_css = Path("docs/style.css").read_text(encoding="utf-8")

    # Static UI & state integration invariants (#7-#11)
    assert "tightcoil-leading-only" in app_js
    assert 'p.has("lead")' in alerts_js and 'p.set("lead", "1")' in alerts_js
    assert "col-ind-badge" in app_js and ".col-ind-badge" in style_css
    assert "tabCountScanner" in index_html and "tabCountSignals" in index_html and "tabCountOutcomes" in index_html
    assert "inspectorSectorBlock" in index_html and "trackRecordSectorSummary" in index_html
    assert "heroSectorsDeskBtn" in app_js  # #marketReadStrip Sectors Desk button

    node_script = rf"""
    const fs = require('fs');
    const vm = require('vm');
    const path = require('path');

    const sectorDir = {json.dumps(str(sec_dir.resolve()))};
    const meta = {{
      read: JSON.parse(fs.readFileSync(path.join(sectorDir, 'read.json'), 'utf8')),
      sectors: JSON.parse(fs.readFileSync(path.join(sectorDir, 'sectors.json'), 'utf8')),
      sectorMap: JSON.parse(fs.readFileSync(path.join(sectorDir, 'sector_map.json'), 'utf8')),
      indices: JSON.parse(fs.readFileSync(path.join(sectorDir, 'indices.json'), 'utf8')),
    }};

    const sandbox = {{
      window: {{}},
      document: {{ querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      localStorage: {{ getItem: () => null, setItem: () => {{}} }},
      console,
    }};
    sandbox.window.TightCoilApp = {{
      esc: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      fmtNum: (v, d = 2) => (v == null ? '-' : Number(v).toFixed(d)),
      fmtPct: (v) => `${{Number(v) > 0 ? '+' : ''}}${{Number(v).toFixed(2)}}%`,
      getSectorMeta: () => meta,
    }};
    vm.runInNewContext(fs.readFileSync({json.dumps(str(sector_js_path))}, 'utf8'), sandbox);
    const S = sandbox.window.TightCoilSector;

    // Join logic: dynamically pick live #1 Top-7 industry & stock
    const top1 = meta.sectors.top_sectors[0];
    const topSym = top1.stocks[0].sym;
    const topInd = top1.sector;
    const secAsof = meta.sectors.asof;
    const topInfo = S.resolveSymbolSector(topSym, meta);
    if (!topInfo || topInfo.industry !== topInd || topInfo.rank !== 1 || !topInfo.in_top7) {{
      throw new Error('Bad Top-1 join: ' + JSON.stringify(topInfo));
    }}
    const badge = S.renderIndustryBadge(topSym, meta);
    const topIndEsc = topInd.replace(/&/g, '&amp;');
    if (!badge.includes(`${{topIndEsc}} #1`) || !badge.includes(`data-sector-jump="${{topIndEsc}}"`)) {{
      throw new Error('Bad badge HTML: ' + badge);
    }}

    // Missing symbol handled gracefully: null info, empty badge, no error
    const missing = S.resolveSymbolSector('TOTALLYMISSINGXYZ', meta);
    if (missing !== null) throw new Error('Expected null for missing symbol');
    if (S.renderIndustryBadge('TOTALLYMISSINGXYZ', meta) !== '') throw new Error('Expected empty badge for missing symbol');

    // Rank at signal predates cutoff -> predates=true, rank=null; on/after asof -> rank=1, inTop7=true
    const oldRk = S.getRankAtSignal({{ symbol: topSym, date: '2026-01-01' }}, meta);
    if (!oldRk.predates || oldRk.rank !== null) throw new Error('Old date should predate: ' + JSON.stringify(oldRk));
    const curRk = S.getRankAtSignal({{ symbol: topSym, date: secAsof }}, meta);
    if (curRk.predates || curRk.rank !== 1 || !curRk.inTop7) throw new Error('Current date failed: ' + JSON.stringify(curRk));

    // Find a symbol outside Top 7 for Other-sector stats
    const top7Set = new Set(meta.sectors.top_sectors.map((x) => x.sector));
    const otherSym = Object.keys(meta.sectorMap.symbols).find((s) => {{
      const lkp = meta.sectors.lookup_by_symbol[s];
      return !lkp || !lkp.in_top7;
    }}) || 'TCS';

    // Track Record win rate & average R summary calculation (point-in-time >= asof)
    const sampleTrades = [
      {{ symbol: topSym, date: secAsof, price: 100, sl: 95, target: 110, risk_pct: 5, outcome: 'TARGET HIT' }},
      {{ symbol: topSym, date: secAsof, price: 100, sl: 95, target: 110, risk_pct: 5, outcome: 'SL HIT' }},
      {{ symbol: otherSym, date: secAsof, price: 100, sl: 95, target: 110, risk_pct: 5, gain_7d_pct: 5.0, outcome: 'CLOSED 7D' }},
    ];
    const stats = S.computeTrackRecordSectorStats(sampleTrades, meta);
    if (!stats.usingPointInTime || stats.top7.n !== 2 || Math.abs(stats.top7.winRatePct - 50.0) > 1e-6 || Math.abs(stats.top7.avgR - 0.5) > 1e-6) {{
      throw new Error('Bad Top7 stats: ' + JSON.stringify(stats));
    }}
    if (stats.other.n !== 1 || Math.abs(stats.other.winRatePct - 100.0) > 1e-6 || Math.abs(stats.other.avgR - 1.0) > 1e-6) {{
      throw new Error('Bad Other stats: ' + JSON.stringify(stats));
    }}
    console.log('OK');
    """
    proc = subprocess.run(["node", "-e", node_script], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"Node assertion failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}"


def test_reliability_deep_links_migration_stamps_and_workflows():
    import json
    import subprocess
    from pathlib import Path

    # 13. Split workflows & separate concurrency groups + rebase
    wf_scan = Path(".github/workflows/update-site.yml").read_text(encoding="utf-8")
    wf_sec = Path(".github/workflows/update-sector-data.yml").read_text(encoding="utf-8")
    assert "sector_export.py" not in wf_scan and "--sector-only" not in wf_scan
    assert "group: update-tight-coil-site" in wf_scan
    assert "git pull --rebase" in wf_scan
    assert "group: update-tight-coil-sector-data" in wf_sec
    assert 'cron: "30 13 * * 1-5"' in wf_sec and "workflow_dispatch:" in wf_sec
    assert "python sector_export.py" in wf_sec
    assert "git add docs/data/sector" in wf_sec
    assert "git pull --rebase" in wf_sec

    # 15 & 17. Mobile sheet & skeletons in HTML
    index_html = Path("docs/index.html").read_text(encoding="utf-8")
    assert "mobMoreHowItWorks" in index_html
    assert "t.me/tradematricx" in index_html
    assert "outcomesOverallSummary" in index_html
    assert "watchlistAlertsPanel" in index_html
    assert "inspectorAlertBtn" in index_html

    alerts_js_path = Path("docs/alerts.js").resolve()
    node_script = rf"""
    const fs = require('fs');
    const vm = require('vm');

    const storeData = {{
      'tightcoil-starred': JSON.stringify(['ABB']),
      'sd-stars': JSON.stringify(['CHEMPLASTS', 'tcs']),
      'sd-hold': JSON.stringify(['RELIANCE', {{ symbol: 'INFY', qty: 10, avgPrice: 1500 }}]),
    }};
    const fakeStorage = {{
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : null),
      setItem: (k, v) => {{ storeData[k] = String(v); }},
      removeItem: (k) => {{ delete storeData[k]; }},
    }};

    const sandbox = {{ window: {{}}, localStorage: fakeStorage, console, Date, Set, Map, Array, Object, JSON, URLSearchParams }};
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync({json.dumps(str(alerts_js_path))}, 'utf8'), sandbox);
    const A = sandbox.TightCoilAlerts;

    // 16. Deep links: valid params + safe ignoring of unknown values
    const ok = A.parseDeepLinkParams('?sym=abb&view=sectors&tf=1H&univ=F%26O&lead=1&sector=Industrials&industry=Industrial+machinery');
    if (ok.sym !== 'ABB' || ok.view !== 'sectors' || ok.tf !== '1h' || ok.univ !== 'F&O' || ok.lead !== true || ok.sector !== 'Industrials' || ok.industry !== 'Industrial machinery') {{
      throw new Error('Failed valid deep-link parse: ' + JSON.stringify(ok));
    }}
    const built = A.buildDeepLinkSearch({{ activeView: 'scanner', tf: '1h', univ: 'F&O', sectorFilter: 'Industrials', industryFilter: 'Textiles', leadingOnly: true, selectedSymbol: 'ABB', chartTf: '1h' }});
    if (!built.includes('sector=Industrials') || !built.includes('industry=Textiles') || !built.includes('lead=1') || !built.includes('sym=ABB')) {{
      throw new Error('Bad buildDeepLinkSearch: ' + built);
    }}
    const bad = A.parseDeepLinkParams('?sym=<script>&view=badview&tf=99m&univ=CRYPTO&lead=yes&sector=<b>x</b>');
    if (Object.keys(bad).length !== 0) {{
      throw new Error('Unknown/unsafe values should be ignored: ' + JSON.stringify(bad));
    }}

    // 19. Migration: single watchlist + backup keys + idempotency
    const res1 = A.migrateSectorDeskStorage(fakeStorage);
    if (!res1.migrated) throw new Error('Expected migration: ' + JSON.stringify(res1));
    const stars = JSON.parse(fakeStorage.getItem('tightcoil-starred'));
    for (const s of ['ABB', 'CHEMPLASTS', 'TCS', 'RELIANCE', 'INFY']) {{
      if (!stars.includes(s)) throw new Error('Missing migrated star ' + s);
    }}
    const holds = JSON.parse(fakeStorage.getItem('tightcoil-holdings'));
    if (!holds.some((h) => h.symbol === 'INFY' && h.qty === 10 && h.avgPrice === 1500)) {{
      throw new Error('Missing migrated holding INFY');
    }}
    if (!fakeStorage.getItem('tightcoil-backup-sd-stars') || !fakeStorage.getItem('tightcoil-backup-sd-hold')) {{
      throw new Error('Backup copies missing');
    }}
    if (fakeStorage.getItem('sd-stars') !== null || fakeStorage.getItem('sd-hold') !== null) {{
      throw new Error('Legacy keys should be removed after backup + merge');
    }}
    const res2 = A.migrateSectorDeskStorage(fakeStorage);
    if (!res2.alreadyDone) throw new Error('Second run must be idempotent');

    // 12. Holiday-aware trading day count & stale warnings
    // 2026-12-24 -> 2026-12-28 spans Fri Dec 25 (NSE Christmas holiday) + Sat/Sun -> only 1 trading day (Mon Dec 28)
    const td = A.countTradingDaysSince('2026-12-24', new Date('2026-12-28T10:00:00Z'));
    if (td !== 1) throw new Error('Expected 1 trading day over holiday weekend, got ' + td);
    const stamps = A.getFreshnessStamps(
      {{ generated_at_ist: '2026-12-10 10:00 IST', generated_at_utc: '2026-12-10T04:30:00Z' }},
      {{ sectors: {{ asof: '2026-12-01' }} }},
      {{ marketOpen: true }},
      Date.parse('2026-12-10T05:10:00Z') // 40m old scan (>20m cycle) + >3 trading days old sectors
    );
    if (!stamps.scanStale || !stamps.sectorsStale || !stamps.scanText.startsWith('STALE since 10:00 IST') || !stamps.sectorsText.startsWith('Sectors:')) {{
      throw new Error('Bad freshness stamps: ' + JSON.stringify(stamps));
    }}

    // 18. Per-stock alerts matching & dedupe
    A.toggleAlert('ABB', '1d', fakeStorage);
    const fakeSummary = {{ results: {{ '1d': {{ breakouts: [{{ symbol: 'ABB', close: 6200, status_label: 'Triggered', timestamp: '2026-12-10' }}] }} }} }};
    const hits1 = A.findMatchingBreakoutHits(fakeSummary, fakeStorage);
    const hits2 = A.findMatchingBreakoutHits(fakeSummary, fakeStorage);
    if (hits1.length !== 1 || hits2.length !== 0) throw new Error('Alert fire/dedupe failed');

    console.log('OK');
    """
    proc = subprocess.run(["node", "-e", node_script], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"Node assertion failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}"


def test_chart_trimming_round_trip_preserves_ema200_levels_and_rsi() -> None:
    import export_site
    from screener import compute_indicators, evaluate_latest_bar

    df = _make_coiled_breakout_df(n_trend=250, coil_bars=12, loose_coil=False)
    df.index = pd.bdate_range(end="2026-12-10", periods=len(df), tz=IST)
    ev = evaluate_latest_bar(df, "TESTTRIM", "1d", CONFIG)
    assert ev is not None

    trimmed = export_site.build_symbol_chart_json(
        symbol="TESTTRIM",
        universe_tag="F&O",
        bars_by_tf={"1d": df},
        evals_by_tf={"1d": ev},
        confluence_by_tf={"1d": {}},
        cfg=CONFIG,
        generated_at="2026-12-11T10:00:00Z",
        bars_to_show=export_site.DEFAULT_CHART_BARS,
    )
    full = export_site.build_symbol_chart_json(
        symbol="TESTTRIM",
        universe_tag="F&O",
        bars_by_tf={"1d": df},
        evals_by_tf={"1d": ev},
        confluence_by_tf={"1d": {}},
        cfg=CONFIG,
        generated_at="2026-12-11T10:00:00Z",
        bars_to_show=260,
    )

    tf_trim = trimmed["timeframes"]["1d"]
    tf_full = full["timeframes"]["1d"]
    assert tf_trim.get("fmt") == "c2"
    assert len(tf_trim["bars"]) == export_site.DEFAULT_CHART_BARS

    # Verify EMAs (especially EMA200 warmed on full 260 bars) and RSI14 match on the overlapping tail
    trim_bars = tf_trim["bars"]
    full_tail = tf_full["bars"][-export_site.DEFAULT_CHART_BARS :]
    assert len(trim_bars) == len(full_tail)
    for b_t, b_f in zip(trim_bars, full_tail):
        assert len(b_t) == 11
        assert b_t[0] == b_f[0]
        # Tick-rounded OHLC (multiple of 0.05) and exact EMA/RSI match
        for idx in range(1, 5):
            assert abs((b_t[idx] * 20) - round(b_t[idx] * 20)) < 1e-6
            assert b_t[idx] == b_f[idx]
        for idx in (6, 7, 8, 9, 10):
            assert b_t[idx] == b_f[idx]
    assert trim_bars[-1][9] is not None and trim_bars[0][9] is not None

    # Levels (breakout, stop, 2R, 3R, coil box, pivots) remain identical
    for k in ("breakout_level", "stop", "target_2r", "target_3r"):
        assert abs(tf_trim["eval"][k] - tf_full["eval"][k]) <= 0.05
    assert tf_trim["coil_box"] == tf_full["coil_box"]
    assert tf_trim["pivots"] == tf_full["pivots"]

    # Check backward-compatible trim_chart_payload + trim_summary_payload
    legacy_payload = {
        "symbol": "TESTTRIM",
        "timeframes": {
            "1d": {
                "candles": [
                    {"time": b[0], "open": b[1], "high": b[2], "low": b[3], "close": b[4], "volume": b[5]}
                    for b in tf_full["bars"]
                ],
                "ema9": [{"time": b[0], "value": b[6]} for b in tf_full["bars"] if b[6] is not None],
                "ema21": [{"time": b[0], "value": b[7]} for b in tf_full["bars"] if b[7] is not None],
                "ema50": [{"time": b[0], "value": b[8]} for b in tf_full["bars"] if b[8] is not None],
                "ema200": [{"time": b[0], "value": b[9]} for b in tf_full["bars"] if b[9] is not None],
                "rsi14": [{"time": b[0], "value": b[10]} for b in tf_full["bars"] if b[10] is not None],
                "eval": dict(tf_full["eval"]),
                "pivots": tf_full["pivots"],
            }
        },
    }
    compacted = export_site.trim_chart_payload(legacy_payload, max_bars=90)
    assert compacted["timeframes"]["1d"]["fmt"] == "c2"
    assert len(compacted["timeframes"]["1d"]["bars"]) == 90
    assert compacted["timeframes"]["1d"]["bars"][-1][9] == tf_full["bars"][-1][9]

    summary_sample = {
        "results": {
            "1d": {
                "breakouts": [{"symbol": "TESTTRIM", "close": 100.123, "rule_details": [{"id": "trend"}]}],
                "coiling_watchlist": [],
                "near_misses": [],
            }
        }
    }
    trimmed_summary = export_site.trim_summary_payload(summary_sample)
    assert "rule_details" not in trimmed_summary["results"]["1d"]["breakouts"][0]

    # Verify JS unpackChartTf handles both compact c2 and legacy dicts cleanly
    import json
    import subprocess
    app_js = (Path(__file__).resolve().parent.parent / "docs" / "app.js").read_text(encoding="utf-8")
    # Extract unpackChartTf function safely via Node VM test on trimmed payload
    js_check = f"""
    const fs = require('fs');
    const src = fs.readFileSync({json.dumps(str(Path(__file__).resolve().parent.parent / "docs" / "app.js"))}, 'utf8');
    const fnMatch = src.match(/function unpackChartTf\\(tfData\\)[\\s\\S]*?^  \\}}/m);
    if (!fnMatch) throw new Error('unpackChartTf not found');
    const unpack = eval('(' + fnMatch[0].replace('function unpackChartTf', 'function') + ')');
    const uCompact = unpack({json.dumps(tf_trim)});
    const uFullLegacy = unpack({{
      candles: {json.dumps([{"time": b[0], "open": b[1], "high": b[2], "low": b[3], "close": b[4], "volume": b[5]} for b in tf_full["bars"]])},
      ema9: {json.dumps([{"time": b[0], "value": b[6]} for b in tf_full["bars"] if b[6] is not None])},
      ema21: {json.dumps([{"time": b[0], "value": b[7]} for b in tf_full["bars"] if b[7] is not None])},
      ema50: {json.dumps([{"time": b[0], "value": b[8]} for b in tf_full["bars"] if b[8] is not None])},
      ema200: {json.dumps([{"time": b[0], "value": b[9]} for b in tf_full["bars"] if b[9] is not None])},
      rsi14: {json.dumps([{"time": b[0], "value": b[10]} for b in tf_full["bars"] if b[10] is not None])}
    }});
    if (uCompact.candles.length !== {export_site.DEFAULT_CHART_BARS}) throw new Error('Bad unpacked candle len');
    if (uCompact.ema200.length !== {export_site.DEFAULT_CHART_BARS}) throw new Error('EMA200 missing on compact view');
    if (uCompact.ema200[{export_site.DEFAULT_CHART_BARS - 1}].value !== uFullLegacy.ema200[uFullLegacy.ema200.length - 1].value) throw new Error('EMA200 mismatch');
    if (uCompact.rsi14[uCompact.rsi14.length - 1].value !== uFullLegacy.rsi14[uFullLegacy.rsi14.length - 1].value) throw new Error('RSI14 mismatch');
    console.log('OK');
    """
    proc = subprocess.run(["node", "-"], input=js_check, capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"JS unpack check failed:\n{proc.stderr}\n{proc.stdout}"


def test_export_disclaimer_leading_filter_and_ci_workflows() -> None:
    import json
    import subprocess

    root = Path(__file__).resolve().parent.parent
    alerts_js = root / "docs" / "alerts.js"
    app_js = root / "docs" / "app.js"
    sector_js = root / "docs" / "sector.js"

    # 1. Verify EXPORT_DISCLAIMER constant and usage across export paths
    node_script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const sandbox = {{ window: {{}}, localStorage: {{ getItem: () => null, setItem: () => {{}}, removeItem: () => {{}} }}, console, Date, Set, Map, Array, Object, JSON, URLSearchParams }};
    sandbox.window = sandbox;
    vm.runInNewContext(fs.readFileSync({json.dumps(str(alerts_js))}, 'utf8'), sandbox);
    const expected = 'Educational only. Not financial advice. Not SEBI-registered.';
    if (sandbox.TightCoilAlerts.EXPORT_DISCLAIMER !== expected) {{
      throw new Error('Unexpected EXPORT_DISCLAIMER: ' + sandbox.TightCoilAlerts.EXPORT_DISCLAIMER);
    }}
    const appSrc = fs.readFileSync({json.dumps(str(app_js))}, 'utf8');
    const secSrc = fs.readFileSync({json.dumps(str(sector_js))}, 'utf8');
    const expSrc = fs.readFileSync({json.dumps(str(root / "docs" / "exports.js"))}, 'utf8');
    if (!appSrc.includes('TightCoilAlerts.EXPORT_DISCLAIMER')) throw new Error('app.js missing EXPORT_DISCLAIMER');
    if (!secSrc.includes('TightCoilAlerts.EXPORT_DISCLAIMER')) throw new Error('sector.js missing EXPORT_DISCLAIMER');
    if (!expSrc.includes('TightCoilAlerts.EXPORT_DISCLAIMER') || !expSrc.includes('# ${{getDisclaimer()}}')) {{
      throw new Error('exports.js missing shared disclaimer or CSV comment row');
    }}
    vm.runInNewContext(expSrc, sandbox);
    const fn = sandbox.TightCoilExports.sanitizeFilename('TightCoil Sector Leaders 2026-12-11', 'csv');
    if (fn !== 'tightcoil-sector-leaders-2026-12-11.csv') {{
      throw new Error('Bad sanitized filename: ' + fn);
    }}
    console.log('OK');
    """
    proc = subprocess.run(["node", "-e", node_script], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"JS disclaimer check failed:\n{proc.stderr}\n{proc.stdout}"

    # 2. Verify CI workflows & requirements-ci.txt enforce pytest
    req_ci = (root / "requirements-ci.txt").read_text(encoding="utf-8")
    assert "pytest" in req_ci
    for wf in (".github/workflows/update-site.yml", ".github/workflows/update-sector-data.yml"):
        wf_txt = (root / wf).read_text(encoding="utf-8")
        assert "pytest" in wf_txt, f"{wf} must run pytest in CI"


def test_fetch_nse_liquid_mcap_symbols_and_resolve_export_universe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import providers as prov_mod
    import export_site

    sample_csv = [
        ["SYMBOL", "NAME OF COMPANY", " SERIES", " DATE OF LISTING", " PAID UP VALUE", " MARKET LOT", " ISIN NUMBER", " FACE VALUE"],
        ["LIQBIG", "Liquid Big Ltd", "EQ", "01-JAN-2015", "10", "1", "INE1", "10"],
        ["ILLIQBIG", "Illiquid Big Ltd", "BE", "01-JAN-2015", "10", "1", "INE2", "10"],
        ["SMALLCO", "Small Co Ltd", "EQ", "01-JAN-2015", "10", "1", "INE3", "10"],
        ["SMESTOCK", "SME Ltd", "SM", "01-NOV-2026", "10", "1", "INE4", "10"],
    ]
    monkeypatch.setattr(prov_mod, "_fetch_nse_equity_rows", lambda timeout=25: sample_csv)

    class _FakeResp:
        def raise_for_status(self) -> None:
            pass

        def json(self) -> Dict[str, Any]:
            return {
                "data": [
                    {"d": ["LIQBIG", 500.0, 500.0 * 1e7, 50_000.0]},      # 500 Cr MCap, 2.5 Cr daily turnover -> KEEP
                    {"d": ["ILLIQBIG", 500.0, 500.0 * 1e7, 500.0]},       # 500 Cr MCap, 0.025 Cr turnover -> DROP (illiquid)
                    {"d": ["SMALLCO", 100.0, 200.0 * 1e7, 500_000.0]},    # 200 Cr MCap -> DROP (< 300 Cr)
                    {"d": ["SMESTOCK", 400.0, 1500.0 * 1e7, 100_000.0]},  # SM series -> DROP (not EQ/BE)
                ]
            }

    monkeypatch.setattr(prov_mod.requests, "post", lambda *a, **kw: _FakeResp())
    out_txt = tmp_path / "liquid_mcap_300_symbols.txt"
    syms = prov_mod.fetch_nse_liquid_mcap_symbols(output_path=out_txt, min_mcap_cr=300.0, min_turnover_cr=1.0)
    assert syms == ["LIQBIG"]
    assert "LIQBIG" in out_txt.read_text(encoding="utf-8")

    # Verify resolve_export_universe preserves F&O + YoungIPO while replacing full NSE list with liquid MCap>300Cr
    monkeypatch.setattr(export_site, "fetch_nse_fno_symbols", lambda **kw: ["FNOSYM"])
    monkeypatch.setattr(export_site, "fetch_nse_young_ipo_symbols", lambda **kw: ["IPOSYM"])
    monkeypatch.setattr(export_site, "fetch_nse_liquid_mcap_symbols", lambda **kw: ["LIQBIG"])
    combined, tags, counts = export_site.resolve_export_universe(base_dir=tmp_path, include_all_nse=True)
    assert combined == ["FNOSYM", "IPOSYM", "LIQBIG"]
    assert tags == {"FNOSYM": "F&O", "IPOSYM": "YoungIPO", "LIQBIG": "NSE"}
    assert counts["LiquidMCap300"] == 1
    assert counts["TotalUnique"] == 3


def test_sector_leaders_clusters_and_closes_calculations() -> None:
    import sector_export

    dates = pd.bdate_range("2026-06-01", periods=70).strftime("%Y-%m-%d").tolist()
    # A1: rising steadily -> up today, +10% 1D, +20% 1W, at 3M high and 1M high
    a1 = [100.0] * 64 + [100.0, 100.0, 100.0, 100.0, 100.0, 110.0]
    # A2: down today (-5%), flat 3M, not at high
    a2 = [100.0] * 68 + [100.0, 95.0]
    # B1, B2, B3: 3 stocks in Chemicals, B1 & B2 at 3M high, B3 only 25 bars (short IPO at 1M high only)
    b1 = [50.0] * 69 + [60.0]
    b2 = [80.0] * 69 + [90.0]
    b3 = [None] * 45 + [40.0] * 24 + [45.0]
    # U1: missing from sector_map -> grouped into Unclassified
    u1 = [10.0] * 69 + [11.0]

    close_df = pd.DataFrame(
        {"A1": a1, "A2": a2, "B1": b1, "B2": b2, "B3": b3, "U1": u1},
        index=dates,
    )
    sector_map = {
        "industries": {"AlphaInd": "Industrials", "Chemicals": "Materials"},
        "symbols": {
            "A1": {"sector": "Industrials", "industry": "AlphaInd"},
            "A2": {"sector": "Industrials", "industry": "AlphaInd"},
            "B1": {"sector": "Materials", "industry": "Chemicals"},
            "B2": {"sector": "Materials", "industry": "Chemicals"},
            "B3": {"sector": "Materials", "industry": "Chemicals"},
        },
    }
    rs_map = {
        "A1": {"rs": 80},
        "A2": {"rs": 40},
        "B1": {"rs": 90},
        "B2": {"rs": 70},
        "B3": {"rs": 60},
    }
    leaders = sector_export.compute_leaders_payload(
        close_df=close_df,
        sector_map=sector_map,
        rs_map=rs_map,
        indices_data={"indices": []},
        asof_ymd=dates[-1],
    )
    assert leaders["tracked_count"] == 6
    by_ind = {r["name"]: r for r in leaders["groups"]["industries"]}
    assert "Unclassified" in by_ind
    alpha = by_ind["AlphaInd"]
    assert alpha["count"] == 2
    assert alpha["up_count"] == 1  # A1 up, A2 down -> up 1 of 2
    assert alpha["rs_avg"] == pytest.approx(60.0)
    # Equal-weight 1D: (+10% + -5%) / 2 = +2.5%
    assert alpha["ret_1d_pct"] == pytest.approx(2.5)
    assert alpha["flags"]["1d"] == "green"

    chem = by_ind["Chemicals"]
    assert chem["count"] == 3 and chem["up_count"] == 3
    assert chem["all_green"] is True

    clusters = sector_export.compute_clusters_payload(
        close_df=close_df,
        sector_map=sector_map,
        asof_ymd=dates[-1],
        min_stocks=3,
    )
    # AlphaInd has only 2 stocks -> hidden when min_stocks=3
    cl_names = [r["name"] for r in clusters["industries"]]
    assert "AlphaInd" not in cl_names
    assert cl_names == ["Chemicals"]
    ch_cl = clusters["industries"][0]
    assert ch_cl["h3m_count"] == 2  # B1, B2 (B3 has < 63 bars)
    assert ch_cl["h3m_pct"] == pytest.approx(66.7)
    assert ch_cl["h1m_count"] == 3  # B1, B2, B3
    assert ch_cl["h1m_pct"] == pytest.approx(100.0)
    assert clusters["top5_industries"] == ["Chemicals"]

    closes_p = sector_export.build_closes_payload(close_df, asof_ymd=dates[-1], max_days=60)
    assert closes_p["scale"] == 100
    assert len(closes_p["dates"]) == 60
    b3_idx = closes_p["symbols"].index("B3")
    assert closes_p["closes"][b3_idx][0] is None
    assert closes_p["closes"][b3_idx][-1] == 4500

    # RRG computation covers all broad sectors (>=3 stocks) and industries, not capped at 7
    rrg_dates = pd.bdate_range("2026-01-01", periods=100).strftime("%Y-%m-%d").tolist()
    rrg_cols = {}
    rrg_sym_meta = {}
    for s_idx in range(9):
        sec_name = f"Sector{s_idx}"
        ind_name = f"Industry{s_idx}"
        for k in range(3):
            sym = f"S{s_idx}_{k}"
            rrg_cols[sym] = [100.0 + i * (0.2 + 0.05 * s_idx) for i in range(100)]
            rrg_sym_meta[sym] = {"sector": sec_name, "industry": ind_name}
    rrg_df = pd.DataFrame(rrg_cols, index=rrg_dates)
    rrg_p = sector_export.compute_rrg_payload(
        rrg_df,
        {"symbols": rrg_sym_meta},
        asof_ymd=rrg_dates[-1],
        min_stocks=3,
    )
    assert len(rrg_p["daily"]["sectors"]) == 9
    assert len(rrg_p["industries_daily"]["sectors"]) == 9
    assert len(rrg_p["weekly"]["sectors"]) == 9


def test_export_site_includes_swing_setup_candlestick_charts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import export_site

    idx = pd.bdate_range("2025-10-01", periods=100, tz=IST)
    closes = np.linspace(100.0, 140.0, 100)
    df_sw = pd.DataFrame(
        {"open": closes - 0.5, "high": closes + 1.0, "low": closes - 1.0, "close": closes, "volume": np.full(100, 50000.0)},
        index=idx,
    )

    out_dir = tmp_path / "site_data"
    sec_dir = out_dir / "sector"
    sec_dir.mkdir(parents=True, exist_ok=True)
    (sec_dir / "setups-daily.json").write_text(json.dumps({"by_symbol": {"SWINGONLY": [{"sector": "Consumer"}]}}), encoding="utf-8")

    class _SwingStub:
        def reset_scan_stats(self): pass
        def get_scan_stats(self): return {"rest_calls": 0, "throttle_events": 0}
        def prepare(self, symbols, refresh_cache=False): return list(symbols), []
        def fetch_ohlcv(self, symbol, timeframe, lookback_days=300, refresh_cache=False, asof=None):
            if symbol == "SWINGONLY" and timeframe == "1d":
                return df_sw.copy()
            return pd.DataFrame()

    monkeypatch.setattr(export_site, "now_ist", lambda: idx[-1].to_pydatetime().replace(hour=16, minute=0))
    export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1d",),
        explicit_symbols=("OTHER",),
        provider=_SwingStub(),
        bars_to_show=60,
    )
    sw_chart = out_dir / "charts" / "SWINGONLY.json"
    assert sw_chart.exists(), "Swing Setup symbol should get daily candlestick chart JSON"
    payload = json.loads(sw_chart.read_text(encoding="utf-8"))
    assert payload["timeframes"]["1d"]["fmt"] == "c2"
    assert len(payload["timeframes"]["1d"]["bars"]) == 60


def test_live_sector_rs_read_setups_and_premarket_digest(tmp_path: Path) -> None:
    import json
    import sector_export
    import export_site

    dates = pd.bdate_range("2026-01-01", periods=130).strftime("%Y-%m-%d").tolist()
    cols = {}
    sym_meta = {}
    for idx in range(12):
        ind = "IndAlpha" if idx < 6 else "IndBeta"
        sec = "Industrials" if idx < 6 else "Materials"
        sym = f"STK{idx}"
        # First 6 trend strongly up and consolidate tightly last 10 days; last 6 trend down
        if idx < 6:
            series = list(np.linspace(100.0, 150.0, 120)) + [150.0 + (k % 2) * 0.5 for k in range(10)]
        else:
            series = list(np.linspace(150.0, 100.0, 130))
        cols[sym] = series
        sym_meta[sym] = {"sector": sec, "industry": ind}

    close_df = pd.DataFrame(cols, index=dates)
    smap = {"industries": {"IndAlpha": "Industrials", "IndBeta": "Materials"}, "symbols": sym_meta}
    rs_out = sector_export.compute_live_rs_payload(close_df, smap, {}, dates[-1])
    assert rs_out["stocks"]["STK0"]["rs"] > rs_out["stocks"]["STK11"]["rs"]

    read_out, sess_out, hl_out = sector_export.compute_live_read_sessions_highs(
        close_df, {"history": []}, {"sessions": []}, -2.1, dates[-1]
    )
    assert read_out["total_stocks"] == 12
    assert read_out["today"]["p10_ema"] == pytest.approx(50.0)
    assert read_out["today"]["p20_ema"] == pytest.approx(50.0)
    assert read_out["today"]["p50"] == pytest.approx(50.0)
    assert "10 EMA" in read_out["summary_text"] and "20 EMA" in read_out["summary_text"]
    assert sess_out["sessions"][-1]["date"] == dates[-1]
    assert sess_out["sessions"][-1]["p10_ema"] == pytest.approx(50.0)
    assert sess_out["sessions"][-1]["p20_ema"] == pytest.approx(50.0)
    assert len(hl_out["horizons"]) == 2

    secs_out, daily_out, weekly_out = sector_export.compute_live_sectors_and_setups(
        close_df, smap, rs_out["stocks"], {}, dates[-1]
    )
    assert secs_out["top_sectors"][0]["sector"] == "IndAlpha"
    assert daily_out["count"] >= 4
    assert weekly_out["count"] >= 1

    # Verify premarket digest formats cleanly without throwing
    out_dir = tmp_path / "site"
    (out_dir / "sector").mkdir(parents=True, exist_ok=True)
    (out_dir / "sector" / "clusters.json").write_text(json.dumps({"top5_industries": ["IndAlpha"]}), encoding="utf-8")
    (out_dir / "sector" / "leaders.json").write_text(json.dumps({"groups": {"industries": [{"name": "IndAlpha", "all_green": True, "count": 6}]}}), encoding="utf-8")
    (out_dir / "summary.json").write_text(json.dumps({"results": {"1d": {"watchlist": [{"symbol": "STK0", "is_tight_coil": True, "dist_to_breakout_pct": 1.2}]}}}), encoding="utf-8")
    digest = export_site.build_premarket_digest(out_dir)
    assert "Top 5 High Clusters: IndAlpha" in digest
    assert "STK0 (1.2%)" in digest


def test_a2_rs_recomputation_percentiles_and_60_bar_cutoff() -> None:
    import sector_export

    dates = pd.bdate_range("2026-01-01", periods=80).strftime("%Y-%m-%d").tolist()
    cols = {
        "TOP": np.linspace(100.0, 200.0, 80),
        "MID": np.linspace(100.0, 120.0, 80),
        "LOW": np.linspace(120.0, 80.0, 80),
        "SHORT": [np.nan] * 30 + list(np.linspace(100.0, 180.0, 50)),  # 50 bars < 60
    }
    close_df = pd.DataFrame(cols, index=dates)
    smap = {"symbols": {k: {"sector": "Industrials", "industry": "IndA"} for k in cols}}
    existing = {"stocks": {"SHORT": {"rs": 88}, "STALE": {"rs": 77}}}

    out = sector_export.compute_live_rs_payload(close_df, smap, existing, dates[-1])
    assert out["asof"] == dates[-1]
    assert out["stocks"]["TOP"]["rs"] == 99
    assert out["stocks"]["MID"]["rs"] == 50
    assert out["stocks"]["LOW"]["rs"] == 1
    assert out["stocks"]["SHORT"]["rs"] is None
    assert out["stocks"]["STALE"]["rs"] is None


def test_c2_news_pruning_30_days_and_20_items() -> None:
    import sector_export

    existing = {
        "items": {
            "OLDCO": [["2026-10-01", "Too old", "NSE", ""]],
            "BIGCO": [[f"2026-12-{10 - (i // 3):02d}", f"Item {i}", "NSE", ""] for i in range(25)],
        }
    }
    out = sector_export.merge_corporate_announcements(existing, [], "2026-12-11")
    assert "OLDCO" not in out["items"]
    assert len(out["items"]["BIGCO"]) == 20


def test_fno_coiling_watchlist_telegram_alerts_all_timeframes(tmp_path: Path, monkeypatch) -> None:
    import datetime as dt
    import json
    import pandas as pd
    import export_site
    from screener import RuleEval

    out_dir = tmp_path / "docs_data"
    cache_dir = tmp_path / "cache"
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)

    # Seed prior summary so alert diffing is active (and ensure daily wrap doesn't fire)
    (out_dir / "summary.json").write_text(
        json.dumps({
            "daily_summary_date": "2026-12-17",
            "results": {
                "1d": {
                    "breakouts": [{"symbol": "PREV", "timestamp": "2026-12-16 00:00:00+05:30"}],
                    "watchlist": [{"symbol": "ALREADYCOIL", "timestamp": "2026-12-16 00:00:00+05:30"}],
                }
            },
        }),
        encoding="utf-8",
    )

    monkeypatch.setattr(export_site, "now_ist", lambda: dt.datetime(2026, 12, 17, 10, 30, tzinfo=export_site.IST))
    monkeypatch.setattr(
        export_site,
        "resolve_export_universe",
        lambda *_a, **_kw: (
            ["SIEMENS", "ALREADYCOIL", "SMALLCO"],
            {"SIEMENS": "F&O", "ALREADYCOIL": "F&O+IPO", "SMALLCO": "NSE"},
            {"F&O": 2, "IPO": 1, "NSE": 1},
        ),
    )

    def _mk_wl(sym: str, tf: str) -> RuleEval:
        return RuleEval(
            symbol=sym,
            timeframe=tf,
            timestamp=pd.Timestamp("2026-12-17 10:15:00+05:30"),
            close=3800.0,
            pct_change=0.5,
            breakout_level=3824.5,
            coil_low=3742.9,
            coil_width_pct=1.0,
            coil_bars=8,
            contraction_ratio=0.7,
            vol_ratio=1.2,
            rvol_ratio=1.4,
            rsi14=60.0,
            ext_ema21_pct=1.0,
            strong_close_ratio=0.7,
            passed_required=False,
            is_coiling_watchlist=True,
            is_tight_coil=True,
            dist_to_breakout_pct=0.64,
            readiness_score=4,
            failed_rules=["breakout"],
            is_forming=True,
            confirmed=False,
        )

    def _fake_scan(**kwargs):
        tfs = kwargs["timeframes"]
        res = {
            tf: [_mk_wl("SIEMENS", tf)] + ([_mk_wl("ALREADYCOIL", tf), _mk_wl("SMALLCO", tf)] if tf == "1d" else [])
            for tf in tfs
        }
        return res, [], {}, [], True

    monkeypatch.setattr(export_site, "run_scan_once", _fake_scan)
    monkeypatch.setattr(export_site, "_resolve_sectors", lambda *_a, **_kw: {})
    monkeypatch.setattr(export_site, "_resolve_high52w_map", lambda *_a, **_kw: {})
    monkeypatch.setattr(export_site, "_resolve_earnings_map", lambda *_a, **_kw: {})
    monkeypatch.setattr(export_site, "_compute_nifty_rs_for_tf", lambda *_a, **_kw: {})

    sent_alerts: list[str] = []
    monkeypatch.setattr(export_site, "send_telegram_alert", lambda txt: sent_alerts.append(txt) or True)

    stub_provider = type("_P", (), {"fetch_ohlcv": lambda *a, **kw: pd.DataFrame()})()
    export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1w", "1d", "1h", "15m"),
        provider=stub_provider,
        snapshot_only=False,
        include_all_nse=False,
    )

    wl_msgs = [m for m in sent_alerts if "F&amp;O Coiling Watchlist Alert" in m]
    assert len(wl_msgs) == 1
    msg = wl_msgs[0]
    for tf_hdr in ("1W COILING WATCHLIST", "1D COILING WATCHLIST", "1H COILING WATCHLIST", "15M COILING WATCHLIST"):
        assert tf_hdr in msg
    assert "SIEMENS" in msg
    assert "SMALLCO" not in msg
    assert "ALREADYCOIL" not in msg

    # Second run with same watchlist should NOT re-alert SIEMENS
    sent_alerts.clear()
    export_site.run_export(
        output_dir=out_dir,
        base_dir=tmp_path,
        timeframes=("1w", "1d", "1h", "15m"),
        provider=stub_provider,
        snapshot_only=False,
        include_all_nse=False,
    )
    assert not [m for m in sent_alerts if "F&amp;O Coiling Watchlist Alert" in m]


def test_fii_dii_telegram_message_format_and_dedup(tmp_path: Path, monkeypatch) -> None:
    import json
    import fii_dii_export as fde
    import telegram_status

    sample_payload = {
        "asof": "2026-12-17",
        "latest_cash": {
            "date": "2026-12-17",
            "fii": {"buy": 14220.8, "sell": 12748.14, "net": 1472.66},
            "dii": {"buy": 15790.01, "sell": 14439.52, "net": 1350.49},
            "combined_net": 2823.15,
        },
        "streaks": {"fii": 4, "dii": 1},
        "latest_oi": {
            "date": "2026-12-17",
            "pcr": 1.12,
            "participants": {
                "FII": {
                    "fut_idx_long": 44412,
                    "fut_idx_short": 142605,
                    "fut_idx_net": -98193,
                    "fut_idx_long_pct": 23.75,
                    "fut_stk_long": 3458726,
                    "fut_stk_short": 2746073,
                    "fut_stk_net": 712653,
                    "fut_stk_long_pct": 55.74,
                    "opt_call_net": -164622,
                    "opt_put_net": 283575,
                },
                "DII": {
                    "fut_idx_net": 15996,
                    "fut_stk_net": -4136611,
                },
            },
        },
    }

    msg = fde.build_fii_dii_telegram_message(sample_payload)
    for token in (
        "📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · F&O Positioning",
        "📅 17-Dec-2026",
        "📊 SENTIMENT OVERVIEW",
        "PCR: 1.12 — ⚪ Neutral",
        "🏦 FII INDEX FUTURES",
        "├ Long: +44.4K contracts",
        "├ Short: +142.6K contracts",
        "└ 🔴 Net: -98.2K ⬇️ SHORT HEAVY",
        "📋 FII INDEX OPTIONS",
        "📦 FII STOCK FUTURES",
        "🏛️ DII POSITIONING",
        "💵 CASH FLOW (₹ Cr)",
        "⚡ BOTTOM LINE:",
        "📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · by TradeMatrix",
    ):
        assert token in msg

    out_path = tmp_path / "fii_dii.json"
    out_path.write_text(
        json.dumps({
            "cash_history": [sample_payload["latest_cash"]],
            "oi_history": [sample_payload["latest_oi"]],
        }),
        encoding="utf-8",
    )

    sent: list[str] = []
    monkeypatch.setattr(fde, "fetch_cash_fiidii", lambda _s: None)
    monkeypatch.setattr(fde, "fetch_india_vix", lambda _s: None)
    monkeypatch.setattr(fde, "fetch_participant_oi_day", lambda _s, _d: None)
    monkeypatch.setattr(
        telegram_status,
        "send_telegram_with_status",
        lambda text, kind="fii_dii", status_path=None, **_kw: sent.append(text) or True,
    )

    res1 = fde.export_fii_dii(out_path, lookback_oi_days=0)
    assert len(sent) == 1
    assert res1["last_telegram_oi_date"] == "2026-12-17"

    # Second run with same latest_oi date should NOT re-send
    res2 = fde.export_fii_dii(out_path, lookback_oi_days=0)
    assert len(sent) == 1
    assert res2["last_telegram_oi_date"] == "2026-12-17"







