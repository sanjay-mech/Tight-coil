# Admin & Visitor Analytics Setup

Your **Admin Portal** is at `docs/hashvika.html` (`https://sanjay-mech.github.io/Tight-coil/hashvika.html`).

---

## Option 1: Publish Telegram & Sponsors with ONLY Your GitHub Account (No New Accounts Needed)

1. Open GitHub -> **Settings** -> **Developer settings** -> **Personal access tokens** -> **Fine-grained tokens** -> **Generate new token**.
2. Set a **short expiration** (e.g., 30 or 90 days) and select Repository access: **Only select repositories** -> pick **`Tight-coil`**.
3. Under **Permissions -> Repository permissions**, set **Contents** to **Read and write** (leave all other permissions at No access) -> Generate and copy the token.
4. Open `hashvika.html` -> stay on the **GitHub Account (Easy)** tab -> paste the token -> **Sign In with GitHub**.
   - Tokens are kept **only in memory** (never saved to `localStorage` or `sessionStorage`) and automatically cleared on Sign Out or after 15 minutes of inactivity.
   - Every change you save commits directly to `docs/data/promotions.json` and goes live on GitHub Pages in ~1 minute.

### Optional: Real Visitor Counts Using Your Existing Google/Gmail Account
1. Create a free Google Analytics 4 property at `analytics.google.com` using your Gmail and copy your **Measurement ID** (`G-XXXXXXXXXX`).
2. Paste it into `docs/config.js` as `gaId: "G-XXXXXXXXXX"` and push to GitHub.
   - Real-time users, daily/monthly visitors, and Telegram/sponsor clicks (`promo_click`) track automatically.

---

## Option 2: Live Multi-User Stats Inside `hashvika.html` (Cloudflare Workers + D1 — Free Tier)

If you want global visitor counters rendered **inside `hashvika.html` itself** (instead of Google Analytics), create a free Cloudflare account (`100,000` free D1 writes/day) and run:

```bash
cd worker
npx wrangler login
npx wrangler d1 create tightcoil-analytics
# Paste the returned database_id into worker/wrangler.toml
npx wrangler d1 execute tightcoil-analytics --remote --file=schema.sql
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put ALLOWED_ORIGIN   # e.g. https://sanjay-mech.github.io
npx wrangler deploy
```

> **CORS & Rate Limiting**: `ALLOWED_ORIGIN` defaults strictly to `https://sanjay-mech.github.io` if omitted (never `*`). Other origins are rejected on `POST` and `/api/admin/*` routes. Failed admin logins are rate-limited to **10 attempts per IP per 15 minutes** in D1 (`admin_rate_limits`).

Then paste your printed Worker URL into `docs/config.js` (`apiBase`) or into the **Cloudflare Worker** tab on `hashvika.html`.
