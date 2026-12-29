#!/usr/bin/env python3
"""
Stage 5: Events Calendar exporter for TradeMatrix (?view=events).

Collects announced results dates and verified anchor lock-in expiries for the
next 30 days, deduplicates, groups chronologically by date, and writes
docs/data/events.json. Never invents or guesses missing dates.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from ipo_lists import _parse_iso_date, fetch_nse_results_dates, load_config as load_ipo_lists_cfg
from providers import IST

log = logging.getLogger("events_export")

DEFAULT_OUT_PATH = Path("docs/data/events.json")
DEFAULT_EARNINGS_PATH = Path("cache/earnings.json")
DEFAULT_LOCKIN_PATH = Path("docs/data/lockin_dates.json")
DEFAULT_IPO_LISTS_PATH = Path("docs/data/ipo_lists.json")
DEFAULT_SECTOR_DIR = Path("docs/data/sector")
DEFAULT_FNO_PATH = Path("docs/data/lists/fno_symbols.txt")
WINDOW_DAYS = 30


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


def _load_fno_set(path: Path = DEFAULT_FNO_PATH) -> Set[str]:
    if not path.exists():
        return set()
    try:
        return {
            ln.strip().upper()
            for ln in path.read_text(encoding="utf-8", errors="ignore").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        }
    except Exception:
        return set()


def build_events_payload(
    today: Optional[dt.date] = None,
    window_days: int = WINDOW_DAYS,
    earnings_path: Path = DEFAULT_EARNINGS_PATH,
    lockin_path: Path = DEFAULT_LOCKIN_PATH,
    ipo_lists_path: Path = DEFAULT_IPO_LISTS_PATH,
    sector_dir: Path = DEFAULT_SECTOR_DIR,
    fno_path: Path = DEFAULT_FNO_PATH,
    fetch_live: bool = True,
) -> Dict[str, Any]:
    now_ist = dt.datetime.now(IST)
    today_d = today or now_ist.date()
    end_d = today_d + dt.timedelta(days=window_days)

    fno_set = _load_fno_set(fno_path)

    smap = (_read_json(sector_dir / "sector_map.json", {}) or {}).get("symbols") or {}
    rs_map = (_read_json(sector_dir / "rs.json", {}) or {}).get("stocks") or {}
    bands_map = (_read_json(sector_dir / "price_bands.json", {}) or {}).get("bands") or {}
    sectors_data = _read_json(sector_dir / "sectors.json", {}) or {}
    top7_inds: Set[str] = {
        str(x.get("sector") or "").strip().lower()
        for x in (sectors_data.get("top_sectors") or [])[:7]
        if x.get("sector")
    }

    seen: Set[Tuple[str, str, str]] = set()
    raw_events: List[Dict[str, Any]] = []

    def _add(sym_raw: Any, d_obj: Optional[dt.date], ev_type: str, source: str, note: str = "") -> None:
        sym = str(sym_raw or "").strip().upper()
        if not sym or d_obj is None:
            return
        if not (today_d <= d_obj <= end_d):
            return
        key = (d_obj.isoformat(), sym, ev_type)
        if key in seen:
            return
        seen.add(key)

        sm = smap.get(sym) or {}
        ind = str(sm.get("industry") or "").strip()
        if ind == "Other":
            ind = ""
        rs_val = (rs_map.get(sym) or {}).get("rs")
        rs_int = int(rs_val) if rs_val is not None and str(rs_val).strip() != "" else None
        band_val = bands_map.get(sym)
        band_int = int(band_val) if band_val is not None and str(band_val).strip() != "" else None

        days_away = (d_obj - today_d).days
        raw_events.append({
            "date": d_obj.isoformat(),
            "symbol": sym,
            "type": ev_type,
            "source": source,
            "note": note,
            "days_left": days_away,
            "days_away": days_away,
            "is_fno": sym in fno_set,
            "industry": ind or None,
            "rs": rs_int,
            "circuit_band": band_int,
            "momentum_group": bool(ind and ind.lower() in top7_inds),
        })

    # 1. Results from cache/earnings.json
    earn_cache = _read_json(earnings_path, {}) or {}
    for sym, entry in earn_cache.items():
        d_raw = entry.get("date") if isinstance(entry, dict) else entry
        _add(sym, _parse_iso_date(d_raw), "results", "earnings_cache", "Announced / estimated results date")

    # 2. Results from ipo_lists.json (already merged with NSE event calendar)
    ipo_data = _read_json(ipo_lists_path, {}) or {}
    for bucket in ("avoid", "ready", "watch"):
        for r in (ipo_data.get("lists") or {}).get(bucket) or []:
            if r.get("results_date"):
                _add(r.get("symbol"), _parse_iso_date(r.get("results_date")), "results", "nse_event_calendar", "Quarterly / financial results")

    # 3. Live NSE event calendar + board meetings (best-effort)
    if fetch_live:
        try:
            cfg = load_ipo_lists_cfg()
            live_res = fetch_nse_results_dates(cfg, today_d)
            for sym, iso_dt in live_res.items():
                _add(sym, _parse_iso_date(iso_dt), "results", "nse_event_calendar", "Board meeting / financial results")
        except Exception as exc:
            log.warning("Live NSE event calendar fetch skipped (%s)", exc)

    # 4. Verified anchor lock-in expiries (no guessed dates)
    lockin_data = (_read_json(lockin_path, {}) or {}).get("dates") or {}
    for sym, dates_val in lockin_data.items():
        vals = [dates_val] if isinstance(dates_val, str) else (dates_val if isinstance(dates_val, list) else [])
        for raw_d in vals:
            _add(sym, _parse_iso_date(raw_d), "lockin", "verified_lockin", "Anchor lock-in expiry")

    # Prefer official NSE board meeting / event calendar results dates over estimated Yahoo cache dates
    official_result_syms = {
        e["symbol"]
        for e in raw_events
        if e.get("type") == "results" and e.get("source") == "nse_event_calendar"
    }
    if official_result_syms:
        raw_events = [
            e
            for e in raw_events
            if not (
                e.get("type") == "results"
                and e.get("source") == "earnings_cache"
                and e["symbol"] in official_result_syms
            )
        ]

    # Sort chronologically; within each date put F&O events first, then lock-in, then symbol
    raw_events.sort(key=lambda e: (e["date"], 0 if e.get("is_fno") else 1, 0 if e["type"] == "lockin" else 1, e["symbol"]))

    # Group chronologically by date
    groups_map: Dict[str, List[Dict[str, Any]]] = {}
    for ev in raw_events:
        groups_map.setdefault(ev["date"], []).append(ev)

    groups = []
    for d_iso in sorted(groups_map.keys()):
        d_obj = dt.date.fromisoformat(d_iso)
        days_left = (d_obj - today_d).days
        when = "Today" if days_left == 0 else ("Tomorrow" if days_left == 1 else f"In {days_left} days")
        groups.append({
            "date": d_iso,
            "label": d_obj.strftime("%a, %d %b %Y"),
            "when": when,
            "days_left": days_left,
            "events": groups_map[d_iso],
        })

    n_res = sum(1 for e in raw_events if e["type"] == "results")
    n_loc = sum(1 for e in raw_events if e["type"] == "lockin")
    fno_events = [e for e in raw_events if e.get("is_fno")]
    fno_summary = {
        "today": sum(1 for e in fno_events if int(e.get("days_away", 999)) == 0),
        "next_7d": sum(1 for e in fno_events if 0 <= int(e.get("days_away", 999)) <= 7),
        "total_30d": len(fno_events),
    }
    return {
        "asof": today_d.isoformat(),
        "end_date": end_d.isoformat(),
        "window_days": window_days,
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
        "counts": {"total": len(raw_events), "results": n_res, "lockin": n_loc, "fno": len(fno_events)},
        "fno_summary": fno_summary,
        "groups": groups,
    }


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description="Build Stage 5 Events Calendar JSON (next 30 days).")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--window-days", type=int, default=WINDOW_DAYS)
    parser.add_argument("--no-live-fetch", action="store_true")
    args = parser.parse_args()

    payload = build_events_payload(window_days=args.window_days, fetch_live=not args.no_live_fetch)
    _atomic_write_json(args.out, payload)
    print(f"Saved {args.out}: counts={payload['counts']} dates={len(payload['groups'])}")


if __name__ == "__main__":
    main()
