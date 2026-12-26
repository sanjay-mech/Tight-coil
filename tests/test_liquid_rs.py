from __future__ import annotations

import pandas as pd

import sector_export


def test_liquid_only_rs_ranks_within_liquid_set_and_marks_illiquid_not_rated():
    idx = pd.bdate_range(end="2026-12-15", periods=260).strftime("%Y-%m-%d")
    # 2 liquid stocks (LIQ_HI, LIQ_LO) and 1 illiquid rocket (ILLIQ_TOP)
    df = pd.DataFrame(
        {
            "LIQ_LO": [100.0 + i * 0.05 for i in range(260)],
            "LIQ_HI": [100.0 + i * 0.40 for i in range(260)],
            "ILLIQ_TOP": [100.0 + i * 1.50 for i in range(260)],
        },
        index=idx,
    )
    sector_map = {
        "symbols": {
            "LIQ_LO": {"sector": "IT", "industry": "IT Services"},
            "LIQ_HI": {"sector": "IT", "industry": "IT Services"},
            "ILLIQ_TOP": {"sector": "IT", "industry": "IT Services"},
        },
        "industries": {"IT Services": "IT"},
    }

    res = sector_export.compute_live_rs_payload(
        df,
        sector_map,
        existing_rs={},
        asof_ymd="2026-12-15",
        liquid_symbols={"LIQ_LO", "LIQ_HI"},
        liquid_only=True,
    )

    assert res["rated_count"] == 2
    assert res["rated_all_count"] == 3
    assert res["stocks"]["LIQ_HI"]["rs"] == 99
    assert res["stocks"]["LIQ_LO"]["rs"] == 1
    assert res["stocks"]["ILLIQ_TOP"]["rs"] is None
    assert res["stocks"]["ILLIQ_TOP"]["rs_status"] == "not_rated"
    assert res["stocks"]["ILLIQ_TOP"]["rs_all"] == 99

    # Sector score uses liquid RS only (avg of 1 and 99 = 50, not skewed by ILLIQ_TOP)
    sectors, _, _ = sector_export.compute_live_sectors_and_setups(
        df, sector_map, res["stocks"], {}, "2026-12-15"
    )
    assert len(sectors["top_sectors"]) == 1
    assert sectors["top_sectors"][0]["sector"] == "IT Services"


def test_short_history_rs_ranked_separately_and_marked_provisional():
    idx = pd.bdate_range(end="2026-12-15", periods=260).strftime("%Y-%m-%d")
    # 2 full-year stocks (260 bars) + 2 short-history stocks (80 bars) + 1 too-short stock (30 bars)
    # SHORT_ROCKET surges massively, but must NOT push FULL_HI down from RS 99.
    full_lo = [100.0 + i * 0.05 for i in range(260)]
    full_hi = [100.0 + i * 0.25 for i in range(260)]
    short_lo = [None] * 180 + [100.0 + i * 0.02 for i in range(80)]
    short_rocket = [None] * 180 + [100.0 + i * 5.0 for i in range(80)]
    too_short = [None] * 230 + [100.0 + i * 1.0 for i in range(30)]

    df = pd.DataFrame(
        {
            "FULL_LO": full_lo,
            "FULL_HI": full_hi,
            "SHORT_LO": short_lo,
            "SHORT_ROCKET": short_rocket,
            "TOO_SHORT": too_short,
        },
        index=idx,
    )
    res = sector_export.compute_live_rs_payload(
        df,
        sector_map={"symbols": {}, "industries": {}},
        existing_rs={},
        asof_ymd="2026-12-15",
        liquid_only=False,
    )

    assert res["rated_full_count"] == 2
    assert res["rated_provisional_count"] == 2
    assert res["rated_count"] == 4

    # Full-year pool ranked independently (SHORT_ROCKET does not distort FULL_HI)
    assert res["stocks"]["FULL_HI"]["rs"] == 99
    assert res["stocks"]["FULL_LO"]["rs"] == 1
    assert res["stocks"]["FULL_HI"]["rs_status"] == "rated"
    assert res["stocks"]["FULL_HI"]["rs_provisional"] is False

    # Short-history pool ranked independently and marked provisional
    assert res["stocks"]["SHORT_ROCKET"]["rs"] == 99
    assert res["stocks"]["SHORT_LO"]["rs"] == 1
    assert res["stocks"]["SHORT_ROCKET"]["rs_status"] == "provisional"
    assert res["stocks"]["SHORT_ROCKET"]["rs_provisional"] is True
    assert res["stocks"]["SHORT_ROCKET"]["rs_history_bars"] == 80

    # Too-short stock (< 60 bars) remains not_rated
    assert res["stocks"]["TOO_SHORT"]["rs"] is None
    assert res["stocks"]["TOO_SHORT"]["rs_status"] == "not_rated"
    assert res["stocks"]["TOO_SHORT"]["rs_provisional"] is False
