# Admin & Visitor Analytics Setup (Cloudflare Workers + D1 — Free Tier)

Your **Admin Portal** is at `docs/admin.html` (`https://sanjay-mech.github.io/Tight-coil/admin.html`).
You can use it right now in **Local Preview Mode**, or connect it to Cloudflare's free Workers + D1 backend in ~5 minutes for **real global visitor counts, active users, sponsor click tracking, and instant Telegram/sponsor publishing**.

---

## 1. Deploy the Backend (Cloudflare Free Tier)

Requires Node.js and a free Cloudflare account (`100,000 requests/day` + `100,000 D1 writes/day` free).

```bash
cd worker

# 1. Login once to Cloudflare
npx wrangler login

# 2. Create the free SQLite D1 database (copy the returned database_id)
npx wrangler d1 create tightcoil-analytics
```

Paste the returned `database_id` into `worker/wrangler.toml`:
```toml
database_id = "YOUR_COPIED_DATABASE_ID"
```

Create the tables & set your private Admin password (stored encrypted on Cloudflare — never in git):

```bash
# 3. Create tables inside remote D1
npx wrangler d1 execute tightcoil-analytics --remote --file=schema.sql

# 4. Set your private Admin password (choose any strong password/passphrase)
npx wrangler secret put ADMIN_SECRET

# 5. Deploy Worker and copy the printed https://tightcoil-admin-api.<your-subdomain>.workers.dev URL
npx wrangler deploy
```

---

## 2. Connect the Frontend (`docs/config.js`)

Paste your deployed Worker URL into `docs/config.js` and push to GitHub:

```js
window.TIGHTCOIL_CONFIG = {
  apiBase: "https://tightcoil-admin-api.YOUR-SUBDOMAIN.workers.dev",
};
```

*(You can also test immediately by entering the Worker URL + your `ADMIN_SECRET` directly on `admin.html`!)*
