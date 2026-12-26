"""Tests for NSE official earnings call transcript PDF picker & key-line extractor."""
from __future__ import annotations

import transcripts_export as te


def test_pick_best_transcript_prefers_newest_transcript_over_presentation() -> None:
    items = [
        {
            "desc": "Investor Presentation Q2 FY27",
            "attchmntFile": "https://nsearchives.nseindia.com/pres_nov.pdf",
            "an_dt": "20-Nov-2026 18:00:00",
        },
        {
            "desc": "Transcript of Earnings Call Q2 FY27",
            "attchmntFile": "https://nsearchives.nseindia.com/trans_nov.pdf",
            "an_dt": "15-Nov-2026 17:30:00",
        },
        {
            "desc": "Transcript of Earnings Call Q1 FY27",
            "attchmntFile": "https://nsearchives.nseindia.com/trans_aug.pdf",
            "an_dt": "15-Aug-2026 16:00:00",
        },
    ]
    picked = te.pick_best_transcript_filing(items)
    assert picked is not None
    assert picked["kind"] == "Transcript"
    assert picked["url"].endswith("trans_nov.pdf")
    assert picked["date_label"] == "Nov 2026"


def test_extract_key_lines_picks_financial_and_guidance_sentences() -> None:
    sample = (
        "Good morning, ladies and gentlemen, welcome to the earnings call. "
        "This presentation contains forward-looking statements under safe harbor rules. "
        "For H1 FY27, we achieved a revenue of INR 3,330 crores and EBITDA margin stood at 10.5%. "
        "Capex of INR 325 crores is earmarked for capacity expansion across geographies in FY27. "
        "We also celebrated our annual team outing last weekend in Goa. "
        "In summary, we maintain strong guidance of 30% revenue growth for FY27 with improved profitability."
    )
    lines = te.extract_key_lines(sample, max_lines=3)
    assert len(lines) >= 2
    assert any("revenue of INR 3,330" in ln for ln in lines)
    assert any("guidance" in ln.lower() for ln in lines)
    assert all("safe harbor" not in ln.lower() for ln in lines)
    assert all("outing" not in ln.lower() for ln in lines)


def test_summarize_transcript_with_gemini_returns_none_without_key(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert te.summarize_transcript_with_gemini("PGIL", "Some long transcript text " * 20) is None

