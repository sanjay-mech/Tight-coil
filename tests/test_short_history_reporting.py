"""Tests for Young IPO (<50 bars) labeling and separate signal_outcomes reporting."""
from __future__ import annotations

from pathlib import Path

import pandas as pd

import export_site


class _StubProvider:
    def __init__(self, frames: dict[str, pd.DataFrame]) -> None:
        self._frames = frames

    def fetch_ohlcv(self, symbol: str, timeframe: str, lookback_days: int = 300, refresh_cache: bool = False):
        return self._frames.get(symbol, pd.DataFrame())


def _mk_bars(n: int, start: str, step: float = 0.5) -> pd.DataFrame:
    idx = pd.bdate_range(start=start, periods=n, tz="Asia/Kolkata")
    closes = [100.0 + i * step for i in range(n)]
    return pd.DataFrame(
        {
            "open": [c - 0.2 for c in closes],
            "high": [c + 0.5 for c in closes],
            "low": [c - 0.5 for c in closes],
            "close": closes,
            "volume": [10000.0] * n,
        },
        index=idx,
    )


def test_compute_signal_outcomes_reports_young_ipo_separately(tmp_path: Path) -> None:
    df_young = _mk_bars(40, "2026-10-01")
    df_full = _mk_bars(240, "2026-01-01")

    sig_young_ts = df_young.index[30].strftime("%Y-%m-%d %H:%M:%S%z")
    sig_full_ts = df_full.index[225].strftime("%Y-%m-%d %H:%M:%S%z")

    csv_path = tmp_path / "signals.csv"
    csv_path.write_text(
        "timestamp,timeframe,symbol,close,breakout_level,stop,coil_width_pct,contraction_ratio,vol_ratio,confirmed\n"
        f"{sig_young_ts},1d,YOUNGCO,{df_young['close'].iloc[30]},114,110,3.0,0.7,1.8,True\n"
        f"{sig_full_ts},1d,FULLCO,{df_full['close'].iloc[225]},212,208,3.0,0.7,1.8,True\n",
        encoding="utf-8",
    )

    out = export_site.compute_signal_outcomes(
        csv_path=csv_path,
        recent_rows=[],
        provider=_StubProvider({"YOUNGCO": df_young, "FULLCO": df_full}),
        lookback_map={"1d": 300},
        cfg={"min_bars": 210, "timeframes": {"1d": {"coil_bars": 10}}},
    )

    by_ht = out["by_history_type"]
    assert by_ht["young_ema21"]["count"] == 1
    assert by_ht["full"]["count"] == 1

    ft_map = {t["symbol"]: t for t in out["forward_trades"]}
    assert ft_map["YOUNGCO"]["history_type"] == "young_ema21"
    assert ft_map["YOUNGCO"]["short_history_tag"] == "EMA21"
    assert ft_map["FULLCO"]["history_type"] == "full"
    assert ft_map["FULLCO"]["short_history_tag"] is None
