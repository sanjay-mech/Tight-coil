from __future__ import annotations

from pathlib import Path

import snapshot_integrity as si


def test_f10_delay_guard_exact_boundary():
    blocked = si.check_delay_guard(
        observed_utc="2026-12-27T15:30:00Z",
        release_utc="2026-12-27T15:34:59Z",
        min_delay_minutes=5.0,
    )
    assert blocked["eligible"] is False
    assert blocked["reason"] == "delay_below_minimum"

    ok = si.check_delay_guard(
        observed_utc="2026-12-27T15:30:00Z",
        release_utc="2026-12-27T15:35:00Z",
        min_delay_minutes=5.0,
    )
    assert ok["eligible"] is True
    assert ok["delay_minutes"] == 5.0

    naive = si.check_delay_guard(observed_utc="2026-12-27T15:30:00", release_utc="2026-12-27T15:40:00Z")
    assert naive["eligible"] is False
    assert naive["reason"] == "missing_or_naive_timestamp"


def test_f10_manifest_build_verify_and_tamper_detection(tmp_path: Path):
    (tmp_path / "summary.json").write_text('{"ok":true}', encoding="utf-8")
    (tmp_path / "rs.json").write_text('{"stocks":{}}', encoding="utf-8")

    m = si.build_snapshot_manifest(
        base_dir=tmp_path,
        rel_paths=["summary.json", "rs.json"],
        source_times_utc=["2026-12-27T10:00:00Z", "2026-12-27T10:03:00Z"],
        coverage_pct=96.5,
        min_coverage_pct=95.0,
        min_delay_minutes=5.0,
        release_utc="2026-12-27T10:08:00Z",
    )
    assert m["publish_eligible"] is True
    assert m["max_source_skew_minutes"] == 3.0
    assert si.verify_snapshot_manifest(m, tmp_path)["ok"] is True

    # Corrupted file checksum caught
    (tmp_path / "summary.json").write_text('{"ok":false}', encoding="utf-8")
    v = si.verify_snapshot_manifest(m, tmp_path)
    assert v["ok"] is False
    assert "checksum_mismatch:summary.json" in v["errors"]

    # Tampered manifest snapshot_id caught
    bad_m = dict(m, rule_version="tampered")
    v2 = si.verify_snapshot_manifest(bad_m, tmp_path)
    assert "snapshot_id_mismatch" in v2["errors"]
