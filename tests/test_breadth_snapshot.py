from __future__ import annotations

import json
from pathlib import Path

import breadth_snapshot


def test_breadth_snapshot_flag_off_is_noop_and_flag_on_writes_aggregate_only(tmp_path: Path, monkeypatch):
    read_p = {"asof": "2026-12-15", "total_stocks": 1800, "verdict": "Bullish", "today": {"p50": 62.5, "h1": 45, "l1": 10, "h52": 30, "l52": 5}}
    cl_p = {"industries": [{"name": "IT Services", "h3m_pct": 25.0, "h3m_count": 4}]}
    idx_p = {"indices": [{"sector": "NIFTY 50", "ret_1d_pct": 0.65, "score": 78}]}

    monkeypatch.setenv("PUBLIC_DELAYED_ENABLED", "false")
    assert breadth_snapshot.write_breadth_snapshot_if_enabled(tmp_path, read_p, cl_p, idx_p) is None
    assert not (tmp_path / "breadth_snapshot.json").exists()

    monkeypatch.setenv("PUBLIC_DELAYED_ENABLED", "true")
    p = breadth_snapshot.write_breadth_snapshot_if_enabled(tmp_path, read_p, cl_p, idx_p, basis="intraday", state="DELAYED")
    assert p is not None and p.exists()
    data = json.loads(p.read_text(encoding="utf-8"))
    assert data["basis"] == "intraday"
    assert data["state"] == "DELAYED"
    assert data["breadth"]["p50"] == 62.5
    assert "stocks" not in data
    assert (tmp_path / "quotes.json").exists()
