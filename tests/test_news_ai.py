import json
from pathlib import Path
from unittest.mock import MagicMock, patch

from news_filings_export import (
    _news_cache_key,
    analyze_news_batch_with_gemini,
)


def _sample_card(sym="ACME", day="2026-12-24", subj="Order Win", desc="Received ₹500 Cr domestic order", sentiment="Positive"):
    return {
        "symbol": sym,
        "an_dt": f"{day} 10:30:00",
        "time_ist": "24 Dec 2026, 10:30 AM IST",
        "subject": subj,
        "description": desc,
        "url": "https://example.com/filing.pdf",
        "sentiment": sentiment,
        "matched_keyword": "order win" if sentiment == "Positive" else None,
    }


def test_missing_api_key_preserves_keyword_fallback(tmp_path: Path):
    card = _sample_card(sentiment="Neutral", subj="General Update", desc="Routine intimation")
    with patch("news_filings_export.requests.post") as mock_post:
        stats = analyze_news_batch_with_gemini(
            [card],
            api_key="",
            cache_path=tmp_path / "cache.json",
        )
    assert mock_post.call_count == 0
    assert stats["api_analyzed"] == 0
    assert stats["cache_hits"] == 0
    assert card["sentiment"] == "Neutral"
    assert "ai_summary" not in card


def test_cache_hit_skips_api_call_and_applies_entry(tmp_path: Path):
    card = _sample_card(sym="BEL", subj="Contract Award", desc="₹1,200 Cr defense order", sentiment="Neutral")
    cache_path = tmp_path / "cache.json"
    key = _news_cache_key(card)
    cache_path.write_text(
        json.dumps(
            {
                key: {
                    "sentiment": "Positive",
                    "ai_category": "Order Win",
                    "ai_summary": "Won ₹1,200 Cr defense order.",
                    "ai_source": "gemini:gemini-3.5-flash-lite",
                }
            }
        ),
        encoding="utf-8",
    )

    with patch("news_filings_export.requests.post") as mock_post:
        stats = analyze_news_batch_with_gemini(
            [card],
            api_key="dummy-key",
            cache_path=cache_path,
        )

    assert mock_post.call_count == 0
    assert stats["cache_hits"] == 1
    assert stats["api_analyzed"] == 0
    assert card["sentiment"] == "Positive"
    assert card["ai_category"] == "Order Win"
    assert card["ai_summary"] == "Won ₹1,200 Cr defense order."


def test_mocked_gemini_batch_parses_and_caches(tmp_path: Path):
    c1 = _sample_card(sym="HAL", subj="Press Release", desc="Signed MoU for jet engine parts", sentiment="Neutral")
    c2 = _sample_card(sym="XYZ", subj="Intimation", desc="Penalty levied by exchange", sentiment="Neutral")
    cache_path = tmp_path / "cache.json"

    gemini_payload = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {
                            "text": json.dumps(
                                [
                                    {
                                        "id": 0,
                                        "sentiment": "Positive",
                                        "category": "Order Win",
                                        "summary": "Signed MoU for jet engine parts.",
                                    },
                                    {
                                        "id": 1,
                                        "sentiment": "Negative",
                                        "category": "InvalidCategory",
                                        "summary": "Exchange levied a penalty.",
                                    },
                                ]
                            )
                        }
                    ]
                }
            }
        ]
    }
    mock_resp = MagicMock(status_code=200)
    mock_resp.json.return_value = gemini_payload

    with patch("news_filings_export.requests.post", return_value=mock_resp) as mock_post:
        stats = analyze_news_batch_with_gemini(
            [c1, c2],
            api_key="dummy-key",
            batch_size=30,
            cache_path=cache_path,
        )

    assert mock_post.call_count == 1
    assert stats["api_analyzed"] == 2
    assert stats["api_batches"] == 1
    assert c1["sentiment"] == "Positive"
    assert c1["ai_category"] == "Order Win"
    assert c1["ai_summary"] == "Signed MoU for jet engine parts."
    assert c2["sentiment"] == "Negative"
    # Invalid category falls back cleanly to "General"
    assert c2["ai_category"] == "General"
    assert cache_path.exists()
    saved = json.loads(cache_path.read_text(encoding="utf-8"))
    assert _news_cache_key(c1) in saved
    assert _news_cache_key(c2) in saved


def test_http_404_falls_back_to_second_model(tmp_path: Path):
    card = _sample_card(sym="TCS", subj="Acquisition", desc="Acquired cloud firm", sentiment="Neutral")
    r404 = MagicMock(status_code=404)
    r200 = MagicMock(status_code=200)
    r200.json.return_value = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {
                            "text": json.dumps(
                                [
                                    {
                                        "id": 0,
                                        "sentiment": "Positive",
                                        "category": "Acquisition",
                                        "summary": "Acquired a cloud firm.",
                                    }
                                ]
                            )
                        }
                    ]
                }
            }
        ]
    }

    with patch("news_filings_export.requests.post", side_effect=[r404, r200]) as mock_post:
        stats = analyze_news_batch_with_gemini(
            [card],
            api_key="dummy-key",
            cache_path=tmp_path / "cache.json",
        )

    assert mock_post.call_count == 2
    assert stats["api_analyzed"] == 1
    assert card["ai_category"] == "Acquisition"
    assert card["ai_source"] == "gemini:gemini-flash-latest"


def test_http_error_keeps_keyword_sentiment(tmp_path: Path):
    card = _sample_card(sym="FAIL", subj="Order Win", desc="₹100 Cr order", sentiment="Positive")
    r500 = MagicMock(status_code=500)

    with patch("news_filings_export.requests.post", return_value=r500):
        stats = analyze_news_batch_with_gemini(
            [card],
            api_key="dummy-key",
            cache_path=tmp_path / "cache.json",
        )

    assert stats["api_analyzed"] == 0
    assert stats["errors"] == 1
    assert card["sentiment"] == "Positive"
    assert "ai_summary" not in card
