"""F4: Immutable setup journal & execution-aware Track Record.

Provides deterministic event IDs, duplicate rejection, observed-vs-simulated
provenance, fee-adjusted PnL, and separate completed vs pending cohort stats.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional


def make_event_id(
    *,
    symbol: str,
    timeframe: str,
    setup: str,
    bar_ts: str,
    rule_version: str = "v1",
    entry_model: str = "next_open",
) -> str:
    payload = "|".join([
        str(symbol).strip().upper(),
        str(timeframe).strip().lower(),
        str(setup).strip().lower(),
        str(bar_ts).strip(),
        str(rule_version).strip(),
        str(entry_model).strip(),
    ])
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:20]


def create_journal_entry(
    *,
    symbol: str,
    timeframe: str,
    setup: str,
    bar_ts: str,
    entry_px: float,
    stop_px: float,
    shares: int,
    fees_rs: float = 0.0,
    exit_px: Optional[float] = None,
    provenance: str = "observed",
    rule_version: str = "v1",
    data_version: str = "v1",
    entry_model: str = "next_open",
) -> Dict[str, Any]:
    if provenance not in ("observed", "simulated"):
        raise ValueError(f"Invalid provenance: {provenance!r}")
    if entry_px <= 0 or stop_px <= 0 or stop_px >= entry_px or shares <= 0:
        raise ValueError("Invalid entry/stop/shares for long setup")

    eid = make_event_id(
        symbol=symbol,
        timeframe=timeframe,
        setup=setup,
        bar_ts=bar_ts,
        rule_version=rule_version,
        entry_model=entry_model,
    )
    risk_ps = float(entry_px) - float(stop_px)
    risk_total = risk_ps * int(shares)
    net_pnl: Optional[float] = None
    net_ret_pct: Optional[float] = None
    r_mult: Optional[float] = None
    status = "pending"
    if exit_px is not None and math.isfinite(float(exit_px)) and float(exit_px) > 0:
        status = "completed"
        gross_pnl = (float(exit_px) - float(entry_px)) * int(shares)
        net_pnl = round(gross_pnl - float(fees_rs), 2)
        notional = float(entry_px) * int(shares)
        net_ret_pct = round(100.0 * net_pnl / notional, 4) if notional > 0 else None
        r_mult = round(net_pnl / risk_total, 4) if risk_total > 0 else None

    return {
        "schema_version": "f4.v1",
        "event_id": eid,
        "symbol": str(symbol).strip().upper(),
        "timeframe": str(timeframe).strip().lower(),
        "setup": str(setup).strip(),
        "bar_ts": str(bar_ts).strip(),
        "provenance": provenance,
        "rule_version": rule_version,
        "data_version": data_version,
        "entry_model": entry_model,
        "entry_px": round(float(entry_px), 4),
        "stop_px": round(float(stop_px), 4),
        "exit_px": None if exit_px is None else round(float(exit_px), 4),
        "shares": int(shares),
        "fees_rs": round(float(fees_rs), 2),
        "risk_rs": round(risk_total, 2),
        "net_pnl_rs": net_pnl,
        "net_return_pct": net_ret_pct,
        "r_multiple": r_mult,
        "status": status,
    }


def append_unique_jsonl(path: Path, entry: Dict[str, Any]) -> bool:
    """Append entry to an immutable JSONL journal only if its event_id is unseen."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    eid = str(entry["event_id"])
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                if json.loads(line).get("event_id") == eid:
                    return False
            except json.JSONDecodeError:
                continue
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, sort_keys=True, separators=(",", ":")) + "\n")
    return True


def summarize_track_record(entries: Iterable[Dict[str, Any]]) -> Dict[str, Any]:
    """Summarize completed vs pending cohorts (pending never inflates win rate)."""
    items = list(entries)
    completed = [e for e in items if e.get("status") == "completed" and e.get("net_pnl_rs") is not None]
    pending = [e for e in items if e.get("status") == "pending"]
    rejected = [e for e in items if e.get("status") == "rejected"]

    n_comp = len(completed)
    wins = sum(1 for e in completed if float(e["net_pnl_rs"]) > 0)
    win_rate = round(100.0 * wins / n_comp, 2) if n_comp > 0 else None
    r_vals = [float(e["r_multiple"]) for e in completed if e.get("r_multiple") is not None]
    avg_r = round(sum(r_vals) / len(r_vals), 4) if r_vals else None
    total_pnl = round(sum(float(e["net_pnl_rs"]) for e in completed), 2) if n_comp > 0 else 0.0

    return {
        "total": len(items),
        "completed": n_comp,
        "pending": len(pending),
        "rejected": len(rejected),
        "wins": wins,
        "win_rate_pct": win_rate,
        "avg_r": avg_r,
        "total_net_pnl_rs": total_pnl,
    }
