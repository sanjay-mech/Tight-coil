"""Tests for IPO Base Setup scanner, risk calculator, backtest, and Molbio real-data check."""
from pathlib import Path

import pandas as pd
import pytest

import ipo_base


def _make_bars(rows):
    return [
        {
            "date": f"2026-10-{i + 1:02d}",
            "open": r[0],
            "high": r[1],
            "low": r[2],
            "close": r[3],
            "volume": r[4],
        }
        for i, r in enumerate(rows)
    ]


def test_not_enough_data_status():
    cfg = ipo_base.load_config()
    bars = _make_bars([(100, 102, 99, 101, 10000), (101, 103, 100, 102, 9000)])
    row, _, sigs = ipo_base.scan_symbol("SHORT", bars, cfg=cfg)
    assert row["status"] == "Watching"
    assert row["day_badge"] == "Day 2"
    assert row["is_fresh_ipo"] is True
    assert row["risk_label"] == "Short history - higher risk"
    assert sigs == []

    row_empty, _, _ = ipo_base.scan_symbol("EMPTY", [], cfg=cfg)
    assert row_empty["status"] == "Not enough data"


def test_fresh_ipo_days_4_5_6_10_21_22_and_point_in_time():
    cfg = ipo_base.load_config()
    # 25 sessions: early days high vol, then gradual contraction
    rows = []
    for d in range(25):
        vol = 10000 - d * 250 if d < 20 else 5000 - (d - 20) * 100
        rows.append((100, 106, 98, 102, max(vol, 500)))
    bars = _make_bars(rows)

    for day in (4, 5, 6, 10, 21):
        sub = bars[:day]
        row, _, _ = ipo_base.scan_symbol(f"DAY{day}", sub, cfg=cfg)
        assert row["trading_day_num"] == day
        assert row["day_badge"] == f"Day {day}"
        assert row["is_fresh_ipo"] is True
        assert row["risk_label"] == "Short history - higher risk"
        assert row["recommended_trail"] == "prev_low"
        # Point-in-time check: eval at day-1 using prefix matches full array
        ev_prefix = ipo_base.evaluate_bar_rules(sub, day - 1, cfg)
        ev_full = ipo_base.evaluate_bar_rules(bars, day - 1, cfg)
        assert ev_prefix == ev_full

    # Day 22 transitions out of Fresh IPO rules
    row22, _, _ = ipo_base.scan_symbol("DAY22", bars[:22], cfg=cfg)
    assert row22["trading_day_num"] == 22
    assert row22["day_badge"] == "Day 22"
    assert row22["is_fresh_ipo"] is False
    assert row22["risk_label"] is None
    assert row22["recommended_trail"] == "ema21"


def test_fresh_ipo_priority_sort_order():
    rows = [
        {"symbol": "OLD_READY", "status": "Ready", "is_fresh_ipo": False, "trading_day_num": 50, "quiet_window": 9, "base_drop_pct": 5.0},
        {"symbol": "FRESH_FAIL", "status": "Failed", "is_fresh_ipo": True, "trading_day_num": 6, "quiet_window": 5, "base_drop_pct": 28.0},
        {"symbol": "FRESH_FORM_10", "status": "Forming", "is_fresh_ipo": True, "trading_day_num": 10, "quiet_window": 0, "base_drop_pct": 8.0},
        {"symbol": "FRESH_FORM_5", "status": "Forming", "is_fresh_ipo": True, "trading_day_num": 5, "quiet_window": 0, "base_drop_pct": 9.0},
        {"symbol": "FRESH_RDY_12", "status": "Ready", "is_fresh_ipo": True, "trading_day_num": 12, "quiet_window": 8, "base_drop_pct": 7.0},
        {"symbol": "FRESH_RDY_7", "status": "Ready", "is_fresh_ipo": True, "trading_day_num": 7, "quiet_window": 6, "base_drop_pct": 6.0},
        {"symbol": "FRESH_BO_15", "status": "Triggered", "is_fresh_ipo": True, "trading_day_num": 15, "quiet_window": 7, "base_drop_pct": 3.0},
        {"symbol": "FRESH_BO_8", "status": "Triggered", "is_fresh_ipo": True, "trading_day_num": 8, "quiet_window": 5, "base_drop_pct": 4.0},
        {"symbol": "OLD_FAIL", "status": "Failed", "is_fresh_ipo": False, "trading_day_num": 90, "quiet_window": 0, "base_drop_pct": 30.0},
    ]
    sorted_syms = [r["symbol"] for r in ipo_base.sort_rows_priority(rows)]
    assert sorted_syms == [
        "FRESH_BO_8",
        "FRESH_BO_15",
        "FRESH_RDY_7",
        "FRESH_RDY_12",
        "FRESH_FORM_5",
        "FRESH_FORM_10",
        "OLD_READY",
        "FRESH_FAIL",
        "OLD_FAIL",
    ]


