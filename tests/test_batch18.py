import datetime as dt
import json
from pathlib import Path

import pandas as pd

from ipo_base import export_ipo_base


def test_ipo_base_skips_old_listing_even_with_truncated_cache_h38(tmp_path: Path):
    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).date()
    old_ld = (today - dt.timedelta(days=200)).isoformat()

    lp = tmp_path / "list.txt"
    lp.write_text("OLDCO\n", encoding="utf-8")
    mp = tmp_path / "meta.json"
    mp.write_text(json.dumps({"OLDCO": old_ld}), encoding="utf-8")
    cdir = tmp_path / "cache"
    cdir.mkdir()
    dates = pd.bdate_range(end=today, periods=10)
    df = pd.DataFrame(
        {"Open": [100.0] * 10, "High": [105.0] * 10, "Low": [95.0] * 10, "Close": [102.0] * 10, "Volume": [1000] * 10},
        index=dates,
    )
    df.to_parquet(cdir / "OLDCO_1d.parquet")

    summary = export_ipo_base(
        list_path=lp,
        meta_path=mp,
        cache_dir=cdir,
        out_summary=tmp_path / "summary.json",
        out_charts_dir=tmp_path / "charts",
        fetch_missing=False,
    )
    assert summary["universe_count"] == 0
    assert summary["skipped_older_count"] == 1


def test_main_chart_json_files_contain_no_nonfinite_literals_h39():
    kalyani = Path("docs/data/charts/KALYANI.json")
    if kalyani.exists():
        raw = kalyani.read_text(encoding="utf-8")
        assert "Infinity" not in raw
        assert "NaN" not in raw
        # Strictly parse rejecting NaN/Infinity constants
        json.loads(raw, parse_constant=lambda c: (_ for _ in ()).throw(ValueError(f"Non-finite JSON constant: {c}")))
