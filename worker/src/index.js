const DEFAULT_PROMOTIONS = {
  telegram: {
    enabled: true,
    id: "tg-tradematricx",
    badge: "TELEGRAM",
    title: "Get Live Tight-Coil Breakout Alerts on @tradematricx",
    subtitle: "Instant 1W / 1D / 1H / 15M NSE setups & daily close wraps free on Telegram.",
    ctaText: "Join Channel",
    url: "https://t.me/tradematricx",
    theme: "yellow",
  },
  sponsors: [],
};

function istDayString(nowMs = Date.now()) {
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

const ADMIN_RATE_WINDOW_SEC = 15 * 60;
const ADMIN_RATE_MAX_FAILURES = 10;

function allowedOriginList(env) {
  const configured = String((env && env.ALLOWED_ORIGIN) || "").trim();
  if (!configured || configured === "*") return [];
  return configured
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "*");
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const allowed = allowedOriginList(env);
  if (!allowed.length) return false;
  return allowed.includes(origin);
}

function corsHeaders(env, request) {
  const reqOrigin = request && request.headers ? request.headers.get("Origin") : "";
  const allowedList = allowedOriginList(env);
  const allowVal = reqOrigin && allowedList.includes(reqOrigin) ? reqOrigin : "";
  const headers = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
  if (allowVal) {
    headers["Access-Control-Allow-Origin"] = allowVal;
  }
  return headers;
}

function jsonResp(data, status, env, request, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(env, request),
      ...extraHeaders,
    },
  });
}

