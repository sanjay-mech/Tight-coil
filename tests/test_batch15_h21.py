import pandas as pd

from export_site import compute_signal_outcomes


class _MockProv:
    name = "yfinance"

    def __init__(self, df):
        self.df = df

    def fetch_ohlcv(self, sym, tf, lookback_days=120, refresh_cache=False):
        return self.df


def test_incomplete_7d_tracking_excluded_from_headline_stats_h21(tmp_path):
    idx = pd.bdate_range("2026-11-10", periods=20, tz="Asia/Kolkata")
    closes = [100.0] * 19 + [105.0]
    highs = [101.0] * 19 + [106.0]
    lows = [94.0] * 19 + [101.0]
    opens = [100.0] * 19 + [102.0]
    df = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": [1000] * 20},
        index=idx,
    )
    sig_ts = idx[18].strftime("%Y-%m-%d %H:%M:%S%z")
    csv_path = tmp_path / "signals.csv"
    csv_path.write_text(
        "timestamp,timeframe,symbol,close,breakout_level,stop,coil_width_pct,contraction_ratio,vol_ratio,confirmed\n"
        f"{sig_ts},1d,TST,100.0,99.0,94.0,2.0,0.7,1.5,True\n",
        encoding="utf-8",
    )
    out = compute_signal_outcomes(
        csv_path=csv_path,
        recent_rows=[],
        provider=_MockProv(df),
        lookback_map={"1d": 120},
        cfg={"min_bars": 210, "timeframes": {"1d": {"coil_bars": 10}}},
    )
    overall = out["overall"]
    # Only 1 post-signal day (+5%, no SL/target hit) -> MUST NOT inflate win_rate_7d_pct or avg_gain_7d_pct
    assert overall["win_rate_7d_pct"] is None
    assert overall["avg_gain_7d_pct"] is None
    assert len(out["forward_trades"]) == 1
    assert out["forward_trades"][0]["days_tracked"] == 1
