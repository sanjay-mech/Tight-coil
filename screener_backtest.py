"""Backtest suite and parameter sweep helpers extracted from screener.py.

Kept strictly compatible with screener.py via explicit re-exports.
"""
from __future__ import annotations

import copy
import datetime as dt
import logging
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
import pandas as pd

from providers import MarketDataProvider, now_ist, validate_candles

logger = logging.getLogger("screener")


# Late-bound references populated by screener.py to avoid circular imports.
CONFIG: Dict[str, Any] = {}
compute_indicators: Any = None
evaluate_bar_at: Any = None


def _bind_screener_refs(cfg: Dict[str, Any], ci_fn: Any, ev_fn: Any) -> None:
    global compute_indicators, evaluate_bar_at
    CONFIG.clear()
    CONFIG.update(cfg)
    compute_indicators = ci_fn
    evaluate_bar_at = ev_fn

def _bootstrap_mean_ci95(
    values: Sequence[float],
    n_boot: int = 800,
    seed: int = 42,
) -> Tuple[float, float]:
    """Return 95% percentile bootstrap confidence interval for the sample mean."""
    arr = np.asarray(values, dtype=float)
    arr = arr[np.isfinite(arr)]
    if len(arr) == 0:
        return 0.0, 0.0
    if len(arr) == 1:
        v = float(arr[0])
        return v, v
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(arr), size=(n_boot, len(arr)))
    means = arr[idx].mean(axis=1)
    lo, hi = np.percentile(means, [2.5, 97.5])
    return float(lo), float(hi)


def _summarize_returns(records: List[Dict[str, Any]], horizons: Sequence[int]) -> Dict[str, Any]:
    if not records:
        return {"count": 0, "low_sample_warning": True}
    df = pd.DataFrame(records)
    summary: Dict[str, Any] = {
        "count": len(df),
        "low_sample_warning": bool(len(df) < 30),
    }
    for h in horizons:
        col = f"ret_{h}"
        vals = df[col].dropna()
        if len(vals):
            summary[f"hit_{h}"] = float((vals > 0).mean() * 100.0)
            summary[f"avg_{h}"] = float(vals.mean())
            summary[f"med_{h}"] = float(vals.median())
            lo, hi = _bootstrap_mean_ci95(vals.to_numpy(dtype=float))
            summary[f"ci95_{h}_lo"] = lo
            summary[f"ci95_{h}_hi"] = hi
        else:
            summary[f"hit_{h}"] = None
            summary[f"avg_{h}"] = None
            summary[f"med_{h}"] = None
            summary[f"ci95_{h}_lo"] = None
            summary[f"ci95_{h}_hi"] = None
        if f"excess_{h}" in df.columns:
            ex = df[f"excess_{h}"].dropna()
            if len(ex) > 0:
                summary[f"excess_avg_{h}"] = float(ex.mean())
                summary[f"nifty_avg_{h}"] = float(df[f"nifty_{h}"].dropna().mean()) if f"nifty_{h}" in df.columns else None
        if f"ret_excl_gap_{h}" in df.columns:
            eg = df[f"ret_excl_gap_{h}"].dropna()
            if len(eg) > 0:
                summary[f"excl_gap_avg_{h}"] = float(eg.mean())
    mdd = df["max_dd_10"].dropna()
    summary["avg_mdd_10"] = float(mdd.mean()) if len(mdd) else None
    summary["med_mdd_10"] = float(mdd.median()) if len(mdd) else None
    return summary


