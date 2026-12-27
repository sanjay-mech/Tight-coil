from __future__ import annotations

import copy
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pandas as pd

import screener_backtest as sb
from screener import CONFIG


def _make_ohlcv(n: int, start: str = "2026-01-01 10:15") -> pd.DataFrame:
    idx = pd.date_range(start, periods=n, freq="B", tz="Asia/Kolkata")
    close = 100.0 + np.linspace(0, 20, n)
    return pd.DataFrame(
        {
            "open": close - 0.5,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": np.full(n, 10000.0),
        },
        index=idx,
    )


def test_h23_reports_short_history_cohort():
    cfg = copy.deepcopy(CONFIG)
    cfg["min_bars"] = 50
    provider = MagicMock()
    provider.name = "mock"
    short_df = _make_ohlcv(52)  # >= min_bars (live-eligible) but < min_bars + max_h + 5 (60)
    full_df = _make_ohlcv(80)

    def _fetch(sym, tf, lookback_days=0, refresh_cache=False):
        if sym == "^NSEI":
            return None
        return short_df if sym == "SHORT" else full_df

    provider.fetch_ohlcv.side_effect = _fetch
    prep = sb._prepare_backtest_frames(
        provider,
        symbols=["SHORT", "FULL"],
        timeframes=("1d",),
        cfg=cfg,
        max_h=5,
    )

    assert "FULL" in prep["ind"]["1d"]
    assert "SHORT" not in prep["ind"]["1d"]
    assert prep["meta"]["short_history_counts"]["1d"] == 1
    row = prep["short_history"]["1d"][0]
    assert row["symbol"] == "SHORT"
    assert row["bars"] == 52
    assert row["live_eligible"] is True


def test_h22_purged_embargo_split_fields_present():
    cfg = copy.deepcopy(CONFIG)
    cfg["min_bars"] = 20
    df = _make_ohlcv(80)
    provider = MagicMock()
    provider.name = "mock"
    provider.fetch_ohlcv.side_effect = lambda sym, tf, **kw: None if sym == "^NSEI" else df

    text, structured = sb.run_parameter_sweep(
        provider,
        symbols=["AAA"],
        cfg=cfg,
        timeframes=("1h",),
    )
    assert "purged_embargo=5b" in text
    assert structured["1h"]
    sample = structured["1h"][0]
    assert sample["purged_embargo_bars"] == 5
    assert "purged_count" in sample
    assert sample["h1_count"] + sample["h2_count"] + sample["purged_count"] == sample["all_count"]
