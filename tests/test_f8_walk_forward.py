from __future__ import annotations

import walk_forward as wf


def test_f8_walk_forward_folds_are_purged_and_holdout_untouched():
    res = wf.generate_walk_forward_folds(
        total_bars=600,
        train_bars=252,
        val_bars=63,
        step_bars=63,
        embargo_bars=10,
        holdout_bars=126,
    )
    assert res["holdout"] == (474, 600)
    assert len(res["folds"]) >= 2
    for f in res["folds"]:
        tr_s, tr_e = f["train"]
        em_s, em_e = f["embargo"]
        va_s, va_e = f["val"]
        assert tr_e == em_s
        assert em_e - em_s == 10
        assert em_e == va_s
        assert va_e <= 474  # never touches holdout


def test_f8_block_bootstrap_deterministic_and_handles_empty():
    vals = [1.0, 2.0, -0.5, 3.0, 0.5, 1.5] * 6
    a = wf.block_bootstrap_mean_ci(vals, block_size=5, n_boot=400, seed=42)
    b = wf.block_bootstrap_mean_ci(vals, block_size=5, n_boot=400, seed=42)
    assert a == b
    assert a["ci_low"] <= a["mean"] <= a["ci_high"]
    assert a["low_sample_warning"] is False

    empty = wf.block_bootstrap_mean_ci([])
    assert empty["mean"] is None
    assert empty["low_sample_warning"] is True
