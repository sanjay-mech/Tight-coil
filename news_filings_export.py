#!/usr/bin/env python3
"""
Stage 4: NSE Corporate Filings News exporter for TradeMatrix (?view=news).

Fetches official NSE corporate announcements for the last 10 days, deduplicates,
tags sentiment automatically using news_config.json keywords (Positive / Negative /
Neutral — mixed hits stay Neutral), groups into IPOs / Swing setups / Weekly setups,
and writes docs/data/news_filings.json.

If NSE blocks or fails the request, preserves the last good news_filings.json.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import requests

from providers import IST

log = logging.getLogger("news_filings")

DEFAULT_CONFIG_PATH = Path("news_config.json")
DEFAULT_OUT_PATH = Path("docs/data/news_filings.json")
DEFAULT_SECTOR_DIR = Path("docs/data/sector")
DEFAULT_IPO_LIST_PATH = Path("docs/data/lists/young_ipo_symbols.txt")
DEFAULT_AI_CACHE_PATH = Path("cache/news_ai_cache.json")

_GEMINI_FALLBACK_MODELS: Tuple[str, ...] = ("gemini-3.5-flash-lite", "gemini-flash-latest")
_ALLOWED_SENTIMENTS: Tuple[str, ...] = ("Positive", "Negative", "Neutral")
_ALLOWED_CATEGORIES: Tuple[str, ...] = (
    "Order Win",
    "Acquisition",
    "Management",
    "Regulatory",
    "Earnings",
    "Expansion",
    "General",
)
_GEMINI_MAX_CONSEC_FAILS = 3

NSE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/",
}


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "lookback_days": 10,
        "max_per_tab": 150,
        "nse_announcements_url": "https://www.nseindia.com/api/corporate-announcements",
        "positive_keywords": ["order win", "acquisition of", "rating upgrade"],
        "negative_keywords": ["downgrade", "resignation of auditor", "penalty imposed", "default"],
        "disclaimer": "Tags are automatic based on filing keywords — please read the original filing first. Education only, not investment advice, not SEBI-registered.",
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


def classify_sentiment(subject: str, description: str, cfg: Dict[str, Any]) -> Tuple[str, Optional[str]]:
    """
    Keyword-only sentiment classification:
      - Positive: positive hit and no negative hit
      - Negative: negative hit and no positive hit
      - Neutral: unclear, neither, or mixed hits
    """
    blob = re.sub(r"\s+", " ", f"{subject or ''} {description or ''}").lower()
    pos_hit = next((kw for kw in (cfg.get("positive_keywords") or []) if kw.lower() in blob), None)
    neg_hit = next((kw for kw in (cfg.get("negative_keywords") or []) if kw.lower() in blob), None)
    if pos_hit and not neg_hit:
        return "Positive", pos_hit.strip()
    if neg_hit and not pos_hit:
        return "Negative", neg_hit.strip()
    return "Neutral", None


def _parse_an_dt(raw: Any) -> Optional[dt.datetime]:
    s = str(raw or "").strip()
    if not s:
        return None
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return dt.datetime.strptime(s[:19], fmt)
        except ValueError:
            continue
    return None


def _trim_text(text: str, max_len: int = 220) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 1].rstrip() + "…"


def _news_cache_key(card: Dict[str, Any]) -> str:
    sym = str(card.get("symbol") or "").strip().upper()
    day = str(card.get("an_dt") or "")[:10]
    subj = re.sub(r"\s+", " ", str(card.get("subject") or "")).strip().lower()
    desc = re.sub(r"\s+", " ", str(card.get("description") or "")).strip().lower()[:160]
    raw = f"{sym}|{day}|{subj}|{desc}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _load_ai_cache(path: Path) -> Dict[str, Dict[str, Any]]:
    data = _read_json(path, {})
    return data if isinstance(data, dict) else {}


def _save_ai_cache(path: Path, cache: Dict[str, Dict[str, Any]]) -> None:
    try:
        # Cap cache size so it stays compact across runs
        if len(cache) > 5000:
            items = list(cache.items())[-5000:]
            cache = dict(items)
        _atomic_write_json(path, cache)
    except Exception as exc:
        log.warning("Could not save news AI cache %s (%s)", path, type(exc).__name__)


def _apply_ai_entry(card: Dict[str, Any], entry: Dict[str, Any]) -> None:
    sent = str(entry.get("sentiment") or "").strip()
    if sent in _ALLOWED_SENTIMENTS:
        card["sentiment"] = sent
    cat = str(entry.get("ai_category") or "").strip()
    if cat in _ALLOWED_CATEGORIES:
        card["ai_category"] = cat
    summ = _trim_text(str(entry.get("ai_summary") or ""), 160)
    if summ:
        card["ai_summary"] = summ
    src = str(entry.get("ai_source") or "").strip()
    if src:
        card["ai_source"] = src


def analyze_news_batch_with_gemini(
    cards: List[Dict[str, Any]],
    api_key: Optional[str] = None,
    model: Optional[str] = None,
    batch_size: int = 30,
    timeout: int = 15,
    cache_path: Path = DEFAULT_AI_CACHE_PATH,
) -> Dict[str, int]:
    """
    Optionally enrich filing cards in batches using Gemini.
    - Hash-caches analyzed filings in `cache_path`.
    - Falls back silently to existing keyword sentiment if GEMINI_API_KEY is missing
      or Gemini returns 429/503/timeout.
    - Never logs secret values or invents facts.
    """
    stats = {"total": 0, "cache_hits": 0, "api_analyzed": 0, "api_batches": 0, "errors": 0}
    if not cards:
        return stats

    cache = _load_ai_cache(cache_path)
    by_key: Dict[str, List[Dict[str, Any]]] = {}
    for c in cards:
        if not isinstance(c, dict):
            continue
        k = _news_cache_key(c)
        by_key.setdefault(k, []).append(c)

    stats["total"] = len(by_key)
    uncached: List[Tuple[str, Dict[str, Any]]] = []
    for k, group in by_key.items():
        hit = cache.get(k)
        if isinstance(hit, dict) and hit.get("ai_summary"):
            for c in group:
                _apply_ai_entry(c, hit)
            stats["cache_hits"] += 1
        else:
            uncached.append((k, group[0]))

    key = (api_key if api_key is not None else os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key or not uncached:
        return stats

    preferred = (model or os.environ.get("GEMINI_MODEL") or "").strip()
    candidates: List[str] = []
    if preferred:
        candidates.append(preferred)
    for m in _GEMINI_FALLBACK_MODELS:
        if m not in candidates:
            candidates.append(m)

    active_model: Optional[str] = None
    consec_fails = 0
    cache_dirty = False
    bs = max(1, int(batch_size or 30))

    for start_idx in range(0, len(uncached), bs):
        if consec_fails >= _GEMINI_MAX_CONSEC_FAILS:
            log.warning("News Gemini circuit breaker tripped after %d failures; using keyword fallback", consec_fails)
            break
        chunk = uncached[start_idx : start_idx + bs]
        items_payload = []
        for idx, (_k, sample) in enumerate(chunk):
            items_payload.append({
                "id": idx,
                "symbol": sample.get("symbol") or "",
                "subject": _trim_text(str(sample.get("subject") or ""), 140),
                "description": _trim_text(str(sample.get("description") or ""), 200),
            })

        prompt = (
            "Classify these official NSE corporate filings for Indian equity traders. "
            "Use ONLY facts present in each item's subject and description. Do NOT invent numbers or events.\n"
            "Return strict JSON array with one object per input item:\n"
            '[{"id": 0, "sentiment": "Positive"|"Negative"|"Neutral", '
            '"category": "Order Win"|"Acquisition"|"Management"|"Regulatory"|"Earnings"|"Expansion"|"General", '
            '"summary": "crisp 1-line plain-English takeaway (max 140 chars)"}]\n\n'
            f"FILINGS:\n{json.dumps(items_payload, ensure_ascii=False)}"
        )
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
            },
        }

        try_models = [active_model] if active_model else candidates
        parsed_list: Optional[List[Dict[str, Any]]] = None
        used_model: Optional[str] = None
        last_status: Any = "ERR"

        for cand_model in try_models:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{cand_model}:generateContent"
            r = None
            try:
                for attempt in range(2):
                    r = requests.post(
                        url,
                        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                        json=body,
                        timeout=timeout,
                    )
                    if r.status_code not in (429, 503) or attempt == 1:
                        break
                    time.sleep(1.5)
            except Exception as exc:
                last_status = type(exc).__name__
                continue

            if r is None:
                continue
            if r.status_code == 404:
                last_status = 404
                continue
            if r.status_code != 200:
                last_status = r.status_code
                break

            try:
                data = r.json()
                raw_txt = data["candidates"][0]["content"]["parts"][0]["text"]
                parsed = json.loads(raw_txt)
                if isinstance(parsed, list):
                    parsed_list = parsed
                    used_model = cand_model
                    active_model = cand_model
                    break
            except Exception as exc:
                last_status = type(exc).__name__
                break

        if not parsed_list or not used_model:
            consec_fails += 1
            stats["errors"] += 1
            log.warning("News Gemini batch %d skipped (%s); using keyword fallback", start_idx // bs + 1, last_status)
            continue

        consec_fails = 0
        stats["api_batches"] += 1
        for obj in parsed_list:
            if not isinstance(obj, dict):
                continue
            try:
                idx = int(obj.get("id"))
            except (TypeError, ValueError):
                continue
            if not (0 <= idx < len(chunk)):
                continue
            sent = str(obj.get("sentiment") or "").strip()
            cat = str(obj.get("category") or "General").strip()
            summ = _trim_text(str(obj.get("summary") or ""), 160)
            if sent not in _ALLOWED_SENTIMENTS:
                sent = str(chunk[idx][1].get("sentiment") or "Neutral")
            if cat not in _ALLOWED_CATEGORIES:
                cat = "General"
            if not summ:
                continue
            k = chunk[idx][0]
            entry = {
                "sentiment": sent,
                "ai_category": cat,
                "ai_summary": summ,
                "ai_source": f"gemini:{used_model}",
            }
            cache[k] = entry
            cache_dirty = True
            for c in by_key[k]:
                _apply_ai_entry(c, entry)
            stats["api_analyzed"] += 1

    if cache_dirty:
        _save_ai_cache(cache_path, cache)
    return stats


def fetch_nse_announcements(cfg: Dict[str, Any], today: dt.date, timeout: int = 20) -> List[Dict[str, Any]]:
    days = int(cfg.get("lookback_days", 10))
    start = today - dt.timedelta(days=days)
    base_url = str(cfg.get("nse_announcements_url") or "https://www.nseindia.com/api/corporate-announcements")
    url = f"{base_url}?index=equities&from_date={start:%d-%m-%Y}&to_date={today:%d-%m-%Y}"

    s = requests.Session()
    s.headers.update(NSE_HEADERS)
    r = s.get(url, timeout=timeout)
    r.raise_for_status()
    data = r.json()
    if not isinstance(data, list):
        raise ValueError("Unexpected NSE announcements response format")
    return data


def process_filings(
    raw_items: List[Dict[str, Any]],
    ipo_syms: Set[str],
    swing_syms: Set[str],
    weekly_syms: Set[str],
    cfg: Dict[str, Any],
    sector_map: Optional[Dict[str, Any]] = None,
    rs_map: Optional[Dict[str, Any]] = None,
    bands_map: Optional[Dict[str, Any]] = None,
    top7_inds: Optional[Set[str]] = None,
    cutoff_date: Optional[dt.date] = None,
) -> Dict[str, Any]:
    """Filter, deduplicate, sentiment-tag, sort newest-first, and split into 3 tabs."""
    sector_map = sector_map or {}
    rs_map = rs_map or {}
    bands_map = bands_map or {}
    top7_inds = top7_inds or set()
    max_per_tab = int(cfg.get("max_per_tab", 150))

    seen_keys: Set[str] = set()
    tabs: Dict[str, List[Dict[str, Any]]] = {"ipos": [], "swing": [], "weekly": []}

    for it in raw_items:
        if not isinstance(it, dict):
            continue
        sym = str(it.get("symbol") or "").strip().upper()
        if not sym:
            continue
        in_ipo = sym in ipo_syms
        in_swing = sym in swing_syms
        in_weekly = sym in weekly_syms
        if not (in_ipo or in_swing or in_weekly):
            continue

        an_raw = str(it.get("an_dt") or it.get("sort_date") or "").strip()
        an_dt = _parse_an_dt(an_raw)
        if cutoff_date and an_dt and an_dt.date() < cutoff_date:
            continue

        subj = str(it.get("desc") or "").strip()
        desc = str(it.get("attchmntText") or "").strip()
        url = str(it.get("attchmntFile") or "").strip()
        if url and not url.startswith("http"):
            url = ""

        seq_id = str(it.get("seq_id") or "").strip()
        dedup_key = f"seq:{seq_id}" if seq_id else f"{sym}|{an_raw[:16]}|{subj.lower()[:60]}|{url}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)

        sent, hit_kw = classify_sentiment(subj, desc, cfg)
        sm = sector_map.get(sym) or {}
        ind = str(sm.get("industry") or "").strip()
        if ind == "Other":
            ind = ""
        rs_val = (rs_map.get(sym) or {}).get("rs")
        rs_int = int(rs_val) if rs_val is not None and str(rs_val).strip() != "" else None
        band_val = bands_map.get(sym)
        band_int = int(band_val) if band_val is not None and str(band_val).strip() != "" else None

        card = {
            "symbol": sym,
            "an_dt": an_dt.strftime("%Y-%m-%d %H:%M:%S") if an_dt else an_raw,
            "time_ist": an_dt.strftime("%d %b %Y, %I:%M %p IST") if an_dt else an_raw,
            "subject": subj or "NSE Filing",
            "description": _trim_text(desc, 220),
            "url": url or None,
            "sentiment": sent,
            "matched_keyword": hit_kw,
            "industry": ind or None,
            "rs": rs_int,
            "circuit_band": band_int,
            "momentum_group": bool(ind and ind.lower() in top7_inds),
        }
        if in_ipo:
            tabs["ipos"].append(card)
        if in_swing:
            tabs["swing"].append(card)
        if in_weekly:
            tabs["weekly"].append(card)

    for k in tabs:
        # Sort Positive & Negative filings to the top (newest first within each tier), then Neutral newest first
        tabs[k].sort(key=lambda c: (0 if c.get("sentiment") in ("Positive", "Negative") else 1, -int(_parse_an_dt(c.get("an_dt")).timestamp()) if _parse_an_dt(c.get("an_dt")) else 0))
        tabs[k] = tabs[k][:max_per_tab]

    def _counts(items: List[Dict[str, Any]]) -> Dict[str, int]:
        return {
            "all": len(items),
            "positive": sum(1 for x in items if x["sentiment"] == "Positive"),
            "negative": sum(1 for x in items if x["sentiment"] == "Negative"),
            "neutral": sum(1 for x in items if x["sentiment"] == "Neutral"),
        }

    return {
        "tabs": tabs,
        "counts": {k: _counts(v) for k, v in tabs.items()},
    }


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser(description="Build Stage 4 NSE corporate filings JSON.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    args = parser.parse_args()

    cfg = load_config(args.config)
    now_ist = dt.datetime.now(IST)
    today_d = now_ist.date()
    days = int(cfg.get("lookback_days", 10))
    cutoff = today_d - dt.timedelta(days=days)

    try:
        raw_items = fetch_nse_announcements(cfg, today_d)
    except Exception as exc:
        log.warning("NSE announcements fetch failed (%s); keeping last good %s", exc, args.out)
        return

    ipo_syms: Set[str] = set()
    if DEFAULT_IPO_LIST_PATH.exists():
        for ln in DEFAULT_IPO_LIST_PATH.read_text(encoding="utf-8").splitlines():
            s = ln.strip().upper()
            if s and not s.startswith("#"):
                ipo_syms.add(s)
    # Also include symbols from ipo_lists.json so <1Y IPO coverage matches Stage 1
    ipo_lists_data = _read_json(Path("docs/data/ipo_lists.json"), {}) or {}
    for bucket in ("avoid", "ready", "watch"):
        for r in (ipo_lists_data.get("lists") or {}).get(bucket) or []:
            if r.get("symbol"):
                ipo_syms.add(str(r["symbol"]).upper())

    sd = _read_json(DEFAULT_SECTOR_DIR / "setups-daily.json", {}) or {}
    sw = _read_json(DEFAULT_SECTOR_DIR / "setups-weekly.json", {}) or {}
    swing_syms = {str(s).upper() for s in (sd.get("by_symbol") or {}).keys()}
    weekly_syms = {str(s).upper() for s in (sw.get("by_symbol") or {}).keys()}

    smap = (_read_json(DEFAULT_SECTOR_DIR / "sector_map.json", {}) or {}).get("symbols") or {}
    rs_map = (_read_json(DEFAULT_SECTOR_DIR / "rs.json", {}) or {}).get("stocks") or {}
    bands_map = (_read_json(DEFAULT_SECTOR_DIR / "price_bands.json", {}) or {}).get("bands") or {}
    sectors_data = _read_json(DEFAULT_SECTOR_DIR / "sectors.json", {}) or {}
    top7_inds = {
        str(x.get("sector") or "").strip().lower()
        for x in (sectors_data.get("top_sectors") or [])[:7]
        if x.get("sector")
    }

    processed = process_filings(
        raw_items=raw_items,
        ipo_syms=ipo_syms,
        swing_syms=swing_syms,
        weekly_syms=weekly_syms,
        cfg=cfg,
        sector_map=smap,
        rs_map=rs_map,
        bands_map=bands_map,
        top7_inds=top7_inds,
        cutoff_date=cutoff,
    )

    all_cards: List[Dict[str, Any]] = []
    for t_cards in (processed.get("tabs") or {}).values():
        all_cards.extend(t_cards)
    ai_stats = analyze_news_batch_with_gemini(all_cards)
    if ai_stats.get("cache_hits") or ai_stats.get("api_analyzed"):
        for k, t_cards in (processed.get("tabs") or {}).items():
            t_cards.sort(
                key=lambda c: (
                    0 if c.get("sentiment") in ("Positive", "Negative") else 1,
                    -int(_parse_an_dt(c.get("an_dt")).timestamp()) if _parse_an_dt(c.get("an_dt")) else 0,
                )
            )
            processed["counts"][k] = {
                "all": len(t_cards),
                "positive": sum(1 for x in t_cards if x["sentiment"] == "Positive"),
                "negative": sum(1 for x in t_cards if x["sentiment"] == "Negative"),
                "neutral": sum(1 for x in t_cards if x["sentiment"] == "Neutral"),
            }

    payload = {
        "asof": today_d.isoformat(),
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "lookback_days": days,
        "source": "NSE Corporate Announcements",
        "disclaimer": cfg.get("disclaimer"),
        "ai_stats": ai_stats,
        **processed,
    }
    _atomic_write_json(args.out, payload)
    print(f"Saved {args.out}: raw={len(raw_items)} counts={payload['counts']} ai={ai_stats}")


if __name__ == "__main__":
    main()
