import datetime as dt
from zoneinfo import ZoneInfo

from providers import TickAggregator

IST = ZoneInfo("Asia/Kolkata")


def test_tick_aggregator_midday_baseline_and_reset_h08():
    agg = TickAggregator()
    t1 = dt.datetime(2026, 12, 24, 12, 5, tzinfo=IST)
    t2 = dt.datetime(2026, 12, 24, 12, 6, tzinfo=IST)
    t3 = dt.datetime(2026, 12, 24, 12, 7, tzinfo=IST)

    agg.on_tick("TEST", {"ltp": 100.0, "volume": 120000, "ts": t1})
    agg.on_tick("TEST", {"ltp": 101.0, "volume": 120010, "ts": t2})
    # Lower cumulative counter (reset/reconnect) must NOT add 119,000
    agg.on_tick("TEST", {"ltp": 100.5, "volume": 119000, "ts": t3})

    bars = list(agg._bars[("TEST", "15m")].values())
    assert len(bars) == 1
    assert float(bars[0]["volume"]) == 10.0