function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function isAuthorized(request, env) {
  const secret = String(env.ADMIN_SECRET || "").trim();
  if (!secret) return false;
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  return constantTimeEquals(auth.slice(7).trim(), secret);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

async function readPromotions(env) {
  const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'promotions'").first();
  if (!row || !row.value) return DEFAULT_PROMOTIONS;
  try {
    const parsed = JSON.parse(row.value);
    return {
      telegram: { ...DEFAULT_PROMOTIONS.telegram, ...(parsed.telegram || {}) },
      sponsors: Array.isArray(parsed.sponsors) ? parsed.sponsors : [],
    };
  } catch {
    return DEFAULT_PROMOTIONS;
  }
}

function sanitizePromotions(payload) {
  const tgIn = (payload && payload.telegram) || {};
  const allowedThemes = new Set(["yellow", "cyan", "mint"]);
  const cleanUrl = (u, fallback = "") => {
    const s = String(u || "").trim();
    if (!s) return fallback;
    if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
    return fallback;
  };
  const telegram = {
    enabled: Boolean(tgIn.enabled),
    id: String(tgIn.id || "tg-tradematricx").slice(0, 48),
    badge: String(tgIn.badge || "TELEGRAM").slice(0, 24),
    title: String(tgIn.title || DEFAULT_PROMOTIONS.telegram.title).slice(0, 140),
    subtitle: String(tgIn.subtitle || "").slice(0, 200),
    ctaText: String(tgIn.ctaText || "Join Channel").slice(0, 32),
    url: cleanUrl(tgIn.url, "https://t.me/tradematricx"),
    theme: allowedThemes.has(tgIn.theme) ? tgIn.theme : "yellow",
  };
  const rawSponsors = Array.isArray(payload && payload.sponsors) ? payload.sponsors : [];
  const sponsors = rawSponsors.slice(0, 12).map((sp, idx) => ({
    id: String((sp && sp.id) || `sponsor-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || `sponsor-${idx + 1}`,
    enabled: Boolean(sp && sp.enabled),
    badge: String((sp && sp.badge) || "SPONSOR").slice(0, 24),
    name: String((sp && sp.name) || "").slice(0, 60),
    title: String((sp && sp.title) || "").slice(0, 120),
    subtitle: String((sp && sp.subtitle) || "").slice(0, 180),
    ctaText: String((sp && sp.ctaText) || "Visit").slice(0, 30),
    url: cleanUrl(sp && sp.url, ""),
    theme: allowedThemes.has(sp && sp.theme) ? sp.theme : "cyan",
  })).filter((sp) => sp.name || sp.title);
  return { telegram, sponsors };
}

async function ensureRateLimitTable(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS admin_rate_limits (
       ip_hash TEXT PRIMARY KEY,
       failures INTEGER NOT NULL DEFAULT 0,
       window_start INTEGER NOT NULL
     )`
  ).run();
}

async function checkAdminRateLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
  const ipHash = await sha256Hex(ip);
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    await ensureRateLimitTable(env);
    const row = await env.DB.prepare(
      "SELECT failures, window_start FROM admin_rate_limits WHERE ip_hash = ?"
    ).bind(ipHash).first();
    if (row && nowSec - Number(row.window_start || 0) < ADMIN_RATE_WINDOW_SEC) {
      if (Number(row.failures || 0) >= ADMIN_RATE_MAX_FAILURES) {
        const retryAfter = Math.max(1, ADMIN_RATE_WINDOW_SEC - (nowSec - Number(row.window_start)));
        return { limited: true, ipHash, retryAfter };
      }
    }
  } catch (err) {
    console.warn(JSON.stringify({ event: "rate_limit_read_error", msg: String(err && err.message || err) }));
  }
  return { limited: false, ipHash, retryAfter: 0 };
}

async function recordAdminAuthFailure(ipHash, path, env) {
  const nowSec = Math.floor(Date.now() / 1000);
  let nextFailures = 1;
  try {
    await ensureRateLimitTable(env);
    const row = await env.DB.prepare(
      "SELECT failures, window_start FROM admin_rate_limits WHERE ip_hash = ?"
    ).bind(ipHash).first();
    if (row && nowSec - Number(row.window_start || 0) < ADMIN_RATE_WINDOW_SEC) {
      nextFailures = Number(row.failures || 0) + 1;
      await env.DB.prepare(
        "UPDATE admin_rate_limits SET failures = ? WHERE ip_hash = ?"
      ).bind(nextFailures, ipHash).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO admin_rate_limits (ip_hash, failures, window_start) VALUES (?, 1, ?)
         ON CONFLICT(ip_hash) DO UPDATE SET failures = 1, window_start = excluded.window_start`
      ).bind(ipHash, nowSec).run();
    }
  } catch (err) {
    console.warn(JSON.stringify({ event: "rate_limit_write_error", msg: String(err && err.message || err) }));
  }
  console.warn(JSON.stringify({
    event: "admin_auth_failed",
    path,
    ip_hash: ipHash,
    failures: nextFailures,
    ts: new Date().toISOString(),
  }));
}

async function clearAdminAuthFailures(ipHash, env) {
  try {
    await env.DB.prepare("DELETE FROM admin_rate_limits WHERE ip_hash = ?").bind(ipHash).run();
  } catch {}
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      if (!isOriginAllowed(request, env)) {
        return jsonResp({ ok: false, error: "Origin not allowed" }, 403, env, request);
      }
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    if ((request.method === "POST" || path.startsWith("/api/admin")) && !isOriginAllowed(request, env)) {
      console.warn(JSON.stringify({ event: "origin_rejected", path, origin: request.headers.get("Origin") || "" }));
      return jsonResp({ ok: false, error: "Origin not allowed" }, 403, env, request);
    }

    if (path === "/api/health" && request.method === "GET") {
      return jsonResp({ ok: true, time: new Date().toISOString() }, 200, env, request);
    }

    if (path === "/api/public" && request.method === "GET") {
      const promos = await readPromotions(env);
      return jsonResp(
        {
          telegram: promos.telegram.enabled ? promos.telegram : { ...promos.telegram, enabled: false },
          sponsors: (promos.sponsors || []).filter((s) => s.enabled && s.url),
        },
        200,
        env,
        request
      );
    }

    if (path === "/api/track" && request.method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400, env, request);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const day = istDayString();
      const isoNow = new Date().toISOString();
      const type = String(body.type || "visit");

      if (type === "click") {
        const promoId = String(body.promoId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
        if (promoId) {
          await env.DB.prepare(
            `INSERT INTO promo_clicks (promo_id, day, clicks) VALUES (?, ?, 1)
             ON CONFLICT(promo_id, day) DO UPDATE SET clicks = clicks + 1`
          )
            .bind(promoId, day)
            .run();
        }
        return jsonResp({ ok: true }, 200, env, request);
      }

      const rawId = String(body.vid || request.headers.get("CF-Connecting-IP") || "anon");
      const ua = String(request.headers.get("User-Agent") || "").slice(0, 64);
      const vHash = await sha256Hex(`${rawId}|${ua}`);

      const ins = await env.DB.prepare(
        `INSERT INTO seen_visitors (day, visitor_hash, last_seen) VALUES (?, ?, ?)
         ON CONFLICT(day, visitor_hash) DO UPDATE SET last_seen = excluded.last_seen`
      )
        .bind(day, vHash, nowSec)
        .run();

      // Count newly inserted visitor rows vs repeat visits in same day cleanly
      const existingCheck = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM seen_visitors WHERE day = ?"
      )
        .bind(day)
        .first();
      const dayUnique = Number((existingCheck && existingCheck.cnt) || 0);

      await env.DB.prepare(
        `INSERT INTO daily_stats (day, views, unique_visitors, updated_at) VALUES (?, 1, ?, ?)
         ON CONFLICT(day) DO UPDATE SET views = views + 1, unique_visitors = ?, updated_at = ?`
      )
        .bind(day, dayUnique, isoNow, dayUnique, isoNow)
        .run();

      // Prune seen_visitors older than 30 days opportunistically
      if (Math.random() < 0.05) {
        const cutoffSec = nowSec - 30 * 86400;
        await env.DB.prepare("DELETE FROM seen_visitors WHERE last_seen < ?").bind(cutoffSec).run();
      }
      void ins;
      return jsonResp({ ok: true }, 200, env, request);
    }

    if (path === "/api/admin/stats" && request.method === "GET") {
      const rl = await checkAdminRateLimit(request, env);
      if (rl.limited) {
        return jsonResp(
          { ok: false, error: "Too many failed attempts. Try again later." },
          429,
          env,
          request,
          { "Retry-After": String(rl.retryAfter) }
        );
      }
      if (!isAuthorized(request, env)) {
        await recordAdminAuthFailure(rl.ipHash, path, env);
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env, request);
      }
      await clearAdminAuthFailures(rl.ipHash, env);
      const nowSec = Math.floor(Date.now() / 1000);
      const today = istDayString();
      const weekStart = istDayString(Date.now() - 6 * 86400 * 1000);

      const [activeRow, todayRow, totalsRow, weekRow, dailyRows, clickRows, promos] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS cnt FROM seen_visitors WHERE last_seen >= ?")
          .bind(nowSec - 15 * 60)
          .first(),
        env.DB.prepare("SELECT views, unique_visitors FROM daily_stats WHERE day = ?").bind(today).first(),
        env.DB.prepare(
          "SELECT COALESCE(SUM(views), 0) AS total_views, COALESCE(SUM(unique_visitors), 0) AS sum_unique FROM daily_stats"
        ).first(),
        env.DB.prepare(
          "SELECT COALESCE(SUM(views), 0) AS views_7d, COALESCE(SUM(unique_visitors), 0) AS unique_7d FROM daily_stats WHERE day >= ?"
        )
          .bind(weekStart)
          .first(),
        env.DB.prepare(
          "SELECT day, views, unique_visitors FROM daily_stats ORDER BY day DESC LIMIT 14"
        ).all(),
        env.DB.prepare(
          "SELECT promo_id, COALESCE(SUM(clicks), 0) AS total_clicks, COALESCE(SUM(CASE WHEN day = ? THEN clicks ELSE 0 END), 0) AS today_clicks FROM promo_clicks GROUP BY promo_id ORDER BY total_clicks DESC"
        )
          .bind(today)
          .all(),
        readPromotions(env),
      ]);

      const clicksList = (clickRows && clickRows.results) || [];
      const totalClicks = clicksList.reduce((acc, r) => acc + Number(r.total_clicks || 0), 0);

      return jsonResp(
        {
          ok: true,
          generatedAt: new Date().toISOString(),
          stats: {
            activeNow15m: Number((activeRow && activeRow.cnt) || 0),
            todayViews: Number((todayRow && todayRow.views) || 0),
            todayUnique: Number((todayRow && todayRow.unique_visitors) || 0),
            weekViews: Number((weekRow && weekRow.views_7d) || 0),
            weekUnique: Number((weekRow && weekRow.unique_7d) || 0),
            totalViews: Number((totalsRow && totalsRow.total_views) || 0),
            totalUnique: Number((totalsRow && totalsRow.sum_unique) || 0),
            totalClicks,
            dailyChart: ((dailyRows && dailyRows.results) || []).reverse(),
            clicksByPromo: clicksList,
          },
          promotions: promos,
        },
        200,
        env,
        request
      );
    }

    if (path === "/api/admin/promotions" && request.method === "POST") {
      const rl = await checkAdminRateLimit(request, env);
      if (rl.limited) {
        return jsonResp(
          { ok: false, error: "Too many failed attempts. Try again later." },
          429,
          env,
          request,
          { "Retry-After": String(rl.retryAfter) }
        );
      }
      if (!isAuthorized(request, env)) {
        await recordAdminAuthFailure(rl.ipHash, path, env);
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env, request);
      }
      await clearAdminAuthFailures(rl.ipHash, env);
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400, env, request);
      }
      const clean = sanitizePromotions(body);
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES ('promotions', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind(JSON.stringify(clean), nowIso)
        .run();

      return jsonResp({ ok: true, updatedAt: nowIso, promotions: clean }, 200, env, request);
    }

    if (path === "/api/admin/publish-promotions" && request.method === "POST") {
      const rl = await checkAdminRateLimit(request, env);
      if (rl.limited) {
        return jsonResp(
          { ok: false, error: "Too many failed attempts. Try again later." },
          429,
          env,
          request,
          { "Retry-After": String(rl.retryAfter) }
        );
      }
      if (!isAuthorized(request, env)) {
        await recordAdminAuthFailure(rl.ipHash, path, env);
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env, request);
      }
      await clearAdminAuthFailures(rl.ipHash, env);
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400, env, request);
      }
      const clean = sanitizePromotions(body);
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES ('promotions', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind(JSON.stringify(clean), nowIso)
        .run();

      const ghPat = String(env.GITHUB_PAT || "").trim();
      const repo = String(env.GITHUB_REPO || "sanjay-mech/Tight-coil").trim();
      if (!ghPat) {
        return jsonResp({ ok: true, updatedAt: nowIso, promotions: clean, gitCommitted: false }, 200, env, request);
      }

      const targetFile = "docs/data/promotions.json";
      const ghHeaders = {
        Authorization: `Bearer ${ghPat}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "TradeMatrix-Admin-Worker",
      };
      const getResp = await fetch(`https://api.github.com/repos/${repo}/contents/${targetFile}`, { headers: ghHeaders });
      let sha = "";
      if (getResp.ok) {
        const curObj = await getResp.json().catch(() => ({}));
        sha = curObj.sha || "";
      }
      const bytes = new TextEncoder().encode(`${JSON.stringify(clean, null, 2)}\n`);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      const putBody = {
        message: "chore(admin): update Telegram promo and sponsors via Worker",
        content: btoa(bin),
        ...(sha ? { sha } : {}),
      };
      const putResp = await fetch(`https://api.github.com/repos/${repo}/contents/${targetFile}`, {
        method: "PUT",
        headers: { ...ghHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(putBody),
      });
      if (!putResp.ok) {
        const errObj = await putResp.json().catch(() => ({}));
        return jsonResp({ ok: false, error: errObj.message || `GitHub HTTP ${putResp.status}` }, 502, env, request);
      }
      return jsonResp({ ok: true, updatedAt: nowIso, promotions: clean, gitCommitted: true }, 200, env, request);
    }

    if (path === "/api/admin/telegram-test" && request.method === "POST") {
      const rl = await checkAdminRateLimit(request, env);
      if (rl.limited) {
        return jsonResp(
          { ok: false, error: "Too many failed attempts. Try again later." },
          429,
          env,
          request,
          { "Retry-After": String(rl.retryAfter) }
        );
      }
      if (!isAuthorized(request, env)) {
        await recordAdminAuthFailure(rl.ipHash, path, env);
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env, request);
      }
      await clearAdminAuthFailures(rl.ipHash, env);
      const ghPat = String(env.GITHUB_PAT || "").trim();
      const repo = String(env.GITHUB_REPO || "sanjay-mech/Tight-coil").trim();
      if (!ghPat) {
        return jsonResp({ ok: false, error: "Worker GITHUB_PAT secret is not configured" }, 501, env, request);
      }
      const dispResp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/update-site.yml/dispatches`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ghPat}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "TradeMatrix-Admin-Worker",
        },
        body: JSON.stringify({ ref: "main", inputs: { telegram_test: true } }),
      });
      if (!dispResp.ok) {
        const errObj = await dispResp.json().catch(() => ({}));
        return jsonResp({ ok: false, error: errObj.message || `GitHub HTTP ${dispResp.status}` }, 502, env, request);
      }
      return jsonResp({ ok: true, message: "Test requested, refresh in about a minute" }, 200, env, request);
    }

    const SNAP_KEYS = new Set(["summary", "quotes", "market_momentum", "read", "flow", "ipo_vs_main"]);
    if (path.startsWith("/api/snapshot/") && request.method === "GET") {
      if (String(env.PUBLIC_DELAYED_ENABLED || "").toLowerCase() !== "true") {
        return jsonResp({ ok: false, error: "Public delayed snapshots disabled (PUBLIC_DELAYED_ENABLED!=true)" }, 403, env, request);
      }
      const key = path.slice("/api/snapshot/".length).trim();
      if (!SNAP_KEYS.has(key)) {
        return jsonResp({ ok: false, error: "Invalid snapshot key" }, 400, env, request);
      }
      if (!env.SNAPSHOT_KV) {
        return jsonResp({ ok: false, error: "SNAPSHOT_KV binding not configured" }, 501, env, request);
      }
      const val = await env.SNAPSHOT_KV.get(`snap:${key}`);
      if (!val) {
        return jsonResp({ ok: false, error: "Snapshot not found" }, 404, env, request);
      }
      const etag = `"snap-${key}-${val.length}"`;
      if (request.headers.get("If-None-Match") === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag, ...corsHeaders(env, request) } });
      }
      return new Response(val, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=60",
          ETag: etag,
          ...corsHeaders(env, request),
        },
      });
    }

    if (path.startsWith("/api/admin/snapshot/") && request.method === "POST") {
      const rl = await checkAdminRateLimit(request, env);
      if (rl.limited) {
        return jsonResp({ ok: false, error: "Too many failed attempts." }, 429, env, request, { "Retry-After": String(rl.retryAfter) });
      }
      if (!isAuthorized(request, env)) {
        await recordAdminAuthFailure(rl.ipHash, path, env);
        return jsonResp({ ok: false, error: "Unauthorized" }, 401, env, request);
      }
      await clearAdminAuthFailures(rl.ipHash, env);
      const key = path.slice("/api/admin/snapshot/".length).trim();
      if (!SNAP_KEYS.has(key)) {
        return jsonResp({ ok: false, error: "Invalid snapshot key" }, 400, env, request);
      }
      if (!env.SNAPSHOT_KV) {
        return jsonResp({ ok: false, error: "SNAPSHOT_KV binding not configured" }, 501, env, request);
      }
      const raw = await request.text();
      if (!raw || raw.length > 512 * 1024) {
        return jsonResp({ ok: false, error: "Payload empty or exceeds 512KB limit" }, 400, env, request);
      }
      JSON.parse(raw);
      await env.SNAPSHOT_KV.put(`snap:${key}`, raw);
      return jsonResp({ ok: true, key, bytes: raw.length }, 200, env, request);
    }

    return jsonResp({ ok: false, error: "Not found" }, 404, env, request);
  },
};
