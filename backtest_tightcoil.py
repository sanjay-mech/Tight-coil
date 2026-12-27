"""Feature 5: Standalone Simplified Offline Backtest (NO look-ahead bias).

IMPORTANT (H-05): This module implements a standalone simplified 1D breakout
research strategy (EMA50/200 alignment + 10-bar coil + 60-bar high breakout)
and is NOT identical to the live Tight-Coil rules in ``screener.py``.
For exact live-rule backtests, use ``screener_backtest.py``.

Run offline only: python backtest_tightcoil.py
NOT executed in the 30-minute GitHub Actions scan job.

Strict causality:
- Signal evaluated on bar `i` close using ONLY bars `<= i`.
- Entry executes at bar `i+1` OPEN (plus slippage).
- Conservative tie-breaker: if both stop and target lie inside bar `j`, STOP wins.
- Transaction costs (STT/stamp/exchange/GST/brokerage proxy) and slippage deducted.
"""
from __future__ import annotations

import datetime as dt
import json
import math
import statistics
from pathlib import Path
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

import pandas as pd

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_CONFIG_PATH = Path("backtest_config.json")


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "capital": 100000,
        "risk_per_trade_pct": 1.0,
        "target_r": 2.0,
        "max_hold_bars": 20,
        "fixed_horizons": [5, 10, 20],
        "trade_mode": "delivery",
        "slippage_bps": 10,
        "cost_models": {
            "delivery": {
                "brokerage_pct_per_side": 0.0,
                "stt_buy_pct": 0.1,
                "stt_sell_pct": 0.1,
                "stamp_buy_pct": 0.015,
                "exchange_txn_pct_per_side": 0.00297,
                "sebi_pct_per_side": 0.0001,
                "gst_pct": 18.0,
                "dp_charges_inr_per_sell": 15.93,
            },
            "intraday": {
                "brokerage_pct_per_side": 0.03,
                "stt_buy_pct": 0.0,
                "stt_sell_pct": 0.025,
                "stamp_buy_pct": 0.003,
                "exchange_txn_pct_per_side": 0.00297,
                "sebi_pct_per_side": 0.0001,
                "gst_pct": 18.0,
                "dp_charges_inr_per_sell": 0.0,
            },
        },
        "max_symbols": 200,
        "lookback_high_bars": 60,
        "coil_bars": 10,
        "max_coil_width_pct": 12.0,
        "min_bars": 210,
        "cache_dir": "cache/yfinance",
        "out_path": "docs/data/backtest_summary.json",
    }
    p = Path(path)
    if p.exists():
        try:
            loaded = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def compute_round_trip_cost_per_share(
    entry_px: float,
    exit_px: float,
    qty: float,
    cfg: Dict[str, Any],
    mode: Optional[str] = None,
) -> float:
    """Compute itemized NSE round-trip transaction cost per share for delivery or intraday."""
    models = cfg.get("cost_models")
    trade_mode = str(mode or cfg.get("trade_mode") or "delivery").lower()
    if isinstance(models, dict) and isinstance(models.get(trade_mode), dict):
        m = models[trade_mode]
        brok_rate = float(m.get("brokerage_pct_per_side", 0.0)) / 100.0
        stt_buy = float(m.get("stt_buy_pct", 0.0)) / 100.0
        stt_sell = float(m.get("stt_sell_pct", 0.0)) / 100.0
        stamp_buy = float(m.get("stamp_buy_pct", 0.0)) / 100.0
        exch_rate = float(m.get("exchange_txn_pct_per_side", 0.00297)) / 100.0
        sebi_rate = float(m.get("sebi_pct_per_side", 0.0001)) / 100.0
        gst_rate = float(m.get("gst_pct", 18.0)) / 100.0
        dp_inr = float(m.get("dp_charges_inr_per_sell", 0.0))

        buy_val = entry_px * qty
        sell_val = exit_px * qty
        brokerage = (buy_val + sell_val) * brok_rate
        stt = buy_val * stt_buy + sell_val * stt_sell
        stamp = buy_val * stamp_buy
        exch = (buy_val + sell_val) * exch_rate
        sebi = (buy_val + sell_val) * sebi_rate
        gst = (brokerage + exch + sebi) * gst_rate
        dp = dp_inr if qty > 0 else 0.0
        total_inr = brokerage + stt + stamp + exch + sebi + gst + dp
        return total_inr / qty if qty > 0 else 0.0

    # Legacy single-percentage fallback
    cost_pct = float(cfg.get("round_trip_cost_pct", 0.25)) / 100.0
    return (entry_px + exit_px) * 0.5 * cost_pct


