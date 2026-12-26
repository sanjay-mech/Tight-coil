"""Tests for Feature 3 Market Banner (Strong / Mixed / Weak)."""
from __future__ import annotations

import market_banner_export as mb


def test_classify_regime_strong_mixed_weak():
    cfg = {
        "strong_ema50_min_pct": 60.0,
        "strong_ema200_min_pct": 55.0,
        "weak_ema50_max_pct": 40.0,
        "weak_ema200_max_pct": 45.0,
    }
    assert mb.classify_regime(65.0, 58.0, cfg) == "Strong"
    assert mb.classify_regime(52.0, 50.0, cfg) == "Mixed"
    assert mb.classify_regime(35.0, 52.0, cfg) == "Weak"
    assert mb.classify_regime(55.0, 40.0, cfg) == "Weak"
    assert mb.classify_regime(None, None, cfg) == "Unknown"
