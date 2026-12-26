from pathlib import Path

from ipo_base import export_ipo_base, format_ipo_base_telegram_message
from screener_backtest import _format_backtest_section


def test_backtest_formatter_supports_custom_horizons_m19():
    data = {
        "1d": {
            "symbols": 2,
            "variants": {
                "With Coil Rules": {
                    "signal": {"count": 5, "hit_1": 60.0, "avg_1": 1.2, "med_1": 1.0, "hit_3": 80.0, "avg_3": 2.5, "med_3": 2.0, "avg_mdd_10": -1.0, "med_mdd_10": -0.8},
                    "baseline": {"count": 10, "hit_1": 50.0, "avg_1": 0.4, "med_1": 0.3, "hit_3": 50.0, "avg_3": 0.8, "med_3": 0.7, "avg_mdd_10": -1.5, "med_mdd_10": -1.2},
                },
                "Without Coil Rules": {
                    "signal": {"count": 5, "hit_1": 50.0, "avg_1": 0.5, "med_1": 0.4, "hit_3": 60.0, "avg_3": 1.0, "med_3": 0.9, "avg_mdd_10": -1.2, "med_mdd_10": -1.0},
                    "baseline": {"count": 10, "hit_1": 50.0, "avg_1": 0.4, "med_1": 0.3, "hit_3": 50.0, "avg_3": 0.8, "med_3": 0.7, "avg_mdd_10": -1.5, "med_mdd_10": -1.2},
                },
            },
        }
    }
    lines = _format_backtest_section("Custom Test", {"timeframes": data}, horizons=[1, 3])
    joined = "\n".join(lines)
    assert "Coil Rule Impact (1-bar)" in joined


def test_ipo_base_telegram_escapes_html_m41():
    msg = format_ipo_base_telegram_message(
        fresh_triggered=[{"symbol": "<script>X</script>", "entry": 100.0, "stop": 95.0, "base_drop_pct": 5.0, "quiet_label": "<b>q</b>"}],
        fresh_ready=[],
        older_triggered=[],
        asof_label="2026-12-26 <b>IST</b>",
    )
    assert "<script>" not in msg
    assert "&lt;SCRIPT&gt;X&lt;/SCRIPT&gt;" in msg
    assert "&lt;b&gt;IST&lt;/b&gt;" in msg


def test_ipo_base_rejects_traversal_symbol_m42(tmp_path: Path):
    lp = tmp_path / "list.txt"
    lp.write_text("../../SECRET\n", encoding="utf-8")
    mp = tmp_path / "meta.json"
    mp.write_text("{}", encoding="utf-8")
    res = export_ipo_base(
        list_path=lp,
        meta_path=mp,
        cache_dir=tmp_path / "cache",
        out_summary=tmp_path / "summary.json",
        out_charts_dir=tmp_path / "charts",
        fetch_missing=False,
    )
    assert res["universe_count"] == 0
    assert res["missing_cache_count"] == 1
