"""Tasks D & AC: Aggregate-only breadth snapshot and index quotes builder (flag-gated)."""
from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
KEY_INDICES = ("NIFTY 50", "NIFTY MIDCAP 100", "NIFTY SMALLCAP 100", "NIFTY MIDSMALLCAP 400")


def is_public_delayed_enabled() -> bool:
    return os.environ.get("PUBLIC_DELAYED_ENABLED", "false").strip().lower() in ("1", "true", "yes")


def build_aggregate_breadth_snapshot(
    read_payload: Dict[str, Any],
    clusters_payload: Optional[Dict[str, Any]] = None,
    indices_payload: Optional[Dict[str, Any]] = None,
    basis: str = "close",
    state: str = "FINAL",
    delay_minutes: int = 5,
    now_ist_dt: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Build small aggregate-only breadth snapshot (no per-stock prices)."""
    now = (now_ist_dt or dt.datetime.now(IST)).astimezone(IST)
    today = (read_payload or {}).get("today") or {}
    inds = (clusters_payload or {}).get("industries") or []
    top5 = [
        {"name": r.get("name"), "h3m_pct": r.get("h3m_pct"), "h3m_count": r.get("h3m_count")}
        for r in inds[:5]
        if isinstance(r, dict)
    ]

    quotes: List[Dict[str, Any]] = []
    for row in ((indices_payload or {}).get("indices") or []):
        if not isinstance(row, dict):
            continue
        nm = str(row.get("sector") or row.get("name") or "").strip()
        if nm.upper() in KEY_INDICES:
            quotes.append({
                "id": nm.lower().replace(" ", "_"),
                "name": nm,
                "chg_pct": row.get("ret_1d_pct"),
                "score": row.get("score"),
            })

    read_asof = str((read_payload or {}).get("asof") or "").strip()
    idx_asof = str((indices_payload or {}).get("asof") or "").strip()
    total_stocks = int((read_payload or {}).get("total_stocks") or 0)
    eff_state = str(state or "FINAL").upper()
    data_skew = bool(read_asof and idx_asof and read_asof[:10] != idx_asof[:10])
    # Never claim FINAL/DELAYED on mixed dates or missing breadth data (H-55)
    if data_skew or not read_asof or total_stocks <= 0:
        eff_state = "STALE"

    return {
        "schema_version": 1,
        "basis": "intraday" if str(basis).lower() == "intraday" else "close",
        "state": eff_state,
        "data_skew": data_skew,
        "delay_minutes": int(delay_minutes) if eff_state == "DELAYED" else 0,
        "asof": read_asof or None,
        "indices_asof": idx_asof or None,
        "asof_ist": now.strftime("%Y-%m-%d %H:%M IST"),
        "generated_at_ist": now.strftime("%Y-%m-%d %H:%M IST"),
        "breadth": {
            "total_stocks": total_stocks,
            "verdict": (read_payload or {}).get("verdict") or "Unknown",
            "p50": today.get("p50"),
            "h1": today.get("h1"),
            "l1": today.get("l1"),
            "h6": today.get("h6"),
            "l6": today.get("l6"),
            "h52": today.get("h52"),
            "l52": today.get("l52"),
        },
        "clusters_top5": top5,
        "quotes": quotes,
    }


def write_breadth_snapshot_if_enabled(
    output_dir: Path,
    read_payload: Dict[str, Any],
    clusters_payload: Optional[Dict[str, Any]] = None,
    indices_payload: Optional[Dict[str, Any]] = None,
    basis: str = "intraday",
    state: str = "DELAYED",
    force_final: bool = False,
) -> Optional[Path]:
    """Write breadth_snapshot.json & quotes.json only if PUBLIC_DELAYED_ENABLED=true or force_final=True."""
    if not force_final and not is_public_delayed_enabled():
        return None
    snap = build_aggregate_breadth_snapshot(
        read_payload=read_payload,
        clusters_payload=clusters_payload,
        indices_payload=indices_payload,
        basis="close" if force_final else basis,
        state="FINAL" if force_final else state,
    )
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    snap_path = out / "breadth_snapshot.json"
    snap_path.write_text(json.dumps(snap, separators=(",", ":")), encoding="utf-8")
    quotes_path = out / "quotes.json"
    quotes_path.write_text(
        json.dumps({"asof_ist": snap["asof_ist"], "state": snap["state"], "quotes": snap["quotes"]}, separators=(",", ":")),
        encoding="utf-8",
    )
    return snap_path
