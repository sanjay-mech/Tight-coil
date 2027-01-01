from __future__ import annotations

import datetime as dt
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import bearish_fno_scan as bfs


def _make_downtrend_base(n: int = 55, start_price: float = 200.0, step: float = 0.8, vol: int = 1000):
    bars = []
    d = dt.date(2026, 9, 1)
    price = start_price
    while len(bars) < n:
        if d.weekday() < 5:
            bars.append({
                "date": d.isoformat(),
                "open": round(price + 0.5, 2),
                "high": round(price + 1.5, 2),
                "low": round(price - 1.5, 2),
                "close": round(price, 2),
                "volume": vol,
            })
            price -= step
        d += dt.timedelta(days=1)
    return bars, d


def _next_weekday(d: dt.date) -> dt.date:
    while d.weekday() >= 5:
        d += dt.timedelta(days=1)
    return d


def test_tight_coil_breakdown_ready_and_triggered():
    cfg = bfs.load_config()
    bars, d = _make_downtrend_base(55, start_price=200.0, step=0.6, vol=1000)
    last_c = bars[-1]["close"]

    # Add 5 tight low-volume coil bars around last_c
    for _ in range(5):
        d = _next_weekday(d)
        bars.append({
            "date": d.isoformat(),
            "open": round(last_c, 2),
            "high": round(last_c + 1.2, 2),
            "low": round(last_c - 1.2, 2),
            "close": round(last_c - 0.3, 2),
            "volume": 500,
        })
        d += dt.timedelta(days=1)

    closes = [b["close"] for b in bars]
    det_ready = bfs._detect_setups_at(
        bars, len(bars) - 1, bfs._ema_series(closes, 9), bfs._ema_series(closes, 20), bfs._ema_series(closes, 50), cfg
    )
    assert det_ready is not None
    assert det_ready["setup"] == "Tight-Coil BD"
    assert det_ready["status"] == "Ready"

    # Now add a heavy-volume breakdown candle below coil low
    coil_low = min(b["low"] for b in bars[-5:])
    d = _next_weekday(d)
    bars.append({
        "date": d.isoformat(),
        "open": round(coil_low + 0.5, 2),
        "high": round(coil_low + 0.6, 2),
        "low": round(coil_low - 3.0, 2),
        "close": round(coil_low - 2.6, 2),
        "volume": 2500,
    })
    closes = [b["close"] for b in bars]
    det_trig = bfs._detect_setups_at(
        bars, len(bars) - 1, bfs._ema_series(closes, 9), bfs._ema_series(closes, 20), bfs._ema_series(closes, 50), cfg
    )
    assert det_trig is not None
    assert det_trig["setup"] == "Tight-Coil BD"
    assert det_trig["status"] == "Triggered"
    assert det_trig["rvol"] >= 1.8
    assert det_trig["stop"] > det_trig["entry"] > det_trig["target_2r"]


def test_support_breakdown_20d_low():
    cfg = bfs.load_config()
    cfg["max_coil_width_pct"] = 0.5  # disable Tight-Coil so Support BD triggers cleanly
    bars, d = _make_downtrend_base(55, start_price=250.0, step=0.2, vol=1000)
    # Create wider choppy range so coil doesn't trigger
    for i in range(6):
        d = _next_weekday(d)
        px = bars[-1]["close"] + (4 if i % 2 == 0 else -2)
        bars.append({
            "date": d.isoformat(),
            "open": px,
            "high": px + 5.0,
            "low": px - 4.0,
            "close": px - 1.0,
            "volume": 1200,
        })
        d += dt.timedelta(days=1)

    low20 = min(b["low"] for b in bars[-20:])
    d = _next_weekday(d)
    bars.append({
        "date": d.isoformat(),
        "open": round(low20 + 2.0, 2),
        "high": round(low20 + 2.5, 2),
        "low": round(low20 - 3.5, 2),
        "close": round(low20 - 3.0, 2),
        "volume": 2500,
    })
    closes = [b["close"] for b in bars]
    det = bfs._detect_setups_at(
        bars, len(bars) - 1, bfs._ema_series(closes, 9), bfs._ema_series(closes, 20), bfs._ema_series(closes, 50), cfg
    )
    assert det is not None
    assert det["setup"] == "Support BD"
    assert det["status"] == "Triggered"
    assert det["close_pos"] <= 0.25


