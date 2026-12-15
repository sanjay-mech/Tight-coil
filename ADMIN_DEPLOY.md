# Admin & Visitor Analytics Setup

Your **Admin Portal** is at `docs/hashvika.html` (`https://trade-matrix.pages.dev/hashvika.html`).
It is excluded from search indexing via `<meta name="robots" content="noindex,nofollow">`, `docs/robots.txt`, and `X-Robots-Tag: noindex, nofollow` in `docs/_headers`.

---

## Option 1 (Recommended): Cloudflare Worker + D1 (+ Optional Cloudflare Access)

Keeping repository-write credentials off the browser is the safest setup:
- Your browser signs in with `ADMIN_SECRET` (or sits behind **Cloudflare Access** Zero-Trust login on `/hashvika.html`).
- The Worker holds a narrowly scoped `GITHUB_PAT` as a Cloudflare Secret and only allows writing `docs/data/promotions.json` (`/api/admin/publish-promotions`) or dispatching `update-site.yml` with `telegram_test: true` (`/api/admin/telegram-test`).

```bash
cd worker
npx wrangler login
npx wrangler d1 create tightcoil-analytics
# Paste the returned database_id into worker/wrangler.toml
npx wrangler d1 execute tightcoil-analytics --remote --file=schema.sql
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put ALLOWED_ORIGIN   # https://trade-matrix.pages.dev
npx wrangler secret put GITHUB_PAT       # fine-grained PAT scoped only to Tight-coil Contents: Read/write + Actions: Read/write
npx wrangler deploy
```

> **CORS & Rate Limiting**: `ALLOWED_ORIGIN` must be set to `https://trade-matrix.pages.dev` (never `*`). Failed admin logins are rate-limited to **10 attempts per IP per 15 minutes** in D1 (`admin_rate_limits`).

Then paste your Worker URL into `docs/config.js` (`apiBase`) or into the **Cloudflare Worker** tab on `hashvika.html`.

---

## Option 2: Direct GitHub Token Fallback (In-Memory Only)

If you have not deployed the Cloudflare Worker yet:
1. Open GitHub -> **Settings** -> **Developer settings** -> **Personal access tokens** -> **Fine-grained tokens** -> **Generate new token**.
2. Set a **short expiration** (e.g., 30 days) and select **Only select repositories** -> **`Tight-coil`**.
3. Under **Permissions -> Repository permissions**, set **Contents** to **Read and write** (and **Actions: Read and write** only if using **Send test message**).
4. Open `https://trade-matrix.pages.dev/hashvika.html` -> **GitHub Account** tab -> paste the token -> **Sign In with GitHub**.
   - Tokens are kept **only in JS memory** (never `localStorage` or `sessionStorage`) and cleared on Sign Out or after 15 minutes of inactivity.

---

### Optional: Visitor Counts via Google Analytics 4
1. Create a GA4 property at `analytics.google.com` and copy your **Measurement ID** (`G-XXXXXXXXXX`).
2. Add `gaId: "G-XXXXXXXXXX"` in `docs/config.js` and push to `main`.
