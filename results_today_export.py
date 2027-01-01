"""
Today's Results & Market Reaction Exporter (`docs/data/results_today.json`).

Combines existing repo sources (no fragile new scrapers):
  1. ``docs/data/events.json`` — official NSE results dates (today & last 3 days)
  2. ``docs/data/news_filings.json`` — NSE announcements (Financial Results / Outcome / PDF)
  3. ``docs/data/fundamentals/<SYM>.json`` — latest quarterly Sales/PAT/Margin YoY%
  4. ``cache/yfinance/<SYM>_1d.parquet`` — real post-result price reaction (1D%, Gap%, RVol)
  5. ``docs/data/lists/fno_symbols.txt`` — F&O tag

Assigns an honest verdict:
  - Strong  : Sales YoY >= +15% and PAT YoY >= +20% (or Positive filing sentiment when nums pending)
  - Weak    : Sales YoY < 0% or PAT YoY < -10% (or Negative filing sentiment when nums pending)
  - Mixed   : Both numbers available, neither Strong nor Weak
  - Pending : Filing/date present, numbers & sentiment not yet available

Also supports deduplicated evening Telegram alerts via ``--send-alerts``.
Educational only — not investment advice.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import io
import json
import math
import os
import re
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "docs" / "data"
DEFAULT_EVENTS_PATH = DATA_DIR / "events.json"
DEFAULT_NEWS_PATH = DATA_DIR / "news_filings.json"
DEFAULT_FUND_DIR = DATA_DIR / "fundamentals"
DEFAULT_CACHE_DIR = ROOT / "cache" / "yfinance"
DEFAULT_FNO_LIST = DATA_DIR / "lists" / "fno_symbols.txt"
DEFAULT_OUT_PATH = DATA_DIR / "results_today.json"
DEFAULT_AI_CACHE_PATH = DATA_DIR / "results_ai_cache.json"
DEFAULT_ALERT_STATE_PATH = DATA_DIR / "results_today_alerts_state.json"
DEFAULT_TELEGRAM_STATUS_PATH = DATA_DIR / "telegram_status.json"
RESULTS_SITE_URL = "https://sanjay-mech.github.io/Tight-coil/?view=results"
_TRUSTED_PDF_HOSTS = ("nsearchives.nseindia.com", "nsearchives.nseindia.in", "www.bseindia.com", "bseindia.com")
_GEMINI_FALLBACK_MODELS: Tuple[str, ...] = ("gemini-3.5-flash-lite", "gemini-flash-latest")

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
RESULT_KW_RE = re.compile(
    r"(financial\s+result|quarterly\s+result|unaudited\s+result|audited\s+result|earnings|statement\s+of\s+profit|\bq[1-4]\s*fy\s*\d{2,4}\b)",
    re.I,
)
NON_RESULT_RE = re.compile(
    r"(appointment\s+of|resignation\s+of|compliance\s+officer|company\s+secretary|change\s+in\s+auditor|trading\s+window|esop|allotment|newspaper\s+publication|clarification|conference\s+call|earnings\s+(?:conf(?:erence)?\s+)?call|con[\-\s]?call|investor\s+meet|analyst\s+meet|schedule\s+of|audio\s+recording|transcript|webinar)",
    re.I,
)


def _load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _load_fno_set(path: Path) -> set[str]:
    if not path.exists():
        return set()
    return {
        ln.strip().upper()
        for ln in path.read_text(encoding="utf-8").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    }


def _extract_fundamental_metrics(fund_data: Dict[str, Any]) -> Dict[str, Optional[Any]]:
    if not isinstance(fund_data, dict):
        return {"quarter": None, "sales_yoy_pct": None, "pat_yoy_pct": None, "opm_pct": None, "eps_yoy_pct": None}
    m = fund_data.get("metrics") or {}
    if not isinstance(m, dict):
        m = {}

    def _num(keys: Tuple[str, ...]) -> Optional[float]:
        for k in keys:
            v = m.get(k)
            if v is not None:
                try:
                    fv = float(v)
                    if math.isfinite(fv):
                        return round(fv, 1)
                except (TypeError, ValueError):
                    continue
        return None

    return {
        "quarter": fund_data.get("latest_quarter"),
        "sales_yoy_pct": _num(("sales_yoy_pct", "revenue_yoy_pct", "q_sales_yoy_pct")),
        "pat_yoy_pct": _num(("pat_yoy_pct", "profit_yoy_pct", "net_profit_yoy_pct", "q_profit_yoy_pct")),
        "opm_pct": _num(("opm_pct", "operating_margin_pct", "net_margin_pct")),
        "eps_yoy_pct": _num(("eps_yoy_pct", "q_eps_yoy_pct")),
    }


def classify_result_verdict(
    sales_yoy: Optional[float],
    pat_yoy: Optional[float],
    sentiment: str = "",
) -> Tuple[str, str]:
    """Return (verdict, basis) -> Strong | Mixed | Weak | Pending."""
    if sales_yoy is not None or pat_yoy is not None:
        if (sales_yoy is not None and sales_yoy >= 15.0) and (pat_yoy is not None and pat_yoy >= 20.0):
            return "Strong", "numbers"
        if (sales_yoy is not None and sales_yoy < 0.0) or (pat_yoy is not None and pat_yoy < -10.0):
            return "Weak", "numbers"
        return "Mixed", "numbers"

    s_low = str(sentiment or "").strip().lower()
    if s_low == "positive":
        return "Strong", "filing_sentiment"
    if s_low == "negative":
        return "Weak", "filing_sentiment"
    if s_low == "neutral":
        return "Mixed", "filing_sentiment"
    return "Pending", "awaiting_data"


def classify_pead_signal(
    verdict: str,
    chg_1d_pct: Optional[float],
    gap_pct: Optional[float],
    rvol: Optional[float],
) -> Optional[str]:
    """Classify Post-Earnings Announcement Drift (PEAD) setups.

    - PEAD Long  : Strong result + (Gap Up >= 3% or 1D >= +4%) + RVol >= 2.0x
    - PEAD Short : Weak result   + (Gap Dn <= -3% or 1D <= -4%) + RVol >= 2.0x
    """
    if rvol is None or float(rvol) < 2.0:
        return None
    if chg_1d_pct is None and gap_pct is None:
        return None
    if verdict == "Strong" and ((gap_pct is not None and gap_pct >= 3.0) or (chg_1d_pct is not None and chg_1d_pct >= 4.0)):
        return "PEAD Long"
    if verdict == "Weak" and ((gap_pct is not None and gap_pct <= -3.0) or (chg_1d_pct is not None and chg_1d_pct <= -4.0)):
        return "PEAD Short"
    return None


def _reaction_from_chart_json(chart_path: Path) -> Optional[Dict[str, Optional[float]]]:
    if not chart_path.exists():
        return None
    try:
        d = json.loads(chart_path.read_text(encoding="utf-8"))
        # Support docs/data/charts/<SYM>.json and docs/data/ipo_base/<SYM>.json
        bars: List[Any] = []
        if isinstance(d.get("timeframes"), dict):
            tf1d = d["timeframes"].get("1d") or {}
            bars = tf1d.get("bars") or tf1d.get("candles") or []
        elif isinstance(d.get("bars"), list):
            bars = d["bars"]
        if len(bars) < 2:
            return None
        def _ohlcv(b: Any) -> Optional[Tuple[str, float, float, float]]:
            if isinstance(b, list) and len(b) >= 6:
                return str(b[0])[:10], float(b[1]), float(b[4]), float(b[5] or 0)
            if isinstance(b, dict) and b.get("close") is not None:
                return str(b.get("date") or b.get("time") or "")[:10], float(b.get("open") or b["close"]), float(b["close"]), float(b.get("volume") or 0)
            return None
        parsed = [p for p in (_ohlcv(x) for x in bars) if p is not None]
        if len(parsed) < 2:
            return None
        asof, o_last, c_last, v_last = parsed[-1]
        _, _, c_prev, _ = parsed[-2]
        chg = round((c_last - c_prev) / c_prev * 100.0, 2) if c_prev > 0 else None
        gap = round((o_last - c_prev) / c_prev * 100.0, 2) if c_prev > 0 else None
        rvol = None
        if len(parsed) >= 6:
            prev_v = [p[3] for p in parsed[-21:-1] if p[3] >= 0]
            avg_v = sum(prev_v) / len(prev_v) if prev_v else 0.0
            if avg_v > 0:
                rvol = round(v_last / avg_v, 2)
        return {"close": round(c_last, 2), "chg_1d_pct": chg, "gap_pct": gap, "rvol": rvol, "asof": asof}
    except Exception:
        return None


def _compute_price_reaction(cache_dir: Path, sym: str) -> Dict[str, Optional[float]]:
    pq = cache_dir / f"{sym}_1d.parquet"
    if not pq.exists():
        for fallback in (DATA_DIR / "charts" / f"{sym}.json", DATA_DIR / "ipo_base" / f"{sym}.json"):
            fb = _reaction_from_chart_json(fallback)
            if fb is not None:
                return fb
        return {"close": None, "chg_1d_pct": None, "gap_pct": None, "rvol": None, "asof": None}
    try:
        df = pd.read_parquet(pq)
        if df is None or df.empty:
            return {"close": None, "chg_1d_pct": None, "gap_pct": None, "rvol": None, "asof": None}
        df = df.sort_index()
        col_map = {str(c).strip().lower(): c for c in df.columns}
        if not all(k in col_map for k in ("open", "close", "volume")):
            return {"close": None, "chg_1d_pct": None, "gap_pct": None, "rvol": None, "asof": None}
        closes = df[col_map["close"]].dropna().tolist()
        opens = df[col_map["open"]].dropna().tolist()
        vols = df[col_map["volume"]].dropna().tolist()
        if len(closes) < 2:
            return {"close": None, "chg_1d_pct": None, "gap_pct": None, "rvol": None, "asof": None}
        c_last = float(closes[-1])
        c_prev = float(closes[-2])
        o_last = float(opens[-1]) if opens else c_last
        chg = round((c_last - c_prev) / c_prev * 100.0, 2) if c_prev > 0 else None
        gap = round((o_last - c_prev) / c_prev * 100.0, 2) if c_prev > 0 else None
        rvol = None
        if len(vols) >= 6:
            prev_v = [float(x) for x in vols[-21:-1] if x is not None and float(x) >= 0]
            avg_v = sum(prev_v) / len(prev_v) if prev_v else 0.0
            if avg_v > 0:
                rvol = round(float(vols[-1]) / avg_v, 2)
        last_idx = df.index[-1]
        asof = pd.Timestamp(last_idx).strftime("%Y-%m-%d") if isinstance(last_idx, (pd.Timestamp, dt.datetime, dt.date)) else str(last_idx)[:10]
        return {"close": round(c_last, 2), "chg_1d_pct": chg, "gap_pct": gap, "rvol": rvol, "asof": asof}
    except Exception:
        return {"close": None, "chg_1d_pct": None, "gap_pct": None, "rvol": None, "asof": None}


def _collect_result_candidates(
    events_data: Dict[str, Any],
    news_data: Dict[str, Any],
    today: dt.date,
    lookback_days: int = 7,
) -> Dict[str, Dict[str, Any]]:
    """Collect unique symbols with result dates or result filings in [today-lookback_days .. today]."""
    cutoff = today - dt.timedelta(days=lookback_days)
    found: Dict[str, Dict[str, Any]] = {}

    # 1. From events.json (official results dates — supports both grouped and flat schemas)
    ev_items: List[Dict[str, Any]] = []
    if isinstance((events_data or {}).get("events"), list):
        ev_items.extend(events_data["events"])
    for grp in ((events_data or {}).get("groups") or []):
        if isinstance(grp, dict) and isinstance(grp.get("events"), list):
            ev_items.extend(grp["events"])
    for ev in ev_items:
        if not isinstance(ev, dict):
            continue
        if str(ev.get("type") or "").lower() != "results":
            continue
        sym = str(ev.get("symbol") or "").strip().upper()
        d_str = str(ev.get("date") or "")[:10]
        if not sym or not d_str:
            continue
        try:
            ed = dt.date.fromisoformat(d_str)
        except ValueError:
            continue
        if cutoff <= ed <= today:
            found[sym] = {
                "symbol": sym,
                "result_date": d_str,
                "filing_time_ist": None,
                "subject": str(ev.get("note") or "Financial results"),
                "summary": "",
                "sentiment": "",
                "pdf_url": None,
                "source": str(ev.get("source") or "events"),
            }

    # 2. From news_filings.json (richer: exact filing time, PDF link, AI/keyword sentiment)
    tabs = (news_data or {}).get("tabs") or {}
    all_items: List[Dict[str, Any]] = []
    if isinstance(tabs, dict):
        for v in tabs.values():
            if isinstance(v, list):
                all_items.extend(v)
    if isinstance((news_data or {}).get("items"), list):
        all_items.extend(news_data["items"])

    for it in all_items:
        if not isinstance(it, dict):
            continue
        sym = str(it.get("symbol") or "").strip().upper()
        subj = str(it.get("subject") or "")
        desc = str(it.get("description") or it.get("summary") or "")
        combined_txt = f"{subj} {desc}"
        if not sym or not RESULT_KW_RE.search(combined_txt):
            continue
        if NON_RESULT_RE.search(combined_txt):
            # Always skip newspaper/clarification/call-invite/schedule boilerplate
            if re.search(
                r"(newspaper\s+publication|clarification|conference\s+call|earnings\s+(?:conf(?:erence)?\s+)?call|con[\-\s]?call|investor\s+meet|analyst\s+meet|schedule\s+of|audio\s+recording|transcript|webinar)",
                combined_txt,
                re.I,
            ) or not re.search(
                r"(financial\s+result|quarterly\s+result|unaudited\s+result|audited\s+result)",
                combined_txt,
                re.I,
            ):
                continue
        t_iso = str(it.get("an_dt") or it.get("date") or "")
        t_raw = str(it.get("time_ist") or t_iso)
        d_str = (t_iso or t_raw)[:10]
        try:
            fd = dt.date.fromisoformat(d_str)
        except ValueError:
            try:
                fd = dt.datetime.strptime(t_raw[:11].strip(), "%d %b %Y").date()
                d_str = fd.isoformat()
            except ValueError:
                continue
        if not (cutoff <= fd <= today):
            continue
        prev = found.get(sym)
        if prev is None or d_str >= prev["result_date"]:
            ai_sum = str(it.get("ai_summary") or "").strip()
            raw_sum = ai_sum or str(it.get("summary") or "").strip() or desc.strip()
            found[sym] = {
                "symbol": sym,
                "result_date": d_str,
                "filing_time_ist": t_raw or None,
                "subject": subj.strip() or (prev["subject"] if prev else "Financial results"),
                "summary": raw_sum[:260],
                "summary_source": "ai" if ai_sum else ("filing" if raw_sum else ""),
                "sentiment": str(it.get("sentiment") or "").strip(),
                "pdf_url": it.get("url") or it.get("pdf_url") or it.get("link") or None,
                "source": "nse_filing",
            }
    return found


def _collect_upcoming_results(
    events_data: Dict[str, Any],
    fno_set: set[str],
    today: dt.date,
    days_ahead: int = 14,
) -> List[Dict[str, Any]]:
    """Collect scheduled upcoming results in (today .. today+days_ahead] from events.json."""
    end_dt = today + dt.timedelta(days=days_ahead)
    ev_items: List[Dict[str, Any]] = []
    if isinstance((events_data or {}).get("events"), list):
        ev_items.extend(events_data["events"])
    for grp in ((events_data or {}).get("groups") or []):
        if isinstance(grp, dict) and isinstance(grp.get("events"), list):
            ev_items.extend(grp["events"])
    seen: set[Tuple[str, str]] = set()
    out: List[Dict[str, Any]] = []
    for ev in ev_items:
        if not isinstance(ev, dict):
            continue
        if str(ev.get("type") or "").lower() != "results":
            continue
        sym = str(ev.get("symbol") or "").strip().upper()
        d_str = str(ev.get("date") or "")[:10]
        if not sym or not d_str or (sym, d_str) in seen:
            continue
        try:
            ed = dt.date.fromisoformat(d_str)
        except ValueError:
            continue
        if today < ed <= end_dt:
            seen.add((sym, d_str))
            out.append({
                "symbol": sym,
                "date": d_str,
                "days_left": (ed - today).days,
                "is_fno": bool(ev.get("is_fno") or sym in fno_set),
                "note": str(ev.get("note") or "Board meeting / financial results"),
            })
    out.sort(key=lambda r: (r["date"], 0 if r["is_fno"] else 1, r["symbol"]))
    return out


def _is_trusted_pdf_url(url: str) -> bool:
    try:
        p = urllib.parse.urlparse(str(url or "").strip())
        if p.scheme != "https":
            return False
        host = (p.hostname or "").lower()
        return any(host == h or host.endswith("." + h) for h in _TRUSTED_PDF_HOSTS)
    except Exception:
        return False


def extract_pdf_text(pdf_url: str, max_pages: int = 6, max_chars: int = 9000, timeout: int = 15) -> str:
    """Safely download and extract text from a trusted NSE/BSE result PDF."""
    if not _is_trusted_pdf_url(pdf_url):
        return ""
    try:
        from pypdf import PdfReader  # type: ignore
    except Exception:
        return ""
    try:
        req = urllib.request.Request(
            pdf_url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "application/pdf,*/*",
                "Referer": "https://www.nseindia.com/",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(12 * 1024 * 1024)  # cap at 12 MB
        reader = PdfReader(io.BytesIO(raw))
        chunks: List[str] = []
        total = 0
        for page in reader.pages[:max_pages]:
            txt = (page.extract_text() or "").strip()
            if not txt:
                continue
            chunks.append(txt)
            total += len(txt)
            if total >= max_chars:
                break
        return "\n".join(chunks)[:max_chars]
    except Exception:
        return ""


def _safe_opt_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        fv = float(val)
        return round(fv, 1) if math.isfinite(fv) else None
    except (TypeError, ValueError):
        return None


def analyze_result_pdf_with_gemini(
    symbol: str,
    pdf_text: str,
    api_key: Optional[str] = None,
    timeout: int = 25,
) -> Optional[Dict[str, Any]]:
    """Extract quarterly YoY numbers + concise 2-line summary from result PDF text via Gemini."""
    key = (api_key if api_key is not None else os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key or not pdf_text or len(pdf_text.strip()) < 80:
        return None
    prompt = (
        f"You are an Indian equity analyst. From the following NSE/BSE financial results filing text for {symbol}, "
        "extract ONLY numbers explicitly stated in the text. Return STRICT JSON with keys:\n"
        '{"quarter": "e.g. Q3 FY27 or null", "sales_yoy_pct": number|null, "pat_yoy_pct": number|null, '
        '"opm_pct": number|null, "eps_yoy_pct": number|null, "verdict": "Strong"|"Mixed"|"Weak"|null, '
        '"ai_summary": "max 2 short lines: beat/miss, key driver, guidance/outlook (<=220 chars)"}\n'
        "Rules: use consolidated numbers if available else standalone; do not fabricate numbers; use null if missing.\n\n"
        "<<<FILING_TEXT>>>\n"
        f"{pdf_text[:8500]}\n"
        "<<<END_FILING_TEXT>>>"
    )
    body = json.dumps({
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
    }).encode("utf-8")
    preferred = (os.environ.get("GEMINI_MODEL") or "").strip()
    models = [preferred] if preferred else []
    for m in _GEMINI_FALLBACK_MODELS:
        if m not in models:
            models.append(m)
    for model in models:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={urllib.parse.quote(key)}"
        try:
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(txt)
            if not isinstance(parsed, dict):
                continue
            verdict = str(parsed.get("verdict") or "").strip().title()
            if verdict not in ("Strong", "Mixed", "Weak"):
                verdict = ""
            return {
                "quarter": str(parsed.get("quarter") or "").strip() or None,
                "sales_yoy_pct": _safe_opt_float(parsed.get("sales_yoy_pct")),
                "pat_yoy_pct": _safe_opt_float(parsed.get("pat_yoy_pct")),
                "opm_pct": _safe_opt_float(parsed.get("opm_pct")),
                "eps_yoy_pct": _safe_opt_float(parsed.get("eps_yoy_pct")),
                "verdict": verdict or None,
                "ai_summary": str(parsed.get("ai_summary") or "").strip()[:240],
                "ai_model": model,
            }
        except Exception:
            continue
    return None


def export_results_today(
    events_path: Path = DEFAULT_EVENTS_PATH,
    news_path: Path = DEFAULT_NEWS_PATH,
    fund_dir: Path = DEFAULT_FUND_DIR,
    cache_dir: Path = DEFAULT_CACHE_DIR,
    fno_list_path: Path = DEFAULT_FNO_LIST,
    out_path: Path = DEFAULT_OUT_PATH,
    ai_cache_path: Path = DEFAULT_AI_CACHE_PATH,
    ref_date: Optional[dt.date] = None,
    lookback_days: int = 7,
    enable_ai: bool = True,
    ai_max_pdfs: int = 8,
    pdf_text_fn: Optional[Any] = None,
    ai_analyze_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    now_ist = dt.datetime.now(IST)
    today = ref_date or now_ist.date()
    today_str = today.isoformat()

    events_data = _load_json(events_path, {}) or {}
    news_data = _load_json(news_path, {}) or {}
    fno_set = _load_fno_set(fno_list_path)
    candidates = _collect_result_candidates(events_data, news_data, today, lookback_days=lookback_days)
    upcoming = _collect_upcoming_results(events_data, fno_set, today, days_ahead=14)
    ai_cache: Dict[str, Any] = _load_json(ai_cache_path, {}) or {}
    if not isinstance(ai_cache, dict):
        ai_cache = {}
    ai_cache_dirty = False
    ai_calls = 0
    has_ai_key = bool((os.environ.get("GEMINI_API_KEY") or "").strip()) or (ai_analyze_fn is not None)
    _get_pdf = pdf_text_fn or extract_pdf_text
    _analyze = ai_analyze_fn or analyze_result_pdf_with_gemini

    rows: List[Dict[str, Any]] = []
    for sym, info in candidates.items():
        fund = _load_json(fund_dir / f"{sym}.json", {}) or {}
        fm = _extract_fundamental_metrics(fund)
        summary_txt = info["summary"]
        summary_src = info.get("summary_source", "")
        sentiment_hint = info.get("sentiment", "")
        pdf_url = info.get("pdf_url")

        # Phase 2: enrich missing quarterly numbers + 2-line AI summary from result PDF (cached)
        need_ai = bool(
            enable_ai
            and has_ai_key
            and pdf_url
            and (fm["sales_yoy_pct"] is None or fm["pat_yoy_pct"] is None or summary_src != "ai")
        )
        if need_ai:
            ckey = f"{sym}|{info['result_date']}|{pdf_url}"
            cached_ai = ai_cache.get(ckey)
            if cached_ai is None and ai_calls < ai_max_pdfs:
                pdf_txt = _get_pdf(pdf_url)
                if pdf_txt:
                    ai_calls += 1
                    parsed_ai = _analyze(sym, pdf_txt)
                    if isinstance(parsed_ai, dict):
                        cached_ai = parsed_ai
                        ai_cache[ckey] = parsed_ai
                        ai_cache_dirty = True
            if isinstance(cached_ai, dict):
                if not fm["quarter"] and cached_ai.get("quarter"):
                    fm["quarter"] = cached_ai["quarter"]
                for mk in ("sales_yoy_pct", "pat_yoy_pct", "opm_pct", "eps_yoy_pct"):
                    if fm[mk] is None and cached_ai.get(mk) is not None:
                        fm[mk] = _safe_opt_float(cached_ai.get(mk))
                if cached_ai.get("ai_summary"):
                    summary_txt = str(cached_ai["ai_summary"])[:260]
                    summary_src = "ai"
                if not sentiment_hint and cached_ai.get("verdict"):
                    v_map = {"Strong": "Positive", "Weak": "Negative", "Mixed": "Neutral"}
                    sentiment_hint = v_map.get(str(cached_ai["verdict"]), "")

        verdict, verdict_basis = classify_result_verdict(fm["sales_yoy_pct"], fm["pat_yoy_pct"], sentiment_hint)
        rx = _compute_price_reaction(cache_dir, sym)
        big_reaction = bool(rx["chg_1d_pct"] is not None and abs(rx["chg_1d_pct"]) >= 4.0)
        pead_signal = classify_pead_signal(verdict, rx["chg_1d_pct"], rx["gap_pct"], rx["rvol"])
        is_today = info["result_date"] == today_str
        rows.append({
            "symbol": sym,
            "result_date": info["result_date"],
            "is_today": is_today,
            "filing_time_ist": info["filing_time_ist"],
            "is_fno": sym in fno_set,
            "verdict": verdict,
            "verdict_basis": verdict_basis,
            "pead_signal": pead_signal,
            "quarter": fm["quarter"],
            "sales_yoy_pct": fm["sales_yoy_pct"],
            "pat_yoy_pct": fm["pat_yoy_pct"],
            "opm_pct": fm["opm_pct"],
            "eps_yoy_pct": fm["eps_yoy_pct"],
            "close": rx["close"],
            "chg_1d_pct": rx["chg_1d_pct"],
            "gap_pct": rx["gap_pct"],
            "rvol": rx["rvol"],
            "big_reaction": big_reaction,
            "subject": info["subject"],
            "summary": summary_txt,
            "summary_source": summary_src,
            "pdf_url": pdf_url,
            "source": info["source"],
        })

    if ai_cache_dirty:
        ai_cache_path.parent.mkdir(parents=True, exist_ok=True)
        ai_cache_path.write_text(json.dumps(ai_cache, separators=(",", ":")), encoding="utf-8")

    verdict_order = {"Strong": 0, "Weak": 1, "Mixed": 2, "Pending": 3}
    rows.sort(key=lambda r: (
        0 if r.get("pead_signal") else 1,
        0 if r["is_today"] else 1,
        0 if r["is_fno"] else 1,
        verdict_order.get(r["verdict"], 4),
        -(abs(r["chg_1d_pct"]) if r["chg_1d_pct"] is not None else 0.0),
        r["symbol"],
    ))

    counts = {
        "total": len(rows),
        "today": sum(1 for r in rows if r["is_today"]),
        "Strong": sum(1 for r in rows if r["verdict"] == "Strong"),
        "Mixed": sum(1 for r in rows if r["verdict"] == "Mixed"),
        "Weak": sum(1 for r in rows if r["verdict"] == "Weak"),
        "Pending": sum(1 for r in rows if r["verdict"] == "Pending"),
        "fno": sum(1 for r in rows if r["is_fno"]),
        "big_reaction": sum(1 for r in rows if r["big_reaction"]),
        "pead_long": sum(1 for r in rows if r.get("pead_signal") == "PEAD Long"),
        "pead_short": sum(1 for r in rows if r.get("pead_signal") == "PEAD Short"),
        "upcoming": len(upcoming),
        "upcoming_fno": sum(1 for u in upcoming if u["is_fno"]),
    }

    payload = {
        "generated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "asof_date": today_str,
        "lookback_days": lookback_days,
        "counts": counts,
        "rows": rows,
        "upcoming": upcoming,
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


def _alert_key(r: Dict[str, Any]) -> str:
    return f"{r['symbol']}|{r['result_date']}|{r['verdict']}"


def send_results_today_telegram_alerts(
    payload: Dict[str, Any],
    state_path: Path = DEFAULT_ALERT_STATE_PATH,
    status_path: Path = DEFAULT_TELEGRAM_STATUS_PATH,
    send_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    """Send deduplicated Telegram alerts for notable today's results (F&O / Big reaction / Strong / Weak)."""
    seen: set[str] = set()
    if state_path.exists():
        try:
            seen = set(str(k) for k in (json.loads(state_path.read_text(encoding="utf-8")).get("sent_keys") or []))
        except Exception:
            seen = set()

    notable = [
        r for r in (payload.get("rows") or [])
        if r.get("is_today")
        and (r.get("is_fno") or r.get("big_reaction") or r.get("verdict") in ("Strong", "Weak"))
        and _alert_key(r) not in seen
    ]
    if not notable:
        return {"sent": False, "new_count": 0, "message": ""}

    div = "━━━━━━━━━━━━━━━━"
    lines = ["🧾 <b>Today's Results &amp; Reaction</b>"]
    if payload.get("generated_at_ist"):
        lines.append(f"📅 <i>{html.escape(str(payload['generated_at_ist']))}</i>")
    lines.append(div)

    for r in notable[:12]:
        v = r["verdict"]
        icon = "🟢" if v == "Strong" else ("🔴" if v == "Weak" else ("🟡" if v == "Mixed" else "⚪"))
        sym = html.escape(r["symbol"])
        parts = [v]
        if r.get("is_fno"):
            parts.append("F&O")
        if r.get("sales_yoy_pct") is not None:
            parts.append(f"Sales {r['sales_yoy_pct']:+.1f}%")
        if r.get("pat_yoy_pct") is not None:
            parts.append(f"PAT {r['pat_yoy_pct']:+.1f}%")
        if r.get("chg_1d_pct") is not None:
            parts.append(f"1D {r['chg_1d_pct']:+.1f}%")
        if r.get("rvol") is not None:
            parts.append(f"RVol {r['rvol']:.1f}x")
        lines.append(f"{icon} <b>{sym}</b> · {html.escape(' · '.join(parts))}")

    lines.append(f"\n{div}")
    lines.append(f'🌐 <a href="{RESULTS_SITE_URL}"><b>Open Results Tracker →</b></a>')
    lines.append("⚠️ <i>Educational only — not investment advice, not SEBI-registered.</i>")
    msg = "\n".join(lines)

    if send_fn is None:
        from telegram_status import send_telegram_with_status
        ok = bool(send_telegram_with_status(msg, kind="results_today", status_path=status_path, parse_mode="HTML"))
    else:
        ok = bool(send_fn(msg))

    if ok:
        merged = sorted(seen | {_alert_key(r) for r in notable})[-500:]
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(json.dumps({"updated_at_ist": payload.get("generated_at_ist"), "sent_keys": merged}, indent=2), encoding="utf-8")
    return {"sent": ok, "new_count": len(notable), "message": msg}


def main() -> None:
    parser = argparse.ArgumentParser(description="Export Today's Results & Market Reaction JSON.")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--send-alerts", action="store_true")
    parser.add_argument("--alert-state", type=Path, default=DEFAULT_ALERT_STATE_PATH)
    args = parser.parse_args()

    res = export_results_today(out_path=args.out)
    print(f"Exported Results Today: counts={res['counts']}")
    if args.send_alerts:
        ar = send_results_today_telegram_alerts(res, state_path=args.alert_state)
        print(f"Telegram alerts: sent={ar['sent']} new_count={ar['new_count']}")


if __name__ == "__main__":
    main()
