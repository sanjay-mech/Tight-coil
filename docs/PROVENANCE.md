# TradeMatrix Provenance & Licensing Log (Task X)

Last updated: 2026-12-15

## 1. Sector Desk Verification
- **Checked repository**: `https://github.com/Sectordesk/Market-Dashboard`
  - **GitHub Owner**: `Sectordesk` (distinct from `sanjay-mech`)
  - **Licence**: `None` (no `LICENSE` file; root contains only `README.md` and `docs/`)
- **Checked local folder**: `reference/sector-desk/` (`docs/`, `sector/`, `index.html`, `style.css`; no `LICENSE`, `README`, or `package.json`)
- **Decision**: Because ownership and licence coverage are unconfirmed, the Sector Desk Exception is **not** active. No formulas, code, or data files are ported from `Sectordesk/Market-Dashboard`. All Sector Score v2 candidates in Task AE are designed and backtested independently on TradeMatrix data.

## 2. Classification of TradeMatrix Sector Assets
| Item | Classification | Notes |
| --- | --- | --- |
| `sector_export.py` (RS, breadth, clusters, RRG, sectors, setups, `market-read.json`) | (1) Own code & data | Computed from `YFinanceProvider` / `nse_bhavcopy.py`, `sector_map.json`, and `docs/data/lists/`. |
| `breadth_snapshot.py`, `nse_bhavcopy.py`, `quality_guards.py` | (1) Own code & data | Independent pipeline modules with unit tests. |
| `docs/sector.js`, `docs/sector-leaders.js`, `docs/sector-clusters.js`, `docs/sector-rrg.js`, `docs/breadth-explorer.js`, `docs/sector/tools.js`, `docs/learn.js` | (1) Own code | Uses legacy `sd-` CSS class prefix in places; styling uses TradeMatrix neo-brutalist tokens (`docs/style.css`). |
| `docs/alerts.js` watchlist migration | (1) Own code | Migrates legacy localStorage keys (`tightcoil-watchlist`) safely with backup. |
| `docs/data/sector/news.json` | (2) Third-party headlines/metadata | Subject to Task L & R content/licensing review. |
| Market data (`YFinanceProvider`, NSE Bhavcopy / `allIndices`) | (2) External market data | Subject to provider terms; public intraday publishing gated behind `PUBLIC_DELAYED_ENABLED=false`. |

## 3. Open Action for Owner
- If you hold written permission or an explicit licence for `Sectordesk/Market-Dashboard`, record it here before porting any items. Otherwise, keep all sector features 100% independent as above.
