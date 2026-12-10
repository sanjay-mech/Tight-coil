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

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
}

function jsonResp(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(env),
    },
  });
}

function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (path === "/api/health" && request.method === "GET") {
      return jsonResp({ ok: true, time: new Date().toISOString() }, 200, env);
    }

    if (path === "/api/public" && request.method === "GET") {
      const promos = await readPromotions(env);
      return jsonResp(
        {
          telegram: promos.telegram.enabled ? promos.telegram : { ...promos.telegram, enabled: false },
          sponsors: (promos.sponsors || []).filter((s) => s.enabled && s.url),
        },
        200,
        env
      );
    }

    if (path === "/api/track" && request.method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400, env);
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
        return jsonResp({ ok: true }, 200, env);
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
      return jsonResp({ ok: true }, 200, env);
    }

    if (path === "/api/admin/stats" && request.method === "GET") {
      if (!isAuthorized(request, env)) {
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env);
      }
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
        env
      );
    }

    if (path === "/api/admin/promotions" && request.method === "POST") {
      if (!isAuthorized(request, env)) {
        return jsonResp({ ok: false, error: "Unauthorized — invalid Admin Secret" }, 401, env);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400, env);
      }
      const clean = sanitizePromotions(body);
      const nowIso = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES ('promotions', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind(JSON.stringify(clean), nowIso)
        .run();

      return jsonResp({ ok: true, updatedAt: nowIso, promotions: clean }, 200, env);
    }

    return jsonResp({ ok: false, error: "Not found" }, 404, env);
  },
};
