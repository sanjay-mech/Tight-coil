import datetime as dt
from zoneinfo import ZoneInfo

import pandas as pd

from export_site import compute_signal_outcomes
from snapshot_pipeline import extract_data_as_of_utc

IST = ZoneInfo("Asia/Kolkata")
UTC = dt.timezone.utc


def test_snapshot_pipeline_uses_bar_end_time_for_15m_delay_h12():
    # A 15m bar open-labelled 15:15 closes at 15:30 IST (10:00 UTC)
    summary = {
        "results": {
            "15m": {
                "breakouts": [{"symbol": "TCS", "timeframe": "15m", "timestamp": "2026-12-24 15:15"}],
                "watchlist": [],
                "near_misses": [],
            }
        }
    }
    fallback = dt.datetime(2026, 12, 24, 10, 30, tzinfo=UTC)
    got = extract_data_as_of_utc(summary, fallback_utc=fallback)
    assert got == dt.datetime(2026, 12, 24, 10, 0, tzinfo=UTC)


def test_forward_ledger_prefers_logged_stop_over_reconstructed_h26(tmp_path):
    idx = pd.bdate_range("2026-11-10", periods=20, tz="Asia/Kolkata")
    df = pd.DataFrame(
        {"open": [100.0] * 20, "high": [102.0] * 20, "low": [90.0] * 20, "close": [100.0] * 20, "volume": [1000] * 20},
        index=idx,
    )
    sig_ts = idx[15].strftime("%Y-%m-%d %H:%M:%S%z")
    csv_path = tmp_path / "signals.csv"
    # Logged stop is 97.0 (NOT reconstructed coil low 90.0)
    csv_path.write_text(
        "timestamp,timeframe,symbol,close,breakout_level,stop,coil_width_pct,contraction_ratio,vol_ratio,confirmed\n"
        f"{sig_ts},1d,TST,100.0,99.0,97.0,2.0,0.7,1.5,True\n",
        encoding="utf-8",
    )

    class _Prov:
        name = "yfinance"
        def fetch_ohlcv(self, sym, tf, lookback_days=120, refresh_cache=False):
            return df

    out = compute_signal_outcomes(
        csv_path=csv_path,
        recent_rows=[],
        provider=_Prov(),
        lookback_map={"1d": 120},
        cfg={"min_bars": 210, "timeframes": {"1d": {"coil_bars": 10}}},
    )
    assert out["forward_trades"][0]["sl"] == 97.0
