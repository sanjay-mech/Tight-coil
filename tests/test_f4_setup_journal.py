from __future__ import annotations

from pathlib import Path

import setup_journal as sj


def test_f4_net_pnl_example_and_dedupe(tmp_path: Path):
    entry = sj.create_journal_entry(
        symbol="TCS",
        timeframe="1d",
        setup="tight_coil",
        bar_ts="2026-12-26T15:30:00+05:30",
        entry_px=100.0,
        stop_px=95.0,
        exit_px=110.0,
        shares=100,
        fees_rs=40.0,
        provenance="observed",
    )
    assert entry["net_pnl_rs"] == 960.0
    assert entry["status"] == "completed"

    jpath = tmp_path / "journal.jsonl"
    assert sj.append_unique_jsonl(jpath, entry) is True
    assert sj.append_unique_jsonl(jpath, entry) is False


def test_f4_pending_excluded_from_win_rate():
    items = []
    for i in range(40):
        exit_px = 110.0 if i < 20 else 95.0
        items.append(
            sj.create_journal_entry(
                symbol=f"S{i}",
                timeframe="1d",
                setup="tight_coil",
                bar_ts="2026-12-26",
                entry_px=100.0,
                stop_px=95.0,
                exit_px=exit_px,
                shares=10,
            )
        )
    for i in range(10):
        items.append(
            sj.create_journal_entry(
                symbol=f"P{i}",
                timeframe="1d",
                setup="tight_coil",
                bar_ts="2026-12-26",
                entry_px=100.0,
                stop_px=95.0,
                exit_px=None,
                shares=10,
            )
        )
    stats = sj.summarize_track_record(items)
    assert stats["completed"] == 40
    assert stats["pending"] == 10
    assert stats["wins"] == 20
    assert stats["win_rate_pct"] == 50.0
