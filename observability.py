"""Stage 9: Structured JSON logging with correlation IDs & secret redaction,
metrics registry, operational alert evaluation, input validation, and rate limiting.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Deque, Dict, List, Optional, Tuple

from providers import SecretRedactionFilter

UTC = dt.timezone.utc
_SYMBOL_RE = re.compile(r"^[A-Z0-9&_-]{1,24}$")


def new_correlation_id() -> str:
    return uuid.uuid4().hex[:12]


class JsonStructuredFormatter(logging.Formatter):
    """Structured JSON log formatter that enforces SecretRedactionFilter on every output."""

    def format(self, record: logging.LogRecord) -> str:
        msg = SecretRedactionFilter.redact_text(record.getMessage())
        raw_corr = str(getattr(record, "correlation_id", "-"))
        # M-53: Redact and constrain correlation_id length/charset
        corr = SecretRedactionFilter.redact_text(raw_corr)[:64]
        corr = "".join(ch for ch in corr if ch.isalnum() or ch in "._:-") or "-"
        payload = {
            "ts_utc": dt.datetime.fromtimestamp(record.created, tz=UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "level": record.levelname,
            "logger": record.name,
            "correlation_id": corr,
            "message": msg,
        }
        return json.dumps(payload, separators=(",", ":"))


class MetricsRegistry:
    """Thread-safe metrics store for provider health, tick age, subscriptions, scan & snapshot age."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._data: Dict[str, Any] = {
            "provider_connected": False,
            "provider_authenticated": False,
            "tick_age_s": None,
            "subscription_count": 0,
            "scan_duration_s": None,
            "snapshot_age_s": None,
            "scan_status": "unknown",
            "deploy_status": "unknown",
            "rate_limit_blocked": 0,
        }

    def set(self, key: str, value: Any) -> None:
        with self._lock:
            self._data[key] = value

    def inc(self, key: str, delta: int = 1) -> None:
        with self._lock:
            self._data[key] = int(self._data.get(key) or 0) + delta

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._data)


def evaluate_operational_alerts(
    metrics: Dict[str, Any],
    stale_snapshot_s: float = 2700.0,
    max_tick_age_s: float = 120.0,
) -> List[Dict[str, str]]:
    """Evaluate stale data, feed disconnects, failed scans, and failed deploys."""
    alerts: List[Dict[str, str]] = []
    if metrics.get("snapshot_age_s") is not None and float(metrics["snapshot_age_s"]) > stale_snapshot_s:
        alerts.append({"code": "STALE_DATA", "severity": "warn", "detail": f"snapshot_age_s={metrics['snapshot_age_s']}"})
    if metrics.get("tick_age_s") is not None and float(metrics["tick_age_s"]) > max_tick_age_s:
        alerts.append({"code": "STALE_TICK", "severity": "warn", "detail": f"tick_age_s={metrics['tick_age_s']}"})
    if metrics.get("provider_authenticated") and not metrics.get("provider_connected"):
        alerts.append({"code": "FEED_DISCONNECT", "severity": "critical", "detail": "upstream_disconnected"})
    if str(metrics.get("scan_status", "")).lower() == "failed":
        alerts.append({"code": "SCAN_FAILED", "severity": "critical", "detail": "last_scan_failed"})
    if str(metrics.get("deploy_status", "")).lower() == "failed":
        alerts.append({"code": "DEPLOY_FAILED", "severity": "critical", "detail": "last_deploy_failed"})
    return alerts


class SlidingWindowRateLimiter:
    """In-memory per-key sliding-window rate limiter for abuse protection."""

    def __init__(
        self,
        max_requests: int = 60,
        window_seconds: float = 60.0,
        now_fn=time.monotonic,
        max_keys: int = 10000,
    ) -> None:
        self.max_requests = max(1, int(max_requests))
        self.window_seconds = max(1.0, float(window_seconds))
        self.max_keys = max(10, int(max_keys))
        self._now = now_fn
        self._lock = threading.Lock()
        self._hits: Dict[str, Deque[float]] = {}

    def allow(self, key: str) -> Tuple[bool, int]:
        """Return (allowed, remaining) for key."""
        now = float(self._now())
        cutoff = now - self.window_seconds
        with self._lock:
            # M-53: Prune expired keys when dict grows beyond max_keys
            if len(self._hits) >= self.max_keys:
                stale = [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    self._hits.pop(k, None)
                if len(self._hits) >= self.max_keys and str(key) not in self._hits:
                    return False, 0
            dq = self._hits.setdefault(str(key), deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= self.max_requests:
                return False, 0
            dq.append(now)
            return True, self.max_requests - len(dq)


def validate_symbol_param(symbol: Optional[str]) -> Tuple[bool, str]:
    """Validate optional symbol query parameter against strict allowlist."""
    if symbol is None or symbol == "":
        return True, ""
    s = str(symbol).strip().upper()
    if not _SYMBOL_RE.match(s):
        return False, "invalid_symbol_format"
    return True, s
