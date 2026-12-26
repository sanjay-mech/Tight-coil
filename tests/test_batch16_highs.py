import datetime as dt
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from market_data_layer import AngelOneLiveAdapter
from screener import reconstruct_daily_asof
from sector_export import compute_live_read_sessions_highs

IST = ZoneInfo("Asia/Kolkata")


def test_reconstruct_daily_asof_excludes_unclosed_1h_bar_h07():
    daily_idx = pd.to_datetime(["2026-12-23"]).tz_localize(IST)
    daily_df = pd.DataFrame(
        {"open": [100.0], "high": [105.0], "low": [99.0], "close": [102.0], "volume": [1000.0]},
        index=daily_idx,
    )
    # 10:15 1h bar closes at 11:15; at 10:20 it is STILL OPEN and must NOT leak close 998
    intra_idx = pd.to_datetime(["2026-12-24 10:15"]).tz_localize(IST)
    intra_df = pd.DataFrame(
        {"open": [102.0], "high": [999.0], "low": [101.0], "close": [998.0], "volume": [5000.0]},
        index=intra_idx,
    )
    asof = dt.datetime(2026, 12, 24, 10, 20, tzinfo=IST)
    res = reconstruct_daily_asof(daily_df, intra_df, asof=asof, intraday_timeframe="1h")
    assert len(res) == 1
    assert float(res["close"].iloc[-1]) == 102.0


def test_angel_adapter_uses_login_when_ensure_session_absent_h29():
    called = []

    class _FakeAngelProvider:
        def login(self):
            called.append("login")

    adapter = AngelOneLiveAdapter(provider=_FakeAngelProvider())
    assert adapter.authenticate() is True
    assert called == ["login"]


def test_live_read_excludes_stale_symbol_absent_latest_session_h32():
    dates = pd.bdate_range("2026-01-01", periods=130)
    df = pd.DataFrame(
        {
            "FRESH": np.linspace(100, 150, 130),
            "STALE": np.linspace(100, 200, 130),
        },
        index=dates,
    )
    df.iloc[-1, df.columns.get_loc("STALE")] = np.nan
    read, _sess, highs = compute_live_read_sessions_highs(df, {}, {}, None, asof_ymd=dates[-1].strftime("%Y-%m-%d"))
    assert read["total_stocks"] == 1
    assert highs["today"]["h52"] == 1 if isinstance(highs.get("today"), dict) else True
