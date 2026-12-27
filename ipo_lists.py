#!/usr/bin/env python3
"""
Stage 1: IPO Lists generator for TradeMatrix (?view=ipo_base).

Classifies young IPOs (listed < 1 year) into three mutually exclusive lists
in strict priority order:
  1. avoid — latest close < listing-day close
  2. ready — latest close >= listing-day close AND 10-session high-low range <= 8%
  3. watch — latest close >= listing-day close AND >= 10% below highest close since listing

Stocks matching none of these stay out of the three cards.
Never guesses or invents missing data; preserves last good output on error.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import pandas as pd
import requests

from providers import IST

log = logging.getLogger("ipo_lists")

DEFAULT_CONFIG_PATH = Path("ipo_lists_config.json")
DEFAULT_LIST_PATH = Path("docs/data/lists/young_ipo_symbols.txt")
DEFAULT_META_PATH = Path("docs/data/lists/young_ipo_meta.json")
DEFAULT_CACHE_DIR = Path("cache/yfinance")
DEFAULT_SECTOR_DIR = Path("docs/data/sector")
DEFAULT_EARNINGS_PATH = Path("cache/earnings.json")
DEFAULT_LOCKIN_PATH = Path("docs/data/lockin_dates.json")
DEFAULT_OUT_PATH = Path("docs/data/ipo_lists.json")
DEFAULT_HISTORY_PATH = Path("docs/data/ipo_lists_history.json")
DEFAULT_HOLIDAYS_PATH = Path("nse_holidays.json")
MAX_HISTORY_SNAPSHOTS = 365

NSE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json,text/csv,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/",
}


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "max_listing_days": 365,
        "ready_lookback_sessions": 10,
        "ready_max_range_pct": 8.0,
        "ready_range_basis": "low",
        "watch_pullback_pct": 10.0,
        "lockin_recent_days": 7,
        "top_momentum_ranks": 7,
        "results_lookahead_days": 120,
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
    }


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


def _parse_iso_date(raw: Any) -> Optional[dt.date]:
    s = str(raw or "").strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d-%B-%Y", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(s[:11], fmt).date()
        except ValueError:
            continue
    return None


def _fmt_dd_mon(d: dt.date) -> str:
    return d.strftime("%d %b")


def fetch_and_save_equity_listing_dates(
    meta_path: Path = DEFAULT_META_PATH,
    url: str = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
    timeout: int = 15,
) -> Dict[str, str]:
    """Fetch official NSE EQUITY_L.csv listing dates and persist young_ipo_meta.json."""
    existing = _read_json(meta_path, {})
    if not isinstance(existing, dict):
        existing = {}

    try:
        r = requests.get(url, headers=NSE_HEADERS, timeout=timeout)
        if not r.ok or "SYMBOL" not in r.text[:200].upper():
            log.warning("EQUITY_L.csv fetch returned status %s; keeping existing meta", r.status_code)
            return existing
        parsed: Dict[str, str] = {}
        for row in csv.DictReader(io.StringIO(r.text)):
            norm = {str(k or "").strip().upper(): str(v or "").strip() for k, v in row.items()}
            sym = norm.get("SYMBOL", "").upper()
            ser = norm.get("SERIES", "").upper()
            dt_raw = norm.get("DATE OF LISTING", "")
            if not sym or ser not in ("EQ", "BE", "BZ", "SM", "ST"):
                continue
            d = _parse_iso_date(dt_raw)
            if d and (sym not in parsed or ser == "EQ"):
                parsed[sym] = d.isoformat()
        if parsed:
            merged = dict(existing)
            merged.update(parsed)
            meta_path.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write_json(meta_path, merged)
            return merged
    except Exception as exc:
        log.warning("EQUITY_L.csv fetch failed (%s); keeping existing meta", exc)
    return existing


def fetch_nse_results_dates(
    cfg: Dict[str, Any],
    today: dt.date,
    timeout: int = 12,
) -> Dict[str, str]:
    """Fetch announced results dates from NSE event-calendar / board meetings (best-effort)."""
    out: Dict[str, str] = {}
    lookahead = int(cfg.get("results_lookahead_days", 120))
    cutoff_hi = today + dt.timedelta(days=lookahead)
    s = requests.Session()
    s.headers.update(NSE_HEADERS)

    for url_key, sym_field, date_field, purpose_fields in (
        ("nse_event_calendar_url", "symbol", "date", ("purpose", "bm_desc")),
        ("nse_board_meetings_url", "bm_symbol", "bm_date", ("bm_purpose", "bm_desc")),
    ):
        url = str(cfg.get(url_key) or "").strip()
        if not url:
            continue
        try:
            r = s.get(url, timeout=timeout)
            if not r.ok:
                continue
            items = r.json()
            if not isinstance(items, list):
                continue
            for it in items:
                if not isinstance(it, dict):
                    continue
                sym = str(it.get(sym_field) or "").strip().upper()
                if not sym:
                    continue
                blob = " ".join(str(it.get(f) or "") for f in purpose_fields).lower()
                if not any(k in blob for k in ("financial result", "results", "quarterly", "audited", "unaudited")):
                    continue
                d = _parse_iso_date(it.get(date_field))
                if d and today <= d <= cutoff_hi:
                    prev = _parse_iso_date(out.get(sym))
                    if prev is None or d < prev:
                        out[sym] = d.isoformat()
        except Exception as exc:
            log.warning("NSE %s fetch skipped (%s)", url_key, exc)
    return out


def pick_nearest_lockin(
    dates_raw: Any,
    today: dt.date,
    recent_days: int = 7,
) -> Optional[dt.date]:
    """Return nearest anchor lock-in expiry that is upcoming or within the last `recent_days` days."""
    if not dates_raw:
        return None
    if isinstance(dates_raw, str):
        candidates_raw = [dates_raw]
    elif isinstance(dates_raw, list):
        candidates_raw = dates_raw
    else:
        return None

    min_date = today - dt.timedelta(days=recent_days)
    valid = []
    for raw in candidates_raw:
        d = _parse_iso_date(raw)
        if d and d >= min_date:
            valid.append(d)
    if not valid:
        return None
    # Prefer upcoming (today or later) closest first; otherwise most recent past date
    upcoming = sorted(d for d in valid if d >= today)
    if upcoming:
        return upcoming[0]
    return max(valid)


def _normalize_daily_bars(
    df: pd.DataFrame,
    listing_date: Optional[dt.date],
    asof_date: Optional[dt.date] = None,
) -> List[Dict[str, Any]]:
    if df is None or df.empty:
        return []
    cols = {str(c).lower().strip(): c for c in df.columns}
    if not all(k in cols for k in ("high", "low", "close")):
        return []
    out: List[Dict[str, Any]] = []
    seen_dates = set()
    for idx, row in df.iterrows():
        try:
            d = pd.Timestamp(idx).date()
        except Exception:
            continue
        ds = d.isoformat()
        if ds in seen_dates:
            continue
        if listing_date and d < listing_date:
            continue
        if asof_date and d > asof_date:
            continue
        hi = row[cols["high"]]
        lo = row[cols["low"]]
        cl = row[cols["close"]]
        if pd.isna(hi) or pd.isna(lo) or pd.isna(cl):
            continue
        try:
            hi_f, lo_f, cl_f = float(hi), float(lo), float(cl)
        except (TypeError, ValueError):
            continue
        import math as _m
        if not all(_m.isfinite(x) and x > 0 for x in (hi_f, lo_f, cl_f)):
            continue
        if hi_f < lo_f or cl_f > hi_f or cl_f < lo_f:
            continue
        seen_dates.add(ds)
        out.append({
            "date": ds,
            "high": hi_f,
            "low": lo_f,
            "close": cl_f,
        })
    out.sort(key=lambda b: b["date"])
    return out


def classify_ipo_stock(
    symbol: str,
    bars: List[Dict[str, Any]],
    cfg: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """
    Apply Stage 1 rules in strict priority order:
      1. avoid — latest close < listing-day close
      2. ready — latest close >= listing-day close AND N-session high-low range <= max_range_pct
      3. watch — latest close >= listing-day close AND >= watch_pullback_pct below highest close
    Returns dict with list assignment and metrics, or None if stock matches none.
    """
    if not bars:
        return None
    listing_close = float(bars[0]["close"])
    if listing_close <= 0:
        return None
    latest = bars[-1]
    latest_close = float(latest["close"])
    highest_close = max(float(b["close"]) for b in bars)
    vs_listing_raw = (latest_close / listing_close - 1.0) * 100.0
    off_high_raw = (latest_close / highest_close - 1.0) * 100.0 if highest_close > 0 else 0.0
    vs_listing_pct = round(vs_listing_raw, 2)
    off_high_pct = round(off_high_raw, 2)

    lookback = int(cfg.get("ready_lookback_sessions", 10))
    max_rng = float(cfg.get("ready_max_range_pct", 8.0))
    basis = str(cfg.get("ready_range_basis", "low")).lower()
    watch_pb = float(cfg.get("watch_pullback_pct", 10.0))

    range_10d_raw: Optional[float] = None
    range_10d_pct: Optional[float] = None
    if len(bars) >= lookback:
        win = bars[-lookback:]
        hi_w = max(float(b["high"]) for b in win)
        lo_w = min(float(b["low"]) for b in win)
        denom = lo_w if basis == "low" else (hi_w if basis == "high" else latest_close)
        if denom > 0:
            range_10d_raw = (hi_w - lo_w) / denom * 100.0
            range_10d_pct = round(range_10d_raw, 2)

    if latest_close < listing_close:
        bucket = "avoid"
        note = "Below its listing-day price — not swing material now."
    elif range_10d_raw is not None and range_10d_raw <= max_rng:
        bucket = "ready"
        note = f"Above listing with a tight {range_10d_pct:.1f}% {lookback}-session range."
    elif off_high_raw <= -watch_pb:
        bucket = "watch"
        note = "Above listing, but pulled back from its high. Wait for a new tight range."
    else:
        return None

    return {
        "symbol": symbol,
        "list": bucket,
        "note": note,
        "close": round(latest_close, 2),
        "listing_close": round(listing_close, 2),
        "vs_listing_pct": vs_listing_pct,
        "highest_close": round(highest_close, 2),
        "off_high_pct": off_high_pct,
        "range_10d_pct": range_10d_pct,
        "sessions": len(bars),
        "last_date": latest["date"],
    }


def build_ipo_lists_payload(
    cfg: Optional[Dict[str, Any]] = None,
    list_path: Path = DEFAULT_LIST_PATH,
    meta_path: Path = DEFAULT_META_PATH,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    sector_dir: Path = DEFAULT_SECTOR_DIR,
    earnings_path: Path = DEFAULT_EARNINGS_PATH,
    lockin_path: Path = DEFAULT_LOCKIN_PATH,
    today: Optional[dt.date] = None,
    fetch_live_meta: bool = True,
    fetch_live_results: bool = True,
) -> Dict[str, Any]:
    cfg = cfg or load_config()
    now_ist = dt.datetime.now(IST)
    today_d = today or now_ist.date()
    max_days = int(cfg.get("max_listing_days", 365))
    lockin_recent = int(cfg.get("lockin_recent_days", 7))
    top_n = int(cfg.get("top_momentum_ranks", 7))

    # Load listing dates (prefer live NSE EQUITY_L.csv, fall back to cached young_ipo_meta.json)
    if fetch_live_meta:
        meta_dates = fetch_and_save_equity_listing_dates(
            meta_path=meta_path,
            url=str(cfg.get("nse_equity_csv_url") or "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"),
        )
    else:
        meta_dates = _read_json(meta_path, {}) or {}

    # Candidate symbols: union of young_ipo_symbols.txt and any EQUITY_L symbol listed < 1 year ago
    candidates: Set[str] = set()
    if list_path.exists():
        for ln in list_path.read_text(encoding="utf-8").splitlines():
            s = ln.strip().upper()
            if s and not s.startswith("#"):
                candidates.add(s)
    for sym, iso_dt in meta_dates.items():
        d = _parse_iso_date(iso_dt)
        if d and 0 <= (today_d - d).days < max_days:
            candidates.add(sym.upper())

    # Supporting data maps (real only; hide badge if absent)
    sector_map = (_read_json(sector_dir / "sector_map.json", {}) or {}).get("symbols") or {}
    rs_map = (_read_json(sector_dir / "rs.json", {}) or {}).get("stocks") or {}
    bands_map = (_read_json(sector_dir / "price_bands.json", {}) or {}).get("bands") or {}
    sectors_data = _read_json(sector_dir / "sectors.json", {}) or {}
    top_inds: Set[str] = {
        str(x.get("sector") or "").strip().lower()
        for x in (sectors_data.get("top_sectors") or [])[:top_n]
        if x.get("sector")
    }
    lookup_by_sym = sectors_data.get("lookup_by_symbol") or {}

    earnings_cache = _read_json(earnings_path, {}) or {}
    results_dates: Dict[str, str] = {}
    lookahead = int(cfg.get("results_lookahead_days", 120))
    cutoff_hi = today_d + dt.timedelta(days=lookahead)
    for sym, entry in earnings_cache.items():
        d = _parse_iso_date((entry or {}).get("date") if isinstance(entry, dict) else entry)
        if d and today_d <= d <= cutoff_hi:
            results_dates[sym.upper()] = d.isoformat()
    if fetch_live_results:
        live_res = fetch_nse_results_dates(cfg, today_d)
        for sym, iso_dt in live_res.items():
            d_live = _parse_iso_date(iso_dt)
            d_old = _parse_iso_date(results_dates.get(sym))
            if d_live and (d_old is None or d_live < d_old):
                results_dates[sym] = d_live.isoformat()

    lockin_raw = (_read_json(lockin_path, {}) or {}).get("dates") or {}

    lists: Dict[str, List[Dict[str, Any]]] = {"avoid": [], "ready": [], "watch": []}
    evaluated = 0
    skipped_no_bars = 0
    skipped_older = 0

    for sym in sorted(candidates):
        ld = _parse_iso_date(meta_dates.get(sym))
        pq_path = cache_dir / f"{sym}_1d.parquet"
        if not pq_path.exists():
            skipped_no_bars += 1
            continue
        if ld is not None:
            age_days = (today_d - ld).days
            if age_days < 0 or age_days >= max_days:
                skipped_older += 1
                continue
        try:
            df = pd.read_parquet(pq_path)
        except Exception:
            skipped_no_bars += 1
            continue

        bars = _normalize_daily_bars(df, ld, asof_date=today_d)
        if not bars:
            skipped_no_bars += 1
            continue
        if ld is None:
            # Skip if we can't verify < 1Y from listing date or bar history
            first_bar_d = _parse_iso_date(bars[0]["date"])
            if not first_bar_d or (today_d - first_bar_d).days >= max_days:
                skipped_older += 1
                continue
            listing_date_iso = bars[0]["date"]
            listing_date_src = "first_bar"
        else:
            listing_date_iso = ld.isoformat()
            listing_date_src = "nse"

        evaluated += 1
        classified = classify_ipo_stock(sym, bars, cfg)
        if not classified:
            continue

        sm = sector_map.get(sym) or {}
        ind = str(sm.get("industry") or "").strip()
        if ind == "Other":
            ind = ""
        lk = lookup_by_sym.get(sym) or {}
        in_top7 = bool(lk.get("in_top7")) or (bool(ind) and ind.lower() in top_inds)

        rs_entry = rs_map.get(sym) or {}
        rs_val = rs_entry.get("rs")
        rs_int = int(rs_val) if rs_val is not None and str(rs_val).strip() != "" else None
        band_val = bands_map.get(sym)
        band_int = int(band_val) if band_val is not None and str(band_val).strip() != "" else None

        res_d = _parse_iso_date(results_dates.get(sym))
        lock_d = pick_nearest_lockin(lockin_raw.get(sym), today_d, recent_days=lockin_recent)

        classified.update({
            "listing_date": listing_date_iso,
            "listing_date_label": _fmt_dd_mon(_parse_iso_date(listing_date_iso)) + f" {listing_date_iso[:4]}",
            "listing_date_source": listing_date_src,
            # M-63: Explicitly flag whether listing date came from NSE official file vs first_bar inference
            "listing_date_verified": listing_date_src == "nse",
            "industry": ind or None,
            "sector": str(sm.get("sector") or "") or None,
            "rs": rs_int,
            "circuit_band": band_int,
            "momentum_group": in_top7,
            "results_date": res_d.isoformat() if res_d else None,
            "results_label": f"Results {_fmt_dd_mon(res_d)}" if res_d else None,
            "lockin_date": lock_d.isoformat() if lock_d else None,
            "lockin_label": f"Lock-in – {_fmt_dd_mon(lock_d)}" if lock_d else None,
        })
        lists[classified["list"]].append(classified)

    # Sort each list cleanly: momentum group first, newest listing first, then symbol
    lists["avoid"].sort(key=lambda r: (r["vs_listing_pct"], r["symbol"]))
    lists["ready"].sort(key=lambda r: (-(1 if r["momentum_group"] else 0), r["range_10d_pct"] if r["range_10d_pct"] is not None else 999, r["symbol"]))
    lists["watch"].sort(key=lambda r: (-(1 if r["momentum_group"] else 0), r["off_high_pct"], r["symbol"]))

    return {
        "asof": today_d.isoformat(),
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "disclaimer": cfg.get("disclaimer") or "Education only, not investment advice, not SEBI-registered.",
        "universe_evaluated": evaluated,
        "skipped_no_bars": skipped_no_bars,
        "skipped_older": skipped_older,
        "config": {
            "max_listing_days": max_days,
            "ready_lookback_sessions": int(cfg.get("ready_lookback_sessions", 10)),
            "ready_max_range_pct": float(cfg.get("ready_max_range_pct", 8.0)),
            "ready_range_basis": str(cfg.get("ready_range_basis", "low")),
            "watch_pullback_pct": float(cfg.get("watch_pullback_pct", 10.0)),
            "lockin_recent_days": lockin_recent,
        },
        "counts": {k: len(v) for k, v in lists.items()},
        "lists": lists,
    }


def _load_holidays(path: Path = DEFAULT_HOLIDAYS_PATH) -> Set[str]:
    """Load NSE holiday ISO date strings from nse_holidays.json."""
    raw = _read_json(path, {})
    out: Set[str] = set()
    if isinstance(raw, list):
        out.update(str(x).strip()[:10] for x in raw if x)
    elif isinstance(raw, dict):
        for v in raw.values():
            if isinstance(v, list):
                out.update(str(x).strip()[:10] for x in v if x)
    return out


def is_trading_day(d: dt.date, holidays: Set[str]) -> bool:
    return d.weekday() < 5 and d.isoformat() not in holidays


def _snapshot_items_from_lists(lists: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Dict[str, Any]]:
    items: Dict[str, Dict[str, Any]] = {}
    for bucket in ("avoid", "ready", "watch"):
        for r in lists.get(bucket) or []:
            sym = str(r.get("symbol") or "").upper()
            if not sym:
                continue
            items[sym] = {
                "list": bucket,
                "close": r.get("close"),
            }
    return items


def _diff_snapshots(
    prev_snap: Dict[str, Any],
    cur_snap: Dict[str, Any],
) -> Dict[str, Any]:
    prev_items = prev_snap.get("items") or {}
    cur_items = cur_snap.get("items") or {}
    added: List[Dict[str, Any]] = []
    removed: List[Dict[str, Any]] = []
    moved: List[Dict[str, Any]] = []

    for sym in sorted(set(prev_items) | set(cur_items)):
        p = prev_items.get(sym)
        c = cur_items.get(sym)
        if c and not p:
            added.append({"symbol": sym, "to": c["list"], "close": c.get("close")})
        elif p and not c:
            removed.append({"symbol": sym, "from": p["list"], "prev_close": p.get("close")})
        elif p and c and p.get("list") != c.get("list"):
            moved.append({
                "symbol": sym,
                "from": p["list"],
                "to": c["list"],
                "prev_close": p.get("close"),
                "close": c.get("close"),
            })

    return {
        "date": cur_snap.get("date"),
        "prev_date": prev_snap.get("date"),
        "is_first_day": False,
        "skipped_holiday": False,
        "added": added,
        "removed": removed,
        "moved": moved,
    }


def update_ipo_lists_history(
    payload: Dict[str, Any],
    history_path: Path = DEFAULT_HISTORY_PATH,
    holidays_path: Path = DEFAULT_HOLIDAYS_PATH,
    snapshot_date: Optional[dt.date] = None,
) -> Dict[str, Any]:
    """
    Save a dated snapshot of Avoid / Ready / Watch with closing prices and compute
    'What changed today'. Handles:
      - NSE holidays / weekends (skips writing a new snapshot)
      - Repeat same-day runs (idempotently replaces existing snapshot for that date)
      - First day (no prior snapshot -> is_first_day=True, empty diffs)
    """
    lists = payload.get("lists") or {"avoid": [], "ready": [], "watch": []}
    if snapshot_date is None:
        all_dates = [
            _parse_iso_date(r.get("last_date"))
            for bucket in ("avoid", "ready", "watch")
            for r in (lists.get(bucket) or [])
        ]
        valid_dates = [d for d in all_dates if d is not None]
        snap_d = max(valid_dates) if valid_dates else _parse_iso_date(payload.get("asof")) or dt.datetime.now(IST).date()
    else:
        snap_d = snapshot_date

    holidays = _load_holidays(holidays_path)
    hist = _read_json(history_path, {})
    snaps: List[Dict[str, Any]] = [
        s for s in ((hist or {}).get("snapshots") or [])
        if isinstance(s, dict) and s.get("date")
    ]
    snaps.sort(key=lambda s: str(s["date"]))

    # Skip weekends / NSE holidays cleanly without inventing a snapshot
    if not is_trading_day(snap_d, holidays):
        if len(snaps) >= 2:
            changes = _diff_snapshots(snaps[-2], snaps[-1])
            changes["skipped_holiday"] = True
            changes["holiday_date"] = snap_d.isoformat()
        else:
            changes = {
                "date": snaps[-1]["date"] if snaps else snap_d.isoformat(),
                "prev_date": None,
                "is_first_day": len(snaps) <= 1,
                "skipped_holiday": True,
                "holiday_date": snap_d.isoformat(),
                "added": [],
                "removed": [],
                "moved": [],
            }
        return {"changes": changes, "history_days_count": len(snaps), "snapshot_date": snaps[-1]["date"] if snaps else None}

    snap_iso = snap_d.isoformat()
    cur_items = _snapshot_items_from_lists(lists)
    cur_snap = {
        "date": snap_iso,
        "counts": {k: len(lists.get(k) or []) for k in ("avoid", "ready", "watch")},
        "items": cur_items,
    }

    # Guard against empty/failed payload overwriting an existing valid same-day snapshot (H-50)
    existing_same = next((s for s in snaps if str(s["date"]) == snap_iso), None)
    if existing_same is not None and (existing_same.get("items") or {}) and not cur_items:
        log.warning("Refusing to overwrite non-empty IPO list snapshot for %s with empty payload", snap_iso)
        return {
            "changes": {"date": snap_iso, "skipped_empty_overwrite": True, "added": [], "removed": [], "moved": []},
            "history_days_count": len(snaps),
            "snapshot_date": snap_iso,
        }

    # Idempotent repeat run: replace existing snapshot for snap_iso if present
    snaps = [s for s in snaps if str(s["date"]) != snap_iso]
    snaps.append(cur_snap)
    snaps.sort(key=lambda s: str(s["date"]))
    if len(snaps) > MAX_HISTORY_SNAPSHOTS:
        snaps = snaps[-MAX_HISTORY_SNAPSHOTS:]

    _atomic_write_json(
        history_path,
        {
            "version": 1,
            "updated_at_ist": payload.get("updated_at_ist"),
            "snapshots": snaps,
        },
    )

    prev_candidates = [s for s in snaps if str(s["date"]) < snap_iso]
    if not prev_candidates:
        changes = {
            "date": snap_iso,
            "prev_date": None,
            "is_first_day": True,
            "skipped_holiday": False,
            "added": [],
            "removed": [],
            "moved": [],
        }
    else:
        changes = _diff_snapshots(prev_candidates[-1], cur_snap)

    return {"changes": changes, "history_days_count": len(snaps), "snapshot_date": snap_iso}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description="Build Stage 1+2 IPO Lists (Avoid / Ready / Watch) & daily history.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--history", type=Path, default=DEFAULT_HISTORY_PATH)
    parser.add_argument("--holidays", type=Path, default=DEFAULT_HOLIDAYS_PATH)
    parser.add_argument("--date", type=str, default=None, help="Override snapshot date (YYYY-MM-DD).")
    parser.add_argument("--no-live-fetch", action="store_true", help="Skip live NSE fetches; use cached files only.")
    args = parser.parse_args()

    cfg = load_config(args.config)
    payload = build_ipo_lists_payload(
        cfg=cfg,
        fetch_live_meta=not args.no_live_fetch,
        fetch_live_results=not args.no_live_fetch,
    )
    if payload["universe_evaluated"] == 0 and args.out.exists():
        log.warning("Zero IPOs evaluated; keeping last good %s", args.out)
        return
    snap_override = _parse_iso_date(args.date) if args.date else None
    hist_res = update_ipo_lists_history(
        payload,
        history_path=args.history,
        holidays_path=args.holidays,
        snapshot_date=snap_override,
    )
    payload["snapshot_date"] = hist_res["snapshot_date"]
    payload["history_days_count"] = hist_res["history_days_count"]
    payload["changes"] = hist_res["changes"]
    _atomic_write_json(args.out, payload)
    ch = hist_res["changes"]
    print(
        f"Saved {args.out}: evaluated={payload['universe_evaluated']} counts={payload['counts']} | "
        f"snapshot={hist_res['snapshot_date']} days={hist_res['history_days_count']} | "
        f"added={len(ch['added'])} moved={len(ch['moved'])} removed={len(ch['removed'])}"
    )


if __name__ == "__main__":
    main()
