#!/usr/bin/env python3
"""
Task H: Research-only Track-Record Expectancy Analysis.

Reads docs/data/summary.json, signals_log.csv, and docs/data/sector/{rs,sectors}.json,
breaks outcomes down by timeframe, market regime, RS-rating bucket, and industry rank,
and reports R-multiple expectancy with sample-size caveats and walk-forward split.
Does NOT alter any scanner rules or CONFIG.
"""
from __future__ import annotations

import csv
import json
import statistics
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


def trade_r_multiple(tr: Dict[str, Any], round_trip_cost_pct: float = 0.0) -> Optional[float]:
    """Compute realized R-multiple for a completed/tracked forward trade."""
    status = str(tr.get("outcome") or tr.get("hit_status") or "")
    risk_pct = tr.get("risk_pct")
    if risk_pct is None or float(risk_pct) <= 0:
        return None
    r_pct = float(risk_pct)
    cost_r = float(round_trip_cost_pct) / r_pct

    if status == "TARGET HIT":
        return 2.0 - cost_r
    if status == "SL HIT":
        return -1.0 - cost_r
    if status == "CLOSED 7D" and tr.get("gain_7d_pct") is not None:
        return (float(tr["gain_7d_pct"]) / r_pct) - cost_r
    return None


def summarize_bucket(trades: List[Dict[str, Any]], round_trip_cost_pct: float = 0.0) -> Dict[str, Any]:
    r_vals: List[float] = []
    targets = 0
    stops = 0
    for tr in trades:
        st = str(tr.get("outcome") or tr.get("hit_status") or "")
        if st == "TARGET HIT":
            targets += 1
        elif st == "SL HIT":
            stops += 1
        r = trade_r_multiple(tr, round_trip_cost_pct=round_trip_cost_pct)
        if r is not None:
            r_vals.append(r)

    n = len(r_vals)
    wins = sum(1 for r in r_vals if r > 0)
    return {
        "n_total": len(trades),
        "n_resolved": n,
        "targets": targets,
        "stops": stops,
        "win_rate_pct": round((wins / n) * 100.0, 1) if n else None,
        "expectancy_r": round(statistics.mean(r_vals), 3) if n else None,
        "median_r": round(statistics.median(r_vals), 3) if n else None,
        "small_sample": n < 30,
    }


def _rs_bucket(rs: Optional[int]) -> str:
    if rs is None:
        return "unrated"
    if rs >= 80:
        return "RS >= 80"
    if rs >= 60:
        return "RS 60-79"
    return "RS < 60"


def _rank_bucket(rank: Optional[int]) -> str:
    if rank is None:
        return "unranked"
    if rank <= 7:
        return "Top 7"
    if rank <= 20:
        return "Rank 8-20"
    return "Rank > 20"


def run_analysis(root: Path, round_trip_cost_pct: float = 0.20) -> Dict[str, Any]:
    sum_path = root / "docs" / "data" / "summary.json"
    summary = json.loads(sum_path.read_text(encoding="utf-8")) if sum_path.exists() else {}
    so = summary.get("signal_outcomes") or {}
    trades = list(so.get("forward_trades") or [])

    # Context from signals_log.csv
    log_ctx: Dict[Tuple[str, str, str], Dict[str, str]] = {}
    csv_path = root / "signals_log.csv"
    if csv_path.exists():
        with csv_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
            for row in csv.DictReader(fh):
                k = (str(row.get("timestamp") or "").strip(), str(row.get("timeframe") or "").strip(), str(row.get("symbol") or "").strip())
                log_ctx[k] = row

    rs_path = root / "docs" / "data" / "sector" / "rs.json"
    rs_stocks = (json.loads(rs_path.read_text(encoding="utf-8")).get("stocks") or {}) if rs_path.exists() else {}

    sec_path = root / "docs" / "data" / "sector" / "sectors.json"
    sec_lkp = (json.loads(sec_path.read_text(encoding="utf-8")).get("lookup_by_symbol") or {}) if sec_path.exists() else {}

    by_tf: Dict[str, List[Dict[str, Any]]] = {}
    by_regime: Dict[str, List[Dict[str, Any]]] = {}
    by_rs: Dict[str, List[Dict[str, Any]]] = {}
    by_rank: Dict[str, List[Dict[str, Any]]] = {}

    for tr in trades:
        tf = str(tr.get("timeframe") or "unknown")
        sym = str(tr.get("symbol") or "").upper()
        ts = str(tr.get("timestamp") or "")
        ctx = log_ctx.get((ts, tf, sym)) or {}

        regime = str(ctx.get("market_verdict") or "").strip() or "unlogged (pre-Task G)"
        rs_raw = ctx.get("rs_rating") or (rs_stocks.get(sym) or {}).get("rs")
        rs_val = int(rs_raw) if rs_raw not in (None, "") else None
        rank_raw = ctx.get("industry_rank") or (sec_lkp.get(sym) or {}).get("rank")
        rank_val = int(rank_raw) if rank_raw not in (None, "") else None

        by_tf.setdefault(tf, []).append(tr)
        by_regime.setdefault(regime, []).append(tr)
        by_rs.setdefault(_rs_bucket(rs_val), []).append(tr)
        by_rank.setdefault(_rank_bucket(rank_val), []).append(tr)

    # Walk-forward chronological split (oldest half = H1, newest half = H2)
    ordered = sorted(trades, key=lambda x: (str(x.get("timestamp") or ""), str(x.get("symbol") or "")))
    mid = len(ordered) // 2
    h1_sum = summarize_bucket(ordered[:mid], round_trip_cost_pct=round_trip_cost_pct)
    h2_sum = summarize_bucket(ordered[mid:], round_trip_cost_pct=round_trip_cost_pct)

    return {
        "overall_gross": summarize_bucket(trades, round_trip_cost_pct=0.0),
        "overall_net": summarize_bucket(trades, round_trip_cost_pct=round_trip_cost_pct),
        "round_trip_cost_pct": round_trip_cost_pct,
        "by_timeframe": {k: summarize_bucket(v, round_trip_cost_pct) for k, v in sorted(by_tf.items())},
        "by_regime": {k: summarize_bucket(v, round_trip_cost_pct) for k, v in sorted(by_regime.items())},
        "by_rs_bucket": {k: summarize_bucket(v, round_trip_cost_pct) for k, v in sorted(by_rs.items())},
        "by_industry_rank": {k: summarize_bucket(v, round_trip_cost_pct) for k, v in sorted(by_rank.items())},
        "walk_forward": {"H1_in_sample": h1_sum, "H2_out_of_sample": h2_sum},
    }