def test_1h_and_1d_molbio_both_supported():
    pq_1h = Path("cache/yfinance/MOLBIO_1h.parquet")
    if not pq_1h.exists():
        pytest.skip("Real MOLBIO 1h parquet not present")
    cfg = ipo_base.load_config()
    bars_1h = ipo_base.normalize_intraday_df(pd.read_parquet(pq_1h))
    assert len(bars_1h) > 10
    row_1h, chart_1h, _ = ipo_base.scan_symbol("MOLBIO", bars_1h, cfg=cfg, timeframe="1h")
    assert row_1h["timeframe"] == "1h"
    assert row_1h["trading_day_num"] >= 1
    assert row_1h["day_badge"] == f"Day {row_1h['trading_day_num']}"
    assert chart_1h["timeframe"] == "1h"


def test_flexible_quiet_window_and_longest_match():
    cfg = ipo_base.load_config()
    # 7 days with decreasing volume on day 6 (idx 6) -> 7-day low volume
    bars = _make_bars([
        (100, 110, 99, 108, 1000),
        (108, 112, 104, 106, 950),
        (106, 110, 102, 105, 900),
        (105, 109, 101, 104, 850),
        (104, 108, 100, 103, 800),
        (103, 107, 100, 102, 700),
        (102, 103, 101, 102, 300),  # quiet day: tight range + lowest vol in 7d
    ])
    ev = ipo_base.evaluate_bar_rules(bars, 6, cfg)
    assert ev["shallow_base_ok"] is True
    assert ev["vol_contraction_ok"] is True
    assert ev["quiet_ok"] is True
    assert ev["quiet_window"] == 7
    assert ev["quiet_label"] == "7-day low volume"
    assert ev["tight_range_ok"] is True
    assert ev["is_quiet_day"] is True


def test_3day_low_volume_qualifies_without_requiring_10():
    cfg = ipo_base.load_config()
    # Vol drops below previous 2 sessions (3-day window), but NOT below day 0 (so window is < 10)
    bars = _make_bars([
        (100, 110, 98, 106, 100),   # lowest overall (prevents 6-day window)
        (106, 112, 102, 105, 900),
        (105, 110, 100, 104, 850),
        (104, 109, 100, 103, 800),
        (103, 108, 100, 102, 700),
        (102, 103, 101, 102, 300),  # lowest of last 5 days (idx 1..5), not 6
    ])
    ev = ipo_base.evaluate_bar_rules(bars, 5, cfg)
    assert ev["quiet_ok"] is True
    assert ev["quiet_window"] == 5
    assert ev["quiet_label"] == "5-day low volume"


def test_shallow_base_25_pct_limit():
    cfg = ipo_base.load_config()
    bars = _make_bars([
        (100, 100, 95, 98, 1000),
        (95, 96, 80, 82, 900),
        (82, 83, 74, 75, 800),
        (75, 76, 70, 72, 700),  # 28% drop from 100 high -> fails 25% limit
        (72, 73, 70, 71, 300),
    ])
    ev = ipo_base.evaluate_bar_rules(bars, 4, cfg)
    assert ev["shallow_base_ok"] is False
    assert ev["base_drop_pct"] > 25.0
    assert ev["is_quiet_day"] is False


def test_breakout_volume_confirmed_and_chase_warning():
    cfg = ipo_base.load_config()
    bars = _make_bars([
        (100, 110, 99, 108, 1000),
        (108, 112, 104, 106, 950),
        (106, 110, 102, 105, 900),
        (105, 109, 101, 104, 850),
        (104, 108, 100, 103, 800),
        (103, 104, 102, 103, 200),  # quiet day, high=104
        (104, 115, 103, 112, 3000), # breakout: >104, vol > 2x avg, close +7.7% > 5% chase
    ])
    row, _, sigs = ipo_base.scan_symbol("BRK", bars, cfg=cfg)
    assert row["status"] == "Triggered"
    assert row["entry"] == 104.0
    assert row["volume_confirmed"] is True
    assert row["breakout_vol_ratio"] >= 2.0
    assert row["chase_warning"] is True
    assert len(sigs) == 1
    assert sigs[0]["volume_confirmed"] is True


