"""Derived EOD F&O Open Interest metrics (Slice 2).

All formulas, thresholds, and edge-case guards match the approved Slice 2 spec.
"""
from __future__ import annotations

import datetime as dt
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

PRICE_CHG_MIN_PCT = 0.25
OI_CHG_MIN_PCT = 1.0
OPT_PRICE_CHG_MIN_PCT = 1.0
OPT_OI_CHG_MIN_PCT = 2.0
OPT_STRIKE_MIN_VOL = 10
OPT_STRIKE_MIN_OI = 500
CARRY_MIN_DTE = 5
LIQUID_MIN_TURNOVER_RS = 50e7  # ₹50 Cr total futures turnover (filters thinnest ~5% of F&O names)
INDEX_SYMBOLS = frozenset({"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50"})

RISK_FREE_RATE_CFG: Dict[str, Any] = {
    "rate_pct": 6.0,
    "source": "RBI 91-day Government of India T-bill yield proxy (user-configurable)",
    "source_url": "https://www.rbi.org.in/",
    "last_verified": "2026-12-19",
}
DEFAULT_RISK_FREE_RATE = float(RISK_FREE_RATE_CFG["rate_pct"]) / 100.0
DEFAULT_DIVIDEND_YIELD = 0.0   # EOD bhavcopy provides no forward dividend projection

MODEL_ASSUMPTIONS: Dict[str, Any] = {
    "model": "Black-76 (near-month futures forward; falls back to Black-Scholes-Merton spot when unavailable)",
    "price_basis": "EOD option settlement price (fallback to close if settlement <= 0) & near-month futures settlement",
    "risk_free_rate_pct": RISK_FREE_RATE_CFG["rate_pct"],
    "risk_free_rate_source": RISK_FREE_RATE_CFG["source"],
    "risk_free_rate_url": RISK_FREE_RATE_CFG["source_url"],
    "risk_free_rate_verified": RISK_FREE_RATE_CFG["last_verified"],
    "dividend_yield_pct": 0.0,
    "day_count": "Actual/365 (T = DTE / 365)",
    "iv_lookback_days": 60,
    "iv_min_sessions": 10,
    "na_guards": "Returns n/a on expiry day (DTE <= 0), zero OI+volume, |ln(F/K)| > 0.35 (deep ITM/OTM), or below-intrinsic quotes.",
    "disclaimer": "Model estimates for educational analysis only, not investment advice.",
}

