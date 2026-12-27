"""Stage 2 delayed snapshot pipeline: NSE session/holiday logic, tiered config,
small snapshot generation with ETag/versioning, server-side delay enforcement,
and Cloudflare R2 (S3-compatible) publisher gated by PUBLIC_DELAYED_ENABLED.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
UTC = dt.timezone.utc
DEFAULT_CONFIG_PATH = Path("snapshot_config.json")
DEFAULT_HOLIDAYS_PATH = Path("nse_holidays.json")
NSE_OPEN_TIME = dt.time(9, 15)
NSE_CLOSE_TIME = dt.time(15, 30)


def to_ist(ts: Optional[dt.datetime] = None) -> dt.datetime:
    """Return timezone-aware datetime in Asia/Kolkata."""
    if ts is None:
        return dt.datetime.now(IST)
    if ts.tzinfo is None:
        return ts.replace(tzinfo=UTC).astimezone(IST)
    return ts.astimezone(IST)


def parse_utc_iso(ts_str: str) -> Optional[dt.datetime]:
    """Parse an ISO-8601 UTC timestamp string into an aware UTC datetime."""
    raw = str(ts_str or "").strip()
    if not raw:
        return None
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        parsed = dt.datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC)
    except ValueError:
        return None


def format_utc_iso(ts: dt.datetime) -> str:
    """Format an aware/naive datetime as YYYY-MM-DDTHH:MM:SSZ."""
    aware = ts.replace(tzinfo=UTC) if ts.tzinfo is None else ts.astimezone(UTC)
    return aware.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_snapshot_config(config_path: Optional[Path] = None) -> Dict[str, Any]:
    """Load snapshot_config.json with safe defaults (PUBLIC_DELAYED_ENABLED=False)."""
    path = Path(config_path) if config_path else DEFAULT_CONFIG_PATH
    defaults: Dict[str, Any] = {
        "PUBLIC_DELAYED_ENABLED": False,
        "delay_seconds": 360,
        "stale_after_seconds": 2700,
        "poll_interval_seconds": 60,
        "snapshot_base_url": "",
        "r2_bucket": "tight-coil-snapshots",
        "r2_public_prefix": "public",
        "r2_staging_prefix": "staging",
        "holidays_file": "nse_holidays.json",
        "tiers": {},
    }
    if not path.exists():
        return defaults
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            defaults.update(raw)
    except Exception:
        pass
    # Allow explicit env override only when explicitly set to "true" / "1"
    env_flag = os.environ.get("PUBLIC_DELAYED_ENABLED", "").strip().lower()
    if env_flag in ("1", "true", "yes"):
        defaults["PUBLIC_DELAYED_ENABLED"] = True
    elif env_flag in ("0", "false", "no"):
        defaults["PUBLIC_DELAYED_ENABLED"] = False
    return defaults


def load_nse_holidays(holidays_path: Optional[Path] = None) -> Set[str]:
    """Load YYYY-MM-DD holiday dates from nse_holidays.json."""
    path = Path(holidays_path) if holidays_path else DEFAULT_HOLIDAYS_PATH
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return set()
    out: Set[str] = set()
    if isinstance(data, dict):
        for val in data.values():
            if isinstance(val, list):
                for item in val:
                    s = str(item or "").strip()
                    if len(s) == 10 and s[4] == "-" and s[7] == "-":
                        out.add(s)
    elif isinstance(data, list):
        for item in data:
            s = str(item or "").strip()
            if len(s) == 10 and s[4] == "-" and s[7] == "-":
                out.add(s)
    return out


def is_nse_trading_day(
    ts: Optional[dt.datetime] = None,
    holidays_path: Optional[Path] = None,
) -> bool:
    """Return True if the IST date is Mon-Fri and not listed in nse_holidays.json."""
    ist_dt = to_ist(ts)
    if ist_dt.weekday() >= 5:
        return False
    holidays = load_nse_holidays(holidays_path)
    return ist_dt.strftime("%Y-%m-%d") not in holidays


def is_nse_market_open(
    ts: Optional[dt.datetime] = None,
    holidays_path: Optional[Path] = None,
) -> bool:
    """Return True if ts (in IST) is on an NSE trading day between 09:15 and 15:30 IST."""
    ist_dt = to_ist(ts)
    if not is_nse_trading_day(ist_dt, holidays_path=holidays_path):
        return False
    t = ist_dt.time().replace(tzinfo=None)
    return NSE_OPEN_TIME <= t <= NSE_CLOSE_TIME


def _read_symbol_list(path: Path) -> List[str]:
    if not path.exists():
        return []
    syms: List[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip().upper()
        if s and not s.startswith("#"):
            syms.append(s)
    return syms


def resolve_tier_symbols(
    tier_name: str,
    base_dir: Optional[Path] = None,
    cfg: Optional[Dict[str, Any]] = None,
) -> Optional[List[str]]:
    """Return sorted unique symbols for a configured tier, or None for full ALL NSE."""
    root = Path(base_dir) if base_dir else Path(__file__).resolve().parent
    conf = cfg or load_snapshot_config(root / "snapshot_config.json")
    tier_cfg = (conf.get("tiers") or {}).get(tier_name) or {}
    universes = [str(u) for u in (tier_cfg.get("universes") or [])]
    if not universes or "ALL" in universes:
        return None

    lists_dir = root / "docs" / "data" / "lists"
    merged: Set[str] = set()
    if "F&O" in universes:
        merged.update(_read_symbol_list(lists_dir / "fno_symbols.txt"))
    if "Liquid300" in universes:
        merged.update(_read_symbol_list(lists_dir / "liquid_mcap_300_symbols.txt"))
    if "YoungIPO" in universes:
        merged.update(_read_symbol_list(lists_dir / "young_ipo_symbols.txt"))
    return sorted(merged)


def compute_snapshot_etag(payload_bytes: bytes) -> str:
    """Compute a deterministic quoted HTTP ETag from serialized JSON bytes."""
    digest = hashlib.sha256(payload_bytes).hexdigest()[:24]
    return f'"{digest}"'


def extract_data_as_of_utc(summary_payload: Dict[str, Any], fallback_utc: dt.datetime) -> dt.datetime:
    """Determine latest underlying bar timestamp across results, falling back safely."""
    latest: Optional[dt.datetime] = None
    results = summary_payload.get("results") or {}
    if isinstance(results, dict):
        for tf_obj in results.values():
            if not isinstance(tf_obj, dict):
                continue
            for bucket in ("breakouts", "watchlist", "near_misses"):
                for row in tf_obj.get(bucket) or []:
                    if not isinstance(row, dict):
                        continue
                    ts_raw = str(row.get("timestamp") or "").strip()
                    if not ts_raw:
                        continue
                    try:
                        # Bar timestamps may be naive IST ("2026-12-11 15:15") or date ("2026-12-11")
                        # Use bar END time (not open time) for delay calculation (H-12)
                        if len(ts_raw) == 10:
                            parsed = dt.datetime.strptime(ts_raw, "%Y-%m-%d").replace(
                                hour=15, minute=30, tzinfo=IST
                            )
                        else:
                            parsed = dt.datetime.fromisoformat(ts_raw)
                            if parsed.tzinfo is None:
                                parsed = parsed.replace(tzinfo=IST)
                            tf_key = str(row.get("timeframe") or "").lower()
                            if tf_key == "15m":
                                parsed = parsed + dt.timedelta(minutes=15)
                            elif tf_key == "1h":
                                parsed = parsed + dt.timedelta(hours=1)
                        cand_utc = parsed.astimezone(UTC)
                        if latest is None or cand_utc > latest:
                            latest = cand_utc
                    except ValueError:
                        continue
    if latest is not None and latest <= fallback_utc:
        return latest
    return fallback_utc


def build_snapshot_payloads(
    summary_payload: Dict[str, Any],
    tier_name: str,
    cfg: Optional[Dict[str, Any]] = None,
    now_utc: Optional[dt.datetime] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Build (snapshot_summary, snapshot_priority) payloads preserving existing data contracts."""
    conf = cfg or load_snapshot_config()
    now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
    gen_utc_str = str(summary_payload.get("generated_at_utc") or format_utc_iso(now))
    gen_utc = parse_utc_iso(gen_utc_str) or now
    gen_ist = gen_utc.astimezone(IST)

    data_as_of_utc = extract_data_as_of_utc(summary_payload, fallback_utc=gen_utc)
    data_as_of_ist = data_as_of_utc.astimezone(IST)

    delay_s = int(conf.get("delay_seconds", 360))
    stale_s = int(conf.get("stale_after_seconds", 2700))
    scan_status = str(summary_payload.get("scan_status", "ok"))

    # Never label delayed/stale/fallback data as LIVE
    public_status = "DELAYED" if scan_status == "ok" else "STALE"

    priority_body: Dict[str, Any] = {
        "schema_version": 1,
        "tier": tier_name,
        "status": public_status,
        "scan_status": scan_status,
        "generated_at_ist": gen_ist.strftime("%Y-%m-%d %H:%M IST"),
        "generated_at_utc": format_utc_iso(gen_utc),
        "data_as_of_ist": data_as_of_ist.strftime("%Y-%m-%d %H:%M IST"),
        "data_as_of_utc": format_utc_iso(data_as_of_utc),
        "delay_seconds": delay_s,
        "stale_after_seconds": stale_s,
        "is_holiday": bool(summary_payload.get("is_holiday", False)),
        "timeframes": summary_payload.get("timeframes") or ["1w", "1d", "1h", "15m"],
        "universe_counts": summary_payload.get("universe_counts") or {},
        "evaluated_count": int(summary_payload.get("evaluated_count", 0)),
        "skipped_count": int(summary_payload.get("skipped_count", 0)),
        "early_entries": summary_payload.get("early_entries") or [],
        "rules": summary_payload.get("rules") or {},
        "results": summary_payload.get("results") or {},
        "recent_signals": summary_payload.get("recent_signals") or [],
    }
    prio_bytes = json.dumps(priority_body, separators=(",", ":"), sort_keys=True).encode("utf-8")
    prio_etag = compute_snapshot_etag(prio_bytes)
    priority_body["etag"] = prio_etag
    priority_body["version"] = prio_etag.strip('"')

    tf_counts: Dict[str, Dict[str, int]] = {}
    for tf, tf_obj in (priority_body["results"] or {}).items():
        if isinstance(tf_obj, dict):
            tf_counts[str(tf)] = {
                "breakouts": len(tf_obj.get("breakouts") or []),
                "watchlist": len(tf_obj.get("watchlist") or []),
                "near_misses": len(tf_obj.get("near_misses") or []),
            }

    summary_body: Dict[str, Any] = {
        "schema_version": 1,
        "tier": tier_name,
        "status": public_status,
        "scan_status": scan_status,
        "generated_at_ist": priority_body["generated_at_ist"],
        "generated_at_utc": priority_body["generated_at_utc"],
        "data_as_of_ist": priority_body["data_as_of_ist"],
        "data_as_of_utc": priority_body["data_as_of_utc"],
        "delay_seconds": delay_s,
        "stale_after_seconds": stale_s,
        "is_holiday": priority_body["is_holiday"],
        "universe_counts": priority_body["universe_counts"],
        "evaluated_count": priority_body["evaluated_count"],
        "skipped_count": priority_body["skipped_count"],
        "tf_counts": tf_counts,
        "priority_etag": prio_etag,
        "priority_version": priority_body["version"],
    }
    sum_bytes = json.dumps(summary_body, separators=(",", ":"), sort_keys=True).encode("utf-8")
    sum_etag = compute_snapshot_etag(sum_bytes)
    summary_body["etag"] = sum_etag
    summary_body["version"] = sum_etag.strip('"')
    return summary_body, priority_body


