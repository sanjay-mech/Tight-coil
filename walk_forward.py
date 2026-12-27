"""F8: Purged walk-forward split generator & seeded block-bootstrap CI.

Separates training, embargo, validation, and an untouched final holdout window
so parameter sensitivity checks never leak future labels across folds.
"""
from __future__ import annotations

import math
import random
from typing import Any, Dict, List, Optional, Sequence


def generate_walk_forward_folds(
    total_bars: int,
    *,
    train_bars: int = 252,
    val_bars: int = 63,
    step_bars: int = 63,
    embargo_bars: int = 10,
    holdout_bars: int = 126,
) -> Dict[str, Any]:
    """Build rolling purged walk-forward folds plus untouched final holdout indices."""
    n = int(total_bars)
    ho = max(0, int(holdout_bars))
    usable_end = n - ho
    if usable_end < int(train_bars) + int(embargo_bars) + int(val_bars):
        return {
            "schema_version": "f8.v1",
            "total_bars": n,
            "holdout": (max(0, usable_end), n) if ho > 0 else None,
            "folds": [],
        }

    folds: List[Dict[str, Any]] = []
    train_start = 0
    while True:
        train_end = train_start + int(train_bars)
        val_start = train_end + int(embargo_bars)
        val_end = val_start + int(val_bars)
        if val_end > usable_end:
            break
        folds.append({
            "fold": len(folds),
            "train": (train_start, train_end),
            "embargo": (train_end, val_start),
            "val": (val_start, val_end),
        })
        train_start += max(1, int(step_bars))

    return {
        "schema_version": "f8.v1",
        "total_bars": n,
        "holdout": (usable_end, n) if ho > 0 else None,
        "embargo_bars": int(embargo_bars),
        "folds": folds,
    }


def block_bootstrap_mean_ci(
    values: Sequence[Optional[float]],
    *,
    block_size: int = 5,
    n_boot: int = 2000,
    seed: int = 42,
    alpha: float = 0.05,
    min_sample_warning: int = 30,
) -> Dict[str, Any]:
    """Deterministic seeded moving-block bootstrap confidence interval for mean."""
    clean = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    n = len(clean)
    if n == 0:
        return {
            "n": 0,
            "mean": None,
            "ci_low": None,
            "ci_high": None,
            "seed": int(seed),
            "n_boot": int(n_boot),
            "block_size": int(block_size),
            "low_sample_warning": True,
        }

    bs = max(1, min(int(block_size), n))
    rng = random.Random(int(seed))
    boot_means: List[float] = []
    n_blocks = math.ceil(n / bs)
    for _ in range(int(n_boot)):
        sample: List[float] = []
        while len(sample) < n:
            start = rng.randint(0, max(0, n - bs))
            sample.extend(clean[start : start + bs])
        sample = sample[:n]
        boot_means.append(sum(sample) / n)

    boot_means.sort()
    lo_idx = max(0, int(math.floor((alpha / 2.0) * len(boot_means))))
    hi_idx = min(len(boot_means) - 1, int(math.floor((1.0 - alpha / 2.0) * len(boot_means))))
    return {
        "n": n,
        "mean": round(sum(clean) / n, 4),
        "ci_low": round(boot_means[lo_idx], 4),
        "ci_high": round(boot_means[hi_idx], 4),
        "seed": int(seed),
        "n_boot": int(n_boot),
        "block_size": bs,
        "low_sample_warning": n < int(min_sample_warning),
    }
