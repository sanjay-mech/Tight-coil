"""Unit tests for Stage 4 News filings sentiment tagging, dedupe, and sorting."""
import news_filings_export as nf


def _cfg():
    return {
        "max_per_tab": 50,
        "positive_keywords": ["order win", "acquisition of", "rating upgrade"],
        "negative_keywords": ["downgrade", "resignation of auditor", "penalty imposed", "default"],
    }


def test_sentiment_classification_rules():
    assert nf.classify_sentiment("Order Win", "Company received an order win of Rs 50 Cr", _cfg())[0] == "Positive"
    assert nf.classify_sentiment("Credit Rating", "Agency announced a downgrade in rating", _cfg())[0] == "Negative"
    assert nf.classify_sentiment("General Update", "Trading window closure notice", _cfg())[0] == "Neutral"
    # Mixed positive + negative stays Neutral (no guessing)
    assert nf.classify_sentiment("Update", "Order win announced; penalty imposed in subsidiary", _cfg())[0] == "Neutral"


def test_real_nse_xbrl_subject_keywords_from_live_config():
    live_cfg = nf.load_config()
    assert nf.classify_sentiment("Bagging/Receiving of orders/contracts", "TMC Transformers informed the Exchange", live_cfg)[0] == "Positive"
    assert nf.classify_sentiment("Acquisition (Including agreement to acquire)-XBRL", "Swara Baby Products", live_cfg)[0] == "Positive"
    assert nf.classify_sentiment("Resignation of Director/KMP/SMP", "Atomberg Technologies", live_cfg)[0] == "Negative"


def test_dedupe_sort_newest_first_and_tabs():
    raw = [
        {
            "symbol": "IPO1",
            "seq_id": "101",
            "an_dt": "20-Dec-2026 09:00:00",
            "desc": "Order Win",
            "attchmntText": "Bagged order win worth 100 Cr",
            "attchmntFile": "https://nsearchives.nseindia.in/a.pdf",
        },
        {
            "symbol": "IPO1",
            "seq_id": "101",  # duplicate!
            "an_dt": "20-Dec-2026 09:00:00",
            "desc": "Order Win",
            "attchmntText": "Bagged order win worth 100 Cr",
            "attchmntFile": "https://nsearchives.nseindia.in/a.pdf",
        },
        {
            "symbol": "IPO1",
            "seq_id": "102",
            "an_dt": "24-Dec-2026 16:30:00",
            "desc": "Penalty",
            "attchmntText": "SEBI penalty imposed on company",
            "attchmntFile": "https://nsearchives.nseindia.in/b.pdf",
        },
    ]
    res = nf.process_filings(raw, ipo_syms={"IPO1"}, swing_syms={"IPO1"}, weekly_syms=set(), cfg=_cfg())
    assert len(res["tabs"]["ipos"]) == 2
    assert len(res["tabs"]["swing"]) == 2
    assert len(res["tabs"]["weekly"]) == 0
    # Newest first
    assert res["tabs"]["ipos"][0]["an_dt"].startswith("2026-12-24")
    assert res["tabs"]["ipos"][0]["sentiment"] == "Negative"
    assert res["tabs"]["ipos"][1]["sentiment"] == "Positive"
    assert res["counts"]["ipos"] == {"all": 2, "positive": 1, "negative": 1, "neutral": 0}
