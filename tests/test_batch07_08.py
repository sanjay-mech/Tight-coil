import datetime as dt
import math
from pathlib import Path

import pandas as pd

from companion_signals import evaluate_companion_signals_for_bars
from ipo_base import calculate_risk_position, normalize_daily_df, scan_symbol
from ipo_list_performance import compute_list_performance
from ipo_lists import _normalize_daily_bars, classify_ipo_stock, update_ipo_lists_history


def test_ipo_base_rejects_inverted_ohlc_and_negative_vol_m38():
    df = pd.DataFrame(
        {
            "open": [100.0, 100.0],
            "high": [105.0, 99.0],
            "low": [95.0, 110.0],
            "close": [100.0, 100.0],
            "volume": [1000.0, -1.0],
        },
        index=pd.to_datetime(["2026-12-23", "2026-12-24"]),
    )
    bars = normalize_daily_df(df)
    assert len(bars) == 1
    assert bars[0]["date"] == "2026-12-23"


def test_ipo_base_nan_capital_returns_invalid_m40():
    res = calculate_risk_position(capital=float("nan"), entry=100.0)
    assert res["valid"] is False
    res_inf = calculate_risk_position(capital=100000.0, entry=float("inf"))
    assert res_inf["valid"] is False


def test_ipo_lists_dedupes_and_rejects_inverted_ohlc_h49():
    dates = pd.to_datetime(["2026-12-24"] * 10)
    df = pd.DataFrame({"high": [99.0] * 10, "low": [110.0] * 10, "close": [100.0] * 10}, index=dates)
    bars = _normalize_daily_bars(df, listing_date=None)
    assert bars == []


def test_ipo_lists_raw_cutoff_precision_m57():
    # 10 bars where width = (108.004 - 100.0) / 100.0 * 100 = 8.004% > 8.0%
    bars = [
        {"date": f"2026-12-{10 + i:02d}", "high": 108.004 if i == 5 else 104.0, "low": 100.0, "close": 105.0}
        for i in range(10)
    ]
    cfg = {"ready_lookback_sessions": 10, "ready_max_range_pct": 8.0, "ready_range_basis": "low", "watch_pullback_pct": 10.0}
    res = classify_ipo_stock("TEST", bars, cfg)
    assert res is None or res["list"] != "ready"


def test_ipo_lists_empty_payload_does_not_overwrite_history_h50(tmp_path: Path):
    hist = tmp_path / "ipo_lists_history.json"
    hol = tmp_path / "holidays.json"
    hol.write_text("[]", encoding="utf-8")
    good_payload = {
        "asof": "2026-12-24",
        "updated_at_ist": "2026-12-24 16:00 IST",
        "lists": {"ready": [{"symbol": "AAA", "close": 100.0, "last_date": "2026-12-24"}], "watch": [], "avoid": []},
    }
    update_ipo_lists_history(good_payload, history_path=hist, holidays_path=hol, snapshot_date=dt.date(2026, 12, 24))
    empty_payload = {
        "asof": "2026-12-24",
        "updated_at_ist": "2026-12-24 17:00 IST",
        "lists": {"ready": [], "watch": [], "avoid": []},
    }
    res = update_ipo_lists_history(empty_payload, history_path=hist, holidays_path=hol, snapshot_date=dt.date(2026, 12, 24))
    assert res["changes"].get("skipped_empty_overwrite") is True
    assert "AAA" in hist.read_text(encoding="utf-8")


def test_ipo_list_performance_empty_uses_custom_horizons_m58():
    out = compute_list_performance({"snapshots": []}, horizons=(3, 7))
    assert set(out["summary"]["ready"].keys()) == {"3d", "7d"}


def test_companion_rejects_inverted_ohlc_and_requires_finite_rs_h53_h54():
    bad_bars = [{"date": f"2026-12-{10:02d}", "open": 100, "high": 99, "low": 110, "close": 100, "volume": -5} for _ in range(55)]
    assert evaluate_companion_signals_for_bars("BAD", bad_bars, rs_rating=90.0) == []

    # Valid rising trend where High-RS / EMA pullback would trigger if RS=None were allowed
    good_bars = []
    for i in range(60):
        px = 100.0 + i * 1.0
        good_bars.append({
            "date": (dt.date(2026, 9, 1) + dt.timedelta(days=i)).isoformat(),
            "open": px - 0.5,
            "high": px + 1.0,
            "low": px - 1.5,
            "close": px + 0.8,
            "volume": 2000.0 if i == 59 else 1000.0,
        })
    res_none = evaluate_companion_signals_for_bars("TST", good_bars, rs_rating=None)
    sig_types = {r["signal_type"] for r in res_none}
    assert "high_rs_pullback" not in sig_types
    assert "ema_pullback" not in sig_types
