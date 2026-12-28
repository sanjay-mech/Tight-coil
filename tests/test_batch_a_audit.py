from __future__ import annotations

import datetime as dt
import json
import logging
from pathlib import Path
from unittest.mock import MagicMock

import pandas as pd

import observability
import sector_export
import transcripts_export

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_m37_expanded_secret_patterns():
    text = (REPO_ROOT / ".github" / "workflows" / "security-check.yml").read_text(encoding="utf-8")
    try:
        import yaml  # optional in minimal CI environment

        yaml.safe_load(text)
    except ImportError:
        pass
    for label in ("github_token", "google_api_key", "slack_token", "stripe_live_key"):
        assert label in text


def test_m53_correlation_id_sanitized_and_rate_limiter_bounded():
    fmt = observability.JsonStructuredFormatter()
    rec = logging.LogRecord("t", logging.INFO, "", 1, "hello", (), None)
    rec.correlation_id = "bad id/with spaces\n" + ("x" * 100)
    data = json.loads(fmt.format(rec))
    assert len(data["correlation_id"]) <= 64
    assert " " not in data["correlation_id"]
    assert "\n" not in data["correlation_id"]

    t = [100.0]
    rl = observability.SlidingWindowRateLimiter(max_requests=5, window_seconds=10.0, now_fn=lambda: t[0], max_keys=10)
    for i in range(10):
        ok, _ = rl.allow(f"k{i}")
        assert ok is True
    # At max_keys with no expired keys, new key must fail closed
    ok, rem = rl.allow("overflow")
    assert ok is False and rem == 0
    # After window elapses, stale keys are pruned and new key succeeds
    t[0] = 200.0
    ok2, _ = rl.allow("overflow")
    assert ok2 is True


def test_m56_empty_liquid_symbols_fails_closed():
    idx = pd.date_range("2025-11-01", periods=30, freq="B")
    df = pd.DataFrame({"AAA": range(100, 130), "BBB": range(200, 230)}, index=idx)
    out = sector_export.compute_ipo_vs_main_payload(df, str(idx[-1])[:10], liquid_symbols=set())
    assert out["tests"] == []
    assert out["verdict"] == "Even"


def test_m49_rejects_future_cache_and_preserves_on_pdf_fail(tmp_path: Path):
    future_date = (dt.date.today() + dt.timedelta(days=5)).isoformat()
    cache_path = tmp_path / "TCS.json"
    old_good = {
        "symbol": "TCS",
        "url": "https://nsearchives.nseindia.com/corporate/tcs.pdf",
        "fetched_at": future_date,
        "key_lines": ["Existing good line"],
    }
    cache_path.write_text(json.dumps(old_good), encoding="utf-8")

    # Mock NSE API returning a PDF filing whose download fails
    r_api = MagicMock()
    r_api.raise_for_status.return_value = None
    r_api.json.return_value = [
        {
            "desc": "Transcript of earnings call",
            "attchmntFile": "https://nsearchives.nseindia.com/corporate/new.pdf",
            "an_dt": dt.date.today().strftime("%d-%b-%Y"),
        }
    ]
    r_pdf = MagicMock()
    r_pdf.status_code = 500
    r_pdf.raise_for_status.side_effect = RuntimeError("PDF down")

    sess = MagicMock()
    sess.get.side_effect = [r_api, r_pdf]

    res = transcripts_export.fetch_symbol_transcript("TCS", cache_dir=tmp_path, session=sess)
    # Must NOT have returned cached entry directly (it fetched), AND must preserve old good cache on PDF error
    assert sess.get.call_count == 2
    assert res == old_good
    assert json.loads(cache_path.read_text(encoding="utf-8")) == old_good