METRIC_DEFINITIONS: Dict[str, str] = {
    "buildup": (
        "Uses total futures OI across all listed expiries today vs prior trading day total OI "
        "(prevents post-expiry rollover distortion). Post-expiry sessions are flagged with post_expiry=true. "
        "Price% = (Underlying Close - Prev Underlying Close) / Prev Underlying Close * 100. "
        "OI% = (Total Fut OI - Prev Total Fut OI) / Prev Total Fut OI * 100. "
        "Minimum thresholds: |Price%| >= 0.25% and |OI%| >= 1.0% (else 'No clear signal')."
    ),
    "rollover": "Next-month Futures OI / (Near-month + Next-month Futures OI) * 100.",
    "basis": "Basis% = (Near Futures Settlement - Underlying) / Underlying * 100; Annualized Carry = Basis% * (365 / DTE), shown only when DTE >= 5.",
    "pcr": "Nearest active expiry: PCR (OI) = Total Put OI / Total Call OI; PCR (Vol) = Total Put Vol / Total Call Vol.",
    "max_pain": "Strike K minimizing total option intrinsic payout at expiry: sum(max(0, K - S)*CE_OI(S) + max(0, S - K)*PE_OI(S)).",
    "strike_activity": (
        "Per-strike option activity from option Close vs Prev Close % and Chg in OI / Prev OI % "
        "(minimum liquidity: volume >= 10 OR max(OI, prev OI) >= 500; thresholds: |Price%| >= 1.0% and |OI%| >= 2.0%, else 'No clear signal'): "
        "OI up + Price up = Fresh Buying; OI up + Price down = Fresh Writing; "
        "OI down + Price up = Short Covering; OI down + Price down = Long Unwinding."
    ),
    "unusual_activity": (
        "20D OI Spike = Today's Fut OI / Mean of prior 20 sessions excluding today (min 5 prior sessions, else n/a). "
        "60D OI Percentile = % of last <=60 sessions with Fut OI <= today (min 20 sessions, else n/a). "
        "Buildup Streak = consecutive days in same buildup class."
    ),
    "iv_greeks": (
        "Model estimates via European Black-Scholes-Merton using EOD option settlement price, "
        f"configured risk-free rate r={RISK_FREE_RATE_CFG['rate_pct']:.2f}% p.a. (verified {RISK_FREE_RATE_CFG['last_verified']}), q=0%, Actual/365. "
        "IV Rank = (ATM_IV - Min_60D) / (Max_60D - Min_60D) * 100 (min 10 sessions, else n/a)."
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
    volume: int = 0,
    min_vol: int = OPT_STRIKE_MIN_VOL,
    min_oi: int = OPT_STRIKE_MIN_OI,
) -> Tuple[str, str, Optional[float], Optional[float]]:
    """Classify strike-level option activity into (code, label, price_chg_pct, oi_chg_pct)."""
    px = float(close_px or 0.0) or float(settlement_px or 0.0)
    prev_px = float(prev_close_px or 0.0)
    price_chg_pct: Optional[float] = round(((px - prev_px) / prev_px) * 100.0, 2) if (px > 0 and prev_px > 0) else None
    oi_int = int(oi or 0)
    prev_oi = oi_int - int(chg_oi or 0)
    oi_chg_pct: Optional[float] = round((int(chg_oi or 0) / prev_oi) * 100.0, 2) if prev_oi > 0 else None

    if int(volume or 0) < min_vol and max(oi_int, prev_oi) < min_oi:
        return "no_signal", "No clear signal", price_chg_pct, oi_chg_pct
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
    spot: Optional[float] = None,
) -> Dict[str, List[Dict[str, Any]]]:
    """Return top N Call resistance (>= spot) and Put support (<= spot) OI strikes."""
    calls: List[Dict[str, Any]] = []
    puts: List[Dict[str, Any]] = []
    spot_val = float(spot) if (spot is not None and float(spot) > 0.0) else None
    for st in (strikes_map or {}).values():
        k = float(st.get("strike") or 0.0)
        if k <= 0:
            continue
        ce_oi = int(((st.get("CE") or {}).get("oi")) or 0)
        pe_oi = int(((st.get("PE") or {}).get("oi")) or 0)
        if ce_oi > 0 and (spot_val is None or k >= spot_val):
            calls.append({"strike": k, "oi": ce_oi})
        if pe_oi > 0 and (spot_val is None or k <= spot_val):
            puts.append({"strike": k, "oi": pe_oi})
    calls.sort(key=lambda x: x["oi"], reverse=True)
    puts.sort(key=lambda x: x["oi"], reverse=True)
    return {"top_calls": calls[:top_n], "top_puts": puts[:top_n]}


def compute_oi_20d_ratio(
    prior_ois: Sequence[int],
    cur_oi: int,
    min_avg_days: int = 5,
) -> Optional[float]:
    """Shared 20D OI spike ratio: today's OI / mean of prior 20 sessions excluding today."""
    valid_prior = [int(v) for v in prior_ois if int(v) > 0][-20:]
    if len(valid_prior) < min_avg_days or int(cur_oi or 0) <= 0:
        return None
    avg20 = sum(valid_prior) / len(valid_prior)
    return round(int(cur_oi) / avg20, 2) if avg20 > 0 else None


