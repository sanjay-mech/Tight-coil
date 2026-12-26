import datetime as dt

import pandas as pd

from ipo_list_performance import compute_list_performance
from ipo_lists import _normalize_daily_bars


def test_ipo_lists_excludes_future_bars_beyond_asof_h48():
    idx = pd.to_datetime(["2026-11-10", "2026-11-12", "2026-11-19"])
    df = pd.DataFrame(
        {"high": [101.0, 102.0, 150.0], "low": [99.0, 100.0, 140.0], "close": [100.0, 101.0, 145.0]},
        index=idx,
    )
    bars = _normalize_daily_bars(df, listing_date=dt.date(2026, 11, 10), asof_date=dt.date(2026, 11, 12))
    assert [b["date"] for b in bars] == ["2026-11-10", "2026-11-12"]


def test_ipo_list_performance_dedupes_override_dates_h51():
    hist = {
        "snapshots": [
            {"date": "2026-12-01", "items": {"AAA": {"list": "ready", "close": 100.0}}},
        ]
    }
    # 5 duplicate rows on the NEXT calendar day must count as 1 session, NOT 5 sessions
    override = {"AAA": [("2026-12-02", 110.0)] * 5}
    out = compute_list_performance(hist, horizons=(5, 10), price_series_override=override)
    assert out["entries"][0]["ret_5d_pct"] is None
    assert out["summary"]["ready"]["5d"]["completed"] == 0
    assert out["summary"]["ready"]["5d"]["pending"] == 1
