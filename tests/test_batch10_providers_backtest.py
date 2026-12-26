import datetime as dt
from zoneinfo import ZoneInfo

import pandas as pd

from backtest_tightcoil import summarize_trades
from providers import AngelOneProvider

IST = ZoneInfo("Asia/Kolkata")


def test_summarize_trades_simultaneous_entries_no_sequential_compound_h06_m23():
    trades = [
        {"symbol": "AAA", "entry_date": "2026-12-01", "exit_date": "2026-12-05", "r_mult": 1.0},
        {"symbol": "BBB", "entry_date": "2026-12-01", "exit_date": "2026-12-05", "r_mult": 1.0},
    ]
    res = summarize_trades(trades, {"capital": 100000, "risk_per_trade_pct": 1.0})
    # Both entered at 100,000 capital with 1,000 risk each -> 102,000 (NOT 102,010)
    assert res["final_equity"] == 102000.0
    # No losing trades -> profit_factor must be None (not 99.0 sentinel)
    assert res["profit_factor"] is None


def test_can_skip_intraday_fetch_rejects_stale_bar_with_fresh_mtime_h17():
    idx = pd.to_datetime(["2026-01-02 15:15"]).tz_localize(IST)
    cached = pd.DataFrame({"open": [100], "high": [101], "low": [99], "close": [100], "volume": [1000]}, index=idx)
    now = dt.datetime(2026, 1, 5, 11, 0, tzinfo=IST)  # Monday
    fresh_mtime = dt.datetime(2026, 1, 5, 10, 55, tzinfo=IST)
    assert AngelOneProvider._can_skip_intraday_fetch(cached, "15m", now, cache_mtime=fresh_mtime) is False