def _normalize_df(df: pd.DataFrame) -> Optional[pd.DataFrame]:
    if df is None or df.empty:
        return None
    cols = {str(c).lower(): c for c in df.columns}
    req = ("open", "high", "low", "close")
    if not all(k in cols for k in req):
        return None
    out = pd.DataFrame({
        "open": pd.to_numeric(df[cols["open"]], errors="coerce"),
        "high": pd.to_numeric(df[cols["high"]], errors="coerce"),
        "low": pd.to_numeric(df[cols["low"]], errors="coerce"),
        "close": pd.to_numeric(df[cols["close"]], errors="coerce"),
    }, index=df.index).dropna()
    return out if len(out) > 0 else None


def backtest_symbol_df(symbol: str, df: pd.DataFrame, cfg: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Simulate tight-coil 1D breakouts on one symbol with strict bar-by-bar causality."""
    data = _normalize_df(df)
    min_bars = int(cfg.get("min_bars", 210))
    if data is None or len(data) < min_bars + 2:
        return []

    lb = int(cfg.get("lookback_high_bars", 60))
    coil_n = int(cfg.get("coil_bars", 10))
    max_cw = float(cfg.get("max_coil_width_pct", 12.0))
    target_r = float(cfg.get("target_r", 2.0))
    max_hold = int(cfg.get("max_hold_bars", 20))
    slip = float(cfg.get("slippage_bps", 10)) / 10000.0
    capital = float(cfg.get("capital", 100000))
    risk_pct = float(cfg.get("risk_per_trade_pct", 1.0)) / 100.0
    trade_mode = str(cfg.get("trade_mode") or "delivery").lower()
    horizons = [int(h) for h in (cfg.get("fixed_horizons") or [5, 10, 20]) if int(h) > 0]

    closes = data["close"].tolist()
    opens = data["open"].tolist()
    highs = data["high"].tolist()
    lows = data["low"].tolist()
    dates = [str(idx)[:10] for idx in data.index]

    ema50_s = data["close"].ewm(span=50, adjust=False).mean().tolist()
    ema200_s = data["close"].ewm(span=200, adjust=False).mean().tolist()

    trades: List[Dict[str, Any]] = []
    i = max(200, lb, coil_n) + 1
    n = len(data)

    while i < n - 1:
        c = closes[i]
        # 1. Trend alignment (strictly <= i)
        if not (c > ema50_s[i] > ema200_s[i]):
            i += 1
            continue
        # 2. Tight coil on prior `coil_n` bars (excluding bar i)
        c_hi = max(highs[i - coil_n:i])
        c_lo = min(lows[i - coil_n:i])
        if c_lo <= 0 or c_hi <= c_lo:
            i += 1
            continue
        cw_pct = (c_hi - c_lo) / c_lo * 100.0
        if cw_pct > max_cw:
            i += 1
            continue
        # 3. Breakout close above prior `lb`-bar high (excluding bar i)
        prior_hi = max(highs[i - lb:i])
        if c <= prior_hi:
            i += 1
            continue
        # 4. Strong close in top 30% of bar range
        rng = highs[i] - lows[i]
        if rng > 0 and (c - lows[i]) / rng < 0.70:
            i += 1
            continue

        # Execute entry on NEXT bar OPEN (zero look-ahead)
        entry_idx = i + 1
        entry_px = opens[entry_idx] * (1.0 + slip)
        stop_px = c_lo
        risk_ps = entry_px - stop_px
        if risk_ps <= 0 or (risk_ps / entry_px) > 0.15:
            i += 1
            continue
        target_px = entry_px + target_r * risk_ps

        exit_idx = min(n - 1, entry_idx + max_hold - 1)
        exit_px = closes[exit_idx] * (1.0 - slip)
        outcome = "Time Exit"

        for j in range(entry_idx, min(n, entry_idx + max_hold)):
            # Conservative tie-breaker: check STOP first
            if lows[j] <= stop_px:
                exit_idx = j
                exit_px = min(opens[j], stop_px) * (1.0 - slip) if opens[j] < stop_px else stop_px * (1.0 - slip)
                outcome = "Stop"
                break
            if highs[j] >= target_px:
                exit_idx = j
                exit_px = max(opens[j], target_px) * (1.0 - slip) if opens[j] > target_px else target_px * (1.0 - slip)
                outcome = "Target"
                break

        gross_ret_ps = exit_px - entry_px
        qty_risk = int((capital * risk_pct) / risk_ps) if risk_ps > 0 else 0
        qty_cash = int(capital / entry_px) if entry_px > 0 else 0
        qty = min(qty_risk, qty_cash)
        if qty <= 0:
            i = exit_idx + 1
            continue
        cost_ps = compute_round_trip_cost_per_share(entry_px, exit_px, qty, cfg, mode=trade_mode)
        net_ret_ps = gross_ret_ps - cost_ps
        r_mult = net_ret_ps / risk_ps

        fixed_rets: Dict[str, Optional[float]] = {}
        for h in horizons:
            h_idx = entry_idx + h - 1
            if h_idx < n:
                h_exit = closes[h_idx] * (1.0 - slip)
                h_cost = compute_round_trip_cost_per_share(entry_px, h_exit, qty, cfg, mode=trade_mode)
                fixed_rets[f"ret_{h}d_pct"] = round(((h_exit - entry_px - h_cost) / entry_px) * 100.0, 2)
            else:
                fixed_rets[f"ret_{h}d_pct"] = None

        trades.append({
            "symbol": symbol,
            "signal_date": dates[i],
            "entry_date": dates[entry_idx],
            "exit_date": dates[exit_idx],
            "entry": round(entry_px, 2),
            "stop": round(stop_px, 2),
            "target": round(target_px, 2),
            "exit": round(exit_px, 2),
            "outcome": outcome,
            "trade_mode": trade_mode,
            "cost_per_share": round(cost_ps, 4),
            "r_mult": round(r_mult, 3),
            "ret_pct": round((net_ret_ps / entry_px) * 100.0, 2),
            "hold_bars": exit_idx - entry_idx + 1,
            **fixed_rets,
        })
        # Advance past exit bar to prevent overlapping duplicate trades on same symbol
        i = exit_idx + 1

    return trades


def summarize_trades(trades: List[Dict[str, Any]], cfg: Dict[str, Any]) -> Dict[str, Any]:
    capital = float(cfg.get("capital", 100000))
    risk_pct = float(cfg.get("risk_per_trade_pct", 1.0)) / 100.0

    ordered = sorted(trades, key=lambda t: (t["exit_date"], t["symbol"]))
    # Allocate risk budget at entry date (no artificial sequential compounding of simultaneous trades — H-06)
    events: List[Tuple[str, int, int]] = []
    for idx_t, t in enumerate(ordered):
        ent_d = str(t.get("entry_date") or t.get("exit_date") or "")
        ext_d = str(t.get("exit_date") or ent_d)
        events.append((ent_d, 0, idx_t))
        events.append((ext_d, 1, idx_t))
    # Sort exits after entries on different days; same-day exits before new entries on same date
    events.sort(key=lambda e: (e[0], 0 if e[1] == 1 else 1, ordered[e[2]]["symbol"]))

    allocated_risk: Dict[int, float] = {}
    equity = capital
    peak = capital
    max_dd_pct = 0.0
    wins = 0
    gross_win = 0.0
    gross_loss = 0.0
    r_vals: List[float] = []

    for _dt_s, kind, idx_t in events:
        t = ordered[idx_t]
        if kind == 0:
            allocated_risk[idx_t] = max(0.0, equity * risk_pct)
            continue
        r = float(t["r_mult"])
        r_vals.append(r)
        risk_amt = allocated_risk.get(idx_t, capital * risk_pct)
        pnl = risk_amt * r
        equity += pnl
        if pnl > 0:
            wins += 1
            gross_win += pnl
        elif pnl < 0:
            gross_loss += abs(pnl)
        if equity > peak:
            peak = equity
        dd = (equity - peak) / peak * 100.0 if peak > 0 else 0.0
        if dd < max_dd_pct:
            max_dd_pct = dd

    n_tr = len(ordered)
    win_rate = round(wins / n_tr * 100.0, 1) if n_tr else None
    avg_r = round(sum(r_vals) / n_tr, 3) if n_tr else None
    med_r = round(statistics.median(r_vals), 3) if n_tr else None
    # Undefined (None) when no losing trades — never fake 99.0 sentinel (M-23)
    pf = round(gross_win / gross_loss, 2) if gross_loss > 0 else None
    total_ret = round((equity / capital - 1.0) * 100.0, 2)

    horizons = [int(h) for h in (cfg.get("fixed_horizons") or [5, 10, 20]) if int(h) > 0]
    fixed_horizon_summary: Dict[str, Dict[str, Any]] = {}
    for h in horizons:
        key = f"ret_{h}d_pct"
        vals = [float(t[key]) for t in ordered if t.get(key) is not None]
        fixed_horizon_summary[f"{h}d"] = {
            "count": len(vals),
            "win_rate_pct": round(sum(1 for v in vals if v > 0) / len(vals) * 100.0, 1) if vals else None,
            "avg_ret_pct": round(sum(vals) / len(vals), 2) if vals else None,
            "median_ret_pct": round(statistics.median(vals), 2) if vals else None,
        }

    return {
        "trades_count": n_tr,
        "wins": wins,
        "losses": n_tr - wins,
        "win_rate_pct": win_rate,
        "avg_r": avg_r,
        "median_r": med_r,
        "profit_factor": pf,
        "max_drawdown_pct": round(max_dd_pct, 2),
        "starting_capital": capital,
        "final_equity": round(equity, 2),
        "total_return_pct": total_ret,
        "fixed_horizon_summary": fixed_horizon_summary,
        "recent_trades": list(reversed(ordered[-20:])),
    }


def run_offline_backtest(config_path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    cfg = load_config(config_path)
    cache_dir = Path(cfg["cache_dir"])
    max_syms = int(cfg.get("max_symbols", 200))

    all_trades: List[Dict[str, Any]] = []
    tested_syms = 0
    for pq in sorted(cache_dir.glob("*_1d.parquet"))[:max_syms]:
        sym = pq.stem.replace("_1d", "").upper()
        try:
            df = pd.read_parquet(pq)
            all_trades.extend(backtest_symbol_df(sym, df, cfg))
            tested_syms += 1
        except Exception:
            continue

    stats = summarize_trades(all_trades, cfg)
    now_ist = dt.datetime.now(IST)
    payload = {
        "generated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "mode": "offline_only",
        "strategy_parity": "standalone_simplified",
        "symbols_tested": tested_syms,
        "config": {
            "trade_mode": cfg.get("trade_mode"),
            "target_r": cfg.get("target_r"),
            "max_hold_bars": cfg.get("max_hold_bars"),
            "fixed_horizons": cfg.get("fixed_horizons"),
            "risk_per_trade_pct": cfg.get("risk_per_trade_pct"),
            "slippage_bps": cfg.get("slippage_bps"),
            "cost_models": cfg.get("cost_models"),
            "lookback_high_bars": cfg.get("lookback_high_bars"),
            "coil_bars": cfg.get("coil_bars"),
            "max_coil_width_pct": cfg.get("max_coil_width_pct"),
        },
        **stats,
        "limitations": [
            "Standalone simplified rule set (not identical to live screener.py Tight-Coil engine; use screener_backtest.py for live-rule parity).",
            "Survivorship bias: uses currently cached NSE symbols only (delisted stocks excluded).",
            "Historical splits/bonuses/dividends depend on Yahoo Finance adjusted OHLCV quality.",
            "Assumes execution at next-bar open with fixed slippage and cost proxy; real gaps and circuit limits can cause larger losses.",
            "Offline research simulation only — not run in the 30-minute CI job and not investment advice.",
        ],
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
    }

    out_path = Path(cfg["out_path"])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out_path)
    return payload


def main() -> None:
    res = run_offline_backtest()
    print(
        f"Offline Backtest: {res['symbols_tested']} symbols | trades={res['trades_count']} | "
        f"win_rate={res['win_rate_pct']}% | avg_R={res['avg_r']} | "
        f"max_DD={res['max_drawdown_pct']}% | total_ret={res['total_return_pct']}%"
    )


if __name__ == "__main__":
    main()
