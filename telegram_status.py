"""Safe Telegram bot status recorder for docs/data/telegram_status.json.

Never stores, logs, or returns bot tokens, chat IDs, usernames, API URLs, or response bodies.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
from pathlib import Path
from typing import Any, Callable, Dict, Optional
from zoneinfo import ZoneInfo

import requests

from providers import SecretRedactionFilter, install_secret_redaction_filter, register_secret

IST = ZoneInfo("Asia/Kolkata")
VALID_KINDS = ("breakout", "digest", "close_wrap", "watchlist", "fii_dii", "test")
log = logging.getLogger("screener.telegram_status")
install_secret_redaction_filter()


def _now_ist() -> dt.datetime:
    return dt.datetime.now(IST)


def _iso_ist(ts: Optional[dt.datetime] = None) -> str:
    d = (ts or _now_ist()).astimezone(IST)
    return d.isoformat(timespec="seconds")


def _ist_date_from_iso(iso_str: Optional[str]) -> str:
    raw = str(iso_str or "").strip()
    if len(raw) >= 10 and raw[4] == "-" and raw[7] == "-":
        return raw[:10]
    return ""


def _config_flags() -> Dict[str, bool]:
    tok = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    pub_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    priv_chat = os.environ.get("TELEGRAM_ADMIN_CHAT_ID", "").strip()
    for sec in (tok, pub_chat, priv_chat):
        if sec:
            register_secret(sec)
    return {
        "public_channel_configured": bool(tok and pub_chat),
        "private_chat_configured": bool(tok and priv_chat),
    }


def load_telegram_status(status_path: Path) -> Dict[str, Any]:
    """Load existing telegram_status.json or return clean default structure."""
    flags = _config_flags()
    base: Dict[str, Any] = {
        "public_channel_configured": flags["public_channel_configured"],
        "private_chat_configured": flags["private_chat_configured"],
        "last_send_at": None,
        "last_send_kind": None,
        "last_send_ok": None,
        "last_error_code": None,
        "sent_today": 0,
        "failed_today": 0,
        "generated_at": _iso_ist(),
    }
    p = Path(status_path)
    if p.exists():
        try:
            old = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                for k in ("last_send_at", "last_send_kind", "last_send_ok", "last_error_code"):
                    if k in old:
                        base[k] = old[k]
                today_ymd = _now_ist().strftime("%Y-%m-%d")
                prev_ymd = _ist_date_from_iso(old.get("generated_at") or old.get("last_send_at"))
                if prev_ymd == today_ymd:
                    base["sent_today"] = max(0, int(old.get("sent_today") or 0))
                    base["failed_today"] = max(0, int(old.get("failed_today") or 0))
        except Exception:
            pass
    return base


def write_telegram_status(status_path: Path, payload: Dict[str, Any]) -> bool:
    """Safely write sanitized status JSON; never fails caller if write errors."""
    allowed_keys = (
        "public_channel_configured",
        "private_chat_configured",
        "last_send_at",
        "last_send_kind",
        "last_send_ok",
        "last_error_code",
        "sent_today",
        "failed_today",
        "generated_at",
    )
    sanitized = {k: payload.get(k) for k in allowed_keys}
    try:
        p = Path(status_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(sanitized, separators=(",", ":")), encoding="utf-8")
        return True
    except Exception as exc:
        log.warning("Could not write telegram_status.json: %s", SecretRedactionFilter.redact_text(str(exc)))
        return False


def refresh_status_without_send(status_path: Path, now_ist_dt: Optional[dt.datetime] = None) -> Dict[str, Any]:
    """Update configuration flags and generated_at while preserving last_send_*."""
    st = load_telegram_status(status_path)
    flags = _config_flags()
    st["public_channel_configured"] = flags["public_channel_configured"]
    st["private_chat_configured"] = flags["private_chat_configured"]
    st["generated_at"] = _iso_ist(now_ist_dt)
    write_telegram_status(status_path, st)
    return st


def record_send_attempt(
    status_path: Path,
    kind: str,
    ok: bool,
    error_code: Optional[str] = None,
    now_ist_dt: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Record one Telegram send attempt into docs/data/telegram_status.json."""
    st = load_telegram_status(status_path)
    now_dt = (now_ist_dt or _now_ist()).astimezone(IST)
    today_ymd = now_dt.strftime("%Y-%m-%d")
    prev_ymd = _ist_date_from_iso(st.get("generated_at") or st.get("last_send_at"))
    if prev_ymd != today_ymd:
        st["sent_today"] = 0
        st["failed_today"] = 0

    flags = _config_flags()
    st["public_channel_configured"] = flags["public_channel_configured"]
    st["private_chat_configured"] = flags["private_chat_configured"]
    st["last_send_at"] = _iso_ist(now_dt)
    st["last_send_kind"] = kind if kind in VALID_KINDS else "breakout"
    st["last_send_ok"] = bool(ok)
    st["last_error_code"] = None if ok else (str(error_code or "unknown")[:32])
    if ok:
        st["sent_today"] = int(st.get("sent_today") or 0) + 1
    else:
        st["failed_today"] = int(st.get("failed_today") or 0) + 1
    st["generated_at"] = _iso_ist(now_dt)
    write_telegram_status(status_path, st)
    return st