def test_failed_status_when_stop_hit_after_entry():
    cfg = ipo_base.load_config()
    bars = _make_bars([
        (100, 110, 99, 108, 1000),
        (108, 112, 104, 106, 950),
        (106, 110, 102, 105, 900),
        (105, 109, 101, 104, 850),
        (104, 108, 100, 103, 800),
        (103, 104, 102, 103, 200),   # quiet day, high=104
        (104, 106, 103, 105, 2500),  # trigger entry=104, stop=98.80
        (104, 104, 97, 98, 2200),    # hits stop 98.80 -> Failed
    ])
    row, _, sigs = ipo_base.scan_symbol("FAIL", bars, cfg=cfg)
    assert row["status"] == "Failed"
    assert len(sigs) == 1
    assert sigs[0]["outcome"] == "Failed"
    assert sigs[0]["r_multiple"] == -1.0


def test_risk_calculator_basic_and_caps():
    cfg = ipo_base.load_config()
    # Normal: capital 100k, entry 100, stop 5% (stop=95, risk/sh=5), risk 1% (=1000) -> 200 sh
    res = ipo_base.calculate_risk_position(100000, 100, stop_pct=5.0, risk_pct=1.0, cfg=cfg)
    assert res["valid"] is True
    assert res["stop_price"] == 95.0
    assert res["quantity"] == 200
    assert res["amount_invested"] == 20000.0
    assert res["planned_loss"] == 1000.0
    assert res["capped_by_position"] is False

    # Tight stop 2% -> risk qty would be 500 sh (50k = 50%), capped to 20% = 200 sh
    res_cap = ipo_base.calculate_risk_position(100000, 100, stop_pct=2.0, risk_pct=1.0, cfg=cfg)
    assert res_cap["valid"] is True
    assert res_cap["quantity"] == 200
    assert res_cap["capped_by_position"] is True
    assert res_cap["position_pct"] == 20.0

    # Stop > 6% rejected
    res_bad = ipo_base.calculate_risk_position(100000, 100, stop_pct=7.0, risk_pct=1.0, cfg=cfg)
    assert res_bad["valid"] is False
    assert "6.00%" in res_bad["error"]


def test_backtest_is_point_in_time_no_lookahead():
    cfg = ipo_base.load_config()
    bars = _make_bars([
        (100, 110, 99, 108, 1000),
        (108, 112, 104, 106, 950),
        (106, 110, 102, 105, 900),
        (105, 109, 101, 104, 850),
        (104, 108, 100, 103, 800),
        (103, 104, 102, 103, 200),
        (104, 112, 103, 110, 2500),
    ])
    ev_prefix = ipo_base.evaluate_bar_rules(bars[:6], 5, cfg)
    ev_full = ipo_base.evaluate_bar_rules(bars, 5, cfg)
    assert ev_prefix == ev_full


def test_molbio_diagnostics_sep_2026_real_data():
    pq = Path("cache/yfinance/MOLBIO_1d.parquet")
    if not pq.exists():
        pytest.skip("Real MOLBIO cached daily parquet not present")
    cfg = ipo_base.load_config()
    bars = ipo_base.normalize_daily_df(pd.read_parquet(pq))
    idx_8 = next((i for i, b in enumerate(bars) if b["date"] == "2026-09-08"), None)
    idx_9 = next((i for i, b in enumerate(bars) if b["date"] == "2026-09-09"), None)
    assert idx_8 is not None and idx_9 is not None

    ev_8 = ipo_base.evaluate_bar_rules(bars, idx_8, cfg)
    assert ev_8["is_quiet_day"] is True, f"2026-09-08 failed: {ev_8['failed_rules']}"
    assert ev_8["quiet_window"] == 10
    assert ev_8["quiet_label"] == "10-day low volume"

    _, chart, sigs = ipo_base.scan_symbol("MOLBIO", bars, cfg=cfg)
    sep9_sigs = [s for s in sigs if s["quiet_date"] == "2026-09-08" and s["breakout_date"] == "2026-09-09"]
    assert len(sep9_sigs) == 1
    assert sep9_sigs[0]["volume_confirmed"] is True
    assert sep9_sigs[0]["breakout_vol_ratio"] >= 2.0

    # Verify the heavy-volume red candle on 2026-09-11 is flagged as Caution
    caution_dates = [m["date"] for m in chart["markers"] if m["type"] == "caution"]
    assert "2026-09-11" in caution_dates


