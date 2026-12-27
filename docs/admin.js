(function () {
  "use strict";

  const THEME_KEY = "tightcoil-theme";
  const WORKER_URL_KEY = "tightcoil-worker-url";
  const GH_REPO_KEY = "tightcoil-gh-repo";
  const PROMO_PREVIEW_KEY = "tightcoil-admin-promo-preview";
  const LOCAL_STATS_KEY = "tightcoil-local-stats";

  const state = {
    mode: "locked", // "live" | "github" | "preview"
    apiBase: "",
    secret: "",
    ghRepo: "sanjay-mech/Tight-coil",
    ghToken: "",
    ghSha: "",
    stats: null,
    promotions: {
      telegram: {
        enabled: true,
        id: "tg-tradematricx",
        badge: "TELEGRAM",
        title: "Get Live Tight-Coil Breakout Alerts on @tradematricx",
        subtitle: "Instant 1W / 1D / 1H / 15M NSE breakout setups & daily close wraps free on Telegram.",
        ctaText: "Join @tradematricx",
        url: "https://t.me/tradematricx",
        theme: "yellow",
      },
      sponsors: [],
    },
  };

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
    const icon = document.getElementById("adminThemeIcon");
    if (icon) icon.innerHTML = t === "dark" ? "&#9788;" : "&#9790;";
  }

  const ALLOWED_API_ORIGINS = new Set([
    "https://tightcoil-admin-api.sanjayjd44.workers.dev",
  ]);

  function isAllowedApiUrl(parsed) {
    if (!parsed) return false;
    const isLocal =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (isLocal && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      return true;
    }
    if (parsed.protocol !== "https:") return false;
    if (ALLOWED_API_ORIGINS.has(parsed.origin)) return true;
    if (window.location && window.location.origin && parsed.origin === window.location.origin) {
      return true;
    }
    const cfgBase = window.TIGHTCOIL_CONFIG && window.TIGHTCOIL_CONFIG.apiBase;
    if (cfgBase) {
      try {
        const cfgOrigin = new URL(String(cfgBase).trim()).origin;
        if (parsed.origin === cfgOrigin) return true;
      } catch (e) {}
    }
    return false;
  }

  function cleanApiBase(raw) {
    const trimmed = String(raw || "").trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (!isAllowedApiUrl(parsed)) return "";
      const path = parsed.pathname.replace(/\/+$/, "");
      return `${parsed.origin}${path}`;
    } catch (e) {
      return "";
    }
  }

  function getConfiguredApiBase() {
    const fromGlobal = window.TIGHTCOIL_CONFIG && window.TIGHTCOIL_CONFIG.apiBase;
    let saved = "";
    try { saved = localStorage.getItem(WORKER_URL_KEY) || ""; } catch (e) {}
    return cleanApiBase(saved || fromGlobal || "");
  }

  function loadLocalPreviewStats() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(LOCAL_STATS_KEY) || "null"); } catch (e) {}
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const totalViews = Number((raw && raw.totalViews) || 0);
    const todayViews = Number(((raw && raw.byDay && raw.byDay[today]) || 0));
    const clicksObj = (raw && raw.clicks) || {};
    const clicksByPromo = Object.entries(clicksObj).map(([id, cnt]) => ({
      promo_id: id,
      total_clicks: Number(cnt || 0),
      today_clicks: Number(cnt || 0),
    }));
    const dailyChart = Object.entries((raw && raw.byDay) || {})
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([day, views]) => ({ day, views: Number(views || 0), unique_visitors: views > 0 ? 1 : 0 }));
    if (!dailyChart.length) dailyChart.push({ day: today, views: todayViews, unique_visitors: todayViews > 0 ? 1 : 0 });
    return {
      activeNow15m: todayViews > 0 ? 1 : 0,
      todayViews,
      todayUnique: todayViews > 0 ? 1 : 0,
      weekViews: totalViews,
      weekUnique: totalViews > 0 ? 1 : 0,
      totalViews,
      totalUnique: totalViews > 0 ? 1 : 0,
      totalClicks: clicksByPromo.reduce((a, b) => a + b.total_clicks, 0),
      dailyChart,
      clicksByPromo,
    };
  }

  function renderAnalytics() {
    const s = state.stats || loadLocalPreviewStats();
    const grid = document.getElementById("analyticsKpiGrid");
    if (grid) {
      const cards = [
        { label: "Active Users (15m)", val: s.activeNow15m ?? 0, tag: "REAL-TIME (ADMIN)", bg: "bg-mint", sub: "Seen in last 15 minutes" },
        { label: "Today Visitors", val: s.todayUnique ?? 0, tag: "TODAY", bg: "bg-yellow", sub: `${s.todayViews ?? 0} pageviews today` },
        { label: "7-Day Visitors", val: s.weekUnique ?? 0, tag: "7 DAYS", bg: "bg-cyan", sub: `${s.weekViews ?? 0} pageviews (7D)` },
        { label: "All-Time Views", val: s.totalViews ?? 0, tag: "TOTAL", bg: "bg-coral", sub: `${s.totalClicks ?? 0} promo / sponsor clicks` },
      ];
      grid.innerHTML = cards
        .map(
          (c) => `
          <div class="bento-cell outcome-tile">
            <div class="bento-cell-top"><span class="bento-label">${esc(c.label)}</span><span class="bento-tag ${c.bg}">${esc(c.tag)}</span></div>
            <div class="bento-val">${esc(c.val)}</div>
            <div class="bento-sub">${esc(c.sub)}</div>
          </div>`
        )
        .join("");
    }

    const stamp = document.getElementById("analyticsStamp");
    if (stamp) {
      stamp.textContent = state.mode === "live"
        ? `Synced ${new Date().toLocaleTimeString()}`
        : "Browser-local telemetry (deploy Worker for global counts)";
    }

    const chartEl = document.getElementById("dailyChartBox");
    if (chartEl) {
      const rows = (s.dailyChart || []).slice(-14);
      const maxV = Math.max(1, ...rows.map((r) => Number(r.views || 0)));
      chartEl.innerHTML = rows.length
        ? rows
            .map((r) => {
              const v = Number(r.views || 0);
              const u = Number(r.unique_visitors || 0);
              const pct = Math.max(6, Math.round((v / maxV) * 100));
              return `
                <div class="dbar-col" title="${esc(r.day)}: ${u} unique / ${v} views">
                  <span class="dbar-val">${esc(v)}</span>
                  <div class="dbar-track"><div class="dbar-fill" style="height:${pct}%"></div></div>
                  <span class="dbar-lbl">${esc(String(r.day).slice(5))}</span>
                </div>`;
            })
            .join("")
        : '<div class="empty-state-box">No daily traffic recorded yet.</div>';
    }

    const clicksEl = document.getElementById("clicksTable");
    if (clicksEl) {
      const clicks = s.clicksByPromo || [];
      const totalV = Math.max(1, Number(s.totalViews || 0));
      const head = "<thead><tr><th>Promo / Sponsor ID</th><th>Today</th><th>Total Clicks</th><th>CTR</th></tr></thead>";
      if (!clicks.length) {
        clicksEl.innerHTML = `${head}<tbody><tr><td colspan="4" class="empty-row"><div class="empty-state-box">No promo or sponsor clicks tracked yet.</div></td></tr></tbody>`;
      } else {
        const body = clicks
          .map((c) => {
            const tot = Number(c.total_clicks || 0);
            const ctr = `${((tot / totalV) * 100).toFixed(1)}%`;
            return `<tr><td><strong>${esc(c.promo_id)}</strong></td><td>${esc(c.today_clicks ?? 0)}</td><td>${esc(tot)}</td><td>${esc(ctr)}</td></tr>`;
          })
          .join("");
        clicksEl.innerHTML = `${head}<tbody>${body}</tbody>`;
      }
    }
  }

  function readTelegramForm() {
    return {
      enabled: Boolean(document.getElementById("tgEnabled")?.checked),
      id: "tg-tradematricx",
      badge: (document.getElementById("tgBadge")?.value || "TELEGRAM").trim(),
      title: (document.getElementById("tgTitle")?.value || "").trim(),
      subtitle: (document.getElementById("tgSubtitle")?.value || "").trim(),
      ctaText: (document.getElementById("tgCta")?.value || "Join Channel").trim(),
      url: (document.getElementById("tgUrl")?.value || "https://t.me/tradematricx").trim(),
      theme: document.getElementById("tgTheme")?.value || "yellow",
    };
  }

  function safeHttpUrl(raw, fallback) {
    const fb = fallback || "#";
    const s = String(raw || "").trim();
    if (!s) return fb;
    try {
      const u = new URL(s);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : fb;
    } catch (e) {
      return fb;
    }
  }

  let _onDashboardShown = null;

  function renderTelegramPreview() {
    const tg = readTelegramForm();
    const box = document.getElementById("tgLivePreview");
    if (!box) return;
    if (!tg.enabled) {
      box.innerHTML = '<div class="empty-state-box">Telegram promotion banner is currently paused.</div>';
      return;
    }
    const bg = tg.theme === "cyan" ? "bg-cyan" : tg.theme === "mint" ? "bg-mint" : "bg-yellow";
    const safeUrl = safeHttpUrl(tg.url, "https://t.me/tradematricx");
    box.innerHTML = `
      <div class="promo-banner theme-${esc(tg.theme)}">
        <div class="promo-banner-main">
          <span class="idx-chip ${bg}">${esc(tg.badge || "TELEGRAM")}</span>
          <div class="promo-copy">
            <strong>${esc(tg.title || "Telegram Promo Headline")}</strong>
            ${tg.subtitle ? `<span>${esc(tg.subtitle)}</span>` : ""}
          </div>
        </div>
        <div class="promo-banner-actions">
          <a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="press btn-sm btn-primary-cta">${esc(tg.ctaText || "Join")}</a>
        </div>
      </div>`;
  }

  function populateTelegramForm() {
    const tg = state.promotions.telegram || {};
    document.getElementById("tgEnabled").checked = Boolean(tg.enabled);
    document.getElementById("tgBadge").value = tg.badge || "TELEGRAM";
    document.getElementById("tgTheme").value = tg.theme || "yellow";
    document.getElementById("tgTitle").value = tg.title || "";
    document.getElementById("tgSubtitle").value = tg.subtitle || "";
    document.getElementById("tgCta").value = tg.ctaText || "Join Channel";
    document.getElementById("tgUrl").value = tg.url || "https://t.me/tradematricx";
    renderTelegramPreview();
  }

  function clickCountFor(promoId) {
    const rows = (state.stats && state.stats.clicksByPromo) || [];
    const hit = rows.find((r) => r.promo_id === promoId);
    return hit ? Number(hit.total_clicks || 0) : 0;
  }

  function renderSponsorsEditor() {
    const host = document.getElementById("sponsorsList");
    if (!host) return;
    const sponsors = state.promotions.sponsors || [];
    if (!sponsors.length) {
      host.innerHTML = '<div class="empty-state-box"><strong>No sponsors added yet</strong><div>Click <strong>+ Add Sponsor</strong> above to create a sponsor banner card.</div></div>';
      return;
    }
    host.innerHTML = sponsors
      .map(
        (sp, idx) => `
        <div class="card-frame admin-subcard sponsor-edit-card" data-sp-idx="${idx}">
          <div class="sponsor-edit-top">
            <label class="toggle-chip">
              <input type="checkbox" data-sp-field="enabled" ${sp.enabled ? "checked" : ""} />
              <span>Active</span>
            </label>
            <span class="pill">${esc(clickCountFor(sp.id))} clicks</span>
            <button type="button" class="press btn-sm sp-delete-btn" data-sp-del="${idx}">Remove</button>
          </div>
          <div class="admin-grid-2">
            <div class="admin-field">
              <label>Sponsor Name</label>
              <input type="text" data-sp-field="name" value="${esc(sp.name || "")}" placeholder="e.g. Dhan / Zerodha / TradingView" />
            </div>
            <div class="admin-grid-2-inner">
              <div class="admin-field">
                <label>Badge</label>
                <input type="text" data-sp-field="badge" value="${esc(sp.badge || "SPONSOR")}" />
              </div>
              <div class="admin-field">
                <label>Theme</label>
                <select data-sp-field="theme">
                  <option value="cyan" ${sp.theme === "cyan" ? "selected" : ""}>Cyan</option>
                  <option value="yellow" ${sp.theme === "yellow" ? "selected" : ""}>Yellow</option>
                  <option value="mint" ${sp.theme === "mint" ? "selected" : ""}>Mint</option>
                </select>
              </div>
            </div>
            <div class="admin-field">
              <label>Headline</label>
              <input type="text" data-sp-field="title" value="${esc(sp.title || "")}" placeholder="Short sponsored pitch" />
            </div>
            <div class="admin-field">
              <label>Destination URL</label>
              <input type="url" data-sp-field="url" value="${esc(sp.url || "")}" placeholder="https://example.com/?ref=tightcoil" />
            </div>
            <div class="admin-field">
              <label>Subtext (optional)</label>
              <input type="text" data-sp-field="subtitle" value="${esc(sp.subtitle || "")}" placeholder="Zero brokerage / educational offer details" />
            </div>
            <div class="admin-field">
              <label>CTA Button Label</label>
              <input type="text" data-sp-field="ctaText" value="${esc(sp.ctaText || "Learn More")}" />
            </div>
          </div>
        </div>`
      )
      .join("");

    host.querySelectorAll(".sponsor-edit-card").forEach((card) => {
      const idx = Number(card.getAttribute("data-sp-idx"));
      card.querySelectorAll("[data-sp-field]").forEach((inp) => {
        const eventType = inp.type === "checkbox" || inp.tagName === "SELECT" ? "change" : "input";
        inp.addEventListener(eventType, () => {
          const field = inp.getAttribute("data-sp-field");
          state.promotions.sponsors[idx][field] = inp.type === "checkbox" ? inp.checked : inp.value;
        });
      });
    });

    host.querySelectorAll("[data-sp-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-sp-del"));
        state.promotions.sponsors.splice(idx, 1);
        renderSponsorsEditor();
      });
    });
  }

  function showDashboard(mode) {
    state.mode = mode;
    document.getElementById("adminLoginCard")?.classList.add("hidden");
    document.getElementById("adminDash")?.classList.remove("hidden");
    document.getElementById("adminSignOutBtn")?.classList.remove("hidden");
    const modePill = document.getElementById("adminModePill");
    const banner = document.getElementById("adminNoticeBanner");
    const nTag = document.getElementById("adminNoticeTag");
    const nText = document.getElementById("adminNoticeText");
    if (mode === "live") {
      if (modePill) modePill.textContent = "Cloudflare Live";
      banner?.classList.add("hidden");
    } else if (mode === "github") {
      if (modePill) modePill.textContent = "GitHub Live";
      banner?.classList.remove("hidden");
      if (nTag) nTag.textContent = "GITHUB MODE";
      if (nText) nText.textContent = `Connected to ${state.ghRepo}. Saving commits straight to docs/data/promotions.json (live on GitHub Pages in ~1 min). Stats below reflect this browser unless GA4 or Cloudflare Worker is added in docs/config.js.`;
    } else {
      if (modePill) modePill.textContent = "Local Preview";
      banner?.classList.remove("hidden");
      if (nTag) nTag.textContent = "PREVIEW MODE";
      if (nText) nText.textContent = "Preview Mode — edits save to your local browser and can be downloaded as promotions.json.";
    }
    renderAnalytics();
    populateTelegramForm();
    renderSponsorsEditor();
    loadTelegramStatus();
    if (typeof _onDashboardShown === "function") _onDashboardShown();
  }

  function encodeUtf8Base64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function decodeUtf8Base64(b64) {
    const bin = atob(String(b64 || "").replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function signInGitHub(e) {
    e.preventDefault();
    const errEl = document.getElementById("ghErrorBox");
    const btn = document.getElementById("ghSubmitBtn");
    const repo = String(document.getElementById("ghRepoInput")?.value || "sanjay-mech/Tight-coil").trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/+$/, "");
    const token = String(document.getElementById("ghTokenInput")?.value || "").trim();

    if (!/^[^/]+\/[^/]+$/.test(repo)) {
      errEl.textContent = "Repository must be in owner/repo format (e.g. sanjay-mech/Tight-coil).";
      errEl.classList.remove("hidden");
      return;
    }
    if (!token) {
      errEl.textContent = "Enter your GitHub Personal Access Token (PAT), or click 'Open Local Preview Mode'.";
      errEl.classList.remove("hidden");
      return;
    }

    errEl?.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Verifying GitHub...";
    try {
      const repoResp = await fetch(`https://api.github.com/repos/${repo}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        cache: "no-store",
      });
      const repoData = await repoResp.json().catch(() => ({}));
      if (!repoResp.ok) throw new Error(repoData.message || `HTTP ${repoResp.status}`);
      if (!repoData.permissions || !repoData.permissions.push) {
        throw new Error("Token does not have write/Contents permission on this repository.");
      }

      const fileResp = await fetch(`https://api.github.com/repos/${repo}/contents/docs/data/promotions.json`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        cache: "no-store",
      });
      if (fileResp.ok) {
        const fileObj = await fileResp.json();
        state.ghSha = fileObj.sha || "";
        try {
          state.promotions = JSON.parse(decodeUtf8Base64(fileObj.content));
        } catch (ex) {}
      } else {
        state.ghSha = "";
        await loadBasePromotionsForPreview();
      }

      state.ghRepo = repo;
      state.ghToken = token;
      state.stats = loadLocalPreviewStats();
      try { localStorage.setItem(GH_REPO_KEY, repo); } catch (ex) {}
      showDashboard("github");
    } catch (err) {
      errEl.textContent = `GitHub login failed: ${err.message}`;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign In with GitHub";
    }
  }

  async function loadBasePromotionsForPreview() {
    let savedPreview = null;
    try { savedPreview = JSON.parse(localStorage.getItem(PROMO_PREVIEW_KEY) || "null"); } catch (e) {}
    if (savedPreview) {
      state.promotions = savedPreview;
      return;
    }
    try {
      const resp = await fetch("data/promotions.json", { cache: "no-store" });
      if (resp.ok) state.promotions = await resp.json();
    } catch (e) {}
  }

  async function signInLive(e) {
    e.preventDefault();
    const errEl = document.getElementById("loginErrorBox");
    const btn = document.getElementById("loginSubmitBtn");
    const apiBase = cleanApiBase(document.getElementById("workerUrlInput")?.value);
    const secret = String(document.getElementById("adminSecretInput")?.value || "").trim();

    if (!apiBase) {
      errEl.textContent = "Enter your deployed Cloudflare Worker URL, or click 'Open Local Preview Mode' to test locally.";
      errEl.classList.remove("hidden");
      return;
    }
    if (!secret) {
      errEl.textContent = "Enter your ADMIN_SECRET password.";
      errEl.classList.remove("hidden");
      return;
    }

    errEl?.classList.add("hidden");
    btn.disabled = true;
    btn.textContent = "Connecting...";
    try {
      const resp = await fetch(`${apiBase}/api/admin/stats`, {
        headers: { Authorization: `Bearer ${secret}` },
        cache: "no-store",
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      state.apiBase = apiBase;
      state.secret = secret;
      state.stats = data.stats;
      if (data.promotions) state.promotions = data.promotions;
      try { localStorage.setItem(WORKER_URL_KEY, apiBase); } catch (ex) {}
      showDashboard("live");
    } catch (err) {
      errEl.textContent = `Login failed: ${err.message}`;
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sign In & Connect Live";
    }
  }

  async function refreshStats() {
    if (state.mode !== "live") {
      state.stats = loadLocalPreviewStats();
      renderAnalytics();
      return;
    }
      const resp = await fetch(`${state.apiBase}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${state.secret}` },
      cache: "no-store",
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.stats) {
      state.stats = data.stats;
      if (data.promotions) {
        state.promotions = data.promotions;
        populateTelegramForm();
        renderSponsorsEditor();
      }
      renderAnalytics();
    }
  }

  async function publishPromotions() {
    state.promotions.telegram = readTelegramForm();
    const statusEl = document.getElementById("publishStatusMsg");
    const btn = document.getElementById("publishPromosBtn");
    btn.disabled = true;
    try {
      if (state.mode === "live") {
        let resp = await fetch(`${state.apiBase}/api/admin/publish-promotions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${state.secret}`,
          },
          body: JSON.stringify(state.promotions),
        });
        if (resp.status === 404) {
          resp = await fetch(`${state.apiBase}/api/admin/promotions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${state.secret}`,
            },
            body: JSON.stringify(state.promotions),
          });
        }
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        state.promotions = data.promotions;
        statusEl.textContent = data.gitCommitted
          ? `Published to Worker + committed docs/data/promotions.json at ${new Date().toLocaleTimeString()}!`
          : `Published live at ${new Date().toLocaleTimeString()} — every visitor sees this immediately!`;
      } else if (state.mode === "github") {
        const contentB64 = encodeUtf8Base64(`${JSON.stringify(state.promotions, null, 2)}\n`);
        const putBody = {
          message: "chore(admin): update Telegram promo and sponsors",
          content: contentB64,
        };
        if (state.ghSha) putBody.sha = state.ghSha;
        const resp = await fetch(`https://api.github.com/repos/${state.ghRepo}/contents/docs/data/promotions.json`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${state.ghToken}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(putBody),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.message || `HTTP ${resp.status}`);
        state.ghSha = (data.content && data.content.sha) || state.ghSha;
        try { localStorage.setItem(PROMO_PREVIEW_KEY, JSON.stringify(state.promotions)); } catch (ex) {}
        statusEl.textContent = `Committed to ${state.ghRepo} at ${new Date().toLocaleTimeString()} — GitHub Pages updates live in ~1 min!`;
      } else {
        try { localStorage.setItem(PROMO_PREVIEW_KEY, JSON.stringify(state.promotions)); } catch (ex) {}
        statusEl.textContent = `Saved to Local Preview (${new Date().toLocaleTimeString()}). Refresh index.html to see it live locally.`;
      }
    } catch (err) {
      statusEl.textContent = `Publish failed: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  async function refreshAdminRealtime() {
    const statusEl = document.getElementById("rtStatusLine");
    const hostEl = document.getElementById("rtSignalsHost");
    const base = cleanApiBase(document.getElementById("rtEndpointInput")?.value) || state.apiBase;
    if (!base || !state.secret) {
      if (statusEl) statusEl.textContent = "State: Auth required · Enter VPS URL and sign in (secret stays in memory).";
      return;
    }
    try {
      const resp = await fetch(`${base}/api/admin/realtime`, {
        headers: { Authorization: `Bearer ${state.secret}` },
        cache: "no-store",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (statusEl) {
        const ageTxt = data.tick_age_s != null ? `${data.tick_age_s}s` : "—";
        statusEl.textContent = `${data.label || "REAL-TIME (ADMIN)"} · Connection: ${data.connection_state} · Provider: ${data.provider} · Tick age: ${ageTxt}`;
      }
      if (hostEl) {
        const sigs = Array.isArray(data.signals) ? data.signals : [];
        hostEl.innerHTML = sigs.length
          ? sigs.map((s) => `<div><strong>${esc(s.symbol)}</strong> (${esc(s.timeframe)}) · [${esc(s.state)}] · Close ${esc(s.close)} · Why: ${esc((s.reasons || []).join(", "))}</div>`).join("")
          : "Connected — no active forming or confirmed signals yet.";
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `REAL-TIME (ADMIN) fetch error: ${err.message}`;
    }
  }

  const IST_OFFSET_MS = 330 * 60 * 1000;
  const IST_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function formatIstStatusTime(isoString, nowMs) {
    const parsed = Date.parse(String(isoString || ""));
    if (!Number.isFinite(parsed)) return "unknown time";
    const refNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    const istDt = new Date(parsed + IST_OFFSET_MS);
    const nowIstDt = new Date(refNow + IST_OFFSET_MS);
    const dateKey = istDt.toISOString().slice(0, 10);
    const todayKey = nowIstDt.toISOString().slice(0, 10);
    const hhmm = istDt.toISOString().slice(11, 16);
    if (dateKey === todayKey) return `${hhmm} IST`;
    const day = istDt.getUTCDate();
    const mon = IST_MONTHS[istDt.getUTCMonth()] || "";
    return `${day} ${mon} ${hhmm} IST`;
  }

  function formatTelegramStatusView(statusData, nowMs) {
    if (!statusData || typeof statusData !== "object") {
      return {
        available: false,
        unavailableText: "Status unavailable",
        publicConfigured: false,
        privateConfigured: false,
        lastSendText: null,
        lastSendTone: "neutral",
        countsText: null,
        isStale: false,
        staleText: "",
      };
    }
    const refNow = Number.isFinite(nowMs) ? nowMs : Date.now();
    const publicConfigured = Boolean(statusData.public_channel_configured);
    const privateConfigured = Boolean(statusData.private_chat_configured);

    let lastSendText = "No sends recorded";
    let lastSendTone = "neutral";
    if (statusData.last_send_at) {
      const kind = String(statusData.last_send_kind || "unknown");
      const when = formatIstStatusTime(statusData.last_send_at, refNow);
      if (statusData.last_send_ok === true) {
        lastSendText = `OK \u00b7 ${kind} \u00b7 ${when}`;
        lastSendTone = "ok";
      } else {
        const code = statusData.last_error_code != null && statusData.last_error_code !== ""
          ? String(statusData.last_error_code)
          : "error";
        lastSendText = `Failed \u00b7 code ${code} \u00b7 ${when}`;
        lastSendTone = "fail";
      }
    }

    const sentToday = Number.isFinite(Number(statusData.sent_today)) ? Number(statusData.sent_today) : 0;
    const failedToday = Number.isFinite(Number(statusData.failed_today)) ? Number(statusData.failed_today) : 0;
    const countsText = `Sent today ${sentToday} \u00b7 Failed today ${failedToday}`;

    let isStale = false;
    let staleText = "";
    const genMs = Date.parse(String(statusData.generated_at || ""));
    if (Number.isFinite(genMs) && (refNow - genMs) > 24 * 60 * 60 * 1000) {
      isStale = true;
      staleText = "Status is stale (last updated over 24 hours ago).";
    }

    return {
      available: true,
      unavailableText: "",
      publicConfigured,
      privateConfigured,
      lastSendText,
      lastSendTone,
      countsText,
      isStale,
      staleText,
    };
  }

  function renderTelegramBotStatus(statusData) {
    const chipsEl = document.getElementById("tgBotStatusChips");
    const staleEl = document.getElementById("tgBotStaleNote");
    if (!chipsEl) return;
    const view = formatTelegramStatusView(statusData, Date.now());
    if (!view.available) {
      chipsEl.innerHTML = `<span class="tg-st-chip tg-st-neutral">${esc(view.unavailableText)}</span>`;
      if (staleEl) {
        staleEl.textContent = "";
        staleEl.classList.add("hidden");
      }
      return;
    }
    const pubCls = view.publicConfigured ? "tg-st-ok" : "tg-st-neutral";
    const pubTxt = view.publicConfigured ? "Configured" : "Not configured";
    const privCls = view.privateConfigured ? "tg-st-ok" : "tg-st-neutral";
    const privTxt = view.privateConfigured ? "Configured" : "Not configured";
    const lastCls = view.lastSendTone === "ok" ? "tg-st-ok" : (view.lastSendTone === "fail" ? "tg-st-fail" : "tg-st-neutral");

    chipsEl.innerHTML = `
      <span class="tg-st-chip ${pubCls}"><span class="tg-st-label">Public channel:</span> ${esc(pubTxt)}</span>
      <span class="tg-st-chip ${privCls}"><span class="tg-st-label">Private chat:</span> ${esc(privTxt)}</span>
      <span class="tg-st-chip ${lastCls}"><span class="tg-st-label">Last send:</span> ${esc(view.lastSendText)}</span>
      <span class="tg-st-chip tg-st-neutral">${esc(view.countsText)}</span>
    `;
    if (staleEl) {
      if (view.isStale) {
        staleEl.textContent = view.staleText;
        staleEl.classList.remove("hidden");
      } else {
        staleEl.textContent = "";
        staleEl.classList.add("hidden");
      }
    }
  }

  async function loadTelegramStatus() {
    const chipsEl = document.getElementById("tgBotStatusChips");
    if (chipsEl) chipsEl.innerHTML = `<span class="tg-st-chip tg-st-neutral">Refreshing status…</span>`;
    try {
      const resp = await fetch(`data/telegram_status.json?_=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) {
        renderTelegramBotStatus(null);
        return;
      }
      const data = await resp.json();
      renderTelegramBotStatus(data);
    } catch (err) {
      renderTelegramBotStatus(null);
    }
  }

  let tgTestCooldownTimer = null;

  function startTgTestCooldown(btn, seconds) {
    if (!btn) return;
    if (tgTestCooldownTimer) {
      clearInterval(tgTestCooldownTimer);
      tgTestCooldownTimer = null;
    }
    let remaining = seconds;
    btn.disabled = true;
    btn.textContent = `Send test message (${remaining}s)`;
    tgTestCooldownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(tgTestCooldownTimer);
        tgTestCooldownTimer = null;
        btn.disabled = false;
        btn.textContent = "Send test message";
      } else {
        btn.textContent = `Send test message (${remaining}s)`;
      }
    }, 1000);
  }

  async function sendTelegramTestMessage() {
    const btn = document.getElementById("tgSendTestBtn");
    const msgEl = document.getElementById("tgBotActionMsg");
    const useWorker = state.mode === "live" && state.apiBase && state.secret;
    if (!useWorker && !state.ghToken) {
      if (msgEl) msgEl.textContent = "Sign in with the Admin Worker or a GitHub token to dispatch a private test message.";
      return;
    }
    const repo = state.ghRepo || "sanjay-mech/Tight-coil";
    if (btn) btn.disabled = true;
    if (msgEl) msgEl.textContent = "Dispatching private test workflow…";
    try {
      const resp = useWorker
        ? await fetch(`${state.apiBase}/api/admin/telegram-test`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${state.secret}`,
              "Content-Type": "application/json",
            },
            body: "{}",
          })
        : await fetch(`https://api.github.com/repos/${repo}/actions/workflows/update-site.yml/dispatches`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${state.ghToken}`,
              Accept: "application/vnd.github+json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              ref: "main",
              inputs: { telegram_test: true },
            }),
          });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.message || `HTTP ${resp.status}`);
      }
      if (msgEl) msgEl.textContent = "Test requested, refresh in about a minute";
      startTgTestCooldown(btn, 60);
    } catch (err) {
      if (msgEl) msgEl.textContent = `Test request failed: ${err.message}`;
      if (btn) btn.disabled = false;
    }
  }

  function wire() {
    const savedTheme = (() => {
      try { return localStorage.getItem(THEME_KEY) || "dark"; } catch (e) { return "dark"; }
    })();
    applyTheme(savedTheme);

    document.getElementById("refreshRealtimeBtn")?.addEventListener("click", refreshAdminRealtime);
    document.getElementById("tgStatusRefreshBtn")?.addEventListener("click", loadTelegramStatus);
    document.getElementById("tgSendTestBtn")?.addEventListener("click", sendTelegramTestMessage);
    document.getElementById("adminThemeToggle")?.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    const urlInp = document.getElementById("workerUrlInput");
    if (urlInp) urlInp.value = getConfiguredApiBase();
    const repoInp = document.getElementById("ghRepoInput");
    try {
      const savedRepo = localStorage.getItem(GH_REPO_KEY);
      if (repoInp && savedRepo) repoInp.value = savedRepo;
    } catch (e) {}

    const selectAuthTab = (target) => {
      document.querySelectorAll("#authModeTabs [data-auth-tab]").forEach((b) => {
        const on = b.getAttribute("data-auth-tab") === target;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      document.getElementById("githubLoginForm")?.classList.toggle("hidden", target !== "github");
      document.getElementById("adminLoginForm")?.classList.toggle("hidden", target !== "worker");
    };

    document.querySelectorAll("#authModeTabs [data-auth-tab]").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => selectAuthTab(tabBtn.getAttribute("data-auth-tab")));
    });

    if (getConfiguredApiBase()) {
      selectAuthTab("worker");
    }

    document.getElementById("githubLoginForm")?.addEventListener("submit", signInGitHub);
    document.getElementById("adminLoginForm")?.addEventListener("submit", signInLive);

    const enterPreview = async () => {
      await loadBasePromotionsForPreview();
      state.stats = loadLocalPreviewStats();
      showDashboard("preview");
    };
    document.getElementById("previewModeBtn")?.addEventListener("click", enterPreview);
    document.getElementById("previewModeBtnAlt")?.addEventListener("click", enterPreview);

    const INACTIVITY_MS = 15 * 60 * 1000;
    let inactivityTimer = null;

    const signOut = (reason) => {
      state.secret = "";
      state.ghToken = "";
      state.ghSha = "";
      state.stats = null;
      state.mode = "locked";
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
      const sInp = document.getElementById("adminSecretInput");
      const gInp = document.getElementById("ghTokenInput");
      if (sInp) sInp.value = "";
      if (gInp) gInp.value = "";
      document.getElementById("adminDash")?.classList.add("hidden");
      document.getElementById("adminSignOutBtn")?.classList.add("hidden");
      document.getElementById("adminLoginCard")?.classList.remove("hidden");
      const pill = document.getElementById("adminModePill");
      if (pill) pill.textContent = "Locked";
      if (reason) {
        const errBox = document.getElementById("ghErrorBox");
        if (errBox) {
          errBox.textContent = reason;
          errBox.classList.remove("hidden");
        }
      }
    };

    const bumpInactivity = () => {
      if (state.mode === "locked") return;
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        signOut("Session locked after 15 minutes of inactivity. Credentials cleared from memory.");
      }, INACTIVITY_MS);
    };
    _onDashboardShown = bumpInactivity;

    ["pointerdown", "keydown", "input", "click"].forEach((evt) => {
      document.addEventListener(evt, bumpInactivity, { passive: true });
    });

    document.getElementById("adminSignOutBtn")?.addEventListener("click", () => {
      signOut("");
    });

    document.getElementById("refreshStatsBtn")?.addEventListener("click", refreshStats);

    ["tgEnabled", "tgBadge", "tgTheme", "tgTitle", "tgSubtitle", "tgCta", "tgUrl"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", renderTelegramPreview);
      document.getElementById(id)?.addEventListener("change", renderTelegramPreview);
    });

    document.getElementById("addSponsorBtn")?.addEventListener("click", () => {
      const n = (state.promotions.sponsors || []).length + 1;
      state.promotions.sponsors.push({
        id: `sponsor-${Date.now().toString(36)}`,
        enabled: true,
        badge: "SPONSOR",
        name: `Sponsor ${n}`,
        title: "Trade NSE stocks with zero AMC",
        subtitle: "Featured partner banner",
        ctaText: "Explore",
        url: "https://example.com",
        theme: "cyan",
      });
      renderSponsorsEditor();
    });

    document.getElementById("publishPromosBtn")?.addEventListener("click", publishPromotions);

    document.getElementById("downloadPromosBtn")?.addEventListener("click", () => {
      state.promotions.telegram = readTelegramForm();
      const blob = new Blob([JSON.stringify(state.promotions, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "promotions.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    document.getElementById("resetPreviewBtn")?.addEventListener("click", async () => {
      try { localStorage.removeItem(PROMO_PREVIEW_KEY); } catch (ex) {}
      await loadBasePromotionsForPreview();
      populateTelegramForm();
      renderSponsorsEditor();
      document.getElementById("publishStatusMsg").textContent = "Local preview reset to data/promotions.json.";
    });
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    wire();
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { formatTelegramStatusView };
  }
})();
