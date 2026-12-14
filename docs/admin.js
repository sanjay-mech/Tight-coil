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

  function cleanApiBase(raw) {
    return String(raw || "").trim().replace(/\/+$/, "");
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

  function renderTelegramPreview() {
    const tg = readTelegramForm();
    const box = document.getElementById("tgLivePreview");
    if (!box) return;
    if (!tg.enabled) {
      box.innerHTML = '<div class="empty-state-box">Telegram promotion banner is currently paused.</div>';
      return;
    }
    const bg = tg.theme === "cyan" ? "bg-cyan" : tg.theme === "mint" ? "bg-mint" : "bg-yellow";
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
          <a href="${esc(tg.url)}" target="_blank" rel="noopener noreferrer" class="press btn-sm btn-primary-cta">${esc(tg.ctaText || "Join")}</a>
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
        const resp = await fetch(`${state.apiBase}/api/admin/promotions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${state.secret}`,
          },
          body: JSON.stringify(state.promotions),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        state.promotions = data.promotions;
        statusEl.textContent = `Published live at ${new Date().toLocaleTimeString()} — every visitor sees this immediately!`;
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

  function wire() {
    const savedTheme = (() => {
      try { return localStorage.getItem(THEME_KEY) || "dark"; } catch (e) { return "dark"; }
    })();
    applyTheme(savedTheme);

    document.getElementById("refreshRealtimeBtn")?.addEventListener("click", refreshAdminRealtime);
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

  wire();
})();