def test_ipo_base_telegram_alerts_priority_and_dedupe(tmp_path):
    summary = {
        "generated_at_ist": "2026-12-25 16:00 IST",
        "rows": [
            {
                "symbol": "FRESHBO",
                "status": "Triggered",
                "is_fresh_ipo": True,
                "day_badge": "Day 8",
                "entry": 250.0,
                "stop": 237.5,
                "base_drop_pct": 12.4,
                "quiet_label": "5-day low volume",
                "volume_confirmed": True,
                "breakout_vol_ratio": 2.45,
                "risk_label": "Short history - higher risk",
                "breakout_date": "2026-12-25",
            },
            {
                "symbol": "FRESHREADY",
                "status": "Ready",
                "is_fresh_ipo": True,
                "day_badge": "Day 14",
                "entry": 120.0,
                "stop": 114.0,
                "base_drop_pct": 9.1,
                "quiet_label": "7-day low volume",
                "quiet_date": "2026-12-25",
            },
            {
                "symbol": "OLDERBO",
                "status": "Triggered",
                "is_fresh_ipo": False,
                "day_badge": "Day 30",
                "entry": 500.0,
                "stop": 475.0,
                "base_drop_pct": 18.0,
                "breakout_date": "2026-12-25",
            },
        ],
    }
    sent_msgs = []
    state_file = tmp_path / "ipo_alerts_state.json"

    res1 = ipo_base.send_ipo_base_telegram_alerts(
        summary, state_path=state_file, send_fn=lambda m: (sent_msgs.append(m) or True)
    )
    assert res1["sent"] is True and res1["new_count"] == 3
    msg = sent_msgs[0]
    assert msg.index("FRESHBO") < msg.index("FRESHREADY") < msg.index("OLDERBO")
    assert "Vol ✓ (2.45x)" in msg
    assert "https://sanjay-mech.github.io/Tight-coil/?view=ipo_base" in msg

    # Second call with same signals must dedupe cleanly
    res2 = ipo_base.send_ipo_base_telegram_alerts(
        summary, state_path=state_file, send_fn=lambda m: (sent_msgs.append(m) or True)
    )
    assert res2["sent"] is False and res2["new_count"] == 0
    assert len(sent_msgs) == 1


def test_triggered_exits_on_target_hit_and_age():
    cfg = ipo_base.load_config()
    cfg["max_triggered_age_bars"] = 3
    # Build a PRISMOYO-like sequence: quiet day -> breakout -> 2R target hit -> pullback
    bars = [
        {"date": "2026-12-18", "open": 13.0, "high": 16.2, "low": 13.0, "close": 14.46, "volume": 1200},
        {"date": "2026-12-21", "open": 15.15, "high": 15.6, "low": 14.51, "close": 15.21, "volume": 430},
        {"date": "2026-12-22", "open": 15.35, "high": 15.68, "low": 14.78, "close": 15.24, "volume": 190},
        {"date": "2026-12-23", "open": 15.18, "high": 15.37, "low": 14.77, "close": 15.07, "volume": 140},  # Q4
        {"date": "2026-12-24", "open": 15.42, "high": 17.84, "low": 14.98, "close": 17.23, "volume": 980},  # BO
        {"date": "2026-12-28", "open": 18.2, "high": 19.18, "low": 16.25, "close": 16.84, "volume": 1270},  # 2R target hit
        {"date": "2026-12-29", "open": 16.9, "high": 17.28, "low": 15.85, "close": 16.11, "volume": 580},   # pullback
    ]
    row_target_day, _, sigs_day = ipo_base.scan_symbol("PRISMOYO", bars[:-1], cfg=cfg)
    assert len(sigs_day) == 1 and sigs_day[0]["outcome"] == "Target Hit"
    assert row_target_day["status"] == "Forming"
    assert "target" in row_target_day["status_reason"].lower()

    row, _, sigs = ipo_base.scan_symbol("PRISMOYO", bars, cfg=cfg)
    assert len(sigs) == 1 and sigs[0]["outcome"] == "Target Hit"
    assert row["status"] == "Forming"

    # Also verify age-out when neither stop nor target is hit
    bars_age = [
        {"date": "2026-12-18", "open": 13.0, "high": 16.2, "low": 13.0, "close": 14.46, "volume": 1200},
        {"date": "2026-12-21", "open": 15.15, "high": 15.6, "low": 14.51, "close": 15.21, "volume": 430},
        {"date": "2026-12-22", "open": 15.35, "high": 15.68, "low": 14.78, "close": 15.24, "volume": 190},
        {"date": "2026-12-23", "open": 15.18, "high": 15.37, "low": 14.77, "close": 15.07, "volume": 140},  # Q4
        {"date": "2026-12-24", "open": 15.42, "high": 16.0, "low": 15.1, "close": 15.8, "volume": 980},     # BO (target=16.96)
        {"date": "2026-12-25", "open": 15.8, "high": 16.2, "low": 15.3, "close": 15.9, "volume": 900},      # age 1
        {"date": "2026-12-28", "open": 15.9, "high": 16.3, "low": 15.3, "close": 15.8, "volume": 880},      # age 2
        {"date": "2026-12-29", "open": 15.8, "high": 16.2, "low": 15.2, "close": 15.7, "volume": 860},      # age 3 -> expire
    ]
    row_age, _, _ = ipo_base.scan_symbol("AGEDOUT", bars_age, cfg=cfg)
    assert row_age["status"] == "Forming"
    assert "aged out" in row_age["status_reason"].lower()


