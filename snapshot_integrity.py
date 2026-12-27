"""F10: Snapshot Integrity & Operational Status manifest helpers.

Computes canonical SHA-256 snapshot_id manifests, per-file checksums, source
timestamp skew, coverage gating, and fail-closed public delay checks.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

UTC = dt.timezone.utc


def _parse_iso_utc(raw: Optional[str]) -> Optional[dt.datetime]:
    if not raw:
        return None
    try:
        d = dt.datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        if d.tzinfo is None:
            return None
        return d.astimezone(UTC)
    except ValueError:
        return None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_snapshot_id(manifest_body: Dict[str, Any]) -> str:
    canonical = json.dumps(manifest_body, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def check_delay_guard(
    *,
    observed_utc: Optional[str],
    release_utc: Optional[str],
    min_delay_minutes: float = 5.0,
) -> Dict[str, Any]:
    """Fail-closed public delay guard. Returns {eligible, delay_minutes, reason}."""
    obs = _parse_iso_utc(observed_utc)
    rel = _parse_iso_utc(release_utc)
    if obs is None or rel is None:
        return {"eligible": False, "delay_minutes": None, "reason": "missing_or_naive_timestamp"}
    delay_min = (rel - obs).total_seconds() / 60.0
    if not math.isfinite(delay_min) or delay_min < 0:
        return {"eligible": False, "delay_minutes": round(delay_min, 4) if math.isfinite(delay_min) else None, "reason": "future_observation"}
    if delay_min < float(min_delay_minutes):
        return {"eligible": False, "delay_minutes": round(delay_min, 4), "reason": "delay_below_minimum"}
    return {"eligible": True, "delay_minutes": round(delay_min, 4), "reason": "ok"}


def build_snapshot_manifest(
    *,
    base_dir: Path,
    rel_paths: Iterable[str],
    schema_version: str = "f10.v1",
    rule_version: str = "v1",
    code_sha: Optional[str] = None,
    data_sha: Optional[str] = None,
    source_times_utc: Optional[List[str]] = None,
    coverage_pct: Optional[float] = None,
    min_coverage_pct: float = 95.0,
    min_delay_minutes: float = 0.0,
    release_utc: Optional[str] = None,
) -> Dict[str, Any]:
    base_dir = Path(base_dir)
    files_map: Dict[str, Dict[str, Any]] = {}
    missing_files: List[str] = []
    for rp in sorted({str(p).replace("\\", "/") for p in rel_paths}):
        fp = base_dir / rp
        if not fp.is_file():
            missing_files.append(rp)
            continue
        files_map[rp] = {"sha256": sha256_file(fp), "bytes": fp.stat().st_size}

    parsed_sources = [t for t in (_parse_iso_utc(s) for s in (source_times_utc or [])) if t is not None]
    max_skew_min: Optional[float] = None
    max_src_iso: Optional[str] = None
    if parsed_sources:
        max_src = max(parsed_sources)
        min_src = min(parsed_sources)
        max_skew_min = round((max_src - min_src).total_seconds() / 60.0, 2)
        max_src_iso = max_src.isoformat().replace("+00:00", "Z")

    cov_ok = coverage_pct is None or (math.isfinite(float(coverage_pct)) and float(coverage_pct) >= float(min_coverage_pct))
    delay_res = (
        check_delay_guard(observed_utc=max_src_iso, release_utc=release_utc, min_delay_minutes=min_delay_minutes)
        if min_delay_minutes > 0
        else {"eligible": True, "delay_minutes": None, "reason": "disabled"}
    )

    body: Dict[str, Any] = {
        "schema_version": schema_version,
        "rule_version": rule_version,
        "code_sha": code_sha,
        "data_sha": data_sha,
        "files": files_map,
        "missing_files": missing_files,
        "max_source_skew_minutes": max_skew_min,
        "max_source_utc": max_src_iso,
        "coverage_pct": None if coverage_pct is None else round(float(coverage_pct), 2),
        "coverage_ok": cov_ok,
        "delay_guard": delay_res,
        "publish_eligible": (not missing_files) and cov_ok and bool(delay_res["eligible"]),
    }
    snapshot_id = compute_snapshot_id(body)
    return {"snapshot_id": snapshot_id, **body}


def verify_snapshot_manifest(manifest: Dict[str, Any], base_dir: Path) -> Dict[str, Any]:
    """Verify snapshot_id integrity and every file SHA-256 checksum on disk."""
    errors: List[str] = []
    if not isinstance(manifest, dict):
        return {"ok": False, "errors": ["manifest_not_dict"]}
    expected_id = manifest.get("snapshot_id")
    body = {k: v for k, v in manifest.items() if k != "snapshot_id"}
    actual_id = compute_snapshot_id(body)
    if expected_id != actual_id:
        errors.append("snapshot_id_mismatch")

    base_dir = Path(base_dir)
    files_map = manifest.get("files") or {}
    for rp, meta in sorted(files_map.items()):
        fp = base_dir / rp
        if not fp.is_file():
            errors.append(f"missing_file:{rp}")
            continue
        if sha256_file(fp) != meta.get("sha256"):
            errors.append(f"checksum_mismatch:{rp}")

    return {"ok": not errors, "errors": errors, "snapshot_id": actual_id}
