"""Stage 7: Daily Telegram summary poster with holiday, freshness, failure & dedupe guards.

Reads built static JSONs (never fetches live data, never stores secrets):
- docs/data/summary.json (new breakouts, scan_status, generated_iso, daily_summary_date)
- docs/data/ipo_lists.json (IPOs that moved into or entered Ready today)
- docs/data/news_filings.json (recent Negative NSE corporate filings)
- nse_holidays.json (weekend / NSE holiday skip)

Usage:
  python daily_summary_telegram.py --preview
  python daily_summary_telegram.py --send
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
import json
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_CONFIG_PATH = Path("daily_summary_config.json")


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "site_url": "https://trade-matrix.pages.dev/",
        "disclaimer": "Education only, not investment advice, not SEBI-registered.",
        "max_age_hours": 30,
        "max_items_per_section": 8,
        "breakout_timeframes": ["1d", "1w"],
        "negative_filings_lookback_days": 3,
        "telegram_kind": "close_wrap",
        "state_path": "docs/data/daily_summary_state.json",
        "telegram_status_path": "docs/data/telegram_status.json",
        "summary_path": "docs/data/summary.json",
        "ipo_lists_path": "docs/data/ipo_lists.json",
        "news_filings_path": "docs/data/news_filings.json",
        "events_path": "docs/data/events.json",
        "holidays_path": "nse_holidays.json",
    }
    p = Path(path)
    if p.exists():
        try:
            loaded = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    p = Path(path)
    if not p.exists():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def load_holidays(path: Path) -> set[str]:
    data = _read_json(path)
    if not data:
        return set()
    out: set[str] = set()
    for val in data.values():
        if isinstance(val, list):
            for item in val:
                if isinstance(item, str) and len(item) >= 10:
                    out.add(item[:10])
    return out


def parse_iso_dt(raw: Optional[str]) -> Optional[dt.datetime]:
    if not raw:
        return None
    s = str(raw).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=IST)
    return parsed.astimezone(IST)


def _safe_date(raw: Optional[str]) -> Optional[dt.date]:
    if not raw:
        return None
    s = str(raw).strip()[:10]
    try:
        return dt.date.fromisoformat(s)
    except ValueError:
        return None


def is_holiday_or_weekend(ymd: str, holidays: set[str]) -> Tuple[bool, str]:
    d = _safe_date(ymd)
    if d is None:
        return False, ""
    if d.weekday() >= 5:
        return True, f"weekend ({d.strftime('%A')})"
    if ymd in holidays:
        return True, f"NSE holiday ({ymd})"
    return False, ""


def extract_new_breakouts(
    summary: Optional[Dict[str, Any]],
    timeframes: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Return new/triggered breakouts sorted by timeframe priority and % change desc."""
    if not summary:
        return []
    tfs = timeframes or ["1d", "1w"]
    results = summary.get("results") or {}
    out: List[Dict[str, Any]] = []
    seen: set[Tuple[str, str]] = set()
    for tf in tfs:
        bucket = results.get(tf) or {}
        items = bucket.get("breakouts") or []
        for row in items:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").upper().strip()
            if not sym:
                continue
            status = str(row.get("status") or "").lower()
            if status not in ("triggered_today", "triggered", "confirmed") and not (
                tf == "1d" and row.get("confirmed")
            ):
                continue
            key = (sym, tf)
            if key in seen:
                continue
            seen.add(key)
            out.append(
                {
                    "symbol": sym,
                    "timeframe": tf.upper(),
                    "close": row.get("close"),
                    "pct_change": row.get("pct_change"),
                    "rvol_ratio": row.get("rvol_ratio"),
                    "is_tight_coil": bool(row.get("is_tight_coil")),
                }
            )
    out.sort(key=lambda r: (0 if r["timeframe"] == "1D" else 1, -(float(r.get("pct_change") or 0.0)), r["symbol"]))
    return out


