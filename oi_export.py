"""Compact EOD F&O Open Interest normalizer, rolling store, and data-health writer.

Slice 1: Ingestion & storage only (no derived metrics or UI yet).
"""
from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set
from zoneinfo import ZoneInfo

from oi_provider import NSEArchiveOIProvider, OIDataSource

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_ROLLING_DAYS = 90
OI_SOURCE_LABEL = "NSE Archives (UDiFF EOD)"


def load_nse_holidays(path: Path) -> Set[str]:
    if not path.exists():
        return set()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return {str(x).strip() for x in raw if str(x).strip()}
        if isinstance(raw, dict):
            return {str(x).strip() for x in (raw.get("holidays") or []) if str(x).strip()}
    except Exception:
        pass
    return set()


def is_trading_day(d: dt.date, holidays: Set[str]) -> bool:
    return d.weekday() < 5 and d.isoformat() not in holidays


def latest_expected_trading_date(
    now_ist: Optional[dt.datetime] = None,
    holidays: Optional[Set[str]] = None,
    eod_cutoff: dt.time = dt.time(19, 30),
) -> dt.date:
    """Return the latest NSE trading date whose EOD bhavcopy should already be available."""
    hols = holidays or set()
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)
    d = now.date()
    if not is_trading_day(d, hols) or now.time() < eod_cutoff:
        d -= dt.timedelta(days=1)
    while not is_trading_day(d, hols):
        d -= dt.timedelta(days=1)
    return d


def recent_trading_dates(
    end_date: dt.date,
    count: int,
    holidays: Optional[Set[str]] = None,
) -> List[dt.date]:
    hols = holidays or set()
    out: List[dt.date] = []
    cur = end_date
    guard = 0
    while len(out) < count and guard < count * 3 + 30:
        if is_trading_day(cur, hols):
            out.append(cur)
        cur -= dt.timedelta(days=1)
        guard += 1
    out.reverse()
    return out


