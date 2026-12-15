"""Unit tests for Task AE: Sector Score v2 (liquid-only, min_group_size=5) vs v1 flag."""
import pandas as pd
import sector_export as se


def _make_df(syms):
    dates = pd.date_range("2025-11-01", periods=70, freq="B")
    data = {}
    for idx, sym in enumerate(syms):
        base = 100.0 + idx * 5.0
        data[sym] = [base + i * 0.6 for i in range(len(dates))]
    return pd.DataFrame(data, index=dates)


def test_sector_score_v2_enforces_liquid_min5_and_v1_allows_min3():
    # Group A has 5 liquid stocks -> survives in both v1 and v2
    # Group B has 4 stocks (only 3 liquid) -> survives in v1 (min 3), excluded in v2 (min 5)
    grp_a = [f"A{i}" for i in range(5)]
    grp_b = [f"B{i}" for i in range(4)]
    df = _make_df(grp_a + grp_b)
    sector_map = {
        "industries": {"Alpha Ind": "Tech", "Beta Ind": "Consumer"},
        "symbols": {
            **{s: {"sector": "Tech", "industry": "Alpha Ind"} for s in grp_a},
            **{s: {"sector": "Consumer", "industry": "Beta Ind"} for s in grp_b},
        },
    }
    rs_stocks = {s: {"rs": 85} for s in (grp_a + grp_b)}
    liquid = set(grp_a) | {"B0", "B1", "B2"}

    sec_v2, _, _ = se.compute_live_sectors_and_setups(
        df, sector_map, rs_stocks, {}, "2026-12-15", liquid_symbols=liquid, score_version="v2"
    )
    assert sec_v2["score_version"] == "v2"
    names_v2 = [r["sector"] for r in sec_v2["top_sectors"]]
    assert "Alpha Ind" in names_v2
    assert "Beta Ind" not in names_v2
    # lookup_by_symbol still covers all symbols
    assert "B3" in sec_v2["lookup_by_symbol"]

    sec_v1, _, _ = se.compute_live_sectors_and_setups(
        df, sector_map, rs_stocks, {}, "2026-12-15", liquid_symbols=liquid, score_version="v1"
    )
    assert sec_v1["score_version"] == "v1"
    names_v1 = [r["sector"] for r in sec_v1["top_sectors"]]
    assert "Alpha Ind" in names_v1
    assert "Beta Ind" in names_v1


def test_sector_score_tie_breaking_deterministic():
    g1 = [f"G1_{i}" for i in range(5)]
    g2 = [f"G2_{i}" for i in range(5)]
    df = _make_df(g1 + g2)
    # Force identical prices so returns and scores tie, breaking alphabetically by sector name
    for s in g2:
        df[s] = df[g1[0]]
    for s in g1:
        df[s] = df[g1[0]]
    sector_map = {
        "industries": {"Zeta Ind": "Tech", "Alpha Ind": "Tech"},
        "symbols": {
            **{s: {"sector": "Tech", "industry": "Zeta Ind"} for s in g1},
            **{s: {"sector": "Tech", "industry": "Alpha Ind"} for s in g2},
        },
    }
    rs_stocks = {s: {"rs": 80} for s in (g1 + g2)}
    sec_v2, _, _ = se.compute_live_sectors_and_setups(
        df, sector_map, rs_stocks, {}, "2026-12-15", liquid_symbols=set(g1 + g2), score_version="v2"
    )
    names = [r["sector"] for r in sec_v2["top_sectors"]]
    assert names == ["Alpha Ind", "Zeta Ind"]


def test_money_flow_and_index_family_tags():
    syms = ["L1", "L2", "M1", "M2"]
    dates = pd.date_range("2025-11-01", periods=30, freq="B")
    df = pd.DataFrame({
        "L1": [100 + i * 0.2 for i in range(30)],
        "L2": [100 + i * 0.2 for i in range(30)],
        "M1": [100 + i * 1.2 for i in range(30)],
        "M2": [100 + i * 1.2 for i in range(30)],
    }, index=dates)
    flow = se.compute_money_flow_payload(
        df, "2026-12-15", cap_buckets={"Large Cap": ["L1", "L2"], "Mid Cap": ["M1", "M2"]}
    )
    assert flow["leader"] == "Mid Cap"
    assert len(flow["segments"]) == 2
    assert any(s["leading"] and s["name"] == "Mid Cap" for s in flow["segments"])

    idx_payload = {
        "indices": [
            {"rank": 1, "sector": "NIFTY PHARMA"},
            {"rank": 4, "sector": "NIFTY HEALTHCARE"},
            {"rank": 5, "sector": "NIFTY AUTO"},
        ]
    }
    se.add_index_family_tags(idx_payload)
    assert "dup_of" not in idx_payload["indices"][0]
    assert idx_payload["indices"][1]["dup_of"] == "NIFTY PHARMA"
    assert "dup_of" not in idx_payload["indices"][2]
