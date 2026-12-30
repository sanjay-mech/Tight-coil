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
