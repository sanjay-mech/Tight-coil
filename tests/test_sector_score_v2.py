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


def test_option_b_canonical_buckets_strict_leaders_tags_tiers_and_history():
    # Pharma + Pharma & Health + Medical Care Facilities collapse into ONE bucket
    syms_p = ["P0", "P1", "P2", "P3", "P4", "P5"]
    syms_d = ["D0", "D1", "D2", "D3", "D4"]
    dates = pd.date_range("2025-11-01", periods=70, freq="B")
    data = {s: [100.0 + i * 0.6 for i in range(len(dates))] for s in (syms_p + syms_d)}
    # Make P5 pull back >20% below 52W high so it fails near52 (-15%)
    data["P5"][-1] = data["P5"][-2] * 0.72
    df = pd.DataFrame(data, index=dates)
    smap = {
        "industries": {"Pharma": "Pharma", "Pharma & Health": "Pharma", "Medical Care Facilities": "Pharma", "Defence": "Industrials"},
        "symbols": {
            "P0": {"sector": "Pharma", "industry": "Pharma"},
            "P1": {"sector": "Pharma", "industry": "Pharma & Health"},
            "P2": {"sector": "Pharma", "industry": "Medical Care Facilities"},
            "P3": {"sector": "Pharma", "industry": "Pharma"},
            "P4": {"sector": "Pharma", "industry": "Pharma"},
            "P5": {"sector": "Pharma", "industry": "Pharma"},
            **{s: {"sector": "Industrials", "industry": "Defence"} for s in syms_d},
        },
    }
    rs_stocks = {
        "P0": {"rs": 92}, "P1": {"rs": 88}, "P2": {"rs": 84},  # 3 leaders
        "P3": {"rs": 75}, "P4": {"rs": 60}, "P5": {"rs": 95},  # excluded (<80 or >15% below high)
        "D0": {"rs": 90}, "D1": {"rs": 82}, "D2": {"rs": 70}, "D3": {"rs": 65}, "D4": {"rs": 60},  # 2 leaders
    }
    hist = {
        "entries": [
            {"date": "2026-12-01", "top_n": [{"sector": "Pharma & Healthcare", "rank": 2}]},
            {"date": "2026-12-08", "top_n": [{"sector": "Pharma & Healthcare", "rank": 2}]},
        ]
    }
    sec, _, _ = se.compute_live_sectors_and_setups(
        df, smap, rs_stocks, {}, "2026-12-15", liquid_symbols=set(syms_p + syms_d), score_version="v2", sector_history=hist
    )
    top = sec["top_sectors"]
    names = [r["sector"] for r in top]
    assert names == ["Pharma & Healthcare", "Defence & Aerospace"]
    p = top[0]
    assert p["leaders_passed"] == 3
    assert p["streak_weeks"] == 3
    assert p["streak"] == "3+ weeks in the Top 7"
    assert p["was_rank"] == 2
    assert p["rank_delta"] == 1
    assert any(st.get("tag") in ("tight", "pullback", "extended") for st in p["stocks"])


def test_auto_map_new_ipos_maps_and_caches(tmp_path):
    import json
    from tools.rebuild_sector_map import auto_map_new_ipos

    sm_dir = tmp_path / "docs" / "data" / "sector"
    lists_dir = tmp_path / "docs" / "data" / "lists"
    sm_dir.mkdir(parents=True)
    lists_dir.mkdir(parents=True)
    (sm_dir / "sector_map.json").write_text(json.dumps({
        "asof": "2026-12-25",
        "count": 1,
        "industries": {},
        "sub_industries": {},
        "symbols": {"NEWIPO1": {"sector": "Other", "industry": "Other", "sub_industry": "Other"}},
    }), encoding="utf-8")
    (lists_dir / "young_ipo_symbols.txt").write_text("NEWIPO1\nNEWIPO2\n", encoding="utf-8")

    calls = []
    def fake_fetcher(sym):
        calls.append(sym)
        if sym == "NEWIPO1":
            return {"sector": "Healthcare", "industry": "Biotechnology", "longName": "New Bio Ltd"}
        return {"sector": "Basic Materials", "industry": "Chemicals", "longName": "New Chem Ltd"}

    cache_file = tmp_path / "cache" / "ipo_sector_cache.json"
    res = auto_map_new_ipos(tmp_path, cache_path=cache_file, max_lookups=10, fetcher=fake_fetcher)
    assert res["checked"] == 2 and res["mapped"] == 2
    sm = json.loads((sm_dir / "sector_map.json").read_text(encoding="utf-8"))
    assert sm["symbols"]["NEWIPO1"]["industry"] == "Pharma & Healthcare"
    assert sm["symbols"]["NEWIPO2"]["industry"] == "Chemicals & Specialty"
    assert cache_file.exists()
