"""Regression tests for non-finite contraction_ratio and strict JSON serialization."""
from __future__ import annotations

import json
import math
from pathlib import Path

import pandas as pd
import pytest

from export_site import _json_dumps_strict, _safe_float
from screener import CONFIG, compute_indicators, evaluate_bar_at


def test_flat_bars_contraction_ratio_is_none_and_fails_rule() -> None:
    idx = pd.date_range("2026-01-01", periods=240, freq="B", tz="Asia/Kolkata")
    closes = [138.1] * 210 + [145.0] * 30
    df = pd.DataFrame(
        {
            "open": closes,
            "high": closes,
            "low": closes,
            "close": closes,
            "volume": [0.0] * 240,
        },
        index=idx,
    )
    df_ind = compute_indicators(df, CONFIG)
    ev = evaluate_bar_at(
        symbol="FLATTEST",
        timeframe="1d",
        df_ind=df_ind,
        idx=len(df_ind) - 1,
        cfg=CONFIG,
    )
    assert ev.contraction_ratio is None
    assert ev.is_tight_coil is False
    assert ev.bonuses.get("coil_contraction") is False
    assert "FAIL" in str(ev.rule_details.get("coil_contraction", ""))
    assert "N/A" in str(ev.rule_details.get("coil_contraction", ""))
    assert _safe_float(ev.contraction_ratio, 2) is None


def test_json_dumps_strict_converts_non_finite_to_null() -> None:
    payload = {
        "a": float("inf"),
        "b": float("-inf"),
        "c": float("nan"),
        "nested": [{"x": float("inf"), "ok": 1.25}],
    }
    raw = _json_dumps_strict(payload, separators=(",", ":"))
    assert "Infinity" not in raw
    assert "NaN" not in raw

    def _reject_const(val: str) -> None:
        raise ValueError(f"Non-finite JSON constant: {val}")

    parsed = json.loads(raw, parse_constant=_reject_const)
    assert parsed == {"a": None, "b": None, "c": None, "nested": [{"x": None, "ok": 1.25}]}


def test_kalyani_chart_json_is_strictly_valid() -> None:
    p = Path("docs/data/charts/KALYANI.json")
    if not p.exists():
        pytest.skip("KALYANI.json not present")
    raw = p.read_text(encoding="utf-8")

    def _reject_const(val: str) -> None:
        raise ValueError(f"Non-finite JSON constant: {val}")

    parsed = json.loads(raw, parse_constant=_reject_const)
    assert isinstance(parsed, dict)
    if "summary" in parsed and isinstance(parsed["summary"], dict):
        assert parsed["summary"].get("contraction_ratio") is None
