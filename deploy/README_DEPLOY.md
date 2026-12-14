# Stage 8: VPS Deployment Plan, Hardening, DNS/CORS & Apps Script Review

---

## 1. Mumbai / India VPS Comparison & Sizing
- **Minimum Spec**: **1 vCPU, 1 GB RAM, 20 GB SSD** (in-memory `RealtimeCandleEngine` + `AdminLiveScanner` for ~613 symbols uses ~120–180 MB RAM; Python 3.13 + Nginx stay under ~300 MB total).
- **Scale-Up Path**:
  - **1 GB → 2 GB RAM** if expanding real-time streaming from `F&O + YoungIPO` (613 symbols) to all `1,798` priority symbols across 2–3 WebSocket connections.
  - **2 GB → 4 GB RAM / 2 vCPU** only if running full historical parquet caching + multi-user admin analytics on the same host.

| Provider (Mumbai Region) | Plan | Specs | Price | Trade-offs |
|---|---|---|---|---|
| **Oracle Cloud Free Tier (`ap-mumbai-1`)** | Always Free Ampere | Up to 4 ARM vCPU, 24 GB RAM, 200 GB | **₹0** | Often hits "Out of Capacity" in Mumbai; requires card verification |
| **Linode / Akamai (Mumbai)** | Nanode 1 GB | 1 vCPU, 1 GB RAM, 25 GB SSD, 1 TB | **$5.00/mo** (~₹450 + taxes) | Predictable billing, native Mumbai DC |
| **Vultr (Mumbai / Delhi NCR)** | Regular / High Perf | 1 vCPU, 512 MB–1 GB RAM, 10–25 GB | **$2.50–$6.00/mo** | $2.50 tier (512 MB) is tight; $5–$6 (1 GB NVMe) recommended |
| **AWS Lightsail (`ap-south-1` Mumbai)** | $5 Bundle | 2 vCPU, 512 MB–1 GB RAM, 20–40 GB | **$5.00/mo** | Mumbai transfer caps are halved vs US/EU |

**Why no Redis or PostgreSQL?**
A single-process Python service holds ~613 live symbols and rolling 15m/1h/1d/1w candles in <180 MB RAM, and snapshots/signals are small JSON/CSV files. Adding Redis or PostgreSQL would consume ~250–400 MB RAM and add extra backup/patching surfaces with zero benefit at this scale.

---

## 2. Cloudflare DNS / Proxy & CORS Settings
1. **DNS**: Add an `A` record for `admin-api.<your-domain>` pointing to your VPS IPv4, **Proxied (Orange Cloud)** enabled.
2. **SSL/TLS**: Set Cloudflare SSL/TLS mode to **Full (strict)** with either Let's Encrypt on the VPS (`certbot`) or a Cloudflare Origin Certificate.
3. **CORS**: Configured in `ALLOWED_ORIGINS=https://trade-matrix.pages.dev` (plus `http://localhost:8765` only in `.env.dev`). Unknown origins receive no `Access-Control-Allow-Origin` header.

---

## 3. Manual Server Setup, Secrets, Deploy, Rollback & Backup
*(Never paste secrets into chat or commit `.env.*` files to Git.)*

1. **Provision & Harden Ubuntu 24.04 VPS**:
   ```bash
   sudo adduser deploy && sudo usermod -aG sudo,docker deploy
   sudo ufw default deny incoming && sudo ufw default allow outgoing
   sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
   # Disable password SSH login in /etc/ssh/sshd_config:
   # PasswordAuthentication no
   # PermitRootLogin no
   sudo systemctl restart ssh
   ```
2. **Install Docker & Clone Repo**:
   ```bash
   git clone https://github.com/sanjay-mech/Tight-coil.git /opt/tradematrix
   cd /opt/tradematrix
   cp deploy/.env.example deploy/.env.prod
   chmod 600 deploy/.env.prod
   # Edit deploy/.env.prod locally on the VPS with your secrets
   ```
3. **Start & Verify**:
   ```bash
   DEPLOY_ENV=prod docker compose -f deploy/docker-compose.yml up -d --build
   curl -fsS http://127.0.0.1:8080/healthz
   ```
4. **Automated Deploy & Rollback**:
   - **Deploy**: `git pull --ff-only origin main && DEPLOY_ENV=prod docker compose -f deploy/docker-compose.yml up -d --build`
   - **Rollback**: `git checkout rollback/pre-stage-8 && DEPLOY_ENV=prod docker compose -f deploy/docker-compose.yml up -d --build`
5. **Backup & Restore Test**:
   - Back up `deploy/.env.prod` (encrypted offline), `instrument_master.json`, `signals_log.csv`, and `backups/` daily.
   - **Restore test**: extract backup into `/tmp/restore_test`, verify `python -c "import instrument_master as im; im.validate_master_payload(...)"` and `curl -fsS http://127.0.0.1:8080/readyz` return `200`.

---

## 4. Review of Existing Google Apps Script Scheduler (Recommendations Only)
Reviewed your existing Apps Script trigger (`triggerWorkflow` / `setupTrigger` running every 30 min):
1. **Token storage**: Already stored securely in `PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN')` — **good**.
2. **Failure alerting**: Already emails `Session.getEffectiveUser().getEmail()` on `code !== 204` — **good**; consider also alerting on `UrlFetchApp.fetch` thrown exceptions (`try/catch`).
3. **NSE holiday handling**: Currently checks only `dow > 5` and `09:10–16:05 IST` (no NSE holiday list). **Recommended fix**: store `nse_holidays` JSON in Script Properties (or skip known dates) so Apps Script does not dispatch unnecessary GitHub Actions runs on market holidays (the workflow itself also skips via `nse_holidays.json`).
4. **Overlap protection**: `LockService.getScriptLock().tryLock(5000)` can prevent two Apps Script executions overlapping; GitHub Actions `update-site.yml` also now checks in-progress `workflow_dispatch` runs and serializes via `concurrency`.
5. **Timing drift**: Google Apps Script `everyMinutes(30)` triggers have documented ±10–15 minute scheduling jitter. **Recommended fix**: keep `09:10–16:05 IST` wide enough (already done), and never rely on Apps Script for sub-minute timing.
