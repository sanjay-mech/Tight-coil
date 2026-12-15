# Task S: Official NSE Bhavcopy & 52-Week Report Evaluation

## 1. Official Files & Existing Parsers
`sector_export.py` already includes two parsers for NSE's public archive CSVs:
- **`parse_bhavcopy_csv(text)`** ([sector_export.py#L68-L100](file:///c:/Users/Sanja/Desktop/tight%20coil/sector_export.py#L68-L100)): Reads `SYMBOL`, `SERIES` (`EQ`/`BE`/`BZ`/`SM`), `OPEN_PRICE`, `HIGH_PRICE`, `LOW_PRICE`, `CLOSE_PRICE`, `TTL_TRD_QNTY`, `TURNOVER_LACS`, `DELIV_PER`.
- **`parse_52w_high_low_csv(text)`** ([sector_export.py#L101-L130](file:///c:/Users/Sanja/Desktop/tight%20coil/sector_export.py#L101-L130)): Reads NSE's daily 52-week high/low CSV to extract aggregate `h52` and `l52` counts.

### Format & Publication Details *(Status: Needs live NSE verification on CI/VPS)*
- **CM UDiFF Bhavcopy / `sec_bhavdata_full.csv`**: Published on NSE archives after market close (~18:00–19:30 IST on trading days). Contains OHLC, total traded quantity, turnover, series, and delivery % (in `sec_bhavdata_full.csv`).
- **Terms of Use**: NSE's website Terms of Use restrict automated scraping and commercial redistribution; public redistribution requires appropriate NSE data licensing.

## 2. Intraday-Basis vs. Close-Basis Highs/Lows
- **Current (`yfinance` closes)**: `sector_export.py` stores `Close` only (`sector_1d_closes.parquet`), so `h1/l1`, `h6/l6`, `h52/l52` are **close-basis** (`cur_close >= max(prev_closes)`).
- **Bhavcopy Intraday-Basis**: Using daily `HIGH_PRICE` and `LOW_PRICE`, a stock makes a new `N`-day intraday high when `today_high >= max(prior_N_days_high)`.
- **Corporate-Action Caveat**: NSE Bhavcopy prices are **unadjusted** for splits and bonuses. A 2:1 split makes `today_high` ~50% lower than `prior_251d_high`, falsely suppressing new-high counts and triggering false new-lows unless adjusted using NSE's corporate-action factor (or `yfinance` adjusted series).

## 3. Recommendation
- **Keep `yfinance` as primary multi-day adjusted history** for 1M/6M/52W rolling windows and RS calculations until corporate-action adjustment is built for raw Bhavcopy.
- **Use NSE Bhavcopy / 52W report as EOD cross-check & turnover source** (feeding `data_quality.py` `reference_close_map` and Task B average traded value) once NSE fetch reliability and licensing terms are confirmed.
- **Impact on Task D**: Bhavcopy is end-of-day only (~18:30+ IST) and does **not** replace intraday breadth refreshes (Task D).
