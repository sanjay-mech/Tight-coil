# NSE Tight-Coil Momentum-Breakout Screener

Real-time multi-timeframe (`15m`, `1h`, `1d`) momentum-breakout screener for NSE (India) equities using **Yahoo Finance (`yfinance`)** by default, with **Angel One SmartAPI** (`--provider angelone`) also supported.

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

Run a single live scan across all three timeframes (`15m`, `1h`, `1d`) with near-misses:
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

## Dashboard

Launch the interactive Streamlit dashboard (multi-timeframe tables, near-misses, Plotly candlestick + EMA + coil-box chart inspector, rule checklist, `signals_log.csv` viewer, and backtest runner):
```powershell
streamlit run dashboard.py
```

## Standalone Windows `.exe`

A standalone single-file Windows desktop application is built at `dist\TightCoilScreener.exe`:
- **Desktop App mode (default)**: Double-click `TightCoilScreener.exe` to open the full interactive dashboard inside its own native Windows application window (Edge WebView2, no external browser tab required). Cache and logs (`cache/`, `signals_log.csv`, `fno_symbols.txt`) are saved alongside the `.exe`.
- **Terminal CLI mode**: Pass CLI flags directly, e.g.:
  ```powershell
  .\dist\TightCoilScreener.exe --cli --once --near --tf "15m,1h,1d"
  .\dist\TightCoilScreener.exe --cli --backtest
  ```
- **Rebuild**:
  ```powershell
  pyinstaller --noconfirm --clean TightCoilScreener.spec
  ```

## Configuration

All rule thresholds, lookbacks, contraction metrics, rate-limit parameters, and cache settings are centralized in `CONFIG` at the top of `screener.py`.

## Static Website on GitHub Pages (`github.io`)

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
6. **Trigger & Automate**: Go to **Actions → Update Tight-Coil Screener Site → Run workflow** once immediately. Afterwards:
   - Intraday scanner (`export_site.py --output-dir docs/data`) runs every 15 minutes during weekday NSE hours (`09:15–16:00 IST`) and commits updates to `docs/data/` and `signals_log.csv`.
   - Evening EOD Sector Data refresh (`export_site.py --sector-only --output-dir docs/data`) runs Mon–Fri at `19:15 IST` (`13:45 UTC`) so intraday scans stay fast.
   - To re-seed `docs/data/sector/*.json` from `/reference/sector-desk/`, run `python tools/convert_sector_reference.py`. To refresh public NSE feeds (Bhavcopy prices, `allIndices`, corporate announcements) locally, run `python export_site.py --sector-only --output-dir docs/data`.
   - Web dashboard features: **Scanner** (`1W/1D/1H/15M`, `All / F&O / Young IPO`, Market Read strip, Leading Sectors filter, clickable Sector `#Rank` badges), **Watchlist** (Coiling setups + local Holdings & Corporate Announcements), **Sectors** (Market Read, Last Sessions heatmap, Top 7 sectors & strongest stocks, Fresh Highs/Lows, NSE Indices ranking), **Rotation** (interactive Daily/Weekly RRG canvas), **Swing Setups** (Daily & Weekly setups by sector), **Trade Journal** (`localStorage` + R-multiple equity curve + JSON import/export), **Tools** (Stock Finder & unified Position Size Calculator synced with Chart Inspector), **How it works** drawer, `"?"` header tooltips, `Ctrl+K` / `Esc` search, CSV export, `NSE:SYMBOL` watchlist copy, and mobile cards (`<= 960px`).

## Running Tests

```bash
python -m pytest -v
```
