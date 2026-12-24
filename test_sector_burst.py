"""Unit tests for sector_burst.py intraday group-movers detector."""
from __future__ import annotations

import sector_burst as sb


def test_compute_sector_bursts_flags_group_and_skips_other():
    movers = [
        {"symbol": "JKPAPER", "close": 362.0, "pct_chg": 3.68},
        {"symbol": "WSTCSTPAPR", "close": 684.05, "pct_chg": 5.54},
        {"symbol": "TNPL", "close": 136.50, "pct_chg": 3.93},
        {"symbol": "ANDHRAPAP", "close": 61.83, "pct_chg": 4.90},
        {"symbol": "TINY1", "close": 100.0, "pct_chg": 6.0},
        {"symbol": "TINY2", "close": 100.0, "pct_chg": 7.0},
        {"symbol": "TINY3", "close": 100.0, "pct_chg": 8.0},
        {"symbol": "FLAT1", "close": 50.0, "pct_chg": 0.5},
        {"symbol": "FLAT2", "close": 50.0, "pct_chg": 2.5},
    ]
    smap = {
        "JKPAPER": {"sector": "Materials", "industry": "Paper & Packaging"},
        "WSTCSTPAPR": {"sector": "Materials", "industry": "Paper & Packaging"},
        "TNPL": {"sector": "Materials", "industry": "Paper & Packaging"},
        "ANDHRAPAP": {"sector": "Materials", "industry": "Paper & Packaging"},
        "TINY1": {"sector": "Other", "industry": "Other"},
        "TINY2": {"sector": "Other", "industry": "Other"},
        "TINY3": {"sector": "Other", "industry": "Other"},
        "FLAT1": {"sector": "IT", "industry": "IT Services"},
        "FLAT2": {"sector": "IT", "industry": "IT Services"},
    }
    bursts = sb.compute_sector_bursts(movers, smap, min_up_count=3, min_pct_chg=2.0)
    assert len(bursts) == 1
    b = bursts[0]
    assert b["industry"] == "Paper & Packaging"
    assert b["up_2pct_count"] == 4
    assert b["leaders"][0]["symbol"] == "WSTCSTPAPR"
    assert b["breadth_pct"] == 100.0