def test_day1_outlier_excluded_from_vol_contraction():
    cfg = ipo_base.load_config()
    cfg["fresh_ipo_exclude_day1_vol"] = True
    # Day 1 has huge outlier volume (10000); Day 2 has normal volume (100).
    # Days 3-5 have volume 300, 300, 200 -> avg=267 > Day 2's 100 -> must FAIL contraction when Day 1 excluded!
    bars = [
        {"date": "2026-12-01", "open": 100, "high": 110, "low": 98, "close": 105, "volume": 10000},
        {"date": "2026-12-02", "open": 105, "high": 108, "low": 103, "close": 106, "volume": 100},
        {"date": "2026-12-03", "open": 106, "high": 108, "low": 104, "close": 105, "volume": 300},
        {"date": "2026-12-04", "open": 105, "high": 107, "low": 104, "close": 106, "volume": 300},
        {"date": "2026-12-05", "open": 106, "high": 107, "low": 105, "close": 106, "volume": 200},
    ]
    ev_excl = ipo_base.evaluate_bar_rules(bars, 4, cfg)
    assert ev_excl["vol_contraction_ok"] is False

    cfg["fresh_ipo_exclude_day1_vol"] = False
    ev_incl = ipo_base.evaluate_bar_rules(bars, 4, cfg)
    assert ev_incl["vol_contraction_ok"] is True


def test_caution_reversal_below_entry_marks_failed():
    cfg = ipo_base.load_config()
    cfg["stop_default_pct"] = 10.0  # Wide stop so only caution reversal can fail it
    cfg["caution_rally_pct"] = 10.0
    cfg["caution_vol_mult"] = 1.5
    bars = [
        {"date": "2026-12-18", "open": 100, "high": 106, "low": 99, "close": 102, "volume": 1200},
        {"date": "2026-12-21", "open": 102, "high": 104, "low": 100, "close": 101, "volume": 400},
        {"date": "2026-12-22", "open": 101, "high": 103, "low": 100, "close": 102, "volume": 200},
        {"date": "2026-12-23", "open": 102, "high": 103, "low": 101, "close": 102, "volume": 100},  # Q4
        {"date": "2026-12-24", "open": 103, "high": 115, "low": 102, "close": 112, "volume": 700},  # BO entry=103
        # Heavy-vol red candle closing at 101 (< 103 entry) while above stop (92.7)
        {"date": "2026-12-28", "open": 114, "high": 116, "low": 100, "close": 101, "volume": 1500},
    ]
    row, _, _ = ipo_base.scan_symbol("CAUTFAIL", bars, cfg=cfg)
    assert row["status"] == "Failed"
    assert "reversal" in row["status_reason"].lower()


