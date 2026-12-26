# TradeMatrix Upgrade Plan (14 Batches)

Baseline SHA: `6579cd84ac73472c5526a28de16d97a821efee35` (`main`).  
Rule: **No existing source/config/workflow file is edited without explicit owner approval for that batch.** Local preview (`http://localhost:8765`) runs before any push to GitHub.

## Batch Overview

| Batch | Priority | Focus | Primary Gate / Acceptance | Est. (d) | Status |
|---:|:---:|---|---|---:|:---:|
| 01 | P0 | Read-only revalidation + `docs/audit/` register, file hashes, architecture & plan | 138 findings registered once; zero code modified | 1–2 | Complete (docs only) |
| 02 | P0 | Security, Worker auth/ETag/rate-limit, URL/HTML safety, Dockerfile closure, history/dep scans | Offline security tests pass; Dockerfile COPY complete | 4–6 | Awaiting approval |
| 03 | P0 | Time/calendar, OHLCV validator, tick delta, cache freshness, no BSE fallback | Prefix invariance & invalid-bar rejection tests | 4–6 | Pending |
| 04 | P0 | Shared indicator & Tight-coil formula engine, EMA seed, coil ref, RVOL | Golden numerical fixtures match across modules | 3–4 | Pending |
| 05 | P0 | Point-in-time universe, midrank RS ties, breadth alignment, sector score, RRG, burst | Permutation invariance & empty-universe fail-closed | 4–5 | Pending |
| 06 | P0 | MM as-of & coverage, Market Banner, participant OI, TPBI & Nifty range | No future leakage; low-coverage suppresses zone | 2–3 | Pending |
| 07 | P0 | IPO Base gaps/expiry/risk, IPO lists as-of/raw cutoffs/history, list perf | Raw precision checks; immutable snapshots | 3–4 | Pending |
| 08 | P1 | Companion setups validation, RS-required gates, disjoint HTF windows | Positive/negative fixtures per rule | 1–2 | Pending |
| 09 | P0 | Shared backtest engine, gap-excluded/MDD/MAE, portfolio ledger, walk-forward | Cash/entry sizing, stop-first, purged splits | 4–6 | Pending |
| 10 | P0 | Strict JSON manifest, delay guard, single data-branch publisher, Telegram target, CI | Snapshot-only isolated; fail-closed delay guard | 3–5 | Pending |
| 11 | P1 | Frontend safety, poller 304/stale, shared helpers, desktop/mobile preview | Zero raw HTML sinks; 304 refreshes staleness | 3–4 | Pending |
| 12 | P1/P2 | Approved optional educational features (F1–F11) | Feature-flagged behind config | TBD | Deferred |
| 13 | P0 | Full offline test suite, parity fixtures, perf baseline vs after | All required tests pass; skips documented | 2–3 | Pending |
| 14 | P0 | Final audit, rollback drill, release candidate | Separate approval required before push/deploy | 1 | Pending |

## Owner Decisions Required Before Code Changes
1. **EMA seed:** Keep legacy `ewm` as `v1` and add SMA-seeded `vNext` alongside? *(Recommended: yes)*
2. **Coil denominator & contraction:** Pre-breakout coil close, keeping `< 1.05` active (`<= 0.85` experimental)? *(Recommended: yes)*
3. **Short-history label:** Strictly `short_history` under 210 bars unless listing date verified? *(Recommended: yes)*
4. **RS cohorts:** Midrank ties, singleton = `null` (or labelled neutral `50`), separate mature (`251`) vs emerging (`64+`)? *(Recommended: yes)*
5. **MM coverage:** Require `>= 80%` valid observed pairs; suppress zone below? *(Recommended: yes)*
6. **IPO Base age/volume:** Enforce `max_age_days=60` and `min_bars_for_scan=5` for all symbols? *(Recommended: yes)*
7. **Backtest costs:** Keep existing repo charge table as labelled assumption until current broker rates confirmed? *(Recommended: yes)*
8. **Public delay policy:** Confirm exact permitted delay `D` (e.g., `5 min`) and data-license scope.
9. **Optional features (F1–F11):** Defer to Batch 12 after P0 fixes.

## Verification Spot-Checks Completed in Batch 01 (Read-Only on `6579cd84`)
- `docs/data/charts/KALYANI.json` on `main`: contains no `Infinity` or `NaN` tokens (H-39 still open to verify on `data` branch).
- `docs/data/charts/CUBEXTUB.json`: not present on `main` (M-43 remains open on `data` branch archive).
- `deploy/Dockerfile`: confirmed `COPY` line omits `observability.py` and `screener_backtest.py` (H-56 **reproduced**).
- `mm_config.json`: `active_metric` is `"mm_up_pct"` (M-01 remains a latent fallback bug).
