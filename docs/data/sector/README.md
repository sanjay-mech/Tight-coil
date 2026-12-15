# Sector Data Schemas (`docs/data/sector/`)

Generated and refreshed independently by `sector_export.py` from `yfinance` and official NSE feeds.
Every file carries `"asof": "YYYY-MM-DD"` so the UI can show `Sector data as of <date>` and warn when data is older than 3 trading days.

## Files

- **`read.json`**: Market breadth read (`verdict`, `summary_text`, `total_stocks`, `nifty_pct_from_high`, `today` `{ p50, h1, l1, h6, l6, h52, l52 }`, `yday` `{ n1, n6, n52 }`, `read_labels`, and daily `history[]`).
- **`sessions.json`**: Filtered session history (`{ date, label, read, thrust, p50 }`) for the 6M / 1Y daily session squares.
- **`sectors.json`**: Top 7 ranked sectors (`top_sectors[]` with streak, momentum leaders ratio, near-52W ratio, setup count, `1D/1W/1M` returns, support note, score, and top `stocks[]`) plus `lookup_by_symbol` (`{ SYM: { sector, rank, score, in_top7 } }`) for Scanner & Chart cross-links.
- **`rrg.json`**: Relative Rotation Graph coordinates (`weekly` & `daily` timeframes with `dates[]` and `sectors` `{ name: [[rs_ratio, rs_momentum], ...] }`) vs `"Nifty MidSmallcap 400"`.
- **`setups-daily.json`**: Sector-grouped daily setups (`count`, `groups[]` `{ sector, count, in_top7, weekly_only, symbols }`, and `by_symbol` lookup).
- **`setups-weekly.json`**: Weekly setups list (`count`, `items[]` `{ sym, sector, in_top7 }`, `weekly_only_sectors[]`, `top7_weekly_only[]`, and `by_symbol` lookup).
- **`highs-lows.json`**: Fresh intraday highs vs fresh lows across `1M`, `6M`, and `52W` horizons (`{ period, lows, net, highs, yday_net }`).
- **`indices.json`**: All NSE sector indices ranking (`{ rank, delta, was_rank, note, sector, parent_sector, score, near_52w, ret_1d_pct, ret_1w_pct, ret_1m_pct, ret_1y_pct, under_high_pct, up_down }`).
  - **Index Score Formula (0–100)**: Deterministic weighted percentile rank across non-null metrics: `15%` 1W return + `30%` 1M return + `25%` 1Y return + `15%` proximity to 52-week high (`under_high_pct`) + `15%` advance/decline ratio (`adv / (adv + dec)`), normalized to `0–100`. `delta`/`was_rank` are computed only when comparing against an earlier trading day's `asof`.
- **`rs.json`**: Unified NSE universe lookup (`count`, `stocks`: `{ SYM: { name, close, chg_pct, rs, from_52w_pct, sector, parent_sector } }`) powering Stock Finder, Holdings valuation, and Chart Drawer metadata.
- **`news.json`**: Per-symbol latest corporate headlines & announcements (`updated`, `items`: `{ SYM: [[timestamp, headline, source, url], ...] }`) for Holdings.
- **`sector_map.json`**: Canonical mapping from NSE symbol to `{ sector, industry }` (`count`, `industries` `{ industry: parent_sector }`, `symbols` `{ SYM: { sector, industry } }`), keeping Tight-Coil's broad **Sector** filters distinct from fine **Industry** rankings.
- **`leaders.json`**: Sector Leaders aggregate (`asof`, `tracked_count`, `groups: { industries[], sub_industries[], indices[] }`). Each row includes `{ name, parent_sector, count, up_count, rs_avg, ret_1d_pct, ret_1w_pct, ret_1m_pct, ret_3m_pct, flags, all_green, all_red, stocks[] }`.
- **`clusters.json`**: High Clusters ranking (`asof`, `min_stocks`, `top5_industries[]`, `industries[]` `{ name, parent_sector, total, h3m_count, h3m_pct, h3m_symbols[], h1m_count, h1m_pct, h1m_symbols[] }`), measuring stocks closing at 63-bar (3M) and 21-bar (1M) highs.
- **`closes.json`**: Compact 250-day close matrix (`asof`, `scale: 100`, `dates[]`, `symbols[]`, `closes[sym_idx][day_idx]`) storing integer `round(close * 100)` (or `null` before listing) for client-side Breadth Explorer scans.
