#!/usr/bin/env python3
"""
Stage 3: Fundamentals exporter for TradeMatrix (?view=fundamentals).

Builds per-symbol JSONs in docs/data/fundamentals/{SYM}.json plus index.json
using real yfinance quarterly/annual statements (cached in cache/fundamentals/).
Optional local transcript files in docs/data/guidance_transcripts/{SYM}.txt are
checked with keyword matching only (no AI).

Rules:
- Never treat missing data as zero; missing metrics stay None / "N/A".
- Handle losses and negative bases safely with explicit notes.
- Equal-weight scoring across available metrics with transparent calculation breakdown.
- Ranks compare numbers only and are not buy or sell calls.
"""

from __future__ import annotations

import argparse
import calendar as pycal
import datetime as dt
import json
import logging
import statistics
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from providers import IST

log = logging.getLogger("fundamentals_export")

DEFAULT_CONFIG_PATH = Path("fundamentals_config.json")
DEFAULT_SECTOR_MAP_PATH = Path("docs/data/sector/sector_map.json")
DEFAULT_CACHE_DIR = Path("cache/fundamentals")
DEFAULT_TRANSCRIPTS_DIR = Path("docs/data/guidance_transcripts")
DEFAULT_EARNINGS_PATH = Path("cache/earnings.json")
DEFAULT_OUT_DIR = Path("docs/data/fundamentals")

# Core starter universe covering Top 7 leaders + benchmark large caps per industry
DEFAULT_SEED_SYMBOLS = [
    # Pharma & Healthcare
    "SUNPHARMA", "DIVISLAB", "CIPLA", "DRREDDY", "LUPIN", "TORNTPHARM", "AUROPHARMA", "LAURUSLABS", "GLENMARK", "AKUMS", "COHANCE", "NEULANDLAB",
    # Auto & Auto Parts
    "MARUTI", "M&M", "BAJAJ-AUTO", "EICHERMOT", "TVSMOTOR", "FORCEMOT", "BHARATFORG", "MINDACORP", "SANSERA", "BELRISE", "CARRARO",
    # Electronics & EMS
    "DIXON", "KAYNES", "SYRMA", "AVALON", "CENTUM", "CYIENTDLM", "PGEL",
    # Textiles & Apparel
    "PAGEIND", "KPRMILL", "TRIDENT", "WELSPUNLIV", "ARVIND", "GOKEX", "PGIL", "FILATEX", "ICIL",
    # Chemicals
    "PIDILITIND", "SRF", "NAVINFLUOR", "FLUOROCHEM", "AETHER", "JUBLINGREA", "FINEORG", "COROMANDEL", "PARADEEP",
    # Defence & Aerospace
    "HAL", "BEL", "MAZDOCK", "BDL", "COCHINSHIP", "SOLARINDS", "DATAPATTNS", "PARAS", "BEML", "ASTRAMICRO",
    # Hospitals & Diagnostics
    "APOLLOHOSP", "MAXHEALTH", "FORTIS", "MEDANTA", "POLYMED", "KIMS", "YATHARTH", "LALPATHLAB",
    # IT & Financials
    "TCS", "INFY", "HDFCBANK", "ICICIBANK", "BSE", "CDSL",
]


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "peer_count": 6,
        "sebi_deadline_days_default": 45,
        "sebi_deadline_days_march": 60,
        "guidance_positive_keywords": ["raised guidance", "revised upward", "upgraded guidance"],
        "guidance_negative_keywords": ["lowered guidance", "cut guidance", "revised downward"],
        "disclaimer": "Ranks compare numbers only and are not buy or sell calls. Education only, not investment advice, not SEBI-registered.",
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


def _to_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
        if f != f:  # NaN check
            return None
        return f
    except (TypeError, ValueError):
        return None


def safe_growth_pct(cur: Optional[float], prev: Optional[float]) -> Tuple[Optional[float], Optional[str]]:
    """
    Compute percentage growth safely across losses and negative bases.
    Returns (growth_pct_or_None, note_or_None). Never treats missing as 0.
    """
    if cur is None or prev is None:
        return None, None
    if prev == 0:
        return None, "zero base"
    raw = (cur - prev) / abs(prev) * 100.0
    if prev < 0 and cur >= 0:
        return round(raw, 2), "turnaround (loss to profit)"
    if prev < 0 and cur < 0:
        return round(raw, 2), "negative base (loss)"
    if prev > 0 and cur < 0:
        return round(raw, 2), "swing to loss"
    return round(raw, 2), None


def _next_quarter_end(q_end: dt.date) -> dt.date:
    """Return the calendar quarter-end date immediately following `q_end`."""
    m = q_end.month
    y = q_end.year
    if m <= 3:
        nm, ny = 6, y
    elif m <= 6:
        nm, ny = 9, y
    elif m <= 9:
        nm, ny = 12, y
    else:
        nm, ny = 3, y + 1
    last_day = pycal.monthrange(ny, nm)[1]
    return dt.date(ny, nm, last_day)


