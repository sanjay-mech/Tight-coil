"""Official NSE EOD Open Interest data downloader, cache, and schema validator.

Polite, rate-limited, cached access to NSE archive files:
  - UDiFF F&O Bhavcopy: BhavCopy_NSE_FO_0_0_0_{YYYYMMDD}_F_0000.csv.zip
  - MWPL / Combined OI: combineoi_{DDMMYYYY}.zip
  - F&O Ban list: fo_secban.csv
  - Index Close & India VIX: ind_close_all_{DDMMYYYY}.csv
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import logging
import time
import zipfile
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import requests

log = logging.getLogger("oi_provider")

NSE_ARCHIVE_HEADERS = {
    "User-Agent": "TradeMatrix-EOD-OI/1.0 (+https://trade-matrix.pages.dev/; educational)",
    "Accept": "*/*",
}

REQUIRED_UDIFF_COLS: Set[str] = {
    "TradDt",
    "FinInstrmTp",
    "TckrSymb",
    "XpryDt",
    "StrkPric",
    "OptnTp",
    "OpnPric",
    "HghPric",
    "LwPric",
    "ClsPric",
    "PrvsClsgPric",
    "UndrlygPric",
    "SttlmPric",
    "OpnIntrst",
    "ChngInOpnIntrst",
    "TtlTradgVol",
    "NewBrdLotQty",
}

REQUIRED_MWPL_COLS: Set[str] = {
    "NSE Symbol",
    "MWPL",
    "Open Interest",
    "Future Equivalent Open Interest",
}

REQUIRED_IND_CLOSE_COLS: Set[str] = {
    "Index Name",
    "Index Date",
    "Closing Index Value",
    "Change(%)",
}


def _fnum(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    s = str(val).strip().replace(",", "")
    if not s or s in ("-", "NA", "N/A", "nan", "None"):
        return default
    try:
        return float(s)
    except ValueError:
        return default


def _inum(val: Any, default: int = 0) -> int:
    return int(round(_fnum(val, float(default))))


def _norm_iso_date(raw: str) -> Optional[str]:
    s = str(raw or "").strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d-%b-%Y", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def validate_udiff_bhavcopy(
    csv_text: str,
    expected_date: Optional[str] = None,
) -> Tuple[bool, str, List[Dict[str, Any]]]:
    """Validate and parse UDiFF F&O Bhavcopy CSV text.

    Returns (ok, error_reason, parsed_rows).
    """
    lines = [ln for ln in csv_text.replace("\r", "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return False, "empty_or_header_only", []

    rdr = csv.DictReader(lines)
    hdrs = {str(h).strip() for h in (rdr.fieldnames or []) if h}
    missing = sorted(REQUIRED_UDIFF_COLS - hdrs)
    if missing:
        return False, f"missing_columns:{','.join(missing)}", []

    rows: List[Dict[str, Any]] = []
    seen_keys: Set[Tuple[str, str, str, str, str]] = set()
    for raw in rdr:
        row = {str(k).strip(): str(v).strip() for k, v in raw.items() if k is not None}
        inst = row.get("FinInstrmTp", "").upper()
        if inst not in ("STF", "IDF", "STO", "IDO"):
            continue
        sym = row.get("TckrSymb", "").upper()
        xpry = _norm_iso_date(row.get("XpryDt", ""))
        trad_dt = _norm_iso_date(row.get("TradDt", ""))
        if not sym or not xpry or not trad_dt:
            continue
        if expected_date and trad_dt != expected_date:
            return False, f"date_mismatch:expected={expected_date}:got={trad_dt}", []

        opt_tp = row.get("OptnTp", "").upper()
        strike_raw = row.get("StrkPric", "")
        strike = _fnum(strike_raw, 0.0) if inst in ("STO", "IDO") else 0.0
        key = (sym, inst, xpry, f"{strike:.4f}", opt_tp)
        if key in seen_keys:
            return False, f"duplicate_contract:{sym}:{inst}:{xpry}:{strike}:{opt_tp}", []
        seen_keys.add(key)

        rows.append({
            "trad_dt": trad_dt,
            "inst_type": inst,
            "symbol": sym,
            "expiry": xpry,
            "strike": round(strike, 4),
            "opt_type": opt_tp if inst in ("STO", "IDO") else "",
            "open": _fnum(row.get("OpnPric")),
            "high": _fnum(row.get("HghPric")),
            "low": _fnum(row.get("LwPric")),
            "close": _fnum(row.get("ClsPric")),
            "prev_close": _fnum(row.get("PrvsClsgPric")),
            "underlying": _fnum(row.get("UndrlygPric")),
            "settlement": _fnum(row.get("SttlmPric")),
            "oi": _inum(row.get("OpnIntrst")),
            "chg_oi": _inum(row.get("ChngInOpnIntrst")),
            "volume": _inum(row.get("TtlTradgVol")),
            "turnover": _fnum(row.get("TtlTrfVal")),
            "lot_size": max(1, _inum(row.get("NewBrdLotQty"), 1)),
        })

    if not rows:
        return False, "no_fno_contract_rows", []
    return True, "ok", rows


def validate_mwpl_csv(csv_text: str) -> Tuple[bool, str, Dict[str, Dict[str, Any]]]:
    """Validate and parse NSE MWPL combined OI CSV."""
    lines = [ln for ln in csv_text.replace("\r", "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return False, "empty_or_header_only", {}

    rdr = csv.DictReader(lines)
    hdrs = {str(h).strip() for h in (rdr.fieldnames or []) if h}
    missing = sorted(REQUIRED_MWPL_COLS - hdrs)
    if missing:
        return False, f"missing_columns:{','.join(missing)}", {}

    out: Dict[str, Dict[str, Any]] = {}
    for raw in rdr:
        row = {str(k).strip(): str(v).strip() for k, v in raw.items() if k is not None}
        sym = row.get("NSE Symbol", "").upper()
        if not sym:
            continue
        mwpl_val = _fnum(row.get("MWPL"))
        oi_val = _fnum(row.get("Open Interest"))
        fut_eq = _fnum(row.get("Future Equivalent Open Interest"))
        nxt_lim = _fnum(row.get("Limit for Next Day"))
        pct_used = round((oi_val / mwpl_val) * 100.0, 2) if mwpl_val > 0 else 0.0
        out[sym] = {
            "mwpl": int(round(mwpl_val)),
            "open_interest": int(round(oi_val)),
            "fut_eq_oi": int(round(fut_eq)),
            "next_day_limit": int(round(nxt_lim)),
            "mwpl_pct": pct_used,
        }
    return bool(out), ("ok" if out else "no_mwpl_rows"), out


def parse_secban_csv(csv_text: str) -> Tuple[Optional[str], Set[str]]:
    """Parse NSE fo_secban.csv returning (trade_date_iso, set_of_banned_symbols)."""
    lines = [ln.strip() for ln in csv_text.replace("\r", "").splitlines() if ln.strip()]
    if not lines:
        return None, set()
    import re as _re
    ban_date: Optional[str] = None
    hdr = lines[0]
    m_dt = _re.search(r"\b(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{4}|\d{4}-\d{2}-\d{2})\b", hdr)
    if m_dt:
        ban_date = _norm_iso_date(m_dt.group(1))
    syms: Set[str] = set()
    for ln in lines[1:]:
        parts = [p.strip().upper() for p in ln.split(",") if p.strip()]
        if not parts:
            continue
        cand = parts[-1] if len(parts) > 1 and parts[0].isdigit() else parts[0]
        if cand and cand.replace("&", "").replace("-", "").isalnum():
            syms.add(cand)
    return ban_date, syms


def validate_ind_close_csv(csv_text: str) -> Tuple[bool, str, Dict[str, Dict[str, Any]]]:
    """Validate and parse NSE ind_close_all CSV (Nifty 50, Bank Nifty, India VIX)."""
    lines = [ln for ln in csv_text.replace("\r", "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return False, "empty_or_header_only", {}

    rdr = csv.DictReader(lines)
    hdrs = {str(h).strip() for h in (rdr.fieldnames or []) if h}
    missing = sorted(REQUIRED_IND_CLOSE_COLS - hdrs)
    if missing:
        return False, f"missing_columns:{','.join(missing)}", {}

    out: Dict[str, Dict[str, Any]] = {}
    for raw in rdr:
        row = {str(k).strip(): str(v).strip() for k, v in raw.items() if k is not None}
        name = row.get("Index Name", "")
        if not name:
            continue
        out[name] = {
            "date": _norm_iso_date(row.get("Index Date", "")),
            "open": _fnum(row.get("Open Index Value")),
            "high": _fnum(row.get("High Index Value")),
            "low": _fnum(row.get("Low Index Value")),
            "close": _fnum(row.get("Closing Index Value")),
            "chg": _fnum(row.get("Points Change")),
            "pct_chg": _fnum(row.get("Change(%)")),
        }
    return bool(out), ("ok" if out else "no_index_rows"), out


class OIDataSource(ABC):
    """Abstract interface for fetching EOD F&O OI source files for a trading date."""

    @abstractmethod
    def fetch_day_bundle(self, trade_date: dt.date) -> Dict[str, Any]:
        """Fetch and validate all available OI inputs for ``trade_date``."""


class NSEArchiveOIProvider(OIDataSource):
    """Polite, cached downloader for official NSE EOD archive files."""

    def __init__(
        self,
        raw_cache_dir: Path,
        min_interval_s: float = 0.4,
        max_retries: int = 3,
        timeout: int = 20,
    ) -> None:
        self.raw_cache_dir = Path(raw_cache_dir)
        self.raw_cache_dir.mkdir(parents=True, exist_ok=True)
        self.min_interval_s = float(min_interval_s)
        self.max_retries = int(max_retries)
        self.timeout = int(timeout)
        self._last_req_ts = 0.0
        self._sess = requests.Session()
        self._sess.headers.update(NSE_ARCHIVE_HEADERS)

    def _polite_get(self, url: str) -> Optional[bytes]:
        for attempt in range(self.max_retries):
            elapsed = time.monotonic() - self._last_req_ts
            if elapsed < self.min_interval_s:
                time.sleep(self.min_interval_s - elapsed)
            self._last_req_ts = time.monotonic()
            try:
                resp = self._sess.get(url, timeout=self.timeout)
                if resp.status_code == 200:
                    return resp.content
                if resp.status_code == 404:
                    return None
                if resp.status_code in (429, 500, 502, 503, 504):
                    time.sleep(min(8.0, (2 ** attempt) * 0.75))
                    continue
                log.warning("NSE archive HTTP %s for %s", resp.status_code, url)
                return None
            except requests.RequestException as exc:
                log.warning("NSE archive request error (%s): %s", url, exc)
                time.sleep(min(8.0, (2 ** attempt) * 0.75))
        return None

    def _fetch_cached_bytes(self, cache_rel: str, url: str, allow_cache: bool = True) -> Optional[bytes]:
        cpath = self.raw_cache_dir / cache_rel
        if allow_cache and cpath.exists() and cpath.stat().st_size > 0:
            return cpath.read_bytes()
        raw = self._polite_get(url)
        if raw:
            cpath.parent.mkdir(parents=True, exist_ok=True)
            cpath.write_bytes(raw)
        return raw

    @staticmethod
    def _extract_first_zip_csv(raw_zip: bytes) -> Optional[str]:
        try:
            with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
                names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
                if not names:
                    return None
                return zf.read(names[0]).decode("utf-8-sig", "ignore")
        except zipfile.BadZipFile:
            return None

    def fetch_day_bundle(self, trade_date: dt.date) -> Dict[str, Any]:
        d_iso = trade_date.isoformat()
        ymd = trade_date.strftime("%Y%m%d")
        dmy = trade_date.strftime("%d%m%Y")

        errors: List[str] = []
        files_loaded: List[str] = []

        # 1. Required: UDiFF F&O Bhavcopy
        udiff_url = f"https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_{ymd}_F_0000.csv.zip"
        udiff_raw = self._fetch_cached_bytes(f"{d_iso}/udiff_fo_{ymd}.zip", udiff_url)
        contracts: List[Dict[str, Any]] = []
        if not udiff_raw:
            errors.append("udiff_missing")
        else:
            csv_txt = self._extract_first_zip_csv(udiff_raw)
            if not csv_txt:
                errors.append("udiff_bad_zip")
            else:
                ok, reason, contracts = validate_udiff_bhavcopy(csv_txt, expected_date=d_iso)
                if not ok:
                    errors.append(f"udiff_invalid:{reason}")
                    contracts = []
                else:
                    files_loaded.append("udiff_fo")

        # 2. Optional: MWPL / Combined OI
        mwpl_map: Dict[str, Dict[str, Any]] = {}
        mwpl_url = f"https://nsearchives.nseindia.com/archives/nsccl/mwpl/combineoi_{dmy}.zip"
        mwpl_raw = self._fetch_cached_bytes(f"{d_iso}/combineoi_{dmy}.zip", mwpl_url)
        if mwpl_raw:
            mwpl_txt = self._extract_first_zip_csv(mwpl_raw)
            if mwpl_txt:
                ok_m, _r_m, mwpl_map = validate_mwpl_csv(mwpl_txt)
                if ok_m:
                    files_loaded.append("mwpl")

        # 3. Optional: Index Close + India VIX
        indices_map: Dict[str, Dict[str, Any]] = {}
        ind_url = f"https://nsearchives.nseindia.com/content/indices/ind_close_all_{dmy}.csv"
        ind_raw = self._fetch_cached_bytes(f"{d_iso}/ind_close_{dmy}.csv", ind_url)
        if ind_raw:
            ok_i, _r_i, indices_map = validate_ind_close_csv(ind_raw.decode("utf-8-sig", "ignore"))
            if ok_i:
                files_loaded.append("ind_close")

        # 4. Optional: F&O Ban list (NSE only exposes current list; attach ONLY if parsed date matches trade_date)
        ban_syms: Set[str] = set()
        ban_url = "https://nsearchives.nseindia.com/content/fo/fo_secban.csv"
        ban_raw = self._fetch_cached_bytes(f"{d_iso}/fo_secban.csv", ban_url, allow_cache=True)
        if ban_raw:
            bd_iso, parsed_syms = parse_secban_csv(ban_raw.decode("utf-8-sig", "ignore"))
            if bd_iso == d_iso:
                ban_syms = parsed_syms
                files_loaded.append("secban")
            else:
                errors.append("ban_unavailable")
        else:
            errors.append("ban_unavailable")

        return {
            "date": d_iso,
            "ok": bool(contracts),
            "files_loaded": files_loaded,
            "errors": errors,
            "contracts": contracts,
            "mwpl": mwpl_map,
            "indices": indices_map,
            "ban_symbols": sorted(ban_syms),
        }
