"""F1: Data Trust & Source/Quality evaluation helpers.

Computes explicit coverage, band, freshness lag, and quality counts without
treating HTTP success alone as a trusted badge.
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, Optional

UTC = dt.timezone.utc


def _parse_iso_utc(raw: Optional[str]) -> Optional[dt.datetime]:
    if not raw:
        return None
    try:
        parsed = dt.datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(UTC)
    except ValueError:
        return None


def _minutes_between(later: Optional[dt.datetime], earlier: Optional[dt.datetime]) -> Optional[float]:
    if later is None or earlier is None:
        return None
    diff = (later - earlier).total_seconds() / 60.0
    if not math.isfinite(diff):
        return None
    return round(diff, 2)


def compute_data_trust(
    *,
    expected_count: int,
    valid_count: int,
    missing_count: int = 0,
    invalid_count: int = 0,
    stale_count: int = 0,
    unknown_count: int = 0,
    critical_invalid: int = 0,
    decision_utc: Optional[str] = None,
    latest_bar_end_utc: Optional[str] = None,
    source_observed_utc: Optional[str] = None,
    published_utc: Optional[str] = None,
    min_public_delay_min: float = 0.0,
    session_open: bool = False,
    data_asof: Optional[str] = None,
    source_name: str = "yahoo",
    scan_status: str = "unknown",
) -> Dict[str, Any]:
    """Compute F1 Data Trust summary and band (green / amber / red / unknown)."""
    exp_n = max(0, int(expected_count))
    val_n = max(0, int(valid_count))
    miss_n = max(0, int(missing_count))
    inv_n = max(0, int(invalid_count))
    stale_n = max(0, int(stale_count))
    unk_n = max(0, int(unknown_count))
    crit_n = max(0, int(critical_invalid))

    dec_dt = _parse_iso_utc(decision_utc)
    bar_dt = _parse_iso_utc(latest_bar_end_utc)
    src_dt = _parse_iso_utc(source_observed_utc)
    pub_dt = _parse_iso_utc(published_utc)

    lag_min = _minutes_between(dec_dt, bar_dt)
    source_age_min = _minutes_between(dec_dt, src_dt)
    actual_delay_min = _minutes_between(pub_dt, src_dt)

    future_ts = any(v is not None and v < -1.0 for v in (lag_min, source_age_min, actual_delay_min))
    delay_violation = bool(
        session_open
        and min_public_delay_min > 0
        and actual_delay_min is not None
        and actual_delay_min < min_public_delay_min
    )
    status_failed = str(scan_status or "").strip().lower() == "failed"

    if exp_n == 0:
        coverage_pct: Optional[float] = None
        band = "unknown"
        reason = "No eligible symbols expected (holiday, outage, or empty universe)."
    else:
        coverage_pct = round(100.0 * val_n / exp_n, 2)
        if status_failed or crit_n > 0 or future_ts or delay_violation or coverage_pct < 90.0:
            band = "red"
            if status_failed:
                reason = "Last scan reported failed status."
            elif future_ts:
                reason = "Future-dated timestamp detected."
            elif delay_violation:
                reason = f"Public delay violation ({actual_delay_min}m < {min_public_delay_min}m)."
            elif crit_n > 0:
                reason = f"{crit_n} critical invalid record(s) detected."
            else:
                reason = f"Coverage below 90% ({coverage_pct:.2f}%)."
        elif coverage_pct < 98.0:
            band = "amber"
            reason = f"Partial coverage ({coverage_pct:.2f}% >= 90%, < 98%)."
        else:
            band = "green"
            reason = "Coverage >= 98% with valid timestamps."

    return {
        "schema_version": "f1.v1",
        "band": band,
        "reason": reason,
        "trusted": band == "green",
        "source_name": str(source_name or "unknown"),
        "data_asof": data_asof,
        "scan_status": str(scan_status or "unknown"),
        "coverage_pct": coverage_pct,
        "lag_minutes": lag_min,
        "source_age_minutes": source_age_min,
        "actual_delay_minutes": actual_delay_min,
        "delay_violation": delay_violation,
        "future_timestamp": future_ts,
        "counts": {
            "expected": exp_n,
            "valid": val_n,
            "missing": miss_n,
            "invalid": inv_n,
            "stale": stale_n,
            "unknown": unk_n,
            "critical_invalid": crit_n,
        },
    }


def compute_trust_from_summary(summary: Dict[str, Any], decision_utc: Optional[str] = None) -> Dict[str, Any]:
    """Derive a best-effort F1 trust snapshot from an existing docs/data/summary.json."""
    if not isinstance(summary, dict):
        return compute_data_trust(expected_count=0, valid_count=0, scan_status="failed")
    eval_n = int(summary.get("evaluated_count") or 0)
    skip_n = int(summary.get("skipped_count") or 0)
    total = eval_n + skip_n
    return compute_data_trust(
        expected_count=total,
        valid_count=eval_n,
        missing_count=skip_n,
        decision_utc=decision_utc or dt.datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        latest_bar_end_utc=summary.get("data_as_of_utc"),
        source_observed_utc=summary.get("data_as_of_utc") or summary.get("generated_at_utc"),
        published_utc=summary.get("generated_at_utc"),
        data_asof=str(summary.get("data_asof") or "") or None,
        source_name=str(summary.get("provider") or "yahoo"),
        scan_status=str(summary.get("scan_status") or "unknown"),
    )
