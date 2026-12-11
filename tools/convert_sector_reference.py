#!/usr/bin/env python3
"""
Convert read-only Sector Desk reference snapshots into normalized Tight-Coil JSON schemas.

Reads from ``reference/sector-desk/docs/sector/`` (index.html, swing.html, look.json,
stocks.json, news.json) and writes clean JSON files under ``docs/data/sector/``.
External chart/broker mappings (dhan_ids.json, kite_ids.json) are intentionally excluded
because Tight-Coil renders all charts natively inside its own Chart Inspector drawer.

Usage:
    python tools/convert_sector_reference.py
    python tools/convert_sector_reference.py --ref reference/sector-desk/docs/sector --out docs/data/sector
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_REF_DIR = Path("reference/sector-desk/docs/sector")
DEFAULT_OUT_DIR = Path("docs/data/sector")

# Canonical mapping from Sector Desk fine Industries / NSE Indices -> Tight-Coil broad Sectors.
INDUSTRY_TO_SECTOR: Dict[str, str] = {
    "aerospace & defense": "Industrials",
    "agricultural inputs": "Materials",
    "aluminum": "Materials",
    "apparel": "Consumer",
    "apparel retail": "Consumer",
    "asset management": "Financials",
    "auto": "Consumer",
    "auto parts": "Consumer",
    "automobile and auto components": "Consumer",
    "bank": "Financials",
    "banks - regional": "Financials",
    "beverages - non-alcoholic": "FMCG",
    "biotechnology": "Pharma & Health",
    "building products & equipment": "Industrials",
    "capital goods": "Industrials",
    "capital markets": "Financials",
    "cement": "Materials",
    "chemicals": "Materials",
    "communication equipment": "Telecom",
    "confectioners": "FMCG",
    "conglomerates": "Industrials",
    "construction": "Industrials",
    "construction materials": "Materials",
    "consumer durables": "Consumer",
    "consumer services": "Consumer",
    "credit services": "Financials",
    "defence & aerospace": "Industrials",
    "diversified": "Industrials",
    "drug manufacturers - specialty & generic": "Pharma & Health",
    "electrical equipment & parts": "Industrials",
    "electronics & computer distribution": "IT",
    "energy": "Energy",
    "engineering & construction": "Industrials",
    "entertainment": "Consumer",
    "farm products": "FMCG",
    "fast moving consumer goods": "FMCG",
    "financial services": "Financials",
    "fmcg": "FMCG",
    "forest materials": "Materials",
    "gold": "Materials",
    "healthcare": "Pharma & Health",
    "healthcare plans": "Pharma & Health",
    "household & personal products": "FMCG",
    "india defence": "Industrials",
    "india infrastructure & logistics": "Industrials",
    "india internet": "IT",
    "india railways psu": "Industrials",
    "india tourism": "Consumer",
    "industrial machinery": "Industrials",
    "information technology": "IT",
    "information technology services": "IT",
    "infrastructure": "Industrials",
    "infrastructure operations": "Industrials",
    "integrated freight & logistics": "Industrials",
    "it": "IT",
    "lodging": "Consumer",
    "luxury goods": "Consumer",
    "media": "Consumer",
    "media entertainment & publication": "Consumer",
    "medical care facilities": "Pharma & Health",
    "medical devices": "Pharma & Health",
    "medical instruments & supplies": "Pharma & Health",
    "metal": "Materials",
    "metal fabrication": "Industrials",
    "metals & mining": "Materials",
    "midsmall financial services": "Financials",
    "midsmall healthcare": "Pharma & Health",
    "midsmall it & telecom": "IT",
    "oil & gas": "Energy",
    "oil & gas e&p": "Energy",
    "oil & gas midstream": "Energy",
    "oil & gas refining & marketing": "Energy",
    "oil gas & consumable fuels": "Energy",
    "other": "Other",
    "packaged foods": "FMCG",
    "packaging & containers": "Materials",
    "paper & paper products": "Materials",
    "pharma": "Pharma & Health",
    "pollution & treatment controls": "Industrials",
    "power": "Utilities",
    "private bank": "Financials",
    "psu bank": "Financials",
    "real estate": "Real Estate",
    "real estate - development": "Real Estate",
    "realty": "Real Estate",
    "reits & realty": "Real Estate",
    "rental & leasing services": "Industrials",
    "resorts & casinos": "Consumer",
    "scientific & technical instruments": "Industrials",
    "semiconductor equipment & materials": "Industrials",
    "services": "Consumer",
    "software - application": "IT",
    "software - infrastructure": "IT",
    "solar": "Utilities",
    "specialty business services": "Industrials",
    "specialty chemicals": "Materials",
    "specialty industrial machinery": "Industrials",
    "specialty retail": "Consumer",
    "steel": "Materials",
    "telecom": "Telecom",
    "telecom services": "Telecom",
    "telecommunication": "Telecom",
    "textile manufacturing": "Consumer",
    "textiles": "Consumer",
    "thermal coal": "Energy",
    "transportation & logistics": "Industrials",
    "travel services": "Consumer",
    "trucking": "Industrials",
    "utilities": "Utilities",
    "utilities - regulated gas": "Utilities",
    "utilities - renewable": "Utilities",
    "waves": "Consumer",
}


def map_industry_to_sector(industry: Optional[str]) -> str:
    s = str(industry or "").strip()
    if not s or s in {"-", "–"}:
        return "Other"
    low = s.lower()
    if low in INDUSTRY_TO_SECTOR:
        return INDUSTRY_TO_SECTOR[low]
    if "bank" in low or "financ" in low or "capital market" in low:
        return "Financials"
    if "pharma" in low or "health" in low or "medical" in low or "hospital" in low:
        return "Pharma & Health"
    if "chem" in low or "metal" in low or "steel" in low or "cement" in low:
        return "Materials"
    if "software" in low or "tech" in low or "it" in low.split():
        return "IT"
    if "oil" in low or "gas" in low or "energy" in low or "coal" in low:
        return "Energy"
    if "power" in low or "utilit" in low or "solar" in low:
        return "Utilities"
    if "real" in low or "reit" in low:
        return "Real Estate"
    if "telecom" in low or "communic" in low:
        return "Telecom"
    if "food" in low or "fmcg" in low or "beverage" in low:
        return "FMCG"
    if "apparel" in low or "textile" in low or "auto" in low or "retail" in low or "media" in low or "hotel" in low:
        return "Consumer"
    if "machinery" in low or "defence" in low or "defense" in low or "infra" in low or "construct" in low or "capital goods" in low:
        return "Industrials"
    return "Other"


def sort_ranked_rows(rows: List[Dict[str, Any]], name_key: str = "sector") -> List[Dict[str, Any]]:
    """
    Deterministic ranking sort with explicit tie-breaker:
    1. Higher score
    2. Higher 1-month return
    3. Higher 1-week return
    4. Alphabetical name
    Assigns strict unique 1-based `#rank` numbers.
    """
    def _key(r: Dict[str, Any]) -> Tuple[float, float, float, str]:
        sc = float(r["score"]) if r.get("score") is not None else -1e9
        r1m = float(r["ret_1m_pct"]) if r.get("ret_1m_pct") is not None else -1e9
        r1w = float(r["ret_1w_pct"]) if r.get("ret_1w_pct") is not None else -1e9
        return (-sc, -r1m, -r1w, str(r.get(name_key) or "").strip().lower())

    ordered = sorted(rows, key=_key)
    for i, item in enumerate(ordered, start=1):
        item["rank"] = i
        if not item.get("parent_sector"):
            item["parent_sector"] = map_industry_to_sector(item.get(name_key))
    return ordered


def _strip_tags(fragment: str) -> str:
    txt = re.sub(r"<[^>]+>", " ", fragment or "")
    return re.sub(r"\s+", " ", html.unescape(txt)).strip()


def _parse_float(text: str) -> Optional[float]:
    cleaned = re.sub(r"[^0-9.\-+]", "", str(text or ""))
    if not cleaned or cleaned in ("-", "+"):
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _parse_int(text: str) -> Optional[int]:
    val = _parse_float(text)
    return int(round(val)) if val is not None else None


def _ddmmyy_to_iso(label: str) -> str:
    s = str(label or "").strip()
    m = re.match(r"^(\d{2})/(\d{2})/(\d{2})$", s)
    if not m:
        return s
    d, mo, yy = int(m.group(1)), int(m.group(2)), 2000 + int(m.group(3))
    return f"{yy:04d}-{mo:02d}-{d:02d}"


def _extract_script_json(html_text: str, script_id: str) -> Any:
    m = re.search(rf'<script[^>]+id=["\']{re.escape(script_id)}["\'][^>]*>(.*?)</script>', html_text, re.S)
    if not m:
        raise ValueError(f"Could not find <script id='{script_id}'> in reference HTML")
    return json.loads(m.group(1).strip())


def _extract_section(html_text: str, section_id: str) -> str:
    m = re.search(rf'<section[^>]+id=["\']{re.escape(section_id)}["\'][^>]*>(.*?)</section>', html_text, re.S)
    return m.group(1) if m else ""


def _split_ratio_pair(text: str) -> Tuple[Optional[int], Optional[int]]:
    m = re.search(r"(\d+)\s*/\s*(\d+)", str(text or ""))
    if not m:
        return None, None
    return int(m.group(1)), int(m.group(2))


def _parse_top_sectors(index_html: str) -> List[Dict[str, Any]]:
    sec_top = _extract_section(index_html, "top")
    sec_strong = _extract_section(index_html, "strong")

    strong_by_sector: Dict[str, List[Dict[str, Any]]] = {}
    for card_html in re.split(r'<div class="sb(?:\s+[^"]*)?">', sec_strong)[1:]:
        h3_m = re.search(r"<h3>(.*?)</h3>", card_html, re.S)
        if not h3_m:
            continue
        sec_title = re.sub(r"^\d+\s+", "", _strip_tags(h3_m.group(1))).strip()
        stocks: List[Dict[str, Any]] = []
        for tr_m in re.findall(r"<tbody>(.*?)</tbody>", card_html, re.S):
            for row_html in re.findall(r"<tr[^>]*>(.*?)</tr>", tr_m, re.S):
                tds = [_strip_tags(td) for td in re.findall(r"<td[^>]*>(.*?)</td>", row_html, re.S)]
                if len(tds) >= 5 and tds[0]:
                    stocks.append(
                        {
                            "sym": tds[0].upper(),
                            "ret_1d_pct": _parse_float(tds[1]),
                            "ret_1w_pct": _parse_float(tds[2]),
                            "from_high_pct": _parse_float(tds[3]),
                            "turnover_cr": _parse_float(tds[4]),
                        }
                    )
        strong_by_sector[sec_title.lower()] = stocks

    out: List[Dict[str, Any]] = []
    for li_html in re.findall(r"<li>(.*?)</li>", sec_top, re.S):
        rk_m = re.search(r'<span class="rk">\s*(\d+)\s*</span>', li_html)
        nm_m = re.search(r'<div class="tn"><b>(.*?)</b>', li_html, re.S)
        st_m = re.search(r'<span class="streak">(.*?)</span>', li_html, re.S)
        sc_m = re.search(r'<div class="ts">.*?<b>(\d+)</b>', li_html, re.S)
        if not nm_m:
            continue
        name = _strip_tags(nm_m.group(1))
        rank = int(rk_m.group(1)) if rk_m else len(out) + 1
        score = int(sc_m.group(1)) if sc_m else None
        streak = _strip_tags(st_m.group(1)) if st_m else ""

        rank_delta = 0
        was_rank: Optional[int] = None
        delta_m = re.search(r"(▲|▼)\s*(\d+).*?was\s*(\d+)", _strip_tags(li_html))
        if delta_m:
            sign = 1 if delta_m.group(1) == "▲" else -1
            rank_delta = sign * int(delta_m.group(2))
            was_rank = int(delta_m.group(3))

        tm_spans = [_strip_tags(s) for s in re.findall(r"<span[^>]*>(.*?)</span>", li_html, re.S)]
        leaders_passed = leaders_total = near_c = near_t = in_setup = None
        r1d = r1w = r1m = None
        support_lvl = ""
        support_txt = ""
        for sp in tm_spans:
            if "momentum leaders" in sp:
                leaders_passed, leaders_total = _split_ratio_pair(sp)
            elif "near 52W high" in sp:
                near_c, near_t = _split_ratio_pair(sp)
            elif "in a setup" in sp:
                in_setup = _parse_int(sp.split()[0])
            elif sp.startswith("1D "):
                r1d = _parse_float(sp[3:])
            elif sp.startswith("1W "):
                r1w = _parse_float(sp[3:])
            elif sp.startswith("1M "):
                r1m = _parse_float(sp[3:])
            elif sp.startswith("Support:"):
                raw_sup = sp[len("Support:") :].strip()
                raw_sup = re.sub(r"\s*,\s*", ", ", raw_sup)
                support_txt = raw_sup
                support_lvl = raw_sup.split(",")[0].strip().lower()

        out.append(
            {
                "rank": rank,
                "rank_delta": rank_delta,
                "was_rank": was_rank,
                "sector": name,
                "streak": streak,
                "leaders_passed": leaders_passed,
                "leaders_total": leaders_total,
                "near_52w_count": near_c,
                "near_52w_total": near_t,
                "in_setup_count": in_setup,
                "ret_1d_pct": r1d,
                "ret_1w_pct": r1w,
                "ret_1m_pct": r1m,
                "support_level": support_lvl,
                "support_text": support_txt,
                "score": score,
                "stocks": strong_by_sector.get(name.lower(), []),
            }
        )
    return out


def _parse_indices_table(index_html: str) -> List[Dict[str, Any]]:
    sec_all = _extract_section(index_html, "all")
    tbody_m = re.search(r"<tbody>(.*?)</tbody>", sec_all, re.S)
    if not tbody_m:
        return []
    rows: List[Dict[str, Any]] = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbody_m.group(1), re.S):
        tds = [_strip_tags(td) for td in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
        if len(tds) < 10:
            continue
        raw_name = tds[1]
        delta = 0
        was_rank: Optional[int] = None
        note = ""
        dm = re.search(r"\s*(▲|▼)\s*(\d+)\s*(?:\(was\s*(\d+)\))?(.*)$", raw_name)
        if dm:
            delta = (1 if dm.group(1) == "▲" else -1) * int(dm.group(2))
            was_rank = int(dm.group(3)) if dm.group(3) else None
            note = dm.group(4).strip()
            sec_name = raw_name[: dm.start()].strip()
        else:
            sec_name = raw_name.strip()

        rows.append(
            {
                "rank": _parse_int(tds[0]),
                "delta": delta,
                "was_rank": was_rank,
                "note": note,
                "sector": sec_name,
                "score": _parse_int(tds[2]),
                "near_52w": tds[3],
                "ret_1d_pct": _parse_float(tds[4]),
                "ret_1w_pct": _parse_float(tds[5]),
                "ret_1m_pct": _parse_float(tds[6]),
                "ret_1y_pct": _parse_float(tds[7]),
                "under_high_pct": _parse_float(tds[8]),
                "up_down": tds[9],
            }
        )
    return rows


def _parse_highs_lows(index_html: str) -> List[Dict[str, Any]]:
    sec_hi = _extract_section(index_html, "highs")
    out: List[Dict[str, Any]] = []
    for row_html in re.findall(r'<div class="hlr">(.*?)</div>(?=\s*<div class="hlr">|\s*</div>\s*</section>)', sec_hi, re.S):
        p_m = re.search(r'<span class="hll">(.*?)</span>', row_html)
        if not p_m:
            continue
        lo_m = re.search(r'<span class="hlo">.*?<small>(\d+)</small>', row_html, re.S)
        net_m = re.search(r'<span class="hln[^"]*">([+\-]?\d+)</span>', row_html)
        hi_m = re.search(r'<span class="hhi">.*?<small>(\d+)</small>', row_html, re.S)
        yd_m = re.search(r'<span class="hly">([+\-]?\d+)</span>', row_html)
        out.append(
            {
                "period": _strip_tags(p_m.group(1)),
                "lows": int(lo_m.group(1)) if lo_m else 0,
                "net": int(net_m.group(1)) if net_m else 0,
                "highs": int(hi_m.group(1)) if hi_m else 0,
                "yday_net": int(yd_m.group(1)) if yd_m else None,
            }
        )
    return out


def _parse_daily_setups(index_html: str, swing_payload: Dict[str, Any]) -> Dict[str, Any]:
    sec_daily = _extract_section(index_html, "daily")
    groups: List[Dict[str, Any]] = []
    by_symbol: Dict[str, Dict[str, Any]] = {}

    extra_by_sym: Dict[str, Dict[str, Any]] = {}
    for item in swing_payload.get("others") or []:
        s = str(item.get("sym") or "").strip().upper()
        if s:
            extra_by_sym[s] = {
                "name": str(item.get("name") or ""),
                "group": str(item.get("group") or ""),
                "status": str(item.get("status") or ""),
                "setup": str(item.get("setup") or ""),
                "r1m": item.get("r1m"),
            }
    for top_g in swing_payload.get("top") or []:
        for st in top_g.get("stocks") or []:
            s = str(st.get("sym") or "").strip().upper()
            if s and s not in extra_by_sym:
                extra_by_sym[s] = {
                    "name": str(st.get("name") or ""),
                    "group": str(top_g.get("sector") or ""),
                    "status": str(top_g.get("verdict") or ""),
                    "setup": str(st.get("setup") or ""),
                    "r1m": None,
                }

    for dg in re.split(r'<div class="dg(?:\s+[^"]*)?">', sec_daily)[1:]:
        h3_m = re.search(r"<h3>(.*?)</h3>", dg, re.S)
        if not h3_m:
            continue
        h3_raw = h3_m.group(1)
        sector_name = _strip_tags(re.sub(r"<span\b.*?</span>", "", h3_raw, flags=re.S))
        in_top7 = "Top 7" in h3_raw
        weekly_only = "Weekly only" in h3_raw
        syms = [
            _strip_tags(li).upper()
            for li in re.findall(r"<li[^>]*>(.*?)</li>", dg, re.S)
            if _strip_tags(li)
        ]
        groups.append(
            {
                "sector": sector_name,
                "count": len(syms),
                "in_top7": in_top7,
                "weekly_only": weekly_only,
                "symbols": syms,
            }
        )
        for s in syms:
            meta = extra_by_sym.get(s, {})
            by_symbol[s] = {
                "sector": sector_name,
                "in_top7": in_top7,
                "weekly_only": weekly_only,
                "name": meta.get("name", ""),
                "status": meta.get("status", ""),
                "setup": meta.get("setup", ""),
                "r1m": meta.get("r1m"),
            }

    return {
        "count": sum(g["count"] for g in groups),
        "groups": groups,
        "by_symbol": by_symbol,
    }


def _parse_weekly_setups(index_html: str) -> Dict[str, Any]:
    sec_w = _extract_section(index_html, "weekly")
    sec_wo = _extract_section(index_html, "weeklyonly")
    items: List[Dict[str, Any]] = []
    by_symbol: Dict[str, Dict[str, Any]] = {}

    for li in re.findall(r"<li>(.*?)</li>", sec_w, re.S):
        sym_m = re.search(r"<b>(.*?)</b>", li, re.S)
        sm_m = re.search(r"<small>(.*?)</small>", li, re.S)
        if not sym_m:
            continue
        sym = _strip_tags(sym_m.group(1)).upper()
        sm_raw = sm_m.group(1) if sm_m else ""
        in_top7 = "Top 7" in sm_raw
        sec_clean = _strip_tags(re.sub(r"<span\b.*?</span>", "", sm_raw, flags=re.S)).rstrip("·").strip()
        row = {"sym": sym, "sector": sec_clean, "in_top7": in_top7}
        items.append(row)
        by_symbol[sym] = {"sector": sec_clean, "in_top7": in_top7}

    weekly_only_sectors = [_strip_tags(li) for li in re.findall(r"<li>(.*?)</li>", sec_wo, re.S) if _strip_tags(li)]
    top7_wo_m = re.search(r"In today['\x27’]s Top 7:\s*<b>(.*?)</b>", sec_wo, re.S)
    top7_weekly_only = [s.strip() for s in _strip_tags(top7_wo_m.group(1)).split(",") if s.strip()] if top7_wo_m else []

    return {
        "count": len(items),
        "items": items,
        "weekly_only_sectors": weekly_only_sectors,
        "top7_weekly_only": top7_weekly_only,
        "by_symbol": by_symbol,
    }


def _parse_read_block(index_html: str, mkt_data: Dict[str, Any]) -> Dict[str, Any]:
    sec_r = _extract_section(index_html, "read")
    h2_m = re.search(r"<h2[^>]*>(.*?)</h2>", sec_r, re.S)
    verdict = _strip_tags(h2_m.group(1)) if h2_m else "Mixed"
    verdict = re.sub(r"\s*Hide$", "", verdict).strip()
    descs = [
        _strip_tags(p)
        for p in re.findall(r'<p class="(?:lede|desc)"[^>]*>(.*?)</p>', sec_r, re.S)
    ]
    summary_text = " ".join(d for d in descs if d)

    nifty_pct = None
    nm = re.search(r"Nifty 50 is\s*([0-9.]+)%\s*under", summary_text, re.I)
    if nm:
        nifty_pct = -abs(float(nm.group(1)))

    mkt = mkt_data.get("mkt", {})
    reads_map = {k: v for k, v in (mkt_data.get("reads") or [])}
    dates = mkt.get("dates") or []
    p50_arr = mkt.get("p50") or []
    n1_arr = mkt.get("n1") or []
    n6_arr = mkt.get("n6") or []
    n52_arr = mkt.get("n52") or []
    th_arr = mkt.get("thrust") or []
    rd_arr = mkt.get("read") or []

    history: List[Dict[str, Any]] = []
    for i, lbl in enumerate(dates):
        history.append(
            {
                "date": _ddmmyy_to_iso(lbl),
                "label": lbl,
                "p50": p50_arr[i] if i < len(p50_arr) else None,
                "n1": n1_arr[i] if i < len(n1_arr) else None,
                "n6": n6_arr[i] if i < len(n6_arr) else None,
                "n52": n52_arr[i] if i < len(n52_arr) else None,
                "thrust": th_arr[i] if i < len(th_arr) else None,
                "read": rd_arr[i] if i < len(rd_arr) else None,
            }
        )

    asof = history[-1]["date"] if history else dt.date.today().isoformat()
    return {
        "asof": asof,
        "total_stocks": int(mkt.get("n") or 0),
        "verdict": verdict,
        "summary_text": summary_text,
        "nifty_pct_from_high": nifty_pct,
        "today": mkt.get("today") or {},
        "yday": mkt.get("yday") or {},
        "read_labels": reads_map,
        "history": history,
    }


def convert_reference_dir(ref_dir: Path, out_dir: Path) -> Dict[str, Any]:
    """Convert reference Sector Desk HTML/JSON files into ``out_dir/*.json`` schemas."""
    index_html = (ref_dir / "index.html").read_text(encoding="utf-8", errors="ignore")
    swing_html = (ref_dir / "swing.html").read_text(encoding="utf-8", errors="ignore")
    look_raw = json.loads((ref_dir / "look.json").read_text(encoding="utf-8", errors="ignore"))
    stocks_raw = json.loads((ref_dir / "stocks.json").read_text(encoding="utf-8", errors="ignore"))
    news_raw = json.loads((ref_dir / "news.json").read_text(encoding="utf-8", errors="ignore"))

    mkt_data = _extract_script_json(index_html, "data")
    rrg_raw = _extract_script_json(index_html, "rrg-data")
    rs_raw = _extract_script_json(index_html, "rs-data")
    swing_payload = _extract_script_json(swing_html, "payload")

    read_doc = _parse_read_block(index_html, mkt_data)
    asof = str(look_raw.get("d") or read_doc["asof"])
    read_doc["asof"] = asof

    sessions_list = sorted(
        [
            {"date": h["date"], "label": h["label"], "read": h["read"], "thrust": h["thrust"], "p50": h["p50"]}
            for h in read_doc["history"]
            if h["date"] and (h["read"] is not None or h["thrust"] is not None)
        ],
        key=lambda s: str(s["date"]),
    )
    sessions_doc = {"asof": asof, "sessions": sessions_list}

    top_sectors = sort_ranked_rows(_parse_top_sectors(index_html), name_key="sector")
    indices_list = sort_ranked_rows(_parse_indices_table(index_html), name_key="sector")
    highs_lows_list = _parse_highs_lows(index_html)
    daily_setups = _parse_daily_setups(index_html, swing_payload)
    weekly_setups = _parse_weekly_setups(index_html)

    # Build unified stock lookup (RS, close, 52W%, sector) and symbol -> sector/rank badge lookup
    name_map = {str(r[0]).upper(): str(r[1]) for r in stocks_raw if isinstance(r, list) and len(r) >= 2}
    look_stocks = look_raw.get("s") or {}
    rs_scores = rs_raw.get("s") or {}

    top_by_name = {s["sector"].lower(): s for s in top_sectors}
    idx_by_name = {s["sector"].lower(): s for s in indices_list}

    lookup_by_symbol: Dict[str, Dict[str, Any]] = {}
    for top_sec in top_sectors:
        for st in top_sec["stocks"]:
            lookup_by_symbol[st["sym"]] = {
                "sector": top_sec["sector"],
                "parent_sector": top_sec["parent_sector"],
                "rank": top_sec["rank"],
                "score": top_sec["score"],
                "in_top7": True,
            }

    unified_stocks: Dict[str, Dict[str, Any]] = {}
    all_syms = sorted(set(look_stocks.keys()) | set(rs_scores.keys()) | set(name_map.keys()))
    for sym_raw in all_syms:
        sym = str(sym_raw).strip().upper()
        lk = look_stocks.get(sym)
        full_name = name_map.get(sym) or (str(lk[0]) if isinstance(lk, list) and len(lk) > 0 else "")
        close_px = float(lk[1]) if isinstance(lk, list) and len(lk) > 1 and lk[1] is not None else None
        chg_pct = float(lk[2]) if isinstance(lk, list) and len(lk) > 2 and lk[2] is not None else None
        rs_val = int(rs_scores[sym]) if sym in rs_scores and rs_scores[sym] is not None else (
            int(lk[3]) if isinstance(lk, list) and len(lk) > 3 and lk[3] is not None else None
        )
        from_52w = float(lk[4]) if isinstance(lk, list) and len(lk) > 4 and lk[4] is not None else None
        sec_str = str(lk[5]).strip() if isinstance(lk, list) and len(lk) > 5 and lk[5] else ""
        if sec_str in {"-", "–"}:
            sec_str = ""
        if not sec_str and sym in daily_setups["by_symbol"]:
            sec_str = daily_setups["by_symbol"][sym].get("sector", "")
        if not sec_str and sym in weekly_setups["by_symbol"]:
            sec_str = weekly_setups["by_symbol"][sym].get("sector", "")
        if not sec_str and sym in lookup_by_symbol:
            sec_str = lookup_by_symbol[sym].get("sector", "")

        unified_stocks[sym] = {
            "name": full_name,
            "close": close_px,
            "chg_pct": chg_pct,
            "rs": rs_val,
            "from_52w_pct": from_52w,
            "sector": sec_str,
            "parent_sector": map_industry_to_sector(sec_str),
        }

        if sym not in lookup_by_symbol and sec_str:
            sec_low = sec_str.lower()
            t_match = top_by_name.get(sec_low)
            i_match = idx_by_name.get(sec_low)
            rank_val = (t_match["rank"] if t_match else None) or (i_match["rank"] if i_match else None)
            score_val = (t_match["score"] if t_match else None) or (i_match["score"] if i_match else None)
            lookup_by_symbol[sym] = {
                "sector": sec_str,
                "parent_sector": map_industry_to_sector(sec_str),
                "rank": rank_val,
                "score": score_val,
                "in_top7": bool(t_match is not None),
            }

    # Build canonical NSE symbol -> { sector (broad), industry (fine) } map
    root_dir = Path(__file__).resolve().parent.parent
    scanner_sector_cache: Dict[str, str] = {}
    for cache_cand in (root_dir / "cache" / "yfinance" / "sectors_cache.json", root_dir / "docs" / "data" / "summary.json"):
        if not cache_cand.exists():
            continue
        try:
            raw_obj = json.loads(cache_cand.read_text(encoding="utf-8"))
            if "results" in raw_obj:
                for tf_obj in (raw_obj.get("results") or {}).values():
                    for bucket in ("breakouts", "watchlist", "near_misses"):
                        for row in tf_obj.get(bucket) or []:
                            s = str(row.get("symbol") or "").upper()
                            sc = str(row.get("sector") or "").strip()
                            if s and sc and sc != "Other":
                                scanner_sector_cache.setdefault(s, sc)
            elif isinstance(raw_obj, dict):
                for k, v in raw_obj.items():
                    if v and str(v).strip() != "Other":
                        scanner_sector_cache.setdefault(str(k).upper(), str(v).strip())
        except Exception:
            pass

    sector_map_symbols: Dict[str, Dict[str, str]] = {}
    industries_index: Dict[str, str] = {}
    for sym in sorted(set(unified_stocks.keys()) | set(scanner_sector_cache.keys())):
        st_obj = unified_stocks.get(sym, {})
        ind = str(st_obj.get("sector") or "").strip()
        broad = map_industry_to_sector(ind) if ind else "Other"
        if broad == "Other" and sym in scanner_sector_cache:
            broad = scanner_sector_cache[sym]
        if not ind and sym in scanner_sector_cache:
            ind = scanner_sector_cache[sym]
        if ind:
            industries_index[ind] = broad
        sector_map_symbols[sym] = {
            "sector": broad or "Other",
            "industry": ind or (broad or "Other"),
        }
    for top_sec in top_sectors:
        industries_index[top_sec["sector"]] = top_sec["parent_sector"]
    for idx_row in indices_list:
        industries_index[idx_row["sector"]] = idx_row["parent_sector"]

    sector_map_doc = {
        "asof": asof,
        "count": len(sector_map_symbols),
        "industries": dict(sorted(industries_index.items())),
        "symbols": sector_map_symbols,
    }

    sectors_doc = {
        "asof": asof,
        "top_sectors": top_sectors,
        "lookup_by_symbol": lookup_by_symbol,
    }
    rrg_doc = {
        "asof": str(rrg_raw.get("asof") or asof),
        "benchmark": str(rrg_raw.get("bench") or "Nifty MidSmallcap 400"),
        "weekly": {"dates": (rrg_raw.get("w") or {}).get("dates", []), "sectors": (rrg_raw.get("w") or {}).get("s", {})},
        "daily": {"dates": (rrg_raw.get("d") or {}).get("dates", []), "sectors": (rrg_raw.get("d") or {}).get("s", {})},
    }
    daily_doc = {"asof": asof, **daily_setups}
    weekly_doc = {"asof": asof, **weekly_setups}
    highs_doc = {"asof": asof, "horizons": highs_lows_list}
    indices_doc = {"asof": asof, "count": len(indices_list), "indices": indices_list}
    rs_doc = {"asof": asof, "count": len(unified_stocks), "stocks": unified_stocks}

    clean_news_items: Dict[str, List[List[str]]] = {}
    for sym_k, arr in (news_raw.get("items") or {}).items():
        if not isinstance(arr, list):
            continue
        kept: List[List[str]] = []
        for it in arr[:8]:
            if isinstance(it, list) and len(it) >= 4:
                url_str = str(it[3] or "").strip()
                if re.match(r"^https?://", url_str, re.I):
                    kept.append([str(it[0] or ""), str(it[1] or ""), str(it[2] or ""), url_str])
        if kept:
            clean_news_items[str(sym_k).upper()] = kept
    news_doc = {"asof": asof, "updated": str(news_raw.get("updated") or asof), "items": clean_news_items}

    out_dir.mkdir(parents=True, exist_ok=True)
    outputs: Dict[str, Any] = {
        "read.json": read_doc,
        "sessions.json": sessions_doc,
        "sectors.json": sectors_doc,
        "rrg.json": rrg_doc,
        "setups-daily.json": daily_doc,
        "setups-weekly.json": weekly_doc,
        "highs-lows.json": highs_doc,
        "indices.json": indices_doc,
        "rs.json": rs_doc,
        "news.json": news_doc,
        "sector_map.json": sector_map_doc,
    }
    for fname, payload in outputs.items():
        sep = (",", ":") if fname in ("rs.json", "news.json", "sectors.json", "sector_map.json") else None
        text = json.dumps(payload, separators=sep, indent=None if sep else 2)
        (out_dir / fname).write_text(text, encoding="utf-8")

    return {
        "asof": asof,
        "top_sectors": len(top_sectors),
        "indices": len(indices_list),
        "daily_setups": daily_doc["count"],
        "weekly_setups": weekly_doc["count"],
        "rs_stocks": len(unified_stocks),
        "news_symbols": len(clean_news_items),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Convert Sector Desk reference HTML/JSON into docs/data/sector/")
    parser.add_argument("--ref", type=Path, default=DEFAULT_REF_DIR, help="Path to reference/sector-desk/docs/sector")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR, help="Output folder (docs/data/sector)")
    args = parser.parse_args()
    summary = convert_reference_dir(args.ref, args.out)
    print(f"Converted Sector Desk data to {args.out}: {summary}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