def normalize_day_bundle(bundle: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize validated NSE day bundle into compact per-underlying futures + options store."""
    d_iso = str(bundle.get("date") or "")
    mwpl_map: Dict[str, Dict[str, Any]] = bundle.get("mwpl") or {}
    ban_set: Set[str] = {str(s).upper() for s in (bundle.get("ban_symbols") or [])}
    indices_raw: Dict[str, Dict[str, Any]] = bundle.get("indices") or {}

    by_sym: Dict[str, Dict[str, Any]] = {}
    for row in bundle.get("contracts") or []:
        sym = str(row.get("symbol") or "").upper()
        if not sym:
            continue
        rec = by_sym.setdefault(sym, {
            "underlying_price": 0.0,
            "lot_size": int(row.get("lot_size") or 1),
            "futures": [],
            "options": {},
            "mwpl": mwpl_map.get(sym),
            "in_ban": sym in ban_set,
        })
        und = float(row.get("underlying") or 0.0)
        if und > 0:
            rec["underlying_price"] = round(und, 2)
        if int(row.get("lot_size") or 0) > 0:
            rec["lot_size"] = int(row["lot_size"])

        inst = str(row.get("inst_type") or "").upper()
        expiry = str(row.get("expiry") or "")
        if inst in ("STF", "IDF"):
            rec["futures"].append({
                "expiry": expiry,
                "open": row["open"],
                "high": row["high"],
                "low": row["low"],
                "close": row["close"],
                "prev_close": row["prev_close"],
                "settlement": row["settlement"],
                "oi": row["oi"],
                "chg_oi": row["chg_oi"],
                "volume": row["volume"],
                "turnover": row["turnover"],
                "lot_size": row["lot_size"],
            })
        elif inst in ("STO", "IDO"):
            opt_tp = str(row.get("opt_type") or "").upper()
            if opt_tp not in ("CE", "PE"):
                continue
            exp_bucket = rec["options"].setdefault(expiry, {})
            strike_key = f"{float(row['strike']):g}"
            st_bucket = exp_bucket.setdefault(strike_key, {"strike": float(row["strike"])})
            st_bucket[opt_tp] = {
                "oi": row["oi"],
                "chg_oi": row["chg_oi"],
                "volume": row["volume"],
                "close": row["close"],
                "prev_close": row["prev_close"],
                "settlement": row["settlement"],
            }

    # Sort futures by expiry and label near / next / far
    labels = ("near", "next", "far")
    for rec in by_sym.values():
        rec["futures"].sort(key=lambda f: f["expiry"])
        for idx, fut in enumerate(rec["futures"]):
            fut["tag"] = labels[idx] if idx < len(labels) else f"m{idx + 1}"

    indices_out: Dict[str, Any] = {}
    for k in ("Nifty 50", "Nifty Bank", "India VIX"):
        if k in indices_raw:
            indices_out[k] = indices_raw[k]

    return {
        "schema_v": 1,
        "date": d_iso,
        "source": OI_SOURCE_LABEL,
        "files_loaded": list(bundle.get("files_loaded") or []),
        "indices": indices_out,
        "symbols": by_sym,
    }


def write_normalized_day(norm_dir: Path, norm_doc: Dict[str, Any]) -> Path:
    norm_dir.mkdir(parents=True, exist_ok=True)
    d_iso = str(norm_doc["date"])
    out_path = norm_dir / f"{d_iso}.json.gz"
    raw_bytes = json.dumps(norm_doc, separators=(",", ":")).encode("utf-8")
    out_path.write_bytes(gzip.compress(raw_bytes, compresslevel=6))
    return out_path


def read_normalized_day(path: Path) -> Dict[str, Any]:
    return json.loads(gzip.decompress(path.read_bytes()).decode("utf-8"))


def prune_normalized_store(norm_dir: Path, keep_days: int = DEFAULT_ROLLING_DAYS) -> int:
    files = sorted(norm_dir.glob("*.json.gz"))
    removed = 0
    if len(files) > keep_days:
        for old in files[: len(files) - keep_days]:
            try:
                old.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _load_expected_fno_symbols(base_dir: Path) -> List[str]:
    for cand in (base_dir / "docs" / "data" / "lists" / "fno_symbols.txt", base_dir / "lists" / "fno_symbols.txt"):
        if cand.exists():
            return [ln.strip().upper() for ln in cand.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip() and not ln.startswith("#")]
    return []


def update_oi_store(
    base_dir: Path,
    provider: Optional[OIDataSource] = None,
    dates: Optional[Sequence[dt.date]] = None,
    rolling_days: int = DEFAULT_ROLLING_DAYS,
    now_ist: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Idempotently ingest EOD OI dates, prune to rolling window, and write docs/data/oi/health.json."""
    base_dir = Path(base_dir)
    holidays = load_nse_holidays(base_dir / "nse_holidays.json")
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)
    expected_dt = latest_expected_trading_date(now_ist=now, holidays=holidays)

    norm_dir = base_dir / "cache" / "oi" / "normalized"
    norm_dir.mkdir(parents=True, exist_ok=True)
    prov = provider or NSEArchiveOIProvider(base_dir / "cache" / "oi" / "raw")

    target_dates = list(dates) if dates is not None else [expected_dt]
    ingested_dates: List[str] = []
    errors_by_date: Dict[str, List[str]] = {}

    for td in target_dates:
        if not is_trading_day(td, holidays):
            continue
        norm_path = norm_dir / f"{td.isoformat()}.json.gz"
        if norm_path.exists() and norm_path.stat().st_size > 0:
            # 13g: Re-fetch only if optional files are missing on recent sessions (last 5 days)
            try:
                existing_doc = read_normalized_day(norm_path)
                loaded = set(existing_doc.get("files_loaded") or [])
                is_recent = (expected_dt - td).days <= 7
                missing_opt = [f for f in ("mwpl", "ind_close", "secban") if f not in loaded]
                if not (is_recent and missing_opt):
                    continue
                bundle = prov.fetch_day_bundle(td)
                if bundle.get("ok"):
                    new_loaded = set(bundle.get("files_loaded") or [])
                    if new_loaded - loaded:
                        norm_doc = normalize_day_bundle(bundle)
                        write_normalized_day(norm_dir, norm_doc)
                        ingested_dates.append(td.isoformat())
            except Exception:
                pass
            continue
        bundle = prov.fetch_day_bundle(td)
        if bundle.get("ok"):
            norm_doc = normalize_day_bundle(bundle)
            write_normalized_day(norm_dir, norm_doc)
            ingested_dates.append(td.isoformat())
        else:
            errors_by_date[td.isoformat()] = list(bundle.get("errors") or ["ingest_failed"])

    prune_normalized_store(norm_dir, keep_days=rolling_days)

    stored_files = sorted(norm_dir.glob("*.json.gz"))
    latest_date: Optional[str] = stored_files[-1].name.replace(".json.gz", "") if stored_files else None
    latest_doc = read_normalized_day(stored_files[-1]) if stored_files else None

    fno_universe = _load_expected_fno_symbols(base_dir)
    present_syms = set((latest_doc or {}).get("symbols", {}).keys())
    missing_syms = [s for s in fno_universe if s not in present_syms] if (fno_universe and latest_doc) else []

    stale = (latest_date is None) or (latest_date < expected_dt.isoformat())
    stale_reason = ""
    if latest_date is None:
        stale_reason = "no_oi_history_loaded"
    elif latest_date < expected_dt.isoformat():
        stale_reason = f"missing_expected_eod:{expected_dt.isoformat()}"

    health = {
        "schema_v": 1,
        "generated_at_ist": now.strftime("%Y-%m-%d %H:%M IST"),
        "source": OI_SOURCE_LABEL,
        "expected_date": expected_dt.isoformat(),
        "latest_date": latest_date,
        "state": "STALE" if stale else "FINAL",
        "stale": stale,
        "stale_reason": stale_reason,
        "history_days": len(stored_files),
        "rolling_window_days": int(rolling_days),
        "files_loaded": (latest_doc or {}).get("files_loaded", []),
        "symbols_count": len(present_syms),
        "symbols_missing_count": len(missing_syms),
        "symbols_missing": missing_syms[:30],
        "ingested_this_run": ingested_dates,
        "errors": errors_by_date,
    }

    health_path = base_dir / "docs" / "data" / "oi" / "health.json"
    health_path.parent.mkdir(parents=True, exist_ok=True)
    health_path.write_text(json.dumps(health, indent=2), encoding="utf-8")
    return health


