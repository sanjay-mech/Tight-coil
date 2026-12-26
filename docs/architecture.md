# TradeMatrix / Tight-Coil Architecture

Baseline SHA: `6579cd84ac73472c5526a28de16d97a821efee35` (branch `main`).  
Status: **Current-state inventory (Batch 01, read-only)**. Live cloud deployment settings (Cloudflare Worker/Pages/D1/KV/R2, GitHub branch protection, licensed feed rights) are **not** verified from local files.

## 1. High-Level Data Flow

```mermaid
flowchart LR
    P["Market Data Providers (Yahoo Finance / Angel One / NSE CSVs)"] --> C["OHLCV & Metadata Cache (cache/yfinance, cache/transcripts, cache/news_ai_cache.json)"]
    C --> S["Core Scanners (screener.py, ipo_base.py, ipo_lists.py, companion_signals.py)"]
    C --> SEC["Sector & Market Analytics (sector_export.py, sector_mm.py, sector_burst.py, market_banner_export.py)"]
    P --> EVT["Filings / Events / Transcripts (news_filings_export.py, events_export.py, transcripts_export.py)"]
    P --> OI["Participant Flows (participant_flows.py, participant_outlook_export.py, nifty_outlook.py)"]
    S --> EXP["Static Site Exporter (export_site.py)"]
    SEC --> EXP
    EVT --> EXP
    OI --> EXP
    EXP --> DATA["docs/data/*.json (main & data branches)"]
    DATA --> PAGES["Static Frontend (docs/index.html, docs/*.js, Cloudflare Pages)"]
    DATA --> TG["Telegram Alerts (daily_summary_telegram.py, ipo_base.py)"]
    WORKER["Cloudflare Worker (worker/src/index.js + D1/KV/R2)"] <--> PAGES
    ADMIN["Realtime Admin Service (admin_realtime.py, deploy/Dockerfile)"] <--> WORKER
```

## 2. Branch Roles & Trust Boundaries

| Component | Branch / Store | Trust Level | Notes |
|---|---|---|---|
| Source code, configs, workflows, UI | `main` | Trusted repo code | Protected target for reviewed code changes |
| Published scanner data | `data` (overlaid by Pages deploy) | Public / Delayed data boundary | Must stay consistent with single atomic manifest (see H-04, H-58) |
| Static Frontend (`docs/`) | `main` → Pages | Untrusted client browser | Never hold broad Git PATs or admin secrets; sanitize all rendered JSON/URLs |
| Worker (`worker/src/index.js`) | Cloudflare | Edge boundary | Server-side auth, strict CORS, cryptographic ETags, fail-closed rate limits |
| Admin realtime (`admin_realtime.py`) | VPS / Docker | Private authenticated | Separate from public delayed snapshot; `deploy/Dockerfile` currently misses `observability.py` and `screener_backtest.py` (H-56) |
| Local preview (`http://localhost:8765`) | Local disk | Dev only | Always verify locally before pushing to GitHub |

## 3. Known Architectural Gaps (Tracked in `docs/audit/finding-register.csv`)
1. **Cross-branch publishing:** `update-site.yml` writes success to `data` but error status / auto-fundamentals can write to `main` (H-04, H-58, M-54).
2. **Snapshot atomicity & delay verification:** `snapshot_pipeline.py` and `breadth_snapshot.py` need strict `observed_at` / `available_at` delay enforcement and atomic manifest switching (H-12, H-55, H-57).
3. **Docker import closure:** `deploy/Dockerfile` omits `observability.py` and `screener_backtest.py` (H-56).
4. **Shared data contracts:** `screener.py`, `ipo_base.py`, `ipo_lists.py`, `companion_signals.py`, and `sector_export.py` currently duplicate OHLCV normalization, EMA seeding, and calendar checks (H-27, H-38, H-49, H-54, M-05, M-12).

## 4. Target Rollback Strategy
- Keep `main` code changes strictly on small, reviewable commits/branches.
- Never overwrite immutable historical snapshots in place; publish new versioned directories behind one manifest pointer.
- Before any remote push, verify locally at `http://localhost:8765` and run offline tests.
