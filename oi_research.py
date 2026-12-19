"""Slice 12: Exploratory research report on EOD OI buildup, spikes, and rollover extremes.

Analysis-only module: does NOT modify any scanner rules, thresholds, or labels,
and makes no claim of trading edge.
"""
from __future__ import annotations

import argparse
import datetime as dt
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import oi_export as oe
import oi_metrics as om

RESEARCH_WARNING = (
    "WARNING — EXPLORATORY REPORT ONLY: "
    "(1) Short history limits statistical power; "
    "(2) 3-day and 5-day forward returns overlap across consecutive dates, understating standard errors; "
    "(3) Multiple-group comparisons risk overfitting; "
    "(4) No rule or label should be changed from this output, and no trading edge is claimed."
)


def _mean_and_ci95(vals: Sequence[float]) -> Tuple[Optional[float], Optional[float]]:
    n = len(vals)
    if n == 0:
        return None, None
    mu = sum(vals) / n
    if n < 2:
        return round(mu, 3), None
    var = sum((x - mu) ** 2 for x in vals) / (n - 1)
    se = math.sqrt(max(0.0, var) / n)
    return round(mu, 3), round(1.96 * se, 3)


def _date_level_means(rows: Sequence[Dict[str, Any]], key: str) -> List[float]:
    by_date: Dict[str, List[float]] = {}
    for r in rows:
        d = str(r["date"])
        by_date.setdefault(d, []).append(float(r[key]))
    return [sum(vs) / len(vs) for _, vs in sorted(by_date.items()) if vs]


def _summarize_bucket(rows: Sequence[Dict[str, Any]], horizons: Tuple[int, ...] = (1, 3, 5)) -> Dict[str, Any]:
    dates = sorted({str(r["date"]) for r in rows})
    mid = len(dates) // 2
    early_dates = set(dates[:mid]) if mid > 0 else set()
    late_dates = set(dates[mid:]) if mid > 0 else set(dates)

    out: Dict[str, Any] = {"n_total": len(rows), "horizons": {}}
    for h in horizons:
        abs_key = f"ret_{h}d_abs"
        rel_key = f"ret_{h}d_rel"
        valid = [r for r in rows if r.get(abs_key) is not None and r.get(rel_key) is not None]
        # 13j: Date-level cross-sectional mean first, then CI across dates (effective sample = n_dates)
        date_abs = _date_level_means(valid, abs_key)
        date_rel = _date_level_means(valid, rel_key)
        n_dates = len(date_abs)
        m_abs, ci_abs = _mean_and_ci95(date_abs)
        m_rel, ci_rel = _mean_and_ci95(date_rel)

        early = [r for r in valid if r["date"] in early_dates]
        late = [r for r in valid if r["date"] in late_dates]
        e_abs, _ = _mean_and_ci95(_date_level_means(early, abs_key))
        e_rel, _ = _mean_and_ci95(_date_level_means(early, rel_key))
        l_abs, _ = _mean_and_ci95(_date_level_means(late, abs_key))
        l_rel, _ = _mean_and_ci95(_date_level_means(late, rel_key))

        out["horizons"][f"{h}d"] = {
            "n": len(valid),
            "n_dates": n_dates,
            "insufficient_history": n_dates < 10,
            "mean_abs_pct": m_abs,
            "ci95_abs_pct": ci_abs,
            "mean_rel_pct": m_rel,
            "ci95_rel_pct": ci_rel,
            "earlier": {"n": len(early), "n_dates": len({r["date"] for r in early}), "mean_abs_pct": e_abs, "mean_rel_pct": e_rel},
            "later": {"n": len(late), "n_dates": len({r["date"] for r in late}), "mean_abs_pct": l_abs, "mean_rel_pct": l_rel},
        }
    return out


