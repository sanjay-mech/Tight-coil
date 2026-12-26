"""Pre-publish OHLCV and close-matrix data quality guards."""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import pandas as pd

IST = ZoneInfo("Asia/Kolkata")


def validate_ohlcv_frame(
    symbol: str,
    df: pd.DataFrame,
    reference_close: Optional[float] = None,
    max_one_day_jump_pct: float = 45.0,
    max_stale_days: int = 10,
    now_dt: Optional[dt.datetime] = None,
) -> Tuple[bool, List[str]]:
    """Validate a single symbol OHLCV DataFrame; return (is_valid, reasons)."""
    reasons: List[str] = []
    if df is None or df.empty:
        return False, ["missing_recent_candles"]

    cols = {str(c).lower(): c for c in df.columns}
    close_col = cols.get("close")
    if not close_col:
        return False, ["missing_close_column"]

    closes = pd.to_numeric(df[close_col], errors="coerce").dropna()
    if closes.empty:
        return False, ["missing_recent_candles"]

    # Zero, negative, or non-finite prices across OHLC
    for key in ("open", "high", "low", "close"):
        c = cols.get(key)
        if c is not None:
            raw_vals = pd.to_numeric(df[c], errors="coerce")
            if raw_vals.isin([float("inf"), float("-inf")]).any():
                reasons.append("non_finite_price")
                break
            vals = raw_vals.dropna()
            if (vals <= 0).any():
                reasons.append("non_positive_price")
                break

    # Inverted OHLC check (H >= max(O,L,C) and L <= min(O,H,C))
    o_col, h_col, l_col = cols.get("open"), cols.get("high"), cols.get("low")
    if h_col is not None and l_col is not None:
        h_s = pd.to_numeric(df[h_col], errors="coerce")
        l_s = pd.to_numeric(df[l_col], errors="coerce")
        c_s = pd.to_numeric(df[close_col], errors="coerce")
        o_s = pd.to_numeric(df[o_col], errors="coerce") if o_col is not None else c_s
        valid_ohlc = h_s.notna() & l_s.notna() & c_s.notna() & o_s.notna()
        if valid_ohlc.any():
            max_oc = pd.concat([o_s[valid_ohlc], c_s[valid_ohlc], l_s[valid_ohlc]], axis=1).max(axis=1)
            min_oc = pd.concat([o_s[valid_ohlc], c_s[valid_ohlc], h_s[valid_ohlc]], axis=1).min(axis=1)
            if (h_s[valid_ohlc] < max_oc).any() or (l_s[valid_ohlc] > min_oc).any():
                reasons.append("inverted_ohlc")

    # Missing recent candles or future-dated bar
    ref_now = (now_dt or dt.datetime.now(IST)).date()
    try:
        last_ts = pd.to_datetime(df.index[-1])
        last_date = last_ts.date()
        if last_date > ref_now:
            reasons.append("future_bar")
        elif (ref_now - last_date).days > max_stale_days:
            reasons.append("missing_recent_candles")
    except Exception:
        reasons.append("missing_recent_candles")

    # Volume validation on latest bar (finite, non-negative, not missing)
    vol_col = cols.get("volume")
    if vol_col is not None:
        raw_vols = pd.to_numeric(df[vol_col], errors="coerce")
        last_v = raw_vols.iloc[-1] if not raw_vols.empty else float("nan")
        if pd.isna(last_v) or last_v in (float("inf"), float("-inf")):
            reasons.append("invalid_volume")
        elif float(last_v) < 0.0:
            reasons.append("negative_volume")
        elif float(last_v) == 0.0:
            reasons.append("zero_volume")

    # One-day jumps & suspected unadjusted split/bonus
    if len(closes) >= 2:
        arr = closes.to_numpy(dtype=float)
        prev = arr[:-1]
        cur = arr[1:]
        valid_mask = prev > 0
        if valid_mask.any():
            pct = ((cur[valid_mask] / prev[valid_mask]) - 1.0) * 100.0
            min_pct = float(pct.min())
            max_pct = float(pct.max())
            # 2:1 / 3:1 / 5:1 / 10:1 unadjusted split or 1:1 bonus shows ~ -45% to -90% drop
            if min_pct <= -45.0:
                reasons.append("suspected_split_or_bonus")
            if max(abs(min_pct), abs(max_pct)) >= max_one_day_jump_pct and "suspected_split_or_bonus" not in reasons:
                reasons.append("suspicious_jump")

    # Optional secondary source (e.g. NSE Bhavcopy) close cross-check
    if reference_close is not None and reference_close > 0:
        latest_close = float(closes.iloc[-1])
        if abs(latest_close / float(reference_close) - 1.0) > 0.05:
            reasons.append("source_disagreement")

    return len(reasons) == 0, reasons


def validate_close_matrix(
    close_df: pd.DataFrame,
    reference_close_map: Optional[Dict[str, float]] = None,
    max_one_day_jump_pct: float = 45.0,
    max_stale_days: int = 10,
    broad_failure_ratio: float = 0.25,
    now_dt: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Validate a close matrix (date x symbol) and filter out flagged symbols."""
    if close_df is None or close_df.empty:
        return {
            "clean_df": close_df,
            "total_checked": 0,
            "flagged_symbols": {},
            "broad_failure": True,
        }

    ref_map = {str(k).upper(): float(v) for k, v in (reference_close_map or {}).items() if v is not None}
    keep_cols: List[str] = []
    flagged: Dict[str, List[str]] = {}

    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        sub = pd.DataFrame({"close": ser})
        ok, reasons = validate_ohlcv_frame(
            str(sym),
            sub,
            reference_close=ref_map.get(str(sym).upper()),
            max_one_day_jump_pct=max_one_day_jump_pct,
            max_stale_days=max_stale_days,
            now_dt=now_dt,
        )
        if ok:
            keep_cols.append(sym)
        else:
            flagged[str(sym)] = reasons

    total = len(close_df.columns)
    broad_failure = total > 0 and (len(flagged) / total) > broad_failure_ratio
    clean_df = close_df[keep_cols] if keep_cols else close_df.iloc[:, :0]
    return {
        "clean_df": clean_df,
        "total_checked": total,
        "flagged_symbols": flagged,
        "broad_failure": broad_failure,
    }