def test_lockin_info_and_backtest_stats():
    import datetime as dt

    info = ipo_base._compute_lockin_info("2026-12-01", ref_date=dt.date(2026, 12, 25), warn_before=10, warn_after=7)
    assert info["lockin_30d_date"] == "2026-12-31"
    assert info["lockin_90d_date"] == "2027-03-01"
    assert info["lockin_alert"] == "30d lock-in in 6d"

    stats = ipo_base.compute_backtest_stats([
        {"volume_confirmed": True, "trading_day_num": 7, "base_drop_pct": 6.0, "outcome": "Target Hit", "r_multiple": 2.0, "max_gain_pct": 12.0},
        {"volume_confirmed": False, "trading_day_num": 15, "base_drop_pct": 14.0, "outcome": "Failed", "r_multiple": -1.0, "max_gain_pct": 2.0},
    ])
    assert stats["vol_confirmed"]["win_rate_pct"] == 100.0
    assert stats["vol_unconfirmed"]["win_rate_pct"] == 0.0
    assert stats["day_3_10"]["avg_r"] == 2.0
    assert stats["base_lt_10"]["count"] == 1
    assert stats["base_10_25"]["count"] == 1


def test_liquidity_vdu_circuit_rs_and_regime():
    cfg = ipo_base.load_config()
    cfg["min_avg_turnover_cr"] = 10.0
    bars = [
        {"date": "2026-12-01", "open": 100, "high": 110, "low": 98, "close": 100, "volume": 10000000},  # Day 1 spike
        {"date": "2026-12-02", "open": 100, "high": 105, "low": 99, "close": 100, "volume": 1000000},   # 10 Cr
        {"date": "2026-12-03", "open": 100, "high": 105, "low": 99, "close": 100, "volume": 1000000},   # 10 Cr
        {"date": "2026-12-04", "open": 100, "high": 104, "low": 99, "close": 100, "volume": 500000},    # 5 Cr -> VDU=50%
    ]
    liq = ipo_base._compute_liquidity_vdu_circuit(bars, cfg)
    assert liq["low_liquidity"] is True  # avg(10,10,5)=8.33 < 10
    assert liq["vdu_pct"] == 50
    assert liq["near_circuit"] is None

    # Locked upper circuit detection
    bars_uc = bars + [
        {"date": "2026-12-05", "open": 110, "high": 110, "low": 110, "close": 110, "volume": 100000},
    ]
    assert ipo_base._compute_liquidity_vdu_circuit(bars_uc, cfg)["near_circuit"] == "UC Lock"

    # RS vs Nifty
    nifty_map = {"2026-12-01": 24000.0, "2026-12-05": 24480.0}  # +2.0%
    assert ipo_base.compute_rs_vs_nifty(bars_uc, nifty_map) == 8.0  # stock +10% - nifty +2% = +8.0

    # Market regime Risk-On / Risk-Off
    nifty_up = [{"date": f"2026-11-{i:02d}", "close": 24000.0 + i * 20} for i in range(1, 26)]
    assert ipo_base.compute_market_regime(nifty_up)["regime"] == "Risk-On"
    nifty_dn = [{"date": f"2026-11-{i:02d}", "close": 25000.0 - i * 20} for i in range(1, 26)]
    assert ipo_base.compute_market_regime(nifty_dn)["regime"] == "Risk-Off"


def test_same_session_whipsaw_stop_hit_marks_failed():
    cfg = ipo_base.load_config()
    bars = [
        {"date": "2026-12-22", "open": 240.0, "high": 250.0, "low": 238.0, "close": 245.0, "volume": 120000},
        {"date": "2026-12-24", "open": 244.0, "high": 249.25, "low": 239.1, "close": 248.31, "volume": 68000},
        {"date": "2026-12-28", "open": 256.9, "high": 256.9, "low": 235.9, "close": 237.78, "volume": 70000},
        {"date": "2026-12-29", "open": 235.0, "high": 244.0, "low": 230.0, "close": 244.0, "volume": 18000},  # Q4 quiet day
        # Same-day breakout above 244.00 followed by crash to 218.01 (below stop 231.80)
        {"date": "2026-12-30", "open": 242.49, "high": 245.9, "low": 218.01, "close": 222.86, "volume": 72000},
    ]
    row, _, sigs = ipo_base.scan_symbol("MEHTAHITEC", bars, cfg=cfg)
    assert row["status"] == "Failed"
    assert "same session" in row["status_reason"].lower()
    assert len(sigs) == 1 and sigs[0]["outcome"] == "Failed" and sigs[0]["r_multiple"] == -1.0


