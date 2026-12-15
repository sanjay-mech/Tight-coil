# Task H: Track-Record Expectancy Report (Research Only)

## Assumptions & Methodology
- **Entry**: Bar close at signal timestamp (`compute_signal_outcomes` in `export_site.py`).
- **Stop-Loss**: Coil low at trigger (`sl_px`, fallback 4% below entry).
- **Target**: `entry + 2 * (entry - sl)` (`2R`).
- **Window & Tie-Breaker**: 7 trading sessions forward; if both SL and Target hit in the same bar, `SL HIT` wins conservatively.
- **Costs**: Site summary uses **0.00% gross**; net sensitivity below deducts **0.20%** round-trip slippage/statutory estimate per trade.

## Overall Expectancy
- **Gross (0% cost)**: `n=52` resolved, `11` targets vs `41` stops, Win Rate `21.2%`, Expectancy `-0.365R`
- **Net (0.20% cost)**: Expectancy `-0.590R`

### Breakdown by Timeframe (Net)
| Bucket | Resolved (n) | Targets | Stops | Win Rate | Expectancy (R) | Caveat |
|---|---:|---:|---:|---:|---:|---|
| 15m | 34 | 6 | 28 | 17.6% | -0.736R | n >= 30 |
| 1d | 1 | 1 | 0 | 100.0% | +1.960R | Small sample (n < 30) |
| 1h | 17 | 4 | 13 | 23.5% | -0.447R | Small sample (n < 30) |
| 1w | 0 | 0 | 0 | - | - | Small sample (n < 30) |

### Breakdown by Market Regime (Net)
| Bucket | Resolved (n) | Targets | Stops | Win Rate | Expectancy (R) | Caveat |
|---|---:|---:|---:|---:|---:|---|
| unlogged (pre-Task G) | 52 | 11 | 41 | 21.2% | -0.590R | n >= 30 |

### Breakdown by RS-Rating Bucket (Net)
| Bucket | Resolved (n) | Targets | Stops | Win Rate | Expectancy (R) | Caveat |
|---|---:|---:|---:|---:|---:|---|
| RS 60-79 | 19 | 4 | 15 | 21.1% | -0.646R | Small sample (n < 30) |
| RS < 60 | 11 | 2 | 9 | 18.2% | -0.664R | Small sample (n < 30) |
| RS >= 80 | 21 | 5 | 16 | 23.8% | -0.475R | Small sample (n < 30) |
| unrated | 1 | 0 | 1 | 0.0% | -1.123R | Small sample (n < 30) |

### Breakdown by Industry Rank (Net)
| Bucket | Resolved (n) | Targets | Stops | Win Rate | Expectancy (R) | Caveat |
|---|---:|---:|---:|---:|---:|---|
| Rank 8-20 | 11 | 2 | 9 | 18.2% | -0.705R | Small sample (n < 30) |
| Rank > 20 | 34 | 8 | 26 | 23.5% | -0.511R | n >= 30 |
| Top 7 | 6 | 1 | 5 | 16.7% | -0.694R | Small sample (n < 30) |
| unranked | 1 | 0 | 1 | 0.0% | -1.345R | Small sample (n < 30) |

## Walk-Forward Split (Overfitting Check)
- **H1 (Oldest 50%)**: `n=32`, Expectancy `-0.274R`, Win Rate `31.2%`
- **H2 (Newest 50%)**: `n=20`, Expectancy `-1.094R`, Win Rate `5.0%`

> **Overfitting Warning**: Any filter suggested from buckets with `n < 30` (or without consistent H1 & H2 out-of-sample stability) is prone to overfitting. Scanner `CONFIG` rules remain unchanged pending your explicit approval.
