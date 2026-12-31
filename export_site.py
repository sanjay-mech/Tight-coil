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
import os
import datetime as dt
import html
import json
import logging
import math
import re
import statistics
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

import pandas as pd

from providers import (
    IST,
    YFinanceProvider,
    fetch_nse_all_equity_symbols,
    fetch_nse_fno_symbols,
    fetch_nse_liquid_mcap_symbols,
    fetch_nse_young_ipo_symbols,
    format_yf_ticker,
    now_ist,
)
from snapshot_pipeline import (
    load_snapshot_config,
    publish_snapshots_to_r2,
    resolve_tier_symbols,
    write_snapshot_files,
)
from telegram_status import (
    record_send_attempt,
    refresh_status_without_send,
    send_private_test_message,
    send_telegram_with_status,
)
from screener import (
    CONFIG,
    DEFAULT_SYMBOLS,
    RuleEval,
    append_signals_log,
    bar_close_dt,
    compute_indicators,
    is_bar_closed_at,
    is_market_open,
    run_scan_once,
    send_telegram_alert,
)

_ORIG_SEND_TELEGRAM_ALERT = send_telegram_alert


def _dispatch_telegram(text: str, kind: str, status_path: Path, parse_mode: Optional[str] = None) -> bool:
    if send_telegram_alert is not _ORIG_SEND_TELEGRAM_ALERT:
        ok = bool(send_telegram_alert(text))
        record_send_attempt(status_path, kind=kind, ok=ok, error_code=None if ok else "mock_fail")
        return ok
    return send_telegram_with_status(text, kind=kind, status_path=status_path, parse_mode=parse_mode)

log = logging.getLogger("export_site")

DEFAULT_TIMEFRAMES: Tuple[str, ...] = ("1w", "1d", "1h", "15m")
DEFAULT_CHART_BARS = 250
DEFAULT_NEAR_MISS_LIMIT = 20
DEFAULT_SIGNALS_TAIL = 60
NSE_PRICE_TICK = 0.05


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
    include_all_nse: bool = True,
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

    lists_dir = base_dir / "docs" / "data" / "lists"
    lists_dir.mkdir(parents=True, exist_ok=True)

    def _list_path(fname: str) -> Path:
        p = lists_dir / fname
        if p.exists():
            return p
        legacy = base_dir / fname
        return legacy if legacy.exists() else p

    fno_syms: List[str] = []
    ipo_syms: List[str] = []
    all_nse_syms: List[str] = []

    try:
        fno_syms = fetch_nse_fno_symbols(output_path=lists_dir / "fno_symbols.txt", timeout=20)
    except Exception as exc:
        log.warning("Live NSE F&O list unavailable (%s); trying cached fno_symbols.txt", exc)
        fno_syms = _read_symbol_file(_list_path("fno_symbols.txt"))

    if not fno_syms:
        log.warning("Using DEFAULT_SYMBOLS fallback for F&O list (%d symbols).", len(DEFAULT_SYMBOLS))
        fno_syms = list(DEFAULT_SYMBOLS)

    try:
        ipo_syms = fetch_nse_young_ipo_symbols(
            output_path=lists_dir / "young_ipo_symbols.txt", max_age_days=365, timeout=25
        )
    except Exception as exc:
        log.warning("Live NSE Young IPO list unavailable (%s); trying cached young_ipo_symbols.txt", exc)
        ipo_syms = _read_symbol_file(_list_path("young_ipo_symbols.txt"))

    if include_all_nse:
        try:
            all_nse_syms = fetch_nse_liquid_mcap_symbols(
                output_path=lists_dir / "liquid_mcap_300_symbols.txt", timeout=25
            )
        except Exception as exc:
            log.warning("Live NSE Liquid MCap>300 list unavailable (%s); trying cached files", exc)
            all_nse_syms = _read_symbol_file(_list_path("liquid_mcap_300_symbols.txt"))
            if not all_nse_syms:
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
        "LiquidMCap300": len(all_nse_syms),
        "AllNSE": len(all_nse_syms),
        "TotalUnique": len(combined),
    }
    return combined, tags, counts


def compute_confluence_map(
    results_by_tf: Dict[str, List[RuleEval]],
    current_tf: Optional[str] = None,
) -> Dict[str, str]:
    """Map SYMBOL -> active setup timeframes across 1w/1d/1h/15m (breakouts + watchlist)."""
    hits: Dict[str, List[str]] = {}
    for tf in ("1w", "1d", "1h", "15m"):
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


def _sanitize_json_value(obj: Any) -> Any:
    """Recursively replace non-finite floats (NaN, Infinity, -Infinity) with None."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json_value(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_json_value(v) for v in obj]
    if isinstance(obj, tuple):
        return [_sanitize_json_value(v) for v in obj]
    return obj


def _json_dumps_strict(obj: Any, **kwargs: Any) -> str:
    """Serialize JSON strictly with allow_nan=False after converting non-finite floats to null."""
    return json.dumps(_sanitize_json_value(obj), allow_nan=False, **kwargs)


def _round_tick(val: Any, tick: float = NSE_PRICE_TICK) -> Optional[float]:
    """Round an NSE equity price cleanly to tick size (0.05 INR)."""
    f = _safe_float(val, 4)
    if f is None:
        return None
    if tick > 0 and abs(f) >= 0.5:
        return round(round(f / tick) * tick, 2)
    return round(f, 2)


def _chart_time(ts: pd.Timestamp, timeframe: str) -> Any:
    """Format timestamp cleanly for TradingView Lightweight Charts in IST."""
    if ts.tzinfo is not None:
        local = ts.tz_convert(IST).tz_localize(None)
    else:
        local = ts
    if timeframe in ("1d", "1w"):
        return local.strftime("%Y-%m-%d")
    return int(local.to_pydatetime().replace(tzinfo=dt.timezone.utc).timestamp())


def build_rules_metadata(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Build exact rule & glossary documentation directly from scanner ``CONFIG``."""
    tfs = cfg["timeframes"]
    tf15, tf1h, tf1d = tfs["15m"], tfs["1h"], tfs["1d"]
    tf1w = tfs.get("1w", tf1d)
    bonus = cfg["bonus"]
    wedge = cfg["wedge"]
    contr_max = float(cfg["contraction_ratio_max"])
    base_bars = int(cfg["contraction_baseline_bars"])
    strong_min = float(cfg["strong_close_min"])
    fresh_n = int(cfg.get("fresh_breakout_lookback", 5))
    vol_mult = float(cfg["volume_mult_min"])
    vol_bars = int(cfg["volume_avg_bars"])
    coil_min = int(cfg.get("coil_min_bars", 3))
    watch_dist = float(cfg.get("watchlist_max_dist_pct", 2.0))
    hug_pct = float(bonus["ema_hug_pct"])
    hug_frac = int(round(float(bonus["ema_hug_min_fraction"]) * 100))

    rules_list = [
        {
            "id": "trend",
            "label": "Trend alignment",
            "threshold": "1W/1D: Close > EMA50 > EMA200 | 1H/15M: EMA9 > EMA21 > EMA50 > EMA200",
            "explanation": "Confirms an established uptrend before looking for breakouts.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "emas_rising",
            "label": "Rising EMAs",
            "threshold": f"EMA21 & EMA50 higher vs {tf1w['ema_rising_lookback']}b (1W) / {tf1d['ema_rising_lookback']}b (1D) / {tf1h['ema_rising_lookback']}b (1H) / {tf15['ema_rising_lookback']}b (15M)",
            "explanation": "Medium- and fast-trend averages must be sloping upward.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "breakout",
            "label": "Price breakout",
            "threshold": (
                f"Close > prior {tf1w['breakout_lookback']}b high (1W) / {tf1d['breakout_lookback']}b (1D) / "
                f"{tf1h['breakout_lookback']}b (1H) / {tf15['breakout_lookback']}b (15M), or descending wedge ({wedge['min_age']}-{wedge['max_age']}b)"
            ),
            "explanation": "Triggers when price closes decisively above horizontal resistance or a converging wedge upper trendline.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "fresh_breakout",
            "label": "Fresh breakout",
            "threshold": f"No prior breakout in last {fresh_n} bars",
            "explanation": "Filters out late, already-extended continuation bars.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "not_extended",
            "label": "Not extended above EMA21",
            "threshold": f"1W <= {tf1w['max_ext_ema21_pct']:.1f}% | 1D <= {tf1d['max_ext_ema21_pct']:.1f}% | 1H <= {tf1h['max_ext_ema21_pct']:.1f}% | 15M <= {tf15['max_ext_ema21_pct']:.1f}%",
            "explanation": "Prevents chasing stocks stretched far above their 21-period EMA.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "strong_close",
            "label": "Strong candle close",
            "threshold": f"(Close - Low) / (High - Low) >= {strong_min:.2f}",
            "explanation": "Breakout bar must close in the top 30% of its intraday/bar range.",
            "required_on": ["1w", "1d", "1h", "15m"],
            "counts_toward_ready": False,
        },
        {
            "id": "coil_range",
            "label": "Tight coil range",
            "threshold": (
                f"{coil_min}-{tf1w['coil_bars']}b <= {tf1w['coil_max_range_pct']:.1f}% (1W, bonus) | "
                f"{coil_min}-{tf1d['coil_bars']}b <= {tf1d['coil_max_range_pct']:.1f}% (1D, bonus) | "
                f"{coil_min}-{tf1h['coil_bars']}b <= {tf1h['coil_max_range_pct']:.1f}% (1H) | "
                f"{coil_min}-{tf15['coil_bars']}b <= {tf15['coil_max_range_pct']:.1f}% (15M)"
            ),
            "explanation": "Price pauses inside a narrow consolidation box before expanding.",
            "required_on": ["1h", "15m"],
            "counts_toward_ready": True,
            "ready_criterion": f"Counts toward Ready when CoilW% <= 80% of timeframe max",
        },
        {
            "id": "coil_contraction",
            "label": "Volatility contraction",
            "threshold": f"Avg coil bar range < {contr_max:.2f}x prior {base_bars}b baseline",
            "explanation": "Bars inside the coil must compress compared with prior volatility (required on 1H/15M, bonus on 1D).",
            "required_on": ["1h", "15m"],
            "counts_toward_ready": True,
            "ready_criterion": "Counts toward Ready when contraction ratio <= 0.85",
        },
        {
            "id": "volume",
            "label": "Breakout volume surge (Optional)",
            "threshold": f"RVol (forming) or VolX (closed) > {vol_mult:.1f}x {vol_bars}b avg",
            "explanation": "Optional volume confirmation on the breakout candle (WARN if low unless --volume mode is enabled). Does not count toward Ready n/4.",
            "required_on": [],
            "counts_toward_ready": False,
        },
    ]

    terms = {
        "TIGHT": "Both Tight Coil Range and Volatility Contraction pass on that timeframe.",
        "WIDE": "One or both coil rules did not pass (lower-quality expansion on 1D where coils are optional).",
        "DryVol": f"Average volume inside the coil is below the preceding {base_bars}-bar baseline volume (quiet supply absorption). Counts 1 point toward Ready.",
        "RVol": f"Time-of-day Relative Volume comparing cumulative 15m volume against the same time across the last {vol_bars} sessions.",
        "Ready": (
            f"Pre-breakout tightness score (0-4): "
            f"(1) Contraction <= 0.85, "
            f"(2) CoilW% <= 80% of max, "
            f"(3) DryVol (coil avg vol < {base_bars}b baseline), "
            f"(4) >= {hug_frac}% of coil closes within {hug_pct:.1f}% of EMA9. "
            f"Note: Breakout-bar volume is excluded."
        ),
        "Dist%": f"Percent below breakout trigger: (Trigger - Close) / Close * 100 (Watchlist max {watch_dist:.1f}%).",
        "CoilW%": "Consolidation box height as percent of close: (Coil High - Coil Low) / Close * 100.",
        "Conf": "Multi-timeframe confluence: other timeframes (1D / 1H / 15M) where the symbol is also breaking out or coiling.",
        "Risk%": "Stop distance from entry/trigger to coil low: (Entry - Stop) / Entry * 100.",
        "RSI(14)": "14-period Wilder Relative Strength Index showing momentum strength (typically 55-75 on healthy coils).",
        "RS Nifty": "20-bar percentage outperformance of the stock relative to the Nifty 50 index (^NSEI).",
        "2R / 3R": "Reward-to-risk target projections from Entry/Trigger using Risk = (Entry - Stop).",
        "Sector": "NSE industry sector classification for spotting sector-wide momentum clusters.",
        "52W High%": "Percent distance of close from the 52-week (252-session) daily high (0.00% = at high).",
        "Earnings": "Upcoming earnings announcement within 7 days (gap-risk warning).",
    }
    return {"rules": rules_list, "terms": terms}


