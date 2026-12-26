import datetime as dt
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from admin_realtime import RealtimeCandleEngine
from sector_export import compute_money_flow_payload
from sector_mm import classify_mm_zone

IST = ZoneInfo("Asia/Kolkata")


def test_mm_classify_uses_legacy_zones_when_legacy_metric_m01():
    cfg = {
        "active_metric": "mm_legacy",
        "zones": [{"name": "Strong", "min": 6.59}, {"name": "Very weak", "min": -9999}],
        "legacy_zones": [{"name": "Strong", "min": 25.0}, {"name": "Very weak", "min": -9999}],
    }
    # 10.0 is Strong under percentage zones, but Very weak under legacy raw-count zones
    res = classify_mm_zone(10.0, cfg=cfg)
    assert res["zone"] == "Very weak"


def test_special_session_bucket_anchored_to_actual_open_m47():
    ts = dt.datetime(2026, 11, 8, 10, 5, tzinfo=IST)
    bts = RealtimeCandleEngine.bucket_timestamp(ts, "1h", session_open=dt.time(10, 0))
    assert bts is not None
    assert bts.hour == 10 and bts.minute == 0


def test_market_segment_zero_change_ranks_above_negative_h33():
    dates = pd.bdate_range("2026-10-01", periods=30)
    # Segment A (Large): flat 0.0%; Segment B (Mid): declining -10%
    df = pd.DataFrame(
        {
            "L1": np.full(30, 100.0),
            "M1": np.linspace(100.0, 90.0, 30),
        },
        index=dates,
    )
    res = compute_money_flow_payload(
        close_df=df,
        asof_ymd=dates[-1].strftime("%Y-%m-%d"),
        cap_buckets={"Large Cap": ["L1"], "Mid Cap": ["M1"]},
    )
    segs = {s["name"]: s for s in res["segments"]}
    assert "Large Cap" in segs and "Mid Cap" in segs
    assert segs["Large Cap"]["points"] > segs["Mid Cap"]["points"]
