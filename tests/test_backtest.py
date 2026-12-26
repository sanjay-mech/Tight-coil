"""Tests for backtest delivery/intraday costs, stop-first tie-breaker, gaps, and fixed-horizon returns."""
from __future__ import annotations

import pandas as pd

import backtest_tightcoil as bt


def _build_breakout_df(entry_open: float, bar_after_high: float, bar_after_low: float, bar_after_open: float) -> pd.DataFrame:
    idx = pd.bdate_range(end="2026-12-24", periods=230)
    # 210 rising bars so close > EMA50 > EMA200, then 10 tight coil bars, 1 breakout bar, 1 entry bar, 6 hold bars
    opens, highs, lows, closes = [], [], [], []
    for i in range(210):
        px = 100.0 + i * 0.25
        opens.append(px - 0.5)
        highs.append(px + 1.0)
        lows.append(px - 1.0)
        closes.append(px)
    # 10-bar tight coil near 152 (range 150..154 => ~2.6% coil width)
    for _ in range(10):
        opens.append(152.0)
        highs.append(154.0)
        lows.append(150.0)
        closes.append(152.5)
    # Breakout bar (index 220): closes above 60b high (154) in top 30% of bar
    opens.append(153.0)
    highs.append(157.0)
    lows.append(152.5)
    closes.append(156.8)
    # Entry bar (index 221): configured open/high/low
    opens.append(entry_open)
    highs.append(max(entry_open, bar_after_high))
    lows.append(min(entry_open, bar_after_low))
    closes.append((entry_open + bar_after_high) * 0.5)
    # Following bars (index 222..229)
    for _ in range(8):
        opens.append(bar_after_open)
        highs.append(bar_after_open + 1.0)
        lows.append(bar_after_open - 1.0)
        closes.append(bar_after_open)

    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes},
        index=idx,
    )


def test_delivery_vs_intraday_costs_differ() -> None:
    cfg = bt.load_config()
    del_cost = bt.compute_round_trip_cost_per_share(100.0, 110.0, 100, cfg, mode="delivery")
    intra_cost = bt.compute_round_trip_cost_per_share(100.0, 110.0, 100, cfg, mode="intraday")
    # Delivery pays 0.1% STT on both sides + stamp + DP => meaningfully higher than intraday
    assert del_cost > intra_cost > 0.0


def test_stop_wins_when_both_stop_and_target_hit_same_candle() -> None:
    cfg = bt.load_config()
    cfg["slippage_bps"] = 0
    # Entry 157.0, stop = 150.0, risk = 7.0, target = 171.0
    # Same candle hits BOTH low 149.0 (<= stop) and high 175.0 (>= target)
    df = _build_breakout_df(entry_open=157.0, bar_after_high=175.0, bar_after_low=149.0, bar_after_open=160.0)
    trades = bt.backtest_symbol_df("BOTH", df, cfg)
    assert len(trades) == 1
    assert trades[0]["outcome"] == "Stop"
    assert trades[0]["exit"] == 150.0
    assert "ret_5d_pct" in trades[0]


def test_gap_below_stop_fills_at_open() -> None:
    cfg = bt.load_config()
    cfg["slippage_bps"] = 0
    # Entry bar opens at 157, gaps down on next bar? Test gap on entry bar open < stop is skipped if risk <= 0,
    # so construct entry normal (157) and gap-down on bar 222 (open=145 < stop=150).
    df = _build_breakout_df(entry_open=157.0, bar_after_high=158.0, bar_after_low=155.0, bar_after_open=145.0)
    trades = bt.backtest_symbol_df("GAP", df, cfg)
    assert len(trades) == 1
    assert trades[0]["outcome"] == "Stop"
    assert trades[0]["exit"] == 145.0  # filled at gap open, not stop_px 150.0
