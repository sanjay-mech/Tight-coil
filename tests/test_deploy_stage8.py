import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import admin_realtime as ar


def test_deploy_files_and_config_invariants():
    dockerfile = Path("deploy/Dockerfile").read_text(encoding="utf-8")
    compose = Path("deploy/docker-compose.yml").read_text(encoding="utf-8")
    nginx = Path("deploy/nginx/tradematrix.conf").read_text(encoding="utf-8")
    env_ex = Path("deploy/.env.example").read_text(encoding="utf-8")

    assert "STOPSIGNAL SIGTERM" in dockerfile
    assert "USER appuser" in dockerfile
    assert "/healthz" in dockerfile

    assert "tradematrix-admin:" in compose
    assert "nginx:" in compose
    assert "redis" not in compose.lower() or "omitted" in compose.lower()
    assert "restart: unless-stopped" in compose
    assert "stop_grace_period:" in compose

    assert "TLSv1.2 TLSv1.3" in nginx
    assert "/api/admin/" in nginx
    assert "https://trade-matrix.pages.dev" in env_ex
    assert "ADMIN_API_SECRET=" in env_ex


def test_local_server_health_readiness_cors_and_graceful_shutdown():
    httpd, state = ar.create_admin_server(
        host="127.0.0.1",
        port=0,
        admin_secret="stage8_test_secret",
        allowed_origins=["https://trade-matrix.pages.dev"],
    )
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        # 1. /healthz and /readyz return 200
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=5) as r1:
            assert r1.status == 200
            assert json.loads(r1.read().decode()) == {"status": "alive"}

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/readyz", timeout=5) as r2:
            assert r2.status == 200
            assert json.loads(r2.read().decode()) == {"status": "ready"}

        # 2. Unauthenticated /api/admin/realtime -> 401
        req_noauth = urllib.request.Request(f"http://127.0.0.1:{port}/api/admin/realtime")
        try:
            urllib.request.urlopen(req_noauth, timeout=5)
            assert False, "Expected 401"
        except urllib.error.HTTPError as e:
            assert e.code == 401

        # 3. Authorized + allowed origin -> 200 with CORS header
        req_ok = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/admin/realtime",
            headers={
                "Authorization": "Bearer stage8_test_secret",
                "Origin": "https://trade-matrix.pages.dev",
            },
        )
        with urllib.request.urlopen(req_ok, timeout=5) as r3:
            assert r3.status == 200
            assert r3.headers.get("Access-Control-Allow-Origin") == "https://trade-matrix.pages.dev"
            body = json.loads(r3.read().decode())
            assert body["label"] == "REAL-TIME (ADMIN)"

        # 4. Disallowed origin -> no Access-Control-Allow-Origin
        req_evil = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/admin/realtime",
            headers={
                "Authorization": "Bearer stage8_test_secret",
                "Origin": "https://evil.example.com",
            },
        )
        with urllib.request.urlopen(req_evil, timeout=5) as r4:
            assert r4.status == 200
            assert r4.headers.get("Access-Control-Allow-Origin") is None

        # 5. Graceful shutdown state -> /healthz and /readyz return 503
        state["shutting_down"] = True
        for ep in ("/healthz", "/readyz"):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}{ep}", timeout=5)
                assert False, f"Expected 503 on {ep}"
            except urllib.error.HTTPError as e:
                assert e.code == 503
    finally:
        httpd.shutdown()
        httpd.server_close()
        t.join(timeout=2)
