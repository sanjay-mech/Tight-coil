import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from breadth_snapshot import build_aggregate_breadth_snapshot
from export_site import _compute_nifty_rs_for_tf, check_pipeline_heartbeat
from sector_burst import is_market_hours_ist

IST = ZoneInfo("Asia/Kolkata")


class _FakeProvider:
    name = "yfinance"

    def __init__(self, frames):
        self.frames = frames

    def fetch_ohlcv(self, sym, tf, lookback_days=120, refresh_cache=False):
        return self.frames.get(sym)


def test_nifty_rs_requires_aligned_common_dates_h20():
    idx_n = pd.bdate_range("2026-01-01", periods=25)
    idx_s = pd.bdate_range("2025-11-01", periods=25)  # completely disjoint dates
    df_n = pd.DataFrame({"close": np.linspace(100, 110, 25)}, index=idx_n)
    df_s = pd.DataFrame({"close": np.linspace(100, 120, 25)}, index=idx_s)
    res = _compute_nifty_rs_for_tf(_FakeProvider({"^NSEI": df_n, "AAA": df_s}), ["AAA"], "1d", 120, bars_period=20)
    assert res == {}


def test_heartbeat_rejects_future_timestamp_and_zero_eval_m20(tmp_path: Path):
    now = dt.datetime(2026, 12, 24, 12, 0, tzinfo=IST)
    (tmp_path / "summary.json").write_text(
        json.dumps({
            "scan_status": "ok",
            "evaluated_count": 0,
            "generated_at_utc": (now + dt.timedelta(minutes=30)).astimezone(dt.timezone.utc).isoformat(),
        }),
        encoding="utf-8",
    )
    import export_site
    orig = export_site.send_telegram_with_status
    export_site.send_telegram_with_status = lambda *a, **kw: False
    try:
        r2 = export_site.check_pipeline_heartbeat(output_dir=tmp_path, now_ist_dt=now)
    finally:
        export_site.send_telegram_with_status = orig
    assert r2["ok"] is False


def test_breadth_snapshot_flags_date_skew_stale_h55():
    snap = build_aggregate_breadth_snapshot(
        read_payload={"asof": "2026-11-01", "total_stocks": 1500, "today": {"p50": 55.0}},
        indices_payload={"asof": "2026-12-26", "indices": []},
        basis="intraday",
        state="DELAYED",
        delay_minutes=5,
    )
    assert snap["state"] == "STALE"
    assert snap["data_skew"] is True
    assert snap["delay_minutes"] == 0


def test_sector_burst_excludes_nse_holiday_from_market_hours_m59(tmp_path: Path):
    hol = tmp_path / "nse_holidays.json"
    hol.write_text(json.dumps(["2026-12-25"]), encoding="utf-8")
    xmas = dt.datetime(2026, 12, 25, 11, 0, tzinfo=IST)
    assert is_market_hours_ist(now_dt=xmas, holidays_path=hol) is False
