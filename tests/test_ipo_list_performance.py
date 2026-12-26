"""Unit tests for Stage 6 IPO List Performance (no backfill, includes exited stocks, pending)."""
import ipo_list_performance as lp


def test_list_performance_entries_exited_stocks_and_pending():
    history = {
        "snapshots": [
            {
                "date": "2026-12-01",
                "items": {
                    "AAA": {"list": "ready", "close": 100.0},
                    "BBB": {"list": "watch", "close": 200.0},
                },
            },
            {
                "date": "2026-12-02",
                "items": {
                    # AAA LEFT ready on day 2 -> must still be measured!
                    "BBB": {"list": "avoid", "close": 180.0},  # moved watch -> avoid
                },
            },
        ]
    }
    # AAA has 10 subsequent trading days -> 5d (+10%) and 10d (+20%) complete
    aaa_bars = [(f"2026-12-{d:02d}", 100.0 + i * 2.0) for i, d in enumerate(range(2, 12), start=1)]
    # BBB only has 3 subsequent bars -> both 5d and 10d are pending
    bbb_bars = [("2026-12-03", 190.0), ("2026-12-04", 185.0), ("2026-12-05", 175.0)]

    res = lp.compute_list_performance(
        history,
        price_series_override={"AAA": aaa_bars, "BBB": bbb_bars},
    )
    assert res["history_days"] == 2
    r5 = res["summary"]["ready"]["5d"]
    r10 = res["summary"]["ready"]["10d"]
    assert r5["total"] == 1 and r5["completed"] == 1 and r5["pending"] == 0
    assert r5["positive_pct"] == 100.0 and r5["avg_pct"] == 10.0 and r5["median_pct"] == 10.0
    assert r10["completed"] == 1 and r10["avg_pct"] == 20.0
    # Verify AAA is marked still_in_list=False yet included
    aaa_entry = next(e for e in res["entries"] if e["symbol"] == "AAA")
    assert aaa_entry["still_in_list"] is False

    # BBB watch & avoid entries have < 5 future bars -> pending
    assert res["summary"]["watch"]["5d"]["pending"] == 1
    assert res["summary"]["watch"]["5d"]["completed"] == 0
    assert res["summary"]["avoid"]["5d"]["pending"] == 1


def test_list_performance_no_history_does_not_backfill():
    res = lp.compute_list_performance({"snapshots": []})
    assert res["history_days"] == 0
    assert res["entries"] == []
    assert res["summary"]["ready"]["5d"]["completed"] == 0
