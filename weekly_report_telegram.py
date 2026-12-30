"""
Weekly Performance Report (Telegram) for TradeMatrix setups:
  - Bullish F&O (CE Setups)
  - Bearish F&O (PE Setups)
  - IPO Base Setups

Designed to run automatically on Fridays after market close (or anytime with --force).
Deduplicated once per ISO calendar week via ``docs/data/weekly_report_state.json``.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "docs" / "data"
DEFAULT_STATE_PATH = DATA_DIR / "weekly_report_state.json"
DEFAULT_TELEGRAM_STATUS_PATH = DATA_DIR / "telegram_status.json"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def _load_json(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _summarize_signals(signals: List[Dict[str, Any]], cutoff: dt.date, date_keys: tuple[str, ...]) -> Dict[str, Any]:
    recent: List[Dict[str, Any]] = []
    for s in signals:
        d_str = ""
        for k in date_keys:
            if s.get(k):
                d_str = str(s[k])[:10]
                break
        if not d_str:
            continue
        try:
            sd = dt.date.fromisoformat(d_str)
        except ValueError:
            continue
        if sd >= cutoff:
            recent.append(s)
    wins = sum(1 for s in recent if s.get("outcome") == "Target Hit")
    stops = sum(1 for s in recent if s.get("outcome") in ("Stop", "Failed"))
    t_stops = sum(1 for s in recent if s.get("outcome") in ("Time Stop", "Open/Time Exit"))
    closed = [s for s in recent if s.get("r_multiple") is not None]
    wr = round(wins / len(closed) * 100.0, 1) if closed else None
    avg_r = round(sum(float(s["r_multiple"]) for s in closed) / len(closed), 2) if closed else None
    return {
        "total": len(recent),
        "closed": len(closed),
        "wins": wins,
        "stops": stops,
        "time_stops": t_stops,
        "win_rate_pct": wr,
        "avg_r": avg_r,
    }


def build_weekly_report(
    data_dir: Path = DATA_DIR,
    ref_date: Optional[dt.date] = None,
    days: int = 7,
) -> Dict[str, Any]:
    today = ref_date or dt.datetime.now(IST).date()
    cutoff = today - dt.timedelta(days=days - 1)
    ce_data = _load_json(data_dir / "bullish_fno.json")
    pe_data = _load_json(data_dir / "bearish_fno.json")
    ipo_data = _load_json(data_dir / "ipo_base_summary.json")

    stats = {
        "ce": _summarize_signals(ce_data.get("backtest_signals") or [], cutoff, ("date", "exit_date")),
        "pe": _summarize_signals(pe_data.get("backtest_signals") or [], cutoff, ("date", "exit_date")),
        "ipo": _summarize_signals(ipo_data.get("backtest_signals") or [], cutoff, ("breakout_date", "exit_date")),
    }
    return {
        "week_key": f"{today.isocalendar().year}-W{today.isocalendar().week:02d}",
        "from_date": cutoff.isoformat(),
        "to_date": today.isoformat(),
        "stats": stats,
    }


def format_weekly_report_message(report: Dict[str, Any]) -> str:
    div = "━━━━━━━━━━━━━━━━"
    lines = [
        "📊 <b>TradeMatrix Weekly Report</b>",
        f"📅 <i>{html.escape(report['from_date'])} → {html.escape(report['to_date'])} ({html.escape(report['week_key'])})</i>",
        div,
    ]
    labels = [
        ("ce", "🐂 Bullish F&O (CE)"),
        ("pe", "🐻 Bearish F&O (PE)"),
        ("ipo", "🚀 IPO Base"),
    ]
    total_wins, total_closed = 0, 0
    for key, title in labels:
        s = report["stats"].get(key) or {}
        total_wins += int(s.get("wins") or 0)
        total_closed += int(s.get("closed") or 0)
        wr_txt = f"{s['win_rate_pct']}%" if s.get("win_rate_pct") is not None else "—"
        ar_txt = f"{s['avg_r']:+.2f}R" if s.get("avg_r") is not None else "—"
        lines.append(
            f"\n<b>{title}</b>\n"
            f"   Signals: {s.get('total', 0)} · Closed: {s.get('closed', 0)} "
            f"(W {s.get('wins', 0)} / SL {s.get('stops', 0)} / TS {s.get('time_stops', 0)})\n"
            f"   Win Rate: <b>{wr_txt}</b> · Avg R: <b>{ar_txt}</b>"
        )
    overall_wr = f"{round(total_wins / total_closed * 100.0, 1)}%" if total_closed > 0 else "—"
    lines.append(f"\n{div}")
    lines.append(f"🏆 <b>Combined Win Rate:</b> {overall_wr} ({total_wins}/{total_closed} closed)")
    lines.append("⚠️ <i>Backtest-tracked spot levels · Educational only, not SEBI-registered.</i>")
    return "\n".join(lines)


def send_weekly_report(
    data_dir: Path = DATA_DIR,
    state_path: Path = DEFAULT_STATE_PATH,
    status_path: Path = DEFAULT_TELEGRAM_STATUS_PATH,
    force: bool = False,
    send_fn: Optional[Any] = None,
) -> Dict[str, Any]:
    now_ist = dt.datetime.now(IST)
    # Run automatically only on Fridays (weekday == 4) after 15:30 IST unless --force
    if not force:
        if now_ist.weekday() != 4 or (now_ist.hour * 60 + now_ist.minute) < (15 * 60 + 30):
            return {"sent": False, "reason": "not_friday_post_close"}

    report = build_weekly_report(data_dir=data_dir, ref_date=now_ist.date())
    week_key = report["week_key"]
    if not force and state_path.exists():
        try:
            prev = json.loads(state_path.read_text(encoding="utf-8"))
            if prev.get("last_week_key") == week_key:
                return {"sent": False, "reason": "already_sent_this_week", "week_key": week_key}
        except Exception:
            pass

    msg = format_weekly_report_message(report)
    if send_fn is None:
        from telegram_status import send_telegram_with_status
        ok = bool(send_telegram_with_status(msg, kind="weekly_report", status_path=status_path, parse_mode="HTML"))
    else:
        ok = bool(send_fn(msg))

    if ok:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(
            json.dumps({"last_week_key": week_key, "sent_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST")}, indent=2),
            encoding="utf-8",
        )
    return {"sent": ok, "week_key": week_key, "message": msg}


def main() -> None:
    parser = argparse.ArgumentParser(description="Send Friday weekly performance report to Telegram.")
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR)
    parser.add_argument("--state", type=Path, default=DEFAULT_STATE_PATH)
    parser.add_argument("--send", action="store_true")
    parser.add_argument("--force", action="store_true", help="Send regardless of day/time or dedupe.")
    args = parser.parse_args()
    if args.send:
        res = send_weekly_report(data_dir=args.data_dir, state_path=args.state, force=args.force)
        print(f"Weekly report: sent={res['sent']} reason={res.get('reason', 'ok')}")
    else:
        rep = build_weekly_report(data_dir=args.data_dir)
        print(format_weekly_report_message(rep))


if __name__ == "__main__":
    main()
