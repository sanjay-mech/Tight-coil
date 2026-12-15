"""Task AE Step 2: Point-in-time Sector Score v2 backtest harness (no look-ahead)."""
from __future__ import annotations

import json
import math
import random
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np


def _read_sym_txt(path: Path) -> Set[str]:
    if not path.exists():
        return set()
    return {
        ln.strip().upper()
        for ln in path.read_text(encoding="utf-8", errors="ignore").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    }


def _load_data(root: Path) -> Tuple[List[str], List[str], np.ndarray, Dict[str, str], Set[str]]:
    closes_obj = json.loads((root / "docs" / "data" / "sector" / "closes.json").read_text(encoding="utf-8"))
    sm_obj = json.loads((root / "docs" / "data" / "sector" / "sector_map.json").read_text(encoding="utf-8"))
    dates: List[str] = closes_obj["dates"]
    raw_syms: List[str] = closes_obj["symbols"]
    raw_closes: List[List[Optional[float]]] = closes_obj["closes"]
    scale = float(closes_obj.get("scale") or 1.0)
    sym_map_raw = sm_obj.get("symbols") or {}

    kept = [(idx, s) for idx, s in enumerate(raw_syms) if s in sym_map_raw]
    syms = [s for _, s in kept]
    n_dates = len(dates)
    mat = np.full((n_dates, len(syms)), np.nan, dtype=np.float64)
    ind_of: Dict[str, str] = {}
    for j, (src_idx, s) in enumerate(kept):
        arr = raw_closes[src_idx]
        for i in range(min(n_dates, len(arr))):
            if arr[i] is not None:
                mat[i, j] = float(arr[i]) / scale
        ind = str((sym_map_raw[s] or {}).get("industry") or "").strip()
        if ind and ind.lower() != "other":
            ind_of[s] = ind

    lists_dir = root / "docs" / "data" / "lists"
    liquid = _read_sym_txt(lists_dir / "liquid_mcap_300_symbols.txt") | _read_sym_txt(lists_dir / "fno_symbols.txt")
    return dates, syms, mat, ind_of, liquid


def _compute_point_in_time_rs(mat: np.ndarray, t: int, eligible_mask: np.ndarray) -> np.ndarray:
    """Weighted 3M(63), 6M(126), 9M(189), 12M(246) return percentile 1..99 using only data <= t."""
    n_syms = mat.shape[1]
    rs_out = np.full(n_syms, np.nan, dtype=np.float64)
    p0 = mat[t]
    windows = [(63, 0.40), (126, 0.20), (189, 0.20), (min(t, 240), 0.20)]
    score = np.zeros(n_syms, dtype=np.float64)
    w_sum = np.zeros(n_syms, dtype=np.float64)
    for w, wt in windows:
        if t - w < 0 or w < 20:
            continue
        p_prev = mat[t - w]
        valid = eligible_mask & np.isfinite(p0) & np.isfinite(p_prev) & (p_prev > 0)
        ret = np.where(valid, (p0 / p_prev) - 1.0, 0.0)
        score += np.where(valid, ret * wt, 0.0)
        w_sum += np.where(valid, wt, 0.0)

    valid_all = eligible_mask & (w_sum >= 0.40) & np.isfinite(p0)
    idx = np.where(valid_all)[0]
    if len(idx) < 10:
        return rs_out
    vals = score[idx] / w_sum[idx]
    order = np.argsort(vals)
    ranks = np.empty_like(order, dtype=np.float64)
    ranks[order] = np.arange(len(idx), dtype=np.float64)
    pct = 1.0 + 98.0 * (ranks / max(1, len(idx) - 1))
    rs_out[idx] = np.round(pct)
    return rs_out


def _bootstrap_ci(vals: List[float], n_boot: int = 1000, seed: int = 42) -> Tuple[float, float]:
    if not vals:
        return (0.0, 0.0)
    rng = random.Random(seed)
    arr = list(vals)
    n = len(arr)
    means = []
    for _ in range(n_boot):
        s = sum(arr[rng.randrange(n)] for _ in range(n)) / n
        means.append(s)
    means.sort()
    return (means[int(0.025 * n_boot)], means[int(0.975 * n_boot)])


