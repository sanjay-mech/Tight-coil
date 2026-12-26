import datetime as dt
from pathlib import Path

from admin_realtime import is_authorized_bearer
from transcripts_export import _is_allowed_nse_pdf_url, _parse_an_date


def test_dockerfile_copies_required_modules_h56():
    text = Path("deploy/Dockerfile").read_text(encoding="utf-8")
    copy_lines = [ln for ln in text.splitlines() if ln.strip().startswith("COPY") and "admin_realtime.py" in ln]
    assert copy_lines, "Expected COPY line containing admin_realtime.py"
    joined = " ".join(copy_lines)
    for mod in ("observability.py", "screener_backtest.py"):
        assert mod in joined, f"Missing {mod} in Dockerfile COPY"


def test_bearer_token_non_ascii_and_bounds_m46():
    assert is_authorized_bearer("Bearer valid-token-123", "valid-token-123") is True
    assert is_authorized_bearer("Bearer wrong", "valid-token-123") is False
    # Non-ASCII bearer must fail closed (False), never raise TypeError
    assert is_authorized_bearer("Bearer café-tökén", "valid-token-123") is False
    assert is_authorized_bearer("Bearer " + "a" * 600, "a" * 600) is False
    assert is_authorized_bearer("", "valid-token-123") is False
    assert is_authorized_bearer("Basic abc", "abc") is False


def test_transcript_url_allowlist_h45():
    assert _is_allowed_nse_pdf_url("https://nsearchives.nseindia.com/corporate/ABC_123.pdf") is True
    assert _is_allowed_nse_pdf_url("https://www.nseindia.com/docs/earnings.pdf") is True
    assert _is_allowed_nse_pdf_url("http://nsearchives.nseindia.com/corporate/ABC.pdf") is False
    assert _is_allowed_nse_pdf_url("https://evil.example.com/corporate/ABC.pdf") is False
    assert _is_allowed_nse_pdf_url("https://nseindia.com.evil.com/ABC.pdf") is False
    assert _is_allowed_nse_pdf_url("javascript:alert(1)") is False
    assert _is_allowed_nse_pdf_url("https://nsearchives.nseindia.com/corporate/ABC.html") is False


def test_transcript_date_only_format_m48():
    assert _parse_an_date("26-Dec-2026") == dt.date(2026, 12, 26)
    assert _parse_an_date("26-Dec-2026 14:30") == dt.date(2026, 12, 26)
    assert _parse_an_date("26-Dec-2026 14:30:05") == dt.date(2026, 12, 26)
    assert _parse_an_date("2026-12-26") == dt.date(2026, 12, 26)
    assert _parse_an_date("") is None
