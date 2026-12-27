from __future__ import annotations

import datetime as dt
import json
import subprocess
from pathlib import Path
from unittest.mock import MagicMock, patch

import pandas as pd

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_h14_headers_no_wildcard_connect_src():
    headers = (REPO_ROOT / "docs" / "_headers").read_text(encoding="utf-8")
    assert "*.workers.dev" not in headers
    assert "*.pages.dev" not in headers
    assert "https://tightcoil-admin-api.sanjayjd44.workers.dev" in headers
    assert "https://trade-matrix.pages.dev" in headers


def test_h14_admin_js_allowlist_behavior():
    js = (REPO_ROOT / "docs" / "admin.js").read_text(encoding="utf-8")
    # Extract cleanApiBase + isAllowedApiUrl logic in an isolated node eval
    probe = r"""
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8");
const m = src.match(/const ALLOWED_API_ORIGINS[\s\S]*?function cleanApiBase\(raw\) \{[\s\S]*?\n  \}/);
if (!m) { console.error("Missing allowlist"); process.exit(2); }
const window = { location: { origin: "https://trade-matrix.pages.dev" }, TIGHTCOIL_CONFIG: { apiBase: "https://tightcoil-admin-api.sanjayjd44.workers.dev" } };
const fn = new Function("window", `${m[0]}; return cleanApiBase;`);
const cleanApiBase = fn(window);
const cases = [
  ["https://evil.example.com", ""],
  ["http://tightcoil-admin-api.sanjayjd44.workers.dev", ""],
  ["https://other.workers.dev", ""],
  ["https://tightcoil-admin-api.sanjayjd44.workers.dev/", "https://tightcoil-admin-api.sanjayjd44.workers.dev"],
  ["https://trade-matrix.pages.dev/api/", "https://trade-matrix.pages.dev/api"],
  ["http://localhost:8787/", "http://localhost:8787"],
  ["javascript:alert(1)", ""],
];
for (const [inp, exp] of cases) {
  const got = cleanApiBase(inp);
  if (got !== exp) {
    console.error("FAIL", inp, "got:", got, "exp:", exp);
    process.exit(1);
  }
}
console.log("OK");
"""
    res = subprocess.run(
        ["node", "-e", probe, str(REPO_ROOT / "docs" / "admin.js")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr or res.stdout
    assert "ALLOWED_API_ORIGINS" in js


def test_h24_no_wall_clock_forming_confirmation():
    src = (REPO_ROOT / "export_site.py").read_text(encoding="utf-8")
    assert "ev.is_forming = False" not in src
    assert "ev.confirmed = True" not in src


def test_h34_broad_failure_does_not_overwrite_staged_files(tmp_path: Path):
    import sector_export

    sector_dir = tmp_path / "docs" / "data" / "sector"
    sector_dir.mkdir(parents=True)
    orig_rs = {"asof": "2026-12-20", "stocks": {"ABC": {"close": 100.0, "chg_pct": 1.0}}}
    orig_idx = {"asof": "2026-12-20", "indices": []}
    orig_read = {"asof": "2026-12-20", "state": "OK"}
    orig_news = {"items": []}

    (sector_dir / "rs.json").write_text(json.dumps(orig_rs), encoding="utf-8")
    (sector_dir / "indices.json").write_text(json.dumps(orig_idx), encoding="utf-8")
    (sector_dir / "read.json").write_text(json.dumps(orig_read), encoding="utf-8")
    (sector_dir / "news.json").write_text(json.dumps(orig_news), encoding="utf-8")
    (sector_dir / "sector_map.json").write_text(json.dumps({"ABC": "IT"}), encoding="utf-8")

    bhav_csv = "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,PREVCLOSE,TOTTRDQTY,TOTTRDVAL,TIMESTAMP\nABC,EQ,100,110,99,105,100,1000,105000,26-DEC-2026\n"
    resp_bhav = MagicMock(ok=True, text=bhav_csv, status_code=200)
    resp_idx = MagicMock(ok=True, status_code=200)
    resp_idx.json.return_value = {"data": []}
    resp_ann = MagicMock(ok=True, status_code=200)
    resp_ann.json.return_value = [{"symbol": "ABC", "desc": "Test", "an_dt": "26-Dec-2026"}]

    mock_sess = MagicMock()
    mock_sess.get.side_effect = [resp_bhav, resp_idx, resp_ann]

    bad_df = pd.DataFrame({"ABC": [100.0, 105.0]}, index=pd.to_datetime(["2026-12-25", "2026-12-26"]))

    with (
        patch.object(sector_export, "requests") as mock_req,
        patch.object(sector_export, "_create_nse_session", return_value=mock_sess),
        patch.object(sector_export, "fetch_sector_daily_closes", return_value=bad_df),
        patch.object(sector_export, "parse_nse_all_indices", return_value={"asof": "2026-12-26", "indices": [{"name": "N"}]}),
        patch.object(sector_export, "extract_nifty_pct_from_high", return_value=-1.5),
        patch.object(sector_export, "merge_corporate_announcements", return_value={"items": [{"symbol": "ABC"}]}),
        patch("data_quality.validate_close_matrix", return_value={"broad_failure": True, "flagged_symbols": {"ABC": "bad"}, "total_checked": 1}),
    ):
        summary = sector_export.refresh_sector_data(sector_dir, cache_dir=tmp_path / "cache", trade_date=dt.date(2026, 12, 26))

    # Staged files MUST NOT be overwritten when broad_failure triggers
    assert json.loads((sector_dir / "rs.json").read_text(encoding="utf-8")) == orig_rs
    assert json.loads((sector_dir / "indices.json").read_text(encoding="utf-8")) == orig_idx
    assert json.loads((sector_dir / "news.json").read_text(encoding="utf-8")) == orig_news
    read_after = json.loads((sector_dir / "read.json").read_text(encoding="utf-8"))
    assert read_after["state"] == "STALE"
    assert "nifty_pct_from_high" not in read_after
    assert "rs.json" in summary["kept_seeded"]
