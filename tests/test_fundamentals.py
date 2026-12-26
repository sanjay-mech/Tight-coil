"""Unit tests for Stage 3 Fundamentals scoring, SEBI deadline, negative bases, and guidance."""
import datetime as dt
import fundamentals_export as fe


def _cfg():
    return {
        "peer_count": 6,
        "sebi_deadline_days_default": 45,
        "sebi_deadline_days_march": 60,
        "guidance_positive_keywords": ["raised guidance", "revised upward"],
        "guidance_negative_keywords": ["lowered guidance", "cut guidance"],
    }


def test_safe_growth_handles_losses_and_negative_bases():
    assert fe.safe_growth_pct(None, 100.0) == (None, None)
    assert fe.safe_growth_pct(100.0, 0.0) == (None, "zero base")
    g, note = fe.safe_growth_pct(50.0, -100.0)
    assert g == 150.0 and "turnaround" in note
    g2, note2 = fe.safe_growth_pct(-40.0, -100.0)
    assert g2 == 60.0 and "negative base" in note2
    g3, note3 = fe.safe_growth_pct(-20.0, 100.0)
    assert g3 == -120.0 and "swing to loss" in note3


def test_sebi_results_deadline_45_and_60_for_march():
    today = dt.date(2026, 12, 26)
    # After Sep 2026 quarter -> next quarter is Dec 2026 -> +45 days = 14 Feb 2027
    d_dec = fe.sebi_results_deadline(dt.date(2026, 9, 30), today, _cfg())
    assert d_dec["deadline_date"] == "2027-02-14"
    assert d_dec["rule_days"] == 45
    assert d_dec["days_left"] == (dt.date(2027, 2, 14) - today).days

    # After Dec 2026 quarter -> next quarter is Mar 2027 -> +60 days = 30 May 2027
    d_mar = fe.sebi_results_deadline(dt.date(2026, 12, 31), today, _cfg())
    assert d_mar["deadline_date"] == "2027-05-30"
    assert d_mar["rule_days"] == 60


def test_detect_guidance_keywords_no_ai():
    assert fe.detect_guidance_from_text("", _cfg())["value"] == "Not clear"
    assert fe.detect_guidance_from_text("Management raised guidance for FY27.", _cfg())["value"] == "Yes"
    assert fe.detect_guidance_from_text("We lowered guidance due to pricing.", _cfg())["value"] == "No"
    assert fe.detect_guidance_from_text("Mixed: raised guidance in India but lowered guidance in EU.", _cfg())["value"] == "Not clear"


def test_equal_weight_score_excludes_missing_never_zero():
    metrics = {
        "sales_yoy_vs_peers_pp": 5.0,       # 1
        "growth_accel_label": "Accelerating", "growth_accel_pp": 3.0,  # 1
        "operating_leverage_label": None,   # missing -> excluded!
        "sales_pace_vs_fy_pct": -2.0,       # 0
        "roe_trend_label": None,            # missing -> excluded!
        "guidance_label": "Not clear",      # missing -> excluded!
    }
    sc = fe.score_equal_weight(metrics)
    assert sc["available_metrics"] == 3
    assert sc["points_earned"] == 2.0
    assert sc["score"] == 67  # round(2/3 * 100), NOT 2/6


def test_select_peers_six_largest_plus_target():
    profs = [{"symbol": f"P{i}", "market_cap_cr": float(i * 100)} for i in range(1, 10)]
    target = {"symbol": "TINY", "market_cap_cr": 10.0}
    chosen = fe.select_peers("TINY", profs + [target], peer_count=6)
    syms = [p["symbol"] for p in chosen]
    assert syms[0] == "TINY"
    assert len(syms) == 7
    assert "P9" in syms and "P4" in syms and "P3" not in syms


def test_parse_screener_quarters_extracts_sales_and_pat():
    sample_html = """
    <section id="quarters">
      <table>
        <thead><tr><th></th><th>Sep 2025</th><th>Jun 2026</th><th>Sep 2026</th></tr></thead>
        <tbody>
          <tr><td>Sales +</td><td>1,632</td><td>1,936</td><td>1,940</td></tr>
          <tr><td>YoY Sales growth</td><td>+10%</td><td>+10%</td><td>+19%</td></tr>
          <tr><td>Net Profit +</td><td>218</td><td>259</td><td>345</td></tr>
        </tbody>
      </table>
    </section>
    """
    rows = fe.parse_screener_quarters(sample_html)
    assert len(rows) == 3
    assert rows[0]["date"] == "2026-09-30"
    assert rows[0]["sales_cr"] == 1940.0
    assert rows[0]["pat_cr"] == 345.0
    assert rows[0]["source"] == "screener"
    assert rows[2]["date"] == "2025-09-30"
    assert rows[2]["sales_cr"] == 1632.0
    assert rows[2]["pat_cr"] == 218.0