def _compute_forward_frame(
    df_ind: pd.DataFrame,
    timeframe: str,
    horizons: Sequence[int],
    entry_mode: str = "next_open",
    cost_bps: float = 0.0,
) -> pd.DataFrame:
    """Compute forward returns, max drawdown, and intraday gap-excluded returns for each bar."""
    max_h = max(horizons)
    cost_pct = float(cost_bps) / 100.0
    fwd = pd.DataFrame(index=df_ind.index)
    c = df_ind["close"].astype(float)
    o = df_ind["open"].astype(float)
    entry_px = o.shift(-1) if entry_mode == "next_open" else c

    # Intraday-only cumulative factor excluding overnight gaps across date boundaries
    dates = pd.Series(df_ind.index.date, index=df_ind.index)
    same_day = dates.eq(dates.shift(1)).fillna(False)
    prev_c = c.shift(1)
    with np.errstate(divide="ignore", invalid="ignore"):
        step_factor = np.where(same_day, c / prev_c, c / o)
        entry_bar_factor = c.shift(-1) / o.shift(-1)
    step_factor = np.where(np.isfinite(step_factor) & (step_factor > 0), step_factor, 1.0)
    entry_bar_factor = np.where(np.isfinite(entry_bar_factor) & (entry_bar_factor > 0), entry_bar_factor, 1.0)
    cum_intraday = pd.Series(np.cumprod(step_factor), index=df_ind.index)

    # For next_open entry, step i+1 ALWAYS starts from open[i+1] (never prior close[i])
    for h in horizons:
        fwd[f"ret_{h}"] = ((c.shift(-h) - entry_px) / entry_px * 100.0) - cost_pct
        if timeframe in ("15m", "1h"):
            if entry_mode == "next_open":
                if h == 1:
                    factor_h = entry_bar_factor
                else:
                    factor_h = entry_bar_factor * (cum_intraday.shift(-h) / cum_intraday.shift(-1))
                fwd[f"ret_excl_gap_{h}"] = ((factor_h - 1.0) * 100.0) - cost_pct
            else:
                fwd[f"ret_excl_gap_{h}"] = ((cum_intraday.shift(-h) / cum_intraday - 1.0) * 100.0) - cost_pct

    fut_min_low = pd.concat([df_ind["low"].shift(-k) for k in range(1, max_h + 1)], axis=1).min(axis=1)
    mae = np.minimum(0.0, (fut_min_low - entry_px) / entry_px * 100.0)
    fwd["max_dd_10"] = mae  # legacy alias (entry-relative MAE)
    fwd[f"max_mae_{max_h}"] = mae

    # True peak-to-trough close drawdown over [entry, i+1..i+max_h]
    close_mat = pd.concat([entry_px] + [c.shift(-k) for k in range(1, max_h + 1)], axis=1).to_numpy(dtype=float)
    run_peak = np.maximum.accumulate(close_mat, axis=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        dd_mat = (close_mat / run_peak - 1.0) * 100.0
    fwd[f"close_mdd_{max_h}"] = np.where(np.all(np.isfinite(close_mat), axis=1), np.nanmin(dd_mat, axis=1), np.nan)
    return fwd


def _load_nifty_benchmark(
    provider: MarketDataProvider,
    timeframe: str,
    lookback_days: int,
    horizons: Sequence[int],
    entry_mode: str,
    cfg: Dict[str, Any],
    refresh_cache: bool = False,
) -> Optional[pd.DataFrame]:
    """Fetch Nifty 50 index candles cleanly if available; return forward return table or None."""
    nifty_sym = str(cfg.get("backtest", {}).get("nifty_symbol", "^NSEI"))
    df_n: Optional[pd.DataFrame] = None
    try:
        # Try fetching Nifty 50 via yfinance or compatible mock provider; skip AngelOne unmapped KeyError cleanly
        if getattr(provider, "name", "") != "angelone":
            df_n = provider.fetch_ohlcv(nifty_sym, timeframe, lookback_days=lookback_days, refresh_cache=refresh_cache)
    except Exception:
        df_n = None
    if df_n is None or df_n.empty:
        return None
    return _compute_forward_frame(df_n, timeframe, horizons=horizons, entry_mode=entry_mode, cost_bps=0.0)


def _prepare_backtest_frames(
    provider: MarketDataProvider,
    symbols: List[str],
    timeframes: Sequence[str],
    cfg: Dict[str, Any],
    max_h: int,
    refresh_cache: bool = False,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    entry_mode: Optional[str] = None,
    cost_bps: Optional[float] = None,
) -> Dict[str, Any]:
    """Fetch, validate, and compute indicators + forward returns once per (tf, symbol)."""
    bt_cfg = cfg.get("backtest", {})
    eff_entry = entry_mode or str(bt_cfg.get("entry_mode", "next_open"))
    eff_cost = float(bt_cfg.get("cost_bps", 10.0) if cost_bps is None else cost_bps)
    horizons = (1, 3, 5, 10)

    frames_by_tf: Dict[str, Dict[str, pd.DataFrame]] = {}
    fwd_by_tf: Dict[str, Dict[str, pd.DataFrame]] = {}
    nifty_by_tf: Dict[str, Optional[pd.DataFrame]] = {}
    short_history_by_tf: Dict[str, List[Dict[str, Any]]] = {}
    tfs = [tf for tf in timeframes if tf in ("1w", "1d", "1h", "15m")]
    total_steps = max(1, len(tfs) * len(symbols))
    done_steps = 0

    for tf in tfs:
        lookback = int(cfg["backtest_lookback_days"].get(tf, cfg["lookback_days"][tf]))
        nifty_by_tf[tf] = _load_nifty_benchmark(
            provider, tf, lookback, horizons=horizons, entry_mode=eff_entry, cfg=cfg, refresh_cache=refresh_cache
        )
        tf_data: Dict[str, pd.DataFrame] = {}
        tf_fwd: Dict[str, pd.DataFrame] = {}
        tf_short: List[Dict[str, Any]] = []
        bt_min_bars = int(cfg.get("min_weekly_bars", 40)) if tf == "1w" else int(cfg["min_bars"])
        for sym in symbols:
            done_steps += 1
            try:
                df = provider.fetch_ohlcv(sym, tf, lookback_days=lookback, refresh_cache=refresh_cache)
            except Exception as exc:
                logger.warning("Backtest fetch failed for %s [%s]: %s", sym, tf, exc)
                if progress_callback is not None:
                    progress_callback(done_steps, total_steps, f"{sym} {tf}")
                continue
            if df is None or len(df) < bt_min_bars + max_h + 5:
                if df is not None:
                    tf_short.append({
                        "symbol": sym,
                        "bars": int(len(df)),
                        "min_required_backtest": int(bt_min_bars + max_h + 5),
                        "live_eligible": bool(len(df) >= bt_min_bars),
                    })
                if progress_callback is not None:
                    progress_callback(done_steps, total_steps, f"{sym} {tf}")
                continue
            ok, reason = validate_candles(df, tf, check_intra_session_gaps=False)
            if not ok:
                logger.warning("Backtest skipping %s [%s]: %s", sym, tf, reason)
                if progress_callback is not None:
                    progress_callback(done_steps, total_steps, f"{sym} {tf}")
                continue

            df_ind = compute_indicators(df, cfg)
            tf_data[sym] = df_ind
            tf_fwd[sym] = _compute_forward_frame(
                df_ind,
                tf,
                horizons=horizons,
                entry_mode=eff_entry,
                cost_bps=eff_cost,
            )
            if progress_callback is not None:
                progress_callback(done_steps, total_steps, f"{sym} {tf}")

        if tf_short:
            live_ok = sum(1 for r in tf_short if r["live_eligible"])
            logger.info(
                "Backtest [%s] excluded %d short-history symbol(s) (%d live-eligible)",
                tf, len(tf_short), live_ok,
            )
        frames_by_tf[tf] = tf_data
        fwd_by_tf[tf] = tf_fwd
        short_history_by_tf[tf] = tf_short

    return {
        "ind": frames_by_tf,
        "fwd": fwd_by_tf,
        "nifty": nifty_by_tf,
        "short_history": short_history_by_tf,
        "meta": {
            "entry_mode": eff_entry,
            "cost_bps": eff_cost,
            "short_history_counts": {tf: len(rows) for tf, rows in short_history_by_tf.items()},
        },
    }


def _candidate_bar_indices(
    df_ind: pd.DataFrame,
    timeframe: str,
    cfg: Dict[str, Any],
    min_idx: int,
    max_idx_excl: int,
) -> np.ndarray:
    """Vectorized necessary-condition prefilter to skip obvious non-breakout bars fast."""
    tf_cfg = cfg["timeframes"][timeframe]
    n_rise = int(tf_cfg["ema_rising_lookback"])
    max_ext = float(tf_cfg["max_ext_ema21_pct"])
    strong_min = float(cfg["strong_close_min"])

    c = df_ind["close"].to_numpy(dtype=float)
    h = df_ind["high"].to_numpy(dtype=float)
    l = df_ind["low"].to_numpy(dtype=float)
    e9 = df_ind["ema9"].to_numpy(dtype=float)
    e21 = df_ind["ema21"].to_numpy(dtype=float)
    e50 = df_ind["ema50"].to_numpy(dtype=float)
    e200 = df_ind["ema200"].to_numpy(dtype=float)

    n = len(c)
    if max_idx_excl <= min_idx:
        return np.empty(0, dtype=int)

    mask = np.zeros(n, dtype=bool)
    sl = slice(min_idx, max_idx_excl)
    if tf_cfg["trend_mode"] == "ema_stack":
        trend_ok = (e9[sl] > e21[sl]) & (e21[sl] > e50[sl]) & (e50[sl] > e200[sl])
    else:
        trend_ok = (c[sl] > e50[sl]) & (e50[sl] > e200[sl])

    rise_ok = (e21[sl] > e21[min_idx - n_rise : max_idx_excl - n_rise]) & (
        e50[sl] > e50[min_idx - n_rise : max_idx_excl - n_rise]
    )
    ext_ok = ((c[sl] - e21[sl]) / np.where(e21[sl] > 0, e21[sl], np.nan) * 100.0) <= max_ext
    rng = h[sl] - l[sl]
    with np.errstate(divide="ignore", invalid="ignore"):
        strong_ok = np.where(rng > 0, (c[sl] - l[sl]) / rng >= strong_min, False)
    above_prev_h = c[sl] > h[min_idx - 1 : max_idx_excl - 1]

    mask[sl] = trend_ok & rise_ok & ext_ok & strong_ok & above_prev_h
    return np.flatnonzero(mask)


def _build_baseline_summary(
    sig_timestamps: Set[pd.Timestamp],
    fwd_by_sym: Dict[str, pd.DataFrame],
    horizons: Sequence[int],
) -> Dict[str, Any]:
    max_h = max(horizons)
    base_records: List[Dict[str, Any]] = []
    if sig_timestamps:
        sig_idx = pd.DatetimeIndex(sorted(sig_timestamps))
        for sym, fwd in fwd_by_sym.items():
            valid_ts = fwd.index.intersection(sig_idx)
            if len(valid_ts) == 0:
                continue
            sub = fwd.loc[valid_ts].dropna(subset=[f"ret_{max_h}", "max_dd_10"])
            for ts, row in sub.iterrows():
                rec = {"timestamp": ts, "symbol": sym, "max_dd_10": float(row["max_dd_10"])}
                for h in horizons:
                    rec[f"ret_{h}"] = float(row[f"ret_{h}"])
                base_records.append(rec)
    return _summarize_returns(base_records, horizons)


def _evaluate_backtest_windows(
    prepared: Dict[str, Dict[str, pd.DataFrame]],
    timeframes_by_window: Dict[str, Sequence[str]],
    cfg: Dict[str, Any],
    horizons: Sequence[int],
    window_days_map: Dict[str, Optional[int]],
    reference_now: Optional[dt.datetime] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    progress_offset: int = 0,
    progress_total: int = 1,
) -> Dict[str, Dict[str, Any]]:
    """Evaluate all requested windows (e.g. full + 60d) in a single pass per (tf, symbol)."""
    max_h = max(horizons)
    ref = reference_now or now_ist()
    cutoffs: Dict[str, Optional[pd.Timestamp]] = {
        w_key: (pd.Timestamp(ref - dt.timedelta(days=int(days))) if days is not None else None)
        for w_key, days in window_days_map.items()
    }

    all_tfs = list(dict.fromkeys(tf for tfs in timeframes_by_window.values() for tf in tfs))
    eval_steps_total = sum(len(prepared["ind"].get(tf, {})) for tf in all_tfs)
    eval_done = 0

    dedup_cfg = cfg.get("backtest", {}).get("dedup_bars", {"1d": 5, "1h": 8, "15m": 12})
    nifty_by_tf = prepared.get("nifty", {})

    # Collect signal records once per timeframe across all bars, with per-symbol dedup windows, then slice per window.
    raw_signals: Dict[str, Dict[str, List[Dict[str, Any]]]] = {}
    for tf in all_tfs:
        tf_data = prepared["ind"].get(tf, {})
        fwd_by_sym = prepared["fwd"].get(tf, {})
        nifty_fwd = nifty_by_tf.get(tf)
        dedup_n = int(dedup_cfg.get(tf, 0))
        with_recs: List[Dict[str, Any]] = []
        without_recs: List[Dict[str, Any]] = []

        for sym, df_ind in tf_data.items():
            eval_done += 1
            n = len(df_ind)
            min_idx = int(cfg["min_bars"]) - 1
            max_idx_excl = n - max_h
            fwd = fwd_by_sym[sym]

            last_sig_with = -10**9
            last_sig_without = -10**9
            cand_indices = _candidate_bar_indices(df_ind, tf, cfg, min_idx, max_idx_excl)
            for i in cand_indices:
                ev_no_coil = evaluate_bar_at(
                    df_ind,
                    int(i),
                    symbol=sym,
                    timeframe=tf,
                    cfg=cfg,
                    require_volume=False,
                    require_coil_override=False,
                )
                if ev_no_coil is None or not ev_no_coil.passed_required:
                    continue

                ts = df_ind.index[int(i)]
                f_row = fwd.iloc[int(i)]
                rec: Dict[str, Any] = {
                    "timestamp": ts,
                    "symbol": sym,
                    "max_dd_10": float(f_row["max_dd_10"]),
                }
                for h in horizons:
                    rec[f"ret_{h}"] = float(f_row[f"ret_{h}"])
                    eg_col = f"ret_excl_gap_{h}"
                    if eg_col in fwd.columns and pd.notna(f_row.get(eg_col)):
                        rec[eg_col] = float(f_row[eg_col])
                    if nifty_fwd is not None and ts in nifty_fwd.index and pd.notna(nifty_fwd.loc[ts, f"ret_{h}"]):
                        n_ret = float(nifty_fwd.loc[ts, f"ret_{h}"])
                        rec[f"nifty_{h}"] = n_ret
                        rec[f"excess_{h}"] = float(rec[f"ret_{h}"] - n_ret)

                if int(i) - last_sig_without >= dedup_n:
                    without_recs.append(rec)
                    last_sig_without = int(i)

                coil_ok = (
                    ev_no_coil.rule_details.get("coil_range", "").startswith("PASS")
                    and ev_no_coil.rule_details.get("coil_contraction", "").startswith("PASS")
                )
                if coil_ok and (int(i) - last_sig_with >= dedup_n):
                    with_recs.append(rec)
                    last_sig_with = int(i)

            if progress_callback is not None:
                cur_step = progress_offset + int(eval_done * max(1, progress_total - progress_offset) / max(1, eval_steps_total))
                progress_callback(min(progress_total, cur_step), progress_total, f"eval {sym} {tf}")

        raw_signals[tf] = {"With Coil Rules": with_recs, "Without Coil Rules": without_recs}

    out: Dict[str, Dict[str, Any]] = {}
    for w_key, w_tfs in timeframes_by_window.items():
        cutoff = cutoffs[w_key]
        tf_results: Dict[str, Any] = {}
        for tf in w_tfs:
            tf_data = prepared["ind"].get(tf, {})
            fwd_by_sym = prepared["fwd"].get(tf, {})
            if not tf_data:
                tf_results[tf] = {"symbols": 0, "variants": {}}
                continue

            variant_summaries: Dict[str, Dict[str, Any]] = {}
            for label in ("With Coil Rules", "Without Coil Rules"):
                recs = raw_signals[tf][label]
                if cutoff is not None:
                    recs = [r for r in recs if r["timestamp"] >= cutoff]
                sig_ts = {r["timestamp"] for r in recs}
                variant_summaries[label] = {
                    "signal": _summarize_returns(recs, horizons),
                    "baseline": _build_baseline_summary(sig_ts, fwd_by_sym, horizons),
                }
            tf_results[tf] = {"symbols": len(tf_data), "variants": variant_summaries}
        out[w_key] = {"window_days": window_days_map[w_key], "timeframes": tf_results}

    return out


def _evaluate_backtest_window(
    prepared: Dict[str, Dict[str, pd.DataFrame]],
    timeframes: Sequence[str],
    cfg: Dict[str, Any],
    horizons: Sequence[int],
    window_days: Optional[int] = None,
    reference_now: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Evaluate precomputed indicator frames over all bars or only the last ``window_days`` days."""
    res = _evaluate_backtest_windows(
        prepared,
        timeframes_by_window={"single": timeframes},
        cfg=cfg,
        horizons=horizons,
        window_days_map={"single": window_days},
        reference_now=reference_now,
    )
    return res["single"]


def _format_backtest_section(
    title: str,
    bt_data: Dict[str, Any],
    horizons: Sequence[int],
    meta: Optional[Dict[str, Any]] = None,
) -> List[str]:
    lines: List[str] = [f"\n=== {title} ==="]
    if meta:
        lines.append(
            f"Assumptions: entry={meta.get('entry_mode', 'next_open')} | cost={meta.get('cost_bps', 10.0):.1f} bps | "
            f"universe={meta.get('universe_note', 'current symbols (survivorship bias applies — use --historical-symbols for past constituents)')}"
        )
    has_nifty = False
    for tf, info in bt_data["timeframes"].items():
        if info["symbols"] == 0:
            lines.append(f"\n[{tf}] Insufficient valid data for backtest.")
            continue
        lines.append(f"\n--- Timeframe: {tf} ({info['symbols']} symbols evaluated) ---")
        variant_summaries = info["variants"]
        for label in ("With Coil Rules", "Without Coil Rules"):
            s = variant_summaries[label]["signal"]
            b = variant_summaries[label]["baseline"]
            warn_str = " [WARNING: N < 30 low sample]" if s.get("low_sample_warning") and s["count"] > 0 else ""
            lines.append(f"  {label}: signals={s['count']}{warn_str}")
            if s["count"] == 0:
                lines.append("    No signals fired.")
                continue
            for h in horizons:
                h_avg = s.get(f"avg_{h}")
                h_hit = s.get(f"hit_{h}")
                h_med = s.get(f"med_{h}")
                b_avg = b.get(f"avg_{h}")
                b_hit = b.get(f"hit_{h}")
                b_med = b.get(f"med_{h}")
                if h_avg is None or h_hit is None or h_med is None:
                    lines.append(f"    +{h:>2d}b | Signal: N/A (insufficient data)")
                    continue
                ci_lo = s.get(f"ci95_{h}_lo")
                ci_hi = s.get(f"ci95_{h}_hi")
                ci_str = f"[{ci_lo:+.2f}%,{ci_hi:+.2f}%]" if (ci_lo is not None and ci_hi is not None) else "[N/A]"
                extra_parts: List[str] = []
                if s.get(f"excess_avg_{h}") is not None:
                    has_nifty = True
                    extra_parts.append(f"vsNifty={s[f'excess_avg_{h}']:+.2f}%")
                if s.get(f"excl_gap_avg_{h}") is not None:
                    extra_parts.append(f"ExclGap={s[f'excl_gap_avg_{h}']:+.2f}%")
                extra = f" | {' '.join(extra_parts)}" if extra_parts else ""
                base_str = (
                    f"hit={b_hit:5.1f}% avg={b_avg:+6.2f}% med={b_med:+6.2f}%"
                    if (b_avg is not None and b_hit is not None and b_med is not None)
                    else "N/A"
                )
                lines.append(
                    f"    +{h:>2d}b | Signal: hit={h_hit:5.1f}% avg={h_avg:+6.2f}% "
                    f"(CI95={ci_str}) med={h_med:+6.2f}% "
                    f"|| Baseline ({b['count']}): {base_str}{extra}"
                )
            max_h_lbl = max(horizons) if horizons else 10
            s_mdd_a = s.get("avg_mdd_10")
            s_mdd_m = s.get("med_mdd_10")
            b_mdd_a = b.get("avg_mdd_10")
            b_mdd_m = b.get("med_mdd_10")
            if s_mdd_a is not None and s_mdd_m is not None and b_mdd_a is not None and b_mdd_m is not None:
                lines.append(
                    f"    {max_h_lbl}b MAE | Signal avg={s_mdd_a:+6.2f}% med={s_mdd_m:+6.2f}% "
                    f"|| Baseline avg={b_mdd_a:+6.2f}% med={b_mdd_m:+6.2f}%"
                )

        with_s = variant_summaries["With Coil Rules"]["signal"]
        no_s = variant_summaries["Without Coil Rules"]["signal"]
        comp_h = 5 if 5 in horizons else (horizons[0] if horizons else None)
        if (
            comp_h is not None
            and with_s["count"] > 0
            and no_s["count"] > 0
            and with_s.get(f"avg_{comp_h}") is not None
            and no_s.get(f"avg_{comp_h}") is not None
            and with_s.get(f"hit_{comp_h}") is not None
            and no_s.get(f"hit_{comp_h}") is not None
        ):
            diff_avg = with_s[f"avg_{comp_h}"] - no_s[f"avg_{comp_h}"]
            diff_hit = with_s[f"hit_{comp_h}"] - no_s[f"hit_{comp_h}"]
            w_mdd = with_s.get("avg_mdd_10")
            n_mdd = no_s.get("avg_mdd_10")
            diff_mdd = (w_mdd - n_mdd) if (w_mdd is not None and n_mdd is not None) else 0.0
            verdict = "IMPROVED" if (diff_avg > 0 and diff_hit >= 0) else "MIXED/DID NOT IMPROVE"
            lines.append(
                f"  Coil Rule Impact ({comp_h}-bar): {verdict} "
                f"(avg{comp_h} {diff_avg:+.2f}%, hit{comp_h} {diff_hit:+.1f}%, avgMAE {diff_mdd:+.2f}%)"
            )
    if not has_nifty:
        lines.append("  Benchmark: Nifty 50 (^NSEI) unavailable — excess return skipped.")
    return lines


def run_backtest_suite(
    provider: MarketDataProvider,
    symbols: List[str],
    cfg: Dict[str, Any] = CONFIG,
    refresh_cache: bool = False,
    include_60d: bool = True,
    custom_window_days: Optional[int] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    entry_mode: Optional[str] = None,
    cost_bps: Optional[float] = None,
    universe_note: Optional[str] = None,
) -> Tuple[str, Dict[str, Any]]:
    """Run full-history (1d, 1h) and 60-day (1d, 1h, 15m) backtests with shared data fetching."""
    horizons = (1, 3, 5, 10)
    max_h = max(horizons)
    fetch_tfs = ("1w", "1d", "1h", "15m") if (include_60d or custom_window_days is not None) else ("1w", "1d", "1h")
    fetch_total = max(1, len(fetch_tfs) * len(symbols))
    overall_total = max(1, int(fetch_total * 1.45))  # ~70% fetch/prep, ~30% rule evaluation

    def _fetch_cb(done: int, total: int, label: str) -> None:
        if progress_callback is not None:
            progress_callback(done, overall_total, f"load {label}")

    prepared = _prepare_backtest_frames(
        provider,
        symbols=symbols,
        timeframes=fetch_tfs,
        cfg=cfg,
        max_h=max_h,
        refresh_cache=refresh_cache,
        progress_callback=_fetch_cb if progress_callback is not None else None,
        entry_mode=entry_mode,
        cost_bps=cost_bps,
    )
    meta = dict(prepared.get("meta", {}))
    if universe_note:
        meta["universe_note"] = universe_note

    lines: List[str] = [
        "WARNING: Backtesting on today's index/F&O list introduces survivorship bias; "
        "pass --historical-symbols <file> with past constituents when testing historical edges."
    ] if not universe_note else []
    structured: Dict[str, Any] = {"meta": meta}

    if custom_window_days is not None:
        evaluated = _evaluate_backtest_windows(
            prepared,
            timeframes_by_window={"custom": ("1d", "1h", "15m")},
            cfg=cfg,
            horizons=horizons,
            window_days_map={"custom": custom_window_days},
            progress_callback=progress_callback,
            progress_offset=fetch_total,
            progress_total=overall_total,
        )
        custom_data = evaluated["custom"]
        structured["custom"] = custom_data
        lines.extend(
            _format_backtest_section(
                f"Momentum-Breakout Backtest — Last {custom_window_days} Days (Zero Look-Ahead)",
                custom_data,
                horizons,
                meta=meta,
            )
        )
        return "\n".join(lines), structured

    tf_windows: Dict[str, Sequence[str]] = {"full": ("1w", "1d", "1h")}
    day_windows: Dict[str, Optional[int]] = {"full": None}
    if include_60d:
        days_60 = int(cfg.get("backtest_60d_window_days", 60))
        tf_windows["60d"] = ("1d", "1h", "15m")
        day_windows["60d"] = days_60

    evaluated = _evaluate_backtest_windows(
        prepared,
        timeframes_by_window=tf_windows,
        cfg=cfg,
        horizons=horizons,
        window_days_map=day_windows,
        progress_callback=progress_callback,
        progress_offset=fetch_total,
        progress_total=overall_total,
    )

    full_data = evaluated["full"]
    structured["full"] = full_data
    lines.extend(
        _format_backtest_section(
            "Momentum-Breakout Backtest — Full History (Zero Look-Ahead)",
            full_data,
            horizons,
            meta=meta,
        )
    )

    if include_60d:
        days_60 = int(cfg.get("backtest_60d_window_days", 60))
        d60_data = evaluated["60d"]
        structured["60d"] = d60_data
        lines.extend(
            _format_backtest_section(
                f"Momentum-Breakout Backtest — Last {days_60} Days Report (Zero Look-Ahead)",
                d60_data,
                horizons,
                meta=meta,
            )
        )

    return "\n".join(lines), structured


def run_backtest(
    provider: MarketDataProvider,
    symbols: List[str],
    cfg: Dict[str, Any] = CONFIG,
    refresh_cache: bool = False,
    timeframes: Sequence[str] = ("1d", "1h"),
    horizons: Sequence[int] = (1, 3, 5, 10),
    window_days: Optional[int] = None,
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
    entry_mode: Optional[str] = None,
    cost_bps: Optional[float] = None,
) -> str:
    """Backtest rules with and without coil rules, comparing against same-date baseline."""
    max_h = max(horizons)
    prepared = _prepare_backtest_frames(
        provider,
        symbols=symbols,
        timeframes=timeframes,
        cfg=cfg,
        max_h=max_h,
        refresh_cache=refresh_cache,
        progress_callback=progress_callback,
        entry_mode=entry_mode,
        cost_bps=cost_bps,
    )
    data = _evaluate_backtest_window(
        prepared,
        timeframes=timeframes,
        cfg=cfg,
        horizons=horizons,
        window_days=window_days,
    )
    title = (
        f"Momentum-Breakout Backtest — Last {window_days} Days (Zero Look-Ahead)"
        if window_days is not None
        else "Momentum-Breakout Backtest (Zero Look-Ahead)"
    )
    return "\n".join(_format_backtest_section(title, data, horizons, meta=prepared.get("meta")))


SWEEP_GRID: Dict[str, Any] = {
    "contraction_ratios": (0.70, 0.80, 0.90, 1.05),
    "coil_widths_by_tf": {
        "1h": (2.0, 2.5, 3.0, 3.5),
        "15m": (1.0, 1.25, 1.5),
    },
}


def run_parameter_sweep(
    provider: MarketDataProvider,
    symbols: List[str],
    cfg: Dict[str, Any] = CONFIG,
    refresh_cache: bool = False,
    timeframes: Sequence[str] = ("1h", "15m"),
    progress_callback: Optional[Callable[[int, int, str], None]] = None,
) -> Tuple[str, Dict[str, Any]]:
    """Sweep contraction_ratio and coil_max_range_pct with first-half / second-half OOS validation."""
    import copy

    horizons = (5,)
    max_h = 5
    sweep_tfs = [tf for tf in timeframes if tf in SWEEP_GRID["coil_widths_by_tf"]]
    if not sweep_tfs:
        sweep_tfs = ["1h", "15m"]

    loose_cfg = copy.deepcopy(cfg)
    loose_cfg["contraction_ratio_max"] = max(SWEEP_GRID["contraction_ratios"])
    for tf in sweep_tfs:
        loose_cfg["timeframes"][tf]["coil_max_range_pct"] = max(SWEEP_GRID["coil_widths_by_tf"][tf])

    prepared = _prepare_backtest_frames(
        provider,
        symbols=symbols,
        timeframes=sweep_tfs,
        cfg=loose_cfg,
        max_h=max_h,
        refresh_cache=refresh_cache,
        progress_callback=progress_callback,
    )

    lines: List[str] = [
        "\n=== Tight-Coil Parameter Sweep (First-Half vs Second-Half Split) ===",
        "Note: Pick candidates on First-Half (H1) and verify stability on Second-Half (H2) before changing CONFIG.",
    ]
    structured: Dict[str, Any] = {}

    for tf in sweep_tfs:
        tf_data = prepared["ind"].get(tf, {})
        fwd_by_sym = prepared["fwd"].get(tf, {})
        if not tf_data:
            lines.append(f"\n[{tf}] Insufficient valid data for sweep.")
            structured[tf] = []
            continue

        all_ts = sorted({ts for df_ind in tf_data.values() for ts in df_ind.index})
        mid_idx = len(all_ts) // 2
        mid_ts = all_ts[mid_idx] if all_ts else None
        # H-22: Purged/embargoed split so H1 forward labels cannot overlap H2
        if len(all_ts) > 2 * max_h + 2:
            h1_cutoff_ts = all_ts[max(0, mid_idx - max_h)]
            h2_start_ts = all_ts[min(len(all_ts) - 1, mid_idx + max_h)]
        else:
            h1_cutoff_ts = mid_ts
            h2_start_ts = mid_ts

        base_records: List[Dict[str, Any]] = []
        min_idx = int(loose_cfg["min_bars"]) - 1
        for sym, df_ind in tf_data.items():
            max_idx_excl = len(df_ind) - max_h
            fwd = fwd_by_sym[sym]
            cand_indices = _candidate_bar_indices(df_ind, tf, loose_cfg, min_idx, max_idx_excl)
            for i in cand_indices:
                ev = evaluate_bar_at(
                    df_ind,
                    int(i),
                    symbol=sym,
                    timeframe=tf,
                    cfg=loose_cfg,
                    require_volume=False,
                    require_coil_override=True,
                )
                if ev is None or not ev.passed_required:
                    continue
                ret5 = fwd["ret_5"].iloc[int(i)]
                if pd.isna(ret5):
                    continue
                base_records.append(
                    {
                        "ts": df_ind.index[int(i)],
                        "symbol": sym,
                        "coil_w": ev.coil_width_pct,
                        "contr": ev.contraction_ratio,
                        "ret_5": float(ret5),
                    }
                )

        rows_out: List[Dict[str, Any]] = []
        lines.append(
            f"\n--- Sweep Timeframe: {tf} ({len(tf_data)} symbols | split={mid_ts.strftime('%Y-%m-%d') if mid_ts is not None else 'N/A'} | purged_embargo={max_h}b) ---"
        )
        header = f"{'ContrMax':>8} {'CoilW%':>7} | {'H1_N':>5} {'H1_Hit%':>7} {'H1_Avg5':>8} | {'H2_N':>5} {'H2_Hit%':>7} {'H2_Avg5':>8} | {'All_N':>5} {'All_Avg5':>8}"
        lines.append(header)
        lines.append("-" * len(header))

        for c_max in SWEEP_GRID["contraction_ratios"]:
            for w_max in SWEEP_GRID["coil_widths_by_tf"][tf]:
                matched = [r for r in base_records if r["contr"] is not None and r["contr"] < c_max and r["coil_w"] <= w_max]
                h1 = [r["ret_5"] for r in matched if h1_cutoff_ts is None or r["ts"] < h1_cutoff_ts]
                h2 = [r["ret_5"] for r in matched if h2_start_ts is not None and r["ts"] >= h2_start_ts]
                purged_n = len(matched) - len(h1) - len(h2)
                all_r = [r["ret_5"] for r in matched]

                def _stats(vals: List[float]) -> Tuple[int, float, float]:
                    if not vals:
                        return 0, 0.0, 0.0
                    arr = np.asarray(vals, dtype=float)
                    return len(vals), float((arr > 0).mean() * 100.0), float(arr.mean())

                h1_n, h1_hit, h1_avg = _stats(h1)
                h2_n, h2_hit, h2_avg = _stats(h2)
                all_n, _, all_avg = _stats(all_r)
                rec_row = {
                    "contraction_ratio_max": c_max,
                    "coil_max_range_pct": w_max,
                    "h1_count": h1_n,
                    "h1_hit_5": h1_hit,
                    "h1_avg_5": h1_avg,
                    "h2_count": h2_n,
                    "h2_hit_5": h2_hit,
                    "h2_avg_5": h2_avg,
                    "purged_count": purged_n,
                    "purged_embargo_bars": max_h,
                    "all_count": all_n,
                    "all_avg_5": all_avg,
                }
                rows_out.append(rec_row)
                lines.append(
                    f"{c_max:>8.2f} {w_max:>6.2f}% | {h1_n:>5d} {h1_hit:>6.1f}% {h1_avg:>+7.2f}% | "
                    f"{h2_n:>5d} {h2_hit:>6.1f}% {h2_avg:>+7.2f}% | {all_n:>5d} {all_avg:>+7.2f}%"
                )

        structured[tf] = rows_out

    return "\n".join(lines), structured


