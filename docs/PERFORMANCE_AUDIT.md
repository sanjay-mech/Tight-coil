# Task M: Page Weight & Lazy-Loading Audit

## 1. Measured Payload Sizes (`docs/` & `docs/data/sector/`)
Measured on disk before Brotli/gzip compression (Cloudflare Pages serves Brotli automatically, typically ~70–80% smaller for JSON/JS/CSS):

| Asset / Data File | Raw Size | When Loaded |
|---|---:|---|
| `docs/app.js` | 202 KB | Initial load (Scanner) |
| `docs/style.css` | 124 KB | Initial load |
| `docs/sector.js` | 66 KB | Lazy-loaded when a Sectors/Swing/Journal/Tools view opens |
| `docs/data/summary.json` | 328 KB | Initial load (Scanner) |
| `docs/data/sector/closes.json` | 2.71 MB | **Lazy**: only when **Breadth Explorer** opens |
| `docs/data/sector/news.json` | 1.31 MB | **Lazy**: only when **Watchlist Holdings** opens |
| `docs/data/sector/rs.json` | 445 KB | **Lazy**: only when **Tools / Swing / Holdings / Data check** opens |
| `docs/data/sector/sectors.json` | 115 KB | Initial light metadata + Sectors view |
| `docs/data/sector/leaders.json` | 75 KB | **Lazy**: only when **Leaders** opens |
| `docs/data/sector/indices.json` | 43 KB | **Lazy**: only when **Sectors / Swing** opens |
| `docs/data/sector/clusters.json` | 10 KB | **Lazy**: only when **High Clusters** opens |

## 2. Caching & Cache-Busting
- `docs/app.js` (`fetchSectorJson`) uses `{ cache: "no-store" }` with an in-memory promise cache (`state.sectorJsonCache`) so each JSON is fetched at most once per session.
- `docs/index.html` versions CSS/JS assets with `?v=20261212f` / `?v=20261214a` and `docs/app.js` versions lazy-loaded sector modules with `SECTOR_ASSET_VER`.
- Cloudflare Pages applies edge Brotli compression automatically with zero build step required.
