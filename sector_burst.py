"""Intraday Sector Burst / Group Movers detector for TradeMatrix.

Reads already-fetched 1D candles from cache/yfinance/*_1d.parquet
(falling back to docs/data/charts/*.json when parquet cache is absent),
groups symbols by industry from docs/data/sector/sector_map.json, and
flags industries where >= 3 stocks are up >= +2.0% on the latest bar.

Writes docs/data/sector_burst.json (compact, zero extra network calls).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
EXCLUDED_INDUSTRIES = {"", "other", "unclassified", "unknown", "n/a", "-"}


def _load_holiday_dates(holidays_path: Optional[Path] = Path("nse_holidays.json")) -> set[str]:
    if not holidays_path or not Path(holidays_path).exists():
        return set()
    try:
        data = json.loads(Path(holidays_path).read_text(encoding="utf-8"))
        if isinstance(data, list):
            return {str(x)[:10] for x in data if x}
        if isinstance(data, dict):
            out: set[str] = set()
            for v in data.values():
                if isinstance(v, list):
                    out.update(str(x)[:10] for x in v if x)
                elif isinstance(v, dict):
                    out.update(str(k)[:10] for k in v.keys())
            return out
    except Exception:
        return set()
    return set()


def is_market_hours_ist(
    now_dt: Optional[dt.datetime] = None,
    holidays_path: Optional[Path] = Path("nse_holidays.json"),
) -> bool:
    cur = now_dt or dt.datetime.now(IST)
    if cur.weekday() >= 5:
        return False
    if cur.strftime("%Y-%m-%d") in _load_holiday_dates(holidays_path):
        return False
    mins = cur.hour * 60 + cur.minute
    return (9 * 60 + 15) <= mins <= (15 * 60 + 30)


def compute_sector_bursts(
    movers: List[Dict[str, Any]],
    sector_symbols: Dict[str, Dict[str, Any]],
    min_up_count: int = 3,
    min_pct_chg: float = 2.0,
    max_bursts: int = 12,
    max_leaders: int = 6,
) -> List[Dict[str, Any]]:
    """Aggregate per-symbol latest % changes by industry and return burst groups."""
    groups: Dict[str, Dict[str, Any]] = {}
    seen_syms = set()
    for m in movers:
        sym = str(m.get("symbol") or "").strip().upper()
        pct = m.get("pct_chg")
        close = m.get("close")
        if not sym or sym in seen_syms or pct is None or close is None:
            continue
        try:
            pct_raw = float(pct)
            close_raw = float(close)
        except (TypeError, ValueError):
            continue
        seen_syms.add(sym)
        meta = sector_symbols.get(sym) or {}
        industry = str(meta.get("industry") or "").strip()
        ind_key = industry.lower()
        parent = str(meta.get("sector") or "").strip()
        if ind_key in EXCLUDED_INDUSTRIES:
            continue
        # M-60: Group case-insensitively so casing variants never split one industry
        g = groups.get(ind_key)
        if g is None:
            g = {"industry": industry, "parent_sector": parent, "rows": []}
            groups[ind_key] = g
        g["rows"].append({
            "symbol": sym,
            "close": round(close_raw, 2),
            "pct_chg": round(pct_raw, 2),
            "_pct_raw": pct_raw,
        })

    bursts: List[Dict[str, Any]] = []
    for g in groups.values():
        rows = g["rows"]
        total = len(rows)
        if total < min_up_count:
            continue
        up_rows = [r for r in rows if r["_pct_raw"] > 0.0]
        burst_rows = [r for r in rows if r["_pct_raw"] >= min_pct_chg]
        if len(burst_rows) < min_up_count:
            continue
        avg_chg = sum(r["_pct_raw"] for r in rows) / total
        burst_rows.sort(key=lambda r: (-r["_pct_raw"], r["symbol"]))
        clean_leaders = [
            {"symbol": r["symbol"], "close": r["close"], "pct_chg": r["pct_chg"]}
            for r in burst_rows[:max_leaders]
        ]
        bursts.append({
            "industry": g["industry"],
            "parent_sector": g["parent_sector"],
            "total_tracked": total,
            "up_count": len(up_rows),
            "up_2pct_count": len(burst_rows),
            "breadth_pct": round(len(up_rows) / total * 100.0, 1),
            "avg_chg_pct": round(avg_chg, 2),
            "leaders": clean_leaders,
        })

    bursts.sort(key=lambda b: (-b["up_2pct_count"], -b["avg_chg_pct"], -b["breadth_pct"], b["industry"]))
    return bursts[:max_bursts]


def _load_movers_from_parquet(cache_dir: Path) -> List[Dict[str, Any]]:
    yf_dir = cache_dir / "yfinance"
    if not yf_dir.exists():
        return []
    try:
        import pandas as pd
    except Exception:
        return []
    out: List[Dict[str, Any]] = []
    for fp in sorted(yf_dir.glob("*_1d.parquet")):
        sym = fp.name[:-len("_1d.parquet")].upper()
        try:
            df = pd.read_parquet(fp, columns=["close"])
            if df is None or len(df) < 2:
                continue
            prev_c = float(df["close"].iloc[-2])
            curr_c = float(df["close"].iloc[-1])
            if prev_c <= 0 or curr_c <= 0:
                continue
            out.append({
                "symbol": sym,
                "close": curr_c,
                "pct_chg": (curr_c - prev_c) / prev_c * 100.0,
            })
        except Exception:
            continue
    return out


def _load_movers_from_charts(charts_dir: Path) -> List[Dict[str, Any]]:
    if not charts_dir.exists():
        return []
    out: List[Dict[str, Any]] = []
    for fp in sorted(charts_dir.glob("*.json")):
        try:
            doc = json.loads(fp.read_text(encoding="utf-8"))
            sym = str(doc.get("symbol") or fp.stem).upper()
            bars = ((doc.get("timeframes") or {}).get("1d") or {}).get("bars") or []
            if len(bars) < 2:
                continue
            prev_c = float(bars[-2][4])
            curr_c = float(bars[-1][4])
            if prev_c <= 0 or curr_c <= 0:
                continue
            out.append({
                "symbol": sym,
                "close": curr_c,
                "pct_chg": (curr_c - prev_c) / prev_c * 100.0,
            })
        except Exception:
            continue
    return out


def generate_sector_burst(
    base_dir: Path,
    min_up_count: int = 3,
    min_pct_chg: float = 2.0,
    out_path: Optional[Path] = None,
) -> Dict[str, Any]:
    base_dir = Path(base_dir)
    smap_path = base_dir / "docs" / "data" / "sector" / "sector_map.json"
    sector_symbols: Dict[str, Dict[str, Any]] = {}
    if smap_path.exists():
        try:
            smap = json.loads(smap_path.read_text(encoding="utf-8"))
            sector_symbols = smap.get("symbols") or {}
        except Exception:
            sector_symbols = {}

    movers = _load_movers_from_parquet(base_dir / "cache")
    source = "cache/yfinance 1D"
    if not movers:
        movers = _load_movers_from_charts(base_dir / "docs" / "data" / "charts")
        source = "docs/data/charts 1D"

    bursts = compute_sector_bursts(
        movers,
        sector_symbols,
        min_up_count=min_up_count,
        min_pct_chg=min_pct_chg,
    )
    now_ist = dt.datetime.now(IST)
    payload = {
        "schema_v": 1,
        "generated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "state": "DELAYED" if is_market_hours_ist(now_ist) else "FINAL",
        "source": source,
        "min_up_count": min_up_count,
        "min_pct_chg": min_pct_chg,
        "tracked_symbols": len(movers),
        "burst_count": len(bursts),
        "bursts": bursts,
    }
    dest = out_path or (base_dir / "docs" / "data" / "sector_burst.json")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Generate docs/data/sector_burst.json")
    parser.add_argument("--min-count", type=int, default=3)
    parser.add_argument("--min-pct", type=float, default=2.0)
    args = parser.parse_args()
    res = generate_sector_burst(Path("."), min_up_count=args.min_count, min_pct_chg=args.min_pct)
    print(f"Generated sector_burst.json: state={res['state']}, tracked={res['tracked_symbols']}, bursts={res['burst_count']}")
