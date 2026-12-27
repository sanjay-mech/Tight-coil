"""Stage 7: Authorized instrument master, cross-provider symbol normalization,
corporate-action/expiry/symbol-change handling, stale-file detection,
live universe mapping, and safe validated refresh with rollback.

Never guesses broker tokens; unmapped/unsubscribable symbols are explicitly reported.
"""
from __future__ import annotations

import datetime as dt
import json
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

UTC = dt.timezone.utc
DEFAULT_UNIVERSE_CONFIG_PATH = Path("live_universe_config.json")


def normalize_symbol(
    raw_symbol: str,
    symbol_changes: Optional[Dict[str, Any]] = None,
    asof_date: Optional[dt.date] = None,
) -> str:
    """Normalize NSE symbol across providers (strip .NS/.BO/-EQ/-BE and apply effective-dated renames).

    Supports both legacy ``{OLD: NEW}`` and effective-dated
    ``{OLD: {"to": NEW, "effective_date": "YYYY-MM-DD"}}`` entries (M-36).
    """
    s = str(raw_symbol or "").strip().upper()
    for suffix in (".NS", ".BO", "-EQ", "-BE", "-SM", "-ST"):
        if s.endswith(suffix):
            s = s[: -len(suffix)]
            break
    if symbol_changes and s in symbol_changes:
        entry = symbol_changes[s]
        if isinstance(entry, dict):
            eff_raw = entry.get("effective_date")
            target = str(entry.get("to") or "").strip().upper()
            if target:
                if asof_date is not None and eff_raw:
                    try:
                        if asof_date < dt.date.fromisoformat(str(eff_raw)[:10]):
                            return s
                    except ValueError:
                        return s
                s = target
        else:
            s = str(entry).strip().upper()
    return s


