"""F9: Explainable signal predicates & v1 vs vNext rule comparison schema.

Every rule returns an explicit structured predicate with status in
{'pass', 'fail', 'unknown'} — missing inputs never coerce to True or False.
"""
from __future__ import annotations

import math
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

_OPS: Dict[str, Callable[[float, float], bool]] = {
    ">": lambda a, b: a > b,
    ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b,
    "<=": lambda a, b: a <= b,
    "==": lambda a, b: a == b,
    "!=": lambda a, b: a != b,
}


def evaluate_predicate(
    *,
    rule_id: str,
    raw_value: Optional[float],
    operator: str,
    threshold: float,
    unit: str = "",
    formula_version: str = "v1",
    required_inputs: Optional[Sequence[str]] = None,
    required: bool = True,
    data_asof: Optional[str] = None,
    reason: Optional[str] = None,
) -> Dict[str, Any]:
    """Evaluate a numeric predicate strictly without hiding unknown/missing inputs."""
    if operator not in _OPS:
        raise ValueError(f"Unsupported operator: {operator!r}")

    if raw_value is None or not math.isfinite(float(raw_value)):
        status = "unknown"
        val_out: Optional[float] = None
        msg = reason or f"{rule_id}: missing or non-finite input"
    else:
        val_out = float(raw_value)
        ok = _OPS[operator](val_out, float(threshold))
        status = "pass" if ok else "fail"
        msg = reason or f"{val_out} {operator} {threshold}{unit} -> {status}"

    return {
        "rule_id": str(rule_id),
        "formula_version": str(formula_version),
        "required_inputs": list(required_inputs or []),
        "required": bool(required),
        "raw_value": val_out,
        "operator": operator,
        "threshold": float(threshold),
        "unit": str(unit),
        "status": status,
        "data_asof": data_asof,
        "reason": msg,
    }


def summarize_predicates(predicates: Iterable[Dict[str, Any]]) -> Dict[str, Any]:
    """Summarize predicate statuses; required unknown suppresses confirmed signal."""
    preds = list(predicates)
    passed = sum(1 for p in preds if p.get("status") == "pass")
    failed = sum(1 for p in preds if p.get("status") == "fail")
    unknown = sum(1 for p in preds if p.get("status") == "unknown")
    req_failed = sum(1 for p in preds if p.get("required", True) and p.get("status") == "fail")
    req_unknown = sum(1 for p in preds if p.get("required", True) and p.get("status") == "unknown")
    return {
        "total": len(preds),
        "passed": passed,
        "failed": failed,
        "unknown": unknown,
        "label": f"{passed}/{len(preds)} checks ({unknown} unknown)" if unknown else f"{passed}/{len(preds)} checks",
        "confirmed": (len(preds) > 0) and (req_failed == 0) and (req_unknown == 0),
        "predicates": preds,
    }


def compare_rule_versions(
    v1_predicates: Sequence[Dict[str, Any]],
    vnext_predicates: Sequence[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Diff two predicate lists evaluated on the same frozen snapshot."""
    m1 = {str(p["rule_id"]): p for p in v1_predicates}
    m2 = {str(p["rule_id"]): p for p in vnext_predicates}
    diffs: List[Dict[str, Any]] = []
    for rid in sorted(set(m1) | set(m2)):
        p1, p2 = m1.get(rid), m2.get(rid)
        s1 = p1.get("status") if p1 else "absent"
        s2 = p2.get("status") if p2 else "absent"
        if s1 != s2 or (p1 and p2 and p1.get("raw_value") != p2.get("raw_value")):
            diffs.append({
                "rule_id": rid,
                "v1_status": s1,
                "vnext_status": s2,
                "v1_raw": p1.get("raw_value") if p1 else None,
                "vnext_raw": p2.get("raw_value") if p2 else None,
            })
    return diffs
