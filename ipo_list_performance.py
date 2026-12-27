#!/usr/bin/env python3
"""
Stage 6: IPO List Performance tracker for Track Record (?view=outcomes).

Measures forward 5- and 10-session close-to-close returns strictly after a stock
ENTERS Ready, Watch, or Avoid in docs/data/ipo_lists_history.json.

Rules:
- Uses real recorded snapshots + real daily OHLCV closes ONLY (no invented backfill).
- Includes stocks that later left a list.
- Marks unfinished horizons (< 5 or < 10 sessions after entry) as pending (None).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import statistics
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

from providers import IST

log = logging.getLogger("ipo_list_performance")

DEFAULT_HISTORY_PATH = Path("docs/data/ipo_lists_history.json")
DEFAULT_CACHE_DIR = Path("cache/yfinance")
DEFAULT_OUT_PATH = Path("docs/data/ipo_lists_perf.json")


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def _read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _load_close_series(sym: str, cache_dir: Path, snap_closes: Dict[str, List[Tuple[str, float]]]) -> List[Tuple[str, float]]:
    """Load real ascending (date_iso, close) series from parquet cache, falling back to snapshot closes."""
    pq = cache_dir / f"{sym}_1d.parquet"
    pts: Dict[str, float] = {}
    if pq.exists():
        try:
            df = pd.read_parquet(pq)
            cols = {str(c).lower().strip(): c for c in df.columns}
            if "close" in cols:
                c_col = cols["close"]
                for idx, val in df[c_col].items():
                    if pd.isna(val):
                        continue
                    f = float(val)
                    if f > 0:
                        pts[pd.Timestamp(idx).date().isoformat()] = f
        except Exception:
            pass
    for d_iso, cl in snap_closes.get(sym, []):
        if d_iso not in pts and cl and cl > 0:
            pts[d_iso] = float(cl)
    return sorted(pts.items(), key=lambda x: x[0])


def _summarize_returns(vals: List[Optional[float]]) -> Dict[str, Any]:
    done = [float(v) for v in vals if v is not None]
    pending = len(vals) - len(done)
    if not done:
        return {
            "total": len(vals),
            "completed": 0,
            "pending": pending,
            "positive_pct": None,
            "avg_pct": None,
            "median_pct": None,
        }
    pos = sum(1 for v in done if v > 0)
    return {
        "total": len(vals),
        "completed": len(done),
        "pending": pending,
        "positive_pct": round(pos / len(done) * 100.0, 1),
        "avg_pct": round(sum(done) / len(done), 2),
        "median_pct": round(statistics.median(done), 2),
        "low_sample": len(done) < 15,
    }


def compute_list_performance(
    history_data: Dict[str, Any],
    cache_dir: Path = DEFAULT_CACHE_DIR,
    horizons: Tuple[int, int] = (5, 10),
    price_series_override: Optional[Dict[str, List[Tuple[str, float]]]] = None,
) -> Dict[str, Any]:
    """Compute forward 5- and 10-session returns after entering Ready, Watch, or Avoid."""
    now_ist = dt.datetime.now(IST)
    snaps = sorted(
        [s for s in ((history_data or {}).get("snapshots") or []) if isinstance(s, dict) and s.get("date")],
        key=lambda s: str(s["date"]),
    )

    valid_horizons = tuple(sorted({int(h) for h in horizons if int(h) > 0}))
    if not valid_horizons:
        valid_horizons = (5, 10)
    if not snaps:
        empty_sum = _summarize_returns([])
        return {
            "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
            "history_days": 0,
            "first_snapshot_date": None,
            "latest_snapshot_date": None,
            "note": "No snapshot history yet. Forward returns begin accumulating after the first trading-day snapshot (no backfilled data).",
            "disclaimer": "Education only, not investment advice, not SEBI-registered.",
            "summary": {b: {f"{h}d": empty_sum for h in valid_horizons} for b in ("ready", "watch", "avoid")},
            "entries": [],
        }

    # Collect per-symbol snapshot closes as fallback
    snap_closes: Dict[str, List[Tuple[str, float]]] = {}
    for s in snaps:
        d_iso = str(s["date"])
        for sym, info in (s.get("items") or {}).items():
            cl = (info or {}).get("close")
            if cl is not None and float(cl) > 0:
                snap_closes.setdefault(str(sym).upper(), []).append((d_iso, float(cl)))

    # Identify every entry event (stock wasn't in that list in previous snapshot)
    latest_items = snaps[-1].get("items") or {}
    entries: List[Dict[str, Any]] = []
    prev_items: Dict[str, Any] = {}
    for s in snaps:
        d_iso = str(s["date"])
        cur_items = s.get("items") or {}
        for sym_raw, info in cur_items.items():
            sym = str(sym_raw).upper()
            bucket = str((info or {}).get("list") or "")
            if bucket not in ("ready", "watch", "avoid"):
                continue
            prev_bucket = str((prev_items.get(sym) or {}).get("list") or "")
            if prev_bucket != bucket:
                ec = (info or {}).get("close")
                if ec is not None and float(ec) > 0:
                    entries.append({
                        "symbol": sym,
                        "list": bucket,
                        "entry_date": d_iso,
                        "entry_close": round(float(ec), 2),
                        "still_in_list": str((latest_items.get(sym) or {}).get("list") or "") == bucket,
                    })
        prev_items = {str(k).upper(): v for k, v in cur_items.items()}

    # Compute real 5- and 10-session forward returns (even for stocks that later left the list!)
    series_cache: Dict[str, List[Tuple[str, float]]] = {}
    for e in entries:
        sym = e["symbol"]
        if price_series_override is not None:
            # Deduplicate by date so repeated rows cannot fake N trading sessions (H-51)
            by_date: Dict[str, float] = {}
            for d_raw, cl_raw in price_series_override.get(sym, []):
                try:
                    cl_f = float(cl_raw)
                    if cl_f > 0:
                        by_date[str(d_raw)[:10]] = cl_f
                except (TypeError, ValueError):
                    continue
            ser = sorted(by_date.items(), key=lambda x: x[0])
        else:
            if sym not in series_cache:
                series_cache[sym] = _load_close_series(sym, cache_dir, snap_closes)
            ser = series_cache[sym]

        future = [(d, cl) for d, cl in ser if d > e["entry_date"]]
        ec = float(e["entry_close"])
        for h in horizons:
            key = f"ret_{h}d_pct"
            if len(future) >= h and ec > 0:
                e[key] = round((future[h - 1][1] / ec - 1.0) * 100.0, 2)
                e[f"exit_{h}d_date"] = future[h - 1][0]
            else:
                e[key] = None
                e[f"exit_{h}d_date"] = None

    summary = {}
    for bucket in ("ready", "watch", "avoid"):
        b_rows = [e for e in entries if e["list"] == bucket]
        summary[bucket] = {
            f"{h}d": _summarize_returns([e.get(f"ret_{h}d_pct") for e in b_rows])
            for h in horizons
        }

    return {
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "history_days": len(snaps),
        "first_snapshot_date": snaps[0]["date"],
        "latest_snapshot_date": snaps[-1]["date"],
        "note": "Real forward returns measured from recorded snapshot entries only (no invented backfill). Stocks that later left a list remain included; unfinished horizons show Pending.",
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
        "summary": summary,
        "entries_count": len(entries),
        "entries": sorted(entries, key=lambda x: (x["entry_date"], x["list"], x["symbol"]), reverse=True)[:120],
    }


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description="Build Stage 6 IPO List Performance JSON.")
    parser.add_argument("--history", type=Path, default=DEFAULT_HISTORY_PATH)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    args = parser.parse_args()

    hist = _read_json(args.history, {}) or {}
    payload = compute_list_performance(hist, cache_dir=args.cache_dir)
    _atomic_write_json(args.out, payload)
    print(f"Saved {args.out}: days={payload['history_days']} entries={payload.get('entries_count', 0)}")


if __name__ == "__main__":
    main()