def test_flat_young_ipo_meta_and_union_with_stale_list(tmp_path: Path):
    """Flat young_ipo_meta.json listing dates must be loaded and newly listed IPOs included even if list file is stale."""
    import datetime as dt
    import json
    import pandas as pd
    from ipo_base import _load_listing_dates, export_ipo_base

    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).date()
    listing_dt = today - dt.timedelta(days=9)

    meta_path = tmp_path / "young_ipo_meta.json"
    meta_path.write_text(json.dumps({"LALBABA": listing_dt.isoformat()}), encoding="utf-8")
    loaded = _load_listing_dates(meta_path)
    assert loaded == {"LALBABA": listing_dt.isoformat()}

    # Stale young_ipo_symbols.txt does NOT include LALBABA
    list_path = tmp_path / "young_ipo_symbols.txt"
    list_path.write_text("# empty stale list\n", encoding="utf-8")

    cache_dir = tmp_path / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    dates = pd.date_range(end=today, periods=6, freq="B")
    df = pd.DataFrame(
        {
            "Open": [530, 529, 508, 491, 492, 533],
            "High": [545, 535, 512, 501.8, 535, 570],
            "Low": [520, 505, 488, 485, 490, 530],
            "Close": [539.75, 509.15, 492.6, 489.25, 529.9, 566.95],
            "Volume": [27829750, 4161595, 1643786, 1233241, 2503514, 3502965],
        },
        index=dates,
    )
    df.to_parquet(cache_dir / "LALBABA_1d.parquet")

    out_summary = tmp_path / "ipo_base_summary.json"
    out_charts = tmp_path / "ipo_base"
    summary = export_ipo_base(
        list_path=list_path,
        meta_path=meta_path,
        cache_dir=cache_dir,
        out_summary=out_summary,
        out_charts_dir=out_charts,
        fetch_missing=False,
    )

    assert summary["listing_dates_source"] == "nse_meta"
    assert summary["added_from_meta_count"] == 1
    syms = [r["symbol"] for r in summary["rows"]]
    assert "LALBABA" in syms
    lal = next(r for r in summary["rows"] if r["symbol"] == "LALBABA")
    assert lal["listing_date"] == listing_dt.isoformat()
    assert lal["is_fresh_ipo"] is True


def test_compute_setup_grade_strict_aplus_gates():
    base_good = {
        "status": "Ready",
        "base_drop_pct": 8.5,
        "vdu_pct": 15,
        "confluence_1d_1h": True,
        "low_liquidity": False,
        "rs_vs_nifty_pct": 10.5,
        "lockin_alert": None,
    }
    grade, score = ipo_base.compute_setup_grade(base_good)
    assert grade == "A+" and score == 100

    # Forming is capped at B even with tight base & good RS
    forming = {**base_good, "status": "Forming", "confluence_1d_1h": False}
    assert ipo_base.compute_setup_grade(forming)[0] == "B"

    # Low liquidity is capped at B
    low_liq = {**base_good, "low_liquidity": True}
    assert ipo_base.compute_setup_grade(low_liq)[0] == "B"

    # Negative RS blocks A+
    neg_rs = {**base_good, "rs_vs_nifty_pct": -7.0}
    assert ipo_base.compute_setup_grade(neg_rs)[0] != "A+"

    # Imminent lock-in blocks A+
    lockin = {**base_good, "lockin_alert": "30d lock-in in 9d"}
    assert ipo_base.compute_setup_grade(lockin)[0] != "A+"

    # Deep base (> 12%) blocks A+
    deep = {**base_good, "base_drop_pct": 19.1}
    assert ipo_base.compute_setup_grade(deep)[0] != "A+"

    # Triggered without volume_confirmed blocks A+
    low_vol_bo = {**base_good, "status": "Triggered", "volume_confirmed": False}
    assert ipo_base.compute_setup_grade(low_vol_bo)[0] != "A+"

    # RS outlier (> 500%) is ignored in compute_rs_vs_nifty
    bars = [
        {"date": "2026-12-01", "close": 1.0},
        {"date": "2026-12-10", "close": 250.0},
    ]
    nifty = {"2026-12-01": 24000.0, "2026-12-10": 24100.0}
    assert ipo_base.compute_rs_vs_nifty(bars, nifty) is None