def write_snapshot_files(
    output_dir: Path,
    summary_payload: Dict[str, Any],
    tier_name: str,
    cfg: Optional[Dict[str, Any]] = None,
    now_utc: Optional[dt.datetime] = None,
) -> Dict[str, Path]:
    """Write snapshot_summary.json and snapshot_priority.json into output_dir."""
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    snap_sum, snap_prio = build_snapshot_payloads(
        summary_payload=summary_payload,
        tier_name=tier_name,
        cfg=cfg,
        now_utc=now_utc,
    )
    sum_path = out / "snapshot_summary.json"
    prio_path = out / "snapshot_priority.json"
    sum_path.write_text(json.dumps(snap_sum, separators=(",", ":")), encoding="utf-8")
    prio_path.write_text(json.dumps(snap_prio, separators=(",", ":")), encoding="utf-8")
    return {"snapshot_summary": sum_path, "snapshot_priority": prio_path}


def can_publish_to_public(
    snapshot_meta: Dict[str, Any],
    now_utc: Optional[dt.datetime] = None,
    delay_seconds: int = 360,
) -> Tuple[bool, str]:
    """Server-side delay enforcement: reject publishing anything newer than delay_seconds."""
    if str(snapshot_meta.get("scan_status", "ok")) != "ok":
        return False, "scan_status_not_ok"
    data_as_of = parse_utc_iso(str(snapshot_meta.get("data_as_of_utc") or ""))
    if data_as_of is None:
        return False, "missing_data_as_of_utc"
    now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
    age_s = (now - data_as_of).total_seconds()
    if age_s < float(delay_seconds):
        return False, f"too_fresh:{age_s:.1f}s<{delay_seconds}s"
    return True, "ok"