def _load_sector_lookup(base_dir: Path) -> Dict[str, str]:
    smap_path = base_dir / "docs" / "data" / "sector" / "sector_map.json"
    if not smap_path.exists():
        return {}
    try:
        raw = json.loads(smap_path.read_text(encoding="utf-8"))
        syms = raw.get("symbols") or {}
        return {
            str(k).upper(): str(v.get("sector") if isinstance(v, dict) else v or "Other")
            for k, v in syms.items()
        }
    except Exception:
        return {}


def _build_expiry_chain(
    strikes_map: Dict[str, Dict[str, Any]],
    exp: str,
    und: float,
    trade_date_iso: str,
    all_exps: Sequence[str],
    max_strikes: int = 16,
    forward: Optional[float] = None,
) -> Dict[str, Any]:
    import oi_metrics as om

    try:
        dte = max(0, (dt.date.fromisoformat(exp) - dt.date.fromisoformat(trade_date_iso)).days)
    except ValueError:
        dte = 0

    rows = sorted(
        strikes_map.values(),
        key=lambda st: (abs(float(st.get("strike") or 0.0) - und) if und > 0 else float(st.get("strike") or 0.0)),
    )[:max_strikes]
    rows.sort(key=lambda st: float(st.get("strike") or 0.0))
    compact = []
    for st in rows:
        ce = st.get("CE") or {}
        pe = st.get("PE") or {}
        strike_val = float(st.get("strike") or 0.0)
        ce_oi = int(ce.get("oi") or 0)
        ce_chg = int(ce.get("chg_oi") or 0)
        ce_close = float(ce.get("close") or 0.0)
        ce_prev = float(ce.get("prev_close") or 0.0)
        ce_code, ce_lbl, ce_px_pct, _ = om.classify_option_strike_activity(
            ce_close, ce_prev, ce_oi, ce_chg, settlement_px=float(ce.get("settlement") or 0.0),
            volume=int(ce.get("volume") or 0),
        )
        pe_oi = int(pe.get("oi") or 0)
        pe_chg = int(pe.get("chg_oi") or 0)
        pe_close = float(pe.get("close") or 0.0)
        pe_prev = float(pe.get("prev_close") or 0.0)
        pe_code, pe_lbl, pe_px_pct, _ = om.classify_option_strike_activity(
            pe_close, pe_prev, pe_oi, pe_chg, settlement_px=float(pe.get("settlement") or 0.0),
            volume=int(pe.get("volume") or 0),
        )
        iv_g = om.compute_strike_iv_greeks(und, strike_val, dte, ce, pe, forward=forward)
        compact.append({
            "strike": strike_val,
            "ce_oi": ce_oi,
            "ce_chg_oi": ce_chg,
            "ce_vol": int(ce.get("volume") or 0),
            "ce_close": ce_close,
            "ce_pct": ce_px_pct,
            "ce_act": ce_code,
            "ce_act_lbl": ce_lbl,
            "ce_iv": iv_g["ce_iv"],
            "ce_delta": iv_g["ce_delta"],
            "ce_theta": iv_g["ce_theta"],
            "pe_oi": pe_oi,
            "pe_chg_oi": pe_chg,
            "pe_vol": int(pe.get("volume") or 0),
            "pe_close": pe_close,
            "pe_pct": pe_px_pct,
            "pe_act": pe_code,
            "pe_act_lbl": pe_lbl,
            "pe_iv": iv_g["pe_iv"],
            "pe_delta": iv_g["pe_delta"],
            "pe_theta": iv_g["pe_theta"],
            "gamma": iv_g["gamma"],
            "vega": iv_g["vega"],
        })

    ym = exp[:7]
    same_month = [e for e in all_exps if e.startswith(ym)]
    kind = "monthly" if (not same_month or exp == max(same_month)) else "weekly"
    opt_sum = om.compute_options_summary({exp: strikes_map}, trade_date_iso)
    return {
        "expiry": exp,
        "dte": dte,
        "kind": kind,
        "pcr_oi": opt_sum.get("pcr_oi"),
        "max_pain": opt_sum.get("max_pain"),
        "strikes": compact,
    }


