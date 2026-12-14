import io
import json
import logging
import subprocess
from pathlib import Path

import admin_realtime as ar
import observability as obs
from providers import install_secret_redaction_filter, register_secret


def test_structured_json_logging_with_correlation_id_and_redaction():
    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.setFormatter(obs.JsonStructuredFormatter())
    lg = logging.getLogger("screener.stage9_test")
    lg.setLevel(logging.INFO)
    lg.addHandler(handler)
    install_secret_redaction_filter()
    try:
        register_secret("STAGE9_SECRET_ABC123")
        cid = obs.new_correlation_id()
        lg.info("Processing token=STAGE9_SECRET_ABC123", extra={"correlation_id": cid})
        parsed = json.loads(buf.getvalue().strip())
        assert parsed["correlation_id"] == cid
        assert "STAGE9_SECRET_ABC123" not in parsed["message"]
        assert "[REDACTED]" in parsed["message"]
    finally:
        lg.removeHandler(handler)


def test_metrics_alerts_rate_limit_and_input_validation():
    reg = obs.MetricsRegistry()
    reg.set("provider_authenticated", True)
    reg.set("provider_connected", False)
    reg.set("snapshot_age_s", 3600)
    reg.set("tick_age_s", 180)
    reg.set("scan_status", "failed")
    reg.set("deploy_status", "failed")

    alerts = obs.evaluate_operational_alerts(reg.snapshot())
    codes = {a["code"] for a in alerts}
    assert {"STALE_DATA", "STALE_TICK", "FEED_DISCONNECT", "SCAN_FAILED", "DEPLOY_FAILED"} <= codes

    # Rate limiter + input validation in handle_http_request
    engine = ar.RealtimeCandleEngine()
    scanner = ar.AdminLiveScanner()
    limiter = obs.SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, now_fn=lambda: 100.0)
    hdrs = {"Authorization": "Bearer sec123"}

    c_bad, b_bad = ar.handle_http_request(
        "GET", "/api/admin/realtime?symbol=<script>", hdrs, "sec123", engine, scanner, rate_limiter=limiter, client_ip="1.2.3.4"
    )
    assert c_bad == 400 and b_bad["error"] == "invalid_symbol_format"

    c_ok, _ = ar.handle_http_request(
        "GET", "/api/admin/metrics", hdrs, "sec123", engine, scanner, rate_limiter=limiter, client_ip="1.2.3.4", metrics=reg
    )
    assert c_ok == 200

    # 3rd request from same IP hits 429 Too Many Requests
    c_lim, _ = ar.handle_http_request(
        "GET", "/api/admin/realtime", hdrs, "sec123", engine, scanner, rate_limiter=limiter, client_ip="1.2.3.4", metrics=reg
    )
    assert c_lim == 429
    assert reg.snapshot()["rate_limit_blocked"] == 1


def test_worker_cors_requires_allowed_origin_and_blocks_wildcard():
    worker_js = Path("worker/src/index.js").read_text(encoding="utf-8")
    script = f"""
    const assert = require('node:assert/strict');
    {worker_js.split('export default')[0]}
    assert.deepEqual(allowedOriginList({{}}), []);
    assert.deepEqual(allowedOriginList({{ ALLOWED_ORIGIN: '*' }}), []);
    assert.deepEqual(allowedOriginList({{ ALLOWED_ORIGIN: 'https://trade-matrix.pages.dev' }}), ['https://trade-matrix.pages.dev']);
    assert.equal(isOriginAllowed({{ headers: new Map([['Origin', 'https://evil.com']]) }}, {{}}), false);
    assert.equal(isOriginAllowed({{ headers: new Map([['Origin', 'https://trade-matrix.pages.dev']]) }}, {{ ALLOWED_ORIGIN: 'https://trade-matrix.pages.dev' }}), true);
    console.log('OK');
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, proc.stderr
