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
from typing import Any, Dict, List, Optional, Set, Tuple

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


def _atomic_write_json(path: Path, payload: Dict[str, Any], compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    txt = json.dumps(payload, separators=(",", ":")) if compact else json.dumps(payload, indent=2)
    tmp.write_text(txt, encoding="utf-8")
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
        turnover_cr = None
        try:
            if row.get("TURNOVER_LACS"):
                turnover_cr = round(float(row["TURNOVER_LACS"]) / 100.0, 1)
            elif row.get("TOTTRDVAL"):
                turnover_cr = round(float(row["TOTTRDVAL"]) / 1e7, 1)
        except ValueError:
            turnover_cr = None
        # Prefer EQ over BE if duplicate symbol
        if sym in out and out[sym].get("series") == "EQ" and series != "EQ":
            continue
        out[sym] = {
            "close": round(close, 2),
            "prev_close": round(prev, 2),
            "chg_pct": round(chg_pct, 2),
            "series": series,
            "turnover_cr": turnover_cr,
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


def _parse_news_date(dt_str: str) -> Optional[dt.date]:
    s = str(dt_str or "").strip()
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        try:
            return dt.date.fromisoformat(s[:10])
        except ValueError:
            pass
    for fmt in ("%d-%b-%Y", "%d-%b-%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return dt.datetime.strptime(s[:20], fmt).date()
        except ValueError:
            continue
    return None


def merge_corporate_announcements(
    existing_news: Dict[str, Any],
    api_rows: List[Dict[str, Any]],
    asof_ymd: str,
    max_days: int = 30,
    max_per_stock: int = 20,
) -> Dict[str, Any]:
    """
    Merge fresh NSE corporate announcement JSON items into ``news.json`` schema,
    capping to the last ``max_days`` (30 days) and top ``max_per_stock`` (20) items per stock.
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
        items[sym] = cur

    try:
        asof_dt = dt.date.fromisoformat(asof_ymd[:10])
    except ValueError:
        asof_dt = dt.date.today()
    cutoff = asof_dt - dt.timedelta(days=max_days)

    pruned: Dict[str, List[List[str]]] = {}
    for sym, entries in items.items():
        kept: List[List[str]] = []
        for entry in entries:
            if not isinstance(entry, list) or not entry:
                continue
            d_parsed = _parse_news_date(str(entry[0]))
            if d_parsed is not None and d_parsed < cutoff:
                continue
            kept.append(entry)
            if len(kept) >= max_per_stock:
                break
        if kept:
            pruned[sym] = kept

    return {
        "asof": asof_ymd,
        "updated": asof_ymd,
        "items": pruned,
    }


NSE_INDEX_TO_PARENT_SECTOR: Dict[str, str] = {
    "NIFTY BANK": "Financials",
    "NIFTY PSU BANK": "Financials",
    "NIFTY PRIVATE BANK": "Financials",
    "NIFTY FINANCIAL SERVICES": "Financials",
    "NIFTY FINANCIAL SERVICES 25/50": "Financials",
    "NIFTY FINANCIAL SERVICES EX-BANK": "Financials",
    "NIFTY MIDSMALL FINANCIAL SERVICES": "Financials",
    "NIFTY CAPITAL MARKETS": "Financials",
    "NIFTY IT": "IT",
    "NIFTY MIDSMALL IT & TELECOM": "IT",
    "NIFTY PHARMA": "Pharma & Health",
    "NIFTY HEALTHCARE INDEX": "Pharma & Health",
    "NIFTY MIDSMALL HEALTHCARE": "Pharma & Health",
    "NIFTY AUTO": "Consumer",
    "NIFTY CONSUMER DURABLES": "Consumer",
    "NIFTY INDIA CONSUMPTION": "Consumer",
    "NIFTY NON-CYCLICAL CONSUMER": "Consumer",
    "NIFTY INDIA TOURISM": "Consumer",
    "NIFTY INDIA INTERNET": "Consumer",
    "NIFTY INDIA NEW AGE CONSUMPTION": "Consumer",
    "NIFTY FMCG": "FMCG",
    "NIFTY METAL": "Materials",
    "NIFTY CHEMICALS": "Materials",
    "NIFTY COMMODITIES": "Materials",
    "NIFTY ENERGY": "Energy",
    "NIFTY OIL & GAS": "Energy",
    "NIFTY REALTY": "Real Estate",
    "NIFTY INFRASTRUCTURE": "Industrials",
    "NIFTY INDIA DEFENCE": "Industrials",
    "NIFTY INDIA MANUFACTURING": "Industrials",
    "NIFTY INDIA RAILWAYS PSU": "Industrials",
    "NIFTY TRANSPORTATION & LOGISTICS": "Industrials",
    "NIFTY CAPITAL GOODS": "Industrials",
    "NIFTY PSE": "Utilities",
    "NIFTY CPSE": "Utilities",
    "NIFTY MEDIA": "Telecom",
}


def map_nse_index_to_parent_sector(index_name: str, sector_map: Optional[Dict[str, Any]] = None) -> str:
    """Map an NSE sector/thematic index name to Tight-Coil's canonical broad sector (fallback 'Other')."""
    up = str(index_name or "").strip().upper()
    if up in NSE_INDEX_TO_PARENT_SECTOR:
        return NSE_INDEX_TO_PARENT_SECTOR[up]
    if sector_map:
        inds = sector_map.get("industries") or {}
        for ind_name, p_sec in inds.items():
            if ind_name.strip().lower() == up.lower() and p_sec:
                return str(p_sec)
    kw_rules = (
        ("BANK", "Financials"), ("FINANC", "Financials"), ("CAPITAL MARKET", "Financials"),
        ("PHARMA", "Pharma & Health"), ("HEALTH", "Pharma & Health"),
        ("TECH", "IT"), ("IT", "IT"), ("DIGITAL", "IT"),
        ("FMCG", "FMCG"),
        ("OIL", "Energy"), ("ENERGY", "Energy"), ("POWER", "Utilities"), ("UTILITIES", "Utilities"),
        ("REALTY", "Real Estate"),
        ("METAL", "Materials"), ("CHEM", "Materials"), ("COMMODIT", "Materials"),
        ("TELECOM", "Telecom"), ("MEDIA", "Telecom"),
        ("AUTO", "Consumer"), ("CONSUM", "Consumer"), ("RETAIL", "Consumer"), ("TOURISM", "Consumer"),
        ("DEFENCE", "Industrials"), ("INFRA", "Industrials"), ("MANUFACTUR", "Industrials"), ("RAILWAY", "Industrials"), ("LOGISTIC", "Industrials"),
    )
    for kw, sec in kw_rules:
        if kw in up:
            return sec
    return "Other"


def _compute_group_1w_returns(
    close_df: Optional["pd.DataFrame"],
    sector_map: Optional[Dict[str, Any]],
) -> Dict[str, float]:
    """Compute equal-weighted 5-session (1W) returns by broad sector and fine industry."""
    if close_df is None or close_df.empty or not sector_map:
        return {}
    sym_meta = sector_map.get("symbols") or {}
    buckets: Dict[str, List[float]] = {}
    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        r1w = _ret_pct(vals, 5)
        if r1w is None:
            continue
        meta = sym_meta.get(sym) or {}
        for key_name in (meta.get("industry"), meta.get("sector")):
            k = str(key_name or "").strip().lower()
            if k and k != "other":
                buckets.setdefault(k, []).append(r1w)
    return {k: round(sum(v) / len(v), 2) for k, v in buckets.items() if v}


def _pct_ranks(values: List[Optional[float]]) -> List[Optional[float]]:
    """Return 0..100 percentile ranks for non-null entries, preserving None."""
    valid = [(i, float(v)) for i, v in enumerate(values) if v is not None]
    out: List[Optional[float]] = [None] * len(values)
    if not valid:
        return out
    if len(valid) == 1:
        out[valid[0][0]] = 50.0
        return out
    ordered = sorted(valid, key=lambda x: x[1])
    n = len(ordered)
    # Assign average rank for ties
    i = 0
    while i < n:
        j = i
        while j + 1 < n and ordered[j + 1][1] == ordered[i][1]:
            j += 1
        avg_rank = (i + j) / 2.0
        pct = (avg_rank / (n - 1)) * 100.0
        for k in range(i, j + 1):
            out[ordered[k][0]] = pct
        i = j + 1
    return out


def parse_nse_all_indices(
    payload: Dict[str, Any],
    existing_indices: Dict[str, Any],
    asof_ymd: str,
    close_df: Optional["pd.DataFrame"] = None,
    sector_map: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Convert NSE ``/api/allIndices`` sector/thematic entries into tight-coil ``indices.json``
    with deterministic 0-100 composite scoring, parent_sector mapping, 52W proximity, and
    trading-day-aware rank deltas.
    """
    data_rows = payload.get("data") or []
    prev_asof = str(existing_indices.get("asof") or "").strip()
    can_compare_prev = bool(prev_asof and prev_asof < asof_ymd)
    prev_by_name = {
        str(x.get("sector") or "").strip().lower(): x
        for x in (existing_indices.get("indices") or [])
    }
    w1_lookup = _compute_group_1w_returns(close_df, sector_map)

    sector_rows: List[Dict[str, Any]] = []
    adv_ratios: List[Optional[float]] = []

    for r in data_rows:
        cat = str(r.get("key") or "").upper()
        idx_name = str(r.get("index") or r.get("indexSymbol") or "").strip()
        if not idx_name or ("SECTOR" not in cat and "THEMATIC" not in cat and not idx_name.upper().startswith("NIFTY ")):
            continue
        if idx_name.upper() in {"NIFTY 50", "NIFTY NEXT 50", "NIFTY 100", "NIFTY 200", "NIFTY 500", "INDIA VIX"}:
            continue

        pct_1d = r.get("percentChange")
        pct_1m = r.get("perChange30d")
        pct_1y = r.get("perChange365d")
        adv = r.get("advances")
        dec = r.get("declines")
        up_down = "—"
        adv_ratio: Optional[float] = None
        try:
            if adv is not None and dec is not None:
                a_i, d_i = int(adv), int(dec)
                up_down = f"{a_i}/{d_i}"
                if a_i + d_i > 0:
                    adv_ratio = a_i / (a_i + d_i)
        except (TypeError, ValueError):
            pass

        yh = r.get("yearHigh")
        last = r.get("last")
        under_high: Optional[float] = None
        try:
            if yh is not None and last is not None and float(yh) > 0:
                under_high = round(((float(last) - float(yh)) / float(yh)) * 100.0, 2)
        except (TypeError, ValueError):
            under_high = None

        if under_high is None:
            near_52w = "—"
        elif under_high >= -1.0:
            near_52w = "At High"
        elif under_high >= -5.0:
            near_52w = "Near (<=5%)"
        elif under_high >= -15.0:
            near_52w = "Mid (<=15%)"
        else:
            near_52w = "Below >15%"

        parent_sec = map_nse_index_to_parent_sector(idx_name, sector_map=sector_map)
        clean_key = idx_name.lower().replace("nifty ", "").replace(" index", "").strip()
        ret_1w = w1_lookup.get(idx_name.lower()) or w1_lookup.get(clean_key) or w1_lookup.get(parent_sec.lower())

        def _f(v: Any) -> Optional[float]:
            try:
                return round(float(v), 2) if v is not None else None
            except (TypeError, ValueError):
                return None

        sector_rows.append({
            "rank": 999,
            "delta": None,
            "was_rank": None,
            "note": "",
            "sector": idx_name,
            "parent_sector": parent_sec,
            "score": 0.0,
            "near_52w": near_52w,
            "ret_1d_pct": _f(pct_1d),
            "ret_1w_pct": _f(ret_1w),
            "ret_1m_pct": _f(pct_1m),
            "ret_1y_pct": _f(pct_1y),
            "under_high_pct": under_high,
            "up_down": up_down,
        })
        adv_ratios.append(adv_ratio)

    if not sector_rows:
        return existing_indices

    # Keep tracked list if matching seeded indices, else keep all parsed NSE sector/thematic indices
    if prev_by_name:
        paired = [(row, ar) for row, ar in zip(sector_rows, adv_ratios) if row["sector"].lower() in prev_by_name]
        if paired:
            sector_rows = [p[0] for p in paired]
            adv_ratios = [p[1] for p in paired]

    # Deterministic 0-100 composite score from weighted percentiles across available metrics
    r1w_p = _pct_ranks([r["ret_1w_pct"] for r in sector_rows])
    r1m_p = _pct_ranks([r["ret_1m_pct"] for r in sector_rows])
    r1y_p = _pct_ranks([r["ret_1y_pct"] for r in sector_rows])
    hi_p = _pct_ranks([r["under_high_pct"] for r in sector_rows])
    adv_p = _pct_ranks(adv_ratios)
    weights = (0.15, 0.30, 0.25, 0.15, 0.15)

    for i, row in enumerate(sector_rows):
        parts = [r1w_p[i], r1m_p[i], r1y_p[i], hi_p[i], adv_p[i]]
        num = 0.0
        den = 0.0
        for val, w in zip(parts, weights):
            if val is not None:
                num += val * w
                den += w
        row["score"] = round(num / den, 2) if den > 0 else 50.0

    def _rank_key(r: Dict[str, Any]) -> Tuple[float, float, float, str]:
        sc = float(r["score"])
        r1m = float(r["ret_1m_pct"]) if r["ret_1m_pct"] is not None else -1e9
        r1w = float(r["ret_1w_pct"]) if r["ret_1w_pct"] is not None else -1e9
        return (-sc, -r1m, -r1w, str(r.get("sector") or "").strip().lower())

    sector_rows.sort(key=_rank_key)
    for i, row in enumerate(sector_rows, start=1):
        row["rank"] = i
        if can_compare_prev:
            prev_row = prev_by_name.get(row["sector"].lower())
            if prev_row and prev_row.get("rank") is not None:
                was_rk = int(prev_row["rank"])
                row["was_rank"] = was_rk
                row["delta"] = was_rk - i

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
    sector_dir = Path(sector_dir)
    holidays = load_nse_holidays(sector_dir.parent.parent.parent / "nse_holidays.json")

    now = now_ist()
    d = trade_date or now.date()
    while d.weekday() >= 5 or d.strftime("%Y-%m-%d") in holidays:
        d -= dt.timedelta(days=1)
    asof_ymd = d.strftime("%Y-%m-%d")
    ddmmyyyy = d.strftime("%d%m%Y")
    sector_dir.mkdir(parents=True, exist_ok=True)
    if cache_dir is not None:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)

    limiter = RateLimiter(min_interval_sec=0.45, max_per_second=2, max_per_minute=40)
    sess = _create_nse_session(limiter, timeout=timeout)
    summary: Dict[str, Any] = {"asof": asof_ymd, "updated": [], "kept_seeded": []}

    # 1. Daily Bhavcopy -> refresh rs.json prices/chg_pct when available
    rs_path = sector_dir / "rs.json"
    rs_existing = _read_existing_json(rs_path)
    bhav_map: Dict[str, Dict[str, Any]] = {}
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
    sector_map = _read_existing_json(sector_dir / "sector_map.json")
    tracked_syms = _load_tracked_sector_symbols(sector_dir, sector_dir.parent.parent.parent, sector_map)
    close_df = fetch_sector_daily_closes(
        tracked_syms,
        cache_dir=(Path(cache_dir) if cache_dir is not None else Path("cache/sector")),
    )
    if bhav_map and close_df is not None and not close_df.empty:
        bhav_row = {s: bhav_map[s]["close"] for s in close_df.columns if s in bhav_map and bhav_map[s].get("close")}
        if bhav_row:
            for s, cval in bhav_row.items():
                close_df.loc[asof_ymd, s] = float(cval)
            close_df = close_df.sort_index()
    try:
        limiter.acquire()
        idx_resp = sess.get(NSE_ALL_INDICES_URL, timeout=timeout)
        if idx_resp.ok:
            idx_json = idx_resp.json()
            updated_idx = parse_nse_all_indices(
                idx_json, idx_existing, asof_ymd, close_df=close_df, sector_map=sector_map
            )
            if updated_idx and updated_idx is not idx_existing:
                _atomic_write_json(idx_path, updated_idx)
                summary["updated"].append("indices.json")
            else:
                summary["kept_seeded"].append("indices.json")
            nifty_off = extract_nifty_pct_from_high(idx_json)
            if nifty_off is not None and read_existing:
                read_existing["nifty_pct_from_high"] = nifty_off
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

    # 4. Compute leaders.json, clusters.json, closes.json, rrg.json, AND live rs/read/sessions/highs-lows/sectors/setups from 250d close matrix
    try:
        rs_existing = _read_existing_json(rs_path)
        sectors_existing = _read_existing_json(sector_dir / "sectors.json")
        sessions_existing = _read_existing_json(sector_dir / "sessions.json")
        read_latest = _read_existing_json(read_path)
        idx_latest = _read_existing_json(idx_path)
        if not close_df.empty:
            from data_quality import validate_close_matrix

            dq = validate_close_matrix(close_df)
            if dq.get("broad_failure"):
                log.warning(
                    "Data quality broad failure (%d/%d flagged); keeping last good sector dataset as STALE",
                    len(dq.get("flagged_symbols") or {}),
                    dq.get("total_checked") or 0,
                )
                if read_latest:
                    read_latest["state"] = "STALE"
                    _atomic_write_json(read_path, read_latest, compact=True)
                summary["kept_seeded"].extend(["read.json", "rs.json", "sectors.json", "leaders.json", "clusters.json", "closes.json", "rrg.json"])
                return summary

            close_df = dq["clean_df"]
            data_asof = str(close_df.index[-1])[:10]
            # 4a. Live weighted RS 1-99 percentile (liquid set) + 52W High%
            lists_dir = sector_dir.parent / "lists"
            liq_syms: Optional[Set[str]] = None
            if lists_dir.exists():
                liq_pool = set(_read_sym_txt(lists_dir / "liquid_mcap_300_symbols.txt")) | set(_read_sym_txt(lists_dir / "fno_symbols.txt"))
                if liq_pool:
                    liq_syms = liq_pool
            rs_live = compute_live_rs_payload(close_df, sector_map, rs_existing, data_asof, liquid_symbols=liq_syms)
            _atomic_write_json(rs_path, rs_live, compact=True)
            if "rs.json" not in summary["updated"]:
                summary["updated"].append("rs.json")
            rs_stocks = rs_live.get("stocks") or {}

            # 4b. Live Market Read (>50DMA, H/L), Sessions & Highs-Lows
            nifty_off = read_latest.get("nifty_pct_from_high")
            read_live, sessions_live, hl_live = compute_live_read_sessions_highs(
                close_df=close_df,
                existing_read=read_latest,
                existing_sessions=sessions_existing,
                nifty_pct_from_high=nifty_off,
                asof_ymd=data_asof,
            )
            _atomic_write_json(read_path, read_live, compact=True)
            _atomic_write_json(sector_dir / "sessions.json", sessions_live, compact=True)
            _atomic_write_json(sector_dir / "highs-lows.json", hl_live, compact=True)
            for fn in ("read.json", "sessions.json", "highs-lows.json"):
                if fn not in summary["updated"]:
                    summary["updated"].append(fn)

            # 4c. Live Top 7 Sectors + Daily/Weekly Swing Setups
            # Auto-map any newly listed IPOs from young_ipo_symbols.txt that are still "Other"
            try:
                from tools.rebuild_sector_map import auto_map_new_ipos
                ipo_map_res = auto_map_new_ipos(
                    sector_dir.parent.parent.parent,
                    cache_path=(Path(cache_dir) if cache_dir is not None else Path("cache/sector")) / "ipo_sector_cache.json",
                    max_lookups=40,
                )
                if ipo_map_res.get("mapped", 0) > 0:
                    sector_map = _read_existing_json(sector_dir / "sector_map.json")
                    log.info("Auto-mapped %d newly listed IPO(s) into sector_map.json", ipo_map_res["mapped"])
            except Exception as ipo_map_exc:
                log.warning("Auto IPO sector mapping skipped (%s)", ipo_map_exc)

            hist_path = sector_dir / "sector_history.json"
            hist_old = _read_existing_json(hist_path)
            tmap = {s: v.get("turnover_cr") for s, v in bhav_map.items() if v.get("turnover_cr") is not None}
            sectors_live, setups_daily_live, setups_weekly_live = compute_live_sectors_and_setups(
                close_df=close_df,
                sector_map=sector_map,
                rs_stocks=rs_stocks,
                existing_sectors=sectors_existing,
                asof_ymd=data_asof,
                liquid_symbols=liq_syms,
                turnover_map=tmap,
                sector_history=hist_old,
            )
            _atomic_write_json(sector_dir / "sectors.json", sectors_live, compact=True)
            _atomic_write_json(sector_dir / "setups-daily.json", setups_daily_live, compact=True)
            _atomic_write_json(sector_dir / "setups-weekly.json", setups_weekly_live, compact=True)
            try:
                sub_live = compute_subsectors_payload(
                    close_df=close_df,
                    sector_map=sector_map,
                    rs_stocks=rs_stocks,
                    sectors_data=sectors_live,
                    asof_ymd=data_asof,
                )
                if sub_live and sub_live.get("sectors"):
                    _atomic_write_json(sector_dir / "subsectors.json", sub_live, compact=True)
                    summary["updated"].append("subsectors.json")
            except Exception as sub_exc:
                log.warning("Sub-sectors build skipped (%s)", sub_exc)

            # Persist versioned Top-N sector rank history (up to 60 sessions)
            entries = [e for e in (hist_old.get("entries") or []) if isinstance(e, dict) and e.get("date") != data_asof]
            entries.append({
                "date": data_asof,
                "score_version": sectors_live.get("score_version", "v2"),
                "top_n": [
                    {"sector": s.get("sector"), "rank": s.get("rank"), "score": s.get("score"), "leaders_passed": s.get("leaders_passed")}
                    for s in (sectors_live.get("top_sectors") or [])
                ],
            })
            entries = sorted(entries, key=lambda r: str(r.get("date") or ""))[-60:]
            _atomic_write_json(hist_path, {"version": 1, "score_version": sectors_live.get("score_version", "v2"), "asof": data_asof, "entries": entries}, compact=True)
            summary["updated"].extend(["sectors.json", "setups-daily.json", "setups-weekly.json"])

            # 4d. Leaders, Clusters, Closes, RRG
            leaders_payload = compute_leaders_payload(
                close_df=close_df,
                sector_map=sector_map,
                rs_map=rs_stocks,
                indices_data=idx_latest,
                asof_ymd=data_asof,
            )
            clusters_payload = compute_clusters_payload(
                close_df=close_df,
                sector_map=sector_map,
                asof_ymd=data_asof,
                min_stocks=3,
            )
            closes_payload = build_closes_payload(
                close_df=close_df,
                asof_ymd=data_asof,
                max_days=250,
            )
            rrg_payload = compute_rrg_payload(
                close_df=close_df,
                sector_map=sector_map,
                asof_ymd=data_asof,
                min_stocks=3,
            )
            _atomic_write_json(sector_dir / "leaders.json", leaders_payload, compact=True)
            _atomic_write_json(sector_dir / "clusters.json", clusters_payload, compact=True)
            _atomic_write_json(sector_dir / "closes.json", closes_payload, compact=True)
            if rrg_payload.get("weekly", {}).get("sectors"):
                _atomic_write_json(sector_dir / "rrg.json", rrg_payload, compact=True)
                summary["updated"].append("rrg.json")
            summary["updated"].extend(["leaders.json", "clusters.json", "closes.json"])
            try:
                cap_buckets = fetch_cap_buckets()
                cap_syms = sorted({s for syms in cap_buckets.values() for s in syms})
                turnover_df = fetch_sector_daily_turnover(
                    cap_syms,
                    cache_dir=(Path(cache_dir) if cache_dir is not None else Path("cache/sector")),
                ) if cap_syms else None
                if bhav_map and turnover_df is not None and not turnover_df.empty:
                    for s in turnover_df.columns:
                        tc = (bhav_map.get(s) or {}).get("turnover_cr")
                        if tc is not None:
                            turnover_df.loc[asof_ymd, s] = float(tc) * 1e7
                    turnover_df = turnover_df.sort_index()
                flow_payload = compute_money_flow_payload(
                    close_df=close_df,
                    asof_ymd=data_asof,
                    cap_buckets=cap_buckets,
                    turnover_df=turnover_df,
                )
                if flow_payload and flow_payload.get("segments"):
                    _atomic_write_json(sector_dir / "flow.json", flow_payload, compact=True)
                    summary["updated"].append("flow.json")
            except Exception as flow_exc:
                log.warning("Money flow build skipped (%s)", flow_exc)
            try:
                ipo_syms_list = _read_sym_txt(lists_dir / "young_ipo_symbols.txt") if lists_dir.exists() else []
                ipo_payload = compute_ipo_vs_main_payload(
                    close_df=close_df,
                    asof_ymd=data_asof,
                    young_ipo_symbols=ipo_syms_list,
                    indices_data=idx_latest,
                )
                if ipo_payload and ipo_payload.get("tests"):
                    _atomic_write_json(sector_dir / "ipo_vs_main.json", ipo_payload, compact=True)
                    summary["updated"].append("ipo_vs_main.json")
            except Exception as ipo_exc:
                log.warning("IPO vs Main build skipped (%s)", ipo_exc)
            try:
                mm_payload = compute_market_momentum_payload(
                    close_df=close_df,
                    asof_ymd=data_asof,
                    turnover_df=turnover_df if "turnover_df" in locals() else None,
                    holidays=holidays,
                )
                if mm_payload and mm_payload.get("series_30d"):
                    _atomic_write_json(sector_dir / "market_momentum.json", mm_payload, compact=True)
                    summary["updated"].append("market_momentum.json")
                    # Also write lightweight docs/data/quotes.json to avoid 404s on static page load
                    if idx_latest and idx_latest.get("indices"):
                        key_idx = {"NIFTY 50", "NIFTY 500", "NIFTY MIDCAP 100", "NIFTY SMALLCAP 100", "NIFTY MIDSMALLCAP 400"}
                        q_rows = [
                            {"name": r.get("sector") or r.get("name"), "chg_pct": r.get("ret_1d_pct")}
                            for r in idx_latest["indices"]
                            if str(r.get("sector") or r.get("name") or "").strip().upper() in key_idx
                        ][:4]
                        if q_rows:
                            quotes_payload = {
                                "state": "FINAL",
                                "asof_ist": f"{data_asof} EOD",
                                "mm_today": mm_payload.get("mm_today"),
                                "quotes": q_rows,
                            }
                            _atomic_write_json(sector_dir.parent / "quotes.json", quotes_payload, compact=True)
                            summary["updated"].append("quotes.json")
            except Exception as mm_exc:
                log.warning("Market momentum build skipped (%s)", mm_exc)
            try:
                if idx_latest and idx_latest.get("indices"):
                    add_index_family_tags(idx_latest)
                    _atomic_write_json(sector_dir / "indices.json", idx_latest, compact=True)
            except Exception:
                pass
        else:
            log.warning("Sector close matrix empty; keeping existing sector JSONs if present")
            for fn in ("leaders.json", "clusters.json", "closes.json", "rrg.json", "read.json", "sessions.json", "sectors.json", "setups-daily.json", "setups-weekly.json", "highs-lows.json"):
                if (sector_dir / fn).exists():
                    summary["kept_seeded"].append(fn)
    except Exception as exc:
        log.warning("Failed building live sector datasets (%s); keeping existing files", exc)
        for fn in ("leaders.json", "clusters.json", "closes.json", "rrg.json", "read.json", "sessions.json", "sectors.json", "setups-daily.json", "setups-weekly.json", "highs-lows.json"):
            if (sector_dir / fn).exists():
                summary["kept_seeded"].append(fn)

    try:
        read_final = _read_existing_json(sector_dir / "read.json")
        sectors_final = _read_existing_json(sector_dir / "sectors.json")
        if read_final:
            mr_payload = build_market_read_payload(read_final, sectors_final)
            mr_path = sector_dir.parent.parent / "market-read.json"
            _atomic_write_json(mr_path, mr_payload, compact=True)
            if "market-read.json" not in summary["updated"]:
                summary["updated"].append("market-read.json")
    except Exception as exc:
        log.warning("Failed writing market-read.json (%s)", exc)

    return summary


_MR_TONES = {
    "strength": "Broad strength",
    "healthy": "Healthy, improving",
    "mixed": "Mixed",
    "soft": "Soft",
    "weak": "Broad weakness",
}


def build_market_read_payload(
    read_payload: Dict[str, Any],
    sectors_payload: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build docs/market-read.json in the format expected by market-read.js."""
    verdict_raw = str((read_payload or {}).get("verdict") or "mixed").strip().lower()
    tone = "mixed"
    for k, lbl in _MR_TONES.items():
        if verdict_raw == k or verdict_raw == lbl.lower():
            tone = k
            break
    if verdict_raw in ("bullish", "strong"):
        tone = "strength"
    elif verdict_raw in ("bearish",):
        tone = "weak"
    label = _MR_TONES.get(tone, "Mixed")

    today = (read_payload or {}).get("today") or {}
    parts: List[str] = []
    if today.get("p50") is not None:
        parts.append(f"{today['p50']}% of stocks sit above their 50-day average.")
    if today.get("h1") is not None and today.get("l1") is not None:
        h1, l1 = today["h1"], today["l1"]
        seg = f"{h1} stocks hit a one-month high against {l1} one-month lows"
        if today.get("h6") is not None and today.get("l6") is not None:
            seg += f", and {today['h6']} reached six-month highs against {today['l6']} lows"
        parts.append(seg + ".")
    top_secs = [
        str(s.get("sector") or "").strip()
        for s in ((sectors_payload or {}).get("top_sectors") or [])
        if isinstance(s, dict) and s.get("sector")
    ]
    if top_secs:
        if len(top_secs) >= 3:
            parts.append(f"{top_secs[0]} leads the sector table; {top_secs[1]} and {top_secs[2]} follow.")
        elif len(top_secs) == 2:
            parts.append(f"{top_secs[0]} leads the sector table; {top_secs[1]} follows.")
        else:
            parts.append(f"{top_secs[0]} leads the sector table.")
    nifty_off = (read_payload or {}).get("nifty_pct_from_high")
    if nifty_off is not None:
        try:
            parts.append(f"The Nifty 50 is {abs(float(nifty_off)):.1f}% under its one-year high.")
        except (TypeError, ValueError):
            pass
    text = " ".join(parts).strip() or str((read_payload or {}).get("summary_text") or "")

    days: List[Dict[str, Any]] = []
    for row in ((read_payload or {}).get("history") or []):
        if not isinstance(row, dict):
            continue
        d = str(row.get("date") or "").strip()
        t = str(row.get("read") or "").strip().lower()
        if not d or t not in _MR_TONES:
            continue
        item: Dict[str, Any] = {"d": d, "t": t}
        if row.get("p50") is not None:
            item["a50"] = row["p50"]
        if row.get("n1") is not None:
            item["nh"] = row["n1"]
        days.append(item)
    days.sort(key=lambda r: r["d"])

    return {
        "read": {
            "tone": tone,
            "label": label,
            "text": text,
        },
        "history": {
            "days": days,
        },
    }


def _read_sym_txt(path: Path) -> List[str]:
    if not path.exists():
        return []
    return [
        ln.strip().upper()
        for ln in path.read_text(encoding="utf-8").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    ]


def _load_tracked_sector_symbols(
    sector_dir: Path,
    base_dir: Path,
    sector_map: Dict[str, Any],
) -> List[str]:
    """Build deduplicated list of tracked NSE symbols for Sector Leaders, High Clusters, and Breadth Explorer."""
    syms = set()
    for fname in ("liquid_mcap_300_symbols.txt", "fno_symbols.txt", "young_ipo_symbols.txt"):
        p_lists = base_dir / "docs" / "data" / "lists" / fname
        syms.update(_read_sym_txt(p_lists if p_lists.exists() else (base_dir / fname)))
    for sym, meta in (sector_map.get("symbols") or {}).items():
        ind = str((meta or {}).get("industry") or "").strip()
        if ind and ind.lower() != "other":
            syms.add(str(sym).strip().upper())
    if not syms:
        syms.update((sector_map.get("symbols") or {}).keys())
    return sorted(s for s in syms if s)


def detect_corporate_action_symbols(
    existing: "pd.DataFrame",
    recent: "pd.DataFrame",
    today_ymd: Optional[str] = None,
    rel_tol: float = 0.02,
) -> List[str]:
    """Return symbols whose already-closed overlapping closes shifted beyond rel_tol.

    After a split or bonus, Yahoo retroactively adjusts historical Close values,
    creating a mismatch on overlapping completed sessions against the cached parquet.
    """
    if existing is None or existing.empty or recent is None or recent.empty:
        return []
    common_cols = [c for c in recent.columns if c in existing.columns]
    if not common_cols:
        return []
    common_idx = existing.index.intersection(recent.index)
    if today_ymd:
        common_idx = common_idx[common_idx < today_ymd]
    if len(common_idx) == 0:
        return []
    if len(common_idx) >= 2:
        last_common = common_idx.max()
        check_idx = common_idx[common_idx < last_common]
    else:
        check_idx = common_idx
    if len(check_idx) == 0:
        return []

    flagged: List[str] = []
    for sym in common_cols:
        old_s = existing.loc[check_idx, sym]
        new_s = recent.loc[check_idx, sym]
        for dt_key in check_idx:
            old_v = old_s.get(dt_key)
            new_v = new_s.get(dt_key)
            if old_v is None or new_v is None:
                continue
            try:
                old_f = float(old_v)
                new_f = float(new_v)
            except (TypeError, ValueError):
                continue
            if old_f > 0 and new_f > 0 and abs(new_f / old_f - 1.0) > rel_tol:
                flagged.append(sym)
                break
    return flagged


def fetch_sector_daily_closes(
    symbols: List[str],
    cache_dir: Path,
    chunk_size: int = 100,
) -> "pd.DataFrame":
    """
    Fetch/update a 270-session daily close matrix (DatetimeIndex/YYYY-MM-DD index x NSE symbols)
    using a single compact parquet cache (``sector_1d_closes.parquet``) and chunked yfinance downloads.
    """
    import pandas as pd
    import yfinance as yf

    cache_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = cache_dir / "sector_1d_closes.parquet"
    existing = pd.DataFrame()
    if parquet_path.exists():
        try:
            existing = pd.read_parquet(parquet_path)
            existing.index = pd.to_datetime(existing.index).strftime("%Y-%m-%d")
        except Exception as exc:
            log.warning("Could not read sector close cache (%s); rebuilding", exc)
            existing = pd.DataFrame()

    today_ymd = now_ist().date().strftime("%Y-%m-%d")
    missing_syms = [s for s in symbols if s not in existing.columns]
    need_full = existing.empty or len(existing) < 245

    # Only skip refresh if we explicitly want cached-only; always refresh today's row
    # so morning/intraday fetches never freeze stale intraday prices as today's close.
    if not need_full and not missing_syms and len(existing.index) > 0 and str(existing.index[-1]) > today_ymd:
        return existing[[s for s in symbols if s in existing.columns]].tail(270)

    def _download_chunks(sym_list: List[str], period: str) -> pd.DataFrame:
        parts: List[pd.DataFrame] = []
        for i in range(0, len(sym_list), chunk_size):
            batch = sym_list[i : i + chunk_size]
            tickers = [s if (s.startswith("^") or "." in s) else f"{s}.NS" for s in batch]
            try:
                raw = yf.download(
                    tickers=tickers,
                    period=period,
                    interval="1d",
                    group_by="ticker",
                    auto_adjust=False,
                    threads=True,
                    progress=False,
                )
            except Exception as exc:
                log.warning("yfinance sector chunk failed (%s)", exc)
                continue
            if raw is None or raw.empty:
                continue
            closes_dict: Dict[str, pd.Series] = {}
            if isinstance(raw.columns, pd.MultiIndex):
                lvl0 = set(raw.columns.get_level_values(0))
                lvl1 = set(raw.columns.get_level_values(1))
                for s, tk in zip(batch, tickers):
                    ser = None
                    if tk in lvl0 and "Close" in raw[tk]:
                        ser = raw[tk]["Close"]
                    elif "Close" in lvl0 and tk in lvl1:
                        ser = raw["Close"][tk]
                    if ser is not None and not ser.dropna().empty:
                        closes_dict[s] = ser.dropna()
            elif "Close" in raw.columns and len(batch) == 1:
                ser = raw["Close"].dropna()
                if not ser.empty:
                    closes_dict[batch[0]] = ser
            if closes_dict:
                chunk_df = pd.DataFrame(closes_dict)
                chunk_df.index = pd.to_datetime(chunk_df.index).strftime("%Y-%m-%d")
                chunk_df = chunk_df[~chunk_df.index.duplicated(keep="last")]
                parts.append(chunk_df)
        if not parts:
            return pd.DataFrame()
        merged = pd.concat(parts, axis=1)
        merged = merged.loc[:, ~merged.columns.duplicated(keep="last")].sort_index()
        return merged

    if need_full:
        fresh = _download_chunks(symbols, period="1y")
        combined = fresh if existing.empty else existing.combine_first(fresh)
    else:
        recent = _download_chunks(symbols, period="10d")
        adjusted_syms = detect_corporate_action_symbols(existing, recent, today_ymd=today_ymd)
        combined = existing.copy() if recent.empty else recent.combine_first(existing)
        if adjusted_syms:
            log.info(
                "Detected corporate-action close adjustment for %d symbol(s) (%s); re-downloading 1y history",
                len(adjusted_syms),
                ",".join(adjusted_syms[:10]),
            )
            full_adj = _download_chunks(adjusted_syms, period="1y")
            if not full_adj.empty:
                combined = combined.reindex(combined.index.union(full_adj.index)).sort_index()
                for sym in full_adj.columns:
                    combined[sym] = full_adj[sym]
        if missing_syms:
            extra = _download_chunks(missing_syms, period="1y")
            if not extra.empty:
                combined = extra.combine_first(combined)

    if combined.empty:
        return combined

    combined = combined.sort_index().tail(270)
    try:
        combined.to_parquet(parquet_path)
    except Exception as exc:
        log.warning("Could not write sector close cache (%s)", exc)

    keep_cols = [s for s in symbols if s in combined.columns]
    return combined[keep_cols]


def _ret_pct(vals: List[float], offset: int) -> Optional[float]:
    if len(vals) <= offset:
        return None
    prev = vals[-(offset + 1)]
    cur = vals[-1]
    if prev is None or prev <= 0 or cur is None or cur <= 0:
        return None
    return (cur / prev - 1.0) * 100.0


def _sign_flag(val: Optional[float]) -> str:
    if val is None or abs(val) < 1e-9:
        return "flat"
    return "green" if val > 0 else "red"


def compute_leaders_payload(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    rs_map: Dict[str, Any],
    indices_data: Dict[str, Any],
    asof_ymd: str,
) -> Dict[str, Any]:
    """
    Build ``leaders.json`` with equal-weighted 1D/1W/1M/3M returns, up N of M, average RS,
    and period flags for industries, sub-industries (when present), and NSE sector indices.
    """
    sym_meta = sector_map.get("symbols") or {}
    ind_buckets: Dict[str, List[Dict[str, Any]]] = {}
    sub_buckets: Dict[str, List[Dict[str, Any]]] = {}
    ind_parents: Dict[str, str] = dict(sector_map.get("industries") or {})

    tracked = 0
    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        if len(vals) < 2:
            continue
        tracked += 1
        meta = sym_meta.get(sym) or {}
        raw_ind = str(meta.get("industry") or "").strip()
        ind = "Unclassified" if (not raw_ind or raw_ind.lower() == "other") else raw_ind
        raw_sec = str(meta.get("sector") or "").strip()
        parent_sec = "Unclassified" if (not raw_sec or raw_sec.lower() == "other") else raw_sec
        if ind not in ind_parents:
            ind_parents[ind] = parent_sec

        rs_entry = rs_map.get(sym) or {}
        rs_val = rs_entry.get("rs")
        try:
            rs_num = float(rs_val) if rs_val is not None else None
        except (TypeError, ValueError):
            rs_num = None

        r1d = _ret_pct(vals, 1)
        r1w = _ret_pct(vals, 5)
        r1m = _ret_pct(vals, 21)
        r3m = _ret_pct(vals, 63)
        rec = {
            "sym": sym,
            "rs": rs_num,
            "up": bool(r1d is not None and r1d > 0),
            "r1d": r1d,
            "r1w": r1w,
            "r1m": r1m,
            "r3m": r3m,
        }
        ind_buckets.setdefault(ind, []).append(rec)

        sub_ind = str(meta.get("sub_industry") or "").strip()
        if sub_ind and sub_ind.lower() != "other":
            sub_buckets.setdefault(sub_ind, []).append(rec)

    def _agg_rows(buckets: Dict[str, List[Dict[str, Any]]], include_parent: bool) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for name, items in buckets.items():
            total = len(items)
            up_cnt = sum(1 for x in items if x["up"])
            rs_vals = [x["rs"] for x in items if x["rs"] is not None]
            r1d_vals = [x["r1d"] for x in items if x["r1d"] is not None]
            r1w_vals = [x["r1w"] for x in items if x["r1w"] is not None]
            r1m_vals = [x["r1m"] for x in items if x["r1m"] is not None]
            r3m_vals = [x["r3m"] for x in items if x["r3m"] is not None]

            ret_1d = round(sum(r1d_vals) / len(r1d_vals), 2) if r1d_vals else None
            ret_1w = round(sum(r1w_vals) / len(r1w_vals), 2) if r1w_vals else None
            ret_1m = round(sum(r1m_vals) / len(r1m_vals), 2) if r1m_vals else None
            ret_3m = round(sum(r3m_vals) / len(r3m_vals), 2) if r3m_vals else None
            flags = {
                "1d": _sign_flag(ret_1d),
                "1w": _sign_flag(ret_1w),
                "1m": _sign_flag(ret_1m),
                "3m": _sign_flag(ret_3m),
            }
            row: Dict[str, Any] = {
                "name": name,
                "count": total,
                "up_count": up_cnt,
                "rs_avg": round(sum(rs_vals) / len(rs_vals), 1) if rs_vals else None,
                "ret_1d_pct": ret_1d,
                "ret_1w_pct": ret_1w,
                "ret_1m_pct": ret_1m,
                "ret_3m_pct": ret_3m,
                "flags": flags,
                "all_green": all(flags[p] == "green" for p in ("1d", "1w", "1m", "3m")),
                "all_red": all(flags[p] == "red" for p in ("1d", "1w", "1m", "3m")),
                "stocks": sorted(x["sym"] for x in items),
            }
            if include_parent:
                row["parent_sector"] = ind_parents.get(name, "Unclassified")
            out.append(row)
        out.sort(key=lambda r: (-(r["ret_1d_pct"] if r["ret_1d_pct"] is not None else -1e9), r["name"].lower()))
        return out

    industries_list = _agg_rows(ind_buckets, include_parent=True)
    sub_industries_list = _agg_rows(sub_buckets, include_parent=False)

    # Sector indices from indices.json (honest flags; 3M left None if not available)
    by_ind_lookup = {r["name"].lower(): r for r in industries_list}
    indices_list: List[Dict[str, Any]] = []
    for idx_row in indices_data.get("indices") or []:
        name = str(idx_row.get("sector") or "").strip()
        if not name:
            continue
        matched = by_ind_lookup.get(name.lower())
        r1d = idx_row.get("ret_1d_pct")
        r1w = idx_row.get("ret_1w_pct")
        r1m = idx_row.get("ret_1m_pct")
        r3m = matched["ret_3m_pct"] if matched else None
        up_down = str(idx_row.get("up_down") or "")
        up_cnt = 0
        total = matched["count"] if matched else 0
        if "/" in up_down:
            parts = up_down.split("/", 1)
            try:
                adv = int(parts[0])
                dec = int(parts[1])
                up_cnt = adv
                if total == 0:
                    total = adv + dec
            except ValueError:
                pass
        elif matched:
            up_cnt = matched["up_count"]
        flags = {
            "1d": _sign_flag(r1d),
            "1w": _sign_flag(r1w),
            "1m": _sign_flag(r1m),
            "3m": _sign_flag(r3m),
        }
        indices_list.append({
            "name": name,
            "parent_sector": str(idx_row.get("parent_sector") or (matched["parent_sector"] if matched else "")),
            "count": total,
            "up_count": up_cnt,
            "rs_avg": idx_row.get("score") if idx_row.get("score") is not None else (matched["rs_avg"] if matched else None),
            "ret_1d_pct": r1d,
            "ret_1w_pct": r1w,
            "ret_1m_pct": r1m,
            "ret_3m_pct": r3m,
            "flags": flags,
            "all_green": all(flags[p] == "green" for p in ("1d", "1w", "1m", "3m")),
            "all_red": all(flags[p] == "red" for p in ("1d", "1w", "1m", "3m")),
            "stocks": matched["stocks"] if matched else [],
        })
    indices_list.sort(key=lambda r: (-(r["ret_1d_pct"] if r["ret_1d_pct"] is not None else -1e9), r["name"].lower()))

    return {
        "asof": asof_ymd,
        "tracked_count": tracked,
        "groups": {
            "industries": industries_list,
            "sub_industries": sub_industries_list,
            "indices": indices_list,
        },
    }


def compute_clusters_payload(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    asof_ymd: str,
    min_stocks: int = 3,
) -> Dict[str, Any]:
    """
    Build ``clusters.json``: for each industry with >= ``min_stocks``, count & share of stocks
    closing at a 3-month (63-bar) high today and 1-month (21-bar) high today.
    """
    sym_meta = sector_map.get("symbols") or {}
    ind_parents: Dict[str, str] = dict(sector_map.get("industries") or {})
    buckets: Dict[str, Dict[str, Any]] = {}

    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        if len(vals) < 2:
            continue
        meta = sym_meta.get(sym) or {}
        raw_ind = str(meta.get("industry") or "").strip()
        ind = "Unclassified" if (not raw_ind or raw_ind.lower() == "other") else raw_ind
        raw_sec = str(meta.get("sector") or "").strip()
        parent_sec = "Unclassified" if (not raw_sec or raw_sec.lower() == "other") else raw_sec
        if ind not in ind_parents:
            ind_parents[ind] = parent_sec

        b = buckets.setdefault(ind, {"total": 0, "h3m": [], "h1m": []})
        b["total"] += 1
        cur = vals[-1]
        if len(vals) >= 63 and cur >= max(vals[-63:]) - 1e-9:
            b["h3m"].append(sym)
        if len(vals) >= 21 and cur >= max(vals[-21:]) - 1e-9:
            b["h1m"].append(sym)

    rows: List[Dict[str, Any]] = []
    for ind, b in buckets.items():
        tot = b["total"]
        if tot < min_stocks:
            continue
        h3m_syms = sorted(b["h3m"])
        h1m_syms = sorted(b["h1m"])
        rows.append({
            "name": ind,
            "parent_sector": ind_parents.get(ind, "Unclassified"),
            "total": tot,
            "h3m_count": len(h3m_syms),
            "h3m_pct": round(len(h3m_syms) / tot * 100.0, 1),
            "h3m_symbols": h3m_syms,
            "h1m_count": len(h1m_syms),
            "h1m_pct": round(len(h1m_syms) / tot * 100.0, 1),
            "h1m_symbols": h1m_syms,
        })

    rows.sort(key=lambda r: (-r["h3m_pct"], -r["h3m_count"], -r["h1m_pct"], r["name"].lower()))
    top5 = [r["name"] for r in rows if r["name"] != "Unclassified" and r["h3m_count"] > 0][:5]
    return {
        "asof": asof_ymd,
        "min_stocks": min_stocks,
        "industries": rows,
        "top5_industries": top5,
    }


def build_closes_payload(
    close_df: "pd.DataFrame",
    asof_ymd: str,
    max_days: int = 250,
) -> Dict[str, Any]:
    """
    Encode up to ``max_days`` daily closes as a column-oriented integer array (price * 100)
    with ``dates`` and ``symbols`` indices for compact browser-side Breadth Explorer queries.
    """
    view = close_df.sort_index().tail(max_days)
    dates = [str(d)[:10] for d in view.index.tolist()]
    symbols = sorted(str(c) for c in view.columns)
    closes_matrix: List[List[Optional[int]]] = []
    for sym in symbols:
        col_vals = view[sym].tolist()
        encoded: List[Optional[int]] = []
        for v in col_vals:
            try:
                fv = float(v)
                encoded.append(int(round(fv * 100)) if fv > 0 and fv == fv else None)
            except (TypeError, ValueError):
                encoded.append(None)
        closes_matrix.append(encoded)
    return {
        "asof": asof_ymd,
        "scale": 100,
        "dates": dates,
        "symbols": symbols,
        "closes": closes_matrix,
    }


def _jdk_rrg_trail(
    sec_index: "pd.Series",
    bench_index: "pd.Series",
    window: int,
    tail_len: int,
) -> Optional[List[List[float]]]:
    """Compute trailing JdK [RS-Ratio, RS-Momentum] pairs around 100 from sector & benchmark indices."""
    import numpy as np

    aligned = sec_index.align(bench_index, join="inner")
    s_ser, b_ser = aligned[0].dropna(), aligned[1].dropna()
    common = s_ser.index.intersection(b_ser.index)
    if len(common) < max(window + tail_len + 2, 12):
        return None
    s_vals = s_ser.loc[common].astype(float)
    b_vals = b_ser.loc[common].astype(float).replace(0.0, np.nan)
    rs = (100.0 * (s_vals / b_vals)).dropna()
    if len(rs) < window + tail_len + 1:
        return None

    rm = rs.rolling(window).mean()
    rstd = rs.rolling(window).std(ddof=0).clip(lower=1e-6)
    rs_ratio = 100.0 + ((rs - rm) / rstd) * 1.5

    roc = rs_ratio.diff(1)
    mm = roc.rolling(max(4, window // 2)).mean()
    mstd = roc.rolling(max(4, window // 2)).std(ddof=0).clip(lower=1e-6)
    rs_mom = 100.0 + ((roc - mm) / mstd) * 1.5

    valid = rs_ratio.notna() & rs_mom.notna()
    rr_tail = rs_ratio[valid].tail(tail_len)
    rm_tail = rs_mom[valid].tail(tail_len)
    if len(rr_tail) < 2:
        return None
    return [[round(float(x), 2), round(float(y), 2)] for x, y in zip(rr_tail.tolist(), rm_tail.tolist())]


def _resample_weekly_friday_last(obj: Any) -> Any:
    """Group daily Series/DataFrame by Friday-ended week without pandas resample timedelta deprecation."""
    periods = obj.index.to_period("W-FRI")
    out = obj.groupby(periods).last()
    out.index = out.index.to_timestamp(how="end").normalize()
    return out


def compute_rrg_payload(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    asof_ymd: str,
    min_stocks: int = 3,
    tail_len: int = 5,
) -> Dict[str, Any]:
    """
    Compute JdK RS-Ratio & RS-Momentum trails across ALL broad sectors and ALL fine industries
    (min ``min_stocks``) for both Weekly and Daily timeframes vs the equal-weighted tracked market.
    """
    import pandas as pd

    if close_df.empty or len(close_df) < 30:
        return {"asof": asof_ymd, "benchmark": "Tracked Market (Eq-Wt)", "weekly": {"dates": [], "sectors": {}}, "daily": {"dates": [], "sectors": {}}}

    df = close_df.sort_index().copy()
    dt_idx = pd.to_datetime(df.index)
    df.index = dt_idx.as_unit("ns") if hasattr(dt_idx, "as_unit") else dt_idx
    rets = df.pct_change(fill_method=None).replace([float("inf"), float("-inf")], float("nan"))
    mkt_ret = rets.mean(axis=1, skipna=True).fillna(0.0)
    bench_daily = (1.0 + mkt_ret).cumprod() * 100.0

    sym_meta = sector_map.get("symbols") or {}
    sec_groups: Dict[str, List[str]] = {}
    ind_groups: Dict[str, List[str]] = {}
    for sym in df.columns:
        meta = sym_meta.get(sym) or {}
        sec = str(meta.get("sector") or "").strip()
        ind = str(meta.get("industry") or "").strip()
        if sec and sec.lower() != "other":
            sec_groups.setdefault(sec, []).append(sym)
        if ind and ind.lower() != "other":
            ind_groups.setdefault(ind, []).append(sym)

    def _build_group_block(groups: Dict[str, List[str]], is_weekly: bool) -> Dict[str, Any]:
        if is_weekly:
            bench_ser = _resample_weekly_friday_last(bench_daily).dropna()
            win = 10
        else:
            bench_ser = bench_daily
            win = 14
        dates_list = [d.strftime("%Y-%m-%d") for d in bench_ser.tail(tail_len).index]
        out_secs: Dict[str, List[List[float]]] = {}
        for name in sorted(groups.keys()):
            cols = [c for c in groups[name] if c in rets.columns]
            if len(cols) < min_stocks:
                continue
            grp_ret = rets[cols].mean(axis=1, skipna=True).fillna(0.0)
            grp_daily = (1.0 + grp_ret).cumprod() * 100.0
            grp_ser = _resample_weekly_friday_last(grp_daily).dropna() if is_weekly else grp_daily
            trail = _jdk_rrg_trail(grp_ser, bench_ser, window=win, tail_len=tail_len)
            if trail:
                out_secs[name] = trail
        return {"dates": dates_list, "sectors": out_secs}

    return {
        "asof": asof_ymd,
        "benchmark": "Tracked Market (Eq-Wt)",
        "weekly": _build_group_block(sec_groups, is_weekly=True),
        "daily": _build_group_block(sec_groups, is_weekly=False),
        "industries_weekly": _build_group_block(ind_groups, is_weekly=True),
        "industries_daily": _build_group_block(ind_groups, is_weekly=False),
    }


def compute_live_rs_payload(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    existing_rs: Dict[str, Any],
    asof_ymd: str,
    liquid_symbols: Optional[Set[str]] = None,
    liquid_only: bool = True,
) -> Dict[str, Any]:
    """Compute weighted multi-horizon RS (1-99 percentile) and 52W High% from 250d closes.

    Full-year stocks (>= 250 bars) and short-history stocks (60-249 bars) are
    ranked in separate percentile pools so short-history stocks do not distort
    full-year rankings. Short-history stocks use renormalized weights across
    available horizons and are flagged ``rs_provisional=True`` /
    ``rs_status="provisional"``.
    """
    FULL_YEAR_BARS = 250
    MIN_RS_BARS = 60

    def _assign_percentiles(scores: Dict[str, float]) -> Dict[str, int]:
        if not scores:
            return {}
        ordered = sorted(scores.items(), key=lambda x: x[1])
        n = len(ordered)
        return {
            sym: max(1, min(99, int(round(1 + (rank_idx / max(1, n - 1)) * 98))))
            for rank_idx, (sym, _) in enumerate(ordered)
        }

    def _short_history_score(vals: List[float]) -> Optional[float]:
        # Use only horizons actually supported by the stock's history, renormalizing weights
        horizons = ((63, 0.4), (126, 0.2), (189, 0.2), (250, 0.2))
        w_sum = 0.0
        weighted = 0.0
        for lookback, weight in horizons:
            if len(vals) > lookback:
                r = _ret_pct(vals, lookback)
                if r is not None:
                    weighted += weight * r
                    w_sum += weight
        if w_sum <= 0.0:
            r_avail = _ret_pct(vals, len(vals) - 1)
            return r_avail
        return weighted / w_sum

    stocks = {k: dict(v) for k, v in (existing_rs.get("stocks") or {}).items()}
    sym_meta = sector_map.get("symbols") or {}
    raw_full_all: Dict[str, float] = {}
    raw_full_liquid: Dict[str, float] = {}
    raw_short_all: Dict[str, float] = {}
    raw_short_liquid: Dict[str, float] = {}
    liq_set = {str(s).upper() for s in liquid_symbols} if liquid_symbols else None

    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        if len(vals) < 2:
            continue
        cur = vals[-1]
        prev = vals[-2]
        chg_pct = round((cur / prev - 1.0) * 100.0, 2) if prev > 0 else 0.0
        hi_52 = max(vals[-252:])
        from_52 = round((cur / hi_52 - 1.0) * 100.0, 1) if hi_52 > 0 else 0.0

        meta = sym_meta.get(sym) or {}
        row = stocks.get(sym, {})
        row["name"] = row.get("name") or sym
        row["close"] = round(cur, 2)
        row["chg_pct"] = chg_pct
        row["from_52w_pct"] = from_52
        row["rs_history_bars"] = len(vals)
        if meta.get("industry") and meta["industry"] != "Other":
            row["sector"] = meta["industry"]
        if meta.get("sector") and meta["sector"] != "Other":
            row["parent_sector"] = meta["sector"]
        stocks[sym] = row

        in_liq = liq_set is None or str(sym).upper() in liq_set
        if len(vals) >= FULL_YEAR_BARS:
            # IBD-style weighted relative strength across 3M/6M/9M/12M
            r3 = _ret_pct(vals, 63) or 0.0
            r6 = _ret_pct(vals, 126) or 0.0
            r9 = _ret_pct(vals, 189) or 0.0
            r12 = _ret_pct(vals, min(250, len(vals) - 1)) or 0.0
            score_val = 0.4 * r3 + 0.2 * r6 + 0.2 * r9 + 0.2 * r12
            raw_full_all[sym] = score_val
            row["rs_provisional"] = False
            if in_liq:
                raw_full_liquid[sym] = score_val
        elif len(vals) >= MIN_RS_BARS:
            score_val = _short_history_score(vals)
            if score_val is not None:
                raw_short_all[sym] = score_val
                row["rs_provisional"] = True
                if in_liq:
                    raw_short_liquid[sym] = score_val
            else:
                row["rs"] = None
                row["rs_all"] = None
                row["rs_provisional"] = False
                row["rs_status"] = "not_rated"
        else:
            row["rs"] = None
            row["rs_all"] = None
            row["rs_provisional"] = False
            row["rs_status"] = "not_rated"

    all_rated_syms = set(raw_full_all) | set(raw_short_all)
    for sym, row in stocks.items():
        if sym not in all_rated_syms:
            row["rs"] = None
            row["rs_all"] = None
            row["rs_provisional"] = False
            row["rs_status"] = "not_rated"

    # Rank full-year and short-history stocks in separate pools (rs_all)
    for sym, pct_all in _assign_percentiles(raw_full_all).items():
        stocks[sym]["rs_all"] = pct_all
    for sym, pct_all in _assign_percentiles(raw_short_all).items():
        stocks[sym]["rs_all"] = pct_all

    active_full = raw_full_liquid if (liquid_only and liq_set is not None) else raw_full_all
    active_short = raw_short_liquid if (liquid_only and liq_set is not None) else raw_short_all
    active_all_syms = set(active_full) | set(active_short)

    for sym in all_rated_syms:
        if sym not in active_all_syms:
            stocks[sym]["rs"] = None
            stocks[sym]["rs_status"] = "not_rated"

    for sym, pct in _assign_percentiles(active_full).items():
        stocks[sym]["rs"] = pct
        stocks[sym]["rs_status"] = "rated"
        stocks[sym]["rs_provisional"] = False

    for sym, pct in _assign_percentiles(active_short).items():
        stocks[sym]["rs"] = pct
        stocks[sym]["rs_status"] = "provisional"
        stocks[sym]["rs_provisional"] = True

    return {
        "asof": asof_ymd,
        "count": len(stocks),
        "rated_count": len(active_full) + len(active_short),
        "rated_full_count": len(active_full),
        "rated_provisional_count": len(active_short),
        "rated_all_count": len(all_rated_syms),
        "liquidity_rule": "MCap > Rs 300 Cr & 30d avg turnover >= Rs 1 Cr (or F&O)" if (liquid_only and liq_set is not None) else "All tracked (>=60 bars; full >=250b and provisional 60-249b ranked separately)",
        "stocks": stocks,
    }


def compute_live_read_sessions_highs(
    close_df: "pd.DataFrame",
    existing_read: Dict[str, Any],
    existing_sessions: Dict[str, Any],
    nifty_pct_from_high: Optional[float],
    asof_ymd: str,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """Compute live Market Read (>50-DMA, 1M/6M/52W highs/lows), Sessions strip, and Highs-Lows."""
    total = 0
    above_50 = 0
    up_today = 0
    h1 = l1 = h6 = l6 = h52 = l52 = 0

    for sym in close_df.columns:
        ser = close_df[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        if len(vals) < 22:
            continue
        total += 1
        cur = vals[-1]
        if cur > vals[-2]:
            up_today += 1
        sma_win = vals[-50:] if len(vals) >= 50 else vals
        if cur > (sum(sma_win) / len(sma_win)):
            above_50 += 1

        if cur >= max(vals[-21:]) - 1e-9:
            h1 += 1
        elif cur <= min(vals[-21:]) + 1e-9:
            l1 += 1

        w6 = vals[-126:] if len(vals) >= 126 else vals
        if len(vals) >= 63:
            if cur >= max(w6) - 1e-9:
                h6 += 1
            elif cur <= min(w6) + 1e-9:
                l6 += 1

        w52 = vals[-252:] if len(vals) >= 252 else vals
        if len(vals) >= 126:
            if cur >= max(w52) - 1e-9:
                h52 += 1
            elif cur <= min(w52) + 1e-9:
                l52 += 1

    p50 = round((above_50 / total) * 100.0, 1) if total > 0 else 0.0
    n1, n6, n52 = h1 - l1, h6 - l6, h52 - l52
    thrust = int(round((up_today / total) * 100.0)) if total > 0 else 0
    if p50 >= 60.0 and n1 > 0:
        verdict = "Bullish"
        read_tag = "bullish"
    elif p50 <= 40.0 and n1 < 0:
        verdict = "Bearish"
        read_tag = "bearish"
    else:
        verdict = "Mixed"
        read_tag = "mixed"

    hist = [dict(x) for x in (existing_read.get("history") or []) if x.get("date") != asof_ymd]
    prev_entry = hist[-1] if hist else {}
    yday = {
        "n1": prev_entry.get("n1", 0) or 0,
        "n6": prev_entry.get("n6", 0) or 0,
        "n52": prev_entry.get("n52", 0) or 0,
    }
    try:
        lbl = dt.datetime.strptime(asof_ymd, "%Y-%m-%d").strftime("%d/%m/%y")
    except ValueError:
        lbl = asof_ymd
    today_hist = {
        "date": asof_ymd,
        "label": lbl,
        "p50": p50,
        "n1": n1,
        "n6": n6,
        "n52": n52,
        "thrust": thrust,
        "read": read_tag,
    }
    hist.append(today_hist)
    hist = sorted(hist, key=lambda r: r.get("date") or "")[-271:]

    summary_text = f"{p50:.1f}% above 50-DMA · 1M H/L {h1}/{l1} · 52W H/L {h52}/{l52}."
    read_out = {
        "asof": asof_ymd,
        "total_stocks": total,
        "verdict": verdict,
        "summary_text": summary_text,
        "nifty_pct_from_high": nifty_pct_from_high if nifty_pct_from_high is not None else existing_read.get("nifty_pct_from_high"),
        "today": {"p50": p50, "h1": h1, "l1": l1, "h6": h6, "l6": l6, "h52": h52, "l52": l52},
        "yday": yday,
        "read_labels": {
            "strength": "Broad participation across tracked NSE equities.",
            "healthy": "Majority of tracked stocks above 50-DMA with positive net highs.",
            "mixed": "Split participation across industries; selective setups only.",
            "soft": "Under half of tracked stocks above 50-DMA with negative net highs.",
            "weak": "Narrow participation; most tracked industries below key averages.",
        },
        "history": hist,
    }

    sess_list = [dict(x) for x in (existing_sessions.get("sessions") or []) if x.get("date") != asof_ymd]
    sess_list.append({"date": asof_ymd, "label": lbl, "read": read_tag, "thrust": thrust, "p50": p50})
    sess_list = sorted(sess_list, key=lambda r: r.get("date") or "")[-271:]
    sessions_out = {"asof": asof_ymd, "count": len(sess_list), "sessions": sess_list}

    hl_out = {
        "asof": asof_ymd,
        "horizons": [
            {"period": "1M", "lows": l1, "net": n1, "highs": h1, "yday_net": yday["n1"]},
            {"period": "6M", "lows": l6, "net": n6, "highs": h6, "yday_net": yday["n6"]},
        ],
    }
    return read_out, sessions_out, hl_out


SECTOR_SCORE_CONFIG: Dict[str, Any] = {
    "default_version": "v2",
    "v1": {"liquid_only": False, "min_group_size": 3, "weights": (0.45, 0.30, 0.25)},
    "v2": {"liquid_only": True, "min_group_size": 5, "weights": (0.45, 0.30, 0.25)},
}

# Consolidate overlapping / tiny sub-industry labels into clean Sector Desk-style buckets (used for v2 Top 7)
SECTOR_CANONICAL_MAP: Dict[str, str] = {
    "pharma": "Pharma & Healthcare",
    "pharma & health": "Pharma & Healthcare",
    "pharma & healthcare": "Pharma & Healthcare",
    "healthcare": "Pharma & Healthcare",
    "hospitals": "Pharma & Healthcare",
    "medical care facilities": "Pharma & Healthcare",
    "diagnostics": "Pharma & Healthcare",
    "defence": "Defence & Aerospace",
    "aerospace & defence": "Defence & Aerospace",
    "defence & aerospace": "Defence & Aerospace",
    "textiles": "Textiles & Apparel",
    "textiles & apparel": "Textiles & Apparel",
    "auto": "Auto & Auto Parts",
    "auto & auto parts": "Auto & Auto Parts",
    "automobiles & auto components": "Auto & Auto Parts",
    "chemicals": "Chemicals",
    "chemicals & specialty": "Chemicals",
    "specialty chemicals": "Chemicals",
    "metal fabrication": "Industrial Products & Machinery",
    "metal fabrication & engineering": "Industrial Products & Machinery",
    "capital goods": "Industrial Products & Machinery",
    "capital goods & machinery": "Industrial Products & Machinery",
    "industrial products & machinery": "Industrial Products & Machinery",
    "diversified industrials": "Industrial Products & Machinery",
    "electronics": "Electronics & EMS",
    "electronics & ems": "Electronics & EMS",
    "ems": "Electronics & EMS",
    "consumer": "Consumer & Retail",
    "consumer durables & lifestyle": "Consumer & Retail",
    "consumer retail & services": "Consumer & Retail",
    "it": "IT & Software",
    "it & software services": "IT & Software",
    "financial services & capital markets": "Financials & Capital Markets",
    "capital markets": "Financials & Capital Markets",
    "nbfcs & lenders": "NBFCs & Lenders",
    "electrical equipment & cables": "Electrical Equipment & Cables",
    "hospitals & diagnostics": "Hospitals & Diagnostics",
    "banks": "Banks",
    "banking": "Banks",
}


def canonicalize_sector_bucket(raw_ind: str) -> str:
    """Map fine or overlapping industry labels to clean, non-overlapping buckets."""
    key = " ".join(str(raw_ind or "").strip().lower().split())
    return SECTOR_CANONICAL_MAP.get(key, str(raw_ind or "").strip())


def compute_live_sectors_and_setups(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    rs_stocks: Dict[str, Any],
    existing_sectors: Dict[str, Any],
    asof_ymd: str,
    liquid_symbols: Optional[Set[str]] = None,
    score_version: Optional[str] = None,
    turnover_map: Optional[Dict[str, Optional[float]]] = None,
    sector_history: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """Compute live Top 7 industries (sectors.json) and Daily/Weekly Swing Setups from 250d closes."""
    import os
    import pandas as pd

    ver_req = str(score_version or os.environ.get("SECTOR_SCORE_VERSION") or SECTOR_SCORE_CONFIG["default_version"]).strip().lower()
    active_ver = ver_req if ver_req in ("v1", "v2") else "v2"
    ver_cfg = SECTOR_SCORE_CONFIG[active_ver]
    w_rs, w_50, w_52 = ver_cfg["weights"]
    use_liq = bool(ver_cfg["liquid_only"] and liquid_symbols)
    min_sz = int(ver_cfg["min_group_size"]) if use_liq else 3
    liq_set = {str(s).strip().upper() for s in (liquid_symbols or set()) if str(s).strip()}

    sym_meta = sector_map.get("symbols") or {}
    ind_parents = dict(sector_map.get("industries") or {})
    ind_members: Dict[str, List[Dict[str, Any]]] = {}

    df_dt = close_df.sort_index().copy()
    dt_idx = pd.to_datetime(df_dt.index)
    df_dt.index = dt_idx.as_unit("ns") if hasattr(dt_idx, "as_unit") else dt_idx
    df_wk = _resample_weekly_friday_last(df_dt)

    daily_hits: List[Tuple[str, str, int, str]] = []  # (sym, industry, rs, setup_desc)
    weekly_hits: List[Tuple[str, str, int]] = []

    for sym in df_dt.columns:
        ser = df_dt[sym].dropna()
        vals = [float(x) for x in ser.tolist() if x is not None and float(x) > 0]
        if len(vals) < 22:
            continue
        meta = sym_meta.get(sym) or {}
        raw_ind = str(meta.get("industry") or "").strip()
        if not raw_ind or raw_ind.lower() == "other":
            continue
        raw_sec = str(meta.get("sector") or "").strip()
        if raw_ind not in ind_parents and raw_sec and raw_sec.lower() != "other":
            ind_parents[raw_ind] = raw_sec

        cur = vals[-1]
        r1d = _ret_pct(vals, 1) or 0.0
        r1w = _ret_pct(vals, 5) or 0.0
        r2w = _ret_pct(vals, 10) or 0.0
        r1m = _ret_pct(vals, 21) or 0.0
        sma20 = sum(vals[-20:]) / len(vals[-20:]) if len(vals) >= 20 else sum(vals) / len(vals)
        sma50 = sum(vals[-50:]) / len(vals[-50:]) if len(vals) >= 50 else sum(vals) / len(vals)
        above50 = cur > sma50
        dist20_pct = (cur / sma20 - 1.0) * 100.0 if sma20 > 0 else 0.0
        hi52 = max(vals[-252:])
        from52 = (cur / hi52 - 1.0) * 100.0 if hi52 > 0 else -50.0
        box10 = vals[-10:] if len(vals) >= 10 else vals
        rng10 = (max(box10) - min(box10)) / cur * 100.0 if cur > 0 else 99.0
        rs_raw = (rs_stocks.get(sym) or {}).get("rs")
        rs_val = int(rs_raw) if rs_raw is not None else None

        # Sector Desk-style leader setup tag
        if len(vals) >= 40 and rng10 <= 7.5 and from52 >= -12.0 and above50:
            setup_tag = "tight"
        elif len(vals) >= 40 and above50 and -15.0 <= from52 <= -3.0 and -5.0 <= dist20_pct <= 3.0:
            setup_tag = "pullback"
        elif dist20_pct >= 10.0:
            setup_tag = "extended"
        else:
            setup_tag = ""

        bucket_name = canonicalize_sector_bucket(raw_ind) if active_ver == "v2" else raw_ind
        if bucket_name not in ind_parents and raw_sec and raw_sec.lower() != "other":
            ind_parents[bucket_name] = raw_sec

        ind_members.setdefault(bucket_name, []).append({
            "sym": sym,
            "rs": rs_val,
            "above50": above50,
            "up5_2w": r2w >= 5.0,
            "near52": from52 >= (-15.0 if active_ver == "v2" else -10.0),
            "setup_tag": setup_tag,
            "ret_1d_pct": round(r1d, 2),
            "ret_1w_pct": round(r1w, 2),
            "ret_1m_pct": round(r1m, 2),
            "from_high_pct": round(from52, 1),
        })

        # Daily tight base near highs
        if rs_val is not None and len(vals) >= 60 and rs_val >= 65 and above50 and from52 >= -12.0:
            if rng10 <= 7.5:
                daily_hits.append((sym, bucket_name, rs_val, f"Tight {rng10:.1f}% 10d base"))

        # Weekly tight base near highs
        if sym in df_wk.columns:
            w_vals = [float(x) for x in df_wk[sym].dropna().tolist() if x is not None and float(x) > 0]
            if rs_val is not None and len(w_vals) >= 20 and rs_val >= 65 and from52 >= -15.0:
                sma10w = sum(w_vals[-10:]) / 10.0
                if w_vals[-1] > sma10w:
                    box4w = w_vals[-4:]
                    rng4w = (max(box4w) - min(box4w)) / w_vals[-1] * 100.0
                    if rng4w <= 9.0:
                        weekly_hits.append((sym, bucket_name, rs_val))

    prev_ranks = {
        str(x.get("sector") or "").lower(): x
        for x in (existing_sectors.get("top_sectors") or [])
    }

    scored_inds: List[Dict[str, Any]] = []
    daily_by_ind_count: Dict[str, int] = {}
    for _, ind, _, _ in daily_hits:
        daily_by_ind_count[ind] = daily_by_ind_count.get(ind, 0) + 1

    for ind, members in ind_members.items():
        scoring_members = [m for m in members if m["sym"] in liq_set] if use_liq else members
        if len(scoring_members) < min_sz:
            continue
        tot = len(scoring_members)
        rated_rs = [m["rs"] for m in scoring_members if m["rs"] is not None]
        rs_avg = (sum(rated_rs) / len(rated_rs)) if rated_rs else 50.0
        if active_ver == "v2":
            leaders_passed = sum(1 for m in scoring_members if m["rs"] is not None and m["rs"] >= 80 and m["above50"] and m["near52"])
            in_setup_cnt = sum(1 for m in scoring_members if m.get("setup_tag") in ("tight", "pullback"))
        else:
            leaders_passed = sum(1 for m in scoring_members if m["rs"] is not None and m["rs"] >= 70 and m["above50"])
            in_setup_cnt = daily_by_ind_count.get(ind, 0)
        near_cnt = sum(1 for m in scoring_members if m["near52"])
        above50_pct = sum(1 for m in scoring_members if m["above50"]) / tot * 100.0
        r1d_avg = round(sum(m["ret_1d_pct"] for m in scoring_members) / tot, 2)
        r1w_avg = round(sum(m["ret_1w_pct"] for m in scoring_members) / tot, 2)
        r1m_avg = round(sum(m["ret_1m_pct"] for m in scoring_members) / tot, 2)

        score = int(round(min(99, max(1, w_rs * rs_avg + w_50 * above50_pct + w_52 * (near_cnt / tot * 100.0)))))
        up5_2w_pct = sum(1 for m in scoring_members if m.get("up5_2w")) / tot * 100.0
        if above50_pct >= 65:
            sup_lvl, sup_txt = "strong", "most of the group is in an uptrend"
        elif above50_pct >= 40:
            sup_lvl, sup_txt = "some", "part of the group is in an uptrend"
        else:
            sup_lvl, sup_txt = ("thin", "only the leaders are moving") if active_ver == "v2" else ("weak", "few stocks in an uptrend")

        # Strongest leaders: prefer liquid stocks (turnover >= 10 Cr when known) within 15% of 52W high, sorted by 1W return
        tmap = turnover_map or {}
        near_leaders = [
            m for m in scoring_members
            if m["from_high_pct"] >= -15.0 and (tmap.get(m["sym"]) is None or tmap.get(m["sym"], 0) >= 10.0)
        ]
        pool = near_leaders if len(near_leaders) >= 3 else scoring_members
        top_stocks = sorted(pool, key=lambda m: (-m["ret_1w_pct"], -(m["rs"] if m["rs"] is not None else -1)))[:8]
        scored_inds.append({
            "sector": ind,
            "parent_sector": ind_parents.get(ind, "Other"),
            "score": score,
            "_lcnt": leaders_passed,
            "_lshr": leaders_passed / tot * 100.0,
            "_u2w": up5_2w_pct,
            "leaders_passed": leaders_passed,
            "leaders_total": tot,
            "near_52w_count": near_cnt,
            "near_52w_total": tot,
            "in_setup_count": in_setup_cnt,
            "ret_1d_pct": r1d_avg,
            "ret_1w_pct": r1w_avg,
            "ret_1m_pct": r1m_avg,
            "support_level": sup_lvl,
            "support_text": sup_txt,
            "stocks": [
                {
                    "sym": m["sym"],
                    "ret_1d_pct": m["ret_1d_pct"],
                    "ret_1w_pct": m["ret_1w_pct"],
                    "from_high_pct": m["from_high_pct"],
                    "turnover_cr": (turnover_map or {}).get(m["sym"]),
                    **({"tag": m["setup_tag"]} if m.get("setup_tag") else {}),
                }
                for m in top_stocks
            ],
        })

    if active_ver == "v2" and len(scored_inds) >= 2:
        def _pct_ranks(vals_list: List[float]) -> List[float]:
            n_v = len(vals_list)
            order = sorted(range(n_v), key=lambda k: vals_list[k])
            ranks = [0.0] * n_v
            pos = 0
            while pos < n_v:
                end = pos
                while end + 1 < n_v and vals_list[order[end + 1]] == vals_list[order[pos]]:
                    end += 1
                rk = 100.0 if n_v == 1 else (pos + end) / 2.0 * 100.0 / (n_v - 1)
                for k in range(pos, end + 1):
                    ranks[order[k]] = rk
                pos = end + 1
            return ranks

        p_cnt = _pct_ranks([float(r["_lcnt"]) for r in scored_inds])
        p_shr = _pct_ranks([float(r["_lshr"]) for r in scored_inds])
        p_u2w = _pct_ranks([float(r["_u2w"]) for r in scored_inds])
        for idx_r, r in enumerate(scored_inds):
            r["score"] = int(round(min(99, max(1, 0.40 * p_cnt[idx_r] + 0.30 * p_shr[idx_r] + 0.30 * p_u2w[idx_r]))))
    for r in scored_inds:
        r.pop("_lcnt", None)
        r.pop("_lshr", None)
        r.pop("_u2w", None)

    if active_ver == "v2":
        # Sector Desk tier priority: 3+ leaders first, then 2 leaders, then <2 leaders
        scored_inds.sort(
            key=lambda r: (
                -(2 if r["leaders_passed"] >= 3 else (1 if r["leaders_passed"] >= 2 else 0)),
                -r["score"],
                -r["ret_1m_pct"],
                -r["ret_1w_pct"],
                r["sector"].lower(),
            )
        )
    else:
        scored_inds.sort(key=lambda r: (-r["score"], -r["ret_1m_pct"], -r["ret_1w_pct"], r["sector"].lower()))

    # Build multi-day history lookup from sector_history.json (newest prior date first)
    hist_entries = [
        e for e in ((sector_history or {}).get("entries") or [])
        if isinstance(e, dict) and str(e.get("date") or "") < asof_ymd
    ]
    hist_entries.sort(key=lambda e: str(e.get("date") or ""), reverse=True)
    hist_prev_map = {
        str(x.get("sector") or "").lower(): x
        for x in (hist_entries[0].get("top_n") or [])
        if isinstance(x, dict)
    } if hist_entries else {}

    top7: List[Dict[str, Any]] = []
    top7_names: Set[str] = set()
    rank_lookup: Dict[str, int] = {}
    score_lookup: Dict[str, int] = {}

    for idx, row in enumerate(scored_inds, start=1):
        rank_lookup[row["sector"]] = idx
        score_lookup[row["sector"]] = row["score"]
        if idx <= 7:
            top7_names.add(row["sector"])
            sec_lc = row["sector"].lower()
            prev = hist_prev_map.get(sec_lc) or prev_ranks.get(sec_lc)
            was_rank = prev.get("rank") if prev else None
            rank_delta = (was_rank - idx) if was_rank else 0
            if hist_entries:
                streak_weeks = 1
                for he in hist_entries:
                    seen_names = {str(x.get("sector") or "").lower() for x in (he.get("top_n") or []) if isinstance(x, dict)}
                    if sec_lc in seen_names:
                        streak_weeks += 1
                    else:
                        break
            elif prev:
                prev_weeks = prev.get("streak_weeks")
                streak_weeks = (prev_weeks + 1) if isinstance(prev_weeks, int) and prev_weeks >= 1 else (3 if "3+" in str(prev.get("streak") or "") else 2)
            else:
                streak_weeks = 1
            streak = (
                "3+ weeks in the Top 7"
                if streak_weeks >= 3
                else "2nd week in the Top 7"
                if streak_weeks == 2
                else "New in the Top 7 this week"
            )
            top7.append({
                "rank": idx,
                "rank_delta": rank_delta,
                "was_rank": was_rank,
                "streak": streak,
                "streak_weeks": streak_weeks,
                **row,
            })

    lookup_by_sym: Dict[str, Any] = {}
    for ind, members in ind_members.items():
        rk = rank_lookup.get(ind)
        sc = score_lookup.get(ind)
        in7 = ind in top7_names
        p_sec = ind_parents.get(ind, "Other")
        for m in members:
            lookup_by_sym[m["sym"]] = {
                "sector": ind,
                "parent_sector": p_sec,
                "rank": rk,
                "score": sc,
                "in_top7": in7,
            }

    formula_str = (
        f"Percentile rank: 40% leader count + 30% leader share + 30% 2W >=5% share; 3+ leaders first; leaders = RS>=80, >50DMA, within 15% of 52W high ({'liquid' if use_liq else 'all'}, min {min_sz})"
        if active_ver == "v2"
        else f"{w_rs:.2f}*RS + {w_50:.2f}*>50DMA + {w_52:.2f}*Near52W ({'liquid' if use_liq else 'all'}, min {min_sz})"
    )
    sectors_out = {
        "asof": asof_ymd,
        "score_version": active_ver,
        "score_formula": formula_str,
        "top_sectors": top7,
        "lookup_by_symbol": lookup_by_sym,
    }

    # Build setups-daily.json
    daily_groups_map: Dict[str, List[Tuple[str, int, str]]] = {}
    for sym, ind, rs_v, setup_desc in daily_hits:
        daily_groups_map.setdefault(ind, []).append((sym, rs_v, setup_desc))
    daily_groups = []
    daily_by_sym = {}
    for ind in sorted(daily_groups_map.keys(), key=lambda k: (-(1 if k in top7_names else 0), -len(daily_groups_map[k]), k.lower())):
        items_sorted = sorted(daily_groups_map[ind], key=lambda x: (-x[1], x[0]))
        syms_list = [x[0] for x in items_sorted]
        in7 = ind in top7_names
        daily_groups.append({"sector": ind, "count": len(syms_list), "in_top7": in7, "weekly_only": False, "symbols": syms_list})
        for s, _, desc in items_sorted:
            daily_by_sym[s] = {"sector": ind, "in_top7": in7, "weekly_only": False, "name": "", "status": "Active", "setup": desc, "r1m": None}
    setups_daily_out = {"asof": asof_ymd, "count": len(daily_by_sym), "groups": daily_groups, "by_symbol": daily_by_sym}

    # Build setups-weekly.json
    weekly_sorted = sorted(weekly_hits, key=lambda x: (-(1 if x[1] in top7_names else 0), -x[2], x[0]))
    weekly_items = []
    weekly_by_sym = {}
    weekly_sectors_set: Set[str] = set()
    for sym, ind, _ in weekly_sorted:
        in7 = ind in top7_names
        weekly_sectors_set.add(ind)
        weekly_items.append({"sym": sym, "sector": ind, "in_top7": in7})
        weekly_by_sym[sym] = {"sector": ind, "in_top7": in7}
    weekly_only = sorted(s for s in weekly_sectors_set if s not in daily_groups_map)
    top7_weekly_only = [s for s in weekly_only if s in top7_names]
    setups_weekly_out = {
        "asof": asof_ymd,
        "count": len(weekly_items),
        "items": weekly_items,
        "weekly_only_sectors": weekly_only,
        "top7_weekly_only": top7_weekly_only,
        "by_symbol": weekly_by_sym,
    }
    return sectors_out, setups_daily_out, setups_weekly_out


def compute_subsectors_payload(
    close_df: "pd.DataFrame",
    sector_map: Dict[str, Any],
    rs_stocks: Dict[str, Any],
    sectors_data: Dict[str, Any],
    asof_ymd: str,
    max_parts: int = 3,
    max_stocks: int = 3,
) -> Dict[str, Any]:
    """Build Top 3 strongest sub-sectors for each Top 7 sector using real closes and RS."""
    import statistics

    sym_meta = sector_map.get("symbols") or {}
    top_sectors = sectors_data.get("top_sectors") or []
    out_sectors: List[Dict[str, Any]] = []

    for sec in top_sectors:
        sec_name = str(sec.get("sector") or "").strip()
        if not sec_name:
            continue
        sec_rank = int(sec.get("rank") or len(out_sectors) + 1)

        # Group stocks belonging to this canonical Top 7 sector by sub_industry
        parts_map: Dict[str, List[Dict[str, Any]]] = {}
        for sym, meta in sym_meta.items():
            raw_ind = str((meta or {}).get("industry") or "").strip()
            if not raw_ind or raw_ind == "Other":
                continue
            if canonicalize_sector_bucket(raw_ind) != sec_name:
                continue
            if sym not in close_df.columns:
                continue
            vals = [float(x) for x in close_df[sym].dropna().tolist() if x is not None and float(x) > 0]
            if len(vals) < 22:
                continue
            cur = vals[-1]
            r1m = _ret_pct(vals, 21)
            sma50 = sum(vals[-50:]) / len(vals[-50:]) if len(vals) >= 50 else sum(vals) / len(vals)
            rs_raw = (rs_stocks.get(sym) or {}).get("rs")
            rs_val = int(rs_raw) if rs_raw is not None else None
            sub_name = str((meta or {}).get("sub_industry") or raw_ind).strip() or raw_ind
            if sub_name == "Other":
                continue
            parts_map.setdefault(sub_name, []).append({
                "sym": sym,
                "rs": rs_val,
                "r1m": r1m,
                "above50": cur > sma50,
            })

        scored_parts: List[Dict[str, Any]] = []
        for sub_name, members in parts_map.items():
            if len(members) < 2:
                continue
            r1m_vals = [float(m["r1m"]) for m in members if m["r1m"] is not None]
            med_1m = round(statistics.median(r1m_vals), 1) if r1m_vals else 0.0
            rs_vals = [int(m["rs"]) for m in members if m["rs"] is not None]
            rs_avg = (sum(rs_vals) / len(rs_vals)) if rs_vals else 50.0
            abv50_pct = sum(1 for m in members if m["above50"]) / len(members) * 100.0
            # Blend RS strength (50%), breadth >50DMA (30%), and 1M move (20%) scaled 1..99
            m_norm = max(0.0, min(100.0, (med_1m + 10.0) * 3.5))
            sc = int(round(max(1, min(99, 0.50 * rs_avg + 0.30 * abv50_pct + 0.20 * m_norm))))
            top_st = sorted(members, key=lambda m: (-(m["rs"] if m["rs"] is not None else -1), -(m["r1m"] if m["r1m"] is not None else -999)))[:max_stocks]
            scored_parts.append({
                "name": sub_name,
                "score": sc,
                "median_1m_pct": med_1m,
                "count": len(members),
                "stocks": [{"sym": m["sym"], "rs": m["rs"]} for m in top_st],
            })

        scored_parts.sort(key=lambda p: (-p["score"], -p["median_1m_pct"], p["name"].lower()))
        chosen = scored_parts[:max_parts]
        for idx_p, p in enumerate(chosen, start=1):
            p["rank"] = idx_p

        out_sectors.append({
            "rank": sec_rank,
            "sector": sec_name,
            "single_part": len(scored_parts) <= 1,
            "parts": chosen,
        })

    return {"asof": asof_ymd, "count": len(out_sectors), "sectors": out_sectors}


INDEX_FAMILIES: Dict[str, Set[str]] = {
    "health": {"healthcare", "midsmall healthcare", "pharma", "hospitals"},
    "capmkt": {"capital markets", "midsmall financial services"},
    "bank": {"bank", "private bank", "psu bank", "financial services"},
    "realty": {"realty", "real estate", "reits & realty", "housing", "core housing"},
    "consumption": {"india consumption", "midsmall india consumption", "non-cyclical consumer", "fmcg", "india new age consumption"},
    "it": {"it", "midsmall it & telecom", "india digital", "india internet"},
    "infra": {"infrastructure", "india infrastructure & logistics"},
    "auto": {"auto", "ev & new age automotive", "mobility", "transportation & logistics"},
    "psu": {"pse", "cpse", "india railways psu"},
    "energy": {"energy", "oil & gas", "power"},
    "metal": {"metal", "commodities"},
}


INDEX_SKIP_WORDS = (
    "EQUAL WEIGHT", "EQL WGT", "ESG", "SHARIAH", "LIQUID", "GROUP",
    "25/50", "EX-", "LOW VOL", "QUALITY", "ALPHA", "VALUE", "MOMENTUM",
    "DIVIDEND", "GROWTH", "TOTAL MARKET", "CORPORATE", "SME",
    "MULTICAP", ":", "NIFTY100 ", "NIFTY200 ", "NIFTY500 ", "NIFTY50 ",
    "TOP 10", "TOP 15", "TOP 20", "CONGLOMERATE", "50:30:20",
    "G-SEC", "BOND", "SDL", "DEBT", "T-BILL", "LIQUIDITY", "GILT",
    "INDIA VIX", "NIFTY 50", "NIFTY 100", "NIFTY 200", "NIFTY 500",
    "NIFTY NEXT 50", "MIDCAP", "SMALLCAP", "MICROCAP", "LARGECAP",
    "MIDSMALLCAP", "LARGE & MIDCAP", "MIDSMALL", "HIGH BETA", "BETA",
    "FPI 150", "CONCENTRATED", "NIFTY 10", "NIFTY 20", "NIFTY 40",
)
INDEX_NOT_INDUSTRY = ()


def is_sector_index_name(name: str) -> bool:
    """Return True only for genuine NSE sector/thematic industry indices (exclude bonds, G-Secs, strategy, broad-cap)."""
    up = str(name or "").strip().upper()
    if not up:
        return False
    if up in ("NIFTY BANK", "NIFTY FINANCIAL SERVICES", "NIFTY FIN SERVICE"):
        return True
    if any(w in up for w in INDEX_SKIP_WORDS):
        return False
    if any(w in up for w in INDEX_NOT_INDUSTRY):
        return False
    return True


def add_index_family_tags(indices_payload: Dict[str, Any]) -> Dict[str, Any]:
    """Trim non-sector NSE indices, re-rank cleanly, and tag look-alike indices with `dup_of`."""
    raw_rows = list(indices_payload.get("indices") or [])
    rows = [r for r in raw_rows if is_sector_index_name(r.get("sector") or r.get("name") or "")]
    if not rows:
        rows = raw_rows
    rows = sorted(rows, key=lambda r: int(r.get("rank") or 9999))
    for new_rk, r in enumerate(rows, start=1):
        r["rank"] = new_rk
        r.pop("dup_of", None)
    indices_payload["indices"] = rows
    indices_payload["count"] = len(rows)
    seen_family: Dict[str, str] = {}
    for row in rows:
        raw_name = str(row.get("sector") or row.get("name") or "").strip()
        low_name = raw_name.lower()
        norm_name = low_name[6:].strip() if low_name.startswith("nifty ") else low_name
        fam_hit = None
        for fam, members in INDEX_FAMILIES.items():
            if norm_name in members:
                fam_hit = fam
                break
        if fam_hit:
            if fam_hit in seen_family:
                row["dup_of"] = seen_family[fam_hit]
            else:
                seen_family[fam_hit] = raw_name
                row.pop("dup_of", None)
        else:
            row.pop("dup_of", None)
    return indices_payload


CAP_SEGMENTS = [
    ("Large Cap", "Nifty 100", "https://www.niftyindices.com/IndexConstituent/ind_nifty100list.csv"),
    ("Mid Cap", "Nifty Midcap 150", "https://www.niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv"),
    ("Small Cap", "Nifty Smallcap 250", "https://www.niftyindices.com/IndexConstituent/ind_niftysmallcap250list.csv"),
    ("Micro Cap", "Nifty Microcap 250", "https://www.niftyindices.com/IndexConstituent/ind_niftymicrocap250_list.csv"),
]


def fetch_cap_buckets() -> Dict[str, List[str]]:
    """Fetch Nifty 100 / Midcap 150 / Smallcap 250 / Microcap 250 constituent lists."""
    buckets: Dict[str, List[str]] = {}
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", "Accept": "*/*"}
    for seg_name, _, url in CAP_SEGMENTS:
        try:
            resp = requests.get(url, headers=headers, timeout=15)
            if resp.ok:
                syms = [
                    str(r.get("Symbol") or "").strip().upper()
                    for r in csv.DictReader(io.StringIO(resp.text))
                    if str(r.get("Symbol") or "").strip()
                ]
                if syms:
                    buckets[seg_name] = syms
        except Exception:
            continue
    return buckets


def fetch_sector_daily_turnover(
    symbols: List[str],
    cache_dir: Path,
    chunk_size: int = 100,
) -> "pd.DataFrame":
    """
    Fetch/update a ~70-session daily traded-value matrix (Close * Volume in INR)
    cached in ``sector_1d_turnover.parquet`` for cap-segment money-flow charts.
    """
    import pandas as pd
    import yfinance as yf

    if not symbols:
        return pd.DataFrame()

    cache_dir.mkdir(parents=True, exist_ok=True)
    parquet_path = cache_dir / "sector_1d_turnover.parquet"
    existing = pd.DataFrame()
    if parquet_path.exists():
        try:
            existing = pd.read_parquet(parquet_path)
            existing.index = pd.to_datetime(existing.index).strftime("%Y-%m-%d")
        except Exception as exc:
            log.warning("Could not read sector turnover cache (%s); rebuilding", exc)
            existing = pd.DataFrame()

    today_ymd = now_ist().date().strftime("%Y-%m-%d")
    missing_syms = [s for s in symbols if s not in existing.columns]
    need_full = existing.empty or len(existing) < 55

    if not need_full and not missing_syms and len(existing.index) > 0 and str(existing.index[-1]) >= today_ymd:
        return existing[[s for s in symbols if s in existing.columns]].tail(75)

    def _download_turn(sym_list: List[str], period: str) -> pd.DataFrame:
        parts: List[pd.DataFrame] = []
        for i in range(0, len(sym_list), chunk_size):
            batch = sym_list[i : i + chunk_size]
            tickers = [s if (s.startswith("^") or "." in s) else f"{s}.NS" for s in batch]
            try:
                raw = yf.download(
                    tickers=tickers,
                    period=period,
                    interval="1d",
                    group_by="ticker",
                    auto_adjust=False,
                    threads=True,
                    progress=False,
                )
            except Exception as exc:
                log.warning("yfinance turnover chunk failed (%s)", exc)
                continue
            if raw is None or raw.empty:
                continue
            turn_dict: Dict[str, pd.Series] = {}
            if isinstance(raw.columns, pd.MultiIndex):
                lvl0 = set(raw.columns.get_level_values(0))
                lvl1 = set(raw.columns.get_level_values(1))
                for s, tk in zip(batch, tickers):
                    c_ser = v_ser = None
                    if tk in lvl0 and "Close" in raw[tk] and "Volume" in raw[tk]:
                        c_ser, v_ser = raw[tk]["Close"], raw[tk]["Volume"]
                    elif "Close" in lvl0 and "Volume" in lvl0 and tk in lvl1:
                        c_ser, v_ser = raw["Close"][tk], raw["Volume"][tk]
                    if c_ser is not None and v_ser is not None:
                        tv = (c_ser * v_ser).dropna()
                        if not tv.empty:
                            turn_dict[s] = tv
            elif "Close" in raw.columns and "Volume" in raw.columns and len(batch) == 1:
                tv = (raw["Close"] * raw["Volume"]).dropna()
                if not tv.empty:
                    turn_dict[batch[0]] = tv
            if turn_dict:
                chunk_df = pd.DataFrame(turn_dict)
                chunk_df.index = pd.to_datetime(chunk_df.index).strftime("%Y-%m-%d")
                chunk_df = chunk_df[~chunk_df.index.duplicated(keep="last")]
                parts.append(chunk_df)
        if not parts:
            return pd.DataFrame()
        merged = pd.concat(parts, axis=1)
        return merged.loc[:, ~merged.columns.duplicated(keep="last")].sort_index()

    if need_full:
        fresh = _download_turn(symbols, period="4mo")
        combined = fresh if existing.empty else existing.combine_first(fresh)
    else:
        recent = _download_turn(symbols, period="10d")
        combined = existing.copy() if recent.empty else recent.combine_first(existing)
        if missing_syms:
            extra = _download_turn(missing_syms, period="4mo")
            if not extra.empty:
                combined = extra.combine_first(combined)

    if combined.empty:
        return combined

    combined = combined.sort_index().tail(75)
    try:
        combined.to_parquet(parquet_path)
    except Exception as exc:
        log.warning("Could not write sector turnover cache (%s)", exc)

    keep_cols = [s for s in symbols if s in combined.columns]
    return combined[keep_cols]


def compute_money_flow_payload(
    close_df: "pd.DataFrame",
    asof_ymd: str,
    cap_buckets: Optional[Dict[str, List[str]]] = None,
    turnover_df: Optional["pd.DataFrame"] = None,
) -> Dict[str, Any]:
    """Compute cap-segment rotation, breadth, turnover shares, 1M indexed curves, and weekly shares."""
    import pandas as pd

    if close_df is None or close_df.empty or len(close_df) < 25:
        return {"asof": asof_ymd, "segments": [], "leader": None}

    buckets: Dict[str, List[str]] = dict(cap_buckets or {})
    if not buckets:
        buckets = fetch_cap_buckets()

    cols_set = set(close_df.columns)
    seg_rows: List[Dict[str, Any]] = []
    seg_valid_syms: Dict[str, List[str]] = {}
    for seg_name, index_label, _ in CAP_SEGMENTS:
        syms = [s for s in (buckets.get(seg_name) or []) if s in cols_set]
        if not syms:
            continue
        sub = close_df[syms].ffill(limit=3)
        valid_cols = [s for s in syms if sub[s].dropna().shape[0] >= 22]
        if not valid_cols:
            continue
        sub = sub[valid_cols]
        seg_valid_syms[seg_name] = valid_cols
        last = sub.iloc[-1]
        sma20 = sub.iloc[-20:].mean()
        sma10 = sub.iloc[-10:].mean()
        r1w = ((last / sub.iloc[-6]) - 1.0) * 100.0 if len(sub) >= 6 else pd.Series(dtype=float)
        r1m = ((last / sub.iloc[-22]) - 1.0) * 100.0 if len(sub) >= 22 else pd.Series(dtype=float)
        above20 = float(((last > sma20) & sma20.notna()).mean() * 100.0)
        w1_val = round(float(r1w.dropna().median()), 2) if not r1w.dropna().empty else 0.0
        m1_val = round(float(r1m.dropna().median()), 2) if not r1m.dropna().empty else 0.0
        above10 = float(((last > sma10) & sma10.notna()).mean() * 100.0)
        trend = "Up" if (above10 >= 55 and above20 >= 55) else ("Down" if (above10 <= 45 and above20 <= 45) else "Mixed")
        seg_rows.append({
            "name": seg_name,
            "index": index_label,
            "count": len(valid_cols),
            "ret_1w_pct": w1_val,
            "ret_1m_pct": m1_val,
            "above_20dma_pct": round(above20, 1),
            "trend": trend,
            "points": 0,
            "leading": False,
        })

    if not seg_rows:
        return {"asof": asof_ymd, "segments": [], "leader": None}

    for metric, wt in (("ret_1m_pct", 2), ("ret_1w_pct", 1), ("above_20dma_pct", 1)):
        ordered = sorted(seg_rows, key=lambda r: -float(r.get(metric) or -999))
        for i, r in enumerate(ordered):
            r["points"] += max(0, 3 - i) * wt

    best_1w = max(seg_rows, key=lambda r: float(r["ret_1w_pct"]))
    best_1m = max(seg_rows, key=lambda r: float(r["ret_1m_pct"]))
    best_up = max(seg_rows, key=lambda r: float(r["above_20dma_pct"]))
    for r in seg_rows:
        r["best_1w"] = (r["name"] == best_1w["name"])
        r["best_1m"] = (r["name"] == best_1m["name"])
        r["best_uptrend"] = (r["name"] == best_up["name"])

    leader_row = max(seg_rows, key=lambda r: (r["points"], r["ret_1m_pct"]))
    leader_row["leading"] = True

    # 1M equal-weighted indexed curves (base 100 at -22nd session)
    win = close_df.tail(22).ffill(limit=3)
    dates_1m = [str(d)[:10] for d in win.index]
    series_1m: Dict[str, List[float]] = {}
    for seg_name, syms in seg_valid_syms.items():
        s_win = win[syms]
        base = s_win.iloc[0]
        valid = base[(base.notna()) & (base > 0)].index
        if len(valid):
            rel = (s_win[valid].div(base[valid], axis=1) * 100.0).mean(axis=1)
            series_1m[seg_name] = [round(float(v), 2) if pd.notna(v) else 100.0 for v in rel]

    # Turnover share metrics & weekly 100% stacked shares
    weekly_shares: List[Dict[str, Any]] = []
    if turnover_df is not None and not turnover_df.empty and len(turnover_df) >= 25:
        t_clean = turnover_df.sort_index().fillna(0.0)
        seg_daily_turn: Dict[str, "pd.Series"] = {}
        for r in seg_rows:
            s_cols = [s for s in (buckets.get(r["name"]) or []) if s in t_clean.columns]
            seg_daily_turn[r["name"]] = t_clean[s_cols].sum(axis=1) if s_cols else pd.Series(0.0, index=t_clean.index)

        turn_mat = pd.DataFrame(seg_daily_turn).fillna(0.0)
        last5 = turn_mat.iloc[-5:].sum()
        prev20 = turn_mat.iloc[-25:-5].mean() * 5.0
        prior_5 = turn_mat.iloc[-25:-20].sum() if len(turn_mat) >= 25 else turn_mat.iloc[:5].sum()
        tot_last5 = float(last5.sum()) or 1.0
        tot_prior5 = float(prior_5.sum()) or 1.0

        for r in seg_rows:
            nm = r["name"]
            cur_sh = (float(last5[nm]) / tot_last5) * 100.0
            old_sh = (float(prior_5[nm]) / tot_prior5) * 100.0
            p20_val = float(prev20[nm])
            r["share_of_money_pct"] = round(cur_sh, 1)
            r["share_change_pts"] = round(cur_sh - old_sh, 1)
            r["money_vs_last_month"] = round(float(last5[nm]) / p20_val, 2) if p20_val > 0 else None

        best_sc = max(seg_rows, key=lambda r: float(r.get("share_change_pts") or -999))
        for r in seg_rows:
            r["best_share_change"] = (r["name"] == best_sc["name"])

        n_weeks = min(12, len(turn_mat) // 5)
        start_idx = len(turn_mat) - (n_weeks * 5)
        for w in range(n_weeks):
            sl = turn_mat.iloc[start_idx + w * 5 : start_idx + (w + 1) * 5]
            sums = sl.sum()
            tot_w = float(sums.sum()) or 1.0
            end_ymd = str(sl.index[-1])[:10]
            weekly_shares.append({
                "end": end_ymd,
                "shares": {nm: round((float(sums[nm]) / tot_w) * 100.0, 1) for nm in turn_mat.columns},
            })

    return {
        "asof": asof_ymd,
        "max_points": 12,
        "leader": leader_row["name"],
        "segments": seg_rows,
        "indexed_1m": {"dates": dates_1m, "series": series_1m},
        "weekly_shares": weekly_shares,
    }


def compute_ipo_vs_main_payload(
    close_df: "pd.DataFrame",
    asof_ymd: str,
    young_ipo_symbols: Optional[List[str]] = None,
    indices_data: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compare Young IPOs (<1Y) against Main Board stocks (>1Y) on close-basis breadth & returns."""
    import pandas as pd

    if close_df is None or close_df.empty or len(close_df) < 25:
        return {"asof": asof_ymd, "tests": [], "verdict": "Even"}

    ipo_set = {str(s).strip().upper() for s in (young_ipo_symbols or []) if str(s).strip()}
    cols = list(close_df.columns)
    counts = close_df.notna().sum()

    if ipo_set:
        ipo_cols = [c for c in cols if c in ipo_set and counts[c] >= 10]
        main_cols = [c for c in cols if c not in ipo_set and counts[c] >= 200]
    else:
        ipo_cols = [c for c in cols if 10 <= counts[c] < 240]
        main_cols = [c for c in cols if counts[c] >= 240]

    if not ipo_cols or not main_cols:
        return {"asof": asof_ymd, "tests": [], "verdict": "Even"}

    new_ipo_cols = [c for c in ipo_cols if counts[c] <= 60]
    year_ipo_cols = [c for c in ipo_cols if counts[c] > 60]

    def _bucket_stats(df_slice: "pd.DataFrame", sym_list: List[str]) -> Dict[str, Any]:
        if not sym_list or df_slice.empty:
            return {"count": 0, "ret_1w_pct": None, "ret_10d_pct": None, "up_10d_pct": None}
        sub = df_slice[sym_list].ffill(limit=3)
        last = sub.iloc[-1]
        r1w = ((last / sub.iloc[-6]) - 1.0) * 100.0 if len(sub) >= 6 else pd.Series(dtype=float)
        r10 = ((last / sub.iloc[-11]) - 1.0) * 100.0 if len(sub) >= 11 else pd.Series(dtype=float)
        r1w_clean = r1w.dropna()
        r10_clean = r10.dropna()
        up10 = float((r10_clean > 0).mean() * 100.0) if not r10_clean.empty else None
        return {
            "count": len(sym_list),
            "ret_1w_pct": round(float(r1w_clean.median()), 2) if not r1w_clean.empty else None,
            "ret_10d_pct": round(float(r10_clean.median()), 2) if not r10_clean.empty else None,
            "up_10d_pct": round(up10, 1) if up10 is not None else None,
        }

    def _eval_day(df_slice: "pd.DataFrame") -> Dict[str, Any]:
        i_sub = df_slice[ipo_cols].ffill(limit=2)
        m_sub = df_slice[main_cols].ffill(limit=2)
        i_last, m_last = i_sub.iloc[-1], m_sub.iloc[-1]

        def _med_ret(sub: "pd.DataFrame", last: "pd.Series", back: int) -> float:
            if len(sub) <= back:
                return 0.0
            s = ((last / sub.iloc[-(back + 1)]) - 1.0) * 100.0
            s = s.dropna()
            return round(float(s.median()), 2) if not s.empty else 0.0

        def _above_sma(sub: "pd.DataFrame", last: "pd.Series", win: int) -> float:
            tail = sub.tail(win)
            valid = tail.count() >= max(5, win // 2)
            sma = tail.mean()
            ok = valid & sma.notna() & last.notna()
            if not ok.any():
                return 0.0
            return round(float((last[ok] > sma[ok]).mean() * 100.0), 1)

        i_1w, m_1w = _med_ret(i_sub, i_last, 5), _med_ret(m_sub, m_last, 5)
        i_2w, m_2w = _med_ret(i_sub, i_last, 10), _med_ret(m_sub, m_last, 10)
        i_20, m_20 = _above_sma(i_sub, i_last, 20), _above_sma(m_sub, m_last, 20)
        i_50, m_50 = _above_sma(i_sub, i_last, 50), _above_sma(m_sub, m_last, 50)

        # Standardized score: positive = IPOs stronger, negative = Main board stronger
        score = ((i_1w - m_1w) / 1.5 + (i_2w - m_2w) / 2.0 + (i_20 - m_20) / 10.0 + (i_50 - m_50) / 10.0) / 2.0
        return {
            "score": round(score, 2),
            "tests": [
                {"label": "1-week move (median stock)", "ipo": i_1w, "main": m_1w, "unit": "%", "tol": 0.4},
                {"label": "2-week move (median stock)", "ipo": i_2w, "main": m_2w, "unit": "%", "tol": 0.4},
                {"label": "Stocks above 20-day average", "ipo": i_20, "main": m_20, "unit": "%", "tol": 3.0},
                {"label": "Stocks above 50-day average", "ipo": i_50, "main": m_50, "unit": "%", "tol": 3.0},
            ],
        }

    # Evaluate last 10 sessions for the 10-day strip and 3-day smoothed score
    history_10d: List[Dict[str, Any]] = []
    n_hist = min(10, max(1, len(close_df) - 25))
    for k in range(n_hist, 0, -1):
        sl = close_df.iloc[: len(close_df) - k + 1] if k > 1 else close_df
        ev = _eval_day(sl)
        sc = ev["score"]
        ver = "IPOs leading" if sc >= 0.5 else ("Main board leading" if sc <= -0.5 else "Even")
        history_10d.append({"date": str(sl.index[-1])[:10], "score": sc, "verdict": ver})

    today_ev = _eval_day(close_df)
    recent_scores = [h["score"] for h in history_10d[-3:]]
    score_3d = round(sum(recent_scores) / len(recent_scores), 2) if recent_scores else today_ev["score"]
    verdict = "IPOs leading" if score_3d >= 0.5 else ("Main board leading" if score_3d <= -0.5 else "Even")

    tests_out: List[Dict[str, Any]] = []
    ipo_wins = main_wins = 0
    for t in today_ev["tests"]:
        diff = float(t["ipo"]) - float(t["main"])
        if abs(diff) < t["tol"]:
            winner = "Too close"
        elif diff > 0:
            winner = "IPOs"
            ipo_wins += 1
        else:
            winner = "Main board"
            main_wins += 1
        tests_out.append({
            "label": t["label"],
            "ipo": t["ipo"],
            "main": t["main"],
            "unit": t["unit"],
            "winner": winner,
        })

    # 1M equal-weighted indexed curves (base 100)
    win = close_df.tail(22).ffill(limit=3)
    dates_1m = [str(d)[:10] for d in win.index]
    series_1m: Dict[str, List[float]] = {}
    for key, sym_list in (("ipo_stocks", ipo_cols), ("main_board", main_cols)):
        s_win = win[sym_list]
        base = s_win.iloc[0]
        valid = base[(base.notna()) & (base > 0)].index
        if len(valid):
            rel = (s_win[valid].div(base[valid], axis=1) * 100.0).mean(axis=1)
            series_1m[key] = [round(float(v), 2) if pd.notna(v) else 100.0 for v in rel]

    # Index context from indices_data if available
    idx_ctx: Dict[str, Any] = {}
    if isinstance(indices_data, dict):
        for r in (indices_data.get("indices") or []):
            nm = str(r.get("name") or "").upper()
            if "NIFTY IPO" in nm or "MIDCAP 100" in nm:
                idx_ctx[r.get("name")] = {"ret_1w_pct": r.get("ret_1w_pct"), "ret_1m_pct": r.get("ret_1m_pct")}

    return {
        "asof": asof_ymd,
        "verdict": verdict,
        "score_3d": score_3d,
        "score_today": today_ev["score"],
        "ipo_wins": ipo_wins,
        "main_wins": main_wins,
        "ipo_count": len(ipo_cols),
        "main_count": len(main_cols),
        "tests": tests_out,
        "buckets": {
            "new_ipos": _bucket_stats(close_df, new_ipo_cols),
            "year_ipos": _bucket_stats(close_df, year_ipo_cols),
            "main_board": _bucket_stats(close_df, main_cols),
        },
        "history_10d": history_10d,
        "indexed_1m": {"dates": dates_1m, "series": series_1m},
        "index_context": idx_ctx,
        "ipo_symbols": ipo_cols,
    }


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


def classify_mm_zone(mm_val: Optional[float], cfg: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """Classify an MM value using unified zones from mm_config.json."""
    import math as _math
    if mm_val is None or (isinstance(mm_val, float) and _math.isnan(mm_val)):
        return {"zone": "N/A", "zone_note": "Insufficient data", "zone_action": "Wait"}
    c = cfg or load_mm_config()
    zones = sorted(list(c.get("zones") or []), key=lambda z: float(z.get("min", -9999.0)), reverse=True)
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
    # Filter to valid NSE trading days only (no weekends, no NSE holidays)
    idx_strs = [str(x)[:10] for x in close_df.index]
    keep_mask = []
    for ds in idx_strs:
        try:
            d_obj = dt.date.fromisoformat(ds)
            keep_mask.append(d_obj.weekday() < 5 and ds not in hols)
        except ValueError:
            keep_mask.append(False)
    filtered = close_df.iloc[[i for i, ok in enumerate(keep_mask) if ok]].copy()
    filtered.index = [idx_strs[i] for i, ok in enumerate(keep_mask) if ok]
    filtered = filtered[~filtered.index.duplicated(keep="last")].sort_index()
    if len(filtered) < 45:
        return empty_out

    df = filtered.ffill(limit=2)
    ret_1d = df.pct_change(fill_method=None) * 100.0

    thr = float(c.get("move_threshold_pct", 4.5))
    win = int(c.get("window_days", 10))
    min_p = int(c.get("min_periods", 5))
    jump_cap = float(c.get("split_jump_guard_pct", 40.0))
    min_cov_ratio = float(c.get("min_coverage_ratio", 0.80))

    # Exclude unadjusted split/bonus single-day jumps
    split_mask = ret_1d.abs() >= jump_cap
    valid_ret = ret_1d.notna() & (~split_mask)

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

    # 52W rolling high/low (up to 252 sessions) and >50-DMA breadth
    win_52w = min(252, len(df))
    min_p_hl = min(60, win_52w)
    roll_hi = df.rolling(window=win_52w, min_periods=min_p_hl).max()
    roll_lo = df.rolling(window=win_52w, min_periods=min_p_hl).min()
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
        s50_row = sma_50.iloc[pos]

        valid_hl = c_row.notna() & hi_row.notna() & lo_row.notna()
        if valid_hl.any():
            n_hl = int(valid_hl.sum())
            pct_52wh = round(float(((c_row[valid_hl] >= hi_row[valid_hl] * 0.999)).sum() / n_hl * 100.0), 2)
            pct_52wl = round(float(((c_row[valid_hl] <= lo_row[valid_hl] * 1.001)).sum() / n_hl * 100.0), 2)
        else:
            pct_52wh = None
            pct_52wl = None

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


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    res = refresh_sector_data(Path("docs/data/sector"), cache_dir=Path("cache/sector"))
    print(json.dumps(res, indent=2))