def _breakout_status(ev: RuleEval, now_dt: dt.datetime, cfg: Dict[str, Any]) -> Tuple[str, str]:
    """Compute machine + human breakout status ('forming', 'triggered_today', 'triggered_Xh_ago')."""
    if ev.is_forming:
        return "forming", "Forming"
    close_dt = bar_close_dt(ev.timestamp, ev.timeframe, cfg)
    now_ist_dt = now_dt.astimezone(IST) if now_dt.tzinfo else now_dt.replace(tzinfo=IST)
    elapsed_h = max(0, int((now_ist_dt - close_dt).total_seconds() // 3600))
    if ev.timeframe in ("1d", "1w") and close_dt.date() == now_ist_dt.date():
        return "triggered_today", "Triggered today"
    if elapsed_h < 1 and close_dt.date() == now_ist_dt.date():
        return "triggered_today", "Triggered today"
    hrs = max(1, elapsed_h)
    return f"triggered_{hrs}h_ago", f"Triggered {hrs}h ago"


def eval_to_dict(
    ev: RuleEval,
    universe_tag: str,
    confluence_map: Dict[str, str],
    now_dt: Optional[dt.datetime] = None,
    cfg: Dict[str, Any] = CONFIG,
    rs_map: Optional[Dict[str, float]] = None,
    sector_map: Optional[Dict[str, str]] = None,
    high_52w_map: Optional[Dict[str, float]] = None,
    earnings_map: Optional[Dict[str, Dict[str, Any]]] = None,
    early_entry_map: Optional[Dict[str, List[str]]] = None,
    include_rule_details: bool = True,
    compact_summary: bool = False,
) -> Dict[str, Any]:
    """Serialize a RuleEval instance cleanly into JSON-friendly fields."""
    cur_dt = now_dt or now_ist()
    if ev.passed_required:
        status, status_label = _breakout_status(ev, cur_dt, cfg)
    else:
        status = "forming" if ev.is_forming else "confirmed"
        status_label = "Forming" if ev.is_forming else "Confirmed"
    entry_ref = float(ev.close if ev.passed_required else ev.breakout_level)
    stop_val = float(ev.coil_low)
    risk_ps = entry_ref - stop_val if (entry_ref > stop_val > 0) else 0.0
    t2r = round(entry_ref + 2.0 * risk_ps, 2) if risk_ps > 0 else None
    t3r = round(entry_ref + 3.0 * risk_ps, 2) if risk_ps > 0 else None
    h52 = (high_52w_map or {}).get(ev.symbol)
    pct_52w = round((float(ev.close) / h52 - 1.0) * 100.0, 2) if (h52 is not None and h52 > 0) else None
    earn = (earnings_map or {}).get(ev.symbol) or {}
    row: Dict[str, Any] = {
        "symbol": ev.symbol,
        "universe": universe_tag,
        "sector": (sector_map or {}).get(ev.symbol, "Other"),
        "timeframe": ev.timeframe,
        "timestamp": str(ev.timestamp),
        "status": status,
        "status_label": status_label,
        "is_forming": bool(ev.is_forming),
        "confirmed": ev.confirmed,
        "setup": ev.setup_type or "HORIZONTAL",
        "close": round(float(ev.close), 2),
        "pct_change": round(float(ev.pct_change), 2),
        "breakout_level": round(float(ev.breakout_level), 2),
        "stop": round(stop_val, 2),
        "target_2r": t2r,
        "target_3r": t3r,
        "pct_from_52w_high": pct_52w,
        "risk_pct": round(float(ev.risk_pct), 2),
        "dist_to_breakout_pct": round(float(ev.dist_to_breakout_pct), 2),
        "coil_width_pct": round(float(ev.coil_width_pct), 2),
        "coil_bars": int(ev.coil_bars),
        "contraction_ratio": _safe_float(ev.contraction_ratio, 2),
        "rvol_ratio": _safe_float(ev.rvol_ratio, 2),
        "rsi14": _safe_float(ev.rsi14, 1),
        "rs_nifty_pct": _safe_float((rs_map or {}).get(ev.symbol), 2),
        "coil_dry_vol": bool(ev.coil_dry_vol),
        "is_tight_coil": bool(ev.is_tight_coil),
        "coil_tag": "TIGHT" if ev.is_tight_coil else "WIDE",
        "readiness_score": int(ev.readiness_score),
        "confluence": confluence_map.get(ev.symbol, "") or "-",
        "passed_required": bool(ev.passed_required),
        "is_coiling_watchlist": bool(ev.is_coiling_watchlist),
        "failed_rules": list(ev.failed_rules),
    }
    if earn:
        row["earnings_date"] = earn.get("date")
        row["earnings_days"] = earn.get("days")
    if ev.timeframe == "1d":
        ee_list = list((early_entry_map or {}).get(ev.symbol, []))
        if ee_list:
            row["early_entry_tfs"] = ee_list
    if h52 is not None and compact_summary:
        row["high_52w"] = _safe_float(h52, 2)
    trend_detail = str((ev.rule_details or {}).get("trend") or "")
    if "(young<" in trend_detail:
        row["short_history_tag"] = "EMA21"
        row["history_type"] = "young_ema21"
    elif "(IPO<" in trend_detail:
        row["short_history_tag"] = "EMA50"
        row["history_type"] = "short_ema50"
    else:
        row["history_type"] = "full"
    if include_rule_details:
        row["rule_details"] = dict(ev.rule_details)
    return row


def _safe_filename(symbol: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", symbol)


def _safe_write_text(path: Path, text: str, retries: int = 4) -> None:
    """Write UTF-8 text atomically and resiliently across transient Windows file locks (M-26)."""
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    for attempt in range(retries):
        try:
            tmp_path.write_text(text, encoding="utf-8")
            os.replace(tmp_path, path)
            return
        except OSError:
            if attempt >= retries - 1:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass
                raise
            time.sleep(0.08 * (attempt + 1))


def build_symbol_chart_json(
    symbol: str,
    universe_tag: str,
    bars_by_tf: Dict[str, pd.DataFrame],
    evals_by_tf: Dict[str, RuleEval],
    confluence_by_tf: Dict[str, Dict[str, str]],
    cfg: Dict[str, Any],
    generated_at: str,
    bars_to_show: int = DEFAULT_CHART_BARS,
    rs_by_tf: Optional[Dict[str, Dict[str, float]]] = None,
    sector_map: Optional[Dict[str, str]] = None,
    high_52w_map: Optional[Dict[str, float]] = None,
    earnings_map: Optional[Dict[str, Dict[str, Any]]] = None,
    early_entry_map: Optional[Dict[str, List[str]]] = None,
) -> Dict[str, Any]:
    """Build compact chart JSON payload across available timeframes (EMAs computed on full history)."""
    tf_payloads: Dict[str, Any] = {}
    for tf, df in bars_by_tf.items():
        if df is None or df.empty:
            continue
        df_ind = compute_indicators(df, cfg)
        view = df_ind.tail(bars_to_show).copy()
        if view.empty:
            continue

        # Columnar tuple per bar: [time, open, high, low, close, volume, ema9, ema21, ema50, ema200, rsi14]
        bars: List[List[Any]] = []
        for ts, row in view.iterrows():
            t_val = _chart_time(ts, tf)
            o_v = _round_tick(row["open"])
            h_v = _round_tick(row["high"])
            l_v = _round_tick(row["low"])
            c_v = _round_tick(row["close"])
            vol_v = int(row["volume"]) if pd.notna(row["volume"]) else 0
            if None in (o_v, h_v, l_v, c_v):
                continue
            bars.append([
                t_val,
                o_v,
                h_v,
                l_v,
                c_v,
                vol_v,
                _safe_float(row["ema9"], 2) if "ema9" in view.columns else None,
                _safe_float(row["ema21"], 2) if "ema21" in view.columns else None,
                _safe_float(row["ema50"], 2) if "ema50" in view.columns else None,
                _safe_float(row["ema200"], 2) if "ema200" in view.columns else None,
                _safe_float(row["rsi14"], 1) if "rsi14" in view.columns else None,
            ])

        ev = evals_by_tf.get(tf)
        eval_dict = (
            eval_to_dict(
                ev,
                universe_tag,
                confluence_by_tf.get(tf, {}),
                rs_map=(rs_by_tf or {}).get(tf),
                sector_map=sector_map,
                high_52w_map=high_52w_map,
                earnings_map=earnings_map,
                early_entry_map=early_entry_map,
                include_rule_details=True,
                compact_summary=False,
            )
            if ev
            else None
        )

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
                    "high": _round_tick(float(coil_slice["high"].max())),
                    "low": _round_tick(float(coil_slice["low"].min())),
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
                            {"time": t0, "value": _round_tick(float(wc["upper_start"]))},
                            {"time": t1, "value": _round_tick(float(wc["upper_end"]))},
                        ],
                        "lower": [
                            {"time": t0, "value": _round_tick(float(wc["lower_start"]))},
                            {"time": t1, "value": _round_tick(float(wc["lower_end"]))},
                        ],
                    }
                except Exception:
                    wedge_overlay = None

        tf_obj: Dict[str, Any] = {
            "fmt": "c2",
            "bars": bars,
            "eval": eval_dict,
            "pivots": compute_pivot_levels(df, tf, "Auto"),
        }
        if coil_box:
            tf_obj["coil_box"] = coil_box
        if wedge_overlay:
            tf_obj["wedge"] = wedge_overlay
        tf_payloads[tf] = tf_obj

    return {
        "symbol": symbol,
        "universe": universe_tag,
        "sector": (sector_map or {}).get(symbol, "Other"),
        "generated_at_ist": generated_at,
        "timeframes": tf_payloads,
    }


_SECTOR_ALIASES: Dict[str, str] = {
    "Financial Services": "Financials",
    "Consumer Cyclical": "Consumer",
    "Consumer Defensive": "FMCG",
    "Technology": "IT",
    "Communication Services": "Telecom",
    "Basic Materials": "Materials",
    "Healthcare": "Pharma & Health",
    "Industrials": "Industrials",
    "Energy": "Energy",
    "Utilities": "Utilities",
    "Real Estate": "Real Estate",
}


def _normalize_sector_name(raw: Optional[str]) -> str:
    s = str(raw or "").strip()
    if not s:
        return "Other"
    return _SECTOR_ALIASES.get(s, s)


def _resolve_sectors(
    symbols: Sequence[str],
    cache_dir: Optional[Path],
    provider: Any,
    max_lookups: int = 180,
) -> Dict[str, str]:
    """Load cached sector names from ``cache/sectors.json`` and fetch missing ones via yfinance."""
    sector_map: Dict[str, str] = {}
    cache_file = (cache_dir / "sectors.json") if cache_dir is not None else None
    if cache_file is not None and cache_file.exists():
        try:
            loaded = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                sector_map = {str(k).upper(): str(v) for k, v in loaded.items() if v}
        except Exception:
            sector_map = {}

    missing = [s for s in symbols if s not in sector_map]
    if missing and isinstance(provider, YFinanceProvider):
        try:
            import yfinance as yf
        except Exception:
            yf = None  # type: ignore[assignment]
        if yf is not None:
            dirty = False
            for sym in missing[:max_lookups]:
                try:
                    info = yf.Ticker(format_yf_ticker(sym)).info or {}
                    sec = _normalize_sector_name(info.get("sector"))
                    sector_map[sym] = sec
                    dirty = True
                except Exception:
                    # M-24: Do not persist transient fetch errors as sticky "Other" in sectors.json
                    continue
            if dirty and cache_file is not None:
                try:
                    cache_file.parent.mkdir(parents=True, exist_ok=True)
                    _safe_write_text(cache_file, json.dumps(sector_map, indent=2, sort_keys=True))
                except Exception:
                    pass

    return {s: sector_map.get(s, "Other") for s in symbols}


def _resolve_high52w_map(
    provider: Any,
    symbols: Sequence[str],
    lookback_days: int = 365,
) -> Dict[str, float]:
    """Compute 52-week (252-bar) daily high per symbol from cached 1d OHLCV bars."""
    out: Dict[str, float] = {}
    for sym in symbols:
        try:
            df_d = provider.fetch_ohlcv(sym, "1d", lookback_days=int(lookback_days), refresh_cache=False)
            if df_d is not None and len(df_d) >= 200:
                h_max = float(df_d["high"].tail(252).max())
                # M-25: Require finite positive 52W high over >=200 sessions
                if math.isfinite(h_max) and h_max > 0:
                    out[sym] = round(h_max, 2)
        except Exception:
            continue
    return out


def _resolve_earnings_map(
    symbols: Sequence[str],
    cache_dir: Optional[Path],
    provider: Any,
    now_date: dt.date,
    warn_days: int = 7,
    max_lookups: int = 160,
) -> Dict[str, Dict[str, Any]]:
    """Cache upcoming earnings dates in ``cache/earnings.json`` and flag symbols reporting within 7 days."""
    raw_cache: Dict[str, Dict[str, Any]] = {}
    cache_file = (cache_dir / "earnings.json") if cache_dir is not None else None
    if cache_file is not None and cache_file.exists():
        try:
            loaded = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                raw_cache = {str(k).upper(): v for k, v in loaded.items() if isinstance(v, dict)}
        except Exception:
            raw_cache = {}

    today_str = now_date.isoformat()
    stale = [s for s in symbols if raw_cache.get(s, {}).get("checked") != today_str]
    if stale and isinstance(provider, YFinanceProvider):
        try:
            import yfinance as yf
        except Exception:
            yf = None  # type: ignore[assignment]
        if yf is not None:
            dirty = False
            for sym in stale[:max_lookups]:
                edate_str: Optional[str] = None
                try:
                    cal = yf.Ticker(format_yf_ticker(sym)).calendar
                    if isinstance(cal, dict):
                        raw_dates = cal.get("Earnings Date")
                        if isinstance(raw_dates, (list, tuple)) and raw_dates:
                            cand = pd.Timestamp(raw_dates[0]).date()
                            edate_str = cand.isoformat()
                        elif raw_dates is not None:
                            edate_str = pd.Timestamp(raw_dates).date().isoformat()
                except Exception:
                    edate_str = None
                raw_cache[sym] = {"checked": today_str, "date": edate_str}
                dirty = True
            if dirty and cache_file is not None:
                try:
                    cache_file.parent.mkdir(parents=True, exist_ok=True)
                    cache_file.write_text(json.dumps(raw_cache, indent=2, sort_keys=True), encoding="utf-8")
                except Exception:
                    pass

    out: Dict[str, Dict[str, Any]] = {}
    for sym in symbols:
        d_str = raw_cache.get(sym, {}).get("date")
        if not d_str:
            continue
        try:
            ed = dt.date.fromisoformat(str(d_str)[:10])
            delta = (ed - now_date).days
            if 0 <= delta <= warn_days:
                out[sym] = {"date": ed.isoformat(), "days": delta}
        except Exception:
            continue
    return out


def _compute_nifty_rs_for_tf(
    provider: Any,
    symbols: Sequence[str],
    tf: str,
    lookback_days: int,
    bars_period: int = 20,
) -> Dict[str, float]:
    """Compute 20-bar percentage outperformance of each symbol vs Nifty 50 (``^NSEI``)."""
    if not symbols:
        return {}
    try:
        if getattr(provider, "name", "") == "angelone":
            return {}
        df_n = provider.fetch_ohlcv("^NSEI", tf, lookback_days=min(int(lookback_days), 120), refresh_cache=False)
    except Exception:
        df_n = None
    if df_n is None or len(df_n) < bars_period + 1:
        return {}
    try:
        n_ser = pd.to_numeric(df_n["close"], errors="coerce").dropna()
        n_ser = n_ser[~n_ser.index.duplicated(keep="last")].sort_index()
        if len(n_ser) < bars_period + 1:
            return {}
    except Exception:
        return {}

    rs_out: Dict[str, float] = {}
    for sym in symbols:
        try:
            df_s = provider.fetch_ohlcv(sym, tf, lookback_days=min(int(lookback_days), 120), refresh_cache=False)
            if df_s is None or len(df_s) < bars_period + 1:
                continue
            s_ser = pd.to_numeric(df_s["close"], errors="coerce").dropna()
            s_ser = s_ser[~s_ser.index.duplicated(keep="last")].sort_index()
            # Align strictly on common timestamps/dates (H-20)
            if tf in ("1d", "1w"):
                s_key = pd.Series(s_ser.to_numpy(dtype=float), index=[str(x)[:10] for x in s_ser.index])
                n_key = pd.Series(n_ser.to_numpy(dtype=float), index=[str(x)[:10] for x in n_ser.index])
                s_key = s_key[~s_key.index.duplicated(keep="last")]
                n_key = n_key[~n_key.index.duplicated(keep="last")]
            else:
                s_key, n_key = s_ser, n_ser
            joined = pd.concat([s_key.rename("s"), n_key.rename("n")], axis=1, join="inner").dropna()
            if len(joined) < bars_period + 1:
                continue
            s_base = float(joined["s"].iloc[-(bars_period + 1)])
            s_last = float(joined["s"].iloc[-1])
            n_base = float(joined["n"].iloc[-(bars_period + 1)])
            n_last = float(joined["n"].iloc[-1])
            if s_base > 0 and n_base > 0:
                nifty_ret = (n_last / n_base - 1.0) * 100.0
                rs_out[sym] = round(((s_last / s_base - 1.0) * 100.0) - nifty_ret, 2)
        except Exception:
            continue
    return rs_out


def _compute_market_regime(provider: Any) -> Optional[Dict[str, Any]]:
    """Compute Nifty 50 regime vs SMA20/SMA50 for soft-gating Tight-Coil breakouts."""
    try:
        df_n = provider.fetch_ohlcv("^NSEI", "1d", lookback_days=140, refresh_cache=False)
        if df_n is None or df_n.empty:
            return None
        col_map = {str(c).strip().lower(): c for c in df_n.columns}
        if "close" not in col_map:
            return None
        s = df_n[col_map["close"]].dropna().astype(float)
        if len(s) < 20:
            return None
        close = float(s.iloc[-1])
        sma20 = float(s.tail(20).mean())
        sma50 = float(s.tail(50).mean()) if len(s) >= 50 else None
        above20 = bool(close > sma20)
        above50 = bool(sma50 is not None and close > sma50)
        regime = "Risk-On" if above20 else "Weak"
        label = (
            "Risk-On (Nifty > SMA20) — Full conviction"
            if above20
            else "Weak Regime (Nifty ≤ SMA20) — Watchlist / Half Size"
        )
        return {
            "regime": regime,
            "close": round(close, 2),
            "sma20": round(sma20, 2),
            "sma50": round(sma50, 2) if sma50 is not None else None,
            "above_sma20": above20,
            "above_sma50": above50,
            "label": label,
        }
    except Exception:
        return None


def compute_signal_outcomes(
    csv_path: Path,
    recent_rows: List[Dict[str, str]],
    provider: Any,
    lookback_map: Dict[str, int],
    max_eval: int = 150,
    cfg: Dict[str, Any] = CONFIG,
) -> Dict[str, Any]:
    """Measure post-trigger forward returns (+1/+3/+5/+10 bars & 7-day forward test ledger) for logged signals."""
    horizons = (1, 3, 5, 10)
    empty_payload: Dict[str, Any] = {
        "evaluated_signals": 0,
        "overall": {
            "count": 0,
            "win_rate_5b_pct": None,
            "avg_ret_5b_pct": None,
            "med_ret_5b_pct": None,
            "avg_mdd_10b_pct": None,
            "win_rate_7d_pct": None,
            "avg_gain_7d_pct": None,
            "avg_peak_7d_pct": None,
            "target_hits": 0,
            "sl_hits": 0,
        },
        "by_timeframe": {},
        "by_history_type": {},
        "forward_trades": [],
    }
    if not csv_path.exists():
        return empty_payload
    try:
        with csv_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
            all_rows = list(csv.DictReader(fh))
    except Exception:
        return empty_payload

    dedup: Dict[Tuple[str, str, str], Dict[str, str]] = {}
    for r in all_rows:
        ts = str(r.get("timestamp", "")).strip()
        tf = str(r.get("timeframe", "")).strip().lower()
        sym = str(r.get("symbol", "")).strip().upper()
        if not ts or not sym or tf not in ("1w", "1d", "1h", "15m"):
            continue
        conf = str(r.get("confirmed", "")).strip().lower()
        if conf == "faded":
            continue
        k = (ts, tf, sym)
        prev = dedup.get(k)
        if prev is None or conf == "true":
            dedup[k] = r

    candidates = list(dedup.values())[-max_eval:]
    df_cache: Dict[Tuple[str, str], pd.DataFrame] = {}
    outcomes_by_key: Dict[Tuple[str, str, str], Dict[str, Optional[float]]] = {}
    stats_bucket: Dict[str, Dict[str, List[float]]] = {}
    history_bucket: Dict[str, Dict[str, List[float]]] = {}
    min_bars_cfg = int(cfg.get("min_bars", 210))
    forward_trades: List[Dict[str, Any]] = []
    gains_7d_all: List[float] = []
    peaks_7d_all: List[float] = []
    wins_7d_all: List[int] = []
    target_hits_cnt = 0
    sl_hits_cnt = 0

    def _get_bars(sym_k: str, tf_k: str) -> pd.DataFrame:
        ck = (sym_k, tf_k)
        if ck not in df_cache:
            try:
                lb = int(lookback_map.get(tf_k, 300))
                df_cache[ck] = provider.fetch_ohlcv(sym_k, tf_k, lookback_days=lb, refresh_cache=False)
            except Exception:
                df_cache[ck] = pd.DataFrame()
        return df_cache[ck]

    for r in candidates:
        sym = str(r.get("symbol", "")).strip().upper()
        tf = str(r.get("timeframe", "")).strip().lower()
        ts_raw = str(r.get("timestamp", "")).strip()
        df = _get_bars(sym, tf)
        if df is None or df.empty:
            continue
        try:
            sig_ts = pd.Timestamp(ts_raw)
            if sig_ts.tzinfo is None:
                sig_ts = sig_ts.tz_localize(IST)
            else:
                sig_ts = sig_ts.tz_convert(IST)
            if tf in ("1d", "1w"):
                sig_ts = sig_ts.normalize()
            pos = int(df.index.searchsorted(sig_ts))
            if pos >= len(df):
                continue
            max_gap_s = 86400 * 7 if tf == "1w" else (86400 * 2 if tf == "1d" else 7200)
            if abs((df.index[pos] - sig_ts).total_seconds()) > max_gap_s:
                continue
            entry_px = float(r.get("close") or 0.0)
            if entry_px <= 0:
                entry_px = float(df["close"].iloc[pos])
            if entry_px <= 0:
                continue
        except Exception:
            continue

        row_res: Dict[str, Optional[float]] = {}
        bars_at_sig = pos + 1
        if tf in ("1d", "1w", "1h") and bars_at_sig < 50:
            hist_type = "young_ema21"
            hist_tag: Optional[str] = "EMA21"
        elif tf in ("1d", "1w", "1h") and bars_at_sig < min_bars_cfg:
            hist_type = "short_ema50"
            hist_tag = "EMA50"
        else:
            hist_type = "full"
            hist_tag = None

        bkt = stats_bucket.setdefault(tf, {f"{h}b": [] for h in horizons} | {"mdd10b": []})
        hbkt = history_bucket.setdefault(hist_type, {f"{h}b": [] for h in horizons} | {"mdd10b": [], "count": []})
        hbkt["count"].append(1.0)
        for h in horizons:
            if pos + h < len(df):
                ret_h = (float(df["close"].iloc[pos + h]) / entry_px - 1.0) * 100.0
                row_res[f"ret_{h}b_pct"] = round(ret_h, 2)
                bkt[f"{h}b"].append(ret_h)
                hbkt[f"{h}b"].append(ret_h)
        if pos + 1 < len(df):
            fwd_lows = df["low"].iloc[pos + 1 : pos + 11]
            if not fwd_lows.empty:
                mdd = (float(fwd_lows.min()) / entry_px - 1.0) * 100.0
                bkt["mdd10b"].append(mdd)
                hbkt["mdd10b"].append(mdd)
            row_res["ret_latest_pct"] = round((float(df["close"].iloc[-1]) / entry_px - 1.0) * 100.0, 2)
        outcomes_by_key[(ts_raw, tf, sym)] = row_res

        # 7-Day Forward Testing Trade Record: prefer logged stop from signals_log.csv (H-26)
        logged_stop_val: Optional[float] = None
        try:
            raw_sl = r.get("stop") or r.get("stop_loss")
            if raw_sl is not None and str(raw_sl).strip() != "":
                cand_sl = float(raw_sl)
                if 0 < cand_sl < entry_px:
                    logged_stop_val = cand_sl
        except (TypeError, ValueError):
            logged_stop_val = None

        if logged_stop_val is not None:
            sl_px = logged_stop_val
        else:
            coil_win = int((cfg.get("timeframes") or {}).get(tf, {}).get("coil_bars", 10))
            coil_slice = df.iloc[max(0, pos - coil_win) : pos]
            sl_px = float(coil_slice["low"].min()) if not coil_slice.empty else float(df["low"].iloc[pos])
            if sl_px <= 0 or sl_px >= entry_px:
                fallback_slice = df.iloc[max(0, pos - 5) : pos + 1]
                sl_px = float(fallback_slice["low"].min()) if not fallback_slice.empty else round(entry_px * 0.96, 2)
                if sl_px >= entry_px:
                    sl_px = round(entry_px * 0.96, 2)
        risk_ps = max(0.01, entry_px - sl_px)
        target_px = round(entry_px + 2.0 * risk_ps, 2)
        risk_pct = round((entry_px - sl_px) / entry_px * 100.0, 2)

        df_daily = _get_bars(sym, "1d") if tf != "1d" else df
        sig_date = sig_ts.date()
        after_cutoff = sig_date + dt.timedelta(days=4 - sig_date.weekday()) if tf == "1w" else sig_date
        if df_daily is not None and not df_daily.empty:
            fwd_after = df_daily[df_daily.index.date > after_cutoff].iloc[:7]
            days_tracked = len(fwd_after)
            seq_bars = fwd_after
        else:
            # Fallback to intraday sessions if 1d frame unavailable
            after_intra = df[df.index.date > after_cutoff]
            dates_uniq = list(dict.fromkeys(after_intra.index.date))[:7]
            days_tracked = len(dates_uniq)
            seq_bars = after_intra[after_intra.index.map(lambda ts_i: ts_i.date() in set(dates_uniq))]

        gain_7d_pct: Optional[float] = None
        peak_7d_pct: Optional[float] = None
        dd_7d_pct: Optional[float] = None
        hit_status = "PENDING" if days_tracked == 0 else (f"TRACKING {days_tracked}/7" if days_tracked < 7 else "CLOSED 7D")
        hit_day: Optional[int] = None

        if seq_bars is not None and not seq_bars.empty:
            max_h = float(seq_bars["high"].max())
            min_l = float(seq_bars["low"].min())
            end_c = float(seq_bars["close"].iloc[-1])
            gain_7d_pct = round((end_c / entry_px - 1.0) * 100.0, 2)
            peak_7d_pct = round((max_h / entry_px - 1.0) * 100.0, 2)
            dd_7d_pct = round((min_l / entry_px - 1.0) * 100.0, 2)

            seen_dates: List[dt.date] = []
            for bar_t, bar_r in seq_bars.iterrows():
                bdate = bar_t.date()
                if bdate not in seen_dates:
                    seen_dates.append(bdate)
                day_num = len(seen_dates)
                bh = float(bar_r["high"])
                bl = float(bar_r["low"])
                if bl <= sl_px and bh >= target_px:
                    hit_status = "SL HIT"
                    hit_day = day_num
                    sl_hits_cnt += 1
                    break
                if bh >= target_px:
                    hit_status = "TARGET HIT"
                    hit_day = day_num
                    target_hits_cnt += 1
                    break
                if bl <= sl_px:
                    hit_status = "SL HIT"
                    hit_day = day_num
                    sl_hits_cnt += 1
                    break

            # Only resolved 7-session or barrier-hit trades enter headline 7d stats (H-21)
            is_resolved_7d = hit_status in ("TARGET HIT", "SL HIT") or int(days_tracked) >= 7
            if is_resolved_7d:
                gains_7d_all.append(gain_7d_pct)
                peaks_7d_all.append(peak_7d_pct)
                wins_7d_all.append(1 if (hit_status == "TARGET HIT" or (hit_status != "SL HIT" and gain_7d_pct > 0)) else 0)
        elif pos + 1 < len(df):
            # Same-day intraday bars after trigger (provisional tracking only — excluded from 7d headline stats)
            same_day_after = df.iloc[pos + 1 :]
            if not same_day_after.empty:
                gain_7d_pct = round((float(same_day_after["close"].iloc[-1]) / entry_px - 1.0) * 100.0, 2)
                peak_7d_pct = round((float(same_day_after["high"].max()) / entry_px - 1.0) * 100.0, 2)
                dd_7d_pct = round(min(0.0, (float(same_day_after["low"].min()) / entry_px - 1.0) * 100.0), 2)
                gains_7d_all.append(gain_7d_pct)
                peaks_7d_all.append(peak_7d_pct)

        forward_trades.append(
            {
                "symbol": sym,
                "timeframe": tf,
                "timestamp": ts_raw,
                "date": sig_date.isoformat(),
                "price": round(entry_px, 2),
                "sl": round(sl_px, 2),
                "target": target_px,
                "risk_pct": risk_pct,
                "gain_7d_pct": gain_7d_pct,
                "peak_7d_pct": peak_7d_pct,
                "dd_7d_pct": dd_7d_pct,
                "days_tracked": int(days_tracked),
                "hit_day": hit_day,
                "outcome": hit_status,
                "confirmed": str(r.get("confirmed", "True")).strip(),
                "history_type": hist_type,
                "short_history_tag": hist_tag,
            }
        )

    for row in recent_rows:
        k = (
            str(row.get("timestamp", "")).strip(),
            str(row.get("timeframe", "")).strip().lower(),
            str(row.get("symbol", "")).strip().upper(),
        )
        res = outcomes_by_key.get(k)
        if res:
            if res.get("ret_5b_pct") is not None:
                row["ret_5b_pct"] = f"{res['ret_5b_pct']:.2f}"
            if res.get("ret_latest_pct") is not None:
                row["ret_latest_pct"] = f"{res['ret_latest_pct']:.2f}"

    by_tf_out: Dict[str, Any] = {}
    all_5b: List[float] = []
    all_mdd: List[float] = []
    for tf, bkt in stats_bucket.items():
        hz_out: Dict[str, Any] = {}
        for h in horizons:
            vals = bkt[f"{h}b"]
            if not vals:
                continue
            wins = sum(1 for v in vals if v > 0)
            hz_out[f"{h}b"] = {
                "count": len(vals),
                "win_rate_pct": round(wins / len(vals) * 100.0, 1),
                "avg_ret_pct": round(statistics.mean(vals), 2),
                "med_ret_pct": round(statistics.median(vals), 2),
            }
        all_5b.extend(bkt["5b"])
        all_mdd.extend(bkt["mdd10b"])
        by_tf_out[tf] = {
            "count": max((v["count"] for v in hz_out.values()), default=0),
            "horizons": hz_out,
            "avg_mdd_10b_pct": round(statistics.mean(bkt["mdd10b"]), 2) if bkt["mdd10b"] else None,
        }

    overall = {
        "count": len(outcomes_by_key),
        "win_rate_5b_pct": round(sum(1 for v in all_5b if v > 0) / len(all_5b) * 100.0, 1) if all_5b else None,
        "avg_ret_5b_pct": round(statistics.mean(all_5b), 2) if all_5b else None,
        "med_ret_5b_pct": round(statistics.median(all_5b), 2) if all_5b else None,
        "avg_mdd_10b_pct": round(statistics.mean(all_mdd), 2) if all_mdd else None,
        "win_rate_7d_pct": round(sum(wins_7d_all) / len(wins_7d_all) * 100.0, 1) if wins_7d_all else None,
        "avg_gain_7d_pct": round(statistics.mean(gains_7d_all), 2) if gains_7d_all else None,
        "avg_peak_7d_pct": round(statistics.mean(peaks_7d_all), 2) if peaks_7d_all else None,
        "target_hits": target_hits_cnt,
        "sl_hits": sl_hits_cnt,
    }
    by_hist_out: Dict[str, Any] = {}
    for ht, hbkt in history_bucket.items():
        hz_out: Dict[str, Any] = {}
        for h in horizons:
            vals = hbkt[f"{h}b"]
            if not vals:
                continue
            wins = sum(1 for v in vals if v > 0)
            hz_out[f"{h}b"] = {
                "count": len(vals),
                "win_rate_pct": round(wins / len(vals) * 100.0, 1),
                "avg_ret_pct": round(statistics.mean(vals), 2),
                "med_ret_pct": round(statistics.median(vals), 2),
            }
        by_hist_out[ht] = {
            "count": int(len(hbkt["count"])),
            "horizons": hz_out,
            "avg_mdd_10b_pct": round(statistics.mean(hbkt["mdd10b"]), 2) if hbkt["mdd10b"] else None,
        }

    forward_trades.sort(key=lambda x: (x["timestamp"], x["symbol"]), reverse=True)
    return {
        "evaluated_signals": len(outcomes_by_key),
        "overall": overall,
        "by_timeframe": by_tf_out,
        "by_history_type": by_hist_out,
        "forward_trades": forward_trades,
    }


def _load_signal_market_context(sector_dir: Path) -> Dict[str, Any]:
    """Read current breadth/RS/industry-rank context for logging on new signals."""
    ctx: Dict[str, Any] = {
        "verdict": "",
        "p50": None,
        "thrust": None,
        "breadth_asof": "",
        "rs_by_symbol": {},
        "industry_rank_by_symbol": {},
    }
    try:
        read_path = sector_dir / "read.json"
        if read_path.exists():
            rd = json.loads(read_path.read_text(encoding="utf-8"))
            ctx["verdict"] = str(rd.get("verdict") or "").strip()
            ctx["breadth_asof"] = str(rd.get("asof") or "").strip()
            today = rd.get("today") or {}
            if today.get("p50") is not None:
                ctx["p50"] = today.get("p50")
            hist = rd.get("history") or []
            if hist and isinstance(hist[-1], dict) and hist[-1].get("thrust") is not None:
                ctx["thrust"] = hist[-1].get("thrust")
    except Exception:
        pass
    try:
        rs_path = sector_dir / "rs.json"
        if rs_path.exists():
            rsd = json.loads(rs_path.read_text(encoding="utf-8"))
            stocks = rsd.get("stocks") or {}
            ctx["rs_by_symbol"] = {
                str(sym).upper(): row.get("rs")
                for sym, row in stocks.items()
                if isinstance(row, dict) and row.get("rs") is not None
            }
    except Exception:
        pass
    try:
        sec_path = sector_dir / "sectors.json"
        if sec_path.exists():
            sd = json.loads(sec_path.read_text(encoding="utf-8"))
            lkp = sd.get("lookup_by_symbol") or {}
            ctx["industry_rank_by_symbol"] = {
                str(sym).upper(): row.get("rank")
                for sym, row in lkp.items()
                if isinstance(row, dict) and row.get("rank") is not None
            }
    except Exception:
        pass
    return ctx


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
    include_all_nse: bool = True,
    explicit_symbols: Optional[Sequence[str]] = None,
    closed_only: bool = False,
    refresh_cache: bool = False,
    bars_to_show: int = DEFAULT_CHART_BARS,
    near_miss_limit: int = DEFAULT_NEAR_MISS_LIMIT,
    provider: Optional[Any] = None,
    include_sector: bool = False,
    snapshot_only: bool = False,
    tier: Optional[str] = None,
    two_pass_15m: bool = False,
) -> Dict[str, Any]:
    """Execute scan and write ``summary.json`` + ``charts/<SYMBOL>.json`` (or snapshot files) into ``output_dir``."""
    root = base_dir or Path(__file__).resolve().parent
    output_dir = Path(output_dir)
    charts_dir = output_dir / "charts"
    output_dir.mkdir(parents=True, exist_ok=True)
    if not snapshot_only:
        charts_dir.mkdir(parents=True, exist_ok=True)

    snap_cfg = load_snapshot_config(root / "snapshot_config.json")
    if tier and explicit_symbols is None:
        tier_syms = resolve_tier_symbols(tier, base_dir=root, cfg=snap_cfg)
        if tier_syms:
            explicit_symbols = tier_syms
        tier_tfs = ((snap_cfg.get("tiers") or {}).get(tier) or {}).get("timeframes")
        if tier_tfs and list(timeframes) == list(DEFAULT_TIMEFRAMES):
            timeframes = list(tier_tfs)
        if not two_pass_15m:
            two_pass_15m = bool(((snap_cfg.get("tiers") or {}).get(tier) or {}).get("two_pass_15m", False))

    symbols, universe_tags, universe_counts = resolve_export_universe(
        base_dir=root,
        include_all_nse=include_all_nse,
        explicit_symbols=explicit_symbols,
    )

    cfg = dict(CONFIG)
    cache_dir: Optional[Path] = root / str(cfg.get("cache_dir", "cache"))
    if provider is None:
        provider = YFinanceProvider(
            cache_dir=cache_dir,
            cache_format=str(cfg.get("cache_format", "parquet")),
            batch_size=40,
        )

    prev_summary_keys: Set[Tuple[str, str, str]] = set()
    prev_watchlist_keys: Set[Tuple[str, str]] = set()
    prev_watchlist_tfs_by_sym: Dict[str, List[str]] = {}
    prev_daily_summary_date = ""
    summary_path = output_dir / "summary.json"
    if summary_path.exists():
        try:
            old_sum = json.loads(summary_path.read_text(encoding="utf-8"))
            prev_daily_summary_date = str(old_sum.get("daily_summary_date", ""))
            for prev_tf, tf_obj in (old_sum.get("results") or {}).items():
                for row in tf_obj.get("breakouts") or []:
                    prev_summary_keys.add((str(prev_tf), str(row.get("symbol", "")), str(row.get("timestamp", ""))))
                for row in tf_obj.get("watchlist") or []:
                    sym_w = str(row.get("symbol", ""))
                    prev_watchlist_keys.add((str(prev_tf), sym_w))
                    if sym_w:
                        prev_watchlist_tfs_by_sym.setdefault(sym_w, [])
                        if str(prev_tf) not in prev_watchlist_tfs_by_sym[sym_w]:
                            prev_watchlist_tfs_by_sym[sym_w].append(str(prev_tf))
        except Exception:
            prev_summary_keys = set()
            prev_watchlist_keys = set()
            prev_watchlist_tfs_by_sym = {}

    tf_list = [tf for tf in timeframes if tf in ("1w", "1d", "1h", "15m")] or list(DEFAULT_TIMEFRAMES)
    scan_stats: Dict[str, Any] = {}
    t0 = time.monotonic()
    if two_pass_15m and "15m" in tf_list and len(tf_list) > 1:
        base_tfs = [tf for tf in tf_list if tf != "15m"]
        results_by_tf, no_data_symbols, skipped_short, invalid_symbols, saw_today_bar = run_scan_once(
            provider=provider,
            symbols=symbols,
            timeframes=base_tfs,
            cfg=cfg,
            refresh_cache=refresh_cache,
            closed_only=closed_only,
            volume_mode=False,
            stats_out=scan_stats,
        )
        cand_15m = sorted({
            ev.symbol
            for tf in base_tfs
            for ev in results_by_tf.get(tf, [])
            if ev.passed_required or ev.is_coiling_watchlist
        })
        if cand_15m:
            stats_15: Dict[str, Any] = {}
            res_15, nd_15, ss_15, inv_15, saw_15 = run_scan_once(
                provider=provider,
                symbols=cand_15m,
                timeframes=["15m"],
                cfg=cfg,
                refresh_cache=refresh_cache,
                closed_only=closed_only,
                volume_mode=False,
                stats_out=stats_15,
            )
            results_by_tf["15m"] = res_15.get("15m", [])
            saw_today_bar = bool(saw_today_bar or saw_15)
            for k in ("fetch_successes", "fetch_errors", "rest_calls", "throttle_events"):
                if k in stats_15 or k in scan_stats:
                    scan_stats[k] = int(scan_stats.get(k, 0)) + int(stats_15.get(k, 0))
        else:
            results_by_tf["15m"] = []
    else:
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
    generated_at_utc = now.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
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

    lookback_map = dict(cfg.get("lookback_days", {"15m": 60, "1h": 180, "1d": 500, "1w": 1800}))
    grouped_evals: Dict[str, Tuple[List[RuleEval], List[RuleEval], List[RuleEval]]] = {}
    chart_targets: Set[str] = set()
    eval_lookup: Dict[str, Dict[str, RuleEval]] = {}
    all_evals_flat: List[RuleEval] = []
    new_breakouts_for_alert: List[RuleEval] = []
    new_fno_watchlist_for_alert: List[RuleEval] = []
    evaluated_symbols_set: Set[str] = set()
    rs_by_tf: Dict[str, Dict[str, float]] = {}

    for tf in tf_list:
        evals = results_by_tf.get(tf, [])
        for ev in evals:
            # H-24: Do not promote a forming signal to confirmed purely from wall clock;
            # keep ev.is_forming / ev.confirmed tied to the fetched, validated bar state.
            eval_lookup.setdefault(ev.symbol, {})[tf] = ev
            evaluated_symbols_set.add(ev.symbol)
        all_evals_flat.extend(evals)

        breakouts = [e for e in evals if e.passed_required]
        breakouts.sort(
            key=lambda e: (not e.is_tight_coil, -e.quality_score, -e.pct_change, e.symbol)
        )
        for bk in breakouts:
            if (tf, bk.symbol, str(bk.timestamp)) not in prev_summary_keys:
                new_breakouts_for_alert.append(bk)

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
        for wl in watchlist:
            if "F&O" in str(universe_tags.get(wl.symbol, "")) and (tf, wl.symbol) not in prev_watchlist_keys:
                new_fno_watchlist_for_alert.append(wl)

        near_misses = [e for e in evals if not e.passed_required and not e.is_coiling_watchlist]
        near_misses.sort(key=lambda e: (len(e.failed_rules), -e.quality_score, e.symbol))
        near_misses = near_misses[:near_miss_limit]

        grouped_evals[tf] = (breakouts, watchlist, near_misses)
        tf_syms = [e.symbol for e in (breakouts + watchlist + near_misses)]
        chart_targets.update(tf_syms)
        rs_by_tf[tf] = _compute_nifty_rs_for_tf(provider, tf_syms, tf, int(lookback_map.get(tf, 180)))

    sector_map = _resolve_sectors(sorted(chart_targets), cache_dir, provider)
    high_52w_map = _resolve_high52w_map(provider, sorted(chart_targets), lookback_days=int(lookback_map.get("1d", 365)))
    earnings_map = _resolve_earnings_map(sorted(chart_targets), cache_dir, provider, now.date())

    lower_bk_map: Dict[str, List[RuleEval]] = {}
    for ltf in ("15m", "1h"):
        for ev_l in grouped_evals.get(ltf, ([], [], []))[0]:
            lower_bk_map.setdefault(ev_l.symbol, []).append(ev_l)
    early_entry_map: Dict[str, List[str]] = {}
    early_entries: List[Dict[str, Any]] = []
    for ev_w in grouped_evals.get("1d", ([], [], []))[1]:
        hits = lower_bk_map.get(ev_w.symbol, [])
        if not hits:
            continue
        tfs_hit = [h.timeframe for h in hits]
        early_entry_map[ev_w.symbol] = tfs_hit
        lead = hits[0]
        h52 = high_52w_map.get(ev_w.symbol)
        early_entries.append(
            {
                "symbol": ev_w.symbol,
                "universe": universe_tags.get(ev_w.symbol, "NSE"),
                "sector": sector_map.get(ev_w.symbol, "Other"),
                "trigger_tf": lead.timeframe,
                "trigger_tfs": tfs_hit,
                "close": round(float(lead.close), 2),
                "trigger_level": round(float(lead.breakout_level), 2),
                "coil_1d_trigger": round(float(ev_w.breakout_level), 2),
                "dist_1d_pct": round(float(ev_w.dist_to_breakout_pct), 2),
                "readiness_1d": int(ev_w.readiness_score),
                "is_tight_1d": bool(ev_w.is_tight_coil),
                "pct_from_52w_high": round((float(ev_w.close) / h52 - 1.0) * 100.0, 2) if (h52 and h52 > 0) else None,
                "earnings_days": (earnings_map.get(ev_w.symbol) or {}).get("days"),
            }
        )

    tf_summary: Dict[str, Any] = {}
    sector_counter: Dict[str, int] = {}
    for tf in tf_list:
        breakouts, watchlist, near_misses = grouped_evals[tf]
        cmap = confluence_by_tf[tf]
        rs_map = rs_by_tf.get(tf, {})
        b_rows = []
        for e in breakouts:
            bd = eval_to_dict(
                e, universe_tags.get(e.symbol, "NSE"), cmap, now_dt=now, cfg=cfg,
                rs_map=rs_map, sector_map=sector_map, high_52w_map=high_52w_map,
                earnings_map=earnings_map, early_entry_map=early_entry_map,
                include_rule_details=False, compact_summary=True,
            )
            if e.symbol in prev_watchlist_tfs_by_sym:
                bd["from_coil"] = True
                bd["from_coil_tfs"] = prev_watchlist_tfs_by_sym[e.symbol]
            b_rows.append(bd)
        w_rows = [
            eval_to_dict(
                e, universe_tags.get(e.symbol, "NSE"), cmap, now_dt=now, cfg=cfg,
                rs_map=rs_map, sector_map=sector_map, high_52w_map=high_52w_map,
                earnings_map=earnings_map, early_entry_map=early_entry_map,
                include_rule_details=False, compact_summary=True,
            )
            for e in watchlist
        ]
        n_rows = [
            eval_to_dict(
                e, universe_tags.get(e.symbol, "NSE"), cmap, now_dt=now, cfg=cfg,
                rs_map=rs_map, sector_map=sector_map, high_52w_map=high_52w_map,
                earnings_map=earnings_map, early_entry_map=early_entry_map,
                include_rule_details=False, compact_summary=True,
            )
            for e in near_misses
        ]

        if tf == "1d" or len(tf_list) == 1:
            for row in b_rows + w_rows:
                sec = str(row.get("sector") or "Other")
                sector_counter[sec] = sector_counter.get(sec, 0) + 1

        tf_summary[tf] = {
            "evaluated": len(results_by_tf.get(tf, [])),
            "breakout_count": len(b_rows),
            "watchlist_count": len(w_rows),
            "tight_watchlist_count": sum(1 for r in w_rows if r["is_tight_coil"]),
            "near_miss_count": len(n_rows),
            "breakouts": b_rows,
            "watchlist": w_rows,
            "near_misses": n_rows,
        }

    # Append new signals & reconcile forming statuses cleanly in signals_log.csv
    signals_csv = root / str(cfg.get("signals_log_csv", "signals_log.csv"))
    existing_log_keys: Set[Tuple[str, str, str]] = set()
    signal_ctx = _load_signal_market_context(output_dir / "sector")
    append_signals_log(
        signals_csv,
        evals=all_evals_flat,
        recorded_keys=existing_log_keys,
        scan_ts=now,
        cfg=cfg,
        all_evals=all_evals_flat,
        market_context=signal_ctx,
    )

    if prev_summary_keys and new_breakouts_for_alert:
        import html as _html
        tf_icons = {"1W": "📅", "1D": "📈", "1H": "⏱", "15M": "⚡"}
        tf_order = ["1W", "1D", "1H", "15M"]
        capped = new_breakouts_for_alert[:12]
        grouped_bk: Dict[str, List[Any]] = {}
        for bk in capped:
            grouped_bk.setdefault(bk.timeframe.upper(), []).append(bk)

        stamp_ist = now.strftime("%d %b · %H:%M IST")
        alert_lines = [
            "🚨 <b>Tight-Coil NSE Breakout Alert</b> (@tradematricx)",
            f"🕒 {stamp_ist} · <b>{len(capped)}</b> Setup{'s' if len(capped) != 1 else ''} (Delayed)",
        ]
        mkt_ctx = _load_telegram_market_context(output_dir, html_mode=True)
        if mkt_ctx:
            alert_lines.append(mkt_ctx)
        for tf_key in [t for t in tf_order if t in grouped_bk] + [t for t in grouped_bk if t not in tf_order]:
            items = grouped_bk[tf_key]
            alert_lines.append("")
            alert_lines.append(f"{tf_icons.get(tf_key, '📌')} <b>{tf_key} TIMEFRAME ({len(items)})</b>")
            for bk in items:
                coil_tag = "TIGHT" if bk.is_tight_coil else "WIDE"
                st_icon = "🟡" if bk.is_forming else "✅"
                st_txt = "FORMING" if bk.is_forming else "CONFIRMED"
                risk_ps = max(0.0, float(bk.close) - float(bk.coil_low))
                t2r = float(bk.close) + 2.0 * risk_ps
                rvol_val = float(bk.rvol_ratio if bk.rvol_ratio is not None else bk.vol_ratio)
                vol_icon = "🔥" if rvol_val >= 1.5 else "📊"
                sym_esc = _html.escape(str(bk.symbol))
                sym_link = f'<a href="https://trade-matrix.pages.dev/?sym={sym_esc}&amp;tf={_html.escape(tf_key.lower())}"><b>{sym_esc}</b></a>'
                sec_raw = sector_map.get(bk.symbol, "") if isinstance(sector_map, dict) else ""
                if isinstance(sec_raw, dict):
                    sec_raw = sec_raw.get("sector") or ""
                sec_txt = _html.escape(str(sec_raw or "").strip())
                conf_raw = (confluence_by_tf.get((bk.symbol, bk.timeframe)) if isinstance(confluence_by_tf, dict) else "") or ""
                coil_src = prev_watchlist_tfs_by_sym.get(bk.symbol) or []
                coil_src_txt = f"🎯 From Coil ({'/'.join(t.upper() for t in coil_src)})" if coil_src else ""
                meta_bits = [b for b in [sec_txt if sec_txt and sec_txt != "Other" else "", f"{getattr(bk, 'readiness_score', 0)}/4", conf_raw if conf_raw and conf_raw != "-" else "", coil_src_txt] if b]
                meta_str = f" <i>({' · '.join(meta_bits)})</i>" if meta_bits else ""
                alert_lines.append(
                    f"{st_icon} {sym_link}{meta_str}\n"
                    f"   <code>{coil_tag}</code> · {st_txt} · {vol_icon} Vol {rvol_val:.2f}x\n"
                    f"   CMP <code>₹{bk.close:,.2f}</code> | BO <code>₹{bk.breakout_level:,.2f}</code> | SL <code>₹{bk.coil_low:,.2f}</code>\n"
                    f"   Risk <b>{bk.risk_pct:.2f}%</b> | 🎯 2R <b>₹{t2r:,.2f}</b>"
                )
        alert_lines.append("")
        alert_lines.append("━━━━━━━━━━━━━━")
        alert_lines.append('🔎 <a href="https://trade-matrix.pages.dev/">Open Live Screener</a>')
        alert_lines.append("⚠️ <i>Educational only · Not investment advice</i>")
        _dispatch_telegram("\n".join(alert_lines), kind="breakout", status_path=(output_dir / "telegram_status.json"), parse_mode="HTML")
        tg_sent_in_run = True

    if (prev_summary_keys or prev_watchlist_keys) and new_fno_watchlist_for_alert:
        import html as _html
        tf_icons = {"1W": "📅", "1D": "📈", "1H": "⏱", "15M": "⚡"}
        tf_order = ["1W", "1D", "1H", "15M"]
        sorted_wl = sorted(
            new_fno_watchlist_for_alert,
            key=lambda e: (not (e.dist_to_breakout_pct <= 0.5), not e.is_tight_coil, -e.readiness_score, e.dist_to_breakout_pct, e.symbol),
        )
        capped_wl = sorted_wl[:16]
        grouped_wl: Dict[str, List[Any]] = {}
        for wl in capped_wl:
            grouped_wl.setdefault(wl.timeframe.upper(), []).append(wl)

        stamp_ist = now.strftime("%d %b · %H:%M IST")
        wl_lines = [
            "🌀 <b>F&amp;O Coiling Watchlist Alert</b> (@tradematricx)",
            f"🕒 {stamp_ist} · <b>{len(capped_wl)}</b> New F&amp;O Setup{'s' if len(capped_wl) != 1 else ''} Near Trigger",
        ]
        mkt_ctx = _load_telegram_market_context(output_dir, html_mode=True)
        if mkt_ctx:
            wl_lines.append(mkt_ctx)
        for tf_key in [t for t in tf_order if t in grouped_wl] + [t for t in grouped_wl if t not in tf_order]:
            items = grouped_wl[tf_key]
            wl_lines.append("")
            wl_lines.append(f"{tf_icons.get(tf_key, '📌')} <b>{tf_key} COILING WATCHLIST ({len(items)})</b>")
            for wl in items:
                coil_tag = "TIGHT" if wl.is_tight_coil else "WIDE"
                rvol_val = float(wl.rvol_ratio if wl.rvol_ratio is not None else wl.vol_ratio)
                sym_esc = _html.escape(str(wl.symbol))
                sym_link = f'<a href="https://trade-matrix.pages.dev/?sym={sym_esc}&amp;tf={_html.escape(tf_key.lower())}"><b>{sym_esc}</b></a>'
                sec_raw = sector_map.get(wl.symbol, "") if isinstance(sector_map, dict) else ""
                if isinstance(sec_raw, dict):
                    sec_raw = sec_raw.get("sector") or ""
                sec_txt = _html.escape(str(sec_raw or "").strip())
                conf_raw = (confluence_by_tf.get((wl.symbol, wl.timeframe)) if isinstance(confluence_by_tf, dict) else "") or ""
                meta_bits = [b for b in [sec_txt if sec_txt and sec_txt != "Other" else "", f"{getattr(wl, 'readiness_score', 0)}/4", conf_raw if conf_raw and conf_raw != "-" else ""] if b]
                meta_str = f" <i>({' · '.join(meta_bits)})</i>" if meta_bits else ""
                is_imm = float(wl.dist_to_breakout_pct) <= 0.5
                wl_icon = "🔥 <b>[IMMINENT]</b>" if is_imm else "🎯"
                wl_lines.append(
                    f"{wl_icon} {sym_link}{meta_str}\n"
                    f"   <code>{coil_tag}</code> · Dist <b>{wl.dist_to_breakout_pct:.2f}%</b> · Vol {rvol_val:.2f}x\n"
                    f"   CMP <code>₹{wl.close:,.2f}</code> | Trigger <code>₹{wl.breakout_level:,.2f}</code> | SL <code>₹{wl.coil_low:,.2f}</code>"
                )
        wl_lines.append("")
        omitted_wl = len(sorted_wl) - len(capped_wl)
        if omitted_wl > 0:
            # M-27: Explicitly note overflow setups omitted from the Telegram alert cap
            wl_lines.append(f"<i>+{omitted_wl} more setup{'s' if omitted_wl != 1 else ''} on the web screener.</i>")
        wl_lines.append("━━━━━━━━━━━━━━")
        wl_lines.append('🔎 <a href="https://trade-matrix.pages.dev/">Open Live Screener</a>')
        wl_lines.append("⚠️ <i>Educational only · Not investment advice</i>")
        _dispatch_telegram("\n".join(wl_lines), kind="watchlist", status_path=(output_dir / "telegram_status.json"), parse_mode="HTML")
        tg_sent_in_run = True

    today_iso = now.strftime("%Y-%m-%d")
    daily_summary_date = prev_daily_summary_date
    if (
        prev_summary_keys
        and prev_daily_summary_date != today_iso
        and now.weekday() < 5
        and now.time() >= dt.time(15, 30)
        and not is_holiday
        and "1d" in grouped_evals
    ):
        import html as _html
        b1d, w1d, _ = grouped_evals["1d"]
        wrap_lines = [
            f"📊 <b>Tight-Coil Daily Close Wrap</b> ({today_iso})",
            "🏷 @tradematricx · EOD Summary",
        ]
        mkt_wrap_ctx = _load_telegram_market_context(output_dir, html_mode=True)
        if mkt_wrap_ctx:
            wrap_lines.append(mkt_wrap_ctx)
        try:
            fd_path = output_dir / "fii_dii.json"
            if fd_path.exists():
                fd_doc = json.loads(fd_path.read_text(encoding="utf-8"))
                lc = fd_doc.get("latest_cash") or {}
                fii_n = (lc.get("fii") or {}).get("net")
                dii_n = (lc.get("dii") or {}).get("net")
                fii_lp = ((((fd_doc.get("latest_oi") or {}).get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct"))
                vix_d = fd_doc.get("india_vix") or {}
                parts_txt = []
                if fii_n is not None and dii_n is not None:
                    parts_txt.append(f"FII <b>{float(fii_n):+,.0f} Cr</b> | DII <b>{float(dii_n):+,.0f} Cr</b>")
                if fii_lp is not None:
                    parts_txt.append(f"FII Fut <b>{float(fii_lp):.1f}%</b> Long")
                if vix_d.get("last") is not None:
                    parts_txt.append(f"VIX <b>{float(vix_d['last']):.2f}</b> ({_html.escape(str(vix_d.get('regime') or ''))})")
                if parts_txt:
                    wrap_lines.append("🏦 " + " · ".join(parts_txt))
        except Exception:
            pass
        if b1d:
            wrap_lines.append("")
            wrap_lines.append(
                "🔥 <b>1D Breakouts:</b> "
                + ", ".join(f'<a href="https://trade-matrix.pages.dev/?sym={_html.escape(e.symbol)}"><b>{_html.escape(e.symbol)}</b></a> (₹{e.close:,.1f})' for e in b1d[:8])
            )
        top_w = [e for e in w1d if e.is_tight_coil][:6]
        if top_w:
            wrap_lines.append("")
            wrap_lines.append(
                "🎯 <b>Top Tight Coils for Tomorrow:</b>\n"
                + "\n".join(f'• <a href="https://trade-matrix.pages.dev/?sym={_html.escape(e.symbol)}"><b>{_html.escape(e.symbol)}</b></a> — {e.readiness_score}/4 · Dist {e.dist_to_breakout_pct:.2f}%' for e in top_w)
            )
        wrap_lines.append("")
        wrap_lines.append('🔎 <a href="https://trade-matrix.pages.dev/">Open Screener</a> · ⚠️ <i>Educational only</i>')
        _dispatch_telegram("\n".join(wrap_lines), kind="close_wrap", status_path=(output_dir / "telegram_status.json"), parse_mode="HTML")
        tg_sent_in_run = True
        daily_summary_date = today_iso

    if not locals().get("tg_sent_in_run"):
        refresh_status_without_send(output_dir / "telegram_status.json")

    signals_tail = _read_recent_signals(signals_csv)
    if snapshot_only:
        signal_outcomes = {"summary": {}, "forward_trades": []}
        exported_charts = 0
    else:
        signal_outcomes = compute_signal_outcomes(signals_csv, signals_tail, provider, lookback_map, cfg=cfg)
        for row in signals_tail:
            s_sym = str(row.get("symbol") or "").strip().upper()
            if s_sym:
                chart_targets.add(s_sym)
        for ft_row in signal_outcomes.get("forward_trades") or []:
            f_sym = str(ft_row.get("symbol") or "").strip().upper()
            if f_sym:
                chart_targets.add(f_sym)

        swing_only_targets: Set[str] = set()
        for setup_fn in ("setups-daily.json", "setups-weekly.json"):
            sp = output_dir / "sector" / setup_fn
            if sp.exists():
                try:
                    sd = json.loads(sp.read_text(encoding="utf-8"))
                    for sym_k in (sd.get("by_symbol") or {}).keys():
                        sk = str(sym_k).strip().upper()
                        if sk and sk not in chart_targets:
                            swing_only_targets.add(sk)
                except Exception:
                    pass
        # Include all Top 7 sector leaders & sub-sector stocks so clicking them shows full OHLC candles
        sec_p = output_dir / "sector" / "sectors.json"
        if sec_p.exists():
            try:
                sec_d = json.loads(sec_p.read_text(encoding="utf-8"))
                for s_obj in (sec_d.get("top_sectors") or []):
                    for st in (s_obj.get("stocks") or []):
                        sk = str((st or {}).get("sym") or "").strip().upper()
                        if sk and sk not in chart_targets:
                            swing_only_targets.add(sk)
            except Exception:
                pass
        sub_p = output_dir / "sector" / "subsectors.json"
        if sub_p.exists():
            try:
                sub_d = json.loads(sub_p.read_text(encoding="utf-8"))
                for s_obj in (sub_d.get("sectors") or []):
                    for part in (s_obj.get("parts") or []):
                        for st in (part.get("stocks") or []):
                            sk = str((st or {}).get("sym") or "").strip().upper()
                            if sk and sk not in chart_targets:
                                swing_only_targets.add(sk)
            except Exception:
                pass
        res_p = output_dir / "results_today.json"
        if res_p.exists():
            try:
                res_d = json.loads(res_p.read_text(encoding="utf-8"))
                for r_obj in (res_d.get("rows") or []):
                    sk = str((r_obj or {}).get("symbol") or "").strip().upper()
                    if sk and sk not in chart_targets:
                        swing_only_targets.add(sk)
            except Exception:
                pass
        # Always keep chart JSONs for all F&O symbols so clicking any F&O stock never 404s
        fno_list_path = output_dir / "lists" / "fno_symbols.txt"
        if fno_list_path.exists():
            try:
                for line in fno_list_path.read_text(encoding="utf-8").splitlines():
                    fsym = line.strip().upper()
                    if fsym and not fsym.startswith("#") and fsym not in chart_targets:
                        swing_only_targets.add(fsym)
            except Exception:
                pass
        chart_targets.update(swing_only_targets)

        # Prune old chart JSONs so repo stays small over repeated daily CI commits
        wanted_files = {f"{_safe_filename(sym)}.json" for sym in chart_targets}
        for existing in charts_dir.glob("*.json"):
            if existing.name not in wanted_files:
                try:
                    existing.unlink()
                except OSError:
                    pass

        exported_charts = 0
        for sym in sorted(chart_targets):
            bars_for_sym: Dict[str, pd.DataFrame] = {}
            sym_tfs = [tf for tf in tf_list if tf in ("1d", "1w")] if sym in swing_only_targets else tf_list
            if not sym_tfs:
                sym_tfs = tf_list
            for tf in sym_tfs:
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
                rs_by_tf=rs_by_tf,
                sector_map=sector_map,
                high_52w_map=high_52w_map,
                earnings_map=earnings_map,
                early_entry_map=early_entry_map,
            )
            chart_path = charts_dir / f"{_safe_filename(sym)}.json"
            _safe_write_text(chart_path, _json_dumps_strict(chart_payload, separators=(",", ":")))
            exported_charts += 1
        try:
            import companion_signals as _cs
            _cs.generate_from_data_dir(output_dir)
        except Exception as _cs_exc:
            print(f"[WARN] Companion signals export skipped: {_cs_exc}")

    sector_counts = [
        {"sector": sec, "count": cnt}
        for sec, cnt in sorted(sector_counter.items(), key=lambda x: (-x[1], x[0]))
        if sec != "Other"
    ]
    skipped_sym_set: Set[str] = set(no_data_symbols)
    for err_key in invalid_symbols:
        skipped_sym_set.add(err_key.split(":", 1)[0])
    for syms_list in skipped_short.values():
        for s in syms_list:
            if s not in evaluated_symbols_set:
                skipped_sym_set.add(s)
    skipped_symbols = sorted(skipped_sym_set - evaluated_symbols_set)

    total_elapsed_s = time.monotonic() - t0
    export_elapsed_s = max(0.0, total_elapsed_s - elapsed_s)
    eval_cnt = len(evaluated_symbols_set)
    skip_cnt = len(skipped_symbols)
    total_uni = eval_cnt + skip_cnt
    # Status reflects actual scan coverage as well as duration (H-25)
    if eval_cnt == 0:
        scan_status = "failed"
    elif total_uni > 0 and (skip_cnt / total_uni) > 0.25:
        scan_status = "degraded"
    elif total_elapsed_s > 720.0:
        scan_status = "slow"
    else:
        scan_status = "ok"
    prev_last_ok = ""
    if summary_path.exists():
        try:
            prev_last_ok = str(json.loads(summary_path.read_text(encoding="utf-8")).get("last_ok") or "")
        except Exception:
            prev_last_ok = ""
    last_ok = generated_at_utc if scan_status == "ok" else (prev_last_ok or generated_at_utc)

    summary_payload: Dict[str, Any] = {
        "generated_at_ist": generated_at,
        "generated_at_utc": generated_at_utc,
        "generated_iso": generated_iso,
        "scan_status": scan_status,
        "last_ok": last_ok,
        "stage_timings": {
            "scan_s": round(elapsed_s, 2),
            "export_s": round(export_elapsed_s, 2),
            "total_s": round(total_elapsed_s, 2),
        },
        "daily_summary_date": daily_summary_date,
        "is_holiday": is_holiday,
        "timeframes": tf_list,
        "universe_counts": universe_counts,
        "evaluated_count": len(evaluated_symbols_set),
        "skipped_count": len(skipped_symbols),
        "skipped_symbols": skipped_symbols,
        "sector_counts": sector_counts,
        "early_entries": early_entries,
        "market_regime": _compute_market_regime(provider),
        "signal_outcomes": signal_outcomes,
        "rules": build_rules_metadata(cfg),
        "results": tf_summary,
        "recent_signals": signals_tail,
    }
    if snapshot_only:
        write_snapshot_files(
            output_dir=output_dir,
            summary_payload=summary_payload,
            tier_name=(tier or "tier_1b"),
            cfg=snap_cfg,
        )
    else:
        _safe_write_text(summary_path, _json_dumps_strict(summary_payload, separators=(",", ":")))

    step_summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if step_summary_path:
        try:
            with open(step_summary_path, "a", encoding="utf-8") as sf:
                sf.write(
                    "\n### Tight-Coil Export Timings\n"
                    f"- **Scan status**: `{scan_status}` (last_ok: `{last_ok}`)\n"
                    f"- **Provider + Scan**: `{elapsed_s:.2f}s`\n"
                    f"- **Chart + JSON Export**: `{export_elapsed_s:.2f}s`\n"
                    f"- **Total Exporter**: `{total_elapsed_s:.2f}s`\n"
                )
        except Exception:
            pass

    if include_sector:
        try:
            from sector_export import refresh_sector_data

            sec_res = refresh_sector_data(output_dir / "sector", cache_dir=(root / "cache" / "sector"))
            log.info("Refreshed sector JSONs: updated=%s", sec_res.get("updated"))
        except Exception as exc:
            log.warning("Sector data refresh skipped (%s); kept existing seeded files", exc)

    log.info(
        "Exported summary.json + %d chart files to %s in %.2fs",
        exported_charts,
        output_dir,
        elapsed_s,
    )
    return summary_payload


_DROP_SUMMARY_KEYS = {
    "rule_details", "ext_ema21_pct", "strong_close_ratio", "vol_ratio",
    "coil_vol_ratio", "is_fresh", "quality_score", "is_new", "bonuses", "coil_tag",
}


def trim_summary_payload(summary_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Strip unused per-row fields from summary.json (keep failed_rules & rule_details on chart JSONs)."""
    results = summary_payload.get("results") or {}
    for tf_obj in results.values():
        if not isinstance(tf_obj, dict):
            continue
        for list_key in ("breakouts", "watchlist", "near_misses"):
            rows = tf_obj.get(list_key) or []
            for r in rows:
                if isinstance(r, dict):
                    for k in _DROP_SUMMARY_KEYS:
                        r.pop(k, None)
                    if r.get("earnings_days") is None:
                        r.pop("earnings_days", None)
                        r.pop("earnings_date", None)
                    if isinstance(r.get("early_entry_tfs"), list) and not r["early_entry_tfs"]:
                        r.pop("early_entry_tfs", None)
    return summary_payload


def trim_chart_payload(payload: Dict[str, Any], max_bars: int = DEFAULT_CHART_BARS) -> Dict[str, Any]:
    """Convert an existing chart JSON payload into compact c2 columnar bars + rounded prices."""
    tfs = payload.get("timeframes") or {}
    for tf, tf_obj in list(tfs.items()):
        if not isinstance(tf_obj, dict):
            continue
        if isinstance(tf_obj.get("bars"), list):
            tf_obj["bars"] = tf_obj["bars"][-max_bars:]
        else:
            candles = (tf_obj.get("candles") or [])[-max_bars:]
            e9_map = {p["time"]: p["value"] for p in (tf_obj.get("ema9") or []) if "time" in p}
            e21_map = {p["time"]: p["value"] for p in (tf_obj.get("ema21") or []) if "time" in p}
            e50_map = {p["time"]: p["value"] for p in (tf_obj.get("ema50") or []) if "time" in p}
            e200_map = {p["time"]: p["value"] for p in (tf_obj.get("ema200") or []) if "time" in p}
            r14_map = {p["time"]: p["value"] for p in (tf_obj.get("rsi14") or []) if "time" in p}
            bars = []
            for c in candles:
                t = c.get("time")
                bars.append([
                    t,
                    _round_tick(c.get("open")),
                    _round_tick(c.get("high")),
                    _round_tick(c.get("low")),
                    _round_tick(c.get("close")),
                    int(c.get("volume") or 0),
                    _safe_float(e9_map.get(t), 2),
                    _safe_float(e21_map.get(t), 2),
                    _safe_float(e50_map.get(t), 2),
                    _safe_float(e200_map.get(t), 2),
                    _safe_float(r14_map.get(t), 1),
                ])
            for old_k in ("candles", "ema9", "ema21", "ema50", "ema200", "rsi14"):
                tf_obj.pop(old_k, None)
            tf_obj["fmt"] = "c2"
            tf_obj["bars"] = bars
        ev = tf_obj.get("eval")
        if isinstance(ev, dict):
            for k in _DROP_SUMMARY_KEYS - {"rule_details"}:
                ev.pop(k, None)
            if ev.get("earnings_days") is None:
                ev.pop("earnings_days", None)
                ev.pop("earnings_date", None)
            if isinstance(ev.get("early_entry_tfs"), list) and not ev["early_entry_tfs"]:
                ev.pop("early_entry_tfs", None)
        if tf_obj.get("coil_box") is None:
            tf_obj.pop("coil_box", None)
        if tf_obj.get("wedge") is None:
            tf_obj.pop("wedge", None)
    return payload


def trim_existing_site_exports(output_dir: Path, max_bars: int = DEFAULT_CHART_BARS) -> Dict[str, Any]:
    """Migrate existing docs/data/charts/*.json and summary.json in place to compact schema."""
    sum_path = output_dir / "summary.json"
    if sum_path.exists():
        sd = json.loads(sum_path.read_text(encoding="utf-8"))
        trim_summary_payload(sd)
        _safe_write_text(sum_path, _json_dumps_strict(sd, separators=(",", ":")))
    charts_dir = output_dir / "charts"
    count = 0
    if charts_dir.exists():
        for cp in charts_dir.glob("*.json"):
            cd = json.loads(cp.read_text(encoding="utf-8"))
            trim_chart_payload(cd, max_bars=max_bars)
            _safe_write_text(cp, _json_dumps_strict(cd, separators=(",", ":")))
            count += 1
    return {"trimmed_charts": count, "max_bars": max_bars}


def _load_telegram_market_context(output_dir: Path, html_mode: bool = False) -> str:
    """Return a compact MM score + Top 3 Sectors line for Telegram alerts, or '' if unavailable."""
    import html as _html
    sec_dir = Path(output_dir) / "sector"
    parts: List[str] = []
    try:
        mm_path = sec_dir / "market_momentum.json"
        if mm_path.exists():
            mm_doc = json.loads(mm_path.read_text(encoding="utf-8"))
            hist = mm_doc.get("history") or []
            use_pct = str(mm_doc.get("active_metric") or "") == "mm_up_pct"
            mm_val = mm_doc.get("mm_up_pct") if use_pct else mm_doc.get("mm_today")
            if mm_val is None:
                mm_val = mm_doc.get("mm_today")
            if mm_val is None and isinstance(mm_doc.get("today"), dict):
                mm_val = mm_doc["today"].get("mm_up_pct" if use_pct else "mm")
            if mm_val is None and hist and isinstance(hist[-1], dict):
                mm_val = hist[-1].get("mm_up_pct" if use_pct else "mm")
            if mm_val is not None:
                v = float(mm_val)
                z_name = mm_doc.get("zone")
                z_act = mm_doc.get("zone_action")
                if z_name and z_act:
                    regime = f"{z_name} · {z_act}"
                elif z_name:
                    regime = str(z_name)
                else:
                    from sector_export import classify_mm_zone
                    z_info = classify_mm_zone(v)
                    regime = f"{z_info['zone']} · {z_info['zone_action']}"
                lbl = f"MM% {v:.2f}%" if use_pct and mm_doc.get("mm_up_pct") is not None else f"MM {v:.2f}"
                parts.append(f"{lbl.replace(' ', ' <b>', 1)}</b> ({regime})" if html_mode else f"{lbl} ({regime})")
    except Exception:
        pass
    try:
        ldr_path = sec_dir / "leaders.json"
        if ldr_path.exists():
            ldr_doc = json.loads(ldr_path.read_text(encoding="utf-8"))
            inds = (ldr_doc.get("groups") or {}).get("industries") or []
            top3 = [str(r.get("name")) for r in inds if r.get("name")][:3]
            if top3:
                joined = ", ".join(_html.escape(x) for x in top3) if html_mode else ", ".join(top3)
                parts.append(f"Top: {joined}")
    except Exception:
        pass
    if not parts:
        return ""
    prefix = "🧭 <b>Market</b>: " if html_mode else "🧭 Market: "
    return prefix + " | ".join(parts)


def build_premarket_digest(output_dir: Path) -> str:
    """Build 08:55 IST pre-market Telegram watchlist digest from clusters, leaders & 1D coils."""
    sec_dir = Path(output_dir) / "sector"
    clusters = {}
    leaders = {}
    summary = {}
    try:
        if (sec_dir / "clusters.json").exists():
            clusters = json.loads((sec_dir / "clusters.json").read_text(encoding="utf-8"))
        if (sec_dir / "leaders.json").exists():
            leaders = json.loads((sec_dir / "leaders.json").read_text(encoding="utf-8"))
        if (Path(output_dir) / "summary.json").exists():
            summary = json.loads((Path(output_dir) / "summary.json").read_text(encoding="utf-8"))
    except Exception:
        pass

    today_iso = now_ist().strftime("%Y-%m-%d")
    lines = [f"🌅 Tight-Coil Pre-Market Digest ({today_iso}) · @tradematricx"]
    mkt_ctx = _load_telegram_market_context(Path(output_dir), html_mode=False)
    if mkt_ctx:
        lines.append(mkt_ctx)
    try:
        fd_path = Path(output_dir) / "fii_dii.json"
        if fd_path.exists():
            fd_doc = json.loads(fd_path.read_text(encoding="utf-8"))
            lc = fd_doc.get("latest_cash") or {}
            fii_n = (lc.get("fii") or {}).get("net")
            dii_n = (lc.get("dii") or {}).get("net")
            fii_lp = ((((fd_doc.get("latest_oi") or {}).get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct"))
            vix_d = fd_doc.get("india_vix") or {}
            fd_bits = []
            if fii_n is not None and dii_n is not None:
                fd_bits.append(f"FII {float(fii_n):+,.0f} Cr | DII {float(dii_n):+,.0f} Cr")
            if fii_lp is not None:
                fd_bits.append(f"FII Fut {float(fii_lp):.1f}% Long")
            if vix_d.get("last") is not None:
                fd_bits.append(f"VIX {float(vix_d['last']):.2f} ({vix_d.get('regime') or ''})")
            if fd_bits:
                lines.append("🏦 " + " · ".join(fd_bits))
    except Exception:
        pass

    top5_hc = clusters.get("top5_industries") or []
    if top5_hc:
        lines.append("🏔️ Top 5 High Clusters: " + ", ".join(top5_hc[:5]))

    green4 = [
        r.get("name")
        for r in ((leaders.get("groups") or {}).get("industries") or [])
        if r.get("all_green") and r.get("count", 0) >= 3
    ][:5]
    if green4:
        lines.append("🟢 All-4-Green Leaders: " + ", ".join(green4))

    w1d = ((summary.get("results") or {}).get("1d") or {}).get("watchlist") or []
    near_coils = [
        r
        for r in w1d
        if r.get("is_tight_coil") and r.get("dist_to_breakout_pct") is not None and float(r["dist_to_breakout_pct"]) <= 2.5
    ][:6]
    if near_coils:
        lines.append(
            "🎯 1D Tight Coils near Trigger: "
            + ", ".join(f"{r['symbol']} ({float(r['dist_to_breakout_pct']):.1f}%)" for r in near_coils)
        )

    imm_fno: List[Dict[str, Any]] = []
    seen_imm: Set[str] = set()
    for tf_k in ("1d", "1h", "15m"):
        for r in ((summary.get("results") or {}).get(tf_k) or {}).get("watchlist") or []:
            if "F&O" not in str(r.get("universe") or ""):
                continue
            d_val = r.get("dist_to_breakout_pct")
            if d_val is None or float(d_val) > 0.5:
                continue
            sym_k = str(r.get("symbol") or "").upper()
            if sym_k and sym_k not in seen_imm:
                seen_imm.add(sym_k)
                imm_fno.append({
                    "symbol": sym_k,
                    "tf": tf_k.upper(),
                    "dist": float(d_val),
                    "trigger": float(r.get("breakout_level") or 0.0),
                })
    imm_fno.sort(key=lambda x: (x["dist"], x["symbol"]))
    if imm_fno:
        lines.append(
            "🔥 Imminent F&O Coils (<=0.5%): "
            + ", ".join(f"{x['symbol']} [{x['tf']}] ₹{x['trigger']:,.1f} ({x['dist']:.2f}%)" for x in imm_fno[:8])
        )
    lines.append("Live Screener: https://trade-matrix.pages.dev/")
    return "\n".join(lines)


def check_pipeline_heartbeat(
    output_dir: Path,
    max_age_minutes: int = 45,
    now_ist_dt: Optional[dt.datetime] = None,
    holidays_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Check summary.json freshness during NSE hours; alert private Telegram chat if overdue."""
    now = (now_ist_dt or now_ist()).astimezone(IST)
    today_ymd = now.strftime("%Y-%m-%d")
    hol_file = holidays_path or (Path(__file__).resolve().parent / "nse_holidays.json")
    holidays: Set[str] = set()
    if hol_file.exists():
        try:
            raw_h = json.loads(hol_file.read_text(encoding="utf-8"))
            if isinstance(raw_h, list):
                holidays = {str(x) for x in raw_h}
            elif isinstance(raw_h, dict):
                holidays = {str(x) for x in (raw_h.get("holidays") or [])}
        except Exception:
            pass

    if now.weekday() >= 5 or today_ymd in holidays:
        return {"ok": True, "market_open": False, "skipped_reason": "holiday_or_weekend", "alert_sent": False}
    if not (dt.time(9, 20) <= now.time() <= dt.time(15, 40)):
        return {"ok": True, "market_open": False, "skipped_reason": "outside_market_hours", "alert_sent": False}

    sum_path = Path(output_dir) / "summary.json"
    status_path = Path(output_dir) / "telegram_status.json"
    age_min: Optional[float] = None
    reason = ""
    if not sum_path.exists():
        reason = "summary.json missing"
    else:
        try:
            data = json.loads(sum_path.read_text(encoding="utf-8"))
            if str(data.get("scan_status") or "").lower() == "failed":
                reason = "last scan_status is failed"
            elif int(data.get("evaluated_count") or 0) <= 0:
                reason = "evaluated_count is 0 during market hours"
            utc_s = str(data.get("generated_at_utc") or "").strip()
            if utc_s:
                gen_raw = dt.datetime.fromisoformat(utc_s.replace("Z", "+00:00"))
                if gen_raw.tzinfo is None:
                    reason = "generated_at_utc is naive (missing timezone)"
                else:
                    gen_dt = gen_raw.astimezone(IST)
                    raw_age = (now - gen_dt).total_seconds() / 60.0
                    if raw_age < -1.0:
                        reason = f"generated_at_utc is in the future ({-raw_age:.1f}m ahead)"
                    else:
                        age_min = max(0.0, raw_age)
                        if not reason and age_min > max_age_minutes:
                            reason = f"last refresh {age_min:.0f}m ago (> {max_age_minutes}m)"
            elif not reason:
                reason = "generated_at_utc missing"
        except Exception as exc:
            reason = f"summary.json unreadable ({exc.__class__.__name__})"

    if not reason:
        return {"ok": True, "market_open": True, "age_minutes": round(age_min or 0.0, 1), "alert_sent": False}

    msg = (
        f"⚠️ TradeMatrix Pipeline Heartbeat Alert ({now.strftime('%H:%M IST')})\n"
        f"Reason: {reason}\n"
        f"Check GitHub Actions (update-site.yml) & Google Apps Script trigger."
    )
    sent = send_telegram_with_status(msg, kind="breakout", status_path=status_path, private_only=True)
    return {
        "ok": False,
        "market_open": True,
        "age_minutes": None if age_min is None else round(age_min, 1),
        "reason": reason,
        "alert_sent": sent,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Export static JSON data for Tight Coil GitHub Pages site")
    parser.add_argument("--output-dir", default="docs/data", help="Output folder (default: docs/data)")
    parser.add_argument("--timeframes", nargs="+", default=list(DEFAULT_TIMEFRAMES), help="Timeframes to scan")
    parser.add_argument("--include-all-nse", action="store_true", default=True, help="Include Liquid NSE equities (MCap > Rs 300 Cr, 30d turnover >= Rs 1 Cr; default: enabled)")
    parser.add_argument("--fno-ipo-only", action="store_true", help="Scan only NSE F&O + Young IPOs (~600 symbols) without full NSE EQ list")
    parser.add_argument("--symbols", default="", help="Comma-separated custom symbols to export")
    parser.add_argument("--closed-only", action="store_true", help="Evaluate only closed bars")
    parser.add_argument("--refresh-cache", action="store_true", help="Bypass OHLCV cache")
    parser.add_argument("--bars", type=int, default=DEFAULT_CHART_BARS, help="Bars per timeframe in chart JSON")
    parser.add_argument("--include-sector", action="store_true", help="Also refresh docs/data/sector/*.json from NSE public feeds")
    parser.add_argument("--sector-only", action="store_true", help="Only refresh sector JSONs without running OHLCV scan")
    parser.add_argument("--trim-existing", action="store_true", help="Compact existing summary.json and charts/*.json in output-dir")
    parser.add_argument("--premarket-digest", action="store_true", help="Send 08:55 IST pre-market Telegram digest and exit")
    parser.add_argument("--telegram-test", action="store_true", help="Send private Telegram test message and update telegram_status.json")
    parser.add_argument("--check-heartbeat", action="store_true", help="Check summary.json freshness during NSE hours and alert private chat if overdue")
    parser.add_argument("--max-age-minutes", type=int, default=45, help="Max allowed refresh age in minutes for --check-heartbeat (default: 45)")
    parser.add_argument("--tier", choices=["tier_1a", "tier_1b", "tier_2"], default=None, help="Configured scan tier from snapshot_config.json")
    parser.add_argument("--snapshot-only", action="store_true", help="Write only small snapshot_summary.json and snapshot_priority.json (skip charts & signal outcomes)")
    parser.add_argument("--two-pass-15m", action="store_true", help="Fetch 15m only for symbols in 1w/1d/1h watchlist or breakouts")
    parser.add_argument("--publish-r2", action="store_true", help="Publish snapshot files to Cloudflare R2 when PUBLIC_DELAYED_ENABLED is true")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    if args.telegram_test:
        res = send_private_test_message(Path(args.output_dir) / "telegram_status.json")
        log.info("Telegram private test finished (sent=%s, error=%s)", res.get("sent"), res.get("last_error_code"))
        return 0
    if args.check_heartbeat:
        hb = check_pipeline_heartbeat(Path(args.output_dir), max_age_minutes=args.max_age_minutes)
        log.info("Pipeline heartbeat check: %s", hb)
        return 0 if hb.get("ok") else 1
    if args.premarket_digest:
        msg = build_premarket_digest(Path(args.output_dir))
        sent = send_telegram_with_status(msg, kind="digest", status_path=Path(args.output_dir) / "telegram_status.json")
        log.info("Pre-market digest prepared (telegram_sent=%s):\n%s", sent, msg)
        return 0
    if args.trim_existing:
        res = trim_existing_site_exports(Path(args.output_dir), max_bars=args.bars)
        log.info("Trimmed existing exports: %s", res)
        return 0
    if args.sector_only:
        from sector_export import refresh_sector_data

        res = refresh_sector_data(Path(args.output_dir) / "sector", cache_dir=Path("cache/sector"))
        log.info("Sector-only refresh complete: %s", res)
        return 0

    explicit = [s.strip() for s in args.symbols.split(",") if s.strip()] if args.symbols else None
    run_export(
        output_dir=Path(args.output_dir),
        timeframes=args.timeframes,
        include_all_nse=(False if args.fno_ipo_only else bool(args.include_all_nse)),
        explicit_symbols=explicit,
        closed_only=args.closed_only,
        refresh_cache=args.refresh_cache,
        bars_to_show=args.bars,
        include_sector=args.include_sector,
        snapshot_only=bool(args.snapshot_only),
        tier=args.tier,
        two_pass_15m=bool(args.two_pass_15m or args.snapshot_only),
    )
    if args.publish_r2:
        snap_cfg = load_snapshot_config()
        pub_res = publish_snapshots_to_r2(Path(args.output_dir), cfg=snap_cfg)
        log.info("Snapshot R2 publish result: %s", pub_res)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