def is_snapshot_stale(
    snapshot_meta: Dict[str, Any],
    now_utc: Optional[dt.datetime] = None,
    stale_after_seconds: int = 2700,
) -> bool:
    """Return True if snapshot data_as_of_utc is older than stale_after_seconds or scan failed."""
    if str(snapshot_meta.get("scan_status", "ok")) != "ok":
        return True
    data_as_of = parse_utc_iso(str(snapshot_meta.get("data_as_of_utc") or ""))
    if data_as_of is None:
        return True
    now = (now_utc or dt.datetime.now(UTC)).astimezone(UTC)
    return (now - data_as_of).total_seconds() > float(stale_after_seconds)


def _sign_s3_v4(
    method: str,
    host: str,
    canonical_uri: str,
    payload: bytes,
    access_key: str,
    secret_key: str,
    amz_date: str,
    date_stamp: str,
    extra_headers: Optional[Dict[str, str]] = None,
) -> Dict[str, str]:
    """Build AWS Signature Version 4 headers for Cloudflare R2 S3 API."""
    payload_hash = hashlib.sha256(payload).hexdigest()
    headers = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if extra_headers:
        for k, v in extra_headers.items():
            headers[k.lower()] = v

    sorted_keys = sorted(headers.keys())
    canonical_headers = "".join(f"{k}:{headers[k].strip()}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)
    canonical_request = "\n".join([
        method.upper(),
        canonical_uri,
        "",
        canonical_headers,
        signed_headers,
        payload_hash,
    ])
    credential_scope = f"{date_stamp}/auto/s3/aws4_request"
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        credential_scope,
        hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
    ])

    def _hmac(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()

    k_date = _hmac(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _hmac(k_date, "auto")
    k_service = _hmac(k_region, "s3")
    k_signing = _hmac(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    auth = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    out = dict(headers)
    out["Authorization"] = auth
    return out


def upload_bytes_to_r2(
    bucket: str,
    key: str,
    body: bytes,
    account_id: str,
    access_key: str,
    secret_key: str,
    content_type: str = "application/json",
    cache_control: str = "public, max-age=60, stale-while-revalidate=300",
    timeout: int = 20,
) -> int:
    """Upload bytes to Cloudflare R2 S3 endpoint using stdlib SigV4."""
    host = f"{account_id}.r2.cloudflarestorage.com"
    clean_key = key.lstrip("/")
    canonical_uri = f"/{bucket}/{clean_key}"
    now = dt.datetime.now(UTC)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    headers = _sign_s3_v4(
        method="PUT",
        host=host,
        canonical_uri=canonical_uri,
        payload=body,
        access_key=access_key,
        secret_key=secret_key,
        amz_date=amz_date,
        date_stamp=date_stamp,
        extra_headers={
            "content-type": content_type,
            "cache-control": cache_control,
        },
    )
    url = f"https://{host}{canonical_uri}"
    req = urllib.request.Request(url, data=body, method="PUT", headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return int(resp.status)


def publish_snapshots_to_r2(
    snapshot_dir: Path,
    cfg: Optional[Dict[str, Any]] = None,
    now_utc: Optional[dt.datetime] = None,
    uploader=upload_bytes_to_r2,
) -> Dict[str, Any]:
    """Publish snapshot files to R2 public prefix if enabled and delay-eligible."""
    conf = cfg or load_snapshot_config()
    if not conf.get("PUBLIC_DELAYED_ENABLED", False):
        return {"published": False, "reason": "PUBLIC_DELAYED_ENABLED_off"}

    sum_path = Path(snapshot_dir) / "snapshot_summary.json"
    prio_path = Path(snapshot_dir) / "snapshot_priority.json"
    if not sum_path.exists() or not prio_path.exists():
        return {"published": False, "reason": "missing_snapshot_files"}

    sum_meta = json.loads(sum_path.read_text(encoding="utf-8"))
    delay_s = int(conf.get("delay_seconds", 360))
    ok, reason = can_publish_to_public(sum_meta, now_utc=now_utc, delay_seconds=delay_s)
    if not ok:
        return {"published": False, "reason": reason}

    account_id = (os.environ.get("R2_ACCOUNT_ID") or os.environ.get("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    access_key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
    if not (account_id and access_key and secret_key):
        return {"published": False, "reason": "missing_r2_credentials"}

    bucket = str(conf.get("r2_bucket", "tight-coil-snapshots"))
    prefix = str(conf.get("r2_public_prefix", "public")).strip("/")
    statuses = {}
    for fname, fpath in (("snapshot_summary.json", sum_path), ("snapshot_priority.json", prio_path)):
        key = f"{prefix}/{fname}" if prefix else fname
        statuses[key] = uploader(
            bucket=bucket,
            key=key,
            body=fpath.read_bytes(),
            account_id=account_id,
            access_key=access_key,
            secret_key=secret_key,
        )
    return {"published": True, "reason": "ok", "statuses": statuses}