def sebi_results_deadline(
    last_quarter_end: Optional[dt.date],
    today: dt.date,
    cfg: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Compute SEBI results filing deadline for the upcoming quarter:
    45 days after quarter end (60 days for March quarter end).
    """
    d_default = int(cfg.get("sebi_deadline_days_default", 45))
    d_march = int(cfg.get("sebi_deadline_days_march", 60))

    if last_quarter_end is None:
        # Infer most recently completed calendar quarter relative to today
        m = today.month
        y = today.year
        if m <= 3:
            last_quarter_end = dt.date(y - 1, 12, 31)
        elif m <= 6:
            last_quarter_end = dt.date(y, 3, 31)
        elif m <= 9:
            last_quarter_end = dt.date(y, 6, 30)
        else:
            last_quarter_end = dt.date(y, 9, 30)

    target_q_end = _next_quarter_end(last_quarter_end)
    days_allowed = d_march if target_q_end.month == 3 else d_default
    deadline = target_q_end + dt.timedelta(days=days_allowed)
    # If that deadline already passed, advance one more quarter
    while deadline < today:
        target_q_end = _next_quarter_end(target_q_end)
        days_allowed = d_march if target_q_end.month == 3 else d_default
        deadline = target_q_end + dt.timedelta(days=days_allowed)

    return {
        "quarter_end": target_q_end.isoformat(),
        "deadline_date": deadline.isoformat(),
        "deadline_label": deadline.strftime("%d %b %Y"),
        "days_left": (deadline - today).days,
        "rule_days": days_allowed,
    }


def detect_guidance_from_text(text: str, cfg: Dict[str, Any]) -> Dict[str, str]:
    """Keyword-only earnings guidance check (no AI)."""
    if not text or not text.strip():
        return {"value": "Not clear", "reason": "No transcript supplied"}
    low = " ".join(text.lower().split())
    pos_hits = [kw for kw in (cfg.get("guidance_positive_keywords") or []) if kw.lower() in low]
    neg_hits = [kw for kw in (cfg.get("guidance_negative_keywords") or []) if kw.lower() in low]
    if pos_hits and not neg_hits:
        return {"value": "Yes", "reason": f"Matched keyword: '{pos_hits[0]}'"}
    if neg_hits and not pos_hits:
        return {"value": "No", "reason": f"Matched keyword: '{neg_hits[0]}'"}
    return {"value": "Not clear", "reason": "Mixed or no matching guidance keywords"}


def _pick_row(df: Any, candidates: Sequence[str]) -> Optional[Any]:
    if df is None or getattr(df, "empty", True):
        return None
    idx_map = {str(i).strip().lower(): i for i in df.index}
    for cand in candidates:
        hit = idx_map.get(cand.lower())
        if hit is not None:
            return df.loc[hit]
    return None


def _quarter_label(d_iso: str) -> str:
    try:
        d = dt.date.fromisoformat(d_iso[:10])
        return d.strftime("%b %Y")
    except Exception:
        return d_iso


def fetch_raw_profile(symbol: str, cache_dir: Path = DEFAULT_CACHE_DIR, max_age_hours: int = 24) -> Dict[str, Any]:
    """Fetch real fundamentals from yfinance with disk caching (never guesses on failure)."""
    sym = symbol.upper()
    cfile = cache_dir / f"{sym}.json"
    if cfile.exists():
        try:
            age_s = dt.datetime.now().timestamp() - cfile.stat().st_mtime
            if age_s < max_age_hours * 3600:
                return json.loads(cfile.read_text(encoding="utf-8"))
        except Exception:
            pass

    import yfinance as yf

    t = yf.Ticker(f"{sym}.NS")
    info = t.info or {}
    qf = t.quarterly_income_stmt
    af = t.income_stmt
    qbs = t.quarterly_balance_sheet

    # Build quarterly table (newest first)
    q_rev_row = _pick_row(qf, ("Total Revenue", "Operating Revenue"))
    q_pat_row = _pick_row(qf, ("Net Income Common Stockholders", "Net Income"))
    quarters: List[Dict[str, Any]] = []
    if qf is not None and not qf.empty:
        cols = sorted(list(qf.columns), reverse=True)
        for col in cols[:8]:
            d_iso = str(col)[:10]
            rev = _to_float(q_rev_row[col]) if q_rev_row is not None and col in q_rev_row else None
            pat = _to_float(q_pat_row[col]) if q_pat_row is not None and col in q_pat_row else None
            if rev is None and pat is None:
                continue
            quarters.append({
                "date": d_iso,
                "label": _quarter_label(d_iso),
                "sales_cr": round(rev / 1e7, 2) if rev is not None else None,
                "pat_cr": round(pat / 1e7, 2) if pat is not None else None,
            })

    # Annual revenue & PAT (newest first) for last FY growth
    a_rev_row = _pick_row(af, ("Total Revenue", "Operating Revenue"))
    a_pat_row = _pick_row(af, ("Net Income Common Stockholders", "Net Income"))
    annuals: List[Dict[str, Any]] = []
    if af is not None and not af.empty:
        cols = sorted(list(af.columns), reverse=True)
        for col in cols[:4]:
            d_iso = str(col)[:10]
            rev = _to_float(a_rev_row[col]) if a_rev_row is not None and col in a_rev_row else None
            pat = _to_float(a_pat_row[col]) if a_pat_row is not None and col in a_pat_row else None
            if rev is None and pat is None:
                continue
            annuals.append({
                "date": d_iso,
                "sales_cr": round(rev / 1e7, 2) if rev is not None else None,
                "pat_cr": round(pat / 1e7, 2) if pat is not None else None,
            })

    # Equity history for ROE trend (latest vs prior year balance sheet)
    eq_row = _pick_row(qbs, ("Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"))
    eq_series: List[Dict[str, Any]] = []
    if qbs is not None and not qbs.empty and eq_row is not None:
        for col in sorted(list(qbs.columns), reverse=True)[:5]:
            eq_val = _to_float(eq_row[col])
            if eq_val is not None:
                eq_series.append({"date": str(col)[:10], "equity_cr": round(eq_val / 1e7, 2)})

    # Earnings date (if announced in yfinance calendar)
    next_earn_iso: Optional[str] = None
    try:
        cal = t.calendar or {}
        if isinstance(cal, dict):
            ed = cal.get("Earnings Date")
            if isinstance(ed, list) and ed:
                next_earn_iso = ed[0].isoformat() if hasattr(ed[0], "isoformat") else str(ed[0])[:10]
            elif hasattr(ed, "isoformat"):
                next_earn_iso = ed.isoformat()
    except Exception:
        next_earn_iso = None

    mcap_raw = _to_float(info.get("marketCap"))
    roe_raw = _to_float(info.get("returnOnEquity"))
    profile = {
        "symbol": sym,
        "name": str(info.get("longName") or info.get("shortName") or sym),
        "market_cap_cr": round(mcap_raw / 1e7, 2) if mcap_raw is not None else None,
        "roe_pct": round(roe_raw * 100.0, 2) if roe_raw is not None else None,
        "quarters": quarters,
        "annuals": annuals,
        "equity_history": eq_series,
        "next_earnings_date": next_earn_iso,
        "fetched_at_ist": dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M IST"),
    }
    cache_dir.mkdir(parents=True, exist_ok=True)
    _atomic_write_json(cfile, profile)
    return profile


def _label_to_quarter_end_iso(label: str) -> Optional[str]:
    """Convert Screener header like 'Sep 2025' to ISO quarter-end '2025-09-30'."""
    parts = str(label or "").strip().split()
    if len(parts) != 2:
        return None
    mon_map = {
        "jan": (1, 31), "feb": (2, 28), "mar": (3, 31), "apr": (4, 30),
        "may": (5, 31), "jun": (6, 30), "jul": (7, 31), "aug": (8, 31),
        "sep": (9, 30), "oct": (10, 31), "nov": (11, 30), "dec": (12, 31),
    }
    key = parts[0][:3].lower()
    if key not in mon_map or not parts[1].isdigit():
        return None
    m, d = mon_map[key]
    y = int(parts[1])
    if m == 2 and (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)):
        d = 29
    return f"{y:04d}-{m:02d}-{d:02d}"


def _parse_indian_num(raw: str) -> Optional[float]:
    txt = str(raw or "").replace(",", "").replace("%", "").strip()
    if not txt or txt in ("-", "—", "–", "N/A"):
        return None
    try:
        return float(txt)
    except ValueError:
        return None


def parse_screener_quarters(html_text: str) -> List[Dict[str, Any]]:
    """Parse Screener.in #quarters table into newest-first [{date, label, sales_cr, pat_cr, source}]."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html_text, "html.parser")
    tbl = soup.select_one("#quarters table")
    if tbl is None:
        return []
    headers = [th.get_text(" ", strip=True) for th in tbl.select("thead th")]
    if len(headers) < 2:
        return []

    sales_vals: Optional[List[Optional[float]]] = None
    pat_vals: Optional[List[Optional[float]]] = None
    for tr in tbl.select("tbody tr"):
        tds = [td.get_text(" ", strip=True) for td in tr.select("td")]
        if not tds:
            continue
        row_name = tds[0].lower().replace("+", "").strip()
        if sales_vals is None and (row_name in ("sales", "revenue") or row_name.startswith("sales ")):
            if "growth" not in row_name:
                sales_vals = [_parse_indian_num(x) for x in tds[1:]]
        elif pat_vals is None and (row_name == "net profit" or row_name.startswith("net profit ")):
            if "growth" not in row_name:
                pat_vals = [_parse_indian_num(x) for x in tds[1:]]

    if not sales_vals and not pat_vals:
        return []

    out: List[Dict[str, Any]] = []
    q_labels = headers[1:]
    for i, lbl in enumerate(q_labels):
        d_iso = _label_to_quarter_end_iso(lbl)
        if not d_iso:
            continue
        sc = sales_vals[i] if sales_vals and i < len(sales_vals) else None
        pc = pat_vals[i] if pat_vals and i < len(pat_vals) else None
        if sc is None and pc is None:
            continue
        out.append({
            "date": d_iso,
            "label": _quarter_label(d_iso),
            "sales_cr": round(sc, 2) if sc is not None else None,
            "pat_cr": round(pc, 2) if pc is not None else None,
            "source": "screener",
        })
    out.sort(key=lambda r: r["date"], reverse=True)
    return out[:12]


def fetch_screener_quarters_fallback(
    symbol: str,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    max_age_days: int = 7,
) -> List[Dict[str, Any]]:
    """Polite, cached Screener.in consolidated-first fallback for missing Yahoo quarters."""
    import time
    import requests

    sym = symbol.upper()
    cfile = cache_dir / f"screener_q_{sym}.json"
    if cfile.exists():
        try:
            age_s = dt.datetime.now().timestamp() - cfile.stat().st_mtime
            if age_s < max_age_days * 86400:
                cached = json.loads(cfile.read_text(encoding="utf-8"))
                if isinstance(cached, list):
                    return cached
        except Exception:
            pass

    headers = {"User-Agent": "Mozilla/5.0 (compatible; TradeMatrix-Edu/1.0)"}
    rows: List[Dict[str, Any]] = []
    for path in (f"/company/{sym}/consolidated/", f"/company/{sym}/"):
        url = f"https://www.screener.in{path}"
        try:
            resp = requests.get(url, headers=headers, timeout=12)
            time.sleep(0.55)
            if resp.status_code == 200 and len(resp.text) > 5000:
                parsed = parse_screener_quarters(resp.text)
                if parsed:
                    # Prefer consolidated when it has at least 5 quarters with non-null sales
                    valid = sum(1 for q in parsed if q.get("sales_cr") is not None)
                    if valid >= 5:
                        rows = parsed
                        break
                    if not rows:
                        rows = parsed
        except Exception as exc:
            log.warning("Screener fallback failed for %s (%s): %s", sym, path, exc)

    if rows:
        cache_dir.mkdir(parents=True, exist_ok=True)
        _atomic_write_json(cfile, rows)
    return rows


def _needs_yoy_backfill(profile: Dict[str, Any]) -> bool:
    qs = profile.get("quarters") or []
    if len(qs) < 6:
        return True
    yq = _find_yoy_quarter(qs, 0)
    prev_yq = _find_yoy_quarter(qs, 1)
    if yq is None or prev_yq is None:
        return True
    if qs[0].get("sales_cr") is None or yq.get("sales_cr") is None:
        return True
    if qs[0].get("pat_cr") is None or yq.get("pat_cr") is None:
        return True
    if qs[1].get("sales_cr") is None or prev_yq.get("sales_cr") is None:
        return True
    return False


def _find_yoy_quarter(quarters: List[Dict[str, Any]], ref_idx: int) -> Optional[Dict[str, Any]]:
    """Find the matching quarter roughly 1 year (330–400 days) before quarters[ref_idx]."""
    if ref_idx >= len(quarters):
        return None
    try:
        ref_d = dt.date.fromisoformat(quarters[ref_idx]["date"][:10])
    except Exception:
        return None
    for q in quarters[ref_idx + 1:]:
        try:
            qd = dt.date.fromisoformat(q["date"][:10])
        except Exception:
            continue
        gap = (ref_d - qd).days
        if 330 <= gap <= 400:
            return q
    # Fallback only if exactly 4 quarters apart exist? Avoid guessing mismatched quarters.
    return None


def compute_company_metrics(
    profile: Dict[str, Any],
    peer_sales_yoy_median: Optional[float],
    cfg: Dict[str, Any],
    transcript_text: str = "",
) -> Dict[str, Any]:
    quarters = profile.get("quarters") or []
    annuals = profile.get("annuals") or []

    latest_q = quarters[0] if quarters else None
    yoy_q = _find_yoy_quarter(quarters, 0) if latest_q else None
    prev_q = quarters[1] if len(quarters) > 1 else None
    prev_yoy_q = _find_yoy_quarter(quarters, 1) if prev_q else None

    sales_yoy, sales_yoy_note = (
        safe_growth_pct(latest_q.get("sales_cr"), yoy_q.get("sales_cr"))
        if latest_q and yoy_q else (None, None)
    )
    pat_yoy, pat_yoy_note = (
        safe_growth_pct(latest_q.get("pat_cr"), yoy_q.get("pat_cr"))
        if latest_q and yoy_q else (None, None)
    )
    prev_sales_yoy, _ = (
        safe_growth_pct(prev_q.get("sales_cr"), prev_yoy_q.get("sales_cr"))
        if prev_q and prev_yoy_q else (None, None)
    )

    fy_sales_yoy, _ = (
        safe_growth_pct(annuals[0].get("sales_cr"), annuals[1].get("sales_cr"))
        if len(annuals) >= 2 else (None, None)
    )
    fy_pat_yoy, fy_pat_yoy_note = (
        safe_growth_pct(annuals[0].get("pat_cr"), annuals[1].get("pat_cr"))
        if len(annuals) >= 2 else (None, None)
    )

    # 1. Quarterly sales growth YoY vs peers and last FY
    vs_peers = round(sales_yoy - peer_sales_yoy_median, 2) if sales_yoy is not None and peer_sales_yoy_median is not None else None
    vs_fy = round(sales_yoy - fy_sales_yoy, 2) if sales_yoy is not None and fy_sales_yoy is not None else None

    # 2. Accelerating or slowing vs prior quarter
    if sales_yoy is not None and prev_sales_yoy is not None:
        accel_diff = round(sales_yoy - prev_sales_yoy, 2)
        accel_label = "Accelerating" if accel_diff > 0 else ("Slowing" if accel_diff < 0 else "Flat")
    else:
        accel_diff = None
        accel_label = None

    # 3. Operating leverage (PAT growth above sales growth; loss-to-profit is Turnaround)
    is_pat_turnaround = bool(
        latest_q and yoy_q
        and latest_q.get("pat_cr") is not None and yoy_q.get("pat_cr") is not None
        and float(latest_q["pat_cr"]) > 0 and float(yoy_q["pat_cr"]) <= 0
    )
    if is_pat_turnaround:
        op_lev_diff = None
        op_lev_label = "Turnaround"
        pat_yoy_note = "Turnaround (loss to profit)"
    elif pat_yoy is not None and sales_yoy is not None:
        op_lev_diff = round(pat_yoy - sales_yoy, 2)
        op_lev_label = "Yes" if op_lev_diff > 0 else "No"
    else:
        op_lev_diff = None
        op_lev_label = None

    # 3b. Net margin expanding YoY (percentage-point change)
    margin_cur: Optional[float] = None
    margin_yoy: Optional[float] = None
    margin_diff_pp: Optional[float] = None
    margin_expanding_label: Optional[str] = None
    if latest_q and latest_q.get("sales_cr") and latest_q["sales_cr"] > 0 and latest_q.get("pat_cr") is not None:
        margin_cur = round(float(latest_q["pat_cr"]) / float(latest_q["sales_cr"]) * 100.0, 2)
    if yoy_q and yoy_q.get("sales_cr") and yoy_q["sales_cr"] > 0 and yoy_q.get("pat_cr") is not None:
        margin_yoy = round(float(yoy_q["pat_cr"]) / float(yoy_q["sales_cr"]) * 100.0, 2)
    if margin_cur is not None and margin_yoy is not None:
        margin_diff_pp = round(margin_cur - margin_yoy, 2)
        margin_expanding_label = "Yes" if margin_diff_pp > 0 else ("No" if margin_diff_pp < 0 else "Flat")

    # 4. Sales pace vs last FY (annualized latest quarter vs last FY sales)
    if latest_q and latest_q.get("sales_cr") is not None and annuals and (annuals[0].get("sales_cr") or 0) > 0:
        ann_pace = float(latest_q["sales_cr"]) * 4.0
        sales_pace_pct = round((ann_pace / float(annuals[0]["sales_cr"]) - 1.0) * 100.0, 2)
    else:
        sales_pace_pct = None

    # 5. Return on Equity trend (compare latest annual PAT / equity vs prior year when available)
    roe_cur = profile.get("roe_pct")
    roe_trend_label: Optional[str] = None
    roe_diff: Optional[float] = None
    eq_hist = profile.get("equity_history") or []
    if len(annuals) >= 2 and len(eq_hist) >= 2:
        eq0 = eq_hist[0].get("equity_cr")
        eq1 = eq_hist[1].get("equity_cr")
        p0 = annuals[0].get("pat_cr")
        p1 = annuals[1].get("pat_cr")
        if eq0 and eq0 > 0 and eq1 and eq1 > 0 and p0 is not None and p1 is not None:
            r0 = p0 / eq0 * 100.0
            r1 = p1 / eq1 * 100.0
            roe_diff = round(r0 - r1, 2)
            roe_trend_label = "Up" if roe_diff > 0 else ("Down" if roe_diff < 0 else "Flat")
            if roe_cur is None:
                roe_cur = round(r0, 2)

    # 6. Guidance raised (transcript keywords only — no AI)
    guidance = detect_guidance_from_text(transcript_text, cfg)

    return {
        "latest_quarter": latest_q.get("label") if latest_q else None,
        "latest_quarter_date": latest_q.get("date") if latest_q else None,
        "sales_yoy_pct": sales_yoy,
        "sales_yoy_note": sales_yoy_note,
        "pat_yoy_pct": pat_yoy,
        "pat_yoy_note": pat_yoy_note,
        "prev_sales_yoy_pct": prev_sales_yoy,
        "fy_sales_yoy_pct": fy_sales_yoy,
        "fy_pat_yoy_pct": fy_pat_yoy,
        "fy_pat_yoy_note": fy_pat_yoy_note,
        "sales_yoy_vs_peers_pp": vs_peers,
        "sales_yoy_vs_fy_pp": vs_fy,
        "growth_accel_label": accel_label,
        "growth_accel_pp": accel_diff,
        "operating_leverage_label": op_lev_label,
        "operating_leverage_pp": op_lev_diff,
        "margin_cur_pct": margin_cur,
        "margin_yoy_pct": margin_yoy,
        "margin_diff_pp": margin_diff_pp,
        "margin_expanding_label": margin_expanding_label,
        "sales_pace_vs_fy_pct": sales_pace_pct,
        "roe_pct": roe_cur,
        "roe_trend_label": roe_trend_label,
        "roe_diff_pp": roe_diff,
        "guidance_label": guidance["value"],
        "guidance_reason": guidance["reason"],
    }


def score_equal_weight(metrics: Dict[str, Any]) -> Dict[str, Any]:
    """
    Score the 6 metrics equally (0 or 1 point each) across AVAILABLE metrics only.
    Never treats missing data as zero. Returns exact calculation breakdown.
    """
    checks: List[Tuple[str, Optional[float], str]] = []

    # 1. Sales YoY vs peers
    vp = metrics.get("sales_yoy_vs_peers_pp")
    checks.append((
        "Sales YoY vs peers",
        (1.0 if vp > 0 else 0.0) if vp is not None else None,
        f"{vp:+.1f} pp vs peer median" if vp is not None else "N/A (excluded from score)",
    ))
    # 2. Growth accelerating vs prior quarter
    ga = metrics.get("growth_accel_label")
    checks.append((
        "Growth accelerating",
        (1.0 if ga == "Accelerating" else (0.5 if ga == "Flat" else 0.0)) if ga is not None else None,
        f"{ga} ({metrics['growth_accel_pp']:+.1f} pp)" if ga is not None and metrics.get("growth_accel_pp") is not None else "N/A (excluded from score)",
    ))
    # 3. Operating leverage
    ol = metrics.get("operating_leverage_label")
    checks.append((
        "Operating leverage",
        (1.0 if ol == "Yes" else 0.0) if ol is not None else None,
        f"{ol} (PAT vs Sales: {metrics['operating_leverage_pp']:+.1f} pp)" if ol is not None and metrics.get("operating_leverage_pp") is not None else "N/A (excluded from score)",
    ))
    # 4. Sales pace vs last FY
    sp = metrics.get("sales_pace_vs_fy_pct")
    checks.append((
        "Sales pace vs last FY",
        (1.0 if sp > 0 else 0.0) if sp is not None else None,
        f"{sp:+.1f}% annualized vs FY" if sp is not None else "N/A (excluded from score)",
    ))
    # 5. ROE trend
    rt = metrics.get("roe_trend_label")
    checks.append((
        "ROE trend",
        (1.0 if rt == "Up" else (0.5 if rt == "Flat" else 0.0)) if rt is not None else None,
        f"{rt} ({metrics['roe_diff_pp']:+.1f} pp)" if rt is not None and metrics.get("roe_diff_pp") is not None else "N/A (excluded from score)",
    ))
    # 6. Guidance raised
    gl = metrics.get("guidance_label")
    g_score = 1.0 if gl == "Yes" else (0.0 if gl == "No" else None)
    checks.append((
        "Guidance raised",
        g_score,
        f"{gl} ({metrics.get('guidance_reason', '')})" if g_score is not None else "Not clear (excluded from score)",
    ))

    breakdown = []
    earned = 0.0
    avail = 0
    for name, val, detail in checks:
        breakdown.append({"metric": name, "points": val, "max_points": 1.0 if val is not None else None, "detail": detail})
        if val is not None:
            earned += val
            avail += 1

    score = round(earned / avail * 100) if avail > 0 else None
    formula = f"({earned:g} / {avail}) × 100 = {score}" if score is not None else "N/A (no metrics available)"
    return {
        "score": score,
        "points_earned": earned,
        "available_metrics": avail,
        "total_metrics": len(checks),
        "formula": formula,
        "breakdown": breakdown,
    }


def score_weighted_peer_relative(
    metrics: Dict[str, Any],
    peer_metrics: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Weighted peer-relative score (0-100):
    Sales growth 25 + Sales growth change 20 + Operating leverage 20 + ROE direction 20 + Guidance 15.
    Missing metrics are excluded and remaining weights renormalized (never treated as zero).
    """
    def _peer_pct_score(val: Optional[float], all_vals: List[float], weight: float) -> Optional[float]:
        if val is None or not all_vals:
            return None
        if len(all_vals) == 1:
            return weight * 0.5
        lo, hi = min(all_vals), max(all_vals)
        if abs(hi - lo) < 1e-9:
            return weight * 0.5
        return round(((val - lo) / (hi - lo)) * weight, 1)

    sales_pool = [float(pm["sales_yoy_pct"]) for pm in peer_metrics if pm.get("sales_yoy_pct") is not None]
    chg_pool = [float(pm["growth_accel_pp"]) for pm in peer_metrics if pm.get("growth_accel_pp") is not None]
    lev_pool = [float(pm["operating_leverage_pp"]) for pm in peer_metrics if pm.get("operating_leverage_pp") is not None]

    checks: List[Tuple[str, Optional[float], float, str]] = []

    s_val = _peer_pct_score(metrics.get("sales_yoy_pct"), sales_pool, 25.0)
    checks.append((
        "Sales growth",
        s_val,
        25.0,
        f"{metrics['sales_yoy_pct']:+.1f}% vs peer range" if s_val is not None and metrics.get("sales_yoy_pct") is not None else "N/A (excluded)",
    ))

    c_val = _peer_pct_score(metrics.get("growth_accel_pp"), chg_pool, 20.0)
    checks.append((
        "Sales growth change",
        c_val,
        20.0,
        f"{metrics['growth_accel_pp']:+.1f} pp vs prior qtr" if c_val is not None and metrics.get("growth_accel_pp") is not None else "N/A (excluded)",
    ))

    ol_lbl = metrics.get("operating_leverage_label")
    if ol_lbl == "Turnaround":
        l_val: Optional[float] = 20.0
        l_det = "Turnaround (loss to profit)"
    else:
        l_val = _peer_pct_score(metrics.get("operating_leverage_pp"), lev_pool, 20.0)
        l_det = f"{metrics['operating_leverage_pp']:+.1f} pp (PAT-Sales)" if l_val is not None and metrics.get("operating_leverage_pp") is not None else "N/A (excluded)"
    checks.append(("Operating leverage", l_val, 20.0, l_det))

    rt = metrics.get("roe_trend_label")
    r_val = (20.0 if rt == "Up" else (10.0 if rt == "Flat" else 0.0)) if rt is not None else None
    checks.append((
        "ROE direction",
        r_val,
        20.0,
        f"{rt} ({metrics['roe_diff_pp']:+.1f} pp)" if r_val is not None and metrics.get("roe_diff_pp") is not None else "N/A (excluded)",
    ))

    gl = metrics.get("guidance_label")
    g_val = 15.0 if gl == "Yes" else (0.0 if gl == "No" else None)
    checks.append((
        "Guidance",
        g_val,
        15.0,
        f"{gl} ({metrics.get('guidance_reason', '')})" if g_val is not None else "Not clear (excluded)",
    ))

    breakdown = []
    earned = 0.0
    max_avail = 0.0
    avail_cnt = 0
    for name, val, w, detail in checks:
        breakdown.append({"metric": name, "points": val, "max_points": w if val is not None else None, "detail": detail})
        if val is not None:
            earned += val
            max_avail += w
            avail_cnt += 1

    score = round(earned / max_avail * 100) if max_avail > 0 else None
    formula = f"({earned:.1f} / {max_avail:.0f}) × 100 = {score}" if score is not None else "N/A (no metrics available)"
    return {
        "score": score,
        "method": "weighted_peer_relative",
        "points_earned": round(earned, 1),
        "max_available": max_avail,
        "available_metrics": avail_cnt,
        "total_metrics": len(checks),
        "formula": formula,
        "breakdown": breakdown,
    }


def select_peers(
    target_sym: str,
    industry_profiles: List[Dict[str, Any]],
    peer_count: int = 6,
) -> List[Dict[str, Any]]:
    """Return the `peer_count` largest listed peers in the same industry, plus `target_sym`."""
    up = target_sym.upper()
    others = [p for p in industry_profiles if p["symbol"].upper() != up]
    others.sort(key=lambda p: (-(p.get("market_cap_cr") if p.get("market_cap_cr") is not None else -1.0), p["symbol"]))
    chosen = others[:peer_count]
    target_prof = next((p for p in industry_profiles if p["symbol"].upper() == up), None)
    if target_prof:
        return [target_prof] + chosen
    return chosen


def build_fundamentals_export(
    symbols: Sequence[str],
    cfg: Optional[Dict[str, Any]] = None,
    sector_map_path: Path = DEFAULT_SECTOR_MAP_PATH,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    transcripts_dir: Path = DEFAULT_TRANSCRIPTS_DIR,
    earnings_path: Path = DEFAULT_EARNINGS_PATH,
    out_dir: Path = DEFAULT_OUT_DIR,
) -> Dict[str, Any]:
    cfg = cfg or load_config()
    now_ist = dt.datetime.now(IST)
    today_d = now_ist.date()
    peer_n = int(cfg.get("peer_count", 6))

    smap = (_read_json(sector_map_path, {}) or {}).get("symbols") or {}
    earnings_cache = _read_json(earnings_path, {}) or {}

    # Fetch profiles for requested symbols (cached)
    profiles: Dict[str, Dict[str, Any]] = {}
    backfilled_count = 0
    for sym in sorted({s.strip().upper() for s in symbols if s.strip()}):
        try:
            prof = fetch_raw_profile(sym, cache_dir=cache_dir)
            if _needs_yoy_backfill(prof):
                sc_qs = fetch_screener_quarters_fallback(sym, cache_dir=cache_dir)
                if sc_qs and _find_yoy_quarter(sc_qs, 0) is not None:
                    # Use consistent Screener.in consolidated series so YoY compares matching definitions
                    prof = dict(prof)
                    prof["quarters"] = sc_qs
                    prof["quarters_source"] = "screener"
                    backfilled_count += 1
            meta = smap.get(sym) or {}
            prof["industry"] = str(meta.get("industry") or "Other")
            prof["sub_industry"] = str(meta.get("sub_industry") or "")
            prof["sector"] = str(meta.get("sector") or "Other")
            profiles[sym] = prof
        except Exception as exc:
            log.warning("Skipping %s (%s)", sym, exc)
    if backfilled_count:
        log.info("Backfilled missing YoY quarters via Screener.in for %d symbols", backfilled_count)

    # Group profiles by sub_industry (when available) and industry
    by_ind: Dict[str, List[Dict[str, Any]]] = {}
    by_sub: Dict[str, List[Dict[str, Any]]] = {}
    for prof in profiles.values():
        by_ind.setdefault(prof["industry"], []).append(prof)
        if prof.get("sub_industry"):
            by_sub.setdefault(prof["sub_industry"], []).append(prof)

    # Build transcript helper (checks cached official NSE PDF first, then local transcripts/<SYM>.txt)
    import transcripts_export as _te
    _tr_cache: Dict[str, Optional[Dict[str, Any]]] = {}

    def _transcript_info(sym: str) -> Optional[Dict[str, Any]]:
        if sym in _tr_cache:
            return _tr_cache[sym]
        cp = Path("cache/transcripts") / f"{sym}.json"
        if cp.exists():
            try:
                data = json.loads(cp.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("url"):
                    _tr_cache[sym] = data
                    return data
            except Exception:
                pass
        tf = transcripts_dir / f"{sym}.txt"
        if tf.exists():
            try:
                txt = tf.read_text(encoding="utf-8", errors="ignore")
                info = {
                    "symbol": sym,
                    "kind": "Transcript",
                    "label": "Transcript (local)",
                    "url": None,
                    "key_lines": _te.extract_key_lines(txt, max_lines=6),
                    "text_excerpt": txt[:20000],
                }
                _tr_cache[sym] = info
                return info
            except Exception:
                pass
        _tr_cache[sym] = None
        return None

    def _transcript(sym: str) -> str:
        info = _transcript_info(sym)
        return str((info or {}).get("text_excerpt") or "")

    out_dir.mkdir(parents=True, exist_ok=True)
    index_items: List[Dict[str, Any]] = []

    for sym, prof in sorted(profiles.items()):
        ind = prof["industry"]
        sub_ind = prof.get("sub_industry") or ""
        if sub_ind and len(by_sub.get(sub_ind, [])) >= 4:
            peer_pool = by_sub[sub_ind]
            peer_group_label = sub_ind
        else:
            peer_pool = by_ind.get(ind, [prof])
            peer_group_label = ind
        group_profs = select_peers(sym, peer_pool, peer_count=peer_n)

        # Preliminary sales YoY for peer median
        peer_yoy_vals: List[float] = []
        for gp in group_profs:
            if gp["symbol"] == sym:
                continue
            qs = gp.get("quarters") or []
            if qs:
                yq = _find_yoy_quarter(qs, 0)
                if yq:
                    g, _ = safe_growth_pct(qs[0].get("sales_cr"), yq.get("sales_cr"))
                    if g is not None:
                        peer_yoy_vals.append(g)
        peer_med_yoy = round(statistics.median(peer_yoy_vals), 2) if peer_yoy_vals else None

        # Compute metrics first for all peers, then apply weighted peer-relative scoring
        metrics_by_sym: Dict[str, Dict[str, Any]] = {}
        for gp in group_profs:
            m = compute_company_metrics(gp, peer_med_yoy, cfg, transcript_text=_transcript(gp["symbol"]))
            tinfo = _transcript_info(gp["symbol"]) or {}
            if tinfo.get("ai_guidance") in ("Yes", "No", "Not clear"):
                m["guidance_label"] = tinfo["ai_guidance"]
                m["guidance_reason"] = str(tinfo.get("ai_guidance_reason") or "Gemini summary from NSE PDF")
            metrics_by_sym[gp["symbol"]] = m
        all_peer_metrics = list(metrics_by_sym.values())

        peer_rows: List[Dict[str, Any]] = []
        for gp in group_profs:
            m = metrics_by_sym[gp["symbol"]]
            sc = score_weighted_peer_relative(m, all_peer_metrics)
            peer_rows.append({
                "symbol": gp["symbol"],
                "name": gp["name"],
                "is_target": gp["symbol"] == sym,
                "market_cap_cr": gp.get("market_cap_cr"),
                "latest_quarter": m["latest_quarter"],
                "latest_quarter_date": m["latest_quarter_date"],
                "sales_yoy_pct": m["sales_yoy_pct"],
                "sales_yoy_note": m["sales_yoy_note"],
                "pat_yoy_pct": m["pat_yoy_pct"],
                "pat_yoy_note": m["pat_yoy_note"],
                "roe_pct": m["roe_pct"],
                "score": sc["score"],
                "score_info": sc,
                "metrics": m,
                "quarters": (gp.get("quarters") or [])[:6],
                "concall_url": (_transcript_info(gp["symbol"]) or {}).get("url") or f"https://www.screener.in/company/{gp['symbol']}/consolidated/#documents",
                "concall_label": (_transcript_info(gp["symbol"]) or {}).get("label") or "",
                "concall_key_lines": (_transcript_info(gp["symbol"]) or {}).get("key_lines") or [],
            })

        # Rank strictly by score descending (missing scores go last)
        ranked = sorted(
            peer_rows,
            key=lambda r: (-(r["score"] if r["score"] is not None else -1), -(r.get("market_cap_cr") or -1), r["symbol"]),
        )
        for rk, r in enumerate(ranked, start=1):
            r["rank"] = rk

        target_row = next(r for r in ranked if r["is_target"])
        # Results date: announced (cache/earnings.json or yfinance) else SEBI deadline
        earn_entry = earnings_cache.get(sym) or {}
        ann_dt_str = earn_entry.get("date") if isinstance(earn_entry, dict) else None
        if not ann_dt_str:
            ann_dt_str = prof.get("next_earnings_date")
        ann_d = None
        if ann_dt_str:
            try:
                cand = dt.date.fromisoformat(str(ann_dt_str)[:10])
                if cand >= today_d:
                    ann_d = cand
            except ValueError:
                ann_d = None

        lq_date = None
        if target_row.get("latest_quarter_date"):
            try:
                lq_date = dt.date.fromisoformat(str(target_row["latest_quarter_date"])[:10])
            except ValueError:
                lq_date = None
        sebi_info = sebi_results_deadline(lq_date, today_d, cfg)
        if ann_d:
            results_info = {
                "is_announced": True,
                "date": ann_d.isoformat(),
                "label": ann_d.strftime("%d %b %Y"),
                "days_left": (ann_d - today_d).days,
                "sebi_fallback": sebi_info,
            }
        else:
            results_info = {
                "is_announced": False,
                "date": sebi_info["deadline_date"],
                "label": sebi_info["deadline_label"],
                "days_left": sebi_info["days_left"],
                "rule_days": sebi_info["rule_days"],
                "quarter_end": sebi_info["quarter_end"],
            }

        payload = {
            "symbol": sym,
            "name": target_row["name"],
            "industry": ind,
            "peer_group_label": peer_group_label,
            "sector": prof["sector"],
            "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
            "disclaimer": cfg.get("disclaimer"),
            "peer_median_sales_yoy_pct": peer_med_yoy,
            "rank": target_row["rank"],
            "group_size": len(ranked),
            "score": target_row["score"],
            "score_info": target_row["score_info"],
            "latest_quarter": target_row["latest_quarter"],
            "quarters_source": prof.get("quarters_source") or "yfinance",
            "market_cap_cr": target_row["market_cap_cr"],
            "metrics": target_row["metrics"],
            "results_info": results_info,
            "peers": [
                {
                    "symbol": r["symbol"],
                    "name": r["name"],
                    "is_target": r["is_target"],
                    "rank": r["rank"],
                    "score": r["score"],
                    "market_cap_cr": r["market_cap_cr"],
                    "latest_quarter": r["latest_quarter"],
                    "sales_yoy_pct": r["sales_yoy_pct"],
                    "sales_yoy_note": r["sales_yoy_note"],
                    "pat_yoy_pct": r["pat_yoy_pct"],
                    "pat_yoy_note": r["pat_yoy_note"],
                    "growth_accel_pp": r["metrics"].get("growth_accel_pp"),
                    "operating_leverage_pp": r["metrics"].get("operating_leverage_pp"),
                    "operating_leverage_label": r["metrics"].get("operating_leverage_label"),
                    "margin_cur_pct": r["metrics"].get("margin_cur_pct"),
                    "margin_yoy_pct": r["metrics"].get("margin_yoy_pct"),
                    "margin_diff_pp": r["metrics"].get("margin_diff_pp"),
                    "margin_expanding_label": r["metrics"].get("margin_expanding_label"),
                    "fy_sales_yoy_pct": r["metrics"].get("fy_sales_yoy_pct"),
                    "fy_pat_yoy_pct": r["metrics"].get("fy_pat_yoy_pct"),
                    "fy_pat_yoy_note": r["metrics"].get("fy_pat_yoy_note"),
                    "roe_pct": r["roe_pct"],
                    "roe_trend_label": r["metrics"].get("roe_trend_label"),
                    "roe_diff_pp": r["metrics"].get("roe_diff_pp"),
                    "guidance_label": r["metrics"].get("guidance_label"),
                    "concall_url": r.get("concall_url"),
                    "concall_label": r.get("concall_label"),
                    "concall_key_lines": r.get("concall_key_lines") or [],
                    "quarters": r["quarters"],
                }
                for r in ranked
            ],
        }
        _atomic_write_json(out_dir / f"{sym}.json", payload)
        index_items.append({
            "symbol": sym,
            "name": target_row["name"],
            "industry": ind,
            "score": target_row["score"],
            "rank": target_row["rank"],
            "group_size": len(ranked),
            "latest_quarter": target_row["latest_quarter"],
        })

    idx_payload = {
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "disclaimer": cfg.get("disclaimer"),
        "count": len(index_items),
        "symbols": index_items,
    }
    _atomic_write_json(out_dir / "index.json", idx_payload)
    return idx_payload


def collect_fundamentals_universe(
    fno_path: Path = Path("docs/data/lists/fno_symbols.txt"),
    summary_path: Path = Path("docs/data/summary.json"),
    sectors_path: Path = Path("docs/data/sector/sectors.json"),
) -> List[str]:
    """Collect expanded fundamentals universe (~250-350 stocks):
    DEFAULT_SEED_SYMBOLS + F&O list + Scanner Breakouts/Watchlist + Top 7 sector leaders.
    """
    syms: Set[str] = {s.upper() for s in DEFAULT_SEED_SYMBOLS}

    if fno_path.exists():
        try:
            for line in fno_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                s = line.strip().upper()
                if s and not s.startswith("#"):
                    syms.add(s)
        except Exception as exc:
            log.warning("Could not read %s (%s)", fno_path, exc)

    if summary_path.exists():
        try:
            sd = json.loads(summary_path.read_text(encoding="utf-8"))
            for res in (sd.get("results") or {}).values():
                if not isinstance(res, dict):
                    continue
                for bucket in ("breakouts", "coiling_watchlist"):
                    for row in (res.get(bucket) or []):
                        s = str((row or {}).get("symbol") or "").strip().upper()
                        if s:
                            syms.add(s)
        except Exception as exc:
            log.warning("Could not read %s (%s)", summary_path, exc)

    if sectors_path.exists():
        try:
            sc = json.loads(sectors_path.read_text(encoding="utf-8"))
            for sec in (sc.get("top_sectors") or [])[:7]:
                for item in (sec.get("leaders") or []):
                    su = str(item.get("symbol") if isinstance(item, dict) else item).strip().upper()
                    if su:
                        syms.add(su)
        except Exception as exc:
            log.warning("Could not read %s (%s)", sectors_path, exc)

    return sorted(syms)


def update_missing_fundamentals_for_summary(
    summary_path: Path = Path("docs/data/summary.json"),
    out_dir: Path = DEFAULT_OUT_DIR,
    sector_map_path: Path = DEFAULT_SECTOR_MAP_PATH,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    max_new_symbols: int = 20,
    fetch_transcripts: bool = True,
) -> Dict[str, Any]:
    """Incrementally generate Fundamentals JSONs for any NEW Breakout / Coiling Watchlist
    symbols not yet present in ``docs/data/fundamentals/index.json``.

    Preserves all existing symbols in ``index.json`` and caps per-run work to
    ``max_new_symbols`` so the 30-minute scan job stays fast.
    """
    if not summary_path.exists():
        return {"added": [], "skipped": "no_summary"}

    idx_path = out_dir / "index.json"
    existing_idx = _read_json(idx_path, default={}) or {}
    existing_syms: Set[str] = {
        str(it.get("symbol") or "").upper()
        for it in (existing_idx.get("symbols") or [])
        if it.get("symbol")
    }

    sd = _read_json(summary_path, default={}) or {}
    active_syms: Set[str] = set()
    for res in (sd.get("results") or {}).values():
        if not isinstance(res, dict):
            continue
        for bucket in ("breakouts", "coiling_watchlist"):
            for row in (res.get(bucket) or []):
                s = str((row or {}).get("symbol") or "").strip().upper()
                if s:
                    active_syms.add(s)

    missing = sorted(s for s in active_syms if s not in existing_syms or not (out_dir / f"{s}.json").exists())
    if not missing:
        return {"added": [], "missing_count": 0}

    batch = missing[:max_new_symbols]
    log.info("Auto-updating fundamentals for %d new Breakout/Watchlist symbol(s): %s", len(batch), ",".join(batch))

    if fetch_transcripts:
        try:
            import transcripts_export as _te
            sess = _te._create_nse_session()
            for s in batch:
                _te.fetch_symbol_transcript(s, session=sess)
        except Exception as exc:
            log.warning("Transcript auto-fetch skipped (%s)", exc)

    # Expand with same-industry peers if cached so peer comparisons work accurately
    new_idx = build_fundamentals_export(
        symbols=batch,
        sector_map_path=sector_map_path,
        cache_dir=cache_dir,
        out_dir=out_dir,
    )

    # Merge new entries back into the full existing index.json (never shrink it!)
    merged_map: Dict[str, Dict[str, Any]] = {
        str(it["symbol"]).upper(): it
        for it in (existing_idx.get("symbols") or [])
        if it.get("symbol")
    }
    for it in (new_idx.get("symbols") or []):
        if it.get("symbol"):
            merged_map[str(it["symbol"]).upper()] = it

    merged_list = sorted(merged_map.values(), key=lambda x: str(x.get("symbol") or ""))
    merged_idx = {
        "updated_at_ist": new_idx.get("updated_at_ist") or existing_idx.get("updated_at_ist"),
        "disclaimer": new_idx.get("disclaimer") or existing_idx.get("disclaimer"),
        "count": len(merged_list),
        "symbols": merged_list,
    }
    _atomic_write_json(idx_path, merged_idx)
    return {"added": batch, "missing_count": len(missing), "total_indexed": len(merged_list)}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description="Build Stage 3 Fundamentals JSON files.")
    parser.add_argument("--symbols", nargs="*", default=None, help="Optional list of NSE symbols.")
    args = parser.parse_args()
    syms = args.symbols if args.symbols else collect_fundamentals_universe()
    log.info("Building fundamentals for %d symbols", len(syms))
    res = build_fundamentals_export(syms)
    print(f"Exported {res['count']} fundamental profiles to {DEFAULT_OUT_DIR}")


if __name__ == "__main__":
    main()
