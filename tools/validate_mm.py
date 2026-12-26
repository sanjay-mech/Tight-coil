"""Read-only validation: compare legacy raw-count MM vs new percentage-based MM%.

Uses real cache/sector/sector_1d_closes.parquet (and turnover cache when present).
Checks:
- Exact trading-day count & warm-up note (flags if < 1 full trading year)
- Distribution (percentiles) of old MM vs mm_up_pct / mm_down_pct / mm_net_pct
- Proposed thresholds derived from percentiles
- Forward 5-day / 10-day equal-weight breakout proxy return per zone (ZERO look-ahead bias)
- Explicit survivorship-bias disclosure (uses today's tracked stock list)
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np
import pandas as pd

import sector_export as se


def main() -> None:
    closes_path = Path("cache/sector/sector_1d_closes.parquet")
    turn_path = Path("cache/sector/sector_1d_turnover.parquet")
    if not closes_path.exists():
        raise SystemExit(f"Missing {closes_path}")

    close_df = pd.read_parquet(closes_path)
    close_df.index = pd.to_datetime(close_df.index).strftime("%Y-%m-%d")
    turn_df = pd.read_parquet(turn_path) if turn_path.exists() else None
    if turn_df is not None:
        turn_df.index = pd.to_datetime(turn_df.index).strftime("%Y-%m-%d")

    holidays = se.load_nse_holidays()
    cfg = se.load_mm_config()

    # Keep only valid NSE trading days
    valid_dates = [
        d for d in close_df.index
        if pd.Timestamp(d).weekday() < 5 and d not in holidays
    ]
    close_df = close_df.loc[valid_dates].sort_index()
    if turn_df is not None:
        turn_df = turn_df.reindex(close_df.index)

    n_sessions = len(close_df)
    print(f"=== MARKET MOMENTUM VALIDATION ({close_df.index[0]} -> {close_df.index[-1]}) ===")
    print(f"Sessions available: {n_sessions} | Universe columns: {close_df.shape[1]}")
    if n_sessions < 262:  # ~252 trading days + 10-day warm-up
        print(f"NOTE: History after 10-day warm-up is ~{max(0, n_sessions - 10)} sessions (slightly under 1 full 252-day trading year).")

    # Compute full series with zero look-ahead
    df = close_df.ffill(limit=2)
    ret_1d = df.pct_change() * 100.0
    jump_cap = float(cfg.get("split_jump_guard_pct", 40.0))
    split_mask = ret_1d.abs() >= jump_cap
    valid_ret = ret_1d.notna() & (~split_mask)

    if turn_df is not None:
        min_turn = float(cfg.get("min_turnover_cr", 1.0)) * 1e7
        t_al = turn_df.reindex(columns=df.columns, index=df.index)
        valid_ret = valid_ret & (t_al.isna() | (t_al >= min_turn))

    thr = float(cfg.get("move_threshold_pct", 4.5))
    win = int(cfg.get("window_days", 10))
    valid_cnt = valid_ret.sum(axis=1).replace(0, np.nan)
    up_cnt = ((ret_1d >= thr) & valid_ret).sum(axis=1).astype(float)
    dn_cnt = ((ret_1d <= -thr) & valid_ret).sum(axis=1).astype(float)

    old_mm = up_cnt.rolling(win, min_periods=5).sum() / 100.0
    mm_up_pct = (up_cnt / valid_cnt * 100.0).rolling(win, min_periods=5).mean()
    mm_dn_pct = (dn_cnt / valid_cnt * 100.0).rolling(win, min_periods=5).mean()
    mm_net_pct = mm_up_pct - mm_dn_pct

    # Align valid scored rows
    stats_df = pd.DataFrame({
        "old_mm": old_mm,
        "mm_up_pct": mm_up_pct,
        "mm_dn_pct": mm_dn_pct,
        "mm_net_pct": mm_net_pct,
        "valid_stocks": valid_cnt,
        "splits_excl": split_mask.sum(axis=1),
    }).dropna(subset=["old_mm", "mm_up_pct"])

    print(f"\nScored sessions: {len(stats_df)} | Valid stocks min/med/max: "
          f"{int(stats_df['valid_stocks'].min())}/{int(stats_df['valid_stocks'].median())}/{int(stats_df['valid_stocks'].max())}")
    print(f"Total suspected split/bonus jumps excluded: {int(stats_df['splits_excl'].sum())}")
    print("\nPercentiles (p10 / p25 / p50 / p75 / p90):")
    for col in ("old_mm", "mm_up_pct", "mm_dn_pct", "mm_net_pct"):
        q = stats_df[col].quantile([0.10, 0.25, 0.50, 0.75, 0.90]).round(2).to_dict()
        print(f"  {col:11s}: p10={q[0.10]:>6}  p25={q[0.25]:>6}  p50={q[0.50]:>6}  p75={q[0.75]:>6}  p90={q[0.90]:>6}")

    # Forward 5-day & 10-day equal-weight market return by zone (NO look-ahead: signal at t close -> t+1..t+k)
    eq_ret_1d = ret_1d.where(valid_ret).mean(axis=1).fillna(0.0) / 100.0
    fwd_5d = ((1.0 + eq_ret_1d).shift(-1).rolling(5).apply(np.prod, raw=True).shift(-4) - 1.0) * 100.0
    fwd_10d = ((1.0 + eq_ret_1d).shift(-1).rolling(10).apply(np.prod, raw=True).shift(-9) - 1.0) * 100.0

    # Proposed thresholds from mm_up_pct quantiles
    q20, q40, q60, q80 = stats_df["mm_up_pct"].quantile([0.20, 0.40, 0.60, 0.80]).round(2).tolist()
    print(f"\nProposed mm_up_pct thresholds (quintiles): Very weak < {q20} | Cautious >= {q20} | Moderate >= {q40} | Healthy >= {q60} | Strong >= {q80}")

    def _zone_old(v: float) -> str:
        return se.classify_mm_zone(v, cfg)["zone"]

    def _zone_new(v: float) -> str:
        if v >= q80: return "Strong"
        if v >= q60: return "Healthy"
        if v >= q40: return "Moderate"
        if v >= q20: return "Cautious"
        return "Very weak"

    eval_df = stats_df.assign(
        z_old=stats_df["old_mm"].map(_zone_old),
        z_new=stats_df["mm_up_pct"].map(_zone_new),
        fwd_5d=fwd_5d.reindex(stats_df.index),
        fwd_10d=fwd_10d.reindex(stats_df.index),
    ).dropna(subset=["fwd_5d", "fwd_10d"])

    for label, col in (("LEGACY old_mm zones", "z_old"), ("NEW mm_up_pct zones (proposed quintiles)", "z_new")):
        print(f"\nForward equal-weight market returns — {label}:")
        for z in ("Strong", "Healthy", "Moderate", "Cautious", "Very weak"):
            sub = eval_df[eval_df[col] == z]
            if len(sub) == 0:
                print(f"  {z:10s}: n=  0")
            else:
                print(f"  {z:10s}: n={len(sub):>3} | 5D avg={sub['fwd_5d'].mean():>+6.2f}% (pos {(sub['fwd_5d'] > 0).mean()*100:4.0f}%) | "
                      f"10D avg={sub['fwd_10d'].mean():>+6.2f}% (pos {(sub['fwd_10d'] > 0).mean()*100:4.0f}%)")

    print("\nLIMITATION: Survivorship bias — uses today's tracked stock universe; delisted stocks are excluded.")
    print("Status: Validation only. NOT switching UI/alerts to new MM until user approves.")


if __name__ == "__main__":
    main()
