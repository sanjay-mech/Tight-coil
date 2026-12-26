# TradeMatrix · Tight-Coil NSE Momentum-Breakout Screener

Delayed / EOD multi-timeframe (`1w`, `1d`, `1h`, `15m`) momentum-breakout screener for NSE (India) equities using **Yahoo Finance (`yfinance`)** by default, with **Angel One SmartAPI** (`--provider angelone`) also supported for local/admin runs.

## Setup & Installation

```bash
pip install -r requirements.txt
```

## Getting Angel One SmartAPI Credentials

1. Log in to the [Angel One SmartAPI Portal](https://smartapi.angelone.in/) using your Angel One client credentials.
2. Create a new **Trading / Historical API App** to obtain your **API Key**.
3. Enable **TOTP** under your SmartAPI / Angel One profile settings and copy the **TOTP Secret Key** (the Base32 manual setup string, not the 6-digit code).
4. Set the required environment variables (never store them in code or commit them):

### PowerShell (Windows)
```powershell
$env:ANGEL_API_KEY="your_api_key"
$env:ANGEL_CLIENT_CODE="your_client_code"
$env:ANGEL_PIN="your_4_digit_pin"
$env:ANGEL_TOTP_SECRET="your_base32_totp_secret"
```

### Optional Telegram Alerts
```powershell
$env:TELEGRAM_BOT_TOKEN="your_bot_token"
$env:TELEGRAM_CHAT_ID="your_chat_id"
```

## Usage

Run a single scan across all three timeframes (`15m`, `1h`, `1d`) with near-misses:
```powershell
python screener.py --once --near --tf "15m,1h,1d"
```
*(Note: In PowerShell, wrap `"15m,1h,1d"` in quotes because unquoted `,1d` is parsed by PowerShell as decimal `1`.)*

Run continuously during NSE market hours (Mon–Fri, `09:15–15:30` IST) every 180s (using `yfinance` by default, or add `--provider angelone`):
```powershell
python screener.py --near --tf "15m,1h,1d"
```

Other useful flags:
- `--provider angelone` — use Angel One SmartAPI (requires the env vars above)
- `--provider yfinance` — use Yahoo Finance (`.NS`, `auto_adjust=False`, default)
- `--closed-only` — drop the still-forming latest bar (handles `15:15–15:30` 1h bar & `15:30` daily close)
- `--volume` — require latest bar volume `> 1.5x` 20-bar average (uses time-of-day cumulative 15m `RVol` on forming bars)
- `--symbols my_list.txt` — load custom symbols (`#` comments supported)
- `--refresh-fno [path]` — download current NSE F&O underlyings from NSE's `fo_mktlots.csv`
- `--refresh-cache` — force re-download of cached ScripMaster and historical candles
- `--ws` — enable Phase 2 `SmartWebSocketV2` live tick updates for forming bars
- `--asof "2026-12-02 13:15"` — replay a historical scan at a past IST timestamp
- `--backtest` — evaluate 1, 3, 5, 10-bar forward returns and max drawdown on `1d` and `1h`
- `--sweep` — run parameter grid sweep (`contraction_ratio` 0.70..1.05, `1h` coil width 2.0..3.5%, `15m` coil width 1.0..1.5%) with a **First-Half (H1) / Second-Half (H2) split** (pick candidate parameters on H1 and verify stability out-of-sample on H2 before editing `CONFIG`)
- `--always` — scan even outside NSE market hours
- `--telegram` — send Telegram alerts for new signals (tags `(forming)` vs `(confirmed)`)
- `--telegram-confirm` — send Telegram follow-up messages when a forming signal confirms or fades at bar close

## Legacy Desktop App & Streamlit Dashboard (`legacy/`)

The older local Streamlit dashboard (`legacy/dashboard.py`), WebView wrapper (`legacy/app_launcher.py`), and PyInstaller spec (`legacy/TightCoilScreener.spec`) have been moved to `legacy/`. The primary web UI lives in `docs/`.

To still run the legacy Streamlit dashboard locally:
```powershell
streamlit run legacy/dashboard.py
```

### Legacy Windows `.exe` (optional)

If rebuilt from `legacy/TightCoilScreener.spec`, `dist\TightCoilScreener.exe` supports:
- **Desktop App mode (default)**: Opens the Streamlit dashboard inside Edge WebView2 (`cache/`, `signals_log.csv`, `fno_symbols.txt` saved next to the `.exe`).
- **Terminal CLI mode**: Pass CLI flags directly, e.g.:
  ```powershell
  .\dist\TightCoilScreener.exe --cli --once --near --tf "15m,1h,1d"
  .\dist\TightCoilScreener.exe --cli --backtest
  ```
- **Rebuild**:
  ```powershell
  pyinstaller --noconfirm --clean legacy/TightCoilScreener.spec
  ```

## Configuration

All rule thresholds, lookbacks, contraction metrics, rate-limit parameters, and cache settings are centralized in `CONFIG` at the top of `screener.py`.

## Static Website on Cloudflare Pages (`trade-matrix.pages.dev`)

You can publish a free, auto-updated web dashboard with interactive **TradingView Lightweight Charts** directly from `docs/` via GitHub Actions:

1. **Generate data locally (optional test)**:
   ```powershell
   python export_site.py --output-dir docs/data
   ```
   Preview locally before pushing:
   ```powershell
   python -m http.server 8765 -d docs
   ```
   Then open `http://localhost:8765`.
2. **Push to GitHub** (`main` branch), making sure `.github/workflows/update-site.yml`, `export_site.py`, `requirements-ci.txt`, and `docs/` are committed.
3. **Enable GitHub Pages**: In your GitHub repo go to **Settings → Pages → Build and deployment**:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main`, folder: `/docs` → click **Save**
4. **Enable Workflow Write Access**: Go to **Settings → Actions → General → Workflow permissions**, select **Read and write permissions**, and save.
5. **Optional Telegram Breakout Alerts in GitHub Actions**:
   - Create a bot via `@BotFather` on Telegram and get your `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
   - In your GitHub repo go to **Settings → Secrets and variables → Actions → New repository secret** and add:
     - `TELEGRAM_BOT_TOKEN`
     - `TELEGRAM_CHAT_ID`
   - Never commit tokens in code or files. When both secrets are set, `export_site.py` sends a Telegram summary (symbol, timeframe, close, breakout level, stop, risk%) whenever NEW breakouts appear vs the previous run; when unset, alerts are skipped silently.
112. **Trigger & Automate**:
    - **Intraday Scanner** (`.github/workflows/update-site.yml`): runs Mon–Fri every 30 minutes via Google Apps Script (`workflow_dispatch`) during NSE market hours (`09:15–16:00 IST`, plus `08:55 IST` pre-market digest) with `timeout-minutes: 20`, overlap-skip, NSE holiday skip (`nse_holidays.json`), `scan_status` (`ok`/`slow`/`failed`) reporting, and `git pull --rebase` retry. Scans NSE **F&O**, **Young IPO** (<1 year), and the **Liquid Universe** (MCap > ₹300 Cr and > ₹1 Cr daily traded value) stored in `docs/data/lists/`.
    - **Evening Sector Job** (`.github/workflows/update-sector-data.yml`): runs Mon–Fri at `19:00 IST` (`13:30 UTC`), skips NSE holidays via `nse_holidays.json`, and runs `python sector_export.py` to refresh `docs/data/sector/*.json`.
    - **Web Views**:
      - **Scanner** (`1W/1D/1H/15M`, `All / F&O / Young IPO`, Market Read strip, Leading Sectors filter, clickable Industry `#Rank` badges)
      - **Sectors** (Market Read, Last Sessions heatmap, Top 7 Industries & strongest stocks, Fresh Highs/Lows, 107-row NSE Sector Indices ranking)
      - **Sector Leaders** (Industries, Sub-industries, and Sector Indices with 1D/1W/1M/3M equal-weight returns, Table & SVG Treemap Heat Map)
      - **High Clusters** (Industries ranked by % of stocks at 3M & 1M highs)
      - **Breadth Explorer** (lazy-loaded Web Worker gain scanner over 250-day `closes.json` with shareable `?bx_*` URLs)
      - **Rotation (RRG)** (interactive Daily/Weekly Relative Rotation Graph across All Broad Sectors & All Fine Industries)
      - **Swing Setups**, **Trade Journal** (`localStorage` + R-multiple equity curve), **Tools** (Stock Finder & Position Size Calculator)
    - **Scoring & RS Formulas**:
      - **NSE Index Score (0–100)**: percentile-ranked weighted blend of `1W (15%)`, `1M (30%)`, `3M (25%)`, `1Y (15%)`, and `52W-high proximity (15%)`, tie-broken deterministically by `1M`, `1W`, and name.
      - **Stock RS Rating (1–99)**: percentile across tracked stocks using weighted `3M (40%) + 6M (20%) + 9M (20%) + 12M (20%)` returns (requires >= 60 bars; `< 60` bars displays `"—"`).
    - **Admin Portal & Data Branch**:
      - Admin portal lives at `docs/hashvika.html` (excluded via `noindex` + `docs/robots.txt`; see `ADMIN_DEPLOY.md` for GitHub PAT or Cloudflare Worker + D1 setup with `ALLOWED_ORIGIN` and rate limiting).
      - See `MIGRATION.md` for the optional `data` branch + `deploy-pages.yml` GitHub Actions setup keeping `main` code-only.

## Running Tests

Python test suite:
```bash
python -m pytest -q
```

JavaScript (Node) test suite:
```bash
node --test tests/js/*.test.js
```

---

## Architecture & Data-Flow Diagram

```
[Google Apps Script (30m Mon-Fri IST)] ──► [GitHub Actions: update-site.yml]
                                                │  (yfinance + screener.py, skips nse_holidays.json)
                                                ├─► data branch (summary.json, charts/, lists/)
                                                │       └─► deploy-pages.yml ─► Cloudflare Pages (trade-matrix.pages.dev)
                                                ├─► Delayed Snapshots (PUBLIC_DELAYED_ENABLED=false by default)
                                                │       └─► Cloudflare R2 (after >= 360s server delay) ─► ETag poller
                                                └─► Public Telegram (@tradematricx, delayed only)

[Private VPS (Optional / Future)]
  [Kotak Neo SFeed / Angel One WS] ──► [admin_realtime.py]
                                          ├─► /api/admin/realtime (Bearer auth, CORS locked, REAL-TIME (ADMIN))
                                          └─► Private Telegram chat ONLY (Forming / Confirmed / Faded)
```

---

## Component Status Matrix

| Component | Status |
|---|---|
| Public static screener & Cloudflare Pages deploy (`deploy-pages.yml`) | **implemented and tested** |
| Delayed snapshot pipeline, ETag poller & R2 uploader (`PUBLIC_DELAYED_ENABLED=false`) | **implemented and tested** *(waiting for written permission & R2 bucket setup to enable)* |
| Accurate data status labels (`STATIC`, `DELAYED`, `STALE`, `HISTORICAL`, `REAL-TIME (ADMIN)`) | **implemented and tested** |
| Provider-independent market-data layer (`AngelOneLiveAdapter`, `KotakNeoProvider`) | **implemented but not tested with real credentials** |
| Admin real-time candle engine, live scanner, validation & Telegram router (`admin_realtime.py`) | **implemented but not tested with real credentials** |
| Instrument master, universe mapping & safe refresh/rollback (`instrument_master.py`) | **implemented and tested** *(live broker master fetch waiting for broker access)* |
| VPS Docker/Nginx deployment (`deploy/`) | **needs manual setup** *(local HTTP/health/CORS tested; Docker build not run on Windows host)* |
| Commercial public data feed (replacing `yfinance` for public redistribution) | **not implemented** *(waiting for licensing decision)* |

---

## Monitoring, Secret Rotation & Rollback
- **Observability (`observability.py`)**: Structured JSON logs with `correlation_id` and `SecretRedactionFilter`, `MetricsRegistry` (`provider_connected`, `tick_age_s`, `subscription_count`, `scan_duration_s`, `snapshot_age_s`, `rate_limit_blocked`), and alerts (`STALE_DATA`, `STALE_TICK`, `FEED_DISCONNECT`, `SCAN_FAILED`, `DEPLOY_FAILED`).
- **Health Checks**: `/healthz` (liveness, returns `503` during `SIGTERM` shutdown) and `/readyz` (readiness).
- **Secret Rotation**: Rotate `ADMIN_API_SECRET`, `TELEGRAM_BOT_TOKEN`, `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`, and broker API keys quarterly (or immediately on suspected exposure). Update `deploy/.env.prod` on the VPS (outside Git) and GitHub Actions Secrets, then restart containers. Never paste secrets into chat or commit `.env.*` files.
- **Rollback**: Each stage has a preserved rollback branch (`rollback/pre-stage-2` through `rollback/pre-stage-9`). To roll back code, check out the target rollback branch and redeploy.
- **CDN Integrity Note**: All frontend JS (`lightweight-charts`, `app.js`, `sector.js`, `status-badge.js`, `snapshot-poller.js`) is self-hosted in `docs/`. Only Google Fonts CSS (`fonts.googleapis.com/css2`) is external (varies per User-Agent so SRI hashes are not applicable).

---

## Licensing & Public-Display Checklist (Questions for a Qualified Professional)
1. **Market-Data Redistribution**: `yfinance` and NSE Bhavcopy/broker feeds forbid public redistribution without an exchange/vendor license. Confirm whether an NSE Data & Analytics (DotEx) agreement or Twelve Data Business/Commercial plan is required before enabling `PUBLIC_DELAYED_ENABLED=true`.
2. **Investment-Advice Boundary**: Confirm whether rule-based `Entry` / `Stop` / `Target` fields, Position Size Helper, and `@tradematricx` alerts remain within educational exemptions under SEBI regulations with the current disclaimers.
3. **Static IP & Algo Registration**: Confirm that read-only market data (`SFeed` / `SmartWebSocketV2`) remains exempt from SEBI static-IP order-execution rules if no order endpoints are ever called.

---

## Measured Load-Test Results (Mocked / Local Hardware)
Measured on `Windows-11-10.0.26200-SP0 | 4 CPUs | Python 3.14.5` against local `ThreadingHTTPServer` (`summary.json`, 80% `304 Not Modified` / 20% `200 OK`, 32 worker threads):
- **100 clients**: `0.288s`, `347.5 req/s`, `p50=35.91ms`, `p95=47.35ms`, `0` errors
- **500 clients**: `0.633s`, `789.7 req/s`, `p50=36.86ms`, `p95=50.16ms`, `0` errors
- **1,000 clients**: `1.115s`, `896.5 req/s`, `p50=32.19ms`, `p95=45.61ms`, `0` errors
- **2,500 clients**: `3.005s`, `831.9 req/s`, `p50=37.18ms`, `p95=50.96ms`, `0` errors
- **5,000 clients**: `6.357s`, `786.6 req/s`, `p50=34.13ms`, `p95=67.19ms`, `0` errors
- **Live scan cycle** (`AdminLiveScanner` across `613` symbols × 1 TF × 240 bars): `6.629s`
- **Provider failure recovery** (`KotakNeoProvider` drop → backoff → resubscribe `613` symbols): `30.86ms` (`recovery_ok=true`)

*(These measure local Python/mock throughput only and do not constitute a production multi-user SLA claim.)*

---

## Known Limitations & Cleanup Proposals (Pending Approval)
- **Known Limitations**:
  - `1w, 1d, 1h` scan across `1,798` priority symbols takes ~19m 21s via `yfinance`, so sub-6-minute public refreshes require either `tier_1a` (`F&O + YoungIPO`) or a faster licensed feed.
  - Docker Compose build/up was not run locally (`docker` not installed on this Windows machine).
- **Cleanup Proposals (NOT deleted — awaiting your approval)**:
  1. Remove or archive `legacy/` (`dashboard.py`, `app_launcher.py`, `TightCoilScreener.spec`) if no longer used.
  2. Split `streamlit`, `streamlit-lightweight-charts`, `plotly`, and `pywebview` out of `requirements.txt` into `legacy/requirements-legacy.txt` (`requirements-ci.txt` already excludes them).

---

## Security, Repo Hygiene & Tests
- **Environment variables**: Copy [.env.example](.env.example) to `.env` for local runs. Never commit real tokens or keys.
- **GitHub Actions**: All third-party actions in `.github/workflows/` are pinned to full 40-char commit SHAs, workflows default to `permissions: contents: read` (write scopes granted only on data-publishing jobs), and `concurrency` + `timeout-minutes` are enforced.
- **Dependabot**: `.github/dependabot.yml` opens weekly PRs for `pip` and `github-actions` updates.
- **CSV safety**: `signals_log.csv` neutralizes spreadsheet formula-injection prefixes (`=`, `@`, `\t`, `\r`, and non-numeric `+`/`-`).
- **Tests**: All Python tests live under `tests/` (`python -m pytest -q`) and JS tests under `tests/js/` (`node --test tests/js/*.test.js`).


