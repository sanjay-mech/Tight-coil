from __future__ import annotations

import explainable_rules as er


def test_f9_unknown_input_suppresses_confirmation():
    preds = [
        er.evaluate_predicate(rule_id="ema_stack", raw_value=1.0, operator="==", threshold=1.0),
        er.evaluate_predicate(rule_id="coil_width", raw_value=2.1, operator="<=", threshold=3.5, unit="%"),
        er.evaluate_predicate(rule_id="strong_close", raw_value=0.82, operator=">=", threshold=0.70),
        er.evaluate_predicate(rule_id="rs_min", raw_value=None, operator=">=", threshold=75.0, required=True),
    ]
    s = er.summarize_predicates(preds)
    assert s["passed"] == 3
    assert s["unknown"] == 1
    assert s["confirmed"] is False
    assert "3/4 checks (1 unknown)" == s["label"]


def test_f9_compare_rule_versions_detects_changes():
    v1 = [er.evaluate_predicate(rule_id="coil_width", raw_value=3.2, operator="<=", threshold=3.5, formula_version="v1")]
    vn = [er.evaluate_predicate(rule_id="coil_width", raw_value=3.8, operator="<=", threshold=3.5, formula_version="vNext")]
    diffs = er.compare_rule_versions(v1, vn)
    assert len(diffs) == 1
    assert diffs[0]["v1_status"] == "pass"
    assert diffs[0]["vnext_status"] == "fail"
