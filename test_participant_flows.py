"""Tests for Participant Flows & Nifty Daily Outlook (Slices 1, 2, 4, 5, 6, 7, 8)."""
from __future__ import annotations

import fii_dii_export as fde
import nifty_outlook as no
import nifty_technicals as nt
import participant_flows as pf
import positioning_composite as pc


def test_slice1_parse_participant_oi_full_legs():
    csv_txt = (
        "Participant wise Open Interest (no. of contracts) as on 18-Dec-2026\n"
        "Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short,"
        "Option Index Call Long,Option Index Call Short,Option Index Put Long,Option Index Put Short,"
        "Option Stock Call Long,Option Stock Call Short,Option Stock Put Long,Option Stock Put Short\n"
        "Client,150000,51362,100000,20000,500000,400000,300000,350000,10000,5000,8000,4000\n"
        "DII,40000,23002,200000,100000,1000,2000,5000,1000,0,0,0,0\n"
        "FII,46339,141284,300000,280000,100000,200000,180000,120000,2000,3000,1000,2000\n"
        "Pro,30000,50691,50000,250000,150000,149000,100000,114000,3000,7000,1000,4000\n"
    )
    parsed = fde.parse_participant_oi_csv(csv_txt, "2026-12-18")
    assert parsed is not None
    assert parsed["participants"]["FII"]["fut_idx_long"] == 46339
    assert parsed["participants"]["FII"]["fut_idx_short"] == 141284
    assert parsed["participants"]["FII"]["opt_call_long"] == 100000
    assert parsed["participants"]["FII"]["opt_stk_put_short"] == 2000
    assert "all_index_pcr" in parsed


def test_slice1_and_2_reconciliation_and_worked_example():
    """18 Dec 2026 worked sanity example: total idx fut long chg -4,855 == short chg -4,855."""
    prev = {
        "date": "2026-12-17",
        "participants": {
            "FII": {"fut_idx_long": 44412, "fut_idx_short": 142605},
            "DII": {"fut_idx_long": 40000, "fut_idx_short": 23000},
            "CLIENT": {"fut_idx_long": 156782, "fut_idx_short": 54896},
            "PRO": {"fut_idx_long": 30000, "fut_idx_short": 50693},
        },
    }
    cur = {
        "date": "2026-12-18",
        "participants": {
            "FII": {"fut_idx_long": 46339, "fut_idx_short": 141284},     # +1,927 / -1,321
            "DII": {"fut_idx_long": 40000, "fut_idx_short": 23000},      # 0 / 0
            "CLIENT": {"fut_idx_long": 150000, "fut_idx_short": 51362},  # -6,782 / -3,534
            "PRO": {"fut_idx_long": 30000, "fut_idx_short": 50693},      # 0 / 0
        },
    }
    recon = pf.reconcile_participant_changes(cur, prev)
    assert recon["status"] == "reconciled"
    assert recon["groups"]["fut_idx"]["total_long_chg"] == -4855
    assert recon["groups"]["fut_idx"]["total_short_chg"] == -4855

    flow = pf.classify_participant_flow(cur, prev)
    fii_row = next(r for r in flow["groups"]["fut_idx"]["rows"] if r["participant"] == "FII")
    assert fii_row["long_chg"] == 1927
    assert fii_row["short_chg"] == -1321
    assert fii_row["stance"] == "net bought"
    assert "unwinding" in flow["groups"]["fut_idx"]["plain_read"].lower()

    # Broken reconciliation must be flagged "unreconciled"
    bad_cur = {"date": "2026-12-18", "participants": {**cur["participants"], "PRO": {"fut_idx_long": 31000, "fut_idx_short": 50693}}}
    bad_recon = pf.reconcile_participant_changes(bad_cur, prev)
    assert bad_recon["status"] == "unreconciled"
    assert bad_recon["groups"]["fut_idx"]["diff"] == 1000


def test_slice5_nifty_reference_ranges_and_hit_rate():
    r = no.compute_nifty_reference_ranges(
        spot=25728.55,
        atm_iv_pct=12.0,
        india_vix=13.39,
        atm_strike=25750.0,
        atm_ce_px=142.1,
        atm_pe_px=84.5,
        dte=4,
        asof_date="2026-12-18",
    )
    assert r["day_count_n"] == 252
    assert r["iv_range"]["low"] < 25728.55 < r["iv_range"]["high"]
    assert r["vix_range"]["move_pts"] > r["iv_range"]["move_pts"]
    assert r["atm_straddle_px"] == 226.6
    assert r["straddle_range"] is not None

    # Expiry day (dte=0) hides IV & straddle ranges
    exp = no.compute_nifty_reference_ranges(spot=25728.55, atm_iv_pct=12.0, atm_ce_px=10.0, atm_pe_px=10.0, dte=0)
    assert exp["iv_range"] is None and exp["straddle_range"] is None

    tally = no.compute_range_hit_rate([
        {"range_low": 25500, "range_high": 25900, "actual_low": 25600, "actual_high": 25850},
        {"range_low": 25500, "range_high": 25900, "actual_low": 25400, "actual_high": 25800},
    ])
    assert tally == {"sample_size": 2, "hits": 1, "hit_pct": 50.0}


def test_slice6_nifty_technicals_and_ichimoku():
    bars = [{"close": 25000.0 + i * 5.0, "high": 25020.0 + i * 5.0, "low": 24980.0 + i * 5.0} for i in range(220)]
    tech = nt.compute_nifty_technicals(bars, asof_date="2026-12-18")
    assert tech["bars_count"] == 220
    assert all(m["value"] is not None and m["position"] == "above" for m in tech["mas"])
    ic = tech["ichimoku"]
    assert ic["close_vs_cloud"] == "above_cloud"
    assert ic["close_vs_tl"] == "above" and ic["close_vs_sl"] == "above"


def test_slice7_and_8_tpbi_and_private_note(tmp_path, monkeypatch):
    tpbi = pc.compute_tpbi(fii_long_pct=24.7, nifty_pcr=0.92, india_vix=13.39, p50_dma=45.0, fii_cash_5d_cr=2000.0)
    assert "MMI" not in tpbi["name"]
    assert 0.0 <= tpbi["score"] <= 100.0
    note = pc.build_daily_outlook_note("2026-12-18", spot=25728.55, tpbi=tpbi)
    assert "25,728.55" in note and "not investment advice" in note.lower()

    (tmp_path / "docs" / "data").mkdir(parents=True)
    sent = []

    class _Resp:
        status_code = 200

    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "tok")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "public_999")
    monkeypatch.delenv("TELEGRAM_ADMIN_CHAT_ID", raising=False)
    assert pc.send_outlook_private_digest(tmp_path, note, post_fn=lambda u, json=None, timeout=None: sent.append(json) or _Resp()) is False
    assert sent == []
