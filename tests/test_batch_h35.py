from __future__ import annotations

from unittest.mock import patch

import numpy as np
import pandas as pd

import sector_export


def test_h35_ipo_vs_main_history_uses_point_in_time_cohort():
    idx = pd.date_range("2025-11-01", periods=250, freq="B")
    main_a = pd.Series(np.linspace(100, 120, 250), index=idx)
    ipo_old = pd.Series(np.nan, index=idx)
    ipo_old.iloc[-30:] = np.linspace(50, 60, 30)
    # New IPO listed only 12 sessions ago: < 10 bars on day -9 of history_10d!
    ipo_new = pd.Series(np.nan, index=idx)
    ipo_new.iloc[-12:] = np.linspace(80, 95, 12)

    close_df = pd.DataFrame(
        {"MAIN_A": main_a, "IPO_OLD": ipo_old, "IPO_NEW": ipo_new},
        index=idx,
    )
    with patch("yfinance.download", return_value=pd.DataFrame()):
        out = sector_export.compute_ipo_vs_main_payload(
            close_df,
            asof_ymd=str(idx[-1])[:10],
            young_ipo_symbols=["IPO_OLD", "IPO_NEW"],
        )

    hist = out.get("history_10d") or out.get("history") or []
    assert len(hist) >= 5
    # On the earliest day of history_10d, IPO_NEW only had ~3 bars (<10), so ipo_count must be 1
    assert hist[0]["ipo_count"] == 1
    # On the latest day, IPO_NEW has 12 bars (>=10), so ipo_count must be 2
    assert hist[-1]["ipo_count"] == 2