def build_oi_research_report(
    docs: Sequence[Dict[str, Any]],
    horizons: Tuple[int, ...] = (1, 3, 5),
    spike_ratio_threshold: float = 1.5,
    rollover_extreme_pct: float = 70.0,
) -> Dict[str, Any]:
    """Compute forward-return research summary from chronologically sorted normalized OI day docs."""
    ordered = sorted(docs, key=lambda d: str(d.get("date") or ""))
    dates = [str(d.get("date") or "") for d in ordered]
    n_days = len(ordered)

    # Price lookup: (date_idx, symbol) -> underlying_price
    px_by_idx: List[Dict[str, float]] = []
    for d in ordered:
        syms = d.get("symbols") or {}
        px_by_idx.append({
            s: float(rec.get("underlying_price") or 0.0)
            for s, rec in syms.items()
            if float(rec.get("underlying_price") or 0.0) > 0.0
        })

    # Per-symbol rolling futures OI history for 20D spike check
    fut_oi_hist: Dict[str, List[int]] = {}
    observations: List[Dict[str, Any]] = []

    for i, d in enumerate(ordered):
        d_str = dates[i]
        syms = d.get("symbols") or {}
        prev_syms = (ordered[i - 1].get("symbols") or {}) if i >= 1 else {}

        day_obs: List[Dict[str, Any]] = []
        for sym, rec in syms.items():
            und = float(rec.get("underlying_price") or 0.0)
            futs = rec.get("futures") or []
            comb_oi = sum(int(f.get("oi") or 0) for f in futs)
            hist_list = fut_oi_hist.setdefault(sym, [])

            if i >= 1 and und > 0.0:
                m = om.compute_symbol_oi_metrics(sym, rec, prev_syms.get(sym), d_str)
                if m.get("liquid"):
                    oi_ratio = om.compute_oi_20d_ratio(hist_list, comb_oi, min_avg_days=5)

                    row: Dict[str, Any] = {
                        "date": d_str,
                        "symbol": sym,
                        "buildup_code": m.get("buildup_code") or "no_signal",
                        "oi_spike": bool(oi_ratio is not None and oi_ratio >= spike_ratio_threshold),
                        "oi_spike_eligible": oi_ratio is not None,
                        "rollover_extreme": bool(
                            m.get("rollover_pct") is not None
                            and m.get("dte") is not None
                            and int(m["dte"]) <= 5
                            and float(m["rollover_pct"]) >= rollover_extreme_pct
                        ),
                        "rollover_eligible": bool(
                            m.get("rollover_pct") is not None and m.get("dte") is not None and int(m["dte"]) <= 5
                        ),
                    }
                    for h in horizons:
                        if i + h < n_days:
                            fwd_px = px_by_idx[i + h].get(sym)
                            row[f"ret_{h}d_abs"] = ((fwd_px - und) / und) * 100.0 if fwd_px else None
                        else:
                            row[f"ret_{h}d_abs"] = None
                    day_obs.append(row)

            hist_list.append(comb_oi)

        # Compute liquid universe equal-weight mean forward return per date & horizon
        for h in horizons:
            k_abs = f"ret_{h}d_abs"
            k_rel = f"ret_{h}d_rel"
            vals = [float(r[k_abs]) for r in day_obs if r.get(k_abs) is not None]
            univ_mean = (sum(vals) / len(vals)) if vals else None
            for r in day_obs:
                r[k_rel] = (float(r[k_abs]) - univ_mean) if (r.get(k_abs) is not None and univ_mean is not None) else None

        observations.extend(day_obs)

    by_buildup: Dict[str, Any] = {}
    for code in ("long_buildup", "short_buildup", "short_covering", "long_unwinding", "no_signal"):
        by_buildup[code] = _summarize_bucket([r for r in observations if r["buildup_code"] == code], horizons)

    by_oi_spike = {
        "spike_ge_1_5x": _summarize_bucket([r for r in observations if r["oi_spike"]], horizons),
        "baseline_lt_1_5x": _summarize_bucket([r for r in observations if r["oi_spike_eligible"] and not r["oi_spike"]], horizons),
    }

    by_rollover = {
        "rollover_ge_70pct_near_exp": _summarize_bucket([r for r in observations if r["rollover_extreme"]], horizons),
        "rollover_lt_70pct_near_exp": _summarize_bucket([r for r in observations if r["rollover_eligible"] and not r["rollover_extreme"]], horizons),
    }

    return {
        "warning": RESEARCH_WARNING,
        "days_loaded": n_days,
        "date_range": [dates[0], dates[-1]] if dates else [],
        "total_liquid_observations": len(observations),
        "by_buildup": by_buildup,
        "by_oi_spike": by_oi_spike,
        "by_rollover": by_rollover,
    }


