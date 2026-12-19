"""Slices 7 & 8: TradeMatrix Positioning & Breadth Index (TPBI) and deterministic daily note.

Original composite (NOT 'MMI' — no third-party branding or formulas copied).
Educational analysis only; no claims of predictive power or trading advice.
"""
from __future__ import annotations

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
) -> Dict[str, Any]:
    """Compute the original TradeMatrix Positioning & Breadth Index (TPBI, 0-100)."""
    comps: Dict[str, Dict[str, Any]] = {}
    weighted_sum = 0.0
    weight_used = 0.0

    def _add(key: str, raw: Optional[float], scaled: Optional[float], label: str) -> None:
        nonlocal weighted_sum, weight_used
        w = TPBI_WEIGHTS[key]
        if raw is not None and scaled is not None:
            s_r = round(scaled, 1)
            comps[key] = {"label": label, "raw": round(float(raw), 2), "score": s_r, "weight": w}
            weighted_sum += s_r * w
            weight_used += w
        else:
            comps[key] = {"label": label, "raw": None, "score": None, "weight": w}

    _add("fii_long_pct", fii_long_pct, _clamp(float(fii_long_pct)) if fii_long_pct is not None else None, "FII Index Fut Long%")
    _add("nifty_pcr", nifty_pcr, _lin_scale(float(nifty_pcr), 0.6, 1.4) if nifty_pcr is not None else None, "Nifty PCR (OI)")
    _add("india_vix_inv", india_vix, (100.0 - _lin_scale(float(india_vix), 10.0, 30.0)) if india_vix is not None else None, "India VIX (Inverse)")
    _add("p50_dma", p50_dma, _clamp(float(p50_dma)) if p50_dma is not None else None, "% Stocks > 50-DMA")
    _add("fii_cash_5d", fii_cash_5d_cr, _lin_scale(float(fii_cash_5d_cr), -15000.0, 15000.0) if fii_cash_5d_cr is not None else None, "FII 5D Cash (Cr)")

    score = round(weighted_sum / weight_used, 1) if weight_used > 0 else None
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
    technicals: Optional[Dict[str, Any]] = None,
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
    if technicals and technicals.get("ichimoku"):
        ic = technicals["ichimoku"]
        if ic.get("close_vs_cloud"):
            lines.append(f"• Daily Ichimoku (9,26,52): close is {ic['close_vs_cloud'].replace('_', ' ')}; TL={ic.get('tenkan_tl')}, SL={ic.get('kijun_sl')}.")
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