def _compact_option_chain(
    cur_rec: Dict[str, Any],
    trade_date_iso: str,
    max_strikes: int = 16,
    max_expiries: int = 3,
) -> Tuple[Dict[str, Any], Dict[str, Dict[str, Any]], List[Dict[str, Any]]]:
    """Return (nearest_chain, chains_by_expiry, expiries_meta) driven by contract expiries."""
    opts = cur_rec.get("options") or {}
    if not opts:
        return {"expiry": None, "strikes": []}, {}, []
    exps = sorted(opts.keys())
    active = [e for e in exps if e >= trade_date_iso]
    chosen_exps = (active if active else exps)[:max_expiries]
    und = float(cur_rec.get("underlying_price") or 0.0)
    futs = list(cur_rec.get("futures") or [])
    near_fwd = float(futs[0].get("settlement") or 0.0) if futs else 0.0
    by_exp: Dict[str, Dict[str, Any]] = {}
    exp_meta: List[Dict[str, Any]] = []
    for exp in chosen_exps:
        chain = _build_expiry_chain(
            opts.get(exp) or {}, exp, und, trade_date_iso, exps,
            max_strikes=max_strikes, forward=(near_fwd if near_fwd > 0 else None),
        )
        by_exp[exp] = chain
        exp_meta.append({"expiry": exp, "dte": chain["dte"], "kind": chain["kind"]})
    first = by_exp[chosen_exps[0]]
    return first, by_exp, exp_meta


