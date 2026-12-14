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