def format_markdown_report(res: Dict[str, Any]) -> str:
    def _tbl(title: str, buckets: Dict[str, Dict[str, Any]]) -> str:
        lines = [
            f"### {title}",
            "| Bucket | Resolved (n) | Targets | Stops | Win Rate | Expectancy (R) | Caveat |",
            "|---|---:|---:|---:|---:|---:|---|",
        ]
        for k, b in buckets.items():
            wr = f"{b['win_rate_pct']}%" if b["win_rate_pct"] is not None else "-"
            exp = f"{b['expectancy_r']:+.3f}R" if b["expectancy_r"] is not None else "-"
            cav = "Small sample (n < 30)" if b["small_sample"] else "n >= 30"
            lines.append(f"| {k} | {b['n_resolved']} | {b['targets']} | {b['stops']} | {wr} | {exp} | {cav} |")
        return "\n".join(lines)

    og = res["overall_gross"]
    on = res["overall_net"]
    wf = res["walk_forward"]
    og_exp = f"{og['expectancy_r']:+.3f}R" if og["expectancy_r"] is not None else "-"
    on_exp = f"{on['expectancy_r']:+.3f}R" if on["expectancy_r"] is not None else "-"
    parts = [
        "# Task H: Track-Record Expectancy Report (Research Only)",
        "",
        "## Assumptions & Methodology",
        "- **Entry**: Bar close at signal timestamp (`compute_signal_outcomes` in `export_site.py`).",
        "- **Stop-Loss**: Coil low at trigger (`sl_px`, fallback 4% below entry).",
        "- **Target**: `entry + 2 * (entry - sl)` (`2R`).",
        "- **Window & Tie-Breaker**: 7 trading sessions forward; if both SL and Target hit in the same bar, `SL HIT` wins conservatively.",
        f"- **Costs**: Site summary uses **0.00% gross**; net sensitivity below deducts **{res['round_trip_cost_pct']:.2f}%** round-trip slippage/statutory estimate per trade.",
        "",
        "## Overall Expectancy",
        f"- **Gross (0% cost)**: `n={og['n_resolved']}` resolved, `{og['targets']}` targets vs `{og['stops']}` stops, Win Rate `{og['win_rate_pct']}%`, Expectancy `{og_exp}`",
        f"- **Net ({res['round_trip_cost_pct']:.2f}% cost)**: Expectancy `{on_exp}`",
        "",
        _tbl("Breakdown by Timeframe (Net)", res["by_timeframe"]),
        "",
        _tbl("Breakdown by Market Regime (Net)", res["by_regime"]),
        "",
        _tbl("Breakdown by RS-Rating Bucket (Net)", res["by_rs_bucket"]),
        "",
        _tbl("Breakdown by Industry Rank (Net)", res["by_industry_rank"]),
        "",
        "## Walk-Forward Split (Overfitting Check)",
        f"- **H1 (Oldest 50%)**: `n={wf['H1_in_sample']['n_resolved']}`, Expectancy `{wf['H1_in_sample']['expectancy_r']}R`, Win Rate `{wf['H1_in_sample']['win_rate_pct']}%`",
        f"- **H2 (Newest 50%)**: `n={wf['H2_out_of_sample']['n_resolved']}`, Expectancy `{wf['H2_out_of_sample']['expectancy_r']}R`, Win Rate `{wf['H2_out_of_sample']['win_rate_pct']}%`",
        "",
        "> **Overfitting Warning**: Any filter suggested from buckets with `n < 30` (or without consistent H1 & H2 out-of-sample stability) is prone to overfitting. Scanner `CONFIG` rules remain unchanged pending your explicit approval.",
    ]
    return "\n".join(parts) + "\n"


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    res = run_analysis(root)
    out_md = root / "docs" / "TRACK_RECORD_ANALYSIS.md"
    out_md.write_text(format_markdown_report(res), encoding="utf-8")
    print(f"Wrote {out_md} (resolved={res['overall_gross']['n_resolved']})")


if __name__ == "__main__":
    main()
