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


def fetch_participant_oi_day(sess: requests.Session, d_iso: str) -> Optional[Dict[str, Any]]:
    dt = datetime.strptime(d_iso, "%Y-%m-%d")
    url = f"https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{dt:%d%m%Y}.csv"
    try:
        r = sess.get(url, headers=ARCH_HEADERS, timeout=15)
        if r.status_code != 200 or b"Client Type" not in r.content[:600]:
            return None
        lines = r.content.decode("utf-8-sig", "ignore").splitlines()
        start = next((i for i, l in enumerate(lines) if "Client Type" in l), None)
        if start is None:
            return None
        rdr = csv.DictReader(lines[start:])
        parts: Dict[str, Any] = {}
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
                "opt_call_net": oc_l - oc_s,
                "opt_put_net": op_l - op_s,
            }
        if parts:
            return {"date": d_iso, "participants": parts}
    except Exception:
        pass
    return None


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
        if d_iso in oi_by_date:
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
    }
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


if __name__ == "__main__":
    res = export_fii_dii(Path("docs") / "data" / "fii_dii.json")
    print(
        f"Exported fii_dii.json: asof={res['asof']}, "
        f"cash_days={len(res['cash_history'])}, oi_days={len(res['oi_history'])}, "
        f"fetched_oi={res['oi_fetched_this_run']}"
    )
