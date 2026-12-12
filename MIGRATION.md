# GitHub Pages & Data Branch Migration Plan (C1)

This guide moves generated scanner/sector data (`docs/data/summary.json`, `docs/data/charts/*`, `docs/data/sector/*`, `signals_log.csv`, and symbol lists) off `main` onto a dedicated `data` branch, keeping `main` for application code only.

No git history is rewritten, no force-push is used, and `main` keeps its existing fallback until you switch Pages over.

---

## 1. One-Time Seed of the `data` Branch

Run these non-destructive commands once from a clean local clone of `main`:

```bash
git checkout main
git pull origin main
git checkout -b data
git push -u origin data
git checkout main
```

---

## 2. Switch GitHub Pages Source to GitHub Actions

1. Open your repository on GitHub: **Settings -> Pages**.
2. Under **Build and deployment -> Source**, change from **Deploy from a branch** to **GitHub Actions**.
3. Merge `feature/c1-pages-data-branch` into `main` (via PR or `git merge feature/c1-pages-data-branch`).
4. In the **Actions** tab, run **Deploy Tight-Coil to GitHub Pages** (`deploy-pages.yml`) once (or push any commit to `main` / `data`).
   - `deploy-pages.yml` combines `docs/` from `main` with `docs/data/` from `data` and publishes via `actions/upload-pages-artifact` + `actions/deploy-pages`.
   - `update-site.yml` and `update-sector-data.yml` push generated data updates to `origin/data` via a temporary worktree, never committing 440+ data files to `main`.

---

## 3. Verification Before / After Switching

- Confirm `Deploy Tight-Coil to GitHub Pages` completes with a green status and outputs the live `https://sanjay-mech.github.io/Tight-coil/` URL.
- Open the live site and check **Scanner**, **Sectors**, **Chart Inspector**, and **Signals Log** load cleanly.

---

## 4. Rollback Plan

If you ever need to revert:

1. Open **Settings -> Pages -> Source** and switch back to **Deploy from a branch** (`main` / `/docs`).
2. Nothing on `main` was force-pushed or deleted, so the previous branch-based site is immediately restored.
