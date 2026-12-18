"""Compact EOD F&O Open Interest normalizer, rolling store, and data-health writer.

Slice 1: Ingestion & storage only (no derived metrics or UI yet).
"""
from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set
from zoneinfo import ZoneInfo

from oi_provider import NSEArchiveOIProvider, OIDataSource

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_ROLLING_DAYS = 90
OI_SOURCE_LABEL = "NSE Archives (UDiFF EOD)"


def load_nse_holidays(path: Path) -> Set[str]:
    if not path.exists():
        return set()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return {str(x).strip() for x in raw if str(x).strip()}
        if isinstance(raw, dict):
            return {str(x).strip() for x in (raw.get("holidays") or []) if str(x).strip()}
    except Exception:
        pass
    return set()


def is_trading_day(d: dt.date, holidays: Set[str]) -> bool:
    return d.weekday() < 5 and d.isoformat() not in holidays


def latest_expected_trading_date(
    now_ist: Optional[dt.datetime] = None,
    holidays: Optional[Set[str]] = None,
    eod_cutoff: dt.time = dt.time(19, 30),
) -> dt.date:
    """Return the latest NSE trading date whose EOD bhavcopy should already be available."""
    hols = holidays or set()
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)
    d = now.date()
    if not is_trading_day(d, hols) or now.time() < eod_cutoff:
        d -= dt.timedelta(days=1)
    while not is_trading_day(d, hols):
        d -= dt.timedelta(days=1)
    return d


def recent_trading_dates(
    end_date: dt.date,
    count: int,
    holidays: Optional[Set[str]] = None,
) -> List[dt.date]:
    hols = holidays or set()
    out: List[dt.date] = []
    cur = end_date
    guard = 0
    while len(out) < count and guard < count * 3 + 30:
        if is_trading_day(cur, hols):
            out.append(cur)
        cur -= dt.timedelta(days=1)
        guard += 1
    out.reverse()
    return out


