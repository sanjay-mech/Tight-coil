"""Pure NSE CSV/JSON parsers and announcement/index helpers extracted from sector_export.py."""
from __future__ import annotations

import csv
import datetime as dt
import io
import math
from typing import Any, Dict, List, Optional, Set, Tuple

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


def _ret_pct(vals: List[float], offset: int) -> Optional[float]:
    if len(vals) <= offset:
        return None
    prev = vals[-(offset + 1)]
    cur = vals[-1]
    if prev is None or prev <= 0 or cur is None or cur <= 0:
        return None
    return (cur / prev - 1.0) * 100.0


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