def compute_unusual_activity(
    history_series: Sequence[Dict[str, Any]],
    min_avg_days: int = 5,
    min_pct_days: int = 20,
) -> Dict[str, Any]:
    """Compute 20D OI spike ratio (excluding today), 60D OI percentile, and buildup streak."""
    n = len(history_series)
    if n == 0:
        return {
            "sample_size": 0,
            "oi_20d_ratio": None,
            "oi_60d_pct": None,
            "streak_days": 0,
            "streak_label": None,
        }

    ois = [int(h.get("fut_oi") or 0) for h in history_series if int(h.get("fut_oi") or 0) > 0]
    cur_oi = int(history_series[-1].get("fut_oi") or 0)

    oi_20d_ratio = compute_oi_20d_ratio(ois[:-1], cur_oi, min_avg_days=min_avg_days)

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

    return {
        "sample_size": n,
        "oi_20d_ratio": oi_20d_ratio,
        "oi_60d_pct": oi_60d_pct,
        "streak_days": streak_days,
        "streak_label": last_lbl if streak_days > 0 else None,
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
    spot: Optional[float] = None,
) -> Dict[str, Any]:
    """Compute PCR (OI & Vol), OTM/ATM Resistance (CE >= spot) & Support (PE <= spot), all-strike max, and Max Pain."""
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
            "max_call_strike_all": None,
            "max_put_strike": None,
            "max_put_oi": 0,
            "max_put_chg_oi": 0,
            "max_put_strike_all": None,
            "max_pain": None,
        }
    expiries = sorted(options_by_expiry.keys())
    active = [e for e in expiries if e >= trade_date_iso]
    nearest_exp = active[0] if active else expiries[0]
    strikes = options_by_expiry.get(nearest_exp) or {}
    spot_val = float(spot) if (spot is not None and float(spot) > 0.0) else None

    tot_ce_oi = 0
    tot_pe_oi = 0
    tot_ce_vol = 0
    tot_pe_vol = 0
    max_c_strike: Optional[float] = None
    max_c_oi = -1
    max_c_chg = 0
    max_c_all_strike: Optional[float] = None
    max_c_all_oi = -1
    max_p_strike: Optional[float] = None
    max_p_oi = -1
    max_p_chg = 0
    max_p_all_strike: Optional[float] = None
    max_p_all_oi = -1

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
        if ce_oi > max_c_all_oi and ce_oi > 0:
            max_c_all_oi = ce_oi
            max_c_all_strike = k
        if ce_oi > max_c_oi and ce_oi > 0 and (spot_val is None or k >= spot_val):
            max_c_oi = ce_oi
            max_c_chg = int(ce.get("chg_oi") or 0)
            max_c_strike = k
        if pe_oi > max_p_all_oi and pe_oi > 0:
            max_p_all_oi = pe_oi
            max_p_all_strike = k
        if pe_oi > max_p_oi and pe_oi > 0 and (spot_val is None or k <= spot_val):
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
        "max_call_strike_all": max_c_all_strike,
        "max_put_strike": max_p_strike,
        "max_put_oi": max(0, max_p_oi),
        "max_put_chg_oi": max_p_chg,
        "max_put_strike_all": max_p_all_strike,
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

    # Total futures OI across ALL listed expiries (avoids post-expiry rollover distortion)
    near_oi = int((near_fut or {}).get("oi") or 0)
    next_oi = int((next_fut or {}).get("oi") or 0)
    comb_oi = sum(int(f.get("oi") or 0) for f in futures)
    comb_vol = sum(int(f.get("volume") or 0) for f in futures)
    comb_turn = sum(float(f.get("turnover") or 0.0) for f in futures)

    prev_futs = list((prev_rec or {}).get("futures") or [])
    prev_near_exp = (prev_futs[0].get("expiry") if prev_futs else None)
    cur_near_exp = (near_fut or {}).get("expiry")
    post_expiry = bool(prev_near_exp and cur_near_exp and str(prev_near_exp) != str(cur_near_exp))

    if prev_futs:
        prev_comb_oi = sum(int(f.get("oi") or 0) for f in prev_futs)
        comb_chg_oi = comb_oi - prev_comb_oi
    else:
        comb_chg_oi = sum(int(f.get("chg_oi") or 0) for f in futures)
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

    # Futures basis & annualized carry (365-day rule; hide carry when DTE < CARRY_MIN_DTE)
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
            if dte >= CARRY_MIN_DTE:
                annualized_carry_pct = round(basis_pct * (365.0 / dte), 2)
        except ValueError:
            dte = None

    opt_sum = compute_options_summary(cur_rec.get("options") or {}, trade_date_iso, spot=und)
    mwpl = cur_rec.get("mwpl") or {}
    asset_type = "index" if str(symbol).upper() in INDEX_SYMBOLS else "stock"

    return {
        "symbol": symbol,
        "asset_type": asset_type,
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
        "post_expiry": post_expiry,
        "near_expiry": cur_near_exp,
        "dte": dte,
        "rollover_pct": rollover_pct,
        "typical_rollover_pct": typ_roll,
        "basis_pct": basis_pct,
        "annualized_carry_pct": annualized_carry_pct,
        "mwpl_pct": mwpl.get("mwpl_pct"),
        "in_ban": bool(cur_rec.get("in_ban")),
        "near_ban": bool(mwpl.get("mwpl_pct") is not None and float(mwpl["mwpl_pct"]) >= 80.0 and not cur_rec.get("in_ban")),
        "liquid": bool(comb_oi > 0 and comb_vol > 0 and comb_turn >= LIQUID_MIN_TURNOVER_RS),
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


# ---------------------------------------------------------------------------
# Slice 6: Model estimates — Black-Scholes-Merton IV, Greeks, IV Rank & %tile
# ---------------------------------------------------------------------------

_INV_SQRT_2PI = 1.0 / math.sqrt(2.0 * math.pi)
_INV_SQRT_2 = 1.0 / math.sqrt(2.0)


def norm_cdf(x: float) -> float:
    """Standard normal cumulative distribution function."""
    return 0.5 * (1.0 + math.erf(x * _INV_SQRT_2))


def norm_pdf(x: float) -> float:
    """Standard normal probability density function."""
    return _INV_SQRT_2PI * math.exp(-0.5 * x * x)


def bs_price_and_greeks(
    spot: float,
    strike: float,
    t_years: float,
    rate: float,
    sigma: float,
    opt_type: str,
    div_yield: float = DEFAULT_DIVIDEND_YIELD,
) -> Optional[Dict[str, float]]:
    """Compute European Black-Scholes-Merton option price and Greeks (model estimate)."""
    if spot <= 0.0 or strike <= 0.0 or t_years <= 0.0 or sigma <= 0.0:
        return None
    kind = str(opt_type).upper()
    if kind not in ("CE", "PE", "C", "P"):
        return None
    is_call = kind in ("CE", "C")

    sqrt_t = math.sqrt(t_years)
    sig_sqrt_t = sigma * sqrt_t
    if sig_sqrt_t <= 1e-12:
        return None

    d1 = (math.log(spot / strike) + (rate - div_yield + 0.5 * sigma * sigma) * t_years) / sig_sqrt_t
    d2 = d1 - sig_sqrt_t

    disc_q = math.exp(-div_yield * t_years)
    disc_r = math.exp(-rate * t_years)
    pdf_d1 = norm_pdf(d1)

    if is_call:
        nd1 = norm_cdf(d1)
        nd2 = norm_cdf(d2)
        price = spot * disc_q * nd1 - strike * disc_r * nd2
        delta = disc_q * nd1
        theta_annual = (
            -(spot * disc_q * pdf_d1 * sigma) / (2.0 * sqrt_t)
            - rate * strike * disc_r * nd2
            + div_yield * spot * disc_q * nd1
        )
    else:
        n_neg_d1 = norm_cdf(-d1)
        n_neg_d2 = norm_cdf(-d2)
        price = strike * disc_r * n_neg_d2 - spot * disc_q * n_neg_d1
        delta = disc_q * (norm_cdf(d1) - 1.0)
        theta_annual = (
            -(spot * disc_q * pdf_d1 * sigma) / (2.0 * sqrt_t)
            + rate * strike * disc_r * n_neg_d2
            - div_yield * spot * disc_q * n_neg_d1
        )

    gamma = (disc_q * pdf_d1) / (spot * sig_sqrt_t)
    vega_per_1pct = (spot * disc_q * pdf_d1 * sqrt_t) / 100.0
    theta_per_day = theta_annual / 365.0

    return {
        "price": price,
        "delta": delta,
        "gamma": gamma,
        "theta": theta_per_day,
        "vega": vega_per_1pct,
    }


def implied_volatility(
    market_px: float,
    spot: float,
    strike: float,
    t_years: float,
    rate: float,
    opt_type: str,
    div_yield: float = DEFAULT_DIVIDEND_YIELD,
    tol: float = 1e-5,
) -> Optional[float]:
    """Invert Black-Scholes-Merton price for annualized IV (decimal, e.g. 0.22 = 22%).

    Returns None when inputs are unreliable (expiry day, zero/negative price,
    deep ITM/OTM |ln(S/K)| > 0.35, or below-intrinsic / out-of-bounds price).
    """
    if spot <= 0.0 or strike <= 0.0 or t_years <= 0.0 or market_px <= 0.0:
        return None
    if abs(math.log(spot / strike)) > 0.35:
        return None

    kind = str(opt_type).upper()
    is_call = kind in ("CE", "C")
    disc_q = math.exp(-div_yield * t_years)
    disc_r = math.exp(-rate * t_years)
    intrinsic = max(0.0, spot * disc_q - strike * disc_r) if is_call else max(0.0, strike * disc_r - spot * disc_q)
    if market_px <= intrinsic + 1e-6:
        return None

    lo, hi = 0.005, 5.0
    g_lo = bs_price_and_greeks(spot, strike, t_years, rate, lo, kind, div_yield)
    g_hi = bs_price_and_greeks(spot, strike, t_years, rate, hi, kind, div_yield)
    if not g_lo or not g_hi:
        return None
    if market_px < g_lo["price"] or market_px > g_hi["price"]:
        return None

    sigma = 0.25
    for _ in range(40):
        res = bs_price_and_greeks(spot, strike, t_years, rate, sigma, kind, div_yield)
        if not res:
            return None
        diff = res["price"] - market_px
        if abs(diff) <= tol:
            return sigma
        if diff > 0:
            hi = min(hi, sigma)
        else:
            lo = max(lo, sigma)
        vega_raw = res["vega"] * 100.0
        if vega_raw > 1e-6:
            cand = sigma - diff / vega_raw
            if lo < cand < hi:
                sigma = cand
                continue
        sigma = 0.5 * (lo + hi)
    return sigma if abs(hi - lo) < 0.01 else None


def compute_strike_iv_greeks(
    spot: float,
    strike: float,
    dte: int,
    ce_rec: Optional[Dict[str, Any]],
    pe_rec: Optional[Dict[str, Any]],
    rate: float = DEFAULT_RISK_FREE_RATE,
    div_yield: float = DEFAULT_DIVIDEND_YIELD,
    forward: Optional[float] = None,
) -> Dict[str, Optional[float]]:
    """Compute EOD IV% and Greeks using Black-76 when forward > 0, else Black-Scholes-Merton spot."""
    out: Dict[str, Optional[float]] = {
        "ce_iv": None,
        "ce_delta": None,
        "ce_theta": None,
        "pe_iv": None,
        "pe_delta": None,
        "pe_theta": None,
        "gamma": None,
        "vega": None,
    }
    use_fwd = forward is not None and float(forward) > 0.0
    eff_px = float(forward) if use_fwd else float(spot)
    eff_q = rate if use_fwd else div_yield
    if dte <= 0 or eff_px <= 0.0 or strike <= 0.0:
        return out
    t_years = dte / 365.0

    def _solve_side(rec: Optional[Dict[str, Any]], kind: str) -> Optional[Dict[str, float]]:
        if not rec:
            return None
        if int(rec.get("oi") or 0) <= 0 and int(rec.get("volume") or 0) <= 0:
            return None
        px = float(rec.get("settlement") or 0.0)
        if px <= 0.0:
            px = float(rec.get("close") or 0.0)
        if px <= 0.0:
            return None
        iv = implied_volatility(px, eff_px, strike, t_years, rate, kind, div_yield=eff_q)
        if iv is None:
            return None
        g = bs_price_and_greeks(eff_px, strike, t_years, rate, iv, kind, div_yield=eff_q)
        if not g:
            return None
        return {"iv": iv, **g}

    ce_g = _solve_side(ce_rec, "CE")
    pe_g = _solve_side(pe_rec, "PE")
    if ce_g:
        out["ce_iv"] = round(ce_g["iv"] * 100.0, 2)
        out["ce_delta"] = round(ce_g["delta"], 3)
        out["ce_theta"] = round(ce_g["theta"], 2)
        out["gamma"] = round(ce_g["gamma"], 5)
        out["vega"] = round(ce_g["vega"], 2)
    if pe_g:
        out["pe_iv"] = round(pe_g["iv"] * 100.0, 2)
        out["pe_delta"] = round(pe_g["delta"], 3)
        out["pe_theta"] = round(pe_g["theta"], 2)
        if out["gamma"] is None:
            out["gamma"] = round(pe_g["gamma"], 5)
        if out["vega"] is None:
            out["vega"] = round(pe_g["vega"], 2)
    return out


def compute_underlying_atm_iv(
    options_by_expiry: Dict[str, Dict[str, Dict[str, Any]]],
    spot: float,
    trade_date_iso: str,
    rate: float = DEFAULT_RISK_FREE_RATE,
    div_yield: float = DEFAULT_DIVIDEND_YIELD,
    forward: Optional[float] = None,
) -> Optional[float]:
    """Compute nearest non-expired ATM implied volatility (%) using Black-76 when forward > 0."""
    use_fwd = forward is not None and float(forward) > 0.0
    ref_px = float(forward) if use_fwd else float(spot)
    if not options_by_expiry or ref_px <= 0.0:
        return None
    try:
        t_dt = dt.date.fromisoformat(trade_date_iso)
    except ValueError:
        return None

    future_exps = []
    for exp in sorted(options_by_expiry.keys()):
        try:
            dte = (dt.date.fromisoformat(exp) - t_dt).days
        except ValueError:
            continue
        if dte >= 1:
            future_exps.append((exp, dte))
    if not future_exps:
        return None

    exp, dte = future_exps[0]
    strikes = options_by_expiry.get(exp) or {}
    if not strikes:
        return None

    ordered = sorted(
        strikes.values(),
        key=lambda st: abs(float(st.get("strike") or 0.0) - ref_px),
    )
    for st in ordered[:3]:
        k = float(st.get("strike") or 0.0)
        if k <= 0.0 or abs(k - ref_px) / ref_px > 0.15:
            continue
        res = compute_strike_iv_greeks(
            spot, k, dte, st.get("CE"), st.get("PE"), rate=rate, div_yield=div_yield, forward=forward
        )
        ivs = [v for v in (res.get("ce_iv"), res.get("pe_iv")) if v is not None]
        if ivs:
            return round(sum(ivs) / len(ivs), 2)
    return None


def compute_iv_rank_percentile(
    iv_history: Sequence[Optional[float]],
    min_sessions: int = 10,
    window: int = 60,
) -> Dict[str, Any]:
    """Compute IV Rank and IV Percentile over the trailing stored ATM IV history."""
    vals = [float(v) for v in iv_history if v is not None]
    tail = vals[-window:]
    n = len(tail)
    if n < min_sessions:
        return {"iv_rank": None, "iv_pct": None, "iv_sample_size": n}
    cur = tail[-1]
    lo = min(tail)
    hi = max(tail)
    iv_rank = round(((cur - lo) / (hi - lo)) * 100.0, 1) if hi > lo else 50.0
    iv_pct = round((sum(1 for v in tail if v <= cur) / n) * 100.0, 1)
    return {"iv_rank": iv_rank, "iv_pct": iv_pct, "iv_sample_size": n}
