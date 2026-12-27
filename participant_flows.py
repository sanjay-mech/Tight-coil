"""Participant F&O flow reconciliation and daily flow classification (Slices 1 & 2).

Uses neutral, educational labels only — never buy/sell advice.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

PARTICIPANTS: Tuple[str, ...] = ("FII", "DII", "CLIENT", "PRO")
FLOW_MIN_ABS_CONTRACTS = 1  # Ignore zero changes; configurable threshold

INSTRUMENT_GROUPS: Tuple[Tuple[str, str, str, str], ...] = (
    ("fut_idx", "Index Futures", "fut_idx_long", "fut_idx_short"),
    ("fut_stk", "Stock Futures", "fut_stk_long", "fut_stk_short"),
    ("opt_call", "Index Calls", "opt_call_long", "opt_call_short"),
    ("opt_put", "Index Puts", "opt_put_long", "opt_put_short"),
    ("opt_stk_call", "Stock Calls", "opt_stk_call_long", "opt_stk_call_short"),
    ("opt_stk_put", "Stock Puts", "opt_stk_put_long", "opt_stk_put_short"),
)


def reconcile_participant_changes(
    cur_entry: Dict[str, Any],
    prev_entry: Dict[str, Any],
    tolerance: int = 0,
) -> Dict[str, Any]:
    """Verify sum(long_chg) == sum(short_chg) across all 4 participants per group."""
    cur_p = (cur_entry or {}).get("participants") or {}
    prev_p = (prev_entry or {}).get("participants") or {}
    groups: Dict[str, Any] = {}
    all_ok = True
    checked_any = False

    for code, label, lk, sk in INSTRUMENT_GROUPS:
        if not all(lk in (cur_p.get(ct) or {}) and sk in (cur_p.get(ct) or {}) for ct in PARTICIPANTS):
            continue
        if not all(lk in (prev_p.get(ct) or {}) and sk in (prev_p.get(ct) or {}) for ct in PARTICIPANTS):
            continue
        checked_any = True
        tot_l_chg = sum(int(cur_p[ct][lk]) - int(prev_p[ct][lk]) for ct in PARTICIPANTS)
        tot_s_chg = sum(int(cur_p[ct][sk]) - int(prev_p[ct][sk]) for ct in PARTICIPANTS)
        diff = tot_l_chg - tot_s_chg
        ok = abs(diff) <= tolerance
        if not ok:
            all_ok = False
        groups[code] = {
            "label": label,
            "total_long_chg": tot_l_chg,
            "total_short_chg": tot_s_chg,
            "diff": diff,
            "ok": ok,
        }

    checked_count = len(groups)
    expected_count = len(INSTRUMENT_GROUPS)
    if checked_count == 0:
        status = "unavailable"
    elif not all_ok:
        status = "unreconciled"
    elif checked_count < expected_count:
        status = "partial"
    else:
        status = "reconciled"
    return {
        "date": cur_entry.get("date"),
        "prev_date": prev_entry.get("date"),
        "status": status,
        "checked_groups": checked_count,
        "expected_groups": expected_count,
        "tolerance": tolerance,
        "groups": groups,
    }


def classify_participant_flow(
    cur_entry: Dict[str, Any],
    prev_entry: Dict[str, Any],
    prev2_entry: Optional[Dict[str, Any]] = None,
    min_abs: int = FLOW_MIN_ABS_CONTRACTS,
) -> Dict[str, Any]:
    """Classify each participant's daily long/short OI changes into 4 neutral categories."""
    cur_p = (cur_entry or {}).get("participants") or {}
    prev_p = (prev_entry or {}).get("participants") or {}
    prev2_p = (prev2_entry or {}).get("participants") or {}

    recon = reconcile_participant_changes(cur_entry, prev_entry)
    groups_out: Dict[str, Any] = {}
    stance_matrix: List[Dict[str, Any]] = []

    for code, label, lk, sk in INSTRUMENT_GROUPS:
        net_key = f"{code}_net"
        has_legs = all(
            lk in (cur_p.get(ct) or {}) and sk in (cur_p.get(ct) or {})
            and lk in (prev_p.get(ct) or {}) and sk in (prev_p.get(ct) or {})
            for ct in PARTICIPANTS
        )
        if not has_legs:
            continue

        fresh_longs = 0
        long_liq = 0
        fresh_shorts = 0
        short_cov = 0
        rows: List[Dict[str, Any]] = []
        drivers = {"fresh_longs": [], "long_liquidation": [], "fresh_shorts": [], "short_covering": []}

        for ct in PARTICIPANTS:
            c, p = cur_p[ct], prev_p[ct]
            l_chg = int(c[lk]) - int(p[lk])
            s_chg = int(c[sk]) - int(p[sk])
            net_t = int(c[lk]) - int(c[sk])
            net_t1 = int(p[lk]) - int(p[sk])
            net_t2 = (int(prev2_p[ct][lk]) - int(prev2_p[ct][sk])) if (ct in prev2_p and lk in prev2_p[ct] and sk in prev2_p[ct]) else None
            net_chg = net_t - net_t1

            if l_chg >= min_abs:
                fresh_longs += l_chg
                drivers["fresh_longs"].append({"participant": ct, "contracts": l_chg})
            elif l_chg <= -min_abs:
                long_liq += abs(l_chg)
                drivers["long_liquidation"].append({"participant": ct, "contracts": abs(l_chg)})
            if s_chg >= min_abs:
                fresh_shorts += s_chg
                drivers["fresh_shorts"].append({"participant": ct, "contracts": s_chg})
            elif s_chg <= -min_abs:
                short_cov += abs(s_chg)
                drivers["short_covering"].append({"participant": ct, "contracts": abs(s_chg)})

            # M-50: Label net OI change accurately rather than bought/sold
            stance = "net OI up" if net_chg > 0 else ("net OI down" if net_chg < 0 else "flat")
            rows.append({
                "participant": ct,
                "long": int(c[lk]),
                "short": int(c[sk]),
                "long_chg": l_chg,
                "short_chg": s_chg,
                "net_t": net_t,
                "net_t1": net_t1,
                "net_t2": net_t2,
                "net_chg": net_chg,
                "stance": stance,
            })
            stance_matrix.append({
                "group": code,
                "group_label": label,
                "participant": ct,
                "net_chg": net_chg,
                "stance": stance,
            })

        tot_l_chg = fresh_longs - long_liq
        tot_s_chg = fresh_shorts - short_cov
        if tot_l_chg > 0 and tot_s_chg > 0:
            read = "Long and short OI both rose: net contract creation."
        elif tot_l_chg < 0 and tot_s_chg < 0:
            read = "Long and short OI both fell: net unwinding."
        else:
            read = "Mixed long and short OI shifts across participants."

        for k in drivers:
            drivers[k].sort(key=lambda x: x["contracts"], reverse=True)

        groups_out[code] = {
            "label": label,
            "totals": {
                "fresh_longs": fresh_longs,
                "long_liquidation": long_liq,
                "fresh_shorts": fresh_shorts,
                "short_covering": short_cov,
                "total_long_chg": tot_l_chg,
                "total_short_chg": tot_s_chg,
            },
            "drivers": drivers,
            "plain_read": read,
            "rows": rows,
        }

    return {
        "date": cur_entry.get("date"),
        "prev_date": prev_entry.get("date"),
        "reconciliation": recon,
        "groups": groups_out,
        "stance_matrix": stance_matrix,
        "disclaimer": "Neutral market vocabulary for educational analysis only; not investment advice.",
    }


def build_participant_history_rows(oi_history: Sequence[Dict[str, Any]], max_sessions: int = 30) -> List[Dict[str, Any]]:
    """Return last N sessions of date-wise participant index-futures net & DoD changes."""
    tail = list(oi_history)[-(max_sessions + 1):]
    out: List[Dict[str, Any]] = []
    for i in range(1, len(tail)):
        cur, prev = tail[i], tail[i - 1]
        cp, pp = cur.get("participants") or {}, prev.get("participants") or {}
        row: Dict[str, Any] = {"date": cur.get("date")}
        for ct in PARTICIPANTS:
            c, p = cp.get(ct) or {}, pp.get(ct) or {}
            row[f"{ct.lower()}_net"] = c.get("fut_idx_net")
            row[f"{ct.lower()}_net_chg"] = (int(c.get("fut_idx_net", 0)) - int(p.get("fut_idx_net", 0))) if (c and p) else None
            row[f"{ct.lower()}_long_pct"] = c.get("fut_idx_long_pct")
        out.append(row)
    return out[-max_sessions:]
