"""Feature 3: Build-time Market Banner (Strong / Mixed / Weak) from real EMA 50 & EMA 200 breadth.

Reuses existing market_momentum.json (MM score & zone) and read.json (asof & verdict).
Never guesses missing data. Thresholds live in market_banner_config.json.
"""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any, Dict, Optional
from zoneinfo import ZoneInfo

import pandas as pd

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_CONFIG_PATH = Path("market_banner_config.json")


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "strong_ema50_min_pct": 60.0,
        "strong_ema200_min_pct": 55.0,
        "weak_ema50_max_pct": 40.0,
        "weak_ema200_max_pct": 45.0,
        "min_bars_ema50": 50,
        "min_bars_ema200": 200,
        "cache_dir": "cache/yfinance",
        "momentum_path": "docs/data/sector/market_momentum.json",
        "read_path": "docs/data/sector/read.json",
        "out_path": "docs/data/market_banner.json",
    }
    p = Path(path)
    if p.exists():
        try:
            loaded = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def classify_regime(
    pct_above_ema50: Optional[float],
    pct_above_ema200: Optional[float],
    cfg: Dict[str, Any],
) -> str:
    """Return 'Strong', 'Mixed', 'Weak', or 'Unknown' from EMA50 & EMA200 breadth."""
    if pct_above_ema50 is None and pct_above_ema200 is None:
        return "Unknown"
    s50 = float(cfg.get("strong_ema50_min_pct", 60.0))
    s200 = float(cfg.get("strong_ema200_min_pct", 55.0))
    w50 = float(cfg.get("weak_ema50_max_pct", 40.0))
    w200 = float(cfg.get("weak_ema200_max_pct", 45.0))

    if pct_above_ema50 is not None and pct_above_ema200 is not None:
        if pct_above_ema50 >= s50 and pct_above_ema200 >= s200:
            return "Strong"
        if pct_above_ema50 <= w50 or pct_above_ema200 <= w200:
            return "Weak"
        return "Mixed"

    if pct_above_ema50 is not None:
        return "Strong" if pct_above_ema50 >= s50 else ("Weak" if pct_above_ema50 <= w50 else "Mixed")
    return "Strong" if pct_above_ema200 >= s200 else ("Weak" if pct_above_ema200 <= w200 else "Mixed")


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    if not path.exists():
        return None
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except Exception:
        return None


def _extract_close_series(df: pd.DataFrame) -> Optional[pd.Series]:
    if df is None or df.empty:
        return None
    cols = {str(c).lower(): c for c in df.columns}
    col = cols.get("close") or cols.get("adj close")
    if col is None:
        return None
    s = pd.to_numeric(df[col], errors="coerce").dropna()
    return s if len(s) > 0 else None


def build_market_banner(config_path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    cfg = load_config(config_path)
    cache_dir = Path(cfg["cache_dir"])
    min50 = int(cfg.get("min_bars_ema50", 50))
    min200 = int(cfg.get("min_bars_ema200", 200))

    above50 = 0
    total50 = 0
    above200 = 0
    total200 = 0
    max_date = ""
    skipped_stale = 0
    cached_series: List[tuple[str, pd.Series]] = []

    if cache_dir.exists():
        for pq in sorted(cache_dir.glob("*_1d.parquet")):
            try:
                df = pd.read_parquet(pq)
                closes = _extract_close_series(df)
                if closes is None:
                    continue
                d_str = str(df.index[-1])[:10] if isinstance(df.index, pd.DatetimeIndex) and len(df.index) else ""
                if d_str > max_date:
                    max_date = d_str
                cached_series.append((d_str, closes))
            except Exception:
                continue

    # M-52: Only aggregate symbols aligned to the latest common session date
    for d_str, closes in cached_series:
        if max_date and d_str and d_str != max_date:
            skipped_stale += 1
            continue
        last_c = float(closes.iloc[-1])
        if len(closes) >= min50:
            ema50 = float(closes.ewm(span=50, adjust=False).mean().iloc[-1])
            total50 += 1
            if last_c > ema50:
                above50 += 1
        if len(closes) >= min200:
            ema200 = float(closes.ewm(span=200, adjust=False).mean().iloc[-1])
            total200 += 1
            if last_c > ema200:
                above200 += 1

    pct50 = round(above50 / total50 * 100.0, 1) if total50 > 0 else None
    pct200 = round(above200 / total200 * 100.0, 1) if total200 > 0 else None
    regime = classify_regime(pct50, pct200, cfg)

    mm = _read_json(Path(cfg["momentum_path"])) or {}
    rd = _read_json(Path(cfg["read_path"])) or {}

    now_ist = dt.datetime.now(IST)
    payload = {
        "regime": regime,
        "asof": max_date or mm.get("asof") or rd.get("asof") or now_ist.strftime("%Y-%m-%d"),
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "pct_above_ema50": pct50,
        "above_ema50_count": above50,
        "total_ema50": total50,
        "pct_above_ema200": pct200,
        "above_ema200_count": above200,
        "total_ema200": total200,
        "mm_today": mm.get("mm_today"),
        "mm_zone": mm.get("zone"),
        "mm_asof": mm.get("asof"),
        "read_p50_dma": (rd.get("today") or {}).get("p50"),
        "read_verdict": rd.get("verdict"),
        "thresholds": {
            "strong_ema50_min_pct": cfg.get("strong_ema50_min_pct"),
            "strong_ema200_min_pct": cfg.get("strong_ema200_min_pct"),
            "weak_ema50_max_pct": cfg.get("weak_ema50_max_pct"),
            "weak_ema200_max_pct": cfg.get("weak_ema200_max_pct"),
        },
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
    }

    out_path = Path(cfg["out_path"])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out_path)
    return payload


def main() -> None:
    res = build_market_banner()
    print(
        f"Market Banner: {res['regime']} | EMA50={res['pct_above_ema50']}% "
        f"({res['above_ema50_count']}/{res['total_ema50']}) | "
        f"EMA200={res['pct_above_ema200']}% ({res['above_ema200_count']}/{res['total_ema200']}) | "
        f"MM={res['mm_today']} ({res['mm_zone']}) | asof={res['asof']}"
    )


if __name__ == "__main__":
    main()
