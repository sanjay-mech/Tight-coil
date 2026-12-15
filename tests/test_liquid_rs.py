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
