"""Tests for Market Momentum fixes: holidays, missing data, splits, and universe size changes."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import sector_export as se


def _make_close_df(dates: list[str], data: dict[str, list[float]]) -> pd.DataFrame:
    return pd.DataFrame(data, index=dates)


def test_load_nse_holidays_reads_2026_2027_schema(tmp_path: Path):
    hol_file = tmp_path / "nse_holidays.json"
    hol_file.write_text(json.dumps({"holidays_2026_2027": ["2026-12-25", "2027-01-26"]}), encoding="utf-8")
    hols = se.load_nse_holidays(hol_file)
    assert "2026-12-25" in hols
    assert "2027-01-26" in hols


def test_mm_filters_out_holidays_and_weekends():
    # Include a holiday (2026-12-25) and a Saturday (2026-12-26) inside close_df
    bdays = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-09-01", periods=60)]
    dates = bdays + ["2026-12-25", "2026-12-26"]
    n = len(dates)
    arr = np.linspace(100.0, 120.0, n)
    df = _make_close_df(dates, {f"S{i}": arr.copy() for i in range(10)})
    res = se.compute_market_momentum_payload(
        close_df=df,
        asof_ymd="2026-12-24",
        holidays={"2026-12-25"},
    )
    out_dates = [r["date"] for r in res["series_30d"]]
    assert "2026-12-25" not in out_dates
    assert "2026-12-26" not in out_dates


def test_mm_missing_values_return_none_not_zero():
    # Too few sessions (<45) or sparse rolling window must return None, never 0 / 0.5
    short_df = _make_close_df(["2026-12-01", "2026-12-02"], {"A": [100.0, 105.0]})
    res_short = se.compute_market_momentum_payload(close_df=short_df, asof_ymd="2026-12-02")
    assert res_short["mm_today"] is None
    assert res_short["mm_up_pct"] is None
    assert res_short["breadth_ema10"] is None
    assert res_short["breadth_ema20"] is None
    assert res_short["breadth"] is None

    # All-NaN closes on a valid date range -> None values (no fake 0.0 / 0.5)
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-09-01", periods=55)]
    nan_df = _make_close_df(dates, {"A": [np.nan] * 55, "B": [np.nan] * 55})
    res_nan = se.compute_market_momentum_payload(close_df=nan_df, asof_ymd=dates[-1])
    assert res_nan["mm_today"] is None
    assert res_nan["mm_up_pct"] is None
    assert res_nan["breadth_ema10"] is None
    assert res_nan["breadth_ema20"] is None
    assert res_nan["breadth"] is None


def test_mm_excludes_unadjusted_split_or_bonus_jumps():
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-09-01", periods=55)]
    data = {}
    for i in range(10):
        vals = [100.0] * 55
        if i == 0:
            # Unadjusted 1:2 split (-50% single-day jump) on final bar
            vals[-1] = 50.0
        elif i == 1:
            # Unadjusted +100% jump on final bar
            vals[-1] = 200.0
        data[f"S{i}"] = vals
    df = _make_close_df(dates, data)
    res = se.compute_market_momentum_payload(close_df=df, asof_ymd=dates[-1])
    last = res["series_30d"][-1]
    assert last["suspected_splits"] == 2
    assert last["up_45"] == 0
    assert last["down_45"] == 0


def test_mm_pct_stable_when_stock_count_doubles():
    dates = [d.strftime("%Y-%m-%d") for d in pd.bdate_range("2026-09-01", periods=55)]

    def _build(n_stocks: int) -> pd.DataFrame:
        data = {}
        for i in range(n_stocks):
            vals = [100.0] * 55
            # Exactly 10% of stocks jump +5% on each of the last 10 sessions
            if i % 10 == 0:
                for k in range(45, 55):
                    vals[k] = vals[k - 1] * 1.05
            data[f"S{i}"] = vals
        return _make_close_df(dates, data)

    r100 = se.compute_market_momentum_payload(close_df=_build(100), asof_ymd=dates[-1], holidays=set())
    r200 = se.compute_market_momentum_payload(close_df=_build(200), asof_ymd=dates[-1], holidays=set())

    # Legacy raw-count MM DOUBLES when universe doubles (1.0 -> 2.0)
    assert r200["mm_today"] > r100["mm_today"] * 1.8
    # New percentage-based MM stays identical (10.0% vs 10.0%)!
    assert abs(r100["mm_up_pct"] - r200["mm_up_pct"]) < 0.01
    assert abs(r100["mm_up_pct"] - 10.0) < 0.01