def test_confluence_score_and_market_regime():
    cfg = bfs.load_config()
    score, tags = bfs._compute_confluence_score(
        weak_sector=True,
        rs_vs_nifty=-5.2,
        rvol=2.4,
        tf_1h_align=True,
        close_pos=0.15,
        clean_air=True,
        cfg=cfg,
    )
    assert score == 100
    assert "Weak Sector" in tags
    assert "1D+1H ★" in tags

    nifty_dn = [{"date": f"2026-11-{i:02d}", "close": 25000.0 - i * 30} for i in range(1, 26)]
    reg = bfs.compute_market_regime(nifty_dn)
    assert reg["regime"] == "Risk-Off"
    assert reg["pe_bias"] == "Favorable for PE"


def test_backtest_time_stop_and_target_hit():
    cfg = bfs.load_config()
    cfg["time_stop_bars"] = 2
    bars, d = _make_downtrend_base(55, start_price=200.0, step=0.6, vol=1000)
    last_c = bars[-1]["close"]
    for _ in range(5):
        d = _next_weekday(d)
        bars.append({
            "date": d.isoformat(),
            "open": round(last_c, 2),
            "high": round(last_c + 1.0, 2),
            "low": round(last_c - 1.0, 2),
            "close": round(last_c - 0.2, 2),
            "volume": 500,
        })
        d += dt.timedelta(days=1)

    coil_low = min(b["low"] for b in bars[-5:])
    d = _next_weekday(d)
    # Trigger breakdown bar
    bars.append({
        "date": d.isoformat(),
        "open": round(coil_low + 0.3, 2),
        "high": round(coil_low + 0.5, 2),
        "low": round(coil_low - 1.5, 2),
        "close": round(coil_low - 1.2, 2),
        "volume": 2500,
    })
    d += dt.timedelta(days=1)
    # 2 sideways bars -> must trigger Time Stop on bar 2
    for _ in range(2):
        d = _next_weekday(d)
        bars.append({
            "date": d.isoformat(),
            "open": round(coil_low, 2),
            "high": round(coil_low + 0.6, 2),
            "low": round(coil_low - 0.4, 2),
            "close": round(coil_low + 0.1, 2),
            "volume": 800,
        })
        d += dt.timedelta(days=1)

    sigs = bfs.backtest_symbol("TESTPE", bars, cfg)
    assert len(sigs) >= 1
    assert sigs[-1]["outcome"] == "Time Stop"
    stats = bfs.compute_backtest_stats(sigs)
    assert stats["overall"]["time_stops"] >= 1


