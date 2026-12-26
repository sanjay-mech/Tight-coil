"""Feature 5: Offline Backtest of Tight-Coil 1D Breakout Rules (NO look-ahead bias).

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
        "slippage_bps": 10,
        "round_trip_cost_pct": 0.25,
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
    cost_pct = float(cfg.get("round_trip_cost_pct", 0.25)) / 100.0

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
        cost_ps = (entry_px + exit_px) * 0.5 * cost_pct
        net_ret_ps = gross_ret_ps - cost_ps
        r_mult = net_ret_ps / risk_ps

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
            "r_mult": round(r_mult, 3),
            "ret_pct": round((net_ret_ps / entry_px) * 100.0, 2),
            "hold_bars": exit_idx - entry_idx + 1,
        })
        # Advance past exit bar to prevent overlapping duplicate trades on same symbol
        i = exit_idx + 1

    return trades


def summarize_trades(trades: List[Dict[str, Any]], cfg: Dict[str, Any]) -> Dict[str, Any]:
    capital = float(cfg.get("capital", 100000))
    risk_pct = float(cfg.get("risk_per_trade_pct", 1.0)) / 100.0

    ordered = sorted(trades, key=lambda t: (t["exit_date"], t["symbol"]))
    equity = capital
    peak = capital
    max_dd_pct = 0.0
    wins = 0
    gross_win = 0.0
    gross_loss = 0.0
    r_vals: List[float] = []

    for t in ordered:
        r = float(t["r_mult"])
        r_vals.append(r)
        pnl = equity * risk_pct * r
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
    pf = round(gross_win / gross_loss, 2) if gross_loss > 0 else (None if n_tr == 0 else 99.0)
    total_ret = round((equity / capital - 1.0) * 100.0, 2)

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
        "symbols_tested": tested_syms,
        "config": {
            "target_r": cfg.get("target_r"),
            "max_hold_bars": cfg.get("max_hold_bars"),
            "risk_per_trade_pct": cfg.get("risk_per_trade_pct"),
            "slippage_bps": cfg.get("slippage_bps"),
            "round_trip_cost_pct": cfg.get("round_trip_cost_pct"),
            "lookback_high_bars": cfg.get("lookback_high_bars"),
            "coil_bars": cfg.get("coil_bars"),
            "max_coil_width_pct": cfg.get("max_coil_width_pct"),
        },
        **stats,
        "limitations": [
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
