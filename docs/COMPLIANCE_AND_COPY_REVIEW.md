# Tasks L & F: Content, Sponsor Compliance & Originality Copy Review (Report Only)

---

## Part 1 — Task L: News & Sponsor Compliance Review

### 1. `docs/data/sector/news.json` (~1.24 MB)
- **Current Source**:
  - Historical/seeded items (`asof: 2026-12-11`) contain **Google News RSS** article links (`https://news.google.com/rss/articles/...`) converted during initial setup.
  - Live refreshes in `sector_export.py` (`merge_corporate_announcements`, lines 172–270) merge **official NSE Corporate Announcements** (`https://www.nseindia.com/api/corporate-announcements`).
- **Terms & Risk**:
  - Republishing third-party publisher headlines/snippets via Google News RSS without permission carries copyright/redistribution risk; NSE's Terms of Use restrict automated scraping and commercial redistribution of NSE feeds without authorization. *(Not verified against a formal legal opinion.)*
- **Options**:
  1. **Official NSE announcements only (Recommended)**: Drop seeded Google News RSS items and store only `{ symbol, date, headline_summary, link_to_nse_pdf }` from NSE Corporate Announcements (already implemented in `merge_corporate_announcements`), or link-only.
  2. **Remove `news.json` from public static bundle**: Keep corporate filings links inside the Chart Inspector only.

### 2. `docs/data/promotions.json` & Sponsor Display (`docs/app.js`, `docs/hashvika.html`)
- **Current State**:
  - Telegram strip (`#tgPromoStrip`) and sponsor cards render with explicit badges (`TELEGRAM` / `SPONSOR`) and are visually separated from the scanner table.
  - Educational & not-SEBI-registered disclaimer appears in the footer and FAQ.
- **Gaps / Recommendations**:
  - Ensure every sponsor card explicitly carries `"Sponsored / Advertisement"` (not just `"PARTNER"`), uses `rel="sponsored noopener noreferrer"`, and never shares styling with signal tags (`TRIGGER` / `COIL` / `TIGHT`).

### 3. Questions for a Qualified Professional (No Legal Conclusions)
1. Does displaying `"Entry / Stop / Target"` reference levels alongside `"Educational only, not SEBI-registered"` constitute investment advice under **SEBI (Investment Advisers) Regulations, 2013**?
2. Under **SEBI's Advertisement Code / Finfluencer circulars**, what disclosures are required when linking to a Telegram channel (`@tradematricx`) or displaying paid sponsor banners on an educational screener?
3. What licensing or attribution is required for displaying delayed NSE index/equity data or corporate announcement links publicly?

---

## Part 2 — Task F: Originality & Copy Review

User-facing strings in the breadth/sector views that should be kept original to TradeMatrix (proposed rewrites listed below for approval; existing copy unchanged until approved):

| File & Current Copy | Proposed Original TradeMatrix Rewrite |
|---|---|
| `docs/sector-clusters.js`: *"Industries (min N stocks) ranked by the share closing at a 3-month high today, paired with 1-month high breadth."* | *"Industry Concentration: industries with at least N tracked stocks, ordered by % closing at a 63-session (3M) high alongside 21-session (1M) highs."* |
| `docs/breadth-explorer.js`: *"Scan N tracked stocks across up to M trading days"* | *"Custom Return & Highs Scanner: filter N tracked NSE stocks over M sessions by minimum % move or 52W-high proximity."* |
| `docs/sector.js`: *"Fresh Highs vs Lows"* | *"Session New Highs vs. New Lows (Close-Basis)"* |
| `docs/sector.js`: *"Last Sessions"* | *"Rolling Breadth Timeline"* |
| `docs/sector-leaders.js`: *"'Up N of M' shows how many finished positive today."* | *"Advancers (Up N / M) counts stocks closing above their prior session close."* |
