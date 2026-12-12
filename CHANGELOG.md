# Changelog

Each code-review fix is mapped to the modified files/functions and covering unit tests in [`test_screener.py`](file:///c:/Users/Sanja/Desktop/tight%20coil/test_screener.py) and `tests/js/tightcoil.test.js`.

## Audit Fixes & Modularization (2026-12-12)

- **A1–A4 Data & Formatting**: Deterministic 0–100 `indices.json` scoring with `parent_sector` and unique ranks; live `1–99` RS percentile recomputation with 60-bar cutoff and `"RS as of <date>"` tooltip; explicit Top 7 Industry vs NSE Index ranking labels/tooltips; unified `docs/formatters.js` (`fmtNum`, `fmtPct`, `fmtScore`) returning `"—"` for missing values.
- **B1–B4 Security & CI**: Locked Cloudflare Worker CORS to `ALLOWED_ORIGIN`, added constant-time auth + D1 IP rate limiting (`10` failures / `15m`) + `15m` admin inactivity auto-lock + `docs/robots.txt`; vendored `lightweight-charts@4.2.1` locally in `docs/vendor/` with inline retry fallback; added `node:test` suite in `tests/js/tightcoil.test.js` wired into both workflows; added overlap-skip, `20m` timeout, stage timings, `scan_status` (`ok`/`slow`/`failed`), and `nse_holidays.json` holiday check.
- **C1–C3 Performance & Repo Hygiene**: Added `deploy-pages.yml` + `MIGRATION.md` on `feature/c1-pages-data-branch`; capped `news.json` to 30 days / 20 items per stock and trimmed unused `summary.json` keys; split `sector.js` (`swing.js`, `journal.js`, `tools.js`) and `app.js` (`share-card.js`) into lazy-loaded modules.
- **D1–D4 Cleanup**: Moved generated symbol lists into `docs/data/lists/`; removed remaining `TODO` in `sector_export.py`; replaced `resample("W-FRI")` with `_resample_weekly_friday_last` to eliminate pandas timedelta deprecation warnings.

## Priority 1 — Data Correctness (`providers.py`)

1. **Daily bar refresh & in-progress `ONE_DAY` bar exclusion**
   - Changed: `last_session_close`, `_strip_in_progress_daily_bar`, `CandleDiskCache.save(..., mtime=...)`, `AngelOneProvider.fetch_ohlcv` in `providers.py`.
   - Fix: Refetch daily bars whenever `cache_mtime < last_session_close(end_dt)` (15:35 IST) instead of weekday arithmetic; never persist today's still-open daily candle to disk cache before close.
   - Test: `test_daily_refresh_uses_mtime_vs_last_session_close_and_skips_after_holiday`

2. **First available bar date persistence for newly listed stocks**
   - Changed: `CandleDiskCache.get_history_start`, `CandleDiskCache.set_history_start`, `AngelOneProvider.fetch_ohlcv`, `YFinanceProvider._plan_fetch`, `YFinanceProvider.prefetch_scan`, `YFinanceProvider.fetch_ohlcv` in `providers.py`.
   - Fix: Persist `history_starts.json` alongside candle caches when backfill returns data starting strictly after the requested lookback window so limited-history stocks do not re-backfill on every scan.
   - Test: `test_newly_listed_symbol_backfills_only_once`

3. **Post-close `15:15` intraday bar refresh guard**
   - Changed: `AngelOneProvider._can_skip_intraday_fetch` in `providers.py`.
   - Fix: Skip post-close refetch of `15:15` intraday bars only when `cache_mtime` is strictly after `15:31` IST of that session.
   - Test: `test_final_15m_bar_refetched_if_cached_before_1531`

4. **CamelCase error payloads & exact rate-limit detection**
   - Changed: `_resp_ok`, `_resp_code`, `_resp_message`, `AngelOneProvider._is_token_error`, `AngelOneProvider._is_rate_limit_error`, `AngelOneProvider._call_get_candle_data` in `providers.py`.
   - Fix: Handle both `status`/`errorcode` and `success`/`errorCode` (uppercased); match rate limits by HTTP status (`403`/`429`) or exact code/message (`AB1010`) instead of `"403"`/`"429"` substrings (preventing false positives on order IDs such as `14032`), preserving `AG8001` re-login.
   - Test: `test_error_handling_camelcase_and_no_substring_rate_limit`

5. **Out-of-hours cleanup, special sessions, and recent-window gap checks**
   - Changed: `sanitize_candles`, `validate_candles` in `providers.py`; `run_scan_once` in `screener.py`.
   - Fix: Drop bars outside `09:15–15:29` and stray single-bar weekends (preserving multi-bar/explicit special sessions) and log dropped counts before validation; fail on intra-session gaps only within the recent window (`recent_sessions_for_gap_check=5` and `recent_bars_for_gap_check=min_bars`), logging warnings for older gaps.
   - Test: `test_validate_candles_drops_ooh_allows_special_session_and_old_gaps`

## Priority 2 — WebSocket, Scan Speed, Batching & Holiday Handling

6. **`TickAggregator` & single in-memory WS forming bar merge (`--ws`)**
   - Changed: `TickAggregator`, `_VerifiedSmartWebSocketV2`, `AngelOneProvider._start_websocket`, `AngelOneProvider._strip_in_progress_intraday_bar`, `AngelOneProvider.fetch_ohlcv` in `providers.py`; pinned `smartapi-python==1.5.5` in `requirements.txt`.
   - Fix: Build forming bars with first-tick open, running H/L, last close, and cumulative-day-volume delta (reset-safe); seed completed bars via REST at bar boundaries without persisting WS forming bars to disk cache; removed duplicate `_apply_ws_tick` call.
   - Test: `test_tick_aggregator_ws_memory_merge_and_sdk_attrs` (includes SDK private-attribute guard for `SmartWebSocketV2`).

7. **Per-bar-boundary intraday skipping, 50-token batch OHLC quotes, and scan telemetry**
   - Changed: `AngelOneProvider.latest_completed_bar_boundary`, `AngelOneProvider._can_skip_intraday_fetch`, `AngelOneProvider._call_get_market_data`, `AngelOneProvider.prefetch_scan`, `AngelOneProvider._rebuild_forming_daily_bar`, `AngelOneProvider.get_scan_stats` in `providers.py`; `CONFIG["rest_bar_delay_seconds"]`, `build_provider`, `run_scan_once`, `main` in `screener.py`.
   - Fix: Poll intraday REST once per completed bar boundary (+ configurable `rest_bar_delay_seconds=5`); batch `getMarketData("OHLC", {"NSE": tokens})` in chunks of `<= 50`; print `REST calls`, `Throttle events`, and elapsed scan time, warning if elapsed exceeds `--interval`.
   - Test: `test_bar_boundary_skip_and_batch_ohlc_quotes`

8. **`YFinanceProvider` batch downloading**
   - Changed: `YFinanceProvider.prefetch_scan`, `YFinanceProvider._extract_ticker_slice` in `providers.py`; `run_scan_once` in `screener.py`.
   - Fix: Batch missing/stale tickers (~40 per `yf.download(..., group_by="ticker", auto_adjust=False, threads=True)`) and write per-symbol caches prior to rule evaluation.
   - Test: `test_yfinance_batch_download_chunks_and_warms_cache`

9. **Failure-aware holiday detection**
   - Changed: `classify_missing_today_bars`, `run_scan_once`, `main` in `screener.py`.
   - Fix: Count per-scan fetch successes vs exceptions; log NSE holiday only when fetches succeed without today's bars; otherwise log first error and force re-login.
   - Test: `test_holiday_detection_distinguishes_errors_from_holidays`

## Priority 3 — Signal Lifecycle, RVol & Parameter Sweep (`screener.py`)

10. **Confirmation tracking in `signals_log.csv`, Telegram forming tags, and first-scan logging**
    - Changed: `RuleEval`, `is_bar_closed_at`, `drop_open_bar`, `append_signals_log`, `build_arg_parser` (`--telegram-confirm`), `main` in `screener.py`.
    - Fix: Persist `confirmed` (`False`/`True`/`faded`) in `signals_log.csv`, update forming rows once bar close passes, tag Telegram alerts `(forming)` vs `(confirmed)` with `--telegram-confirm` follow-ups, and consistently log/alert on the first scan.
    - Test: `test_signals_log_confirmation_and_faded_transitions`

11. **Time-adjusted `RVol` on forming bars**
    - Changed: `compute_same_tod_rvol`, `evaluate_bar_at`, `evaluate_latest_bar`, `format_scan_report`, `run_scan_once` in `screener.py`.
    - Fix: Compute time-of-day cumulative 15m `RVol` over prior 20 sessions; use `RVol` on forming bars for `--volume` and `bonuses["volume"]`, while reporting both `VolX` and `RVol`.
    - Test: `test_tod_rvol_used_on_forming_bars_and_reported`

12. **Parameter grid sweep (`--sweep`) preserving `CONFIG` thresholds**
    - Changed: `SWEEP_GRID`, `run_parameter_sweep`, `build_arg_parser` (`--sweep`), `main` in `screener.py`; `README.md`.
    - Fix: Keep existing `CONFIG` rule thresholds unchanged; add `--sweep` evaluating `contraction_ratio` (`0.70..1.05`) vs `1h` (`2.0..3.5%`) and `15m` (`1.0..1.5%`) coil widths using a chronological First-Half / Second-Half out-of-sample split.
    - Test: `test_parameter_sweep_keeps_config_and_splits_halves`

## Priority 4 — Backtest Realism & Diagnostics (`screener.py`)

13. **Backtest entry timing, cost bps, cooldown dedup, CIs, Nifty excess & gap split**
    - Changed: `CONFIG["backtest"]`, `_bootstrap_mean_ci95`, `_summarize_returns`, `_compute_forward_frame`, `_load_nifty_benchmark`, `_prepare_backtest_frames`, `_evaluate_backtest_windows`, `_format_backtest_section`, `run_backtest_suite`, `run_backtest`, `build_arg_parser`, `main` in `screener.py`.
    - Fix: Added `--entry next_open|close` (default `next_open`), `--cost-bps` (default `10`), per-symbol signal dedup cooldowns (`1d`: 5, `1h`: 8, `15m`: 12), 95% bootstrap CIs with `<30` low-sample warning, Nifty 50 (`^NSEI`) excess return with clean skip when unavailable, survivorship-bias warning + `--historical-symbols`, and intraday `ExclGap` vs `InclGap` returns.
    - Test: `test_backtest_next_open_cost_dedup_ci_nifty_and_overnight_gap_split`

## Priority 5 — Dashboard UX & Reliability (`dashboard.py`, `providers.py`)

14. **Resource caching, fragment auto-refresh, config drift, SRI & fallbacks**
    - Changed: `load_or_refresh_scrip_master` in `providers.py`; `_get_cached_provider`, `config_differs`, `resolve_universe`, `evals_to_dataframe`, `near_misses_to_dataframe`, `coiling_watchlist_to_dataframe`, `render_screenshot_controls`, `_render_symbol_chart_panel`, `main` in `dashboard.py`.
    - Fix: Added `@st.cache_resource` provider caching and date-keyed in-memory scrip master caching; replaced blocking `time.sleep` + `st.rerun()` with `@st.fragment(run_every=...)`; stored `runtime_cfg` in `scan_state` and disabled stale `PASS`/`FAIL` badges when sidebar rules change; pinned `html2canvas@1.4.1` SHA-384 SRI integrity hash; added fallback to cached `fno_symbols.txt` / default list with warning on NSE fetch failure; surfaced `Status` (`Forming`/`Confirmed`) and `RVol` columns.
    - Test: `test_dashboard_config_drift_fno_fallback_rvol_columns_and_scrip_cache`

## Security & Dependency Pinning

15. **Log secret redaction & pinned requirements**
    - Changed: `SecretRedactionFilter`, `register_secret`, `install_secret_redaction_filter` in `providers.py`; `setup_logging` in `screener.py`; `requirements.txt`.
    - Fix: Attached redaction filter to root, screener, provider, HTTP, and SmartAPI loggers to mask API keys, JWTs (`Bearer ...`), TOTP secrets/codes, PINs, feed tokens, and Telegram bot tokens; pinned all dependencies in `requirements.txt`.
    - Test: `test_secret_redaction_filter_masks_credentials_and_tokens`

## Native Sector Desk Integration (`docs/`, `tools/`, `sector_export.py`)

16. **Unified Sectors, RRG Rotation, Swing Setups, Journal, Holdings & Tools**
    - Changed: `docs/index.html`, `docs/app.js`, `docs/style.css`, added `docs/sector.js`, `docs/sector-rrg.js`, `tools/convert_sector_reference.py`, `docs/data/sector/*`, `sector_export.py`, `export_site.py`, `.github/workflows/update-site.yml`.
    - Fix: Integrated Sector Desk inside Tight-Coil's single-page shell (sidebar nav, 5-slot mobile bottom bar + "More" sheet, unified theme & global search, shared starred watchlist & Chart Inspector drawer with RS/Setup cross-links and native RS/52W fallback panel for stocks outside the 600-symbol chart cache, no external broker links). Added `--include-sector` / `--sector-only` in `export_site.py` + Mon–Fri `19:15 IST` (`13:45 UTC`) cron step.
    - Tests: `test_sector_export_parsers_and_lookup`, `test_sector_reference_schemas_and_join`

17. **Fresh Young IPO `1D` evaluation (`>= 20` daily bars) & Full 2,613-Stock Cache Hardening**
    - Changed: `CONFIG["min_daily_ipo_bars"]` (`60 -> 20`), `_detect_wedge_breakout`, `evaluate_bar_at`, `evaluate_latest_bar` in `screener.py`; `fetch_nse_all_equity_symbols` (`EQ + BE`), `CandleDiskCache.is_empty_cooled_down`, `CandleDiskCache.mark_empty_checked`, `YFinanceProvider._plan_fetch` in `providers.py`; `export_site.py`; `.github/workflows/update-site.yml`; `docs/app.js`.
    - Fix: Enabled adaptive breakout/baseline windows on `1d` down to `20` bars so recently listed Young IPOs (like `ZETWERK` listed `23-OCT-2026`, `34` bars) evaluate cleanly instead of skipping `< 61` bars; expanded All NSE Equities to `EQ + BE` (`2,613` symbols) and prevented off-hours full `5d`/`14d` re-downloads and repeated dead-ticker polling.
    - Tests: `test_young_ipo_20_to_35_daily_bars_evaluated_for_watchlist_and_breakout`, `test_yfinance_premarket_skips_redundant_recent_fetch`

18. **Performance & Housekeeping Pass (Lazy Loading, Data Trimming, Legacy Cleanup, Disclaimers & CI Gate)**
    - Changed: `docs/index.html`, `docs/app.js`, `docs/alerts.js`, `docs/sector.js`, `docs/style.css`, `export_site.py`, `docs/data/summary.json`, `docs/data/charts/*.json`, `.github/workflows/update-site.yml`, `.github/workflows/update-sector-data.yml`, `requirements-ci.txt`, `README.md`, `test_screener.py`; moved `dashboard.py`, `app_launcher.py`, `TightCoilScreener.spec` to `legacy/`.
    - Fix: Lazy-loaded `sector.js`, `sector-rrg.js`, and sector JSONs only when needed with in-memory caching and deduplicated chart fetches (`state.chartFetchPromises`) + preloads for first screen; trimmed `summary.json` (`941.1 KB -> 295.3 KB`) and compact `c2` columnar chart JSONs with precomputed EMA200 & `0.05` tick rounding (`37.75 MB -> 9.61 MB`); centralized `TightCoilAlerts.EXPORT_DISCLAIMER` across share cards, copy-link, CSVs, and Holdings/Journal exports (toast-only on TradingView copy-symbols); removed unused `.tag-dry`/`.pos-tag`/`.sd-holdings-panel` CSS; added pytest CI gate to both workflows.
    - Tests: `test_chart_trimming_round_trip_preserves_ema200_levels_and_rsi`, `test_export_disclaimer_leading_filter_and_ci_workflows`

19. **Liquid MCap > Rs 300 Cr Universe Filter (`providers.py`, `export_site.py`, `docs/`)**
    - Changed: `providers.py`, `export_site.py`, `liquid_mcap_300_symbols.txt`, `docs/index.html`, `docs/app.js`, `test_screener.py`.
    - Fix: Replaced the 2,613-stock raw NSE EQ/BE universe with active NSE `EQ/BE` equities having Market Cap `> Rs 300 Cr` and 30d avg daily turnover `>= Rs 1 Cr` (plus F&O and Young IPOs) to keep liquid small/mid/large caps while trimming microcap noise; labeled sidebar toggle `Liquid >300Cr`.
    - Tests: `test_fetch_nse_liquid_mcap_symbols_and_resolve_export_universe`