def format_research_markdown(report: Dict[str, Any]) -> str:
    """Format the research report dict as readable Markdown."""
    lines: List[str] = [
        "# OI Buildup, Spike & Rollover Forward-Return Research Report",
        "",
        f"> **Warning:** {report.get('warning', RESEARCH_WARNING)}",
        "",
        f"- **Stored sessions:** {report.get('days_loaded', 0)} ({' to '.join(report.get('date_range') or ['n/a'])})",
        f"- **Total liquid F&O observations:** {report.get('total_liquid_observations', 0)}",
        "",
    ]

    def _fmt_stat(m: Optional[float], ci: Optional[float]) -> str:
        if m is None:
            return "n/a"
        return f"{m:+.2f}% ± {ci:.2f}%" if ci is not None else f"{m:+.2f}% (n/a CI)"

    def _add_section(title: str, groups: Dict[str, Any]) -> None:
        lines.append(f"## {title}")
        lines.append("")
        lines.append("| Group | Horizon | N | Abs Mean (±95% CI) | Rel vs Liquid F&O (±95% CI) | Earlier Mean (Abs / Rel) | Later Mean (Abs / Rel) |")
        lines.append("| --- | --- | ---: | ---: | ---: | ---: | ---: |")
        for gname, gdata in groups.items():
            for hkey in ("1d", "3d", "5d"):
                hd = (gdata.get("horizons") or {}).get(hkey) or {}
                e = hd.get("earlier") or {}
                l = hd.get("later") or {}
                e_str = f"{e['mean_abs_pct']:+.2f}% / {e['mean_rel_pct']:+.2f}% (n={e['n']})" if e.get("mean_abs_pct") is not None else f"n/a (n={e.get('n', 0)})"
                l_str = f"{l['mean_abs_pct']:+.2f}% / {l['mean_rel_pct']:+.2f}% (n={l['n']})" if l.get("mean_abs_pct") is not None else f"n/a (n={l.get('n', 0)})"
                lines.append(
                    f"| `{gname}` | {hkey} | {hd.get('n', 0)} | "
                    f"{_fmt_stat(hd.get('mean_abs_pct'), hd.get('ci95_abs_pct'))} | "
                    f"{_fmt_stat(hd.get('mean_rel_pct'), hd.get('ci95_rel_pct'))} | "
                    f"{e_str} | {l_str} |"
                )
        lines.append("")

    _add_section("1. Futures Buildup Classes", report.get("by_buildup") or {})
    _add_section("2. OI Spikes (20D Ratio >= 1.5x)", report.get("by_oi_spike") or {})
    _add_section("3. Rollover Extremes (>= 70% within 5 DTE)", report.get("by_rollover") or {})
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Slice 12 OI forward-return research report.")
    parser.add_argument("--base-dir", default=".", help="Repository root containing cache/oi/normalized")
    args = parser.parse_args()

    norm_dir = Path(args.base_dir) / "cache" / "oi" / "normalized"
    files = sorted(norm_dir.glob("*.json.gz"))
    docs = [oe.read_normalized_day(p) for p in files]
    rep = build_oi_research_report(docs)
    print(format_research_markdown(rep))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