def extract_ipos_moved_to_ready(ipo_lists: Optional[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], bool]:
    """Return (items_moved_into_ready, is_first_day).

    Includes both `changes.moved` (where `to == 'ready'`) and `changes.added` (where `to == 'ready'`).
    """
    if not ipo_lists:
        return [], False
    changes = ipo_lists.get("changes") or {}
    if not isinstance(changes, dict):
        return [], False
    is_first_day = bool(changes.get("is_first_day"))
    if changes.get("skipped_holiday") or is_first_day:
        return [], is_first_day

    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for bucket_name in ("moved", "added"):
        for item in changes.get(bucket_name) or []:
            if not isinstance(item, dict):
                continue
            sym = str(item.get("symbol") or "").upper().strip()
            to_list = str(item.get("to") or item.get("list") or "").lower()
            from_list = str(item.get("from") or "").lower()
            if not sym or to_list != "ready" or sym in seen:
                continue
            if bucket_name == "moved" and from_list == "ready":
                continue
            seen.add(sym)
            out.append(
                {
                    "symbol": sym,
                    "from": from_list or "new",
                    "close": item.get("close"),
                    "change_type": bucket_name,
                }
            )
    out.sort(key=lambda r: r["symbol"])
    return out, False


def extract_negative_filings(
    news_filings: Optional[Dict[str, Any]],
    ref_date_ymd: Optional[str] = None,
    lookback_days: int = 3,
) -> List[Dict[str, Any]]:
    """Collect deduplicated Negative filings across IPOs, Swing, and Weekly tabs."""
    if not news_filings:
        return []
    tabs = news_filings.get("tabs") or {}
    if not isinstance(tabs, dict):
        return []

    ref_date = _safe_date(ref_date_ymd) if ref_date_ymd else None
    cutoff = (ref_date - dt.timedelta(days=max(0, lookback_days - 1))) if ref_date else None

    seen: set[Tuple[str, str, str]] = set()
    out: List[Dict[str, Any]] = []
    for tab_key in ("ipos", "swing", "weekly"):
        for item in tabs.get(tab_key) or []:
            if not isinstance(item, dict):
                continue
            if str(item.get("sentiment") or "").lower() != "negative":
                continue
            sym = str(item.get("symbol") or "").upper().strip()
            subj = str(item.get("subject") or "").strip()
            an_dt = str(item.get("an_dt") or "").strip()
            f_date = _safe_date(an_dt)
            if cutoff and f_date and f_date < cutoff:
                continue
            key = (sym, subj.lower(), an_dt[:10])
            if not sym or key in seen:
                continue
            seen.add(key)
            short_date = f_date.strftime("%d %b") if f_date else ""
            out.append(
                {
                    "symbol": sym,
                    "subject": subj,
                    "matched_keyword": str(item.get("matched_keyword") or "").strip(),
                    "an_dt": an_dt,
                    "date_label": short_date,
                    "url": item.get("url"),
                    "tab": tab_key,
                }
            )
    out.sort(key=lambda r: (r.get("an_dt") or "", r["symbol"]), reverse=True)
    return out


def _load_state(state_path: Path) -> Dict[str, Any]:
    data = _read_json(state_path)
    if not data:
        return {"last_sent_date": None, "sent_dates": [], "sent_hashes": []}
    return {
        "last_sent_date": data.get("last_sent_date"),
        "sent_dates": [str(x) for x in (data.get("sent_dates") or [])],
        "sent_hashes": [str(x) for x in (data.get("sent_hashes") or [])],
    }


