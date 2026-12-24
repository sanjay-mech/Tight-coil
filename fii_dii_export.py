"""
FII / DII Cash Flow & F&O Participant Positioning Exporter for TradeMatrix.
Reads official NSE public endpoints:
  1. https://www.nseindia.com/api/fiidiiTradeReact (daily FII/FPI & DII cash buy/sell/net)
  2. https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_DDMMYYYY.csv
Writes docs/data/fii_dii.json, preserving historical entries across runs.
"""
from __future__ import annotations

import csv
import json
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests

IST = timezone(timedelta(hours=5, minutes=30))
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.nseindia.com/reports/fii-dii",
}
ARCH_HEADERS = {
    "User-Agent": HEADERS["User-Agent"],
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
}


def _fnum(v: Any) -> float:
    try:
        return float(str(v).replace(",", "").strip())
    except (TypeError, ValueError):
        return 0.0


def _parse_nse_date(txt: str) -> Optional[str]:
    for fmt in ("%d-%b-%Y", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(txt.strip(), fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return None


def fetch_cash_fiidii(sess: requests.Session) -> Optional[Dict[str, Any]]:
    try:
        sess.get("https://www.nseindia.com/", timeout=15)
        time.sleep(0.8)
        r = sess.get("https://www.nseindia.com/api/fiidiiTradeReact", timeout=20)
        if r.status_code != 200:
            return None
        rows = r.json()
        if not isinstance(rows, list) or not rows:
            return None
        out: Dict[str, Any] = {"date": None}
        for row in rows:
            cat = str(row.get("category") or "").upper()
            d_iso = _parse_nse_date(str(row.get("date") or ""))
            if d_iso and not out["date"]:
                out["date"] = d_iso
            rec = {
                "buy": round(_fnum(row.get("buyValue")), 2),
                "sell": round(_fnum(row.get("sellValue")), 2),
                "net": round(_fnum(row.get("netValue")), 2),
            }
            if "FII" in cat or "FPI" in cat:
                out["fii"] = rec
            elif "DII" in cat:
                out["dii"] = rec
        if out.get("date") and ("fii" in out or "dii" in out):
            fii_net = (out.get("fii") or {}).get("net", 0.0)
            dii_net = (out.get("dii") or {}).get("net", 0.0)
            out["combined_net"] = round(fii_net + dii_net, 2)
            return out
    except Exception:
        pass
    return None


def fetch_india_vix(sess: requests.Session) -> Optional[Dict[str, Any]]:
    try:
        r = sess.get("https://www.nseindia.com/api/allIndices", timeout=20)
        if r.status_code == 200:
            for item in (r.json().get("data") or []):
                if str(item.get("index") or item.get("indexSymbol") or "").strip().upper() == "INDIA VIX":
                    last = round(_fnum(item.get("last")), 2)
                    if last > 0:
                        regime = "Calm" if last < 13 else ("Elevated" if last > 18 else "Normal")
                        return {
                            "last": last,
                            "chg": round(_fnum(item.get("variation")), 2),
                            "pct_chg": round(_fnum(item.get("percentChange")), 2),
                            "prev_close": round(_fnum(item.get("previousClose")), 2),
                            "year_high": round(_fnum(item.get("yearHigh")), 2),
                            "year_low": round(_fnum(item.get("yearLow")), 2),
                            "regime": regime,
                        }
    except Exception:
        pass
    return None


def parse_participant_oi_csv(csv_text: str, d_iso: str) -> Optional[Dict[str, Any]]:
    """Parse NSE fao_participant_oi CSV text storing full long/short/net legs across all groups."""
    lines = str(csv_text or "").splitlines()
    start = next((i for i, l in enumerate(lines) if "Client Type" in l), None)
    if start is None:
        return None
    rdr = csv.DictReader(lines[start:])
    parts: Dict[str, Any] = {}
    tot_call_oi = 0
    tot_put_oi = 0
    for row in rdr:
        clean = {str(k).strip(): str(v).strip() for k, v in row.items() if k is not None}
        ct = clean.get("Client Type", "").upper()
        if ct not in ("CLIENT", "DII", "FII", "PRO"):
            continue
        fi_l = int(_fnum(clean.get("Future Index Long")))
        fi_s = int(_fnum(clean.get("Future Index Short")))
        fs_l = int(_fnum(clean.get("Future Stock Long")))
        fs_s = int(_fnum(clean.get("Future Stock Short")))
        oc_l = int(_fnum(clean.get("Option Index Call Long")))
        oc_s = int(_fnum(clean.get("Option Index Call Short")))
        op_l = int(_fnum(clean.get("Option Index Put Long")))
        op_s = int(_fnum(clean.get("Option Index Put Short")))
        sc_l = int(_fnum(clean.get("Option Stock Call Long")))
        sc_s = int(_fnum(clean.get("Option Stock Call Short")))
        sp_l = int(_fnum(clean.get("Option Stock Put Long")))
        sp_s = int(_fnum(clean.get("Option Stock Put Short")))
        tot_call_oi += oc_l
        tot_put_oi += op_l
        fi_tot = fi_l + fi_s
        fs_tot = fs_l + fs_s
        parts[ct] = {
            "fut_idx_long": fi_l,
            "fut_idx_short": fi_s,
            "fut_idx_net": fi_l - fi_s,
            "fut_idx_long_pct": round((fi_l / fi_tot) * 100.0, 2) if fi_tot else 50.0,
            "fut_stk_long": fs_l,
            "fut_stk_short": fs_s,
            "fut_stk_net": fs_l - fs_s,
            "fut_stk_long_pct": round((fs_l / fs_tot) * 100.0, 2) if fs_tot else 50.0,
            "opt_call_long": oc_l,
            "opt_call_short": oc_s,
            "opt_call_net": oc_l - oc_s,
            "opt_put_long": op_l,
            "opt_put_short": op_s,
            "opt_put_net": op_l - op_s,
            "opt_stk_call_long": sc_l,
            "opt_stk_call_short": sc_s,
            "opt_stk_call_net": sc_l - sc_s,
            "opt_stk_put_long": sp_l,
            "opt_stk_put_short": sp_s,
            "opt_stk_put_net": sp_l - sp_s,
        }
    if not parts:
        return None
    pcr = round(tot_put_oi / tot_call_oi, 2) if tot_call_oi > 0 else 0.0
    return {"date": d_iso, "pcr": pcr, "all_index_pcr": pcr, "participants": parts}


def fetch_participant_oi_day(sess: requests.Session, d_iso: str) -> Optional[Dict[str, Any]]:
    dt = datetime.strptime(d_iso, "%Y-%m-%d")
    url = f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{dt:%d%m%Y}.csv"
    try:
        r = sess.get(url, headers=ARCH_HEADERS, timeout=15)
        if r.status_code != 200 or b"Client Type" not in r.content[:600]:
            return None
        return parse_participant_oi_csv(r.content.decode("utf-8-sig", "ignore"), d_iso)
    except Exception:
        pass
    return None


def _fmt_k(v: float) -> str:
    val = float(v or 0.0) / 1000.0
    sign = "+" if val >= 0 else ""
    return f"{sign}{val:.1f}K"


def _fmt_l(v: float) -> str:
    val = float(v or 0.0) / 100000.0
    sign = "+" if val >= 0 else ""
    return f"{sign}{val:.1f}L"


def build_fii_dii_telegram_message(payload: Dict[str, Any]) -> str:
    """Format the FII & DII F&O Positioning + Cash Flow Telegram alert."""
    oi = payload.get("latest_oi") or {}
    parts = oi.get("participants") or {}
    fii = parts.get("FII") or {}
    dii = parts.get("DII") or {}
    cash = payload.get("latest_cash") or {}
    streaks = payload.get("streaks") or {}

    raw_date = str(oi.get("date") or cash.get("date") or payload.get("asof") or "")
    try:
        date_str = datetime.strptime(raw_date, "%Y-%m-%d").strftime("%d-%b-%Y")
    except Exception:
        date_str = raw_date or "-"

    fii_idx_lp = float(fii.get("fut_idx_long_pct") or 50.0)
    fii_stk_lp = float(fii.get("fut_stk_long_pct") or 50.0)
    fii_call_net = float(fii.get("opt_call_net") or 0.0)
    fii_put_net = float(fii.get("opt_put_net") or 0.0)
    fii_cash_net = float(((cash.get("fii") or {}).get("net")) or 0.0)

    opt_score = 50.0 + (15.0 if fii_call_net > 0 else (-15.0 if fii_call_net < 0 else 0.0)) + (-10.0 if fii_put_net > 0 else (10.0 if fii_put_net < 0 else 0.0))
    cash_score = max(0.0, min(100.0, 50.0 + (fii_cash_net / 5000.0) * 50.0))
    score = int(round(max(0.0, min(100.0, 0.40 * fii_idx_lp + 0.25 * fii_stk_lp + 0.15 * opt_score + 0.20 * cash_score))))
    filled = max(0, min(10, int(round(score / 10.0))))
    bar = "▓" * filled + "░" * (10 - filled)

    if score >= 60:
        sent_lbl = "🟢 Bullish"
    elif score >= 45:
        sent_lbl = "⚪ Neutral"
    else:
        sent_lbl = "🔴 Bearish"

    pcr = float(oi.get("pcr") or 0.0)
    if pcr <= 0:
        pcr_lbl = "🔴 Extreme Fear"
    elif pcr >= 1.30:
        pcr_lbl = "🟢 Bullish"
    elif pcr >= 0.90:
        pcr_lbl = "⚪ Neutral"
    else:
        pcr_lbl = "🔴 Bearish"

    fi_l = float(fii.get("fut_idx_long") or 0.0)
    fi_s = float(fii.get("fut_idx_short") or 0.0)
    fi_net = float(fii.get("fut_idx_net") or 0.0)
    fi_dot = "🟢" if fi_net >= 0 else "🔴"
    if fii_idx_lp >= 55.0:
        fi_bias = "⬆️ LONG HEAVY"
    elif fii_idx_lp <= 45.0:
        fi_bias = "⬇️ SHORT HEAVY"
    else:
        fi_bias = "↔️ BALANCED"

    call_desc = "Buying = Bullish" if fii_call_net >= 0 else "Writing = Bearish"
    put_desc = "Buying = Hedging" if fii_put_net >= 0 else "Writing = Bullish"

    fs_l = float(fii.get("fut_stk_long") or 0.0)
    fs_s = float(fii.get("fut_stk_short") or 0.0)
    fs_net = float(fii.get("fut_stk_net") or 0.0)
    fs_dot = "🟢" if fs_net >= 0 else "🔴"

    dii_fi_net = float(dii.get("fut_idx_net") or 0.0)
    dii_fs_net = float(dii.get("fut_stk_net") or 0.0)
    dii_fi_dot = "🟢" if dii_fi_net >= 0 else "🔴"
    dii_fs_dot = "🟢" if dii_fs_net >= 0 else "🔴"

    oi_hist = list(payload.get("oi_history") or [])
    prev_fii_lp = None
    if len(oi_hist) >= 2:
        prev_oi = oi_hist[-2] or {}
        if prev_oi.get("date") == oi.get("date") and len(oi_hist) >= 3:
            prev_oi = oi_hist[-3] or {}
        prev_val = ((prev_oi.get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct")
        if prev_val is not None:
            prev_fii_lp = float(prev_val)
    lp_chg_txt = ""
    if prev_fii_lp is not None:
        lp_diff = fii_idx_lp - prev_fii_lp
        lp_dir = "added" if lp_diff > 0 else ("reduced" if lp_diff < 0 else "unchanged")
        lp_chg_txt = f", {lp_dir} {lp_diff:+.1f}% long vs yday" if lp_diff != 0 else ", long% unchanged vs yday"

    if score >= 60:
        bottom_line = f"🟢 Institutional positioning leans bullish ({fii_idx_lp:.1f}% long{lp_chg_txt})."
    elif score >= 45:
        bottom_line = f"⚪ Mixed signals ({fii_idx_lp:.1f}% long{lp_chg_txt}). No clear directional bias."
    else:
        if prev_fii_lp is not None and (fii_idx_lp - prev_fii_lp) > 0:
            tone = "Cautious bias, slightly improving."
        elif prev_fii_lp is not None and (fii_idx_lp - prev_fii_lp) < 0:
            tone = "Cautious bias, weakening further."
        else:
            tone = "Cautious bias."
        bottom_line = f"🔴 FII index futures short-heavy ({fii_idx_lp:.1f}% long{lp_chg_txt}). {tone}"

    lines = [
        "📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · F&O Positioning",
        f"📅 {date_str}",
        "━━━━━━━━━━━━━━━━━━━━",
        "📊 SENTIMENT OVERVIEW",
        f"Score: {score}/100 {sent_lbl}",
        f"[{bar}]",
        f"PCR: {pcr:g} — {pcr_lbl}",
        "🏦 FII INDEX FUTURES",
        f"├ Long: {_fmt_k(fi_l)} contracts",
        f"├ Short: {_fmt_k(fi_s)} contracts",
        f"└ {fi_dot} Net: {_fmt_k(fi_net)} {fi_bias}",
        "📋 FII INDEX OPTIONS",
        f"├ Call Net: {_fmt_k(fii_call_net)} ({call_desc})",
        f"└ Put Net: {_fmt_k(fii_put_net)} ({put_desc})",
        "📦 FII STOCK FUTURES",
        f"├ Long: {_fmt_l(fs_l)}",
        f"├ Short: {_fmt_l(fs_s)}",
        f"└ {fs_dot} Net: {_fmt_l(fs_net)}",
        "🏛️ DII POSITIONING",
        f"├ Index Fut Net: {_fmt_k(dii_fi_net)} {dii_fi_dot}",
        f"└ Stock Fut Net: {_fmt_l(dii_fs_net)} {dii_fs_dot}",
    ]

    if cash.get("fii") or cash.get("dii"):
        dii_cash_net = float(((cash.get("dii") or {}).get("net")) or 0.0)
        comb_net = float(cash.get("combined_net") or (fii_cash_net + dii_cash_net))
        f_st = int(streaks.get("fii") or 0)
        d_st = int(streaks.get("dii") or 0)
        f_st_txt = f"{abs(f_st)}d {'Buy' if f_st > 0 else 'Sell'}" if f_st else "Flat"
        d_st_txt = f"{abs(d_st)}d {'Buy' if d_st > 0 else 'Sell'}" if d_st else "Flat"
        lines.extend([
            "💵 CASH FLOW (₹ Cr)",
            f"├ FII Cash: {fii_cash_net:+,.2f} Cr ({f_st_txt})",
            f"├ DII Cash: {dii_cash_net:+,.2f} Cr ({d_st_txt})",
            f"└ Combined: {comb_net:+,.2f} Cr",
        ])

    lines.extend([
        "─ ─ ─ ─ ─ ─ ─ ─ ─ ─",
        f"⚡ BOTTOM LINE: {bottom_line}",
        "─ ─ ─ ─ ─ ─ ─ ─ ─ ─",
        "━━━━━━━━━━━━━━━━━━━━",
        "📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · by TradeMatrix",
    ])
    return "\n".join(lines)


def _compute_streak(rows: List[Dict[str, Any]], who: str) -> int:
    """Positive = consecutive net buy days, Negative = consecutive net sell days."""
    if not rows:
        return 0
    ordered = sorted(rows, key=lambda x: x["date"], reverse=True)
    first_net = (ordered[0].get(who) or {}).get("net")
    if first_net is None or first_net == 0:
        return 0
    sign = 1 if first_net > 0 else -1
    cnt = 0
    for r in ordered:
        v = (r.get(who) or {}).get("net")
        if v is None or v == 0:
            break
        if (v > 0 and sign > 0) or (v < 0 and sign < 0):
            cnt += 1
        else:
            break
    return cnt * sign


def export_fii_dii(out_path: Path, lookback_oi_days: int = 50) -> Dict[str, Any]:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    existing: Dict[str, Any] = {}
    if out_path.exists():
        try:
            existing = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    cash_by_date: Dict[str, Dict[str, Any]] = {
        r["date"]: r for r in (existing.get("cash_history") or []) if isinstance(r, dict) and r.get("date")
    }
    oi_by_date: Dict[str, Dict[str, Any]] = {
        r["date"]: r for r in (existing.get("oi_history") or []) if isinstance(r, dict) and r.get("date")
    }

    sess = requests.Session()
    sess.headers.update(HEADERS)

    cash_today = fetch_cash_fiidii(sess)
    if cash_today and cash_today.get("date"):
        cash_by_date[cash_today["date"]] = cash_today
    vix_today = fetch_india_vix(sess) or existing.get("india_vix")

    today_ist = datetime.now(IST).date()
    fetched_oi = 0
    for back in range(lookback_oi_days):
        d = today_ist - timedelta(days=back)
        if d.weekday() >= 5:
            continue
        d_iso = d.isoformat()
        if d_iso in oi_by_date and not (back <= 3 and oi_by_date[d_iso].get("pcr") is None):
            continue
        rec = fetch_participant_oi_day(sess, d_iso)
        if rec:
            oi_by_date[d_iso] = rec
            fetched_oi += 1
        time.sleep(0.08)

    cash_history = sorted(cash_by_date.values(), key=lambda x: x["date"])[-400:]
    oi_history = sorted(oi_by_date.values(), key=lambda x: x["date"])[-60:]

    latest_cash = cash_history[-1] if cash_history else None
    latest_oi = oi_history[-1] if oi_history else None

    fii_streak = _compute_streak(cash_history, "fii")
    dii_streak = _compute_streak(cash_history, "dii")

    # Monthly aggregates from cash_history
    monthly_map: Dict[str, Dict[str, Any]] = {}
    for r in cash_history:
        ym = r["date"][:7]
        m = monthly_map.setdefault(ym, {"month": ym, "fii_net": 0.0, "dii_net": 0.0, "combined_net": 0.0, "sessions": 0})
        m["fii_net"] = round(m["fii_net"] + ((r.get("fii") or {}).get("net") or 0.0), 2)
        m["dii_net"] = round(m["dii_net"] + ((r.get("dii") or {}).get("net") or 0.0), 2)
        m["combined_net"] = round(m["fii_net"] + m["dii_net"], 2)
        m["sessions"] += 1
    monthly = sorted(monthly_map.values(), key=lambda x: x["month"], reverse=True)

    last_tg_date = str(existing.get("last_telegram_oi_date") or "")
    latest_oi_date = str((latest_oi or {}).get("date") or "")

    payload = {
        "generated_at_ist": datetime.now(IST).strftime("%Y-%m-%d %H:%M IST"),
        "asof": (latest_cash or {}).get("date") or (latest_oi or {}).get("date") or today_ist.isoformat(),
        "latest_cash": latest_cash,
        "latest_oi": latest_oi,
        "india_vix": vix_today,
        "streaks": {"fii": fii_streak, "dii": dii_streak},
        "cash_history": cash_history,
        "oi_history": oi_history,
        "monthly": monthly,
        "oi_fetched_this_run": fetched_oi,
        "last_telegram_oi_date": last_tg_date,
    }

    if latest_oi and latest_oi_date and latest_oi_date != last_tg_date:
        try:
            from telegram_status import send_telegram_with_status
            msg = build_fii_dii_telegram_message(payload)
            ok = send_telegram_with_status(
                msg,
                kind="fii_dii",
                status_path=out_path.parent / "telegram_status.json",
            )
            if ok:
                payload["last_telegram_oi_date"] = latest_oi_date
        except Exception:
            pass

    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


if __name__ == "__main__":
    res = export_fii_dii(Path("docs") / "data" / "fii_dii.json")
    print(
        f"Exported fii_dii.json: asof={res['asof']}, "
        f"cash_days={len(res['cash_history'])}, oi_days={len(res['oi_history'])}, "
        f"fetched_oi={res['oi_fetched_this_run']}"
    )
