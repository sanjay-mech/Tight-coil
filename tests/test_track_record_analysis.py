from __future__ import annotations

import json
from pathlib import Path

from tools.analyze_track_record import run_analysis, trade_r_multiple


def test_trade_r_multiple_and_walk_forward(tmp_path: Path):
    assert trade_r_multiple({"hit_status": "TARGET HIT", "risk_pct": 4.0}, round_trip_cost_pct=0.0) == 2.0
    assert trade_r_multiple({"hit_status": "SL HIT", "risk_pct": 4.0}, round_trip_cost_pct=0.0) == -1.0
    assert trade_r_multiple({"hit_status": "CLOSED 7D", "risk_pct": 4.0, "gain_7d_pct": 2.0}, round_trip_cost_pct=0.0) == 0.5

    (tmp_path / "docs" / "data" / "sector").mkdir(parents=True)
    (tmp_path / "docs" / "data" / "summary.json").write_text(
        json.dumps({
            "signal_outcomes": {
                "forward_trades": [
                    {"symbol": "A", "timeframe": "1d", "timestamp": "2026-12-01", "risk_pct": 4.0, "hit_status": "TARGET HIT"},
                    {"symbol": "B", "timeframe": "1h", "timestamp": "2026-12-02", "risk_pct": 2.0, "hit_status": "SL HIT"},
                ]
            }
        }),
        encoding="utf-8",
    )
    res = run_analysis(tmp_path, round_trip_cost_pct=0.20)
    assert res["overall_gross"]["n_resolved"] == 2
    assert res["overall_gross"]["expectancy_r"] == 0.5
    assert res["by_timeframe"]["1d"]["small_sample"] is True
    assert res["walk_forward"]["H1_in_sample"]["n_resolved"] == 1
    assert res["walk_forward"]["H2_out_of_sample"]["n_resolved"] == 1
