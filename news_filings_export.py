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
import json
import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import requests

from providers import IST

log = logging.getLogger("news_filings")

DEFAULT_CONFIG_PATH = Path("news_config.json")
DEFAULT_OUT_PATH = Path("docs/data/news_filings.json")
DEFAULT_SECTOR_DIR = Path("docs/data/sector")
DEFAULT_IPO_LIST_PATH = Path("docs/data/lists/young_ipo_symbols.txt")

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
    payload = {
        "asof": today_d.isoformat(),
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "lookback_days": days,
        "source": "NSE Corporate Announcements",
        "disclaimer": cfg.get("disclaimer"),
        **processed,
    }
    _atomic_write_json(args.out, payload)
    print(f"Saved {args.out}: raw={len(raw_items)} counts={payload['counts']}")


if __name__ == "__main__":
    main()