@dataclass
class InstrumentRecord:
    """Normalized instrument master entry across brokers."""

    canonical_symbol: str
    exchange: str = "NSE"
    instrument_type: str = "EQ"
    lot_size: int = 1
    isin: Optional[str] = None
    expiry: Optional[str] = None  # YYYY-MM-DD for derivatives
    broker_tokens: Dict[str, str] = field(default_factory=dict)
    corporate_actions: List[Dict[str, Any]] = field(default_factory=list)

    def is_expired(self, asof_date: Optional[dt.date] = None) -> bool:
        if not self.expiry:
            return False
        try:
            exp_d = dt.date.fromisoformat(self.expiry[:10])
        except ValueError:
            return False
        ref = asof_date or dt.datetime.now(UTC).date()
        return exp_d < ref

    def to_dict(self) -> Dict[str, Any]:
        return {
            "canonical_symbol": self.canonical_symbol,
            "exchange": self.exchange,
            "instrument_type": self.instrument_type,
            "lot_size": int(self.lot_size),
            "isin": self.isin,
            "expiry": self.expiry,
            "broker_tokens": dict(self.broker_tokens),
            "corporate_actions": list(self.corporate_actions),
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "InstrumentRecord":
        return cls(
            canonical_symbol=str(data["canonical_symbol"]).upper(),
            exchange=str(data.get("exchange", "NSE")).upper(),
            instrument_type=str(data.get("instrument_type", "EQ")).upper(),
            lot_size=max(1, int(data.get("lot_size", 1) or 1)),
            isin=data.get("isin"),
            expiry=data.get("expiry"),
            broker_tokens={str(k): str(v) for k, v in (data.get("broker_tokens") or {}).items() if v},
            corporate_actions=list(data.get("corporate_actions") or []),
        )


def parse_angelone_scrip_master(
    rows: Sequence[Dict[str, Any]],
    symbol_changes: Optional[Dict[str, str]] = None,
) -> Dict[str, InstrumentRecord]:
    """Parse authorized Angel One OpenAPIScripMaster JSON rows into InstrumentRecords."""
    records: Dict[str, InstrumentRecord] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        exch_seg = str(row.get("exch_seg") or "").upper()
        if exch_seg not in ("NSE", "NFO"):
            continue
        raw_sym = str(row.get("symbol") or row.get("name") or "")
        if exch_seg == "NSE" and not raw_sym.upper().endswith("-EQ"):
            continue
        tok = str(row.get("token") or "").strip()
        if not tok:
            continue
        canon = normalize_symbol(raw_sym, symbol_changes=symbol_changes)
        if not canon:
            continue
        lot = max(1, int(float(row.get("lotsize") or 1)))
        inst_type = str(row.get("instrumenttype") or ("EQ" if exch_seg == "NSE" else "FUT")).upper()
        expiry = str(row.get("expiry") or "").strip() or None
        key = f"{exch_seg}:{canon}" if exch_seg == "NFO" else canon
        rec = records.get(key)
        if rec is None:
            rec = InstrumentRecord(
                canonical_symbol=canon,
                exchange=exch_seg,
                instrument_type=inst_type,
                lot_size=lot,
                isin=(str(row.get("isin")).strip() if row.get("isin") else None),
                expiry=expiry,
                broker_tokens={"angelone": tok},
            )
            records[key] = rec
        else:
            rec.broker_tokens["angelone"] = tok
    return records


def merge_kotak_scrip_master(
    records: Dict[str, InstrumentRecord],
    rows: Sequence[Dict[str, Any]],
    symbol_changes: Optional[Dict[str, str]] = None,
) -> Dict[str, InstrumentRecord]:
    """Merge authorized Kotak Neo scrip-master rows into InstrumentRecords (never guessing tokens)."""
    for row in rows:
        if not isinstance(row, dict):
            continue
        seg = str(row.get("pExchSeg") or row.get("exchange_segment") or "").lower()
        if seg not in ("nse_cm", "nse_fo"):
            continue
        exch = "NSE" if seg == "nse_cm" else "NFO"
        raw_sym = str(row.get("pTrdSymbol") or row.get("pSymbolName") or row.get("symbol") or "")
        if exch == "NSE" and raw_sym.upper().endswith("-BL"):
            continue
        tok = str(row.get("pSymbol") or row.get("instrument_token") or "").strip()
        if not tok:
            continue
        canon = normalize_symbol(raw_sym, symbol_changes=symbol_changes)
        if not canon:
            continue
        lot = max(1, int(float(row.get("lLotSize") or row.get("lot_size") or 1)))
        key = f"{exch}:{canon}" if exch == "NFO" else canon
        rec = records.get(key)
        if rec is None:
            records[key] = InstrumentRecord(
                canonical_symbol=canon,
                exchange=exch,
                instrument_type=("EQ" if exch == "NSE" else str(row.get("pInstType") or "FUT").upper()),
                lot_size=lot,
                isin=(str(row.get("pISIN")).strip() if row.get("pISIN") else None),
                expiry=(str(row.get("pExpiryDate")).strip() if row.get("pExpiryDate") else None),
                broker_tokens={"kotak_neo": tok},
            )
        else:
            rec.broker_tokens["kotak_neo"] = tok
            if rec.lot_size <= 1 and lot > 1:
                rec.lot_size = lot
    return records


def is_master_stale(
    master_payload: Dict[str, Any],
    now_utc: Optional[dt.datetime] = None,
    max_age_hours: float = 24.0,
) -> bool:
    """Return True if instrument master is missing/invalid or older than max_age_hours."""
    if not isinstance(master_payload, dict):
        return True
    raw_ts = str(master_payload.get("generated_at_utc") or "").strip()
    if not raw_ts:
        return True
    try:
        if raw_ts.endswith("Z"):
            raw_ts = raw_ts[:-1] + "+00:00"
        gen_dt = dt.datetime.fromisoformat(raw_ts)
        if gen_dt.tzinfo is None:
            gen_dt = gen_dt.replace(tzinfo=UTC)
        gen_utc = gen_dt.astimezone(UTC)
    except ValueError:
        return True
    now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
    return (now - gen_utc).total_seconds() > float(max_age_hours) * 3600.0


def validate_master_payload(
    payload: Dict[str, Any],
    min_symbols: int = 50,
    now_utc: Optional[dt.datetime] = None,
    max_future_skew_s: float = 60.0,
) -> Tuple[bool, str]:
    """Validate instrument master schema, timestamp, canonical symbols, and minimum count."""
    if not isinstance(payload, dict):
        return False, "not_a_dict"
    raw_ts = str(payload.get("generated_at_utc") or "").strip()
    if not raw_ts:
        return False, "missing_generated_at_utc"
    try:
        ts_norm = raw_ts[:-1] + "+00:00" if raw_ts.endswith("Z") else raw_ts
        gen_dt = dt.datetime.fromisoformat(ts_norm)
        if gen_dt.tzinfo is None:
            gen_dt = gen_dt.replace(tzinfo=UTC)
        ref_now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
        if (gen_dt.astimezone(UTC) - ref_now).total_seconds() > float(max_future_skew_s):
            return False, "future_generated_at_utc"
    except ValueError:
        return False, "invalid_generated_at_utc"
    instruments = payload.get("instruments")
    if not isinstance(instruments, dict) or len(instruments) < int(min_symbols):
        cnt = len(instruments) if isinstance(instruments, dict) else 0
        return False, f"insufficient_symbols:{cnt}<{min_symbols}"
    for key, rec in instruments.items():
        if not isinstance(rec, dict) or not str(rec.get("canonical_symbol") or "").strip():
            return False, f"missing_canonical_symbol:{key}"
    valid_tokens = sum(
        1 for rec in instruments.values()
        if isinstance(rec, dict) and isinstance(rec.get("broker_tokens"), dict) and any(rec["broker_tokens"].values())
    )
    if valid_tokens < int(min_symbols):
        return False, f"insufficient_tokenized_symbols:{valid_tokens}<{min_symbols}"
    return True, "ok"


def safe_refresh_instrument_master(
    target_path: Path,
    builder_fn: Callable[[], Dict[str, Any]],
    min_symbols: int = 50,
) -> Dict[str, Any]:
    """Validate new instrument master in staging, back up previous good file, then swap atomically."""
    target = Path(target_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = target.with_suffix(".staging.json")
    backup = target.with_suffix(".prev.json")

    try:
        new_payload = builder_fn()
    except Exception as exc:
        return {"refreshed": False, "kept_last_good": target.exists(), "reason": f"builder_error:{exc}"}

    ok, reason = validate_master_payload(new_payload, min_symbols=min_symbols)
    if not ok:
        return {"refreshed": False, "kept_last_good": target.exists(), "reason": reason}

    staging.write_text(json.dumps(new_payload, separators=(",", ":")), encoding="utf-8")
    if target.exists():
        shutil.copy2(target, backup)
    staging.replace(target)
    return {
        "refreshed": True,
        "count": len(new_payload.get("instruments") or {}),
        "backup_created": backup.exists(),
    }


def rollback_instrument_master(target_path: Path) -> bool:
    """Restore instrument_master.prev.json back to target_path."""
    target = Path(target_path)
    backup = target.with_suffix(".prev.json")
    if not backup.exists():
        return False
    shutil.copy2(backup, target)
    return True


def _load_list_file(path: Path, symbol_changes: Optional[Dict[str, str]] = None) -> List[str]:
    if not path.exists():
        return []
    out: List[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            out.append(normalize_symbol(s, symbol_changes=symbol_changes))
    return out


def load_live_universe_config(config_path: Optional[Path] = None) -> Dict[str, Any]:
    path = Path(config_path) if config_path else DEFAULT_UNIVERSE_CONFIG_PATH
    if not path.exists():
        return {
            "max_master_age_hours": 24,
            "min_master_symbols": 50,
            "max_live_symbols": 1000,
            "live_universes": ["F&O", "YoungIPO"],
            "filter_mapping": {},
            "symbol_changes": {},
        }
    return json.loads(path.read_text(encoding="utf-8"))


def resolve_live_universe(
    base_dir: Optional[Path] = None,
    config_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Map UI filters (F&O, YoungIPO, ALL) explicitly to real-time vs scheduled-only coverage."""
    root = Path(base_dir) if base_dir else Path(__file__).resolve().parent
    cfg = load_live_universe_config(config_path or (root / "live_universe_config.json"))
    changes = cfg.get("symbol_changes") or {}
    lists_dir = root / "docs" / "data" / "lists"

    fno = set(_load_list_file(lists_dir / "fno_symbols.txt", symbol_changes=changes))
    ipo = set(_load_list_file(lists_dir / "young_ipo_symbols.txt", symbol_changes=changes))
    liq = set(_load_list_file(lists_dir / "liquid_mcap_300_symbols.txt", symbol_changes=changes))

    live_set = sorted(fno | ipo)
    scheduled_only = sorted(liq - set(live_set))
    return {
        "live_symbols": live_set,
        "live_count": len(live_set),
        "scheduled_only_symbols": scheduled_only,
        "scheduled_only_count": len(scheduled_only),
        "filter_coverage": {
            "F&O": {"count": len(fno), "realtime_covered": True},
            "YoungIPO": {"count": len(ipo), "realtime_covered": True},
            "ALL": {
                "count": len(liq | fno | ipo),
                "realtime_covered": False,
                "realtime_subset_count": len(live_set),
                "scheduled_only_count": len(scheduled_only),
            },
        },
    }


def plan_broker_subscriptions(
    symbols: Sequence[str],
    master_payload: Dict[str, Any],
    broker_name: str,
    asof_date: Optional[dt.date] = None,
) -> Dict[str, Any]:
    """Build subscribable token list for broker_name and explicitly report unsubscribable symbols."""
    instruments = master_payload.get("instruments") or {}
    subscribable: List[Dict[str, str]] = []
    unsubscribable: List[Dict[str, str]] = []

    for sym in symbols:
        canon = normalize_symbol(sym)
        raw_rec = instruments.get(canon)
        if not isinstance(raw_rec, dict):
            unsubscribable.append({"symbol": canon, "reason": "not_in_master"})
            continue
        rec = InstrumentRecord.from_dict(raw_rec)
        if rec.is_expired(asof_date=asof_date):
            unsubscribable.append({"symbol": canon, "reason": "expired"})
            continue
        tok = rec.broker_tokens.get(broker_name)
        if not tok:
            unsubscribable.append({"symbol": canon, "reason": f"missing_{broker_name}_token"})
            continue
        subscribable.append({
            "symbol": canon,
            "exchange": rec.exchange,
            "instrument_token": tok,
        })

    return {
        "broker": broker_name,
        "subscribable": subscribable,
        "unsubscribable": unsubscribable,
    }