def publish_oi_json_files(
    base_dir: Path,
    health: Dict[str, Any],
    public_enabled: bool = False,
    owner_dir: Optional[Path] = None,
    max_history_days: int = 20,
) -> Dict[str, Any]:
    """Publish derived OI summary, leaders, and per-symbol JSONs respecting public_enabled flag."""
    import oi_metrics as om

    base_dir = Path(base_dir)
    out_public = base_dir / "docs" / "data" / "oi"
    out_public.mkdir(parents=True, exist_ok=True)

    norm_dir = base_dir / "cache" / "oi" / "normalized"
    stored_files = sorted(norm_dir.glob("*.json.gz"))
    recent_files = stored_files[-max(1, int(max_history_days)) :]
    docs = [read_normalized_day(p) for p in recent_files]

    latest_doc = docs[-1] if docs else None
    prev_doc = docs[-2] if len(docs) >= 2 else None
    asof_date = (latest_doc or {}).get("date") or health.get("latest_date")
    state = health.get("state") or ("FINAL" if latest_doc else "STALE")

    stub_doc = {
        "schema_v": 1,
        "generated_at_ist": health.get("generated_at_ist"),
        "asof_date": asof_date,
        "source": OI_SOURCE_LABEL,
        "state": state,
        "public_oi_enabled": bool(public_enabled),
        "message": (
            "No EOD OI data available yet (awaiting next NSE EOD download)."
            if public_enabled
            else "NSE-derived OI data is disabled for public display."
        ),
    }

    if not latest_doc:
        (out_public / "summary.json").write_text(json.dumps(stub_doc, separators=(",", ":")), encoding="utf-8")
        return {"published": False, "public_oi_enabled": public_enabled, "rows": 0}

    sector_map = _load_sector_lookup(base_dir)
    prev_syms = (prev_doc or {}).get("symbols") or {}
    rows: List[Dict[str, Any]] = []
    counts_by_buildup: Dict[str, int] = {
        "long_buildup": 0,
        "short_buildup": 0,
        "short_covering": 0,
        "long_unwinding": 0,
        "no_signal": 0,
    }

    for sym, cur_rec in sorted((latest_doc.get("symbols") or {}).items()):
        m = om.compute_symbol_oi_metrics(sym, cur_rec, prev_syms.get(sym), str(asof_date))
        m["sector"] = sector_map.get(sym, "Other")
        counts_by_buildup[m["buildup_code"]] = counts_by_buildup.get(m["buildup_code"], 0) + 1
        rows.append(m)

    # Index trend series (NIFTY / BANKNIFTY PCR & Fut OI) from stored normalized days
    index_trends: List[Dict[str, Any]] = []
    for d_doc in docs:
        d_str = str(d_doc.get("date") or "")
        syms_d = d_doc.get("symbols") or {}
        n_rec = syms_d.get("NIFTY") or {}
        b_rec = syms_d.get("BANKNIFTY") or {}
        n_opt = om.compute_options_summary(n_rec.get("options") or {}, d_str) if n_rec else {}
        b_opt = om.compute_options_summary(b_rec.get("options") or {}, d_str) if b_rec else {}
        n_oi = sum(int(f.get("oi") or 0) for f in (n_rec.get("futures") or [])[:2])
        b_oi = sum(int(f.get("oi") or 0) for f in (b_rec.get("futures") or [])[:2])
        if n_rec or b_rec:
            index_trends.append({
                "date": d_str,
                "nifty_pcr": n_opt.get("pcr_oi"),
                "nifty_fut_oi": n_oi,
                "banknifty_pcr": b_opt.get("pcr_oi"),
                "banknifty_fut_oi": b_oi,
            })

    # Participant DoD from docs/data/fii_dii.json if present
    participant_dod: Dict[str, Any] = {}
    fii_ratio_trend: List[Dict[str, Any]] = []
    fd_path = base_dir / "docs" / "data" / "fii_dii.json"
    if fd_path.exists():
        try:
            fd_doc = json.loads(fd_path.read_text(encoding="utf-8"))
            oi_h = fd_doc.get("oi_history") or []
            if oi_h:
                participant_dod = om.compute_participant_dod(oi_h[-1], oi_h[-2] if len(oi_h) >= 2 else None)
                fii_ratio_trend = [
                    {
                        "date": x.get("date"),
                        "fii_long_pct": ((x.get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct"),
                    }
                    for x in oi_h[-30:]
                    if ((x.get("participants") or {}).get("FII") or {}).get("fut_idx_long_pct") is not None
                ]
        except Exception:
            pass

    summary_doc = {
        "schema_v": 1,
        "generated_at_ist": health.get("generated_at_ist"),
        "asof_date": asof_date,
        "source": OI_SOURCE_LABEL,
        "state": state,
        "public_oi_enabled": bool(public_enabled),
        "definitions": om.METRIC_DEFINITIONS,
        "model_assumptions": om.MODEL_ASSUMPTIONS,
        "counts_by_buildup": counts_by_buildup,
        "indices": latest_doc.get("indices") or {},
        "index_trends": index_trends,
        "fii_ratio_trend": fii_ratio_trend,
        "participant_dod": participant_dod,
        "ban_symbols": [r["symbol"] for r in rows if r.get("in_ban")],
        "near_ban_symbols": [r["symbol"] for r in rows if r.get("near_ban")],
        "rows": rows,
    }

    liquid_stock_rows = [
        r for r in rows
        if r.get("liquid") and r.get("asset_type") != "index" and r.get("fut_oi_chg_pct") is not None
    ]
    index_rows = [r for r in rows if r.get("asset_type") == "index"]
    oi_gainers = sorted(liquid_stock_rows, key=lambda r: float(r["fut_oi_chg_pct"]), reverse=True)[:25]
    oi_losers = sorted(liquid_stock_rows, key=lambda r: float(r["fut_oi_chg_pct"]))[:25]
    rollover_leaders = sorted(
        [r for r in liquid_stock_rows if r.get("rollover_pct") is not None],
        key=lambda r: float(r["rollover_pct"]),
        reverse=True,
    )[:25]
    leaders_doc = {
        "schema_v": 1,
        "generated_at_ist": health.get("generated_at_ist"),
        "asof_date": asof_date,
        "source": OI_SOURCE_LABEL,
        "state": state,
        "index_rows": index_rows,
        "oi_gainers": oi_gainers,
        "oi_losers": oi_losers,
        "rollover_leaders": rollover_leaders,
    }

    # Build per-symbol compact option-chain + OI history + OI walls + Slice 9 unusual activity
    hist_by_sym: Dict[str, List[Dict[str, Any]]] = {}
    walls_by_sym: Dict[str, List[Dict[str, Any]]] = {}
    prev_day_syms: Dict[str, Dict[str, Any]] = {}
    for d_doc in docs:
        d_str = str(d_doc.get("date") or "")
        cur_day_syms = d_doc.get("symbols") or {}
        for sym, rec in cur_day_syms.items():
            und_d = float(rec.get("underlying_price") or 0.0)
            opts_map = rec.get("options") or {}
            opt_s = om.compute_options_summary(opts_map, d_str, spot=und_d)
            m_day = om.compute_symbol_oi_metrics(sym, rec, prev_day_syms.get(sym), d_str)
            futs_d = list(rec.get("futures") or [])
            fwd_d = float(futs_d[0].get("settlement") or 0.0) if futs_d else 0.0
            atm_iv = om.compute_underlying_atm_iv(opts_map, und_d, d_str, forward=(fwd_d if fwd_d > 0 else None))
            hist_by_sym.setdefault(sym, []).append({
                "date": d_str,
                "underlying": rec.get("underlying_price"),
                "fut_oi": m_day.get("fut_oi", 0),
                "fut_chg_oi": m_day.get("fut_chg_oi", 0),
                "pcr_oi": opt_s.get("pcr_oi"),
                "atm_iv": atm_iv,
                "price_chg_pct": m_day.get("price_chg_pct"),
                "oi_chg_pct": m_day.get("fut_oi_chg_pct"),
                "buildup_code": m_day.get("buildup_code"),
                "buildup_label": m_day.get("buildup_label"),
            })
            if opt_s.get("expiry") and opts_map.get(opt_s["expiry"]):
                w = om.top_oi_walls(opts_map[opt_s["expiry"]], top_n=3, spot=und_d)
                walls_by_sym.setdefault(sym, []).append({"date": d_str, **w})
        prev_day_syms = cur_day_syms

    for r in rows:
        sym_h = hist_by_sym.get(r["symbol"], [])
        ua = om.compute_unusual_activity(sym_h)
        r["unusual"] = ua
        iv_stats = om.compute_iv_rank_percentile([h.get("atm_iv") for h in sym_h])
        r["atm_iv_pct"] = sym_h[-1].get("atm_iv") if sym_h else None
        r["iv_rank"] = iv_stats["iv_rank"]
        r["iv_pct"] = iv_stats["iv_pct"]
        r["iv_sample_size"] = iv_stats["iv_sample_size"]

    def _write_full_tree(target_dir: Path) -> None:
        target_dir.mkdir(parents=True, exist_ok=True)
        sym_dir = target_dir / "symbols"
        sym_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / "summary.json").write_text(json.dumps(summary_doc, separators=(",", ":")), encoding="utf-8")
        (target_dir / "leaders.json").write_text(json.dumps(leaders_doc, separators=(",", ":")), encoding="utf-8")
        for r in rows:
            sym = r["symbol"]
            cur_rec = (latest_doc.get("symbols") or {}).get(sym) or {}
            nearest_oc, chains_by_exp, exp_meta = _compact_option_chain(cur_rec, str(asof_date))
            sym_payload = {
                "schema_v": 2,
                "symbol": sym,
                "asof_date": asof_date,
                "source": OI_SOURCE_LABEL,
                "state": state,
                "model_assumptions": om.MODEL_ASSUMPTIONS,
                "metrics": r,
                "expiries": exp_meta,
                "option_chain": nearest_oc,
                "option_chains_by_expiry": chains_by_exp,
                "oi_history": hist_by_sym.get(sym, []),
                "oi_walls_history": walls_by_sym.get(sym, [])[-10:],
            }
            (sym_dir / f"{sym}.json").write_text(json.dumps(sym_payload, separators=(",", ":")), encoding="utf-8")

    if owner_dir is not None:
        _write_full_tree(Path(owner_dir))

    if public_enabled:
        _write_full_tree(out_public)
    else:
        (out_public / "summary.json").write_text(json.dumps(stub_doc, separators=(",", ":")), encoding="utf-8")
        (out_public / "leaders.json").write_text(json.dumps(stub_doc, separators=(",", ":")), encoding="utf-8")

    return {"published": True, "public_oi_enabled": bool(public_enabled), "rows": len(rows)}


def format_oi_telegram_digest(summary_doc: Dict[str, Any], leaders_doc: Optional[Dict[str, Any]] = None) -> str:
    """Format a compact EOD F&O OI digest for private Telegram delivery."""
    asof = summary_doc.get("asof_date") or "-"
    state = summary_doc.get("state") or "FINAL"
    cnts = summary_doc.get("counts_by_buildup") or {}
    rows = [r for r in (summary_doc.get("rows") or []) if r.get("liquid")]

    top_lb = sorted(
        [r for r in rows if r.get("buildup_code") == "long_buildup" and r.get("fut_oi_chg_pct") is not None],
        key=lambda r: float(r["fut_oi_chg_pct"]),
        reverse=True,
    )[:5]
    top_sb = sorted(
        [r for r in rows if r.get("buildup_code") == "short_buildup" and r.get("fut_oi_chg_pct") is not None],
        key=lambda r: float(r["fut_oi_chg_pct"]),
        reverse=True,
    )[:5]
    gainers = ((leaders_doc or {}).get("oi_gainers") or [])[:5]
    ban_syms = summary_doc.get("ban_symbols") or []

    def _fmt_list(items: List[Dict[str, Any]]) -> str:
        if not items:
            return "  (none)"
        return "\n".join(
            f"  • {r['symbol']}: Price {float(r.get('price_chg_pct') or 0.0):+.2f}% | OI {float(r.get('fut_oi_chg_pct') or 0.0):+.2f}%"
            for r in items
        )

    lines = [
        f"📊 EOD F&O Open Interest Digest · {asof} [{state}]",
        (
            f"Breadth: LB {cnts.get('long_buildup', 0)} · SC {cnts.get('short_covering', 0)} "
            f"· SB {cnts.get('short_buildup', 0)} · LU {cnts.get('long_unwinding', 0)}"
        ),
        "",
        "🟢 Top Long Buildup:",
        _fmt_list(top_lb),
        "",
        "🔴 Top Short Buildup:",
        _fmt_list(top_sb),
        "",
        "📈 Top OI Gainers:",
        _fmt_list(gainers),
    ]
    if ban_syms:
        lines += ["", f"🚫 F&O Ban: {', '.join(ban_syms[:12])}"]
    lines += ["", "Source: NSE Archives (UDiFF EOD) · Educational only, not investment advice."]
    return "\n".join(lines)


def send_oi_private_digest(
    base_dir: Path,
    summary_doc: Dict[str, Any],
    leaders_doc: Optional[Dict[str, Any]] = None,
    post_fn: Optional[Any] = None,
) -> bool:
    """Send EOD OI digest strictly to TELEGRAM_ADMIN_CHAT_ID (never to public TELEGRAM_CHAT_ID)."""
    import telegram_status as ts

    if not summary_doc or not summary_doc.get("rows"):
        return False
    text = format_oi_telegram_digest(summary_doc, leaders_doc)
    status_path = Path(base_dir) / "docs" / "data" / "telegram_status.json"
    kwargs: Dict[str, Any] = {"private_only": True}
    if post_fn is not None:
        kwargs["post_fn"] = post_fn
    return ts.send_telegram_with_status(
        text=text,
        kind="oi_digest",
        status_path=status_path,
        **kwargs,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="TradeMatrix EOD F&O Open Interest ingestion & export")
    parser.add_argument("--base-dir", type=Path, default=Path("."), help="Workspace root directory")
    parser.add_argument("--backfill-days", type=int, default=0, help="Backfill N recent trading days")
    parser.add_argument("--rolling-days", type=int, default=DEFAULT_ROLLING_DAYS, help="Rolling history window")
    parser.add_argument("--public-oi", action="store_true", help="Publish derived OI JSONs to docs/data/oi/ (default OFF)")
    parser.add_argument("--owner-dir", type=Path, default=None, help="Optional owner-only output directory")
    parser.add_argument("--send-digest", action="store_true", help="Send EOD OI digest to private TELEGRAM_ADMIN_CHAT_ID only")
    args = parser.parse_args()

    hols = load_nse_holidays(args.base_dir / "nse_holidays.json")
    exp_dt = latest_expected_trading_date(holidays=hols)
    target_dates = recent_trading_dates(exp_dt, args.backfill_days, holidays=hols) if args.backfill_days > 0 else [exp_dt]
    health = update_oi_store(args.base_dir, dates=target_dates, rolling_days=args.rolling_days)
    pub = publish_oi_json_files(
        args.base_dir,
        health=health,
        public_enabled=bool(args.public_oi),
        owner_dir=args.owner_dir,
    )
    if args.send_digest and health.get("state") == "FINAL" and pub.get("rows", 0) > 0:
        oi_dir = Path(args.owner_dir) if args.owner_dir else (args.base_dir / "docs" / "data" / "oi")
        sum_p = oi_dir / "summary.json"
        ldr_p = oi_dir / "leaders.json"
        if sum_p.exists():
            sum_doc = json.loads(sum_p.read_text(encoding="utf-8"))
            ldr_doc = json.loads(ldr_p.read_text(encoding="utf-8")) if ldr_p.exists() else None
            sent = send_oi_private_digest(args.base_dir, sum_doc, ldr_doc)
            print(f"OI Private Digest sent={sent}")
    print(
        f"OI Health: state={health['state']}, latest={health['latest_date']}, "
        f"expected={health['expected_date']}, history_days={health['history_days']}, "
        f"symbols={health['symbols_count']}, public_oi={pub['public_oi_enabled']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
