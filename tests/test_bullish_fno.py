from __future__ import annotations

import datetime as dt
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import bullish_fno_scan as bfs


def _make_uptrend_base(n: int = 55, start_price: float = 100.0, step: float = 0.6, vol: int = 1000):
    bars = []
    d = dt.date(2026, 9, 1)
    price = start_price
    while len(bars) < n:
        if d.weekday() < 5:
            bars.append({
                "date": d.isoformat(),
                "open": round(price - 0.5, 2),
                "high": round(price + 1.5, 2),
                "low": round(price - 1.5, 2),
                "close": round(price, 2),
                "volume": vol,
            })
            price += step
        d += dt.timedelta(days=1)
    return bars, d


def _next_wd(d: dt.date) -> dt.date:
    while d.weekday() >= 5:
        d += dt.timedelta(days=1)
    return d


def test_tight_coil_breakout_ready_and_triggered():
    cfg = bfs.load_config()
    bars, d = _make_uptrend_base(55)
    lc = bars[-1]["close"]
    for _ in range(5):
        d = _next_wd(d)
        bars.append({"date": d.isoformat(), "open": lc, "high": lc + 1.2, "low": lc - 1.2, "close": lc + 0.3, "volume": 500})
        d += dt.timedelta(days=1)

    c = [b["close"] for b in bars]
    det_r = bfs._detect_setups_at(bars, len(bars) - 1, bfs._ema_series(c, 9), bfs._ema_series(c, 20), bfs._ema_series(c, 50), cfg)
    assert det_r is not None and det_r["setup"] == "Tight-Coil BO" and det_r["status"] == "Ready"

    ch = max(b["high"] for b in bars[-5:])
    d = _next_wd(d)
    bars.append({"date": d.isoformat(), "open": ch - 0.4, "high": ch + 3.0, "low": ch - 0.5, "close": ch + 2.7, "volume": 2500})
    c = [b["close"] for b in bars]
    det_t = bfs._detect_setups_at(bars, len(bars) - 1, bfs._ema_series(c, 9), bfs._ema_series(c, 20), bfs._ema_series(c, 50), cfg)
    assert det_t is not None and det_t["setup"] == "Tight-Coil BO" and det_t["status"] == "Triggered"
    assert det_t["target_r"] > det_t["entry"] > det_t["stop"]


def test_bullish_telegram_alerts_and_dedupe(tmp_path):
    payload = {
        "generated_at_ist": "2026-12-30 20:15 IST",
        "market_regime": {"regime": "Risk-On", "ce_bias": "Favorable for CE"},
        "rows": [
            {
                "symbol": "GAPUP_CE", "setup": "20D High BO", "status": "Triggered", "score": 85,
                "date": "2026-12-30", "entry": 1000.0, "stop": 960.0, "target_r": 1060.0,
                "rvol": 2.6, "brk_50d_high": True, "strong_body": True, "gap_up_break": True, "gap_up_pct": 4.2,
                "rsi_hot": True, "rsi14": 74.0, "tf_1h_align": True,
            },
            {
                "symbol": "LOW_SKIP", "setup": "Bull Flag", "status": "Triggered", "score": 50,
                "date": "2026-12-30", "entry": 500.0, "stop": 480.0, "target_r": 530.0,
            },
        ],
    }
    sent = []
    sf = tmp_path / "ce_alerts.json"
    r1 = bfs.send_bullish_fno_telegram_alerts(payload, min_score=70, state_path=sf, send_fn=lambda m: (sent.append(m) or True))
    assert r1["sent"] is True and r1["new_count"] == 1
    assert "GAPUP_CE" in sent[0] and "LOW_SKIP" not in sent[0]
    assert "Gap Up +4.2%" in sent[0] and "RSI 74" in sent[0] and "50D High Brk" in sent[0]

    r2 = bfs.send_bullish_fno_telegram_alerts(payload, min_score=70, state_path=sf, send_fn=lambda m: (sent.append(m) or True))
    assert r2["sent"] is False and r2["new_count"] == 0