def run_backtest(root: Path) -> Dict[str, Any]:
    dates, syms, mat, ind_of, liquid = _load_data(root)
    n_dates, n_syms = mat.shape
    sym_idx = {s: j for j, s in enumerate(syms)}

    # Group memberships by industry
    ind_members_all: Dict[str, List[int]] = {}
    ind_members_liq: Dict[str, List[int]] = {}
    for s, ind in ind_of.items():
        j = sym_idx[s]
        ind_members_all.setdefault(ind, []).append(j)
        if s in liquid:
            ind_members_liq.setdefault(ind, []).append(j)

    group_counts = {
        "all_min3": sum(1 for v in ind_members_all.values() if len(v) >= 3),
        "liq_min3": sum(1 for v in ind_members_liq.values() if len(v) >= 3),
        "liq_min5": sum(1 for v in ind_members_liq.values() if len(v) >= 5),
        "liq_min8": sum(1 for v in ind_members_liq.values() if len(v) >= 8),
    }

    liq_mask = np.array([s in liquid for s in syms], dtype=bool)
    all_mask = np.ones(n_syms, dtype=bool)

    # Precompute 50-DMA and 52W (or available lookback) high up to t
    # Start evaluation at t=130 so 6M RS + 50-DMA are valid; step every 5 trading days (weekly)
    eval_indices = list(range(130, n_dates - 20, 5))

    candidates = {
        "a_current_all_min3": {"mask": all_mask, "groups": ind_members_all, "min_sz": 3, "weights": (0.45, 0.30, 0.25, 0.0, 0.0)},
        "b_liquid_min5": {"mask": liq_mask, "groups": ind_members_liq, "min_sz": 5, "weights": (0.45, 0.30, 0.25, 0.0, 0.0)},
        "c_leaders_tight_min5": {"mask": liq_mask, "groups": ind_members_liq, "min_sz": 5, "weights": (0.35, 0.20, 0.15, 0.20, 0.10)},
    }

    report: Dict[str, Any] = {
        "dates_range": f"{dates[eval_indices[0]]} .. {dates[eval_indices[-1]]}",
        "eval_dates": len(eval_indices),
        "group_counts": group_counts,
        "candidates": {},
    }

    for cname, cfg in candidates.items():
        w_rs, w_50, w_52, w_ld, w_tg = cfg["weights"]
        horizons = (5, 10, 20)
        ex_all: Dict[int, List[float]] = {h: [] for h in horizons}
        ex_top3: Dict[int, List[float]] = {h: [] for h in horizons}
        early_20: List[float] = []
        late_20: List[float] = []
        turnovers: List[float] = []
        prev_top7: Optional[Set[str]] = None
        last_top7_list: List[str] = []

        mid_idx = len(eval_indices) // 2

        for step_i, t in enumerate(eval_indices):
            p_t = mat[t]
            rs_arr = _compute_point_in_time_rs(mat, t, cfg["mask"])
            ma50 = np.nanmean(mat[t - 49 : t + 1], axis=0)
            hi_look = np.nanmax(mat[max(0, t - 249) : t + 1], axis=0)
            # 20-day range / close as tight-base proxy
            win20 = mat[t - 19 : t + 1]
            rng20 = (np.nanmax(win20, axis=0) - np.nanmin(win20, axis=0)) / np.where(p_t > 0, p_t, np.nan)

            # Liquid universe benchmark forward returns
            univ_valid = liq_mask & np.isfinite(p_t) & (p_t > 0)
            univ_fwd = {}
            for h in horizons:
                p_f = mat[t + h]
                ok = univ_valid & np.isfinite(p_f)
                univ_fwd[h] = float(np.mean((p_f[ok] / p_t[ok]) - 1.0)) * 100.0 if np.any(ok) else 0.0

            scored: List[Tuple[float, str, List[int]]] = []
            for ind, idxs in cfg["groups"].items():
                valid_j = [j for j in idxs if np.isfinite(p_t[j]) and np.isfinite(rs_arr[j]) and np.isfinite(ma50[j])]
                if len(valid_j) < cfg["min_sz"]:
                    continue
                vj = np.array(valid_j, dtype=int)
                rs_avg = float(np.mean(rs_arr[vj]))
                above50 = float(np.mean(p_t[vj] > ma50[vj])) * 100.0
                near52 = float(np.mean(p_t[vj] >= 0.85 * hi_look[vj])) * 100.0
                leaders = float(np.mean((rs_arr[vj] >= 75.0) & (p_t[vj] > ma50[vj]))) * 100.0
                tight = float(np.mean((rng20[vj] <= 0.12) & (p_t[vj] > ma50[vj]))) * 100.0
                sc = w_rs * rs_avg + w_50 * above50 + w_52 * near52 + w_ld * leaders + w_tg * tight
                scored.append((sc, ind, valid_j))

            scored.sort(key=lambda x: (-x[0], x[1]))
            top7 = scored[:7]
            cur_names = {x[1] for x in top7}
            last_top7_list = [f"{x[1]} ({x[0]:.1f})" for x in top7]
            if prev_top7 is not None:
                turnovers.append(1.0 - (len(cur_names & prev_top7) / 7.0))
            prev_top7 = cur_names

            all_top7_j = [j for _, _, js in top7 for j in js]
            top3_per_grp_j: List[int] = []
            for _, _, js in top7:
                js_sorted = sorted(js, key=lambda j: -rs_arr[j])[:3]
                top3_per_grp_j.extend(js_sorted)

            for h in horizons:
                p_f = mat[t + h]
                ok_all = [j for j in all_top7_j if np.isfinite(p_f[j]) and p_t[j] > 0]
                ok_top3 = [j for j in top3_per_grp_j if np.isfinite(p_f[j]) and p_t[j] > 0]
                if ok_all:
                    ret_all = float(np.mean((p_f[ok_all] / p_t[ok_all]) - 1.0)) * 100.0
                    ex = ret_all - univ_fwd[h]
                    ex_all[h].append(ex)
                    if h == 20:
                        (early_20 if step_i < mid_idx else late_20).append(ex)
                if ok_top3:
                    ret_t3 = float(np.mean((p_f[ok_top3] / p_t[ok_top3]) - 1.0)) * 100.0
                    ex_top3[h].append(ret_t3 - univ_fwd[h])

        cand_res: Dict[str, Any] = {
            "weekly_turnover_pct": round(float(np.mean(turnovers)) * 100.0, 1) if turnovers else 0.0,
            "latest_top7": last_top7_list,
            "horizons": {},
            "early_20d_excess": round(float(np.mean(early_20)), 2) if early_20 else 0.0,
            "late_20d_excess": round(float(np.mean(late_20)), 2) if late_20 else 0.0,
        }
        for h in horizons:
            v_all = ex_all[h]
            v_t3 = ex_top3[h]
            ci_low, ci_hi = _bootstrap_ci(v_all)
            cand_res["horizons"][f"{h}d"] = {
                "all_excess_pct": round(float(np.mean(v_all)), 2) if v_all else 0.0,
                "all_hit_rate_pct": round(sum(1 for x in v_all if x > 0) / max(1, len(v_all)) * 100.0, 1),
                "all_ci95": [round(ci_low, 2), round(ci_hi, 2)],
                "top3_excess_pct": round(float(np.mean(v_t3)), 2) if v_t3 else 0.0,
                "top3_hit_rate_pct": round(sum(1 for x in v_t3 if x > 0) / max(1, len(v_t3)) * 100.0, 1),
            }
        report["candidates"][cname] = cand_res

    return report


if __name__ == "__main__":
    res = run_backtest(Path("."))
    print(json.dumps(res, indent=2))
