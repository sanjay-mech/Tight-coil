"""Slices 7 & 8: TradeMatrix Positioning & Breadth Index (TPBI) and deterministic daily note.

Original composite (NOT 'MMI' — no third-party branding or formulas copied).
Educational analysis only; no claims of predictive power or trading advice.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional

TPBI_WEIGHTS: Dict[str, float] = {
    "fii_long_pct": 0.25,
    "nifty_pcr": 0.20,
    "india_vix_inv": 0.15,
    "p50_dma": 0.20,
    "fii_cash_5d": 0.20,
}


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def _lin_scale(val: float, lo: float, hi: float) -> float:
    if hi == lo:
        return 50.0
    return _clamp(((val - lo) / (hi - lo)) * 100.0)


def compute_tpbi(
    fii_long_pct: Optional[float] = None,
    nifty_pcr: Optional[float] = None,
    india_vix: Optional[float] = None,
    p50_dma: Optional[float] = None,
    fii_cash_5d_cr: Optional[float] = None,
    min_components: int = 3,
    min_weight: float = 0.75,
) -> Dict[str, Any]:
    """Compute the original TradeMatrix Positioning & Breadth Index (TPBI, 0-100)."""
    comps: Dict[str, Dict[str, Any]] = {}
    weighted_sum = 0.0
    weight_used = 0.0
    used_count = 0

    def _finite(val: Optional[float]) -> Optional[float]:
        if val is None:
            return None
        try:
            f = float(val)
        except (TypeError, ValueError):
            return None
        return f if math.isfinite(f) else None

    def _add(key: str, raw: Optional[float], scaled: Optional[float], label: str) -> None:
        nonlocal weighted_sum, weight_used, used_count
        w = TPBI_WEIGHTS[key]
        rf = _finite(raw)
        sf = _finite(scaled)
        if rf is not None and sf is not None:
            s_r = round(sf, 1)
            comps[key] = {"label": label, "raw": round(rf, 2), "score": s_r, "weight": w}
            weighted_sum += s_r * w
            weight_used += w
            used_count += 1
        else:
            comps[key] = {"label": label, "raw": None, "score": None, "weight": w}

    fl = _finite(fii_long_pct)
    pcr = _finite(nifty_pcr)
    vix = _finite(india_vix)
    p50 = _finite(p50_dma)
    fc = _finite(fii_cash_5d_cr)

    _add("fii_long_pct", fl, _clamp(fl) if fl is not None else None, "FII Index Fut Long%")
    _add("nifty_pcr", pcr, _lin_scale(pcr, 0.6, 1.4) if pcr is not None else None, "Nifty PCR (OI)")
    _add("india_vix_inv", vix, (100.0 - _lin_scale(vix, 10.0, 30.0)) if vix is not None else None, "India VIX (Inverse)")
    _add("p50_dma", p50, _clamp(p50) if p50 is not None else None, "% Stocks > 50-DMA")
    _add("fii_cash_5d", fc, _lin_scale(fc, -15000.0, 15000.0) if fc is not None else None, "FII 5D Cash (Cr)")

    sufficient = used_count >= int(min_components) and weight_used >= float(min_weight) - 1e-9
    score = round(weighted_sum / weight_used, 1) if sufficient else None
    if score is None:
        zone = "Insufficient Data"
    elif score >= 65.0:
        zone = "Risk-On Context"
    elif score >= 40.0:
        zone = "Mixed / Neutral Context"
    else:
        zone = "Cautious / Defensive Context"

    return {
        "name": "TradeMatrix Positioning & Breadth Index (TPBI)",
        "score": score,
        "zone": zone,
        "components_used": used_count,
        "weight_used": round(weight_used, 2),
        "weights": TPBI_WEIGHTS,
        "components": comps,
        "formula": "Weighted average of available 0-100 scaled components (weights renormalized when inputs are missing).",
        "disclaimer": "Original educational composite — no claim of predictive power; not investment advice.",
    }


def build_daily_outlook_note(
    asof_date: str,
    spot: Optional[float] = None,
    flow_summary: Optional[Dict[str, Any]] = None,
    outlook: Optional[Dict[str, Any]] = None,
    tpbi: Optional[Dict[str, Any]] = None,
    source_label: str = "NSE EOD Archives + TradeMatrix Breadth",
) -> str:
    """Deterministic template daily note — every line traced to a computed field."""
    lines: List[str] = [
        f"TradeMatrix Daily Positioning Note · {asof_date} (FINAL EOD)",
    ]
    if spot is not None:
        lines.append(f"• Nifty 50 close: {float(spot):,.2f}.")
    if tpbi and tpbi.get("score") is not None:
        lines.append(f"• TPBI composite: {tpbi['score']:.1f}/100 ({tpbi.get('zone', '')}).")
    if flow_summary and (flow_summary.get("groups") or {}).get("fut_idx"):
        g = flow_summary["groups"]["fut_idx"]
        lines.append(f"• Index Futures flow: {g.get('plain_read', '')}")
    if outlook and outlook.get("iv_range"):
        r = outlook["iv_range"]
        lines.append(f"• Option-implied reference range (IV, N={outlook.get('day_count_n', 252)}): {r['low']:,.2f} to {r['high']:,.2f} (±{r['move_pct']:.2f}%).")
    lines.append(f"Source: {source_label} · Educational only, not investment advice.")
    return "\n".join(lines)


def send_outlook_private_digest(
    base_dir: Path,
    note_text: str,
    post_fn: Optional[Any] = None,
) -> bool:
    """Send daily note strictly to TELEGRAM_ADMIN_CHAT_ID (never to public channel)."""
    import telegram_status as ts

    if not str(note_text or "").strip():
        return False
    kwargs: Dict[str, Any] = {"private_only": True}
    if post_fn is not None:
        kwargs["post_fn"] = post_fn
    return ts.send_telegram_with_status(
        text=note_text,
        kind="daily_outlook",
        status_path=Path(base_dir) / "docs" / "data" / "telegram_status.json",
        **kwargs,
    )
