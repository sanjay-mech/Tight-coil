"""Tests for corporate-action (split/bonus) detection in fetch_sector_daily_closes."""
from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pandas as pd

import sector_export


def test_detect_corporate_action_symbols_flags_split_and_ignores_normal_stock() -> None:
    idx = pd.bdate_range(end="2026-12-24", periods=10).strftime("%Y-%m-%d")
    existing = pd.DataFrame(
        {
            "NORMAL": [100.0] * 10,
            "SPLIT2": [1000.0] * 10,
        },
        index=idx,
    )
    # 2:1 split retroactively halves historical closes for SPLIT2; NORMAL has tiny rounding diff
    recent = pd.DataFrame(
        {
            "NORMAL": [100.1] * 10,
            "SPLIT2": [500.0] * 10,
        },
        index=idx,
    )
    flagged = sector_export.detect_corporate_action_symbols(existing, recent, today_ymd="2026-12-25")
    assert flagged == ["SPLIT2"]


def test_fetch_sector_daily_closes_redownloads_split_adjusted_symbol(tmp_path: Path) -> None:
    idx = pd.bdate_range(end="2026-12-24", periods=255).strftime("%Y-%m-%d")
    existing = pd.DataFrame(
        {
            "NORMAL": [100.0 + i * 0.1 for i in range(255)],
            "SPLIT2": [1000.0 + i * 1.0 for i in range(255)],
        },
        index=idx,
    )
    parquet_path = tmp_path / "sector_1d_closes.parquet"
    existing.to_parquet(parquet_path)

    # First call (10d): recent data shows SPLIT2 halved (retroactive 2:1 split)
    recent_idx = idx[-10:]
    recent_cols = pd.MultiIndex.from_product([["NORMAL.NS", "SPLIT2.NS"], ["Close"]])
    recent_df = pd.DataFrame(
        {
            ("NORMAL.NS", "Close"): existing.loc[recent_idx, "NORMAL"].values,
            ("SPLIT2.NS", "Close"): existing.loc[recent_idx, "SPLIT2"].values / 2.0,
        },
        index=pd.to_datetime(recent_idx),
    )

    # Second call (1y re-download for SPLIT2 only): full adjusted history
    full_split_df = pd.DataFrame(
        {"Close": existing["SPLIT2"].values / 2.0},
        index=pd.to_datetime(idx),
    )

    calls = []

    def _fake_download(tickers, period, **kwargs):
        calls.append((list(tickers), period))
        if period == "10d":
            return recent_df
        if period == "1y":
            assert tickers == ["SPLIT2.NS"]
            return full_split_df
        return pd.DataFrame()

    with patch("yfinance.download", side_effect=_fake_download):
        out = sector_export.fetch_sector_daily_closes(["NORMAL", "SPLIT2"], tmp_path)

    assert len(calls) == 2
    assert calls[0][1] == "10d"
    assert calls[1] == (["SPLIT2.NS"], "1y")
    # Older history (bar 0) must now be adjusted (500.0, not stale 1000.0)
    assert out["SPLIT2"].iloc[0] == 500.0
    assert out["NORMAL"].iloc[0] == 100.0
