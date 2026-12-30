"""Market Momentum calculation module extracted from sector_export.py.

Single-source-of-truth holiday loader, MM config/zone classifier, and
30-session Market Momentum payload builder.
"""
from __future__ import annotations

import datetime as dt
import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, TYPE_CHECKING

if TYPE_CHECKING:
    import pandas as pd

def load_nse_holidays(path: Optional[Path] = None) -> Set[str]:
    """Load NSE holiday dates (YYYY-MM-DD) from repo-root nse_holidays.json."""
    candidates = [path] if path is not None else [Path("nse_holidays.json"), Path(__file__).resolve().parent / "nse_holidays.json"]
    for p in candidates:
        if p is None or not Path(p).exists():
            continue
        try:
            hdata = json.loads(Path(p).read_text(encoding="utf-8"))
            out: Set[str] = set()
            if isinstance(hdata, list):
                out = {str(x)[:10] for x in hdata if isinstance(x, str) and len(x) >= 10}
            elif isinstance(hdata, dict):
                for val in hdata.values():
                    if isinstance(val, list):
                        for item in val:
                            if isinstance(item, str) and len(item) >= 10:
                                out.add(item[:10])
            if out:
                return out
        except Exception:
            continue
    return set()


def load_mm_config(path: Optional[Path] = None) -> Dict[str, Any]:
    """Load single-source-of-truth Market Momentum thresholds and zones from mm_config.json."""
    defaults: Dict[str, Any] = {
        "move_threshold_pct": 4.5,
        "window_days": 10,
        "min_periods": 5,
        "min_turnover_cr": 1.0,
        "min_coverage_ratio": 0.80,
        "split_jump_guard_pct": 40.0,
        "zones": [
            {"name": "Strong", "min": 25.0, "note": "Broad thrust across multiple sectors", "action": "Size up"},
            {"name": "Healthy", "min": 15.0, "note": "Constructive momentum participation", "action": "Normal"},
            {"name": "Moderate", "min": 12.0, "note": "Selective setups working", "action": "Half size"},
            {"name": "Cautious", "min": 9.5, "note": "Narrow participation, keep risk tight", "action": "Small"},
            {"name": "Very weak", "min": -9999.0, "note": "Choppy / defensive conditions", "action": "Cash"},
        ],
    }
    p = path or (Path(__file__).resolve().parent / "mm_config.json")
    if Path(p).exists():
        try:
            loaded = json.loads(Path(p).read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def classify_mm_zone(
    mm_val: Optional[float],
    cfg: Optional[Dict[str, Any]] = None,
    metric: Optional[str] = None,
) -> Dict[str, str]:
    """Classify an MM value using unified zones from mm_config.json (matching active/legacy metric)."""
    import math as _math
    if mm_val is None or (isinstance(mm_val, float) and (not _math.isfinite(mm_val))):
        return {"zone": "N/A", "zone_note": "Insufficient data", "zone_action": "Wait"}
    c = cfg or load_mm_config()
    eff_metric = str(metric or c.get("active_metric") or "mm_up_pct").strip()
    raw_zones = (c.get("legacy_zones") if eff_metric != "mm_up_pct" and c.get("legacy_zones") else c.get("zones")) or []
    zones = sorted(list(raw_zones), key=lambda z: float(z.get("min", -9999.0)), reverse=True)
    v = float(mm_val)
    for z in zones:
        if v >= float(z.get("min", -9999.0)):
            return {
                "zone": str(z.get("name") or "Very weak"),
                "zone_note": str(z.get("note") or ""),
                "zone_action": str(z.get("action") or ""),
            }
    return {"zone": "Very weak", "zone_note": "Choppy / defensive conditions", "zone_action": "Cash"}


def compute_market_momentum_payload(
    close_df: "pd.DataFrame",
    asof_ymd: str,
    turnover_df: Optional["pd.DataFrame"] = None,
    holidays: Optional[Set[str]] = None,
    cfg: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compute 30-session Market Momentum on valid NSE trading days only.

    Legacy metric (`mm` / `mm_today`): 10-day rolling sum of raw count of stocks up >= 4.5% daily, divided by 100.
    New percentage metrics (added alongside legacy MM, not replacing it yet):
      - `mm_up_pct`: 10-day average of (stocks up >= +4.5% / valid stocks) * 100
      - `mm_down_pct`: 10-day average of (stocks down <= -4.5% / valid stocks) * 100
      - `mm_net_pct`: `mm_up_pct - mm_down_pct`
    Unadjusted split/bonus single-day jumps (|ret| >= split_jump_guard_pct) are excluded.
    Missing values return None (UI renders N/A), never 0 or 0.5.
    """
    import pandas as pd

    c = cfg or load_mm_config()
    zones_list = c.get("zones") or []
    empty_out: Dict[str, Any] = {
        "asof": asof_ymd,
        "mm_today": None,
        "mm_up_pct": None,
        "mm_down_pct": None,
        "mm_net_pct": None,
        "if_flat": None,
        "pct_52wh": None,
        "pct_52wl": None,
        "breadth_ema10": None,
        "breadth_ema20": None,
        "breadth": None,
        "zone": "N/A",
        "zone_note": "Insufficient data",
        "zone_action": "Wait",
        "zones": zones_list,
        "series_30d": [],
        "last_7d": [],
    }
    if close_df is None or close_df.empty or len(close_df) < 45:
        return empty_out

    hols = holidays if holidays is not None else load_nse_holidays()
    cutoff_ymd = str(asof_ymd or "")[:10]
    # Filter to valid NSE trading days <= asof_ymd (no weekends, holidays, or future leakage)
    idx_strs = [str(x)[:10] for x in close_df.index]
    keep_mask = []
    for ds in idx_strs:
        try:
            d_obj = dt.date.fromisoformat(ds)
            ok = d_obj.weekday() < 5 and ds not in hols
            if cutoff_ymd and ds > cutoff_ymd:
                ok = False
            keep_mask.append(ok)
        except ValueError:
            keep_mask.append(False)
    filtered = close_df.iloc[[i for i, ok in enumerate(keep_mask) if ok]].copy()
    filtered.index = [idx_strs[i] for i, ok in enumerate(keep_mask) if ok]
    filtered = filtered[~filtered.index.duplicated(keep="last")].sort_index()
    if len(filtered) < 45:
        return empty_out

    # Track real observed pairs BEFORE ffill so missing quotes never fabricate zero returns
    observed_mask = filtered.notna()
    observed_pair = observed_mask & observed_mask.shift(1).fillna(False)

    df = filtered.ffill(limit=2)
    ret_1d = df.pct_change(fill_method=None) * 100.0

    thr = float(c.get("move_threshold_pct", 4.5))
    win = int(c.get("window_days", 10))
    min_p = int(c.get("min_periods", 5))
    jump_cap = float(c.get("split_jump_guard_pct", 40.0))
    min_cov_ratio = float(c.get("min_coverage_ratio", 0.80))

    # Exclude unadjusted split/bonus single-day jumps and synthetic ffilled rows
    split_mask = ret_1d.abs() >= jump_cap
    valid_ret = ret_1d.notna() & observed_pair & (~split_mask)

    # Optional minimum turnover filter (applied only where turnover data exists)
    if turnover_df is not None and not turnover_df.empty:
        min_turn = float(c.get("min_turnover_cr", 1.0)) * 1e7
        t_df = turnover_df.copy()
        t_df.index = [str(x)[:10] for x in t_df.index]
        t_aligned = t_df.reindex(index=df.index, columns=df.columns)
        valid_ret = valid_ret & (t_aligned.isna() | (t_aligned >= min_turn))

    valid_cnt_s = valid_ret.sum(axis=1).astype(float)
    median_valid = float(valid_cnt_s[valid_cnt_s > 0].median()) if (valid_cnt_s > 0).any() else 0.0
    valid_cnt_nz = valid_cnt_s.replace(0.0, float("nan"))

    up_45_cnt = ((ret_1d >= thr) & valid_ret).sum(axis=1).astype(float)
    dn_45_cnt = ((ret_1d <= -thr) & valid_ret).sum(axis=1).astype(float)
    splits_cnt = split_mask.sum(axis=1).astype(int)

    # Legacy raw-count MM (kept alongside new MM% until user approves switch)
    mm_series = up_45_cnt.where(valid_cnt_s > 0).rolling(window=win, min_periods=min_p).sum() / 100.0
    # New percentage-based MM
    up_pct_daily = (up_45_cnt / valid_cnt_nz) * 100.0
    dn_pct_daily = (dn_45_cnt / valid_cnt_nz) * 100.0
    mm_up_pct_s = up_pct_daily.rolling(window=win, min_periods=min_p).mean()
    mm_dn_pct_s = dn_pct_daily.rolling(window=win, min_periods=min_p).mean()

    # 52W rolling high/low (up to 252 sessions), >10/20 EMA breadth, and legacy >50-DMA breadth
    win_52w = min(252, len(df))
    min_p_hl = min(60, win_52w)
    roll_hi = df.rolling(window=win_52w, min_periods=min_p_hl).max()
    roll_lo = df.rolling(window=win_52w, min_periods=min_p_hl).min()
    ema_10 = df.ewm(span=10, adjust=False, min_periods=min(10, len(df))).mean()
    ema_20 = df.ewm(span=20, adjust=False, min_periods=min(20, len(df))).mean()
    sma_50 = df.rolling(window=50, min_periods=min(20, len(df))).mean()

    tail_len = min(30, len(df) - win)
    if tail_len < 5:
        return empty_out

    start_pos = len(df) - tail_len
    series_30d: List[Dict[str, Any]] = []
    for pos in range(start_pos, len(df)):
        dt_ymd = str(df.index[pos])[:10]
        v_cnt = int(valid_cnt_s.iloc[pos])
        low_cov = bool(median_valid > 0 and v_cnt < median_valid * min_cov_ratio)
        has_valid = v_cnt > 0

        mm_val = round(float(mm_series.iloc[pos]), 2) if pd.notna(mm_series.iloc[pos]) else None
        up_p = round(float(mm_up_pct_s.iloc[pos]), 2) if pd.notna(mm_up_pct_s.iloc[pos]) else None
        dn_p = round(float(mm_dn_pct_s.iloc[pos]), 2) if pd.notna(mm_dn_pct_s.iloc[pos]) else None
        net_p = round(up_p - dn_p, 2) if (up_p is not None and dn_p is not None) else None

        c45 = int(up_45_cnt.iloc[pos]) if has_valid else None
        d45 = int(dn_45_cnt.iloc[pos]) if has_valid else None
        prev9 = up_45_cnt.iloc[max(0, pos - 8) : pos + 1].where(valid_cnt_s.iloc[max(0, pos - 8) : pos + 1] > 0).dropna()
        if_flat = round(float(prev9.sum() / 100.0), 2) if len(prev9) >= min_p else None

        c_row = df.iloc[pos]
        hi_row = roll_hi.iloc[pos]
        lo_row = roll_lo.iloc[pos]
        e10_row = ema_10.iloc[pos]
        e20_row = ema_20.iloc[pos]
        s50_row = sma_50.iloc[pos]

        valid_hl = c_row.notna() & hi_row.notna() & lo_row.notna()
        if valid_hl.any():
            n_hl = int(valid_hl.sum())
            pct_52wh = round(float(((c_row[valid_hl] >= hi_row[valid_hl] * 0.999)).sum() / n_hl * 100.0), 2)
            pct_52wl = round(float(((c_row[valid_hl] <= lo_row[valid_hl] * 1.001)).sum() / n_hl * 100.0), 2)
        else:
            pct_52wh = None
            pct_52wl = None

        valid_e10 = c_row.notna() & e10_row.notna()
        breadth_ema10 = round(float((c_row[valid_e10] > e10_row[valid_e10]).mean() * 100.0), 1) if valid_e10.any() else None
        valid_e20 = c_row.notna() & e20_row.notna()
        breadth_ema20 = round(float((c_row[valid_e20] > e20_row[valid_e20]).mean() * 100.0), 1) if valid_e20.any() else None
        valid_50 = c_row.notna() & s50_row.notna()
        breadth = round(float((c_row[valid_50] > s50_row[valid_50]).mean()), 2) if valid_50.any() else None

        series_30d.append({
            "date": dt_ymd,
            "mm": mm_val,
            "mm_up_pct": up_p,
            "mm_down_pct": dn_p,
            "mm_net_pct": net_p,
            "up_45": c45,
            "down_45": d45,
            "if_flat": if_flat,
            "breadth_ema10": breadth_ema10,
            "breadth_ema20": breadth_ema20,
            "breadth": breadth,
            "pct_52wh": pct_52wh,
            "pct_52wl": pct_52wl,
            "valid_stocks": v_cnt,
            "low_coverage": low_cov,
            "suspected_splits": int(splits_cnt.iloc[pos]),
        })

    latest = series_30d[-1]
    active_metric = str(c.get("active_metric") or "mm_up_pct")
    zone_input = latest["mm_up_pct"] if active_metric == "mm_up_pct" else latest["mm"]
    z_info = classify_mm_zone(zone_input, c)
    eff_asof = latest["date"] if (not asof_ymd or asof_ymd > latest["date"] or asof_ymd in hols) else asof_ymd

    return {
        "asof": eff_asof,
        "active_metric": active_metric,
        "mm_today": latest["mm"],
        "mm_up_pct": latest["mm_up_pct"],
        "mm_down_pct": latest["mm_down_pct"],
        "mm_net_pct": latest["mm_net_pct"],
        "if_flat": latest["if_flat"],
        "pct_52wh": latest["pct_52wh"],
        "pct_52wl": latest["pct_52wl"],
        "breadth_ema10": latest["breadth_ema10"],
        "breadth_ema20": latest["breadth_ema20"],
        "breadth": latest["breadth"],
        "valid_stocks": latest["valid_stocks"],
        "low_coverage": latest["low_coverage"],
        "suspected_splits": latest["suspected_splits"],
        "zone": z_info["zone"],
        "zone_note": z_info["zone_note"],
        "zone_action": z_info["zone_action"],
        "zones": zones_list,
        "series_30d": series_30d,
        "last_7d": series_30d[-7:],
    }