def _save_state(state_path: Path, state: Dict[str, Any], trading_date: str, msg_hash: str, now_ist: dt.datetime) -> None:
    sent_dates = sorted(set(state.get("sent_dates") or []) | {trading_date})[-120:]
    sent_hashes = (list(state.get("sent_hashes") or []) + [msg_hash])[-120:]
    payload = {
        "last_sent_date": trading_date,
        "last_sent_at_ist": now_ist.astimezone(IST).strftime("%Y-%m-%d %H:%M IST"),
        "last_hash": msg_hash,
        "sent_dates": sent_dates,
        "sent_hashes": sent_hashes,
    }
    p = Path(state_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def _truncate_text(text: str, limit: int = 64) -> str:
    clean = " ".join(str(text or "").split())
    if len(clean) <= limit:
        return clean
    return clean[: limit - 1].rstrip() + "…"


def extract_fno_upcoming_events(
    events_data: Optional[Dict[str, Any]],
    max_days: int = 7,
) -> List[Dict[str, Any]]:
    """Return F&O results/events happening today or within the next ``max_days`` days."""
    if not events_data or not isinstance(events_data.get("groups"), list):
        return []
    out: List[Dict[str, Any]] = []
    seen: set[Tuple[str, str, str]] = set()
    for g in events_data["groups"]:
        g_date = str(g.get("date") or "")
        for ev in (g.get("events") or []):
            if not isinstance(ev, dict) or not ev.get("is_fno"):
                continue
            da = ev.get("days_away") if ev.get("days_away") is not None else ev.get("days_left")
            try:
                da_int = int(da)
            except (TypeError, ValueError):
                continue
            if not (0 <= da_int <= max_days):
                continue
            sym = str(ev.get("symbol") or "").upper().strip()
            ev_type = str(ev.get("type") or "results").strip().lower()
            key = (g_date, sym, ev_type)
            if not sym or key in seen:
                continue
            seen.add(key)
            out.append({
                "symbol": sym,
                "type": ev_type,
                "date": g_date,
                "days_away": da_int,
            })
    out.sort(key=lambda r: (r["days_away"], r["symbol"]))
    return out


def format_breakouts_message(
    trading_date: str,
    breakouts: List[Dict[str, Any]],
    cfg: Dict[str, Any],
) -> Optional[str]:
    """Build a dedicated standalone HTML Telegram message for Breakout Alerts."""
    if not breakouts:
        return None
    max_n = max(1, int(cfg.get("max_items_per_section", 8)))
    site_url = str(cfg.get("site_url") or "https://trade-matrix.pages.dev/").strip()
    disclaimer = str(cfg.get("disclaimer") or "Education only, not investment advice, not SEBI-registered.").strip()
    d = _safe_date(trading_date)
    date_label = d.strftime("%d %b %Y") if d else trading_date

    div = "━━━━━━━━━━━━━━━━"
    lines: List[str] = [
        "🚀 <b>TradeMatrix · Breakout Alerts</b>",
        f"📅 <i>{html.escape(date_label)} · {len(breakouts)} triggered</i>",
        div,
        "",
    ]
    for r in breakouts[:max_n]:
        sym = html.escape(r["symbol"])
        parts = [r["timeframe"]]
        if r.get("close") is not None:
            parts.append(f"₹{float(r['close']):.2f}")
        if r.get("pct_change") is not None:
            pct = float(r["pct_change"])
            parts.append(f"{pct:+.1f}%")
        if r.get("rvol_ratio") is not None:
            parts.append(f"{float(r['rvol_ratio']):.1f}x vol")
        if r.get("is_tight_coil"):
            parts.append("🎯 coil")
        lines.append(f"  • <b>{sym}</b> — {html.escape(' · '.join(parts))}")
    extra = len(breakouts) - max_n
    if extra > 0:
        lines.append(f"  <i>➕ {extra} more on TradeMatrix</i>")

    lines.append(f"\n{div}")
    lines.append(f'🌐 <a href="{html.escape(site_url, quote=True)}"><b>Open Scanner →</b></a>')
    lines.append(f"⚠️ <i>{html.escape(disclaimer)}</i>")
    return "\n".join(lines)


def format_daily_summary_message(
    trading_date: str,
    breakouts: List[Dict[str, Any]],
    moved_ready: List[Dict[str, Any]],
    ready_is_first_day: bool,
    neg_filings: List[Dict[str, Any]],
    cfg: Dict[str, Any],
    fno_events: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Build one short HTML-safe Telegram daily wrap (breakouts sent separately)."""
    max_n = max(1, int(cfg.get("max_items_per_section", 8)))
    site_url = str(cfg.get("site_url") or "https://trade-matrix.pages.dev/").strip()
    disclaimer = str(cfg.get("disclaimer") or "Education only, not investment advice, not SEBI-registered.").strip()

    d = _safe_date(trading_date)
    date_label = d.strftime("%d %b %Y") if d else trading_date

    div = "━━━━━━━━━━━━━━━━"
    lines: List[str] = [
        "📊 <b>TradeMatrix · Daily Market Wrap</b>",
        f"📅 <i>{html.escape(date_label)}</i>",
        div,
    ]
    if breakouts:
        lines.append(f"\n🚀 <b>New Breakouts:</b> {len(breakouts)} <i>(sent in separate alert)</i>")

    # 2. IPOs that moved into Ready
    lines.append(f"\n🟢 <b>IPOs Moved to Ready ({len(moved_ready)})</b>")
    if ready_is_first_day:
        lines.append("  • <i>First-day baseline saved (changes start next session).</i>")
    elif moved_ready:
        for r in moved_ready[:max_n]:
            sym = html.escape(r["symbol"])
            close_s = f"₹{float(r['close']):.2f}" if r.get("close") is not None else "—"
            frm = str(r.get("from") or "new").title()
            lines.append(f"  • <b>{sym}</b> — {html.escape(f'{frm} → Ready · {close_s}')}")
        extra = len(moved_ready) - max_n
        if extra > 0:
            lines.append(f"  <i>➕ {extra} more on TradeMatrix</i>")
    else:
        lines.append("  • <i>None moved into Ready today.</i>")

    # 3. Negative filings
    lines.append(f"\n🔴 <b>Negative Filings ({len(neg_filings)})</b>")
    if neg_filings:
        for r in neg_filings[:max_n]:
            sym = html.escape(r["symbol"])
            raw_subj = _truncate_text(r.get("subject") or "Filing", 64)
            kw = str(r.get("matched_keyword") or "").strip()
            if kw and kw.lower() not in raw_subj.lower():
                raw_subj = f"{raw_subj} [{kw}]"
            subj = html.escape(raw_subj)
            dl = f" ({html.escape(r['date_label'])})" if r.get("date_label") else ""
            lines.append(f"  • <b>{sym}</b>{dl}: {subj}")
        extra = len(neg_filings) - max_n
        if extra > 0:
            lines.append(f"  <i>➕ {extra} more on TradeMatrix</i>")
    else:
        lines.append("  • <i>None in the recent window.</i>")

    # 3b. F&O Results & Events reminder (option trading / IV-crush watch)
    fno_list = fno_events or []
    lines.append(f"\n⚡ <b>F&amp;O Events · Next 7 Days ({len(fno_list)})</b>")
    if fno_list:
        for ev in fno_list[:max_n]:
            sym = html.escape(ev["symbol"])
            da = int(ev.get("days_away", 0))
            when = "🔥 TODAY" if da == 0 else ("⏰ Tomorrow" if da == 1 else f"📅 in {da}d")
            kind = "Results" if ev.get("type") == "results" else "Lock-in"
            lines.append(f"  • <b>{sym}</b> — {html.escape(kind)} · {when}")
        extra = len(fno_list) - max_n
        if extra > 0:
            lines.append(f"  <i>➕ {extra} more on Events calendar</i>")
    else:
        lines.append("  • <i>None announced in the next 7 days.</i>")

    # 4. Site link & mandatory notice
    lines.append(f"\n{div}")
    lines.append(f'🌐 <a href="{html.escape(site_url, quote=True)}"><b>Open TradeMatrix →</b></a>')
    lines.append(f"⚠️ <i>{html.escape(disclaimer)}</i>")
    return "\n".join(lines)


def evaluate_and_build(
    cfg: Optional[Dict[str, Any]] = None,
    summary_path: Optional[Path] = None,
    ipo_lists_path: Optional[Path] = None,
    news_filings_path: Optional[Path] = None,
    events_path: Optional[Path] = None,
    holidays_path: Optional[Path] = None,
    state_path: Optional[Path] = None,
    now_ist: Optional[dt.datetime] = None,
) -> Dict[str, Any]:
    """Evaluate all skip guards and build the summary payload without sending."""
    c = dict(cfg or load_config())
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)

    s_path = Path(summary_path or c["summary_path"])
    i_path = Path(ipo_lists_path or c["ipo_lists_path"])
    n_path = Path(news_filings_path or c["news_filings_path"])
    e_path = Path(events_path or c.get("events_path") or "docs/data/events.json")
    h_path = Path(holidays_path or c["holidays_path"])
    st_path = Path(state_path or c["state_path"])

    summary = _read_json(s_path)
    ipo_lists = _read_json(i_path)
    news_filings = _read_json(n_path)
    events_data = _read_json(e_path)
    holidays = load_holidays(h_path)
    state = _load_state(st_path)

    reasons: List[str] = []

    if summary is None:
        reasons.append("missing_or_invalid_summary")
        trading_date = now.strftime("%Y-%m-%d")
        gen_dt = None
    else:
        trading_date = str(summary.get("daily_summary_date") or "").strip()[:10]
        if not trading_date:
            gen_dt_tmp = parse_iso_dt(summary.get("generated_iso") or summary.get("generated_at_utc"))
            trading_date = gen_dt_tmp.strftime("%Y-%m-%d") if gen_dt_tmp else now.strftime("%Y-%m-%d")

        scan_status = str(summary.get("scan_status") or "").strip().lower()
        if scan_status == "failed":
            reasons.append("failed_build")

        gen_dt = parse_iso_dt(summary.get("generated_iso") or summary.get("generated_at_utc"))
        max_age_h = float(c.get("max_age_hours", 30))
        if gen_dt is None:
            reasons.append("stale_build_missing_timestamp")
        else:
            age_hours = (now - gen_dt).total_seconds() / 3600.0
            if age_hours > max_age_h:
                reasons.append(f"stale_build ({age_hours:.1f}h > {max_age_h:.0f}h)")

        if summary.get("is_holiday") is True:
            reasons.append("summary_marked_holiday")

    # Holiday check on both today (wall-clock IST) and trading_date
    today_ymd = now.strftime("%Y-%m-%d")
    hol_today, hol_today_reason = is_holiday_or_weekend(today_ymd, holidays)
    if hol_today:
        reasons.append(f"today_is_{hol_today_reason}")
    if trading_date != today_ymd:
        hol_td, hol_td_reason = is_holiday_or_weekend(trading_date, holidays)
        if hol_td:
            reasons.append(f"data_date_is_{hol_td_reason}")

    # Data extraction (always computed so --preview shows exact message format)
    breakouts = extract_new_breakouts(summary, timeframes=list(c.get("breakout_timeframes") or ["1d", "1w"]))
    moved_ready, ready_is_first_day = extract_ipos_moved_to_ready(ipo_lists)
    neg_ref = trading_date if summary else today_ymd
    neg_filings = extract_negative_filings(
        news_filings,
        ref_date_ymd=neg_ref,
        lookback_days=int(c.get("negative_filings_lookback_days", 3)),
    )

    fno_events = extract_fno_upcoming_events(events_data, max_days=7)

    breakouts_msg = format_breakouts_message(
        trading_date=trading_date,
        breakouts=breakouts,
        cfg=c,
    )
    msg = format_daily_summary_message(
        trading_date=trading_date,
        breakouts=breakouts,
        moved_ready=moved_ready,
        ready_is_first_day=ready_is_first_day,
        neg_filings=neg_filings,
        cfg=c,
        fno_events=fno_events,
    )
    msg_hash = hashlib.sha256(f"{trading_date}|{breakouts_msg or ''}|{msg}".encode("utf-8")).hexdigest()[:16]

    if trading_date in set(state.get("sent_dates") or []):
        reasons.append(f"duplicate_date ({trading_date})")
    elif msg_hash in set(state.get("sent_hashes") or []):
        reasons.append("duplicate_message_hash")

    return {
        "eligible": len(reasons) == 0,
        "skip_reasons": reasons,
        "trading_date": trading_date,
        "generated_at_ist": gen_dt.strftime("%Y-%m-%d %H:%M IST") if gen_dt else None,
        "counts": {
            "new_breakouts": len(breakouts),
            "ipos_moved_ready": len(moved_ready),
            "negative_filings": len(neg_filings),
        },
        "msg_hash": msg_hash,
        "breakouts_message": breakouts_msg,
        "message": msg,
        "state_path": str(st_path),
    }


def post_daily_summary(
    cfg: Optional[Dict[str, Any]] = None,
    summary_path: Optional[Path] = None,
    ipo_lists_path: Optional[Path] = None,
    news_filings_path: Optional[Path] = None,
    events_path: Optional[Path] = None,
    holidays_path: Optional[Path] = None,
    state_path: Optional[Path] = None,
    status_path: Optional[Path] = None,
    now_ist: Optional[dt.datetime] = None,
    preview: bool = False,
    force: bool = False,
    send_fn: Optional[Callable[[str], bool]] = None,
) -> Dict[str, Any]:
    """Run eligibility checks; preview without sending or post once with dedupe."""
    c = dict(cfg or load_config())
    now = (now_ist or dt.datetime.now(IST)).astimezone(IST)
    st_path = Path(state_path or c["state_path"])
    tg_status_path = Path(status_path or c["telegram_status_path"])

    result = evaluate_and_build(
        cfg=c,
        summary_path=summary_path,
        ipo_lists_path=ipo_lists_path,
        news_filings_path=news_filings_path,
        holidays_path=holidays_path,
        state_path=st_path,
        now_ist=now,
    )

    if preview:
        result["sent"] = False
        result["mode"] = "preview"
        return result

    if not result["eligible"] and not force:
        result["sent"] = False
        result["mode"] = "skipped"
        return result

    breakouts_msg = result.get("breakouts_message")
    msg = result["message"]
    if send_fn is None:
        from telegram_status import send_telegram_with_status

        ok_bo = True
        if breakouts_msg:
            ok_bo = bool(
                send_telegram_with_status(
                    breakouts_msg,
                    kind="breakouts",
                    status_path=tg_status_path,
                    parse_mode="HTML",
                )
            )
        ok_wrap = bool(
            send_telegram_with_status(
                msg,
                kind=str(c.get("telegram_kind") or "close_wrap"),
                status_path=tg_status_path,
                parse_mode="HTML",
            )
        )
        ok = ok_bo and ok_wrap
    else:
        ok_bo = bool(send_fn(breakouts_msg)) if breakouts_msg else True
        ok_wrap = bool(send_fn(msg))
        ok = ok_bo and ok_wrap

    if ok:
        state = _load_state(st_path)
        _save_state(st_path, state, result["trading_date"], result["msg_hash"], now)

    result["sent"] = ok
    result["mode"] = "sent" if ok else "send_failed"
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Post or preview the TradeMatrix daily Telegram summary.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--preview", action="store_true", help="Print formatted summary and guard check without sending.")
    parser.add_argument("--send", action="store_true", help="Post summary to Telegram if all guards pass.")
    parser.add_argument("--force", action="store_true", help="Bypass skip guards when sending (manual debug only).")
    parser.add_argument("--summary", type=Path, default=None)
    parser.add_argument("--ipo-lists", type=Path, default=None)
    parser.add_argument("--news-filings", type=Path, default=None)
    parser.add_argument("--holidays", type=Path, default=None)
    parser.add_argument("--state", type=Path, default=None)
    args = parser.parse_args()

    cfg = load_config(args.config)
    do_preview = args.preview or not args.send
    res = post_daily_summary(
        cfg=cfg,
        summary_path=args.summary,
        ipo_lists_path=args.ipo_lists,
        news_filings_path=args.news_filings,
        holidays_path=args.holidays,
        state_path=args.state,
        preview=do_preview,
        force=args.force,
    )

    verdict = "ELIGIBLE (would send)" if res["eligible"] else f"SKIPPED ({', '.join(res['skip_reasons'])})"
    print(f"Daily Summary [{res['mode'].upper()}] | date={res['trading_date']} | {verdict}")
    print(
        f"Counts: breakouts={res['counts']['new_breakouts']} | "
        f"ipo_ready={res['counts']['ipos_moved_ready']} | "
        f"negative_filings={res['counts']['negative_filings']} | "
        f"sent={res['sent']}"
    )
    if res.get("breakouts_message"):
        print("-" * 60)
        print("[MESSAGE 1: BREAKOUT ALERTS]")
        print(res["breakouts_message"])
    print("-" * 60)
    print("[MESSAGE 2: DAILY MARKET WRAP]")
    print(res["message"])
    print("-" * 60)


if __name__ == "__main__":
    main()