def test_detect_golden_zone_bounce():
    # Impulse 160 -> 212 (fib 0.5 = 186.0, fib 0.618 = 179.9), red pullback wicks to 183, green bounce closes 215
    bars = [
        {"date": "2026-12-24", "open": 165.0, "high": 170.0, "low": 160.0, "close": 166.0, "volume": 1000},
        {"date": "2026-12-28", "open": 166.0, "high": 172.0, "low": 163.0, "close": 170.0, "volume": 900},
        {"date": "2026-12-29", "open": 170.0, "high": 200.0, "low": 169.0, "close": 198.0, "volume": 2000},
        {"date": "2026-12-30", "open": 198.0, "high": 212.0, "low": 194.0, "close": 209.0, "volume": 2200},
        {"date": "2026-12-31", "open": 209.0, "high": 210.0, "low": 183.0, "close": 189.0, "volume": 1400},
        {"date": "2027-01-01", "open": 188.0, "high": 218.0, "low": 187.0, "close": 215.0, "volume": 3500},
    ]
    gz = ipo_base.detect_golden_zone(bars)
    assert gz["golden_zone"] is True
    assert gz["fib_50"] == 186.0
    assert gz["fib_618"] == 179.86
    assert gz["golden_zone_label"].startswith("GZ ")

    # Too short history or red close should return False
    assert ipo_base.detect_golden_zone(bars[:3])["golden_zone"] is False
    bad_bounce = list(bars[:-1]) + [{"date": "2027-01-01", "open": 195.0, "high": 196.0, "low": 170.0, "close": 172.0, "volume": 3500}]
    assert ipo_base.detect_golden_zone(bad_bounce)["golden_zone"] is False


def test_detect_ipo_uturn_ready_and_triggered():
    # Day 1 listing low = 100; breaks below on Day 3 (94); recovers above 100 & EMAs;
    # forms 3 tight days (108-112, range <= 6%, candle <= 4%, vol <= 40% of avg)
    bars = [
        {"date": "2026-12-01", "open": 105.0, "high": 108.0, "low": 100.0, "close": 103.0, "volume": 5_000_000},
        {"date": "2026-12-02", "open": 103.0, "high": 104.0, "low": 98.0, "close": 99.0, "volume": 2_000_000},
        {"date": "2026-12-03", "open": 99.0, "high": 100.0, "low": 94.0, "close": 96.0, "volume": 2_000_000},
        {"date": "2026-12-04", "open": 96.0, "high": 101.0, "low": 95.0, "close": 100.0, "volume": 1_800_000},
        {"date": "2026-12-05", "open": 100.0, "high": 103.0, "low": 99.0, "close": 102.0, "volume": 1_800_000},
        {"date": "2026-12-08", "open": 102.0, "high": 105.0, "low": 101.0, "close": 104.0, "volume": 1_800_000},
        {"date": "2026-12-09", "open": 104.0, "high": 107.0, "low": 103.0, "close": 106.0, "volume": 1_800_000},
        {"date": "2026-12-10", "open": 106.0, "high": 109.0, "low": 105.0, "close": 108.0, "volume": 1_800_000},
        {"date": "2026-12-11", "open": 108.0, "high": 110.0, "low": 107.0, "close": 109.0, "volume": 1_500_000},
        {"date": "2026-12-12", "open": 109.0, "high": 111.0, "low": 108.0, "close": 110.0, "volume": 1_200_000},
        {"date": "2026-12-15", "open": 110.0, "high": 111.5, "low": 109.0, "close": 110.5, "volume": 400_000},
    ]
    ut_ready = ipo_base.detect_ipo_uturn("AZADTEST", bars, min_turnover_cr=10.0)
    assert ut_ready is not None and ut_ready["uturn_status"] == "Ready"
    assert ut_ready["entry"] == 111.5
    assert ut_ready["stop"] == round(111.5 * 0.97, 2)

    # Next day breaks above 111.5 -> Triggered
    bars_trig = bars + [{"date": "2026-12-16", "open": 111.6, "high": 116.0, "low": 111.2, "close": 115.2, "volume": 2_500_000}]
    ut_trig = ipo_base.detect_ipo_uturn("AZADTEST", bars_trig, min_turnover_cr=10.0)
    assert ut_trig is not None and ut_trig["uturn_status"] == "Triggered"
    assert ut_trig["gap_skip"] is False

    # Huge >5% gap up open -> flagged gap_skip=True
    bars_gap = bars + [{"date": "2026-12-16", "open": 119.0, "high": 122.0, "low": 118.0, "close": 121.0, "volume": 3_000_000}]
    ut_gap = ipo_base.detect_ipo_uturn("AZADTEST", bars_gap, min_turnover_cr=10.0)
    assert ut_gap is not None and ut_gap["uturn_status"] == "Triggered" and ut_gap["gap_skip"] is True