def test_bearish_fno_telegram_alerts_filter_and_dedupe(tmp_path):
    payload = {
        "generated_at_ist": "2026-12-30 18:10 IST",
        "market_regime": {"regime": "Risk-Off", "pe_bias": "Favorable for PE"},
        "rows": [
            {
                "symbol": "APLUS_PE", "setup": "Tight-Coil BD", "status": "Triggered", "score": 85,
                "date": "2026-12-30", "entry": 500.0, "stop": 520.0, "target_2r": 460.0,
                "rvol": 2.4, "tf_1h_align": True, "weak_sector": True, "rs_20d_pct": -6.1,
                "below_ema200": True, "is_sniper": True, "brk_50d_low": True, "strong_body": True,
                "extended": False,
            },
            {
                "symbol": "EXTENDED_INFO", "setup": "Support BD", "status": "Triggered", "score": 80,
                "date": "2026-12-30", "entry": 200.0, "stop": 210.0, "target_2r": 185.0,
                "extended": True, "extension_pct": 3.4,
            },
            {
                "symbol": "LOWSCORE_SKIP", "setup": "Bear Flag", "status": "Triggered", "score": 50,
                "date": "2026-12-30", "entry": 300.0, "stop": 315.0, "target_2r": 270.0, "extended": False,
            },
            {
                "symbol": "READY_PE", "setup": "Tight-Coil BD", "status": "Ready", "score": 75,
                "date": "2026-12-30", "entry": 100.0, "stop": 104.0, "target_2r": 92.0, "extended": False,
            },
        ],
    }
    sent = []
    st_file = tmp_path / "bfno_alerts.json"
    res1 = bfs.send_bearish_fno_telegram_alerts(
        payload, min_score=70, state_path=st_file, send_fn=lambda m: (sent.append(m) or True)
    )
    assert res1["sent"] is True and res1["new_count"] == 3
    msg = sent[0]
    assert "APLUS_PE" in msg and "READY_PE" in msg and "EXTENDED_INFO" in msg
    assert "Ext -3.4%" in msg
    assert "LOWSCORE_SKIP" not in msg
    assert "RVol 2.40x" in msg and "1D+1H ★" in msg
    assert "A++ SNIPER" in msg and "50D Low Brk" in msg and "Strong Body" in msg

    res2 = bfs.send_bearish_fno_telegram_alerts(
        payload, min_score=70, state_path=st_file, send_fn=lambda m: (sent.append(m) or True)
    )
    assert res2["sent"] is False and res2["new_count"] == 0


def test_ready_hammer_trap_excluded_from_pe_alerts(tmp_path):
    payload = {
        "generated_at_ist": "2027-01-01 10:15 IST",
        "rows": [
            {
                "symbol": "HYUNDAI_TRAP", "setup": "Tight-Coil BD", "status": "Ready", "score": 75,
                "hammer_trap": True, "date": "2027-01-01", "entry": 1788.2, "stop": 1853.4, "target_2r": 1657.8,
            },
        ],
    }
    sent = []
    res = bfs.send_bearish_fno_telegram_alerts(
        payload, min_score=70, state_path=tmp_path / "trap.json", send_fn=lambda m: (sent.append(m) or True)
    )
    assert res["sent"] is False and res["new_count"] == 0


def test_pe_mod_vol_watch_tier_detection_and_alert_exclusion(tmp_path):
    bars = []
    for i in range(55):
        if i < 50:
            c = 120.0 - i * 0.25
            bars.append({"date": f"2026-10-{i+1:02d}", "open": c + 0.5, "high": c + 1.0, "low": c - 1.0, "close": c, "volume": 1000.0})
        else:
            bars.append({"date": f"2026-12-{i-49:02d}", "open": 107.6, "high": 108.5, "low": 106.5, "close": 107.2, "volume": 900.0})
    bars.append({"date": "2026-12-06", "open": 107.2, "high": 107.5, "low": 105.0, "close": 105.3, "volume": 1350.0})
    closes = [b["close"] for b in bars]
    e9, e20, e50 = bfs._ema_series(closes, 9), bfs._ema_series(closes, 20), bfs._ema_series(closes, 50)
    cfg = bfs.load_config()

    assert bfs._detect_setups_at(bars, len(bars) - 1, e9, e20, e50, cfg, include_mod_vol=False) is None
    det_mod = bfs._detect_setups_at(bars, len(bars) - 1, e9, e20, e50, cfg, include_mod_vol=True)
    assert det_mod is not None and det_mod["status"] == "Triggered" and det_mod["mod_vol"] is True

    payload = {
        "generated_at_ist": "2027-01-01 14:05 IST",
        "rows": [
            {
                "symbol": "MODVOL_PE", "setup": "Tight-Coil BD", "status": "Triggered", "score": 85,
                "mod_vol": True, "date": "2027-01-01", "entry": 106.5, "stop": 108.5, "target_2r": 103.5, "rvol": 1.38,
            },
        ],
    }
    sent = []
    res = bfs.send_bearish_fno_telegram_alerts(
        payload, min_score=70, state_path=tmp_path / "mv.json", send_fn=lambda m: (sent.append(m) or True)
    )
    assert res["sent"] is False and res["new_count"] == 0
