"""Export combined Participant Flows, PCR Reconciliation, Nifty Outlook, and TPBI JSON."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

import nifty_outlook as no
import nifty_technicals as nt
import oi_export as oe
import oi_metrics as om
import participant_flows as pf
import positioning_composite as pc


def _compute_nifty_pcr_breakdown(nifty_rec: Dict[str, Any], trade_date_iso: str) -> Dict[str, Any]:
    opts = (nifty_rec or {}).get("options") or {}
    exps = sorted(e for e in opts.keys() if e >= trade_date_iso)
    if not exps:
        return {"nearest": None, "weekly": None, "all_expiries": None}

    def _agg(exp_list: List[str]) -> Dict[str, Any]:
        ce_oi = pe_oi = ce_v = pe_v = 0
        for e in exp_list:
            for st in (opts.get(e) or {}).values():
                ce = st.get("CE") or {}
                pe = st.get("PE") or {}
                ce_oi += int(ce.get("oi") or 0)
                pe_oi += int(pe.get("oi") or 0)
                ce_v += int(ce.get("volume") or 0)
                pe_v += int(pe.get("volume") or 0)
        return {
            "expiries": exp_list,
            "pcr_oi": round(pe_oi / ce_oi, 4) if ce_oi > 0 else None,
            "pcr_vol": round(pe_v / ce_v, 4) if ce_v > 0 else None,
            "put_oi": pe_oi,
            "call_oi": ce_oi,
        }

    ym = exps[0][:7]
    same_month = [e for e in exps if e.startswith(ym)]
    monthly = max(same_month) if same_month else None
    weekly = [e for e in exps if e != monthly][:1] or [exps[0]]
    return {
        "default": "nearest",
        "nearest": _agg([exps[0]]),
        "weekly": _agg(weekly),
        "all_expiries": _agg(exps),
    }


def _fetch_nifty_daily_bars(period: str = "18mo") -> List[Dict[str, Any]]:
    """Fetch daily ^NSEI OHLC bars via yfinance (safe fallback to empty list)."""
    try:
        import yfinance as yf

        df = yf.download("^NSEI", period=period, interval="1d", progress=False, auto_adjust=False)
        if df is None or df.empty:
            return []
        bars: List[Dict[str, Any]] = []
        for idx, row in df.iterrows():
            def _val(col: str) -> Optional[float]:
                v = row[col]
                if hasattr(v, "iloc"):
                    v = v.iloc[0]
                return float(v) if v is not None else None
            c = _val("Close")
            if c is None or c != c:
                continue
            bars.append({
                "date": idx.strftime("%Y-%m-%d"),
                "open": _val("Open"),
                "high": _val("High"),
                "low": _val("Low"),
                "close": c,
            })
        return bars
    except Exception:
        return []


def export_participant_outlook(base_dir: Path, fetch_nifty_bars: bool = True) -> Dict[str, Any]:
    """Build and write docs/data/participant_outlook.json from stored local/CI data."""
    base_dir = Path(base_dir)
    fd_path = base_dir / "docs" / "data" / "fii_dii.json"
    fd_doc = json.loads(fd_path.read_text(encoding="utf-8")) if fd_path.exists() else {}

    oi_hist = list(fd_doc.get("oi_history") or [])
    cash_hist = list(fd_doc.get("cash_history") or [])
    flows = None
    if len(oi_hist) >= 2:
        flows = pf.classify_participant_flow(
            oi_hist[-1], oi_hist[-2], oi_hist[-3] if len(oi_hist) >= 3 else None
        )
    hist_30d = pf.build_participant_history_rows(oi_hist, max_sessions=30)

    # Read latest normalized OI day if available for Nifty PCR, ATM straddle/IV, and India VIX
    norm_files = sorted((base_dir / "cache" / "oi" / "normalized").glob("*.json.gz"))
    latest_norm = oe.read_normalized_day(norm_files[-1]) if norm_files else None
    asof = (latest_norm or {}).get("date") or fd_doc.get("asof") or "-"

    nifty_rec = ((latest_norm or {}).get("symbols") or {}).get("NIFTY") or {}
    spot = float(nifty_rec.get("underlying_price") or 0.0) or None
    futs = list(nifty_rec.get("futures") or [])
    fwd = float(futs[0].get("settlement") or 0.0) if futs else None

    pcr_breakdown = _compute_nifty_pcr_breakdown(nifty_rec, str(asof)) if nifty_rec else {}
    nifty_pcr_oi = ((pcr_breakdown.get("nearest") or {}).get("pcr_oi")) if pcr_breakdown else None

    # India VIX: single source of truth from ind_close_all_*.csv when available
    vix_src = "ind_close_all"
    vix_info = ((latest_norm or {}).get("indices") or {}).get("India VIX")
    if vix_info and vix_info.get("close") is not None:
        vix_val = float(vix_info["close"])
        vix_pct = vix_info.get("pct_chg")
    else:
        vix_src = "fii_dii.json (fallback)"
        fv = fd_doc.get("india_vix") or {}
        vix_val = float(fv["last"]) if fv.get("last") is not None else None
        vix_pct = fv.get("pct_chg")

    # Nearest non-expired ATM strike, CE/PE settlement, and Black-76 IV
    atm_iv = atm_strike = atm_ce_px = atm_pe_px = dte_val = None
    if nifty_rec and spot:
        opts = nifty_rec.get("options") or {}
        try:
            t_dt = dt.date.fromisoformat(str(asof))
            future_exps = [(e, (dt.date.fromisoformat(e) - t_dt).days) for e in sorted(opts) if (dt.date.fromisoformat(e) - t_dt).days >= 1]
        except ValueError:
            future_exps = []
        if future_exps:
            exp, dte_val = future_exps[0]
            atm_iv = om.compute_underlying_atm_iv(opts, spot, str(asof), forward=(fwd if fwd and fwd > 0 else None))
            ordered = sorted((opts.get(exp) or {}).values(), key=lambda s: abs(float(s.get("strike") or 0.0) - spot))
            if ordered:
                st = ordered[0]
                atm_strike = float(st.get("strike") or 0.0)
                atm_ce_px = float((st.get("CE") or {}).get("settlement") or 0.0) or None
                atm_pe_px = float((st.get("PE") or {}).get("settlement") or 0.0) or None

    outlook = no.compute_nifty_reference_ranges(
        spot=spot,
        atm_iv_pct=atm_iv,
        india_vix=vix_val,
        atm_strike=atm_strike,
        atm_ce_px=atm_ce_px,
        atm_pe_px=atm_pe_px,
        dte=dte_val,
        asof_date=str(asof),
    )

    # Sector breadth p50_dma
    read_path = base_dir / "docs" / "data" / "sector" / "read.json"
    p50_dma = None
    if read_path.exists():
        try:
            rd = json.loads(read_path.read_text(encoding="utf-8"))
            p50_dma = (rd.get("today") or {}).get("p50")
            if p50_dma is None:
                p50_dma = rd.get("p50_dma")
        except Exception:
            pass

    fii_long_pct = None
    if oi_hist:
        fii_long_pct = ((oi_hist[-1].get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct")
    fii_cash_5d = sum(float((c.get("fii") or {}).get("net") or 0.0) for c in cash_hist[-5:]) if cash_hist else None

    # Nifty 50 daily technicals (3/5/10 EMA, 20 SMA, 50/100/200 EMA, daily Ichimoku 9,26,52)
    nifty_bars = _fetch_nifty_daily_bars() if fetch_nifty_bars else []
    technicals = nt.compute_nifty_technicals(nifty_bars, asof_date=(nifty_bars[-1]["date"] if nifty_bars else str(asof))) if nifty_bars else None
    if spot is None and technicals and technicals.get("close") is not None:
        spot = float(technicals["close"])

    # Rolling Nifty reference range hit-rate tracker (docs/data/nifty_range_history.json)
    bars_by_date = {b["date"]: b for b in nifty_bars if b.get("date")}
    range_hist_path = base_dir / "docs" / "data" / "nifty_range_history.json"
    range_hist: List[Dict[str, Any]] = []
    if range_hist_path.exists():
        try:
            raw_rh = json.loads(range_hist_path.read_text(encoding="utf-8"))
            if isinstance(raw_rh, list):
                range_hist = raw_rh
        except Exception:
            range_hist = []
    # Reconcile actual next-session high/low for prior stored dates
    sorted_bar_dates = sorted(bars_by_date.keys())
    next_bar_map = {sorted_bar_dates[i]: bars_by_date[sorted_bar_dates[i + 1]] for i in range(len(sorted_bar_dates) - 1)}
    for rec in range_hist:
        nxt = next_bar_map.get(str(rec.get("date") or ""))
        if nxt and rec.get("actual_low") is None:
            rec["actual_low"] = round(float(nxt["low"]), 2) if nxt.get("low") is not None else None
            rec["actual_high"] = round(float(nxt["high"]), 2) if nxt.get("high") is not None else None
    iv_rng = outlook.get("iv_range")
    if iv_rng and str(asof) != "-" and not any(r.get("date") == str(asof) for r in range_hist):
        range_hist.append({
            "date": str(asof),
            "spot": spot,
            "range_low": iv_rng["low"],
            "range_high": iv_rng["high"],
            "actual_low": None,
            "actual_high": None,
        })
    range_hist = range_hist[-120:]
    range_hist_path.parent.mkdir(parents=True, exist_ok=True)
    range_hist_path.write_text(json.dumps(range_hist, separators=(",", ":")), encoding="utf-8")
    range_hit_rate = no.compute_range_hit_rate(range_hist)

    tpbi = pc.compute_tpbi(
        fii_long_pct=fii_long_pct,
        nifty_pcr=nifty_pcr_oi,
        india_vix=vix_val,
        p50_dma=p50_dma,
        fii_cash_5d_cr=fii_cash_5d,
    )
    daily_note = pc.build_daily_outlook_note(
        asof_date=str(asof),
        spot=spot,
        flow_summary=flows,
        outlook=outlook,
        technicals=technicals,
        tpbi=tpbi,
    )

    payload = {
        "schema_v": 1,
        "asof_date": str(asof),
        "state": "FINAL" if (flows or spot) else "STALE",
        "source": "NSE EOD Archives + fii_dii.json + yfinance ^NSEI",
        "all_index_pcr_from_participant_csv": (oi_hist[-1].get("all_index_pcr") or oi_hist[-1].get("pcr")) if oi_hist else None,
        "pcr_reconciliation": pcr_breakdown,
        "india_vix": {"value": vix_val, "pct_chg": vix_pct, "source": vix_src},
        "flows": flows,
        "history_30d": hist_30d,
        "nifty_outlook": outlook,
        "range_hit_rate": range_hit_rate,
        "technicals": technicals,
        "tpbi": tpbi,
        "daily_note": daily_note,
        "disclaimer": "Educational analysis only — not investment advice or SEBI-registered.",
    }
    out_path = base_dir / "docs" / "data" / "participant_outlook.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Export Participant Flows & Nifty Daily Outlook JSON.")
    parser.add_argument("--send-digest", action="store_true", help="Send deterministic daily note to private TELEGRAM_ADMIN_CHAT_ID only")
    parser.add_argument("--no-nifty-fetch", action="store_true", help="Skip fetching ^NSEI daily bars")
    args = parser.parse_args()

    res = export_participant_outlook(Path("."), fetch_nifty_bars=not args.no_nifty_fetch)
    print(f"Exported participant_outlook.json: asof={res['asof_date']}, state={res['state']}, tpbi={res['tpbi']['score']}, tech_bars={(res.get('technicals') or {}).get('bars_count', 0)}")
    if args.send_digest and res.get("daily_note"):
        sent = pc.send_outlook_private_digest(Path("."), res["daily_note"])
        print(f"Daily Outlook private Telegram digest sent={sent}")