def normalize_day_bundle(bundle: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize validated NSE day bundle into compact per-underlying futures + options store."""
    d_iso = str(bundle.get("date") or "")
    mwpl_map: Dict[str, Dict[str, Any]] = bundle.get("mwpl") or {}
    ban_set: Set[str] = {str(s).upper() for s in (bundle.get("ban_symbols") or [])}
    indices_raw: Dict[str, Dict[str, Any]] = bundle.get("indices") or {}

    by_sym: Dict[str, Dict[str, Any]] = {}
    for row in bundle.get("contracts") or []:
        sym = str(row.get("symbol") or "").upper()
        if not sym:
            continue
        rec = by_sym.setdefault(sym, {
            "underlying_price": 0.0,
            "lot_size": int(row.get("lot_size") or 1),
            "futures": [],
            "options": {},
            "mwpl": mwpl_map.get(sym),
            "in_ban": sym in ban_set,
        })
        und = float(row.get("underlying") or 0.0)
        if und > 0:
            rec["underlying_price"] = round(und, 2)
        if int(row.get("lot_size") or 0) > 0:
            rec["lot_size"] = int(row["lot_size"])

        inst = str(row.get("inst_type") or "").upper()
        expiry = str(row.get("expiry") or "")
        if inst in ("STF", "IDF"):
            rec["futures"].append({
                "expiry": expiry,
                "open": row["open"],
                "high": row["high"],
                "low": row["low"],
                "close": row["close"],
                "prev_close": row["prev_close"],
                "settlement": row["settlement"],
                "oi": row["oi"],
                "chg_oi": row["chg_oi"],
                "volume": row["volume"],
                "turnover": row["turnover"],
                "lot_size": row["lot_size"],
            })
        elif inst in ("STO", "IDO"):
            opt_tp = str(row.get("opt_type") or "").upper()
            if opt_tp not in ("CE", "PE"):
                continue
            exp_bucket = rec["options"].setdefault(expiry, {})
            strike_key = f"{float(row['strike']):g}"
            st_bucket = exp_bucket.setdefault(strike_key, {"strike": float(row["strike"])})
            st_bucket[opt_tp] = {
                "oi": row["oi"],
                "chg_oi": row["chg_oi"],
                "volume": row["volume"],
                "close": row["close"],
                "prev_close": row["prev_close"],
                "settlement": row["settlement"],
            }

    # Sort futures by expiry and label near / next / far
    labels = ("near", "next", "far")
    for rec in by_sym.values():
        rec["futures"].sort(key=lambda f: f["expiry"])
        for idx, fut in enumerate(rec["futures"]):
            fut["tag"] = labels[idx] if idx < len(labels) else f"m{idx + 1}"

    indices_out: Dict[str, Any] = {}
    for k in ("Nifty 50", "Nifty Bank", "India VIX"):
        if k in indices_raw:
            indices_out[k] = indices_raw[k]

    return {
        "schema_v": 1,
        "date": d_iso,
        "source": OI_SOURCE_LABEL,
        "files_loaded": list(bundle.get("files_loaded") or []),
        "indices": indices_out,
        "symbols": by_sym,
    }


def write_normalized_day(norm_dir: Path, norm_doc: Dict[str, Any]) -> Path:
    norm_dir.mkdir(parents=True, exist_ok=True)
    d_iso = str(norm_doc["date"])
    out_path = norm_dir / f"{d_iso}.json.gz"
    raw_bytes = json.dumps(norm_doc, separators=(",", ":")).encode("utf-8")
    out_path.write_bytes(gzip.compress(raw_bytes, compresslevel=6))
    return out_path


def read_normalized_day(path: Path) -> Dict[str, Any]:
    return json.loads(gzip.decompress(path.read_bytes()).decode("utf-8"))


def prune_normalized_store(norm_dir: Path, keep_days: int = DEFAULT_ROLLING_DAYS) -> int:
    files = sorted(norm_dir.glob("*.json.gz"))
    removed = 0
    if len(files) > keep_days:
        for old in files[: len(files) - keep_days]:
            try:
                old.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _load_expected_fno_symbols(base_dir: Path) -> List[str]:
    for cand in (base_dir / "docs" / "data" / "lists" / "fno_symbols.txt", base_dir / "lists" / "fno_symbols.txt"):
        if cand.exists():
            return [ln.strip().upper() for ln in cand.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip() and not ln.startswith("#")]
    return []


def update_oi_store(
    base_dir: Path,
    provider: Optional[OIDataSource] = None,
    dates: Optional[Sequence[dt.date]] = None,
    rolling_days: int = DEFAULT_ROLLING_DAYS,
    now_ist: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Idempotently ingest EOD OI dates, prune to rolling window, and write docs/data/oi/health.json."""
    base_dir = Path(base_dir)
    holidays = load_nse_holidays(base_dir / "nse_holidays.json")
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)
    expected_dt = latest_expected_trading_date(now_ist=now, holidays=holidays)

    norm_dir = base_dir / "cache" / "oi" / "normalized"
    norm_dir.mkdir(parents=True, exist_ok=True)
    prov = provider or NSEArchiveOIProvider(base_dir / "cache" / "oi" / "raw")

    target_dates = list(dates) if dates is not None else [expected_dt]
    ingested_dates: List[str] = []
    errors_by_date: Dict[str, List[str]] = {}

    for td in target_dates:
        if not is_trading_day(td, holidays):
            continue
        norm_path = norm_dir / f"{td.isoformat()}.json.gz"
        if norm_path.exists() and norm_path.stat().st_size > 0:
            continue  # Idempotent: already ingested
        bundle = prov.fetch_day_bundle(td)
        if bundle.get("ok"):
            norm_doc = normalize_day_bundle(bundle)
            write_normalized_day(norm_dir, norm_doc)
            ingested_dates.append(td.isoformat())
        else:
            errors_by_date[td.isoformat()] = list(bundle.get("errors") or ["ingest_failed"])

    prune_normalized_store(norm_dir, keep_days=rolling_days)

    stored_files = sorted(norm_dir.glob("*.json.gz"))
    latest_date: Optional[str] = stored_files[-1].name.replace(".json.gz", "") if stored_files else None
    latest_doc = read_normalized_day(stored_files[-1]) if stored_files else None

    fno_universe = _load_expected_fno_symbols(base_dir)
    present_syms = set((latest_doc or {}).get("symbols", {}).keys())
    missing_syms = [s for s in fno_universe if s not in present_syms] if (fno_universe and latest_doc) else []

    stale = (latest_date is None) or (latest_date < expected_dt.isoformat())
    stale_reason = ""
    if latest_date is None:
        stale_reason = "no_oi_history_loaded"
    elif latest_date < expected_dt.isoformat():
        stale_reason = f"missing_expected_eod:{expected_dt.isoformat()}"

    health = {
        "schema_v": 1,
        "generated_at_ist": now.strftime("%Y-%m-%d %H:%M IST"),
        "source": OI_SOURCE_LABEL,
        "expected_date": expected_dt.isoformat(),
        "latest_date": latest_date,
        "state": "STALE" if stale else "FINAL",
        "stale": stale,
        "stale_reason": stale_reason,
        "history_days": len(stored_files),
        "rolling_window_days": int(rolling_days),
        "files_loaded": (latest_doc or {}).get("files_loaded", []),
        "symbols_count": len(present_syms),
        "symbols_missing_count": len(missing_syms),
        "symbols_missing": missing_syms[:30],
        "ingested_this_run": ingested_dates,
        "errors": errors_by_date,
    }

    health_path = base_dir / "docs" / "data" / "oi" / "health.json"
    health_path.parent.mkdir(parents=True, exist_ok=True)
    health_path.write_text(json.dumps(health, indent=2), encoding="utf-8")
    return health


def main() -> int:
    parser = argparse.ArgumentParser(description="TradeMatrix EOD F&O Open Interest ingestion (Slice 1)")
    parser.add_argument("--base-dir", type=Path, default=Path("."), help="Workspace root directory")
    parser.add_argument("--backfill-days", type=int, default=0, help="Backfill N recent trading days")
    parser.add_argument("--rolling-days", type=int, default=DEFAULT_ROLLING_DAYS, help="Rolling history window")
    args = parser.parse_args()

    hols = load_nse_holidays(args.base_dir / "nse_holidays.json")
    exp_dt = latest_expected_trading_date(holidays=hols)
    target_dates = recent_trading_dates(exp_dt, args.backfill_days, holidays=hols) if args.backfill_days > 0 else [exp_dt]
    health = update_oi_store(args.base_dir, dates=target_dates, rolling_days=args.rolling_days)
    print(
        f"OI Health: state={health['state']}, latest={health['latest_date']}, "
        f"expected={health['expected_date']}, history_days={health['history_days']}, "
        f"symbols={health['symbols_count']}, ingested={len(health['ingested_this_run'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
