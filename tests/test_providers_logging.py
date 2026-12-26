"""Regression tests for providers.py logging and empty-batch cache preservation."""
from __future__ import annotations

import logging
from pathlib import Path
from unittest.mock import patch

import pandas as pd

from providers import YFinanceProvider


def _sample_cached_df() -> pd.DataFrame:
    idx = pd.date_range("2026-12-01", periods=5, freq="B", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": [100.0, 101.0, 102.0, 103.0, 104.0],
            "high": [102.0, 103.0, 104.0, 105.0, 106.0],
            "low": [99.0, 100.0, 101.0, 102.0, 103.0],
            "close": [101.0, 102.0, 103.0, 104.0, 105.0],
            "volume": [1000.0, 1100.0, 1200.0, 1300.0, 1400.0],
        },
        index=idx,
    )


def test_prefetch_scan_stops_after_3_empty_batches_and_preserves_cache(tmp_path: Path, caplog) -> None:
    provider = YFinanceProvider(cache_dir=tmp_path, batch_size=2)
    symbols = [f"SYM{i}" for i in range(8)]  # 4 chunks of 2 -> should stop at 3rd empty batch

    cached_df = _sample_cached_df()
    # Pre-seed cache for SYM0 so we can assert it is preserved untouched
    provider.cache.save("SYM0", "1d", cached_df)

    with (
        patch("yfinance.download", return_value=pd.DataFrame()) as mock_dl,
        patch.object(provider, "_reset_yf_crumb"),
        patch("providers.time.sleep"),
        caplog.at_level(logging.WARNING, logger="screener.providers"),
    ):
        provider.prefetch_scan(
            symbols=symbols,
            timeframes=["1d"],
            lookback_by_tf={"1d": 60},
            refresh_cache=True,
        )

    # 3 consecutive empty batches (each batch retries once with threads=False => 6 calls total)
    assert mock_dl.call_count == 6
    assert any("3 consecutive empty/401 batches" in rec.message for rec in caplog.records)

    # Cached data for SYM0 must still exist and retain identical close values
    after_df = provider.cache.load("SYM0", "1d")
    assert after_df is not None
    assert after_df["close"].tolist() == cached_df["close"].tolist()
