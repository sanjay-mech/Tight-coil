#!/usr/bin/env python3
"""
Sector Data Generator for Tight-Coil (NSE Public Feeds)
======================================================

Regenerates/refreshes daily files in ``docs/data/sector/`` using NSE public endpoints
(daily bhavcopy, 52-week high/low CSV, NSE ``allIndices``, index constituents, and
corporate announcements) following the same HTTP session, caching, and rate-limiting
patterns as ``providers.py``.

Important design rule:
- Never invent or synthesize numbers when an upstream feed is unavailable or requires
  multi-year proprietary history (such as JdK RRG trails or custom setup screens).
- Keep the existing seeded file (or field) untouched and log a warning when a live
  feed cannot be fetched.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests

from providers import IST, RateLimiter, now_ist

log = logging.getLogger("sector_export")

NSE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json,text/csv,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/",
}

NSE_ALL_INDICES_URL = "https://www.nseindia.com/api/allIndices"
NSE_CORP_ANN_URL = "https://www.nseindia.com/api/corporate-announcements?index=equities"
NSE_INDEX_CONSTITUENTS_URL = "https://www.nseindia.com/api/equity-stockIndices"
NSE_BHAV_URL_TMPL = "https://archives.nseindia.com/products/content/sec_bhavdata_full_{ddmmyyyy}.csv"
NSE_52W_URL_TMPL = "https://archives.nseindia.com/content/CM_52_wk_High_low_{ddmmyyyy}.csv"


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.replace(path)


def _read_existing_json(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def parse_bhavcopy_csv(text: str) -> Dict[str, Dict[str, Any]]:
    """
    Parse NSE ``sec_bhavdata_full_*.csv`` into ``{SYMBOL: {close, prev_close, chg_pct, series}}``.
    Filters for EQ / BE / SM equity series.
    """
    out: Dict[str, Dict[str, Any]] = {}
    reader = csv.DictReader(io.StringIO(text))
    for raw in reader:
        row = {str(k).strip().upper(): str(v or "").strip() for k, v in raw.items() if k}
        sym = row.get("SYMBOL", "").upper()
        series = row.get("SERIES", "").upper()
        if not sym or series not in {"EQ", "BE", "BZ", "SM", "ST"}:
            continue
        try:
            close = float(row.get("CLOSE_PRICE") or row.get("LAST_PRICE") or 0.0)
            prev = float(row.get("PREV_CLOSE") or 0.0)
        except ValueError:
            continue
        if close <= 0:
            continue
        chg_pct = ((close - prev) / prev * 100.0) if prev > 0 else 0.0
        # Prefer EQ over BE if duplicate symbol
        if sym in out and out[sym].get("series") == "EQ" and series != "EQ":
            continue
        out[sym] = {
            "close": round(close, 2),
            "prev_close": round(prev, 2),
            "chg_pct": round(chg_pct, 2),
            "series": series,
        }
    return out


def parse_52w_high_low_csv(text: str) -> Dict[str, int]:
    """
    Parse NSE ``CM_52_wk_High_low_*.csv`` (which contains a header disclaimer before column headers)
    to count fresh 52-week highs and lows hit on that date.
    """
    lines = text.splitlines()
    hdr_idx = -1
    for i, ln in enumerate(lines[:15]):
        up = ln.upper()
        if "SYMBOL" in up and ("52_WK_HIGH" in up or "NEW_52_WEEK_HIGH" in up or "52_WEEK_HIGH_DT" in up):
            hdr_idx = i
            break
    if hdr_idx < 0:
        return {}

    reader = csv.DictReader(io.StringIO("\n".join(lines[hdr_idx:])))
    highs = 0
    lows = 0
    for raw in reader:
        row = {str(k).strip().upper().replace('"', ""): str(v or "").strip().replace('"', "") for k, v in raw.items() if k}
        # NSE format includes high date / value; rows in daily file matching today's date or non-empty flag count as fresh 52W extremes
        hi_dt = row.get("NEW_52_WEEK_HIGH_DT") or row.get("52_WEEK_HIGH_DT") or ""
        lo_dt = row.get("NEW_52_WEEK_LOW_DT") or row.get("52_WEEK_LOW_DT") or ""
        if hi_dt and hi_dt != "-":
            highs += 1
        if lo_dt and lo_dt != "-":
            lows += 1
    return {"h52": highs, "l52": lows}


def build_symbol_sector_lookup(
    top_sectors: List[Dict[str, Any]],
    existing_lookup: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, Dict[str, Any]]:
    """
    Ensure every leader stock listed inside ``top_sectors`` is reflected in ``lookup_by_symbol``
    preserving any broader symbol mappings already on disk.
    """
    merged: Dict[str, Dict[str, Any]] = dict(existing_lookup or {})
    for sec in top_sectors:
        sec_name = str(sec.get("sector") or "")
        rank = sec.get("rank")
        score = sec.get("score")
        for st in sec.get("stocks") or []:
            sym = str(st.get("sym") or "").strip().upper()
            if not sym:
                continue
            merged[sym] = {
                "sector": sec_name,
                "rank": rank,
                "score": score,
                "in_top7": True,
            }
    return merged


def merge_corporate_announcements(
    existing_news: Dict[str, Any],
    api_rows: List[Dict[str, Any]],
    asof_ymd: str,
) -> Dict[str, Any]:
    """
    Merge fresh NSE corporate announcement JSON items into ``news.json`` schema
    without losing prior symbol history (caps 6 recent items per symbol).
    """
    items: Dict[str, List[List[str]]] = {
        k: list(v) for k, v in (existing_news.get("items") or {}).items()
    }
    for row in api_rows:
        sym = str(row.get("symbol") or "").strip().upper()
        if not sym:
            continue
        dt_str = str(row.get("an_dt") or row.get("sort_date") or asof_ymd).strip()
        desc = str(row.get("desc") or row.get("sm_name") or "").strip()
        att = str(row.get("attchmntText") or "").strip()
        headline = f"{desc}: {att}".strip(": ") if desc else att
        if not headline:
            continue
        url = str(row.get("attchmntFile") or "").strip()
        src = "NSE Exchange Filing"
        entry = [dt_str, headline[:220], src, url]
        cur = items.get(sym, [])
        if not any(x[1] == entry[1] and x[0] == entry[0] for x in cur):
            cur.insert(0, entry)
        items[sym] = cur[:6]

    return {
        "asof": asof_ymd,
        "updated": asof_ymd,
        "items": items,
    }


def parse_nse_all_indices(payload: Dict[str, Any], existing_indices: Dict[str, Any], asof_ymd: str) -> Dict[str, Any]:
    """
    Convert NSE ``/api/allIndices`` sector/thematic entries into tight-coil ``indices.json``.
    Preserves existing Sector Desk composite score/near_52w/note when already ranked unless
    recomputed cleanly.
    """
    data_rows = payload.get("data") or []
    prev_by_name = {
        str(x.get("sector") or "").strip().lower(): x
        for x in (existing_indices.get("indices") or [])
    }
    sector_rows: List[Dict[str, Any]] = []
    for r in data_rows:
        cat = str(r.get("key") or "").upper()
        idx_name = str(r.get("index") or r.get("indexSymbol") or "").strip()
        if not idx_name or ("SECTOR" not in cat and "THEMATIC" not in cat and not idx_name.upper().startswith("NIFTY ")):
            continue
        if idx_name.upper() in {"NIFTY 50", "NIFTY NEXT 50", "NIFTY 100", "NIFTY 200", "NIFTY 500", "INDIA VIX"}:
            continue
        prev = prev_by_name.get(idx_name.lower(), {})
        pct_1d = r.get("percentChange")
        pct_1w = r.get("perChange30d")  # note: NSE allIndices exposes 30d & 365d directly
        pct_1y = r.get("perChange365d")
        adv = r.get("advances")
        dec = r.get("declines")
        up_down = f"{adv}/{dec}" if adv is not None and dec is not None else prev.get("up_down", "-")
        yh = r.get("yearHigh")
        last = r.get("last")
        under_high = None
        try:
            if yh and last and float(yh) > 0:
                under_high = round(((float(last) - float(yh)) / float(yh)) * 100.0, 2)
        except (TypeError, ValueError):
            under_high = prev.get("under_high_pct")

        sector_rows.append({
            "rank": prev.get("rank", 999),
            "delta": prev.get("delta", 0),
            "was_rank": prev.get("was_rank"),
            "note": prev.get("note", ""),
            "sector": idx_name,
            "parent_sector": prev.get("parent_sector", ""),
            "score": prev.get("score"),
            "near_52w": prev.get("near_52w", "-"),
            "ret_1d_pct": round(float(pct_1d), 2) if pct_1d is not None else prev.get("ret_1d_pct"),
            "ret_1w_pct": prev.get("ret_1w_pct"),  # TODO(sector_export): compute 5-session return from NSE index historical archive
            "ret_1m_pct": round(float(pct_1w), 2) if pct_1w is not None else prev.get("ret_1m_pct"),
            "ret_1y_pct": round(float(pct_1y), 2) if pct_1y is not None else prev.get("ret_1y_pct"),
            "under_high_pct": under_high if under_high is not None else prev.get("under_high_pct"),
            "up_down": up_down,
        })

    if not sector_rows:
        return existing_indices

    # Keep only indices matching tracked Sector Desk list if already seeded, else take top NSE sector rows
    if prev_by_name:
        filtered = [row for row in sector_rows if row["sector"].lower() in prev_by_name]
        if filtered:
            sector_rows = filtered

    def _rank_key(r: Dict[str, Any]) -> Tuple[float, float, float, str]:
        sc = float(r["score"]) if r.get("score") is not None else -1e9
        r1m = float(r["ret_1m_pct"]) if r.get("ret_1m_pct") is not None else -1e9
        r1w = float(r["ret_1w_pct"]) if r.get("ret_1w_pct") is not None else -1e9
        return (-sc, -r1m, -r1w, str(r.get("sector") or "").strip().lower())

    sector_rows.sort(key=_rank_key)
    for i, row in enumerate(sector_rows, start=1):
        row["rank"] = i

    return {
        "asof": asof_ymd,
        "count": len(sector_rows),
        "indices": sector_rows,
    }


def extract_nifty_pct_from_high(payload: Dict[str, Any]) -> Optional[float]:
    """Extract live Nifty 50 % distance below its 52-week high from NSE ``/api/allIndices``."""
    for r in payload.get("data") or []:
        name = str(r.get("index") or r.get("indexSymbol") or "").strip().upper()
        if name == "NIFTY 50":
            yh = r.get("yearHigh")
            last = r.get("last")
            try:
                if yh and last and float(yh) > 0:
                    return round(((float(last) - float(yh)) / float(yh)) * 100.0, 2)
            except (TypeError, ValueError):
                return None
    return None


def _create_nse_session(limiter: RateLimiter, timeout: int = 20) -> requests.Session:
    sess = requests.Session()
    sess.headers.update(NSE_HEADERS)
    try:
        limiter.acquire()
        sess.get("https://www.nseindia.com/", timeout=timeout)
    except Exception as exc:
        log.warning("NSE cookie warmup failed (%s); public archive fetches may still work", exc)
    return sess


def refresh_sector_data(
    sector_dir: Path,
    cache_dir: Optional[Path] = None,
    trade_date: Optional[dt.date] = None,
    timeout: int = 20,
) -> Dict[str, Any]:
    """
    Refresh ``docs/data/sector/*.json`` using NSE public data where available,
    preserving seeded JSONs cleanly for feeds/models that cannot be reproduced live.
    """
    now = now_ist()
    d = trade_date or now.date()
    while d.weekday() >= 5:
        d -= dt.timedelta(days=1)
    asof_ymd = d.strftime("%Y-%m-%d")
    ddmmyyyy = d.strftime("%d%m%Y")

    sector_dir = Path(sector_dir)
    sector_dir.mkdir(parents=True, exist_ok=True)
    if cache_dir is not None:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)

    limiter = RateLimiter(min_interval=0.45, max_per_second=2, max_per_minute=40)
    sess = _create_nse_session(limiter, timeout=timeout)
    summary: Dict[str, Any] = {"asof": asof_ymd, "updated": [], "kept_seeded": []}

    # 1. Daily Bhavcopy -> refresh rs.json prices/chg_pct when available
    rs_path = sector_dir / "rs.json"
    rs_existing = _read_existing_json(rs_path)
    try:
        limiter.acquire()
        bhav_resp = sess.get(NSE_BHAV_URL_TMPL.format(ddmmyyyy=ddmmyyyy), timeout=timeout)
        if bhav_resp.ok and "SYMBOL" in bhav_resp.text[:200].upper():
            bhav_map = parse_bhavcopy_csv(bhav_resp.text)
            if bhav_map and rs_existing.get("stocks"):
                stocks = dict(rs_existing["stocks"])
                for sym, row in stocks.items():
                    if sym in bhav_map:
                        row = dict(row)
                        row["close"] = bhav_map[sym]["close"]
                        row["chg_pct"] = bhav_map[sym]["chg_pct"]
                        stocks[sym] = row
                rs_existing["asof"] = asof_ymd
                rs_existing["stocks"] = stocks
                # TODO(sector_export): recompute proprietary RS 1-99 percentile from full 1Y daily history cache
                _atomic_write_json(rs_path, rs_existing)
                summary["updated"].append("rs.json")
            else:
                summary["kept_seeded"].append("rs.json")
        else:
            log.info("NSE bhavcopy %s not available (HTTP %s); keeping existing rs.json", ddmmyyyy, bhav_resp.status_code)
            summary["kept_seeded"].append("rs.json")
    except Exception as exc:
        log.warning("NSE bhavcopy fetch failed (%s); keeping seeded rs.json", exc)
        summary["kept_seeded"].append("rs.json")

    # 2. NSE allIndices -> refresh indices.json + Nifty vs 52W High in read.json
    idx_path = sector_dir / "indices.json"
    idx_existing = _read_existing_json(idx_path)
    read_path = sector_dir / "read.json"
    read_existing = _read_existing_json(read_path)
    try:
        limiter.acquire()
        idx_resp = sess.get(NSE_ALL_INDICES_URL, timeout=timeout)
        if idx_resp.ok:
            idx_json = idx_resp.json()
            updated_idx = parse_nse_all_indices(idx_json, idx_existing, asof_ymd)
            if updated_idx and updated_idx is not idx_existing:
                _atomic_write_json(idx_path, updated_idx)
                summary["updated"].append("indices.json")
            else:
                summary["kept_seeded"].append("indices.json")
            nifty_off = extract_nifty_pct_from_high(idx_json)
            if nifty_off is not None and read_existing:
                read_existing["nifty_pct_from_high"] = nifty_off
                read_existing["asof"] = asof_ymd
                _atomic_write_json(read_path, read_existing)
                summary["updated"].append("read.json")
        else:
            summary["kept_seeded"].append("indices.json")
    except Exception as exc:
        log.warning("NSE allIndices fetch failed (%s); keeping seeded indices.json", exc)
        summary["kept_seeded"].append("indices.json")

    # 3. NSE Corporate Announcements -> refresh news.json
    news_path = sector_dir / "news.json"
    news_existing = _read_existing_json(news_path)
    try:
        limiter.acquire()
        ann_resp = sess.get(NSE_CORP_ANN_URL, timeout=timeout)
        if ann_resp.ok:
            ann_rows = ann_resp.json()
            if isinstance(ann_rows, list) and ann_rows:
                merged_news = merge_corporate_announcements(news_existing, ann_rows, asof_ymd)
                _atomic_write_json(news_path, merged_news)
                summary["updated"].append("news.json")
            else:
                summary["kept_seeded"].append("news.json")
        else:
            summary["kept_seeded"].append("news.json")
    except Exception as exc:
        log.warning("NSE announcements fetch failed (%s); keeping seeded news.json", exc)
        summary["kept_seeded"].append("news.json")

    # 4. TODO(sector_export): Proprietary multi-month Sector Desk engines kept seeded unless reproduced locally:
    # - rrg.json: JdK RS-Ratio / RS-Momentum trails vs Nifty MidSmallcap 400
    # - setups-daily.json & setups-weekly.json: Sector Desk swing pattern detector across 1,700+ symbols
    # - read.json / sessions.json / highs-lows.json / sectors.json: Market breadth >50DMA & composite ranking
    for seeded_name in ("read.json", "sessions.json", "sectors.json", "rrg.json", "setups-daily.json", "setups-weekly.json", "highs-lows.json"):
        if (sector_dir / seeded_name).exists():
            summary["kept_seeded"].append(seeded_name)

    return summary


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    res = refresh_sector_data(Path("docs/data/sector"), cache_dir=Path("cache/sector"))
    print(json.dumps(res, indent=2))
