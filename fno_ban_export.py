"""
Fetch NSE daily F&O Securities in Ban Period (fo_secban.csv) safely.

Outputs ``docs/data/fno_ban.json`` with:
  {
    "updated_at_ist": "...",
    "source": "nsearchives.nseindia.com/content/fo/fo_secban.csv",
    "date": "YYYY-MM-DD",
    "symbols": ["SYMBOL1", ...]
  }

Fails gracefully if NSE blocks or times out (keeps previous file intact).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parent
DEFAULT_OUT_PATH = ROOT / "docs" / "data" / "fno_ban.json"
BAN_URL = "https://nsearchives.nseindia.com/content/fo/fo_secban.csv"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def parse_fo_secban_csv(text: str) -> List[str]:
    """Parse NSE fo_secban.csv text into sorted uppercase ticker symbols."""
    syms: List[str] = []
    seen = set()
    for line in (text or "").splitlines():
        raw = line.strip()
        if not raw or "securities in ban" in raw.lower():
            continue
        parts = [p.strip().upper() for p in raw.split(",") if p.strip()]
        cand = parts[-1] if len(parts) >= 2 else parts[0]
        if cand in ("NIL", "NONE", "SYMBOL", "SR.NO", "SR. NO."):
            continue
        if re.fullmatch(r"[A-Z0-9&_-]{1,20}", cand) and cand not in seen:
            seen.add(cand)
            syms.append(cand)
    return sorted(syms)


def fetch_fno_ban_symbols(url: str = BAN_URL, timeout: int = 12) -> List[str]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "text/csv,text/plain,*/*",
            "Referer": "https://www.nseindia.com/",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        text = resp.read().decode("utf-8", errors="replace")
    return parse_fo_secban_csv(text)


def load_fno_ban_set(path: Path = DEFAULT_OUT_PATH) -> set[str]:
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return {str(s).upper() for s in (data.get("symbols") or []) if s}
    except Exception:
        return set()


def export_fno_ban(out_path: Path = DEFAULT_OUT_PATH) -> Dict[str, Any]:
    now_ist = dt.datetime.now(IST)
    try:
        syms = fetch_fno_ban_symbols()
        status = "ok"
    except Exception as exc:
        if out_path.exists():
            return json.loads(out_path.read_text(encoding="utf-8"))
        syms = []
        status = f"unavailable: {exc}"
    payload = {
        "updated_at_ist": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "date": now_ist.date().isoformat(),
        "source": BAN_URL,
        "status": status,
        "count": len(syms),
        "symbols": syms,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch NSE daily F&O ban list.")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    args = parser.parse_args()
    res = export_fno_ban(args.out)
    print(f"F&O Ban list: status={res.get('status')} count={res.get('count', 0)} symbols={res.get('symbols', [])}")


if __name__ == "__main__":
    main()
