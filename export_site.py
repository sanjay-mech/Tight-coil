#!/usr/bin/env python3
"""
Static Site Exporter for Tight-Coil NSE Momentum Breakout Screener
==================================================================

Runs the live F&O + Young IPOs (< 1 Year) scan across 1d / 1h / 15m and
exports static JSON files to ``docs/data/`` so the GitHub Pages frontend
can display interactive results and TradingView Lightweight Charts without
needing a Python backend server.

Usage:
    python export_site.py
    python export_site.py --output-dir docs/data --closed-only
    python export_site.py --symbols RELIANCE,TRENT --output-dir tmp_site
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import logging
import math
import re
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

import pandas as pd

from providers import (
    IST,
    YFinanceProvider,
    fetch_nse_all_equity_symbols,
    fetch_nse_fno_symbols,
    fetch_nse_young_ipo_symbols,
    now_ist,
)
from screener import (
    CONFIG,
    DEFAULT_SYMBOLS,
    RuleEval,
    compute_indicators,
    is_market_open,
    run_scan_once,
)

log = logging.getLogger("export_site")

DEFAULT_TIMEFRAMES: Tuple[str, ...] = ("1d", "1h", "15m")
DEFAULT_CHART_BARS = 120
DEFAULT_NEAR_MISS_LIMIT = 20
DEFAULT_SIGNALS_TAIL = 60


def _read_symbol_file(path: Path) -> List[str]:
    if not path.exists():
        return []
    out: List[str] = []
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip().upper()
        if s and not s.startswith("#") and s not in out:
            out.append(s)
    return out


def resolve_export_universe(
    base_dir: Path,
    include_all_nse: bool = False,
    explicit_symbols: Optional[Sequence[str]] = None,
) -> Tuple[List[str], Dict[str, str], Dict[str, int]]:
    """
    Build deduplicated scan universe combining NSE F&O + Young IPOs (< 1 Year),
    with graceful fallback to local cached symbol files or DEFAULT_SYMBOLS.
    """
    if explicit_symbols:
        cleaned = []
        tags: Dict[str, str] = {}
        for s in explicit_symbols:
            sym = str(s).strip().upper()
            if sym and sym not in tags:
                cleaned.append(sym)
                tags[sym] = "Custom"
        return cleaned, tags, {"Custom": len(cleaned)}

    fno_syms: List[str] = []
    ipo_syms: List[str] = []
    all_nse_syms: List[str] = []

    try:
        fno_syms = fetch_nse_fno_symbols(output_path=base_dir / "fno_symbols.txt", timeout=20)
    except Exception as exc:
        log.warning("Live NSE F&O list unavailable (%s); trying cached fno_symbols.txt", exc)
        fno_syms = _read_symbol_file(base_dir / "fno_symbols.txt")

    if not fno_syms:
        log.warning("Using DEFAULT_SYMBOLS fallback for F&O list (%d symbols).", len(DEFAULT_SYMBOLS))
        fno_syms = list(DEFAULT_SYMBOLS)

    try:
        ipo_syms = fetch_nse_young_ipo_symbols(
            output_path=base_dir / "young_ipo_symbols.txt", max_age_days=365, timeout=25
        )
    except Exception as exc:
        log.warning("Live NSE Young IPO list unavailable (%s); trying cached young_ipo_symbols.txt", exc)
        ipo_syms = _read_symbol_file(base_dir / "young_ipo_symbols.txt")

    if include_all_nse:
        try:
            all_nse_syms = fetch_nse_all_equity_symbols(
                output_path=base_dir / "all_nse_symbols.txt", timeout=25
            )
        except Exception as exc:
            log.warning("Live NSE All-Equity list unavailable (%s); trying cached file", exc)
            all_nse_syms = _read_symbol_file(base_dir / "all_nse_symbols.txt")

    fno_set = set(fno_syms)
    ipo_set = set(ipo_syms)

    combined: List[str] = []
    seen: Set[str] = set()
    for src in (fno_syms, ipo_syms, all_nse_syms):
        for sym in src:
            s = sym.strip().upper()
            if s and s not in seen:
                seen.add(s)
                combined.append(s)

    tags = {}
    for sym in combined:
        in_fno = sym in fno_set
        in_ipo = sym in ipo_set
        if in_fno and in_ipo:
            tags[sym] = "F&O+IPO"
        elif in_fno:
            tags[sym] = "F&O"
        elif in_ipo:
            tags[sym] = "YoungIPO"
        else:
            tags[sym] = "NSE"

    counts = {
        "F&O": len(fno_set),
        "YoungIPO": len(ipo_set),
        "AllNSE": len(all_nse_syms),
        "TotalUnique": len(combined),
    }
    return combined, tags, counts


def compute_confluence_map(
    results_by_tf: Dict[str, List[RuleEval]],
    current_tf: Optional[str] = None,
) -> Dict[str, str]:
    """Map SYMBOL -> active setup timeframes across 1d/1h/15m (breakouts + watchlist)."""
    hits: Dict[str, List[str]] = {}
    for tf in ("1d", "1h", "15m"):
        for ev in results_by_tf.get(tf, []):
            if ev.passed_required or ev.is_coiling_watchlist:
                hits.setdefault(ev.symbol, []).append(tf)
    out: Dict[str, str] = {}
    for sym, tfs in hits.items():
        others = [t for t in tfs if t != current_tf]
        out[sym] = "+".join(others) if current_tf else "+".join(tfs)
    return out


def compute_pivot_levels(
    df: pd.DataFrame,
    timeframe: str,
    pivot_mode: str = "Auto",
) -> Optional[Dict[str, Any]]:
    """Compute Standard Floor Pivot Points (P, R1, R2, S1, S2) from the previous period."""
    if df is None or df.empty or pivot_mode == "Off":
        return None

    mode = "Daily" if timeframe in ("15m", "1h") else "Monthly"
    if pivot_mode != "Auto":
        mode = pivot_mode

    idx = df.index
    if mode == "Daily":
        keys = pd.Series(idx.date, index=idx)
    elif mode == "Weekly":
        iso = idx.isocalendar()
        keys = pd.Series(list(zip(iso.year, iso.week)), index=idx)
    elif mode == "Monthly":
        keys = pd.Series(list(zip(idx.year, idx.month)), index=idx)
    else:
        return None

    unique_keys = list(dict.fromkeys(keys.tolist()))
    if len(unique_keys) < 2:
        return None

    prev_slice = df[keys == unique_keys[-2]]
    cur_count = int((keys == unique_keys[-1]).sum())
    if prev_slice.empty:
        return None

    h = float(prev_slice["high"].max())
    l = float(prev_slice["low"].min())
    c = float(prev_slice["close"].iloc[-1])
    p = (h + l + c) / 3.0
    return {
        "mode": mode,
        "cur_bars": max(cur_count, 1),
        "P": round(p, 2),
        "R1": round(2.0 * p - l, 2),
        "R2": round(p + (h - l), 2),
        "S1": round(2.0 * p - h, 2),
        "S2": round(p - (h - l), 2),
    }


def _safe_float(val: Any, ndigits: int = 2) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if math.isnan(f) or math.isinf(f):
        return None
    return round(f, ndigits)


def _chart_time(ts: pd.Timestamp, timeframe: str) -> Any:
    """Format timestamp cleanly for TradingView Lightweight Charts in IST."""
    if ts.tzinfo is not None:
        local = ts.tz_convert(IST).tz_localize(None)
    else:
        local = ts
    if timeframe == "1d":
        return local.strftime("%Y-%m-%d")
    return int(local.to_pydatetime().replace(tzinfo=dt.timezone.utc).timestamp())


def eval_to_dict(
    ev: RuleEval,
    universe_tag: str,
    confluence_map: Dict[str, str],
) -> Dict[str, Any]:
    """Serialize a RuleEval instance cleanly into JSON-friendly fields."""
    status = "Forming" if ev.is_forming else "Confirmed"
    return {
        "symbol": ev.symbol,
        "universe": universe_tag,
        "timeframe": ev.timeframe,
        "timestamp": str(ev.timestamp),
        "status": status,
        "is_forming": bool(ev.is_forming),
        "confirmed": ev.confirmed,
        "setup": ev.setup_type or "HORIZONTAL",
        "close": round(float(ev.close), 2),
        "pct_change": round(float(ev.pct_change), 2),
        "ext_ema21_pct": round(float(ev.ext_ema21_pct), 2),
        "breakout_level": round(float(ev.breakout_level), 2),
        "stop": round(float(ev.coil_low), 2),
        "risk_pct": round(float(ev.risk_pct), 2),
        "dist_to_breakout_pct": round(float(ev.dist_to_breakout_pct), 2),
        "coil_width_pct": round(float(ev.coil_width_pct), 2),
        "coil_bars": int(ev.coil_bars),
        "contraction_ratio": round(float(ev.contraction_ratio), 2),
        "strong_close_ratio": round(float(ev.strong_close_ratio), 2),
        "vol_ratio": round(float(ev.vol_ratio), 2),
        "rvol_ratio": _safe_float(ev.rvol_ratio, 2),
        "coil_dry_vol": bool(ev.coil_dry_vol),
        "coil_vol_ratio": round(float(ev.coil_vol_ratio), 2),
        "is_tight_coil": bool(ev.is_tight_coil),
        "coil_tag": "TIGHT" if ev.is_tight_coil else "WIDE",
        "is_fresh": bool(ev.is_fresh),
        "readiness_score": int(ev.readiness_score),
        "quality_score": int(ev.quality_score),
        "is_new": bool(ev.is_new),
        "confluence": confluence_map.get(ev.symbol, "") or "-",
        "passed_required": bool(ev.passed_required),
        "is_coiling_watchlist": bool(ev.is_coiling_watchlist),
        "failed_rules": list(ev.failed_rules),
        "rule_details": dict(ev.rule_details),
        "bonuses": {k: bool(v) for k, v in ev.bonuses.items()},
    }


def _safe_filename(symbol: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", symbol)


def build_symbol_chart_json(
    symbol: str,
    universe_tag: str,
    bars_by_tf: Dict[str, pd.DataFrame],
    evals_by_tf: Dict[str, RuleEval],
    confluence_by_tf: Dict[str, Dict[str, str]],
    cfg: Dict[str, Any],
    generated_at: str,
    bars_to_show: int = DEFAULT_CHART_BARS,
) -> Dict[str, Any]:
    """Build lightweight chart JSON payload across available timeframes for one symbol."""
    tf_payloads: Dict[str, Any] = {}
    for tf, df in bars_by_tf.items():
        if df is None or df.empty:
            continue
        df_ind = compute_indicators(df, cfg)
        view = df_ind.tail(bars_to_show).copy()
        if view.empty:
            continue

        candles: List[Dict[str, Any]] = []
        ema9: List[Dict[str, Any]] = []
        ema21: List[Dict[str, Any]] = []
        ema50: List[Dict[str, Any]] = []
        ema200: List[Dict[str, Any]] = []

        for ts, row in view.iterrows():
            t_val = _chart_time(ts, tf)
            o_v = _safe_float(row["open"], 2)
            h_v = _safe_float(row["high"], 2)
            l_v = _safe_float(row["low"], 2)
            c_v = _safe_float(row["close"], 2)
            vol_v = int(row["volume"]) if pd.notna(row["volume"]) else 0
            if None in (o_v, h_v, l_v, c_v):
                continue
            candles.append(
                {
                    "time": t_val,
                    "open": o_v,
                    "high": h_v,
                    "low": l_v,
                    "close": c_v,
                    "volume": vol_v,
                }
            )
            for col, target in (("ema9", ema9), ("ema21", ema21), ("ema50", ema50), ("ema200", ema200)):
                if col in view.columns:
                    v = _safe_float(row[col], 2)
                    if v is not None:
                        target.append({"time": t_val, "value": v})

        ev = evals_by_tf.get(tf)
        eval_dict = eval_to_dict(ev, universe_tag, confluence_by_tf.get(tf, {})) if ev else None

        coil_box = None
        wedge_overlay = None
        if ev is not None and len(view) >= 2:
            coil_n = max(int(ev.coil_bars or 0), 3)
            end_pos = len(view) - 2 if ev.passed_required and len(view) > coil_n else len(view) - 1
            start_pos = max(0, end_pos - coil_n + 1)
            if end_pos >= start_pos:
                coil_slice = view.iloc[start_pos : end_pos + 1]
                coil_box = {
                    "start_time": _chart_time(coil_slice.index[0], tf),
                    "end_time": _chart_time(coil_slice.index[-1], tf),
                    "high": round(float(coil_slice["high"].max()), 2),
                    "low": round(float(coil_slice["low"].min()), 2),
                }
            if ev.wedge_coords and len(view) >= 3:
                wc = ev.wedge_coords
                n_bars = len(view)
                try:
                    x0_i = max(0, min(n_bars - 1, n_bars - 1 - int(wc["start_offset"])))
                    x1_i = max(0, min(n_bars - 1, n_bars - 1 - int(wc["end_offset"])))
                    t0 = _chart_time(view.index[x0_i], tf)
                    t1 = _chart_time(view.index[x1_i], tf)
                    wedge_overlay = {
                        "upper": [
                            {"time": t0, "value": round(float(wc["upper_start"]), 2)},
                            {"time": t1, "value": round(float(wc["upper_end"]), 2)},
                        ],
                        "lower": [
                            {"time": t0, "value": round(float(wc["lower_start"]), 2)},
                            {"time": t1, "value": round(float(wc["lower_end"]), 2)},
                        ],
                    }
                except Exception:
                    wedge_overlay = None

        tf_payloads[tf] = {
            "candles": candles,
            "ema9": ema9,
            "ema21": ema21,
            "ema50": ema50,
            "ema200": ema200,
            "eval": eval_dict,
            "coil_box": coil_box,
            "wedge": wedge_overlay,
            "pivots": compute_pivot_levels(df, tf, "Auto"),
        }

    return {
        "symbol": symbol,
        "universe": universe_tag,
        "generated_at_ist": generated_at,
        "timeframes": tf_payloads,
    }


def _read_recent_signals(csv_path: Path, limit: int = DEFAULT_SIGNALS_TAIL) -> List[Dict[str, str]]:
    if not csv_path.exists():
        return []
    try:
        with csv_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
            rows = list(csv.DictReader(fh))
        return list(reversed(rows[-limit:]))
    except Exception as exc:
        log.warning("Could not read %s: %s", csv_path, exc)
        return []


def run_export(
    output_dir: Path,
    base_dir: Optional[Path] = None,
    timeframes: Sequence[str] = DEFAULT_TIMEFRAMES,
    include_all_nse: bool = False,
    explicit_symbols: Optional[Sequence[str]] = None,
    closed_only: bool = False,
    refresh_cache: bool = False,
    bars_to_show: int = DEFAULT_CHART_BARS,
    near_miss_limit: int = DEFAULT_NEAR_MISS_LIMIT,
    provider: Optional[Any] = None,
) -> Dict[str, Any]:
    """Execute scan and write ``summary.json`` + ``charts/<SYMBOL>.json`` into ``output_dir``."""
    root = base_dir or Path(__file__).resolve().parent
    output_dir = Path(output_dir)
    charts_dir = output_dir / "charts"
    output_dir.mkdir(parents=True, exist_ok=True)
    charts_dir.mkdir(parents=True, exist_ok=True)

    symbols, universe_tags, universe_counts = resolve_export_universe(
        base_dir=root,
        include_all_nse=include_all_nse,
        explicit_symbols=explicit_symbols,
    )

    cfg = dict(CONFIG)
    if provider is None:
        cache_dir = root / str(cfg.get("cache_dir", "cache"))
        provider = YFinanceProvider(
            cache_dir=cache_dir,
            cache_format=str(cfg.get("cache_format", "parquet")),
            batch_size=40,
        )

    tf_list = [tf for tf in timeframes if tf in ("1d", "1h", "15m")] or list(DEFAULT_TIMEFRAMES)
    scan_stats: Dict[str, Any] = {}
    t0 = time.monotonic()
    results_by_tf, no_data_symbols, skipped_short, invalid_symbols, saw_today_bar = run_scan_once(
        provider=provider,
        symbols=symbols,
        timeframes=tf_list,
        cfg=cfg,
        refresh_cache=refresh_cache,
        closed_only=closed_only,
        volume_mode=False,
        stats_out=scan_stats,
    )
    elapsed_s = time.monotonic() - t0

    now = now_ist()
    generated_at = now.strftime("%Y-%m-%d %H:%M IST")
    generated_iso = now.isoformat()
    is_holiday = bool(
        now.weekday() < 5
        and now.time() >= dt.time(9, 30)
        and not saw_today_bar
        and int(scan_stats.get("fetch_successes", 0)) > 0
    )

    confluence_by_tf: Dict[str, Dict[str, str]] = {
        tf: compute_confluence_map(results_by_tf, current_tf=tf) for tf in tf_list
    }

    tf_summary: Dict[str, Any] = {}
    chart_targets: Set[str] = set()
    eval_lookup: Dict[str, Dict[str, RuleEval]] = {}

    for tf in tf_list:
        evals = results_by_tf.get(tf, [])
        for ev in evals:
            eval_lookup.setdefault(ev.symbol, {})[tf] = ev

        breakouts = [e for e in evals if e.passed_required]
        breakouts.sort(
            key=lambda e: (not e.is_tight_coil, -e.quality_score, -e.pct_change, e.symbol)
        )

        watchlist = [e for e in evals if not e.passed_required and e.is_coiling_watchlist]
        watchlist.sort(
            key=lambda e: (
                not e.is_tight_coil,
                -e.readiness_score,
                e.dist_to_breakout_pct,
                -e.quality_score,
                e.symbol,
            )
        )

        near_misses = [e for e in evals if not e.passed_required and not e.is_coiling_watchlist]
        near_misses.sort(key=lambda e: (len(e.failed_rules), -e.quality_score, e.symbol))
        near_misses = near_misses[:near_miss_limit]

        cmap = confluence_by_tf[tf]
        b_rows = [eval_to_dict(e, universe_tags.get(e.symbol, "NSE"), cmap) for e in breakouts]
        w_rows = [eval_to_dict(e, universe_tags.get(e.symbol, "NSE"), cmap) for e in watchlist]
        n_rows = [eval_to_dict(e, universe_tags.get(e.symbol, "NSE"), cmap) for e in near_misses]

        for row in b_rows + w_rows + n_rows:
            chart_targets.add(row["symbol"])

        tf_summary[tf] = {
            "evaluated": len(evals),
            "breakout_count": len(b_rows),
            "watchlist_count": len(w_rows),
            "tight_watchlist_count": sum(1 for r in w_rows if r["is_tight_coil"]),
            "near_miss_count": len(n_rows),
            "breakouts": b_rows,
            "watchlist": w_rows,
            "near_misses": n_rows,
        }

    # Prune old chart JSONs so repo stays small over repeated daily CI commits
    wanted_files = {f"{_safe_filename(sym)}.json" for sym in chart_targets}
    for existing in charts_dir.glob("*.json"):
        if existing.name not in wanted_files:
            try:
                existing.unlink()
            except OSError:
                pass

    exported_charts = 0
    lookback_map = dict(cfg.get("lookback_days", {"15m": 60, "1h": 180, "1d": 500}))
    for sym in sorted(chart_targets):
        bars_for_sym: Dict[str, pd.DataFrame] = {}
        for tf in tf_list:
            try:
                df_fb = provider.fetch_ohlcv(
                    sym, tf, lookback_days=int(lookback_map.get(tf, 180)), refresh_cache=False
                )
                if df_fb is not None and not df_fb.empty:
                    bars_for_sym[tf] = df_fb
            except Exception:
                pass

        if not bars_for_sym:
            continue

        chart_payload = build_symbol_chart_json(
            symbol=sym,
            universe_tag=universe_tags.get(sym, "NSE"),
            bars_by_tf=bars_for_sym,
            evals_by_tf=eval_lookup.get(sym, {}),
            confluence_by_tf=confluence_by_tf,
            cfg=cfg,
            generated_at=generated_at,
            bars_to_show=bars_to_show,
        )
        chart_path = charts_dir / f"{_safe_filename(sym)}.json"
        chart_path.write_text(json.dumps(chart_payload, separators=(",", ":")), encoding="utf-8")
        exported_charts += 1

    signals_tail = _read_recent_signals(root / str(cfg.get("signals_log_csv", "signals_log.csv")))

    summary_payload: Dict[str, Any] = {
        "generated_at_ist": generated_at,
        "generated_iso": generated_iso,
        "market_open": bool(is_market_open(now, cfg)),
        "is_holiday": is_holiday,
        "closed_only": bool(closed_only),
        "timeframes": tf_list,
        "universe_counts": universe_counts,
        "scanned_symbols": len(symbols),
        "chart_symbols": exported_charts,
        "skipped_count": len(no_data_symbols) + sum(len(v) for v in skipped_short.values()),
        "error_count": len(invalid_symbols) + int(scan_stats.get("fetch_errors", 0)),
        "scan_elapsed_s": round(elapsed_s, 2),
        "results": tf_summary,
        "recent_signals": signals_tail,
    }
    summary_path = output_dir / "summary.json"
    summary_path.write_text(json.dumps(summary_payload, indent=2), encoding="utf-8")

    log.info(
        "Exported summary.json + %d chart files to %s in %.2fs",
        exported_charts,
        output_dir,
        elapsed_s,
    )
    return summary_payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Export static JSON data for Tight Coil GitHub Pages site")
    parser.add_argument("--output-dir", default="docs/data", help="Output folder (default: docs/data)")
    parser.add_argument("--timeframes", nargs="+", default=list(DEFAULT_TIMEFRAMES), help="Timeframes to scan")
    parser.add_argument("--include-all-nse", action="store_true", help="Also include all NSE EQ symbols")
    parser.add_argument("--symbols", default="", help="Comma-separated custom symbols to export")
    parser.add_argument("--closed-only", action="store_true", help="Evaluate only closed bars")
    parser.add_argument("--refresh-cache", action="store_true", help="Bypass OHLCV cache")
    parser.add_argument("--bars", type=int, default=DEFAULT_CHART_BARS, help="Bars per timeframe in chart JSON")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    explicit = [s.strip() for s in args.symbols.split(",") if s.strip()] if args.symbols else None
    run_export(
        output_dir=Path(args.output_dir),
        timeframes=args.timeframes,
        include_all_nse=args.include_all_nse,
        explicit_symbols=explicit,
        closed_only=args.closed_only,
        refresh_cache=args.refresh_cache,
        bars_to_show=args.bars,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
