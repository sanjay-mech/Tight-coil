from __future__ import annotations

import json
import logging
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import telegram_status
from providers import SecretRedactionFilter

IST = timezone(timedelta(hours=5, minutes=30))
ROOT = Path(__file__).resolve().parent.parent


def test_status_writer_redacts_fake_token_and_chat_id(tmp_path, monkeypatch, caplog):
    fake_token = "987654321:FakeTelegramTokenForTest_0123456789abcde"
    fake_chat_id = "-1009988776655"
    fake_admin_id = "1122334455"
    status_path = tmp_path / "telegram_status.json"

    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", fake_token)
    monkeypatch.setenv("TELEGRAM_CHAT_ID", fake_chat_id)
    monkeypatch.setenv("TELEGRAM_ADMIN_CHAT_ID", fake_admin_id)

    def _boom_post(url, json=None, timeout=15):
        raise RuntimeError(f"POST https://api.telegram.org/bot{fake_token}/sendMessage failed for chat_id={fake_chat_id}")

    root_logger = logging.getLogger("screener.telegram_status")
    flt = SecretRedactionFilter()
    root_logger.addFilter(flt)
    try:
        with caplog.at_level(logging.WARNING, logger="screener.telegram_status"):
            ok = telegram_status.send_telegram_with_status(
                "Hello test",
                kind="breakout",
                status_path=status_path,
                post_fn=_boom_post,
            )
    finally:
        root_logger.removeFilter(flt)

    assert ok is False

    raw = status_path.read_text(encoding="utf-8")
    assert fake_token not in raw
    assert fake_chat_id not in raw
    assert fake_admin_id not in raw

    data = json.loads(raw)
    assert set(data.keys()) == {
        "public_channel_configured",
        "private_chat_configured",
        "last_send_at",
        "last_send_kind",
        "last_send_ok",
        "last_error_code",
        "sent_today",
        "failed_today",
        "generated_at",
    }
    assert data["public_channel_configured"] is True
    assert data["private_chat_configured"] is True
    assert data["last_send_kind"] == "breakout"
    assert data["last_send_ok"] is False
    assert data["last_error_code"] == "network"
    assert data["failed_today"] == 1
    assert data["sent_today"] == 0

    for rec in caplog.records:
        msg = rec.getMessage()
        assert fake_token not in msg
        assert fake_chat_id not in msg


def test_private_test_without_admin_chat_records_no_private_chat(tmp_path, monkeypatch):
    status_path = tmp_path / "telegram_status.json"
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "987654321:FakeTelegramTokenForTest_0123456789abcde")
    monkeypatch.delenv("TELEGRAM_CHAT_ID", raising=False)
    monkeypatch.delenv("TELEGRAM_ADMIN_CHAT_ID", raising=False)

    called = {"count": 0}

    def _never_post(*args, **kwargs):
        called["count"] += 1
        raise AssertionError("post_fn should not be called when TELEGRAM_ADMIN_CHAT_ID is missing")

    res = telegram_status.send_private_test_message(status_path=status_path, post_fn=_never_post)
    assert res["sent"] is False
    assert res["last_error_code"] == "no_private_chat"
    assert called["count"] == 0

    data = json.loads(status_path.read_text(encoding="utf-8"))
    assert data["private_chat_configured"] is False
    assert data["last_send_kind"] == "test"
    assert data["last_send_ok"] is False
    assert data["last_error_code"] == "no_private_chat"
    assert data["failed_today"] == 1


def test_refresh_without_send_preserves_last_send_fields(tmp_path, monkeypatch):
    status_path = tmp_path / "telegram_status.json"
    now = datetime(2026, 12, 14, 15, 20, 0, tzinfo=IST)
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123456789:FakeTelegramTokenForTest_0123456789abcde")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "-100111222333")
    monkeypatch.delenv("TELEGRAM_ADMIN_CHAT_ID", raising=False)

    telegram_status.record_send_attempt(
        status_path=status_path,
        kind="digest",
        ok=True,
        error_code=None,
        now_ist_dt=now,
    )
    later = now + timedelta(minutes=30)
    refreshed = telegram_status.refresh_status_without_send(status_path=status_path, now_ist_dt=later)

    assert refreshed["last_send_at"] == now.isoformat(timespec="seconds")
    assert refreshed["last_send_kind"] == "digest"
    assert refreshed["last_send_ok"] is True
    assert refreshed["last_error_code"] is None
    assert refreshed["sent_today"] == 1
    assert refreshed["failed_today"] == 0
    assert refreshed["generated_at"] == later.isoformat(timespec="seconds")


def test_daily_counters_reset_on_new_ist_day(tmp_path, monkeypatch):
    status_path = tmp_path / "telegram_status.json"
    day1 = datetime(2026, 12, 14, 23, 50, 0, tzinfo=IST)
    day2 = datetime(2026, 12, 15, 9, 15, 0, tzinfo=IST)
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123456789:FakeTelegramTokenForTest_0123456789abcde")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "-100111222333")

    telegram_status.record_send_attempt(status_path=status_path, kind="breakout", ok=True, now_ist_dt=day1)
    telegram_status.record_send_attempt(
        status_path=status_path, kind="breakout", ok=False, error_code="429", now_ist_dt=day1
    )
    res_day2 = telegram_status.record_send_attempt(status_path=status_path, kind="digest", ok=True, now_ist_dt=day2)

    assert res_day2["sent_today"] == 1
    assert res_day2["failed_today"] == 0


def test_no_telegram_tokens_in_docs_or_tracked_files():
    token_rx = re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{35}\b")
    url_rx = re.compile(r"api\.telegram\.org/bot\d{8,}:[A-Za-z0-9_-]{30,}")
    tracked = subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True).splitlines()
    candidates = {ROOT / f for f in tracked} | {p for p in (ROOT / "docs").rglob("*") if p.is_file()}
    for path in candidates:
        if not path.is_file() or path.suffix.lower() in {".png", ".jpg", ".ico", ".parquet", ".woff2"}:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        assert not token_rx.search(text), f"Telegram token pattern found in {path}"
        assert not url_rx.search(text), f"Telegram bot URL token found in {path}"


def test_admin_page_and_promotions_have_no_credential_fields():
    html = (ROOT / "docs" / "hashvika.html").read_text(encoding="utf-8")
    assert "TELEGRAM_BOT_TOKEN" in html  # only in setup instructions text
    for forbidden_id in ("tgBotToken", "tgToken", "tgChatId", "tgAdminChatId", "telegram_bot_token"):
        assert forbidden_id not in html

    promos = json.loads((ROOT / "docs" / "data" / "promotions.json").read_text(encoding="utf-8"))
    raw = json.dumps(promos).lower()
    assert "bot_token" not in raw
    assert "chat_id" not in raw
