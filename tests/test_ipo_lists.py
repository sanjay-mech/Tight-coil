"""Unit tests for Stage 1 IPO Lists (Avoid / Ready / Watch)."""
import datetime as dt
import pytest
import ipo_lists


def _cfg():
    return {
        "max_listing_days": 365,
        "ready_lookback_sessions": 10,
        "ready_max_range_pct": 8.0,
        "ready_range_basis": "low",
        "watch_pullback_pct": 10.0,
        "lockin_recent_days": 7,
    }


def _bars(closes, spread=0.01):
    base = dt.date(2026, 11, 1)
    out = []
    for i, c in enumerate(closes):
        out.append({
            "date": (base + dt.timedelta(days=i)).isoformat(),
            "high": round(c * (1 + spread), 2),
            "low": round(c * (1 - spread), 2),
            "close": float(c),
        })
    return out


def test_avoid_beats_ready_and_watch():
    # Below listing close AND tight 10-day range AND >= 10% below highest close -> must be avoid
    bars = _bars([100, 120, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90], spread=0.005)
    res = ipo_lists.classify_ipo_stock("TESTAVOID", bars, _cfg())
    assert res is not None
    assert res["list"] == "avoid"
    assert "below its listing-day price" in res["note"].lower()


def test_ready_beats_watch_when_range_is_tight():
    # Above listing (100), peaked at 150 (now 110 -> -26.7%), tight 10-session range <= 8% -> must be ready
    bars = _bars([100, 150, 110, 110, 111, 110, 111, 110, 111, 110, 110, 110], spread=0.01)
    res = ipo_lists.classify_ipo_stock("TESTREADY", bars, _cfg())
    assert res is not None
    assert res["list"] == "ready"
    assert res["range_10d_pct"] <= 8.0


def test_watch_when_above_listing_loose_range_and_pulled_back():
    # Above listing (100), peaked at 160, now 125 (-21.9%), volatile 10-session range (> 8%) -> watch
    bars = _bars([100, 160, 145, 118, 140, 122, 138, 120, 136, 124, 132, 125], spread=0.02)
    res = ipo_lists.classify_ipo_stock("TESTWATCH", bars, _cfg())
    assert res is not None
    assert res["list"] == "watch"
    assert res["note"] == "Above listing, but pulled back from its high. Wait for a new tight range."


def test_none_when_above_listing_near_high_and_wide_range():
    # Above listing (100), near high (148 vs 150), wide 10-day range (> 8%) -> excluded from all 3 cards
    bars = _bars([100, 110, 125, 115, 132, 120, 138, 128, 145, 134, 150, 148], spread=0.02)
    res = ipo_lists.classify_ipo_stock("TESTNONE", bars, _cfg())
    assert res is None


def test_pick_nearest_lockin_respects_7_day_window():
    today = dt.date(2026, 12, 26)
    # Expired 10 days ago -> ignored
    assert ipo_lists.pick_nearest_lockin(["2026-12-16"], today, recent_days=7) is None
    # Expired 3 days ago -> kept
    assert ipo_lists.pick_nearest_lockin(["2026-12-23"], today, recent_days=7) == dt.date(2026, 12, 23)
    # Upcoming preferred over recent past, closest upcoming wins
    assert ipo_lists.pick_nearest_lockin(["2026-12-23", "2027-02-10", "2027-01-05"], today, recent_days=7) == dt.date(2027, 1, 5)


def test_history_first_day_repeat_holiday_and_diff(tmp_path):
    import json
    hist_path = tmp_path / "ipo_lists_history.json"
    hol_path = tmp_path / "nse_holidays.json"
    hol_path.write_text(json.dumps({"holidays_2026_2027": ["2026-12-25"]}), encoding="utf-8")

    # Day 1 (Mon 2026-12-21)
    p1 = {
        "updated_at_ist": "2026-12-21 16:00 IST",
        "lists": {
            "avoid": [{"symbol": "AAA", "close": 90.0, "last_date": "2026-12-21"}],
            "ready": [{"symbol": "BBB", "close": 110.0, "last_date": "2026-12-21"}],
            "watch": [{"symbol": "CCC", "close": 120.0, "last_date": "2026-12-21"}],
        },
    }
    r1 = ipo_lists.update_ipo_lists_history(p1, hist_path, hol_path, snapshot_date=dt.date(2026, 12, 21))
    assert r1["changes"]["is_first_day"] is True
    assert r1["history_days_count"] == 1

    # Repeat run same day -> idempotent (still 1 snapshot, replaced cleanly)
    p1_repeat = {
        "updated_at_ist": "2026-12-21 18:00 IST",
        "lists": {
            "avoid": [{"symbol": "AAA", "close": 89.5, "last_date": "2026-12-21"}],
            "ready": [{"symbol": "BBB", "close": 111.0, "last_date": "2026-12-21"}],
            "watch": [{"symbol": "CCC", "close": 120.0, "last_date": "2026-12-21"}],
        },
    }
    r1b = ipo_lists.update_ipo_lists_history(p1_repeat, hist_path, hol_path, snapshot_date=dt.date(2026, 12, 21))
    assert r1b["history_days_count"] == 1
    saved = json.loads(hist_path.read_text(encoding="utf-8"))
    assert saved["snapshots"][0]["items"]["AAA"]["close"] == 89.5

    # Day 2 (Tue 2026-12-22): CCC moves watch->ready, DDD added to watch, AAA removed
    p2 = {
        "updated_at_ist": "2026-12-22 16:00 IST",
        "lists": {
            "avoid": [],
            "ready": [
                {"symbol": "BBB", "close": 112.0, "last_date": "2026-12-22"},
                {"symbol": "CCC", "close": 121.0, "last_date": "2026-12-22"},
            ],
            "watch": [{"symbol": "DDD", "close": 150.0, "last_date": "2026-12-22"}],
        },
    }
    r2 = ipo_lists.update_ipo_lists_history(p2, hist_path, hol_path, snapshot_date=dt.date(2026, 12, 22))
    assert r2["history_days_count"] == 2
    ch = r2["changes"]
    assert ch["is_first_day"] is False
    assert [x["symbol"] for x in ch["added"]] == ["DDD"]
    assert [x["symbol"] for x in ch["removed"]] == ["AAA"]
    assert ch["moved"][0]["symbol"] == "CCC"
    assert ch["moved"][0]["from"] == "watch" and ch["moved"][0]["to"] == "ready"

    # Holiday (2026-12-25) -> does not write a 3rd snapshot
    r_hol = ipo_lists.update_ipo_lists_history(p2, hist_path, hol_path, snapshot_date=dt.date(2026, 12, 25))
    assert r_hol["history_days_count"] == 2
    assert r_hol["changes"]["skipped_holiday"] is True
