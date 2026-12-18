"""Derived EOD F&O Open Interest metrics (Slice 2).

All formulas, thresholds, and edge-case guards match the approved Slice 2 spec.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Dict, List, Optional, Sequence, Tuple

PRICE_CHG_MIN_PCT = 0.25
OI_CHG_MIN_PCT = 1.0
OPT_PRICE_CHG_MIN_PCT = 1.0
OPT_OI_CHG_MIN_PCT = 2.0

METRIC_DEFINITIONS: Dict[str, str] = {
    "buildup": (
        "Uses combined Near + Next month futures OI to avoid rollover distortion. "
        "Price% = (Underlying Close - Prev Underlying Close) / Prev Underlying Close * 100. "
        "OI% = Combined Chg in OI / (Combined OI - Combined Chg in OI) * 100. "
        "Minimum thresholds: |Price%| >= 0.25% and |OI%| >= 1.0% (else 'No clear signal')."
    ),
    "rollover": "Next-month Futures OI / (Near-month + Next-month Futures OI) * 100.",
    "basis": "Basis% = (Near Futures Settlement - Underlying) / Underlying * 100; Annualized Carry = Basis% * (365 / max(1, DTE)).",
    "pcr": "Nearest active expiry: PCR (OI) = Total Put OI / Total Call OI; PCR (Vol) = Total Put Vol / Total Call Vol.",
    "max_pain": "Strike K minimizing total option intrinsic payout at expiry: sum(max(0, K - S)*CE_OI(S) + max(0, S - K)*PE_OI(S)).",
    "strike_activity": (
        "Per-strike option activity from option Close vs Prev Close % and Chg in OI / Prev OI % "
        "(thresholds: |Price%| >= 1.0% and |OI%| >= 2.0%, else 'No clear signal'): "
        "OI up + Price up = Fresh Buying; OI up + Price down = Fresh Writing; "
        "OI down + Price up = Short Covering; OI down + Price down = Long Unwinding."
    ),
    "unusual_activity": (
        "20D OI Spike = Today's Fut OI / 20D Mean Fut OI (min 5 sessions, else n/a). "
        "60D OI Percentile = % of last <=60 sessions with Fut OI <= today (min 20 sessions, else n/a). "
        "Buildup Streak = consecutive days in same buildup class. "
        "Divergence = >=2 consecutive days where Price% >= +0.25% with OI% <= -1.0% (or vice versa)."
    ),
}


def classify_futures_buildup(
    price_chg_pct: Optional[float],
    oi_chg_pct: Optional[float],
    min_price_pct: float = PRICE_CHG_MIN_PCT,
    min_oi_pct: float = OI_CHG_MIN_PCT,
) -> Tuple[str, str]:
    """Return (code, plain_label) for the 4 futures buildup classes or no_signal."""
    if price_chg_pct is None or oi_chg_pct is None:
        return "no_signal", "No clear signal"
    if abs(price_chg_pct) < min_price_pct or abs(oi_chg_pct) < min_oi_pct:
        return "no_signal", "No clear signal"
    if price_chg_pct > 0 and oi_chg_pct > 0:
        return "long_buildup", "Long Buildup"
    if price_chg_pct < 0 and oi_chg_pct > 0:
        return "short_buildup", "Short Buildup"
    if price_chg_pct > 0 and oi_chg_pct < 0:
        return "short_covering", "Short Covering"
    return "long_unwinding", "Long Unwinding"


def classify_option_strike_activity(
    close_px: float,
    prev_close_px: float,
    oi: int,
    chg_oi: int,
    settlement_px: float = 0.0,
    min_price_pct: float = OPT_PRICE_CHG_MIN_PCT,
    min_oi_pct: float = OPT_OI_CHG_MIN_PCT,
) -> Tuple[str, str, Optional[float], Optional[float]]:
    """Classify strike-level option activity into (code, label, price_chg_pct, oi_chg_pct)."""
    px = float(close_px or 0.0) or float(settlement_px or 0.0)
    prev_px = float(prev_close_px or 0.0)
    price_chg_pct: Optional[float] = round(((px - prev_px) / prev_px) * 100.0, 2) if (px > 0 and prev_px > 0) else None
    prev_oi = int(oi or 0) - int(chg_oi or 0)
    oi_chg_pct: Optional[float] = round((int(chg_oi or 0) / prev_oi) * 100.0, 2) if prev_oi > 0 else None

    if price_chg_pct is None or oi_chg_pct is None:
        return "no_signal", "No clear signal", price_chg_pct, oi_chg_pct
    if abs(price_chg_pct) < min_price_pct or abs(oi_chg_pct) < min_oi_pct:
        return "no_signal", "No clear signal", price_chg_pct, oi_chg_pct
    if oi_chg_pct > 0 and price_chg_pct > 0:
        return "fresh_buying", "Fresh Buying", price_chg_pct, oi_chg_pct
    if oi_chg_pct > 0 and price_chg_pct < 0:
        return "fresh_writing", "Fresh Writing", price_chg_pct, oi_chg_pct
    if oi_chg_pct < 0 and price_chg_pct > 0:
        return "short_covering", "Short Covering", price_chg_pct, oi_chg_pct
    return "long_unwinding", "Long Unwinding", price_chg_pct, oi_chg_pct


def top_oi_walls(
    strikes_map: Dict[str, Dict[str, Any]],
    top_n: int = 3,
) -> Dict[str, List[Dict[str, Any]]]:
    """Return top N Call and Put OI strikes for one expiry."""
    calls: List[Dict[str, Any]] = []
    puts: List[Dict[str, Any]] = []
    for st in (strikes_map or {}).values():
        k = float(st.get("strike") or 0.0)
        if k <= 0:
            continue
        ce_oi = int(((st.get("CE") or {}).get("oi")) or 0)
        pe_oi = int(((st.get("PE") or {}).get("oi")) or 0)
        if ce_oi > 0:
            calls.append({"strike": k, "oi": ce_oi})
        if pe_oi > 0:
            puts.append({"strike": k, "oi": pe_oi})
    calls.sort(key=lambda x: x["oi"], reverse=True)
    puts.sort(key=lambda x: x["oi"], reverse=True)
    return {"top_calls": calls[:top_n], "top_puts": puts[:top_n]}


def compute_unusual_activity(
    history_series: Sequence[Dict[str, Any]],
    min_avg_days: int = 5,
    min_pct_days: int = 20,
) -> Dict[str, Any]:
    """Compute 20D OI spike ratio, 60D OI percentile, buildup streak, and price/OI divergence."""
    n = len(history_series)
    if n == 0:
        return {
            "sample_size": 0,
            "oi_20d_ratio": None,
            "oi_60d_pct": None,
            "streak_days": 0,
            "streak_label": None,
            "divergence": None,
        }

    ois = [int(h.get("fut_oi") or 0) for h in history_series if int(h.get("fut_oi") or 0) > 0]
    cur_oi = int(history_series[-1].get("fut_oi") or 0)

    oi_20d_ratio: Optional[float] = None
    win20 = ois[-20:]
    if len(win20) >= min_avg_days and cur_oi > 0:
        avg20 = sum(win20) / len(win20)
        if avg20 > 0:
            oi_20d_ratio = round(cur_oi / avg20, 2)

    oi_60d_pct: Optional[float] = None
    win60 = ois[-60:]
    if len(win60) >= min_pct_days and cur_oi > 0:
        le_cnt = sum(1 for v in win60 if v <= cur_oi)
        oi_60d_pct = round((le_cnt / len(win60)) * 100.0, 1)

    # Buildup streak on non-empty buildup_code
    last_code = str(history_series[-1].get("buildup_code") or "")
    last_lbl = str(history_series[-1].get("buildup_label") or "")
    streak_days = 0
    if last_code and last_code != "no_signal":
        for h in reversed(history_series):
            if str(h.get("buildup_code") or "") == last_code:
                streak_days += 1
            else:
                break

    # Price / OI divergence: >= 2 consecutive sessions of opposite direction
    div_up = 0
    div_dn = 0
    for h in reversed(history_series):
        p = h.get("price_chg_pct")
        o = h.get("oi_chg_pct")
        if p is not None and o is not None and p >= PRICE_CHG_MIN_PCT and o <= -OI_CHG_MIN_PCT:
            if div_dn == 0:
                div_up += 1
            else:
                break
        elif p is not None and o is not None and p <= -PRICE_CHG_MIN_PCT and o >= OI_CHG_MIN_PCT:
            if div_up == 0:
                div_dn += 1
            else:
                break
        else:
            break

    divergence: Optional[str] = None
    if div_up >= 2:
        divergence = f"Price Up / OI Down ({div_up}d)"
    elif div_dn >= 2:
        divergence = f"Price Down / OI Up ({div_dn}d)"

    return {
        "sample_size": n,
        "oi_20d_ratio": oi_20d_ratio,
        "oi_60d_pct": oi_60d_pct,
        "streak_days": streak_days,
        "streak_label": last_lbl if streak_days > 0 else None,
        "divergence": divergence,
    }


def compute_max_pain(strikes_map: Dict[str, Dict[str, Any]]) -> Optional[float]:
    """Compute Max Pain strike from {strike_str: {'strike': float, 'CE': {'oi': int}, 'PE': {'oi': int}}}."""
    rows: List[Tuple[float, int, int]] = []
    for st in strikes_map.values():
        k = float(st.get("strike") or 0.0)
        if k <= 0:
            continue
        ce_oi = int(((st.get("CE") or {}).get("oi")) or 0)
        pe_oi = int(((st.get("PE") or {}).get("oi")) or 0)
        if ce_oi > 0 or pe_oi > 0:
            rows.append((k, ce_oi, pe_oi))
    if not rows:
        return None
    rows.sort(key=lambda x: x[0])
    best_k = rows[0][0]
    best_loss: Optional[float] = None
    for cand_k, _, _ in rows:
        loss = 0.0
        for s, ce_oi, pe_oi in rows:
            if cand_k > s and ce_oi > 0:
                loss += (cand_k - s) * ce_oi
            elif cand_k < s and pe_oi > 0:
                loss += (s - cand_k) * pe_oi
        if best_loss is None or loss < best_loss:
            best_loss = loss
            best_k = cand_k
    return round(best_k, 4)


def compute_options_summary(
    options_by_expiry: Dict[str, Dict[str, Dict[str, Any]]],
    trade_date_iso: str,
) -> Dict[str, Any]:
    """Compute PCR (OI & Vol), Highest Call/Put OI strikes, and Max Pain for nearest active expiry."""
    if not options_by_expiry:
        return {
            "expiry": None,
            "pcr_oi": None,
            "pcr_vol": None,
            "total_ce_oi": 0,
            "total_pe_oi": 0,
            "max_call_strike": None,
            "max_call_oi": 0,
            "max_call_chg_oi": 0,
            "max_put_strike": None,
            "max_put_oi": 0,
            "max_put_chg_oi": 0,
            "max_pain": None,
        }
    expiries = sorted(options_by_expiry.keys())
    active = [e for e in expiries if e >= trade_date_iso]
    nearest_exp = active[0] if active else expiries[0]
    strikes = options_by_expiry.get(nearest_exp) or {}

    tot_ce_oi = 0
    tot_pe_oi = 0
    tot_ce_vol = 0
    tot_pe_vol = 0
    max_c_strike: Optional[float] = None
    max_c_oi = -1
    max_c_chg = 0
    max_p_strike: Optional[float] = None
    max_p_oi = -1
    max_p_chg = 0

    for st in strikes.values():
        k = float(st.get("strike") or 0.0)
        ce = st.get("CE") or {}
        pe = st.get("PE") or {}
        ce_oi = int(ce.get("oi") or 0)
        pe_oi = int(pe.get("oi") or 0)
        tot_ce_oi += ce_oi
        tot_pe_oi += pe_oi
        tot_ce_vol += int(ce.get("volume") or 0)
        tot_pe_vol += int(pe.get("volume") or 0)
        if ce_oi > max_c_oi and ce_oi > 0:
            max_c_oi = ce_oi
            max_c_chg = int(ce.get("chg_oi") or 0)
            max_c_strike = k
        if pe_oi > max_p_oi and pe_oi > 0:
            max_p_oi = pe_oi
            max_p_chg = int(pe.get("chg_oi") or 0)
            max_p_strike = k

    return {
        "expiry": nearest_exp,
        "pcr_oi": round(tot_pe_oi / tot_ce_oi, 2) if tot_ce_oi > 0 else None,
        "pcr_vol": round(tot_pe_vol / tot_ce_vol, 2) if tot_ce_vol > 0 else None,
        "total_ce_oi": tot_ce_oi,
        "total_pe_oi": tot_pe_oi,
        "max_call_strike": max_c_strike,
        "max_call_oi": max(0, max_c_oi),
        "max_call_chg_oi": max_c_chg,
        "max_put_strike": max_p_strike,
        "max_put_oi": max(0, max_p_oi),
        "max_put_chg_oi": max_p_chg,
        "max_pain": compute_max_pain(strikes),
    }


def compute_symbol_oi_metrics(
    symbol: str,
    cur_rec: Dict[str, Any],
    prev_rec: Optional[Dict[str, Any]],
    trade_date_iso: str,
    cycle_rollover_history: Optional[Sequence[float]] = None,
) -> Dict[str, Any]:
    """Compute all Slice 2 derived metrics for one F&O underlying."""
    und = float(cur_rec.get("underlying_price") or 0.0)
    prev_und = float((prev_rec or {}).get("underlying_price") or 0.0)
    lot_size = int(cur_rec.get("lot_size") or 1)
    futures = list(cur_rec.get("futures") or [])

    near_fut = futures[0] if len(futures) >= 1 else None
    next_fut = futures[1] if len(futures) >= 2 else None

    # Price% from underlying close (fallback to near futures prev_close vs close if prev_und unavailable)
    price_chg_pct: Optional[float] = None
    if und > 0 and prev_und > 0:
        price_chg_pct = round(((und - prev_und) / prev_und) * 100.0, 2)
    elif near_fut and float(near_fut.get("prev_close") or 0.0) > 0 and float(near_fut.get("close") or 0.0) > 0:
        pc = float(near_fut["prev_close"])
        cc = float(near_fut["close"])
        price_chg_pct = round(((cc - pc) / pc) * 100.0, 2)

    # Combined near + next futures OI & Chg in OI
    near_oi = int((near_fut or {}).get("oi") or 0)
    next_oi = int((next_fut or {}).get("oi") or 0)
    comb_oi = sum(int(f.get("oi") or 0) for f in futures[:2])
    comb_chg_oi = sum(int(f.get("chg_oi") or 0) for f in futures[:2])
    comb_vol = sum(int(f.get("volume") or 0) for f in futures[:2])
    comb_turn = sum(float(f.get("turnover") or 0.0) for f in futures[:2])
    prev_comb_oi = comb_oi - comb_chg_oi

    oi_chg_pct: Optional[float] = None
    if prev_comb_oi > 0:
        oi_chg_pct = round((comb_chg_oi / prev_comb_oi) * 100.0, 2)

    buildup_code, buildup_label = classify_futures_buildup(price_chg_pct, oi_chg_pct)

    # Rollover %
    rollover_pct: Optional[float] = None
    if (near_oi + next_oi) > 0 and next_fut is not None:
        rollover_pct = round((next_oi / (near_oi + next_oi)) * 100.0, 2)
    typ_roll = (
        round(sum(cycle_rollover_history) / len(cycle_rollover_history), 2)
        if cycle_rollover_history
        else None
    )

    # Futures basis & annualized carry (365-day rule)
    basis_pct: Optional[float] = None
    annualized_carry_pct: Optional[float] = None
    dte: Optional[int] = None
    if near_fut and und > 0 and float(near_fut.get("settlement") or 0.0) > 0:
        settle = float(near_fut["settlement"])
        basis_pct = round(((settle - und) / und) * 100.0, 2)
        try:
            t_dt = dt.date.fromisoformat(trade_date_iso)
            x_dt = dt.date.fromisoformat(str(near_fut.get("expiry") or ""))
            dte = max(0, (x_dt - t_dt).days)
            annualized_carry_pct = round(basis_pct * (365.0 / max(1, dte)), 2)
        except ValueError:
            dte = None

    opt_sum = compute_options_summary(cur_rec.get("options") or {}, trade_date_iso)
    mwpl = cur_rec.get("mwpl") or {}

    return {
        "symbol": symbol,
        "date": trade_date_iso,
        "underlying_price": und,
        "price_chg_pct": price_chg_pct,
        "lot_size": lot_size,
        "contract_value": round(und * lot_size, 2) if und > 0 else 0.0,
        "fut_oi": comb_oi,
        "fut_chg_oi": comb_chg_oi,
        "fut_oi_chg_pct": oi_chg_pct,
        "fut_volume": comb_vol,
        "fut_turnover": round(comb_turn, 2),
        "buildup_code": buildup_code,
        "buildup_label": buildup_label,
        "near_expiry": (near_fut or {}).get("expiry"),
        "dte": dte,
        "rollover_pct": rollover_pct,
        "typical_rollover_pct": typ_roll,
        "basis_pct": basis_pct,
        "annualized_carry_pct": annualized_carry_pct,
        "mwpl_pct": mwpl.get("mwpl_pct"),
        "in_ban": bool(cur_rec.get("in_ban")),
        "near_ban": bool(mwpl.get("mwpl_pct") is not None and float(mwpl["mwpl_pct"]) >= 80.0 and not cur_rec.get("in_ban")),
        "liquid": bool(comb_oi > 0 and comb_vol > 0),
        "options": opt_sum,
    }


def compute_participant_dod(
    cur_oi_entry: Optional[Dict[str, Any]],
    prev_oi_entry: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Compute day-over-day participant positioning changes for CLIENT, DII, FII, PRO."""
    cur_parts = (cur_oi_entry or {}).get("participants") or {}
    prev_parts = (prev_oi_entry or {}).get("participants") or {}
    out: Dict[str, Any] = {}
    for ct in ("FII", "DII", "CLIENT", "PRO"):
        c = cur_parts.get(ct) or {}
        p = prev_parts.get(ct) or {}
        if not c:
            continue
        out[ct] = {
            **c,
            "fut_idx_net_chg": int(c.get("fut_idx_net", 0)) - int(p.get("fut_idx_net", 0)) if p else None,
            "fut_stk_net_chg": int(c.get("fut_stk_net", 0)) - int(p.get("fut_stk_net", 0)) if p else None,
            "opt_call_net_chg": int(c.get("opt_call_net", 0)) - int(p.get("opt_call_net", 0)) if p else None,
            "opt_put_net_chg": int(c.get("opt_put_net", 0)) - int(p.get("opt_put_net", 0)) if p else None,
        }
    return out
