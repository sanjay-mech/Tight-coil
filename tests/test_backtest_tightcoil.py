"""Tests for Feature 5 Offline Backtest (no look-ahead bias, costs, drawdown)."""
from __future__ import annotations

import pandas as pd

import backtest_tightcoil as bt


def _synthetic_df(n: int = 260, spike_at: int = 230, future_crash: bool = False) -> pd.DataFrame:
    dates = pd.date_range("2025-01-01", periods=n, freq="B")
    opens, highs, lows, closes = [], [], [], []
    price = 100.0
    for idx in range(n):
        if idx < spike_at - 10:
            price += 0.25
            o, h, l, c = price - 0.1, price + 0.5, price - 0.5, price
        elif idx < spike_at:
            # Tight coil around price
            o, h, l, c = price, price + 0.6, price - 0.6, price + 0.05
        elif idx == spike_at:
            # Breakout close above prior 60-bar high
            o, h, l, c = price, price + 5.0, price - 0.2, price + 4.8
            price = c
        elif idx == spike_at + 1:
            o, h, l, c = price + 0.2, price + 1.0, price - 0.3, price + 0.8
            price = c
        else:
            delta = -2.0 if future_crash else 1.0
            price = max(10.0, price + delta)
            o, h, l, c = price, price + 0.5, price - 0.5, price
        opens.append(o)
        highs.append(h)
        lows.append(l)
        closes.append(c)
    return pd.DataFrame({"Open": opens, "High": highs, "Low": lows, "Close": closes}, index=dates)


def test_backtest_next_bar_entry_and_no_lookahead():
    cfg = {
        "capital": 100000,
        "risk_per_trade_pct": 1.0,
        "target_r": 2.0,
        "max_hold_bars": 20,
        "slippage_bps": 10,
        "round_trip_cost_pct": 0.25,
        "lookback_high_bars": 60,
        "coil_bars": 10,
        "max_coil_width_pct": 12.0,
        "min_bars": 210,
    }
    df_up = _synthetic_df(future_crash=False)
    df_dn = _synthetic_df(future_crash=True)
    tr_up = bt.backtest_symbol_df("TEST", df_up, cfg)
    tr_dn = bt.backtest_symbol_df("TEST", df_dn, cfg)
    assert len(tr_up) >= 1 and len(tr_dn) >= 1
    # Signal date and entry price MUST be identical regardless of future crash (zero look-ahead)
    assert tr_up[0]["signal_date"] == tr_dn[0]["signal_date"]
    assert tr_up[0]["entry_date"] == tr_dn[0]["entry_date"]
    assert tr_up[0]["entry"] == tr_dn[0]["entry"]
    assert tr_dn[0]["r_mult"] < tr_up[0]["r_mult"]


def test_summarize_trades_computes_metrics_and_drawdown():
    trades = [
        {"symbol": "A", "exit_date": "2026-01-10", "r_mult": 2.0},
        {"symbol": "B", "exit_date": "2026-01-11", "r_mult": -1.0},
        {"symbol": "C", "exit_date": "2026-01-12", "r_mult": -1.0},
    ]
    st = bt.summarize_trades(trades, {"capital": 100000, "risk_per_trade_pct": 1.0})
    assert st["trades_count"] == 3
    assert st["wins"] == 1
    assert st["win_rate_pct"] == 33.3
    assert st["avg_r"] == 0.0
    assert st["max_drawdown_pct"] < 0
