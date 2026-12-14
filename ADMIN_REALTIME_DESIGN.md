# Stage 5: Admin Real-Time Kotak Neo VPS Architecture & Risk Decision Guide

> **Decision Required Before Storing Any Secrets:** Do not place live Kotak Neo credentials or `KOTAK_TOTP_SECRET` on any server until you choose between **Option A (Daily Manual Login)** and **Option B (Unattended TOTP on VPS)** below.

---

## 1. Regulatory & Static-IP Verification (Official Sources)
Based on **SEBI Circular `SEBI/HO/MIRSD/MIRSD-PoD/P/CIR/2025/0000013`** (Feb 4, 2025; full implementation April 1, 2026), **NSE `NSE/INSP/77559`**, and **Kotak Neo Trade API official documentation**:
- **Order Execution APIs** (`place_order`, `modify_order`, `cancel_order`): **Mandatory Static IP Whitelisting** (up to 2 IPv4 addresses, changeable once per 7 days; session login IP must match order IP) + Exchange Algo ID tagging.
- **Data & Auth APIs** (Login/Auth, Reports, Historical/Intraday Data, **WebSocket `SFeed` live market-data streams**): **Exempt from static IP registration** for read-only market data.
- **Implication for TradeMatrix**: Because TradeMatrix performs **read-only market-data streaming and scanning** (no order placement), a static IP is **not mandated** by Kotak Neo for `SFeed`. However, hosting on a single VPS with a fixed IP is still recommended for connection stability and IP reputation.

---

## 2. Single Upstream Connection Topology
```
[Kotak Neo SFeed WebSocket] (1 upstream connection, max 5 allowed/account)
           │  (normalized & validated ticks, batched <= 100/call)
           ▼
[VPS Python Service: admin_realtime.py]
  ├─► RealtimeCandleEngine (1W, 1D, 1H, 15M; IST + nse_holidays.json; marks incomplete bars)
  ├─► AdminLiveScanner (reuses screener.py CONFIG & evaluate_symbol_timeframe unchanged)
  ├─► TelegramAlertRouter
  │     ├─► Real-time Forming/Confirmed/Faded ─► Private Chat ONLY (TELEGRAM_PRIVATE_CHAT_ID)
  │     └─► Delayed (>= 6 min)               ─► Public Channel (@tradematricx)
  └─► Admin HTTP API (Bearer ADMIN_API_SECRET enforced server-side)
        └─► docs/hashvika.html (Admin Portal: "REAL-TIME (ADMIN)")
```

---

## 3. Daily Login Flow & Secrets Comparison

### Option A — Daily Manual 08:50 IST Login *(Lower Risk)*
- **Flow**: At ~08:50 IST, you enter your 6-digit TOTP (from your authenticator app) into the Admin Portal or SSH prompt once per day. The VPS calls `totp_login` → `totp_validate(mpin)` and holds the resulting session `access_token` / `neo_fin_key` **in RAM only**.
- **Secrets on VPS**: `KOTAK_CONSUMER_KEY`, `KOTAK_MOBILE`, `KOTAK_UCC`, `KOTAK_MPIN`, `ADMIN_API_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_PRIVATE_CHAT_ID`.
- **TOTP Secret on VPS?**: **No** (stays on your phone).

### Option B — Unattended Auto-Login *(Higher Convenience, Higher Risk)*
- **Flow**: A 08:50 IST systemd timer on the VPS generates the 6-digit TOTP via `pyotp.TOTP(KOTAK_TOTP_SECRET).now()` and authenticates automatically.
- **Secrets on VPS**: Everything in Option A **plus** `KOTAK_TOTP_SECRET`.
- **Risk**: Anyone gaining root/env access to the VPS has both MPIN and TOTP seed for your Kotak Neo account (even if order placement is unused, the API app shares account credentials). Mitigation: restrict API app permissions to read-only if supported, lock down SSH to key-only auth, keep `chmod 600` env file outside Git, and never log secrets (`SecretRedactionFilter`).