def _send_telegram_http(
    token: str,
    chat_id: str,
    text: str,
    post_fn: Callable[..., Any] = requests.post,
    parse_mode: Optional[str] = None,
) -> tuple[bool, Optional[str]]:
    """Send message to Telegram Bot API; return (ok, sanitized_error_code)."""
    register_secret(token)
    register_secret(chat_id)
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload: Dict[str, Any] = {"chat_id": chat_id, "text": text, "disable_web_page_preview": True}
    if parse_mode:
        payload["parse_mode"] = parse_mode
    try:
        resp = post_fn(
            url,
            json=payload,
            timeout=15,
        )
        code = int(getattr(resp, "status_code", 0) or 0)
        if 200 <= code < 300:
            return True, None
        return False, str(code)
    except Exception as exc:
        log.warning("Telegram send error: %s", SecretRedactionFilter.redact_text(str(exc)))
        return False, "network"


def send_telegram_with_status(
    text: str,
    kind: str,
    status_path: Path,
    private_only: bool = False,
    post_fn: Callable[..., Any] = requests.post,
    parse_mode: Optional[str] = None,
) -> bool:
    """Send Telegram alert (public or private) and update telegram_status.json safely."""
    tok = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    pub_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    priv_chat = os.environ.get("TELEGRAM_ADMIN_CHAT_ID", "").strip()
    for sec in (tok, pub_chat, priv_chat):
        if sec:
            register_secret(sec)

    if private_only:
        if not tok or not priv_chat:
            record_send_attempt(status_path, kind=kind, ok=False, error_code="no_private_chat")
            return False
        ok, err_code = _send_telegram_http(tok, priv_chat, text, post_fn=post_fn, parse_mode=parse_mode)
        record_send_attempt(status_path, kind=kind, ok=ok, error_code=err_code)
        return ok

    if not tok or not pub_chat:
        refresh_status_without_send(status_path)
        return False
    ok, err_code = _send_telegram_http(tok, pub_chat, text, post_fn=post_fn, parse_mode=parse_mode)
    record_send_attempt(status_path, kind=kind, ok=ok, error_code=err_code)
    return ok


def send_private_test_message(
    status_path: Path,
    post_fn: Callable[..., Any] = requests.post,
) -> Dict[str, Any]:
    """Send 'Test message from TradeMatrix admin' to TELEGRAM_ADMIN_CHAT_ID only."""
    ok = send_telegram_with_status(
        text="Test message from TradeMatrix admin",
        kind="test",
        status_path=status_path,
        private_only=True,
        post_fn=post_fn,
    )
    return load_telegram_status(status_path) | {"sent": ok}
