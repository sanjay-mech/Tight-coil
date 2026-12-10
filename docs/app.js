(function () {
  "use strict";

  const THEME_STORAGE_KEY = "tightcoil-theme";
  const POS_STORAGE_KEY = "tightcoil-pos-helper";
  const NOTIFY_STORAGE_KEY = "tightcoil-notify";
  const SEEN_BK_KEY = "tightcoil-seen-breakouts";
  const LAST_GOOD_KEY = "tightcoil-last-good-time";
  const STARRED_STORAGE_KEY = "tightcoil-starred";
  const HOLDINGS_STORAGE_KEY = "tightcoil-holdings";
  const WORKER_URL_KEY = "tightcoil-worker-url";
  const PROMO_PREVIEW_KEY = "tightcoil-admin-promo-preview";
  const LOCAL_STATS_KEY = "tightcoil-local-stats";
  const VISITOR_ID_KEY = "tightcoil-vid";
  const SECTOR_ASSET_VER = "20261211b";

  const ALL_VIEWS = new Set(["scanner", "signals", "outcomes", "sectors", "rotation", "swing", "journal", "tools"]);
  const SECTOR_VIEWS = new Set(["sectors", "rotation", "swing", "journal", "tools"]);
  const MORE_SHEET_NAVS = new Set(["nearmisses", "signals", "outcomes", "rotation", "journal", "tools"]);

  const HEADER_TERMS = new Set(["CoilW%", "DryVol", "RVol", "Conf", "Dist%", "Ready", "Risk%", "RSI(14)", "RS Nifty", "2R Target", "Sector", "52W High%"]);
  const CI_SCAN_SLOTS_IST = (() => {
    const slots = [];
    for (let t = 9 * 60 + 15; t <= 16 * 60; t += 15) {
      slots.push([Math.floor(t / 60), t % 60]);
    }
    return slots;
  })();

  const state = {
    summary: null,
    tf: "1d",
    univ: "ALL",
    tightOnly: false,
    dryVolOnly: false,
    starredOnly: false,
    leadingOnly: false,
    sectorFilter: "ALL",
    bestSetups: false,
    activeView: "scanner",
    activeNav: "scanner",
    sectorFocus: "",
    starred: new Set(),
    activeTableKey: "breakouts",
    search: "",
    selectedSymbol: null,
    chartTf: "1d",
    chartDataCache: new Map(),
    tvChart: null,
    resizeObserver: null,
    theme: "dark",
    sort: {},
    renderedRows: { breakouts: [], watchlist: [], near_misses: [], signals: [], forward: [] },
    forwardTf: "ALL",
    notifyEnabled: false,
    lastFocusedEl: null,
    sectorMeta: { read: null, sectors: null, loaded: false, staleDays: 0 },
    sectorJsonCache: new Map(),
    sectorModulePromise: null,
  };

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeFilename(sym) {
    return String(sym || "").replace(/[^A-Za-z0-9._-]+/g, "_");
  }

  function fmtNum(v, digits = 2) {
    if (v == null || v === "") return "-";
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(digits) : "-";
  }

  function announce(msg) {
    const el = document.getElementById("liveRegion");
    if (!el) return;
    el.textContent = "";
    setTimeout(() => {
      el.textContent = msg;
    }, 20);
  }

  function humanRule(name) {
    const s = String(name || "").replace(/_/g, " ").trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  function fmtSignalTime(ts) {
    const m = String(ts || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) return String(ts || "");
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const day = `${Number(m[3])} ${months[Number(m[2]) - 1]}`;
    const hhmm = `${m[4]}:${m[5]}`;
    return hhmm === "00:00" ? day : `${day}, ${hhmm}`;
  }

  // ---- IST Clock & Market Hours (Browser-Computed) ----
  function getIstClock(nowDate) {
    const d = nowDate || new Date();
    const istMs = d.getTime() + 330 * 60 * 1000;
    const ist = new Date(istMs);
    const weekday = ist.getUTCDay(); // 0=Sun .. 6=Sat
    const hour = ist.getUTCHours();
    const minute = ist.getUTCMinutes();
    const totalMin = hour * 60 + minute;
    const isWeekday = weekday >= 1 && weekday <= 5;
    const inHours = totalMin >= 9 * 60 + 15 && totalMin <= 15 * 60 + 30;
    const isHoliday = Boolean(state.summary && state.summary.is_holiday);
    const marketOpen = isWeekday && inHours && !isHoliday;
    return { ist, weekday, hour, minute, totalMin, isWeekday, inHours, isHoliday, marketOpen };
  }

  function nextScanHint() {
    const clk = getIstClock();
    if (!clk.isWeekday) return "Mon 09:15 IST";
    for (const [h, m] of CI_SCAN_SLOTS_IST) {
      if (h * 60 + m > clk.totalMin) {
        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} IST`;
      }
    }
    return "tomorrow 09:15 IST";
  }

  function getFreshnessInfo() {
    const s = state.summary;
    const clk = getIstClock();
    if (!s) return { cls: "pill-muted", text: "Loading..." };
    const rawIso = s.generated_at_utc || s.generated_iso;
    let ageMin = null;
    if (rawIso) {
      const parsed = Date.parse(rawIso);
      if (Number.isFinite(parsed)) {
        ageMin = Math.max(0, Math.round((Date.now() - parsed) / 60000));
      }
    }
    let cls = "pill-muted";
    let note = "";
    if (ageMin != null && clk.marketOpen) {
      if (ageMin > 120) {
        cls = "pill-stale-danger";
        note = ` (${Math.floor(ageMin / 60)}h+ old)`;
      } else if (ageMin > 30) {
        cls = "pill-stale-warn";
        note = ` (${ageMin}m old)`;
      }
    }
    return { cls, text: `Updated: ${s.generated_at_ist || "-"}${note}` };
  }

  // ---- Theme ----
  function readSavedTheme() {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (e) {}
    return "dark";
  }

  function saveTheme(theme) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (e) {}
  }

  function applyTheme(theme, rerenderChart) {
    state.theme = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    saveTheme(state.theme);

    const icon = document.getElementById("themeIcon");
    const mobBtn = document.getElementById("themeToggleMob");
    const label = document.getElementById("themeLabel");
    const sym = state.theme === "dark" ? "&#9788;" : "&#9790;";
    if (icon) icon.innerHTML = sym;
    if (mobBtn) mobBtn.innerHTML = sym;
    if (label) label.textContent = state.theme === "dark" ? "Light" : "Dark";

    renderChartLegend();
    if (rerenderChart && state.selectedSymbol) {
      const payload = state.chartDataCache.get(state.selectedSymbol);
      if (payload) renderChart(payload);
    }
    if (rerenderChart && window.TightCoilSector && typeof window.TightCoilSector.onThemeChange === "function") {
      try { window.TightCoilSector.onThemeChange(state.theme); } catch (e) {}
    }
  }

  function getChartPalette() {
    if (state.theme === "light") {
      return {
        bg: "#ffffff",
        text: "#333330",
        grid: "rgba(17, 17, 17, 0.08)",
        border: "#111111",
        up: "#15803d",
        down: "#b91c1c",
        upVol: "rgba(21, 128, 61, 0.28)",
        downVol: "rgba(185, 28, 28, 0.28)",
        trigger: "#c98a00",
        stop: "#b91c1c",
        coil: "#9a6700",
        ema9: "#15803d",
        ema21: "#c98a00",
        ema50: "#1d4ed8",
        ema200: "#7e22ce",
        pivotR2: "#b91c1c",
        pivotR1: "#dc2626",
        pivotP: "#5f5b52",
        pivotS1: "#16a34a",
        pivotS2: "#15803d",
      };
    }
    return {
      bg: "#171716",
      text: "#d8d3c8",
      grid: "rgba(244, 240, 232, 0.07)",
      border: "#3e3d37",
      up: "#b8f34a",
      down: "#ff6b5e",
      upVol: "rgba(184, 243, 74, 0.28)",
      downVol: "rgba(255, 107, 94, 0.28)",
      trigger: "#ffd84d",
      stop: "#ff6b5e",
      coil: "#ffd84d",
      ema9: "#b8f34a",
      ema21: "#ffd84d",
      ema50: "#7fd8ff",
      ema200: "#a78bfa",
      pivotR2: "#ff6b5e",
      pivotR1: "#fca5a5",
      pivotP: "#9f9a8e",
      pivotS1: "#86efac",
      pivotS2: "#b8f34a",
    };
  }

  function renderChartLegend() {
    const el = document.getElementById("chartLegend");
    if (!el) return;
    const pal = getChartPalette();
    const showEmas = Boolean(document.getElementById("showEmas")?.checked);
    const showLevels = Boolean(document.getElementById("showLevels")?.checked);
    const showTargets = Boolean(document.getElementById("showTargets")?.checked);
    const showCoil = Boolean(document.getElementById("showCoil")?.checked);
    const showPivots = Boolean(document.getElementById("showPivots")?.checked);
    const showRsi = Boolean(document.getElementById("showRsi")?.checked);

    const swatches = [
      ["showEmas", "EMA 9", pal.ema9, showEmas],
      ["showEmas", "EMA 21", pal.ema21, showEmas],
      ["showEmas", "EMA 50", pal.ema50, showEmas],
      ["showEmas", "EMA 200", pal.ema200, showEmas],
      ["showLevels", "Breakout", pal.trigger, showLevels],
      ["showLevels", "Stop", pal.stop, showLevels],
      ["showTargets", "2R / 3R Targets", pal.up, showTargets],
      ["showCoil", "Coil / Wedge", pal.coil, showCoil],
      ["showPivots", "Pivots", pal.pivotP, showPivots],
      ["showRsi", "RSI(14)", pal.ema200, showRsi],
    ];
    el.innerHTML = swatches
      .map(
        ([chkId, name, color, on]) =>
          `<button type="button" class="legend-swatch" data-toggle="${chkId}" aria-pressed="${on ? "true" : "false"}"><span class="swatch-dot" style="background:${color}"></span>${esc(name)}</button>`
      )
      .join("");

    el.querySelectorAll(".legend-swatch").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chk = document.getElementById(btn.getAttribute("data-toggle"));
        if (!chk) return;
        chk.checked = !chk.checked;
        renderChartLegend();
        if (state.selectedSymbol) {
          const payload = state.chartDataCache.get(state.selectedSymbol);
          if (payload) renderChart(payload);
        }
      });
    });
  }

  // ---- Starred Watchlist & Sector Filtering ----
  function loadStarred() {
    try {
      const arr = JSON.parse(localStorage.getItem(STARRED_STORAGE_KEY) || "[]");
      if (Array.isArray(arr)) state.starred = new Set(arr.map((s) => String(s).toUpperCase()));
    } catch (e) {}
    updateStarBadge();
  }

  function saveStarred() {
    try {
      localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(Array.from(state.starred)));
    } catch (e) {}
    updateStarBadge();
  }

  function updateStarBadge() {
    const el = document.getElementById("starredCountBadge");
    if (el) el.textContent = String(state.starred.size);
  }

  function toggleStar(sym) {
    const s = String(sym || "").toUpperCase();
    if (!s) return;
    if (state.starred.has(s)) state.starred.delete(s);
    else state.starred.add(s);
    saveStarred();
    renderTables();
    if (window.TightCoilSector && typeof window.TightCoilSector.onStarChange === "function") {
      try { window.TightCoilSector.onStarChange(s, state.starred.has(s)); } catch (e) {}
    }
  }

  function wireStarButtons(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll(".star-btn[data-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleStar(btn.getAttribute("data-star"));
      });
    });
  }

  // ---- Sector Integration Helpers & Lazy Loader ----
  function countTradingDaysSince(asofYmd) {
    if (!asofYmd || !/^\d{4}-\d{2}-\d{2}$/.test(asofYmd)) return 0;
    const [y, m, d] = asofYmd.split("-").map(Number);
    const startUtc = Date.UTC(y, m - 1, d);
    const ist = getIstClock().ist;
    const endUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    if (endUtc <= startUtc) return 0;
    let count = 0;
    for (let t = startUtc + 86400000; t <= endUtc; t += 86400000) {
      const dow = new Date(t).getUTCDay();
      if (dow >= 1 && dow <= 5) count += 1;
    }
    return count;
  }

  function fetchSectorJson(name, forceReload) {
    if (!forceReload && state.sectorJsonCache.has(name)) {
      return state.sectorJsonCache.get(name);
    }
    const p = fetch(`data/sector/${name}.json`, { cache: "no-store" })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .catch((err) => {
        state.sectorJsonCache.delete(name);
        throw err;
      });
    state.sectorJsonCache.set(name, p);
    return p;
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-lazy-src="${src}"]`);
      if (existing) {
        if (existing.getAttribute("data-loaded") === "1") { resolve(); return; }
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = false;
      s.setAttribute("data-lazy-src", src);
      s.addEventListener("load", () => { s.setAttribute("data-loaded", "1"); resolve(); }, { once: true });
      s.addEventListener("error", () => { s.remove(); reject(new Error(`Failed to load ${src}`)); }, { once: true });
      document.body.appendChild(s);
    });
  }

  function ensureSectorModules() {
    if (window.TightCoilSector && window.TightCoilRRG) {
      return Promise.resolve();
    }
    if (!state.sectorModulePromise) {
      state.sectorModulePromise = (async () => {
        await loadScriptOnce(`sector-rrg.js?v=${SECTOR_ASSET_VER}`);
        await loadScriptOnce(`sector.js?v=${SECTOR_ASSET_VER}`);
      })().catch((err) => {
        state.sectorModulePromise = null;
        throw err;
      });
    }
    return state.sectorModulePromise;
  }

  function getSectorInfoForSymbol(symbol, fallbackSector) {
    const sym = String(symbol || "").toUpperCase();
    const hit = state.sectorMeta.sectors && state.sectorMeta.sectors.lookup_by_symbol && state.sectorMeta.sectors.lookup_by_symbol[sym];
    if (hit) return hit;
    if (!fallbackSector || fallbackSector === "-") return null;
    const top = (state.sectorMeta.sectors && state.sectorMeta.sectors.top_sectors) || [];
    const norm = String(fallbackSector).trim().toLowerCase();
    const match = top.find((t) => String(t.sector || "").trim().toLowerCase() === norm || String(t.sector || "").toLowerCase().includes(norm));
    if (match) return { sector: match.sector, rank: match.rank, score: match.score, in_top7: true };
    return { sector: fallbackSector, rank: null, score: null, in_top7: false };
  }

  function isTop7SectorRow(row) {
    if (!row) return false;
    const info = getSectorInfoForSymbol(row.symbol, row.sector);
    return Boolean(info && info.in_top7);
  }

  function renderMarketReadStrip() {
    const host = document.getElementById("marketReadStrip");
    if (!host) return;
    const rd = state.sectorMeta.read;
    if (!rd || !rd.today) {
      host.classList.add("hidden");
      return;
    }
    const v = String(rd.verdict || "MIXED").toUpperCase();
    const vCls = v === "BULLISH" ? "bg-mint" : v === "BEARISH" ? "bg-coral" : "bg-yellow";
    const p50 = rd.today.p50 != null ? `${Number(rd.today.p50).toFixed(1)}%` : "-";
    const nOff = rd.nifty_pct_from_high != null ? `${Number(rd.nifty_pct_from_high).toFixed(1)}%` : "-";
    const h52 = rd.today.h52 ?? "-";
    const l52 = rd.today.l52 ?? "-";
    host.classList.remove("hidden");
    host.innerHTML = `
      <div class="sd-mread-left">
        <span class="idx-chip ${vCls}">${esc(v)}</span>
        <span class="sd-mread-label">Market Read</span>
        <span class="sd-mread-stat">&gt;50DMA: <strong>${esc(p50)}</strong></span>
        <span class="sd-mread-stat">Nifty vs 52W High: <strong>${esc(nOff)}</strong></span>
        <span class="sd-mread-stat">52W H/L: <strong class="pos">${esc(h52)}</strong> / <strong class="neg">${esc(l52)}</strong></span>
        ${rd.asof ? `<span class="sd-mread-asof">as of ${esc(rd.asof)}</span>` : ""}
      </div>
      <div class="sd-mread-right">
        <button type="button" class="press btn-sm" id="marketReadJumpBtn">Sectors Desk &rarr;</button>
      </div>
    `;
    host.querySelector("#marketReadJumpBtn")?.addEventListener("click", () => goTo("sectors"));
  }

  async function loadSectorMetaLight() {
    try {
      const [readData, sectorsData] = await Promise.all([
        fetchSectorJson("read"),
        fetchSectorJson("sectors"),
      ]);
      state.sectorMeta.read = readData;
      state.sectorMeta.sectors = sectorsData;
      state.sectorMeta.loaded = true;
      const asof = (sectorsData && sectorsData.asof) || (readData && readData.asof) || "";
      state.sectorMeta.staleDays = countTradingDaysSince(asof);
      renderTopAndHero();
      renderMarketReadStrip();
      if (state.summary) renderTables();
      maybeHydrateHoldings();
    } catch (e) {
      // Non-fatal on Scanner initial load; sector views handle explicit retry UX.
    }
  }

  function hasSavedHoldings() {
    try {
      const raw = JSON.parse(localStorage.getItem(HOLDINGS_STORAGE_KEY) || "[]");
      return Array.isArray(raw) && raw.length > 0;
    } catch (e) {
      return false;
    }
  }

  function maybeHydrateHoldings() {
    const panel = document.getElementById("holdingsPanel");
    if (!panel) return;
    if (window.TightCoilSector && typeof window.TightCoilSector.renderHoldingsPanel === "function") {
      window.TightCoilSector.renderHoldingsPanel();
      return;
    }
    if (hasSavedHoldings() || state.activeNav === "watchlist") {
      ensureSectorModules()
        .then(() => window.TightCoilSector && window.TightCoilSector.renderHoldingsPanel())
        .catch(() => {});
      return;
    }
    panel.innerHTML = `
      <div class="sd-holdings-tease">
        <div>
          <strong>Holdings &amp; Corporate News</strong>
          <span class="hint">Track your stock holdings alongside starred setups and recent NSE announcements.</span>
        </div>
        <button type="button" class="press btn-sm" id="openHoldingsPanelBtn">Manage Holdings</button>
      </div>`;
    panel.querySelector("#openHoldingsPanelBtn")?.addEventListener("click", () => {
      ensureSectorModules()
        .then(() => window.TightCoilSector && window.TightCoilSector.renderHoldingsPanel())
        .catch((err) => {
          panel.innerHTML = `<div class="empty-state-box">Couldn't load Holdings module (${esc(err.message)}).</div>`;
        });
    });
  }

  function openSectorFocus(sectorName) {
    state.sectorFocus = String(sectorName || "").trim();
    closeChartDrawer(false);
    goTo("sectors");
  }

  function renderSectorStrip() {
    const host = document.getElementById("sectorStrip");
    if (!host) return;
    const list = (state.summary && state.summary.sector_counts) || [];
    if (!list.length) {
      host.classList.add("hidden");
      host.innerHTML = "";
      return;
    }
    host.classList.remove("hidden");
    const pills = [
      `<button type="button" class="press sector-pill${state.sectorFilter === "ALL" ? " active" : ""}" data-sector="ALL">All Sectors</button>`,
      ...list.slice(0, 10).map(
        (item) =>
          `<button type="button" class="press sector-pill${state.sectorFilter === item.sector ? " active" : ""}" data-sector="${esc(item.sector)}">${esc(item.sector)} <span class="sec-cnt">${esc(item.count)}</span></button>`
      ),
    ];
    host.innerHTML = `<span class="label-mono">Sectors</span><div class="sector-pills">${pills.join("")}</div>`;
    host.querySelectorAll(".sector-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = btn.getAttribute("data-sector") || "ALL";
        state.sectorFilter = state.sectorFilter === sec && sec !== "ALL" ? "ALL" : sec;
        renderTables();
      });
    });
  }

  // ---- Filtering & Badges ----
  function universeMatch(rowUniv, filter) {
    if (filter === "ALL") return true;
    if (filter === "F&O") return rowUniv === "F&O" || rowUniv === "F&O+IPO";
    if (filter === "YoungIPO") return rowUniv === "YoungIPO" || rowUniv === "F&O+IPO";
    return rowUniv === filter;
  }

  function filterRows(rows) {
    const q = state.search.trim().toUpperCase();
    return (rows || []).filter((r) => {
      if (!universeMatch(r.universe, state.univ)) return false;
      if (state.tightOnly && !r.is_tight_coil) return false;
      if (state.dryVolOnly && !r.coil_dry_vol) return false;
      if (state.starredOnly && !state.starred.has(String(r.symbol).toUpperCase())) return false;
      if (state.leadingOnly && !isTop7SectorRow(r)) return false;
      if (state.sectorFilter !== "ALL") {
        const info = getSectorInfoForSymbol(r.symbol, r.sector);
        const rowSec = (info && info.sector) || r.sector || "Other";
        if (rowSec !== state.sectorFilter) return false;
      }
      if (q && !String(r.symbol).toUpperCase().includes(q)) return false;
      return true;
    });
  }

  function applyBestSetupsOrder(rows, isBreakout) {
    if (!state.bestSetups) return rows;
    return rows.slice().sort((a, b) => {
      const tDiff = (b.is_tight_coil ? 1 : 0) - (a.is_tight_coil ? 1 : 0);
      if (tDiff !== 0) return tDiff;
      const dVol = (b.coil_dry_vol ? 1 : 0) - (a.coil_dry_vol ? 1 : 0);
      if (dVol !== 0) return dVol;
      const rDiff = (Number(b.readiness_score) || 0) - (Number(a.readiness_score) || 0);
      if (rDiff !== 0) return rDiff;
      const cA = a.confluence && a.confluence !== "-" ? a.confluence.split("+").length : 0;
      const cB = b.confluence && b.confluence !== "-" ? b.confluence.split("+").length : 0;
      if (cB !== cA) return cB - cA;
      if (!isBreakout) {
        const distA = Number.isFinite(Number(a.dist_to_breakout_pct)) ? Number(a.dist_to_breakout_pct) : 99;
        const distB = Number.isFinite(Number(b.dist_to_breakout_pct)) ? Number(b.dist_to_breakout_pct) : 99;
        if (distA !== distB) return distA - distB;
      }
      return (Number(b.rs_nifty_pct) || -999) - (Number(a.rs_nifty_pct) || -999);
    });
  }

  function univBadge(u) {
    if (u === "YoungIPO") return '<span class="tag tag-ipo">YoungIPO</span>';
    if (u === "F&O+IPO") return '<span class="tag tag-fno">F&amp;O</span> <span class="tag tag-ipo">IPO</span>';
    return `<span class="tag tag-fno">${esc(u || "NSE")}</span>`;
  }

  function coilBadge(r) {
    return r.is_tight_coil
      ? '<span class="tag tag-tight">TIGHT</span>'
      : '<span class="tag tag-wide">WIDE</span>';
  }

  function statusBadge(r) {
    let label = r.status_label || (r.status === "forming" || r.is_forming ? "Forming" : String(r.status || "Confirmed").replace(/_/g, " "));
    const isForming = r.is_forming || r.status === "forming";
    if (isForming && !getIstClock().marketOpen) {
      const m = String(state.summary?.generated_at_ist || "").match(/(\d{2}:\d{2})/);
      if (m) label = `${label} @ ${m[1]}`;
    }
    return `<span class="tag ${isForming ? "tag-forming" : "tag-confirmed"}">${esc(label)}</span>`;
  }

  function fmtPct(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    const cls = n >= 0 ? "pos" : "neg";
    const sign = n > 0 ? "+" : "";
    return `<span class="${cls}">${sign}${n.toFixed(2)}%</span>`;
  }

  function fmtRisk(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    const cls = n <= 5.0 ? "risk-low" : n <= 8.0 ? "risk-med" : "risk-high";
    return `<span class="${cls}">${n.toFixed(2)}%</span>`;
  }

  // ---- Top Pills & Hero Strip (Non-Duplicate) ----
  function renderTopAndHero() {
    const s = state.summary;
    const pillsEl = document.getElementById("statusPills");
    if (!s) return;

    const clk = getIstClock();
    const fresh = getFreshnessInfo();
    const marketText = clk.isHoliday ? "NSE Holiday" : clk.marketOpen ? "Market Open" : "Market Closed";
    const marketCls = clk.isHoliday ? "pill-closed" : clk.marketOpen ? "pill-live" : "pill-closed";
    const counts = s.universe_counts || {};

    if (pillsEl) {
      const secAsof = (state.sectorMeta.sectors && state.sectorMeta.sectors.asof) || (state.sectorMeta.read && state.sectorMeta.read.asof) || "";
      const secStale = state.sectorMeta.staleDays > 3;
      const secPill = secAsof
        ? `<span class="pill ${secStale ? "pill-stale-warn" : "pill-muted"}" title="${secStale ? `Sector data is ${state.sectorMeta.staleDays} weekdays old (>3 trading days)` : "Daily sector rotation dataset date"}">Sector data as of ${esc(secAsof)}${secStale ? " (Stale)" : ""}</span>`
        : "";
      pillsEl.innerHTML = [
        `<span class="pill ${marketCls}">${esc(marketText)}</span>`,
        `<span class="pill ${fresh.cls}">${esc(fresh.text)}</span>`,
        `<span class="pill pill-muted">All NSE: ${esc(counts.TotalUnique ?? counts.AllNSE ?? ((counts["F&O"] ?? 0) + (counts.YoungIPO ?? 0)))} | F&amp;O: ${esc(counts["F&O"] ?? 0)} | Young IPO: ${esc(counts.YoungIPO ?? 0)}</span>`,
        secPill,
      ].filter(Boolean).join("");
    }

    const hm = document.getElementById("heroMarketStatus");
    const hl = document.getElementById("heroLastScan");
    const hc = document.getElementById("heroCoverageText");
    if (hm) hm.textContent = marketText;
    if (hl) hl.textContent = s.generated_at_ist || "-";

    const evalN = s.evaluated_count ?? (s.results?.[state.tf]?.evaluated ?? 0);
    const skipN = s.skipped_count ?? 0;
    if (hc) hc.textContent = `${evalN} evaluated, ${skipN} skipped`;

    const hp = document.getElementById("heroMarketPillText");
    const hf = document.getElementById("heroFreshPill");
    const mc = document.getElementById("mobileMarketChip");
    if (hp) hp.textContent = marketText;
    if (hf) hf.textContent = fresh.text;
    if (mc) mc.innerHTML = `<span class="dot"></span>${esc(clk.marketOpen ? "OPEN" : clk.isHoliday ? "HOLIDAY" : "CLOSED")}`;

    const uAll = document.getElementById("univCountAll");
    const uFno = document.getElementById("univCountFno");
    const uIpo = document.getElementById("univCountIpo");
    const fnoN = Number(counts["F&O"] ?? 0);
    const ipoN = Number(counts.YoungIPO ?? 0);
    const totalN = Number(counts.TotalUnique ?? counts.ALL ?? counts.AllNSE ?? (fnoN + ipoN));
    if (uAll) uAll.textContent = String(totalN);
    if (uFno) uFno.textContent = String(fnoN);
    if (uIpo) uIpo.textContent = String(ipoN);

    const pop = document.getElementById("skippedPopover");
    if (pop) {
      const skipped = s.skipped_symbols || [];
      pop.innerHTML = skipped.length
        ? `<strong>Skipped symbols (${skipped.length})</strong><div style="margin-top:4px;">${esc(skipped.slice(0, 80).join(", "))}${skipped.length > 80 ? ` ... +${skipped.length - 80} more` : ""}</div>`
        : "<strong>No symbols skipped</strong>";
    }
  }

  function renderKpis(breakouts, watchlist, evaluated) {
    const tightWatch = watchlist.filter((r) => r.is_tight_coil).length;
    const ready4 = watchlist.filter((r) => Number(r.readiness_score) >= 4).length;

    const crumbTf = document.getElementById("breadcrumbTf");
    if (crumbTf) crumbTf.textContent = state.tf.toUpperCase();

    const cards = [
      { label: `Breakouts (${state.tf.toUpperCase()})`, val: breakouts.length, cls: "pos", badge: "TRIGGER", bg: "bg-mint", sub: `${evaluated} scanned` },
      { label: "Coiling Watchlist", val: watchlist.length, cls: "", badge: "COIL", bg: "bg-yellow", sub: "Pre-breakout setups" },
      { label: "TIGHT Coils", val: tightWatch, cls: "pos", badge: "TIGHT", bg: "bg-cyan", sub: "Strict narrow box" },
      { label: "Ready 4/4", val: ready4, cls: "", badge: "SCORE", bg: "bg-coral", sub: "All 4 readiness checks" },
    ];
    document.getElementById("kpiGrid").innerHTML = cards
      .map(
        (c) => `
      <div class="bento-cell">
        <div class="bento-cell-top">
          <span class="bento-label">${esc(c.label)}</span>
          <span class="bento-tag ${c.bg}">${esc(c.badge)}</span>
        </div>
        <div class="bento-val ${c.cls}">${esc(c.val)}</div>
        <div class="bento-sub">${esc(c.sub)}</div>
      </div>`
      )
      .join("");
  }

  // ---- Header Tooltips ("?") & How It Works Drawer ----
  function getTermDefinition(term) {
    const terms = (state.summary && state.summary.rules && state.summary.rules.terms) || {};
    if (terms[term]) return terms[term];
    const fallback = {
      "CoilW%": "Consolidation box height as % of close.",
      DryVol: "Average volume inside the coil is lower than prior baseline volume.",
      RVol: "Time-of-day Relative Volume comparing cumulative 15m volume vs past 20 sessions.",
      Conf: "Confluence across other timeframes (1D / 1H / 15M).",
      "Dist%": "Percent distance below the breakout trigger price.",
      Ready: "Pre-breakout tightness score (0-4): contraction, compact box, DryVol, EMA9 hug.",
      "Risk%": "Stop distance from entry/trigger to coil low.",
      "RSI(14)": "14-period Wilder RSI measuring momentum strength.",
      "RS Nifty": "20-bar percentage outperformance of the stock relative to Nifty 50 (^NSEI).",
      "2R Target": "Projected 2:1 Reward:Risk price target = Entry + 2 * (Entry - Stop).",
      Sector: "NSE industry sector classification.",
      "52W High%": "Percent distance of close from the 52-week (252-session) daily high (0.00% = at high).",
    };
    return fallback[term] || "";
  }

  function showTermPopover(term, anchorEl) {
    const pop = document.getElementById("termPopover");
    const title = document.getElementById("termPopoverTitle");
    const body = document.getElementById("termPopoverBody");
    if (!pop || !title || !body) return;
    title.textContent = term;
    body.textContent = getTermDefinition(term);
    pop.classList.remove("hidden");

    const rect = anchorEl.getBoundingClientRect();
    const top = Math.min(window.innerHeight - 160, rect.bottom + 8);
    const left = Math.max(16, Math.min(window.innerWidth - 296, rect.left));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  function closeTermPopover() {
    document.getElementById("termPopover")?.classList.add("hidden");
  }

  function renderDrawerContent() {
    const body = document.getElementById("drawerBody");
    if (!body) return;
    const rData = state.summary && state.summary.rules;
    if (!rData) {
      body.innerHTML = '<div class="empty-state-box">Rules documentation loads with summary.json.</div>';
      return;
    }
    const rulesHtml = (rData.rules || [])
      .map(
        (r) => `
      <div class="drawer-card">
        <strong>${esc(r.label)} ${r.counts_toward_ready ? '<span class="ready-badge">Counts toward Ready</span>' : ""}</strong>
        <div><b>Threshold:</b> ${esc(r.threshold)}</div>
        <div style="margin-top:3px;color:var(--muted);">${esc(r.explanation)}</div>
        ${r.ready_criterion ? `<div style="margin-top:3px;"><em>${esc(r.ready_criterion)}</em></div>` : ""}
      </div>`
      )
      .join("");

    const termsHtml = Object.entries(rData.terms || {})
      .map(
        ([k, v]) => `
      <div class="drawer-card">
        <strong>${esc(k)}</strong>
        <div>${esc(v)}</div>
      </div>`
      )
      .join("");

    body.innerHTML = `<h3>Screening Rules</h3>${rulesHtml}<h3>Metrics &amp; Scoring Terms</h3>${termsHtml}`;
  }

  function openDrawer(triggerEl) {
    renderDrawerContent();
    state.lastFocusedEl = triggerEl || document.activeElement;
    document.getElementById("drawerBackdrop")?.classList.remove("hidden");
    const drawer = document.getElementById("rulesDrawer");
    if (drawer) {
      drawer.classList.remove("hidden");
      drawer.focus();
    }
  }

  function closeDrawer() {
    document.getElementById("rulesDrawer")?.classList.add("hidden");
    document.getElementById("drawerBackdrop")?.classList.add("hidden");
    if (state.lastFocusedEl && typeof state.lastFocusedEl.focus === "function") {
      state.lastFocusedEl.focus();
      state.lastFocusedEl = null;
    }
  }

  // ---- Sorting ----
  function sortRows(tableId, rows, cols) {
    const s = state.sort[tableId];
    if (!s || !cols[s.idx] || !cols[s.idx].sort) return rows;
    const get = cols[s.idx].sort;
    const dir = s.dir === "desc" ? -1 : 1;
    const isNil = (v) => v == null || (typeof v === "number" && Number.isNaN(v));
    return rows.slice().sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (isNil(x) && isNil(y)) return 0;
      if (isNil(x)) return 1;
      if (isNil(y)) return -1;
      if (typeof x === "string" || typeof y === "string") {
        return String(x).localeCompare(String(y)) * dir;
      }
      return (x - y) * dir;
    });
  }

  function wireSort(table, tableId) {
    table.querySelectorAll("th.sortable").forEach((th) => {
      const toggle = () => {
        const idx = Number(th.getAttribute("data-idx"));
        const cur = state.sort[tableId];
        if (cur && cur.idx === idx) {
          if (cur.dir === "asc") state.sort[tableId] = { idx, dir: "desc" };
          else delete state.sort[tableId];
        } else {
          state.sort[tableId] = { idx, dir: "asc" };
        }
        renderTables();
        const again = document.querySelector(`#${tableId} th[data-idx="${idx}"]`);
        if (again) again.focus();
      };
      th.addEventListener("click", (e) => {
        if (e.target.closest(".th-help")) return;
        toggle();
      });
      th.addEventListener("keydown", (e) => {
        if (e.target.closest(".th-help")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });

    table.querySelectorAll(".th-help").forEach((btn) => {
      const open = (e) => {
        e.stopPropagation();
        showTermPopover(btn.getAttribute("data-term"), btn);
      };
      btn.addEventListener("click", open);
      btn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open(e);
        }
      });
    });
  }

  function renderHeaderCell(c, i, sortState) {
    const helpBtn = HEADER_TERMS.has(c.label)
      ? `<button type="button" class="th-help" data-term="${esc(c.label)}" aria-label="Explain ${esc(c.label)}">?</button>`
      : "";
    if (!c.sort) return `<th><span class="th-inner">${esc(c.label)}${helpBtn}</span></th>`;
    const active = sortState && sortState.idx === i;
    const aria = active ? (sortState.dir === "desc" ? "descending" : "ascending") : "none";
    const arrow = active ? (sortState.dir === "desc" ? "&#9660;" : "&#9650;") : "";
    return `<th class="sortable" data-idx="${i}" tabindex="0" aria-sort="${aria}" title="Sort by ${esc(c.label)}"><span class="th-inner">${esc(c.label)}${helpBtn}<span class="sort-ind" aria-hidden="true">${arrow}</span></span></th>`;
  }

  function renderTable(tableId, storeKey, rows, cols, emptyTitle, emptyHint) {
    const table = document.getElementById(tableId);
    const s = state.sort[tableId];
    const sorted = sortRows(tableId, rows, cols);
    state.renderedRows[storeKey] = sorted;

    const thead = `<thead><tr>${cols.map((c, i) => renderHeaderCell(c, i, s)).join("")}</tr></thead>`;
    if (!sorted.length) {
      table.innerHTML = `${thead}<tbody><tr><td class="empty-row" colspan="${cols.length}"><div class="empty-state-box"><strong>${esc(emptyTitle)}</strong><div>${esc(emptyHint)}</div></div></td></tr></tbody>`;
      wireSort(table, tableId);
      return;
    }
    const tbody = sorted
      .map((r) => {
        const sel = state.selectedSymbol === r.symbol;
        const lowQual = storeKey === "breakouts" && (!r.is_tight_coil || !r.coil_dry_vol);
        const clsList = [sel ? "selected" : "", lowQual ? "row-low-quality" : ""].filter(Boolean).join(" ");
        const tds = cols.map((c) => `<td>${c.render(r)}</td>`).join("");
        return `<tr class="${clsList}" data-symbol="${esc(r.symbol)}" data-tf="${esc(r.timeframe || "")}" tabindex="0"${sel ? ' aria-current="true"' : ""}>${tds}</tr>`;
      })
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
    wireSort(table, tableId);
    wireStarButtons(table);
    table.querySelectorAll(".sd-sec-chip[data-sector-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSectorFocus(btn.getAttribute("data-sector-jump"));
      });
    });

    table.querySelectorAll("tbody tr[data-symbol]").forEach((tr) => {
      const open = () => {
        state.activeTableKey = storeKey;
        const tf = tr.getAttribute("data-tf") || state.tf;
        selectSymbol(tr.getAttribute("data-symbol"), tf, true);
      };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
  }

  function renderMobileCards(containerId, storeKey, rows, emptyTitle, emptyHint) {
    const host = document.getElementById(containerId);
    if (!host) return;
    if (!rows.length) {
      host.innerHTML = `<div class="empty-state-box"><strong>${esc(emptyTitle)}</strong><div>${esc(emptyHint)}</div></div>`;
      return;
    }
    host.innerHTML = rows
      .map((r) => {
        const sym = esc(r.symbol);
        const isSelected = state.selectedSymbol === r.symbol;
        const lowQual = storeKey === "breakouts" && (!r.is_tight_coil || !r.coil_dry_vol);
        if (storeKey === "forward") {
          const isStarred = state.starred.has(String(r.symbol).toUpperCase());
          return `
          <div class="m-card" data-symbol="${sym}" data-tf="${esc(r.timeframe || "")}">
            <div class="m-card-top">
              <div style="display:flex;align-items:center;gap:6px;">
                <button type="button" class="star-btn${isStarred ? " starred" : ""}" data-star="${sym}" aria-pressed="${isStarred ? "true" : "false"}" aria-label="Star ${sym}">${isStarred ? "&#9733;" : "&#9734;"}</button>
                <strong>${sym} (${esc(String(r.timeframe || "").toUpperCase())})</strong>
              </div>
              ${fmtOutcomeTag(r)}
            </div>
            <div class="m-card-grid">
              <div class="m-kv"><span>Date</span>${esc(r.date || "-")}</div>
              <div class="m-kv"><span>Price</span>${fmtNum(r.price)}</div>
              <div class="m-kv"><span>% Gain (7D)</span>${r.gain_7d_pct != null ? fmtPct(r.gain_7d_pct) : "-"}</div>
              <div class="m-kv"><span>SL</span>${fmtNum(r.sl)}</div>
              <div class="m-kv"><span>Target</span>${fmtNum(r.target)}</div>
              <div class="m-kv"><span>Peak 7D%</span>${r.peak_7d_pct != null ? fmtPct(r.peak_7d_pct) : "-"}</div>
            </div>
          </div>`;
        }
        if (storeKey === "signals") {
          return `
          <div class="m-card" data-symbol="${sym}" data-tf="${esc(r.timeframe || "")}">
            <div class="m-card-top"><strong>${sym} (${esc(String(r.timeframe || "").toUpperCase())})</strong>${fmtSignalCell("confirmed", r.confirmed)}</div>
            <div class="m-card-grid">
              <div class="m-kv"><span>Time</span>${esc(fmtSignalTime(r.timestamp))}</div>
              <div class="m-kv"><span>Close</span>${fmtNum(r.close)}</div>
              <div class="m-kv"><span>+5b / Latest</span>${r.ret_5b_pct != null ? fmtPct(r.ret_5b_pct) : "-"} / ${r.ret_latest_pct != null ? fmtPct(r.ret_latest_pct) : "-"}</div>
            </div>
          </div>`;
        }
        const secondMetric = storeKey === "breakouts"
          ? `<div class="m-kv"><span>Chg%</span>${fmtPct(r.pct_change)}</div>`
          : `<div class="m-kv"><span>Dist%</span>${fmtNum(r.dist_to_breakout_pct)}%</div>`;
        const secInfo = getSectorInfoForSymbol(r.symbol, r.sector);
        const secTag = secInfo && secInfo.sector
          ? `<button type="button" class="sd-sec-chip${secInfo.in_top7 ? " sd-sec-top7" : ""}" data-sector-jump="${esc(secInfo.sector)}">${esc(secInfo.sector)}${secInfo.rank ? ` #${secInfo.rank}` : ""}</button>`
          : "";
        const tags = [
          univBadge(r.universe),
          coilBadge(r),
          secTag,
          r.readiness_score != null ? `<span class="tag tag-fno">Ready ${esc(r.readiness_score)}/4</span>` : "",
        ].filter(Boolean).join(" ");
        const detailsHtml = `
          <div><span>2R Target:</span> ${fmtNum(r.target_2r)}</div>
          <div><span>RSI(14):</span> ${fmtNum(r.rsi14, 1)}</div>
          <div><span>RS Nifty:</span> ${r.rs_nifty_pct != null ? `${fmtNum(r.rs_nifty_pct)}%` : "-"}</div>
          <div><span>Sector:</span> ${esc(r.sector || "-")}</div>
          <div><span>CoilW%:</span> ${fmtNum(r.coil_width_pct)}%</div>
          <div><span>Contr:</span> ${fmtNum(r.contraction_ratio)}</div>
          <div><span>DryVol:</span> ${r.coil_dry_vol ? "Yes" : "No"}</div>
          <div><span>Conf:</span> ${esc(r.confluence || "-")}</div>
          ${r.rvol_ratio != null ? `<div><span>RVol:</span> ${fmtNum(r.rvol_ratio)}x</div>` : ""}
          ${(r.failed_rules || []).length ? `<div style="grid-column:1/-1;"><span>Failed:</span> ${esc(r.failed_rules.map(humanRule).join(", "))}</div>` : ""}
        `;
        const isStarred = state.starred.has(String(r.symbol).toUpperCase());
        return `
        <div class="m-card ${isSelected ? "selected" : ""} ${lowQual ? "row-low-quality" : ""}" data-symbol="${sym}">
          <div class="m-card-top">
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="star-btn${isStarred ? " starred" : ""}" data-star="${sym}" aria-pressed="${isStarred ? "true" : "false"}" aria-label="Star ${sym}">${isStarred ? "&#9733;" : "&#9734;"}</button>
              <div><strong>${sym}</strong> ${lowQual && !r.is_tight_coil ? '<span class="low-quality-note">Wide coil, lower quality</span>' : ""}</div>
            </div>
            ${statusBadge(r)}
          </div>
          <div class="m-card-grid">
            <div class="m-kv"><span>Close</span>${fmtNum(r.close)}</div>
            ${secondMetric}
            <div class="m-kv"><span>Risk%</span>${fmtRisk(r.risk_pct)}</div>
            <div class="m-kv"><span>Breakout</span>${fmtNum(r.breakout_level)}</div>
            <div class="m-kv"><span>Stop</span>${fmtNum(r.stop)}</div>
          </div>
          <div class="m-card-foot">
            <div>${tags}</div>
            <button type="button" class="btn-sm m-details-btn" aria-expanded="false">Details</button>
          </div>
          <div class="m-details-body hidden">${detailsHtml}</div>
        </div>`;
      })
      .join("");

    host.querySelectorAll(".m-details-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const card = btn.closest(".m-card");
        const body = card && card.querySelector(".m-details-body");
        if (!body) return;
        const hidden = body.classList.toggle("hidden");
        btn.setAttribute("aria-expanded", hidden ? "false" : "true");
        btn.textContent = hidden ? "Details" : "Hide";
      });
    });

    host.querySelectorAll(".m-card[data-symbol]").forEach((card) => {
      card.addEventListener("click", () => {
        state.activeTableKey = storeKey;
        const tf = card.getAttribute("data-tf") || state.tf;
        selectSymbol(card.getAttribute("data-symbol"), tf, true);
      });
    });
    host.querySelectorAll(".sd-sec-chip[data-sector-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSectorFocus(btn.getAttribute("data-sector-jump"));
      });
    });
    wireStarButtons(host);
  }

  function renderEarlyEntryStrip() {
    const host = document.getElementById("earlyEntryStrip");
    if (!host) return;
    const list = (state.summary && state.summary.early_entries) || [];
    const filtered = list.filter((item) => {
      if (!universeMatch(item.universe, state.univ)) return false;
      if (state.sectorFilter !== "ALL" && (item.sector || "Other") !== state.sectorFilter) return false;
      if (state.starredOnly && !state.starred.has(String(item.symbol).toUpperCase())) return false;
      return true;
    });
    if (!filtered.length) {
      host.classList.add("hidden");
      host.innerHTML = "";
      return;
    }
    host.classList.remove("hidden");
    const pills = filtered
      .slice(0, 12)
      .map((item) => {
        const tfsLabel = (item.trigger_tfs || [item.trigger_tf]).map((t) => String(t).toUpperCase()).join("+");
        const tightTag = item.is_tight_1d ? '<span class="early-tight">1D TIGHT</span>' : '<span class="early-tight">1D COIL</span>';
        return `<button type="button" class="press early-pill" data-early-sym="${esc(item.symbol)}" data-early-tf="${esc(item.trigger_tf)}"><strong>${esc(item.symbol)}</strong>${tightTag}<span class="early-trig">${esc(tfsLabel)} Trigger @ ${fmtNum(item.close)}</span></button>`;
      })
      .join("");
    host.innerHTML = `<div class="early-head"><span class="idx-chip bg-mint">EARLY ENTRY</span><span class="label-mono">1D Coils breaking out early on 15M / 1H</span></div><div class="early-pills">${pills}</div>`;
    host.querySelectorAll(".early-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-early-sym");
        const tf = btn.getAttribute("data-early-tf") || "15m";
        if (sym) selectSymbol(sym, tf, true);
      });
    });
  }

  function renderTables() {
    if (!state.summary) return;
    const clk = getIstClock();
    const tfData = (state.summary.results || {})[state.tf] || {};
    const breakouts = applyBestSetupsOrder(filterRows(tfData.breakouts), true);
    const watchlist = applyBestSetupsOrder(filterRows(tfData.watchlist), false);
    const nearMisses = filterRows(tfData.near_misses);

    document.getElementById("breakoutCount").textContent = String(breakouts.length);
    document.getElementById("watchlistCount").textContent = String(watchlist.length);
    document.getElementById("nearMissCount").textContent = String(nearMisses.length);
    renderTopAndHero();
    renderSectorStrip();
    renderEarlyEntryStrip();
    renderKpis(breakouts, watchlist, tfData.evaluated ?? 0);
    syncUrlState();

    const n = (k) => (r) => (r[k] == null || r[k] === "" ? null : Number(r[k]));
    const flag = (k) => (r) => (r[k] ? 1 : 0);
    const str = (k) => (r) => String(r[k] ?? "");
    const earningsBadge = (r) => {
      if (r.earnings_days == null || r.earnings_days < 0 || r.earnings_days > 7) return "";
      const txt = r.earnings_days === 0 ? "Earnings today" : `Earnings ${r.earnings_days}d`;
      return `<span class="earn-badge" title="Upcoming results: ${esc(r.earnings_date || "")}">${esc(txt)}</span>`;
    };
    const fmt52w = (v) => {
      const val = Number(v);
      if (!Number.isFinite(val)) return "-";
      const cls = val >= -5.0 ? "pos" : val >= -15.0 ? "" : "neg";
      return `<span class="${cls}">${val.toFixed(2)}%</span>`;
    };
    const symCol = {
      label: "Symbol",
      render: (r) => {
        const s = esc(r.symbol);
        const on = state.starred.has(String(r.symbol).toUpperCase());
        return `<span class="sym-cell"><button type="button" class="star-btn${on ? " starred" : ""}" data-star="${s}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${s}">${on ? "&#9733;" : "&#9734;"}</button><strong>${s}</strong>${earningsBadge(r)}</span>`;
      },
      sort: str("symbol"),
    };
    const sectorCol = {
      label: "Sector",
      render: (r) => {
        const info = getSectorInfoForSymbol(r.symbol, r.sector);
        const secName = (info && info.sector) || r.sector || "";
        if (!secName || secName === "-") return '<span class="sector-txt">-</span>';
        const rankTxt = info && info.rank ? ` #${info.rank}` : "";
        const topCls = info && info.in_top7 ? " sd-sec-top7" : "";
        return `<button type="button" class="sd-sec-chip${topCls}" data-sector-jump="${esc(secName)}" title="Open Sectors view for ${esc(secName)}${info && info.score ? ` (Score ${info.score})` : ""}">${esc(secName)}${esc(rankTxt)}</button>`;
      },
      sort: (r) => {
        const info = getSectorInfoForSymbol(r.symbol, r.sector);
        return (info && info.sector) || r.sector || "";
      },
    };
    const high52Col = { label: "52W High%", render: (r) => fmt52w(r.pct_from_52w_high), sort: n("pct_from_52w_high") };
    const rsCol = { label: "RS Nifty", render: (r) => (r.rs_nifty_pct != null ? fmtPct(r.rs_nifty_pct) : "-"), sort: n("rs_nifty_pct") };
    const rsiCol = { label: "RSI(14)", render: (r) => fmtNum(r.rsi14, 1), sort: n("rsi14") };
    const targetCol = { label: "2R Target", render: (r) => fmtNum(r.target_2r), sort: n("target_2r") };
    const univCol = { label: "Univ", render: (r) => univBadge(r.universe), sort: str("universe") };
    const coilCol = {
      label: "Coil",
      render: (r) => {
        const note = !r.is_tight_coil
          ? '<span class="low-quality-note">Wide coil, lower quality</span>'
          : !r.coil_dry_vol
          ? '<span class="low-quality-note">Lower dry-vol quality</span>'
          : "";
        return `${coilBadge(r)}${note}`;
      },
      sort: flag("is_tight_coil"),
    };
    const statusCol = { label: "Status", render: statusBadge, sort: str("status") };
    const closeCol = { label: "Close", render: (r) => fmtNum(r.close), sort: n("close") };
    const stopCol = { label: "Stop", render: (r) => fmtNum(r.stop), sort: n("stop") };
    const riskCol = { label: "Risk%", render: (r) => fmtRisk(r.risk_pct), sort: n("risk_pct") };
    const coilWCol = { label: "CoilW%", render: (r) => `${fmtNum(r.coil_width_pct)}%`, sort: n("coil_width_pct") };
    const dryCol = { label: "DryVol", render: (r) => (r.coil_dry_vol ? "Yes" : "No"), sort: flag("coil_dry_vol") };
    const confCol = { label: "Conf", render: (r) => esc(r.confluence || "-"), sort: str("confluence") };

    const emptyBkTitle = !clk.marketOpen
      ? "Market closed, showing last session"
      : `No breakouts yet today on ${state.tf.toUpperCase()}`;
    const emptyBkHint = !clk.marketOpen
      ? `No breakouts in the last session match your current filters. Next scan around ${nextScanHint()}.`
      : `Next scan around ${nextScanHint()}. Try another timeframe or relax filters.`;

    renderTable(
      "breakoutTable",
      "breakouts",
      breakouts,
      [
        symCol,
        univCol,
        sectorCol,
        coilCol,
        statusCol,
        closeCol,
        { label: "Chg%", render: (r) => fmtPct(r.pct_change), sort: n("pct_change") },
        { label: "Breakout", render: (r) => fmtNum(r.breakout_level), sort: n("breakout_level") },
        stopCol,
        targetCol,
        riskCol,
        coilWCol,
        dryCol,
        rsiCol,
        rsCol,
        high52Col,
        { label: "RVol", render: (r) => (r.rvol_ratio != null ? `${fmtNum(r.rvol_ratio)}x` : "-"), sort: n("rvol_ratio") },
        confCol,
        { label: "Setup", render: (r) => esc(r.setup || "-"), sort: str("setup") },
      ],
      emptyBkTitle,
      emptyBkHint
    );
    renderMobileCards("breakoutMobileCards", "breakouts", state.renderedRows.breakouts, emptyBkTitle, emptyBkHint);

    const emptyWlHint = !clk.marketOpen
      ? `Market closed, showing last session. Try switching timeframe or clearing filters.`
      : `Try viewing All Equities or switching timeframe.`;
    renderTable(
      "watchlistTable",
      "watchlist",
      watchlist,
      [
        symCol,
        univCol,
        sectorCol,
        coilCol,
        { label: "Ready", render: (r) => `<strong>${esc(r.readiness_score)}/4</strong>`, sort: n("readiness_score") },
        closeCol,
        { label: "Trigger", render: (r) => fmtNum(r.breakout_level), sort: n("breakout_level") },
        { label: "Dist%", render: (r) => `${fmtNum(r.dist_to_breakout_pct)}%`, sort: n("dist_to_breakout_pct") },
        stopCol,
        riskCol,
        coilWCol,
        dryCol,
        rsiCol,
        rsCol,
        high52Col,
        confCol,
        statusCol,
      ],
      "No coiling setups match your filters",
      emptyWlHint
    );
    renderMobileCards("watchlistMobileCards", "watchlist", state.renderedRows.watchlist, "No coiling setups match your filters", emptyWlHint);

    renderTable(
      "nearMissTable",
      "near_misses",
      nearMisses,
      [
        symCol,
        univCol,
        closeCol,
        coilWCol,
        { label: "Dist%", render: (r) => `${fmtNum(r.dist_to_breakout_pct)}%`, sort: n("dist_to_breakout_pct") },
        {
          label: "Failed Rules",
          render: (r) => {
            const f = r.failed_rules || [];
            return f.length ? f.map((x) => `<span class="rule-chip">${esc(humanRule(x))}</span>`).join(" ") : "-";
          },
          sort: (r) => (r.failed_rules || []).length,
        },
      ],
      "No near misses for this filter",
      "Clear symbol search or relax coil/volume filters to inspect near misses."
    );
    renderMobileCards("nearMissMobileCards", "near_misses", state.renderedRows.near_misses, "No near misses for this filter", "Clear search or adjust toggles.");

    if (!state.selectedSymbol) {
      const firstRow = breakouts[0] || watchlist[0] || nearMisses[0];
      if (firstRow) selectSymbol(firstRow.symbol, state.tf, false);
    }
    renderOutcomesView();
  }

  // ---- Signals Log & Track Record ----
  const SIGNAL_LABELS = {
    timestamp: "Time",
    timeframe: "TF",
    symbol: "Symbol",
    close: "Close",
    confirmed: "Status",
    ret_5b_pct: "+5b Ret%",
    ret_latest_pct: "Latest%",
  };

  function dedupeSignals(rows) {
    const seen = new Map();
    for (const r of rows) {
      const key = r.timestamp && r.symbol ? [r.timestamp, r.timeframe, r.symbol].join("|") : JSON.stringify(r);
      const prev = seen.get(key);
      if (!prev || (String(r.confirmed) === "True" && String(prev.confirmed) !== "True")) seen.set(key, r);
    }
    return Array.from(seen.values()).sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
  }

  function fmtSignalCell(key, val) {
    if (key === "timestamp") return esc(fmtSignalTime(val));
    if (key === "timeframe") return esc(String(val || "").toUpperCase());
    if (key === "symbol") return `<strong>${esc(val)}</strong>`;
    if (key === "close") return fmtNum(val);
    if (key === "ret_5b_pct" || key === "ret_latest_pct") return val !== "" && val != null ? fmtPct(val) : '<span class="muted-dash">&ndash;</span>';
    if (key === "confirmed") {
      const v = String(val ?? "").toLowerCase();
      if (v === "true") return '<span class="tag tag-confirmed">Confirmed</span>';
      if (v === "false") return '<span class="tag tag-forming">Unconfirmed</span>';
      if (v === "faded") return '<span class="rule-chip">Faded</span>';
      return '<span class="muted-dash">&ndash;</span>';
    }
    return esc(val);
  }

  function fmtOutcomeTag(r) {
    const out = String(r.outcome || "PENDING").toUpperCase();
    const daySuffix = r.hit_day ? ` (D${r.hit_day})` : "";
    if (out === "TARGET HIT") return `<span class="tag tag-hit-target">TARGET HIT${esc(daySuffix)}</span>`;
    if (out === "SL HIT") return `<span class="tag tag-hit-sl">SL HIT${esc(daySuffix)}</span>`;
    if (out.startsWith("TRACKING")) return `<span class="tag tag-tracking">${esc(out)}</span>`;
    if (out === "CLOSED 7D") return `<span class="tag tag-closed">CLOSED 7D</span>`;
    return `<span class="tag tag-fno">${esc(out)}</span>`;
  }

  function renderOutcomesView() {
    const out = state.summary && state.summary.signal_outcomes;
    const countEl = document.getElementById("outcomesCount");
    const bentoEl = document.getElementById("outcomesBento");
    const tableEl = document.getElementById("outcomesTable");
    if (!bentoEl || !tableEl) return;

    if (!out || !out.evaluated_signals) {
      if (countEl) countEl.textContent = "0";
      bentoEl.innerHTML = "";
      tableEl.innerHTML = '<tbody><tr><td class="empty-row"><div class="empty-state-box"><strong>No historical signal outcomes yet</strong><div>Forward returns accumulate automatically as logged signals advance across sessions.</div></div></td></tr></tbody>';
      renderTable("forwardTradesTable", "forward", [], [{ label: "Stock Name", render: () => "-" }], "No forward trades logged yet", "Breakout triggers in signals_log.csv will track for 7 days here.");
      renderMobileCards("forwardTradesMobileCards", "forward", [], "No forward trades logged yet", "Triggers track here for 7 days.");
      return;
    }
    const ov = out.overall || {};
    if (countEl) countEl.textContent = String(out.evaluated_signals || 0);

    const cards = [
      { label: "Tracked Trades", val: out.evaluated_signals ?? 0, tag: "7D", bg: "bg-cyan", cls: "", sub: `${ov.target_hits ?? 0} Target / ${ov.sl_hits ?? 0} SL` },
      { label: "7D Win Rate", val: ov.win_rate_7d_pct != null ? `${fmtNum(ov.win_rate_7d_pct, 1)}%` : "-", tag: "HIT", bg: "bg-mint", cls: "pos", sub: "Target hit or >0% at Day 7" },
      { label: "Avg 7D % Gain", val: ov.avg_gain_7d_pct != null ? `${ov.avg_gain_7d_pct > 0 ? "+" : ""}${fmtNum(ov.avg_gain_7d_pct)}%` : "-", tag: "AVG", bg: "bg-yellow", cls: Number(ov.avg_gain_7d_pct) >= 0 ? "pos" : "neg", sub: "Close after up to 7 sessions" },
      { label: "Avg Peak 7D%", val: ov.avg_peak_7d_pct != null ? `${ov.avg_peak_7d_pct > 0 ? "+" : ""}${fmtNum(ov.avg_peak_7d_pct)}%` : "-", tag: "PEAK", bg: "bg-coral", cls: "pos", sub: `10b MaxDD: ${ov.avg_mdd_10b_pct != null ? `${fmtNum(ov.avg_mdd_10b_pct)}%` : "-"}` },
    ];
    bentoEl.innerHTML = cards
      .map(
        (c) => `
      <div class="bento-cell outcome-tile">
        <div class="bento-cell-top"><span class="bento-label">${esc(c.label)}</span><span class="bento-tag ${c.bg}">${esc(c.tag)}</span></div>
        <div class="bento-val ${c.cls}">${esc(c.val)}</div>
        <div class="bento-sub">${esc(c.sub || "")}</div>
      </div>`
      )
      .join("");

    // Render 7-Day Forward Testing Trade Ledger
    const q = state.search.trim().toUpperCase();
    const rawTrades = out.forward_trades || [];
    const trades = rawTrades.filter((t) => {
      if (state.forwardTf !== "ALL" && String(t.timeframe).toLowerCase() !== state.forwardTf) return false;
      if (state.starredOnly && !state.starred.has(String(t.symbol).toUpperCase())) return false;
      if (q && !String(t.symbol).toUpperCase().includes(q)) return false;
      return true;
    });
    const fn = (k) => (r) => (r[k] == null || r[k] === "" ? null : Number(r[k]));
    const fstr = (k) => (r) => String(r[k] ?? "");
    renderTable(
      "forwardTradesTable",
      "forward",
      trades,
      [
        {
          label: "Stock Name",
          render: (r) => {
            const s = esc(r.symbol);
            const on = state.starred.has(String(r.symbol).toUpperCase());
            return `<span class="sym-cell"><button type="button" class="star-btn${on ? " starred" : ""}" data-star="${s}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${s}">${on ? "&#9733;" : "&#9734;"}</button><strong>${s}</strong></span>`;
          },
          sort: fstr("symbol"),
        },
        { label: "TF", render: (r) => esc(String(r.timeframe || "").toUpperCase()), sort: fstr("timeframe") },
        { label: "Date", render: (r) => esc(r.date || "-"), sort: fstr("timestamp") },
        { label: "Price", render: (r) => fmtNum(r.price), sort: fn("price") },
        { label: "% Gain (7D)", render: (r) => (r.gain_7d_pct != null ? fmtPct(r.gain_7d_pct) : '<span class="muted-dash">Day 0</span>'), sort: fn("gain_7d_pct") },
        { label: "Peak 7D%", render: (r) => (r.peak_7d_pct != null ? fmtPct(r.peak_7d_pct) : "-"), sort: fn("peak_7d_pct") },
        { label: "SL", render: (r) => fmtNum(r.sl), sort: fn("sl") },
        { label: "Target", render: (r) => fmtNum(r.target), sort: fn("target") },
        { label: "Days", render: (r) => `${esc(r.days_tracked ?? 0)}/7`, sort: fn("days_tracked") },
        { label: "Status", render: fmtOutcomeTag, sort: fstr("outcome") },
      ],
      "No 7-day forward trades match this filter",
      "Clear symbol search or select ALL timeframes."
    );
    renderMobileCards("forwardTradesMobileCards", "forward", state.renderedRows.forward, "No 7-day forward trades", "Try selecting ALL timeframes.");

    const tfRows = Object.entries(out.by_timeframe || {});
    if (!tfRows.length) {
      tableEl.innerHTML = '<tbody><tr><td class="empty-row"><div class="empty-state-box">Waiting for logged signals to gain forward bars.</div></td></tr></tbody>';
      return;
    }
    const fmtHz = (hz) => (hz ? `${fmtNum(hz.win_rate_pct, 1)}% (${hz.avg_ret_pct > 0 ? "+" : ""}${fmtNum(hz.avg_ret_pct)}%)` : "-");
    const thead = "<thead><tr><th>Timeframe</th><th>Signals</th><th>+1b Hit (Avg)</th><th>+3b Hit (Avg)</th><th>+5b Hit (Avg)</th><th>+10b Hit (Avg)</th><th>10b Avg MaxDD</th></tr></thead>";
    const tbody = tfRows
      .map(([tf, obj]) => {
        const h = obj.horizons || {};
        return `<tr>
          <td><strong>${esc(tf.toUpperCase())}</strong></td>
          <td>${esc(obj.count)}</td>
          <td>${esc(fmtHz(h["1b"]))}</td>
          <td>${esc(fmtHz(h["3b"]))}</td>
          <td>${esc(fmtHz(h["5b"]))}</td>
          <td>${esc(fmtHz(h["10b"]))}</td>
          <td class="neg">${obj.avg_mdd_10b_pct != null ? `${fmtNum(obj.avg_mdd_10b_pct)}%` : "-"}</td>
        </tr>`;
      })
      .join("");
    tableEl.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
  }

  function renderSignalsLog() {
    const raw = (state.summary && state.summary.recent_signals) || [];
    const rows = dedupeSignals(raw);
    state.renderedRows.signals = rows;
    const countEl = document.getElementById("signalsCount");
    countEl.textContent = String(rows.length);
    const removed = raw.length - rows.length;
    countEl.title = removed > 0 ? `${removed} duplicate rows hidden` : "";

    const table = document.getElementById("signalsTable");
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="empty-row"><div class="empty-state-box"><strong>No historical triggered signals recorded yet</strong><div>Confirmed breakout logs from signals_log.csv appear here automatically.</div></div></td></tr></tbody>';
      renderMobileCards("signalsMobileCards", "signals", [], "No historical triggered signals", "Signals log updates during scans.");
      return;
    }
    const keySet = new Set();
    rows.forEach((r) => Object.keys(r || {}).forEach((k) => keySet.add(k)));
    const headers = Array.from(keySet).slice(0, 8);
    const thead = `<thead><tr>${headers.map((h) => `<th>${esc(SIGNAL_LABELS[h] || h)}</th>`).join("")}</tr></thead>`;
    const tbody = rows
      .map((r) => `<tr data-symbol="${esc(r.symbol || "")}" data-tf="${esc(String(r.timeframe || state.tf).toLowerCase())}" tabindex="0">${headers.map((h) => `<td>${fmtSignalCell(h, r[h])}</td>`).join("")}</tr>`)
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
    table.querySelectorAll("tbody tr[data-symbol]").forEach((tr) => {
      const open = () => {
        const sym = tr.getAttribute("data-symbol");
        if (!sym) return;
        state.activeTableKey = "signals";
        selectSymbol(sym, tr.getAttribute("data-tf") || state.tf, true);
      };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
    renderMobileCards("signalsMobileCards", "signals", rows, "", "");
  }

  // ---- CSV & Copy Export ----
  function exportTableCsv(key) {
    const rows = state.renderedRows[key] || [];
    if (!rows.length) {
      announce(`No ${key} rows to export`);
      return;
    }
    const sigKeys = new Set();
    if (key === "signals") rows.forEach((r) => Object.keys(r || {}).forEach((k) => sigKeys.add(k)));
    const cols = key === "signals"
      ? Array.from(sigKeys)
      : key === "forward"
      ? ["symbol", "timeframe", "date", "price", "gain_7d_pct", "peak_7d_pct", "dd_7d_pct", "sl", "target", "risk_pct", "days_tracked", "hit_day", "outcome"]
      : ["symbol", "universe", "sector", "timeframe", "status_label", "close", "pct_change", "breakout_level", "stop", "target_2r", "target_3r", "risk_pct", "rsi14", "rs_nifty_pct", "dist_to_breakout_pct", "coil_width_pct", "coil_dry_vol", "rvol_ratio", "readiness_score", "confluence", "setup"];
    const escapeCsv = (v) => {
      const s = String(Array.isArray(v) ? v.join(";") : (v ?? ""));
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.join(","), ...rows.map((r) => cols.map((c) => escapeCsv(r[c])).join(","))];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tightcoil_${key}_${state.tf}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(`Downloaded ${rows.length} ${key} rows as CSV`);
  }

  async function copyTableSymbols(key, btnEl) {
    const rows = state.renderedRows[key] || [];
    const seen = new Set();
    const list = [];
    for (const r of rows) {
      const sym = String(r.symbol || "").trim().toUpperCase();
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      list.push(sym.includes(":") || sym.endsWith(".BO") ? sym : `NSE:${sym}`);
    }
    if (!list.length) {
      announce("No symbols to copy");
      return;
    }
    const text = list.join(",");
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      if (btnEl) {
        const orig = btnEl.textContent;
        btnEl.textContent = `Copied ${list.length}`;
        setTimeout(() => { btnEl.textContent = orig; }, 1600);
      }
      announce(`Copied ${list.length} TradingView symbols`);
    } catch (e) {
      announce("Could not access clipboard");
    }
  }

  // ---- Chart & Mobile Full-Screen Panel ----
  function destroyChart() {
    if (state.resizeObserver) {
      state.resizeObserver.disconnect();
      state.resizeObserver = null;
    }
    if (state.tvChart) {
      state.tvChart.remove();
      state.tvChart = null;
    }
  }

  function resizeActiveChart() {
    const container = document.getElementById("tvChart");
    if (state.tvChart && container && container.clientWidth > 0) {
      state.tvChart.applyOptions({
        width: container.clientWidth,
        height: container.clientHeight || 440,
      });
    }
  }

  function openChartDrawer() {
    const sec = document.getElementById("chartInspectorSection");
    if (!sec) return;
    const alreadyOpen = sec.classList.contains("inspector-drawer-open");
    sec.classList.add("inspector-drawer-open");
    document.getElementById("chartDrawerBackdrop")?.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    if (!alreadyOpen && (!history.state || !history.state.chartDrawer)) {
      history.pushState({ chartDrawer: true }, "");
    }
    requestAnimationFrame(resizeActiveChart);
  }

  function closeChartDrawer(fromPopstate) {
    const sec = document.getElementById("chartInspectorSection");
    if (!sec || !sec.classList.contains("inspector-drawer-open")) return;
    sec.classList.remove("inspector-drawer-open");
    document.getElementById("chartDrawerBackdrop")?.classList.add("hidden");
    document.body.style.overflow = "";
    if (!fromPopstate && history.state && history.state.chartDrawer) {
      history.back();
    }
    requestAnimationFrame(resizeActiveChart);
  }

  function renderSectorChartFallback(symbol, container, chartTitle, chartSubtitle, errMessage) {
    const fallbackSym = String(symbol || "").toUpperCase();
    const secInfo = getSectorInfoForSymbol(fallbackSym);
    document.getElementById("chartTitle").innerHTML = `${esc(fallbackSym)} ${secInfo ? `<button type="button" class="sd-sec-chip${secInfo.in_top7 ? " sd-sec-top7" : ""}" id="chartSecJumpBtn">${esc(secInfo.sector)}${secInfo.rank ? ` #${secInfo.rank}` : ""}</button>` : ""}`;
    document.getElementById("chartSecJumpBtn")?.addEventListener("click", () => openSectorFocus(secInfo.sector));

    Promise.all([
      fetchSectorJson("rs").catch(() => null),
      fetchSectorJson("setups-daily").catch(() => null),
      fetchSectorJson("setups-weekly").catch(() => null),
    ]).then(([rsData, dailyData, weeklyData]) => {
      if (state.selectedSymbol !== symbol) return;
      const rsRow = rsData && rsData.stocks && rsData.stocks[fallbackSym];
      const dailyHit = dailyData && dailyData.by_symbol && dailyData.by_symbol[fallbackSym];
      const weeklyHit = weeklyData && weeklyData.by_symbol && weeklyData.by_symbol[fallbackSym];
      const hasAny = Boolean(rsRow || secInfo || dailyHit || weeklyHit);
      if (!hasAny) {
        chartSubtitle.textContent = `Chart data unavailable (${errMessage})`;
        if (container) {
          container.innerHTML = `<div class="empty-state-box" style="margin:24px;">Chart payload unavailable (${esc(errMessage)})</div>`;
        }
        renderMetricsAndChecklist(null, null);
        return;
      }
      const isStarred = state.starred.has(fallbackSym);
      chartSubtitle.textContent = `Sector Desk overview · ${rsRow ? rsRow.name : "Daily RS Universe"}`;
      const chgBadge = rsRow && rsRow.chg_pct != null ? fmtPct(rsRow.chg_pct) : "-";
      const setupTags = [
        dailyHit ? `<span class="tag tag-confirmed">Daily Setup (${esc(dailyHit.sector)})</span>` : "",
        weeklyHit ? `<span class="tag tag-forming">Weekly Setup (${esc(weeklyHit.sector)})</span>` : "",
      ].filter(Boolean).join(" ") || '<span class="muted-dash">No Sector Desk swing setup tag</span>';

      if (container) {
        container.innerHTML = `
          <div class="sd-chart-fallback">
            <div class="sd-fb-head">
              <div>
                <div class="eyebrow">SECTOR DESK SYMBOL OVERVIEW</div>
                <h3 class="sd-fb-title">${esc(fallbackSym)} &mdash; ${esc((rsRow && rsRow.name) || "NSE Equity")}</h3>
                <p class="hint">Intraday chart bars are generated for F&amp;O &amp; Young IPO scanner symbols (~600); Sector Desk breadth metrics are shown below.</p>
              </div>
              <button type="button" class="press btn-sm star-btn${isStarred ? " starred" : ""}" id="fbStarBtn">${isStarred ? "&#9733; Starred" : "&#9734; Star"}</button>
            </div>
            <div class="sd-fb-kpis">
              <div class="bento-cell"><span class="bento-label">Last Close</span><div class="bento-val">${rsRow ? `&#8377;${fmtNum(rsRow.close)}` : "-"}</div></div>
              <div class="bento-cell"><span class="bento-label">Day Chg%</span><div class="bento-val">${chgBadge}</div></div>
              <div class="bento-cell"><span class="bento-label">RS Rating</span><div class="bento-val">${rsRow && rsRow.rs != null ? esc(rsRow.rs) : "-"}</div></div>
              <div class="bento-cell"><span class="bento-label">From 52W High</span><div class="bento-val">${rsRow && rsRow.from_52w_pct != null ? `${fmtNum(rsRow.from_52w_pct, 1)}%` : "-"}</div></div>
            </div>
            <div class="sd-fb-tags">
              <span><strong>Swing Setup Status:</strong> ${setupTags}</span>
              ${secInfo ? `<span><strong>Sector:</strong> <button type="button" class="sd-sec-chip${secInfo.in_top7 ? " sd-sec-top7" : ""}" id="fbSecBtn">${esc(secInfo.sector)}${secInfo.rank ? ` #${secInfo.rank}` : ""}</button></span>` : ""}
            </div>
            <div class="sd-fb-actions">
              <button type="button" class="press btn-sm" id="fbAddJournalBtn">+ Log Trade in Journal</button>
              <button type="button" class="press btn-sm" id="fbCalcBtn">Open Position Calculator</button>
            </div>
          </div>`;
        container.querySelector("#fbStarBtn")?.addEventListener("click", () => {
          toggleStar(fallbackSym);
          renderSectorChartFallback(symbol, container, chartTitle, chartSubtitle, errMessage);
        });
        container.querySelector("#fbSecBtn")?.addEventListener("click", () => openSectorFocus(secInfo.sector));
        container.querySelector("#fbAddJournalBtn")?.addEventListener("click", () => {
          closeChartDrawer(false);
          goTo("journal");
          setTimeout(() => window.TightCoilSector?.prefillJournal?.({ symbol: fallbackSym, entry: rsRow?.close || "" }), 80);
        });
        container.querySelector("#fbCalcBtn")?.addEventListener("click", () => {
          closeChartDrawer(false);
          goTo("tools");
          setTimeout(() => window.TightCoilSector?.prefillCalculator?.({ entry: rsRow?.close || "" }), 80);
        });
      }
      renderMetricsAndChecklist(rsRow ? {
        close: rsRow.close,
        sector: (secInfo && secInfo.sector) || rsRow.sector || "-",
        pct_from_52w_high: rsRow.from_52w_pct,
        rs_nifty_pct: null,
        _sd_rs: rsRow.rs,
        _sd_daily: Boolean(dailyHit),
        _sd_weekly: Boolean(weeklyHit),
      } : null, null, true);
    });
  }

  async function selectSymbol(symbol, preferredTf, userInitiated) {
    state.selectedSymbol = symbol;
    if (preferredTf) state.chartTf = preferredTf;
    syncUrlState();
    renderTablesHighlight();
    if (userInitiated) openChartDrawer();

    let payload = state.chartDataCache.get(symbol);
    if (!payload) {
      document.getElementById("chartTitle").textContent = symbol;
      document.getElementById("chartSubtitle").textContent = "Fetching chart bars and overlays...";
      const chartBox = document.getElementById("tvChart");
      destroyChart();
      if (chartBox) chartBox.innerHTML = '<div class="skeleton skeleton-chart"></div>';
      try {
        const resp = await fetch(`data/charts/${safeFilename(symbol)}.json`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        payload = await resp.json();
        state.chartDataCache.set(symbol, payload);
      } catch (err) {
        renderSectorChartFallback(
          symbol,
          chartBox,
          document.getElementById("chartTitle"),
          document.getElementById("chartSubtitle"),
          err.message
        );
        return;
      }
    }

    if (!payload.timeframes[state.chartTf]) {
      const available = Object.keys(payload.timeframes || {});
      if (available.length) state.chartTf = available[0];
    }

    updateChartTfButtons(payload);
    renderChart(payload);
    if (userInitiated) announce(`Loaded ${symbol} chart on ${state.chartTf.toUpperCase()}`);
  }

  function renderTablesHighlight() {
    document.querySelectorAll(".data-table tbody tr[data-symbol], .m-card[data-symbol]").forEach((el) => {
      const on = el.getAttribute("data-symbol") === state.selectedSymbol;
      el.classList.toggle("selected", on);
      if (el.tagName === "TR") {
        if (on) el.setAttribute("aria-current", "true");
        else el.removeAttribute("aria-current");
      }
    });
  }

  function updateChartTfButtons(payload) {
    document.querySelectorAll("#chartTfTabs .seg-btn").forEach((btn) => {
      const ctf = btn.getAttribute("data-ctf");
      btn.classList.toggle("active", ctf === state.chartTf);
      btn.disabled = !(payload.timeframes && payload.timeframes[ctf]);
    });
  }

  function renderChart(payload) {
    const tfData = (payload.timeframes || {})[state.chartTf];
    const container = document.getElementById("tvChart");
    destroyChart();

    if (!tfData || !tfData.candles || !tfData.candles.length) {
      document.getElementById("chartTitle").innerHTML = `${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())}`;
      document.getElementById("chartSubtitle").textContent = "No candle data available for this timeframe";
      if (container) {
        container.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>No data for this timeframe</strong><div>Select another Chart timeframe above.</div></div>`;
      }
      renderMetricsAndChecklist(null, null);
      return;
    }

    const pal = getChartPalette();
    const ev = tfData.eval;
    document.getElementById("chartTitle").innerHTML = `${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())} ${univBadge(payload.universe)}`;
    document.getElementById("chartSubtitle").textContent = ev
      ? `${ev.passed_required ? "BREAKOUT" : ev.is_coiling_watchlist ? "WATCHLIST" : "NEAR MISS"} | ${ev.status_label || ev.status} | Ready ${ev.readiness_score}/4 | Coil ${ev.coil_tag}`
      : `Updated ${payload.generated_at_ist}`;

    container.innerHTML = "";
    const chart = LightweightCharts.createChart(container, {
      width: container.clientWidth || 640,
      height: container.clientHeight || 440,
      layout: {
        background: { color: pal.bg },
        textColor: pal.text,
      },
      grid: {
        vertLines: { color: pal.grid },
        horzLines: { color: pal.grid },
      },
      timeScale: {
        borderColor: pal.border,
        timeVisible: state.chartTf !== "1d" && state.chartTf !== "1w",
        secondsVisible: false,
      },
      rightPriceScale: { borderColor: pal.border },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
    state.tvChart = chart;

    if (typeof ResizeObserver === "function") {
      state.resizeObserver = new ResizeObserver((entries) => {
        if (!state.tvChart || !entries.length) return;
        const w = Math.floor(entries[0].contentRect.width);
        if (w > 0) state.tvChart.applyOptions({ width: w });
      });
      state.resizeObserver.observe(container);
    }

    const shotBtn = document.getElementById("shotBtn");
    if (shotBtn) {
      shotBtn.disabled = typeof chart.takeScreenshot !== "function";
    }

    const candleSeries = chart.addCandlestickSeries({
      upColor: pal.up,
      downColor: pal.down,
      borderVisible: false,
      wickUpColor: pal.up,
      wickDownColor: pal.down,
    });
    candleSeries.setData(
      tfData.candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const showRsi = Boolean(document.getElementById("showRsi")?.checked && tfData.rsi14 && tfData.rsi14.length);

    if (showRsi) {
      candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.36 } });
    }

    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
      scaleMargins: showRsi ? { top: 0.66, bottom: 0.21 } : { top: 0.8, bottom: 0 },
    });
    volSeries.setData(
      tfData.candles.map((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? pal.upVol : pal.downVol,
      }))
    );

    if (showRsi) {
      const rsiSeries = chart.addLineSeries({
        color: pal.ema200,
        lineWidth: 1.5,
        priceScaleId: "rsi",
        priceLineVisible: false,
        lastValueVisible: true,
        title: "RSI(14)",
      });
      chart.priceScale("rsi").applyOptions({
        scaleMargins: { top: 0.82, bottom: 0.02 },
        borderColor: pal.border,
      });
      rsiSeries.setData(tfData.rsi14);
      [70, 50, 30].forEach((lvl) => {
        rsiSeries.createPriceLine({
          price: lvl,
          color: pal.border,
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: false,
        });
      });
    }

    if (document.getElementById("showEmas").checked) {
      const emaSpecs = [
        ["ema9", pal.ema9, "EMA 9"],
        ["ema21", pal.ema21, "EMA 21"],
        ["ema50", pal.ema50, "EMA 50"],
        ["ema200", pal.ema200, "EMA 200"],
      ];
      for (const [key, color, title] of emaSpecs) {
        if (tfData[key] && tfData[key].length) {
          const line = chart.addLineSeries({
            color,
            lineWidth: 1.5,
            priceLineVisible: false,
            lastValueVisible: false,
            title,
          });
          line.setData(tfData[key]);
        }
      }
    }

    if (document.getElementById("showLevels").checked && ev) {
      if (Number.isFinite(Number(ev.breakout_level))) {
        candleSeries.createPriceLine({
          price: ev.breakout_level,
          color: pal.trigger,
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: "Breakout",
        });
      }
      if (Number.isFinite(Number(ev.stop))) {
        candleSeries.createPriceLine({
          price: ev.stop,
          color: pal.stop,
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: true,
          title: "Stop",
        });
      }
    }

    if (document.getElementById("showTargets")?.checked && ev) {
      if (Number.isFinite(Number(ev.target_2r))) {
        candleSeries.createPriceLine({
          price: ev.target_2r,
          color: pal.up,
          lineWidth: 1.5,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: "2R",
        });
      }
      if (Number.isFinite(Number(ev.target_3r))) {
        candleSeries.createPriceLine({
          price: ev.target_3r,
          color: pal.ema50,
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: true,
          title: "3R",
        });
      }
    }

    if (document.getElementById("showCoil").checked) {
      if (tfData.wedge && tfData.wedge.upper && tfData.wedge.lower) {
        const uLine = chart.addLineSeries({ color: pal.coil, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        const lLine = chart.addLineSeries({ color: pal.coil, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        uLine.setData(tfData.wedge.upper);
        lLine.setData(tfData.wedge.lower);
      } else if (tfData.coil_box) {
        const b = tfData.coil_box;
        if (b.start_time !== b.end_time) {
          const topLine = chart.addLineSeries({ color: pal.coil, lineWidth: 1.5, lineStyle: LightweightCharts.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false });
          const botLine = chart.addLineSeries({ color: pal.coil, lineWidth: 1.5, lineStyle: LightweightCharts.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false });
          topLine.setData([{ time: b.start_time, value: b.high }, { time: b.end_time, value: b.high }]);
          botLine.setData([{ time: b.start_time, value: b.low }, { time: b.end_time, value: b.low }]);
        }
      }
    }

    if (document.getElementById("showPivots").checked && tfData.pivots) {
      const piv = tfData.pivots;
      const modeChar = (piv.mode && String(piv.mode)[0]) || "P";
      const pSpecs = [
        ["R2", pal.pivotR2],
        ["R1", pal.pivotR1],
        ["P", pal.pivotP],
        ["S1", pal.pivotS1],
        ["S2", pal.pivotS2],
      ];
      for (const [k, color] of pSpecs) {
        if (piv[k] != null && Number.isFinite(Number(piv[k]))) {
          candleSeries.createPriceLine({
            price: piv[k],
            color,
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: `${modeChar} ${k}`,
          });
        }
      }
    }

    chart.timeScale().fitContent();
    renderMetricsAndChecklist(ev, tfData.candles[tfData.candles.length - 1]);
  }

  function enlargeChartHeaderWithSector(fallbackSector, secInfo) {
    const sym = String(state.selectedSymbol || "").toUpperCase();
    if (!sym) return;
    const titleEl = document.getElementById("chartTitle");
    if (titleEl && secInfo && secInfo.sector && !titleEl.querySelector(".sd-sec-chip")) {
      const rankTxt = secInfo.rank ? ` #${secInfo.rank}` : "";
      const topCls = secInfo.in_top7 ? " sd-sec-top7" : "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sd-sec-chip${topCls}`;
      btn.textContent = `${secInfo.sector}${rankTxt}`;
      btn.title = `Open Sectors view for ${secInfo.sector}`;
      btn.addEventListener("click", () => openSectorFocus(secInfo.sector));
      titleEl.appendChild(document.createTextNode(" "));
      titleEl.appendChild(btn);
    }

    // Lazily enrich Chart Inspector metrics with Sector Desk RS & Swing Setup badges
    Promise.all([
      fetchSectorJson("rs").catch(() => null),
      fetchSectorJson("setups-daily").catch(() => null),
      fetchSectorJson("setups-weekly").catch(() => null),
    ]).then(([rsData, dailyData, weeklyData]) => {
      if (String(state.selectedSymbol || "").toUpperCase() !== sym) return;
      const metricsEl = document.getElementById("chartMetrics");
      if (!metricsEl) return;
      const rsRow = rsData && rsData.stocks && rsData.stocks[sym];
      const dailyHit = dailyData && dailyData.by_symbol && dailyData.by_symbol[sym];
      const weeklyHit = weeklyData && weeklyData.by_symbol && weeklyData.by_symbol[sym];
      metricsEl.querySelectorAll(".sd-extra-metric").forEach((el) => el.remove());

      const extras = [];
      if (rsRow && rsRow.rs != null) {
        extras.push(`<div class="metric-box sd-extra-metric">SD RS Rating<strong>${esc(rsRow.rs)}</strong></div>`);
      }
      if (dailyHit || weeklyHit) {
        const txt = [dailyHit ? "Daily" : "", weeklyHit ? "Weekly" : ""].filter(Boolean).join(" + ");
        extras.push(`<div class="metric-box sd-extra-metric">Swing Setup<strong class="pos">${esc(txt)}</strong></div>`);
      }
      if (extras.length) metricsEl.insertAdjacentHTML("beforeend", extras.join(""));
    });
  }

  function renderMetricsAndChecklist(ev, lastBar, isFallback) {
    const metricsEl = document.getElementById("chartMetrics");
    const listEl = document.getElementById("ruleChecklist");
    const sumEl = document.getElementById("checklistSummary");
    if (!ev) {
      metricsEl.innerHTML = lastBar
        ? `<div class="metric-box">Last Close<strong>${fmtNum(lastBar.close)}</strong></div>`
        : "";
      if (sumEl) sumEl.textContent = "";
      listEl.innerHTML = '<div class="empty-state-box">No rule checklist attached for this bar.</div>';
      updatePositionSizeHelper(null);
      return;
    }
    if (isFallback) {
      const sym = String(state.selectedSymbol || "").toUpperCase();
      const boxes = [
        ["Close", fmtNum(ev.close)],
        ["SD RS Rating", ev._sd_rs != null ? String(ev._sd_rs) : "-"],
        ["52W High%", ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high, 1)}%` : "-"],
        ["Sector", ev.sector || "-"],
      ];
      metricsEl.innerHTML = boxes
        .map(([k, v]) => `<div class="metric-box">${esc(k)}<strong>${esc(v)}</strong></div>`)
        .join("");
      if (sumEl) sumEl.textContent = "Sector Desk coverage symbol (daily close & breadth dataset).";
      listEl.innerHTML = `
        <div class="rule-item ${ev._sd_daily ? "rule-pass" : "rule-warn"}"><div class="rule-top"><strong>${ev._sd_daily ? "PASS" : "INFO"} &middot; Daily Swing Setup</strong></div><div>${ev._sd_daily ? `${esc(sym)} appears in today's Sector Desk Daily Setups.` : "Not listed in today's Daily Swing Setups."}</div></div>
        <div class="rule-item ${ev._sd_weekly ? "rule-pass" : "rule-warn"}"><div class="rule-top"><strong>${ev._sd_weekly ? "PASS" : "INFO"} &middot; Weekly Swing Setup</strong></div><div>${ev._sd_weekly ? `${esc(sym)} appears in Sector Desk Weekly Setups.` : "Not listed in Weekly Swing Setups."}</div></div>`;
      updatePositionSizeHelper(ev);
      return;
    }

    const secInfo = getSectorInfoForSymbol(state.selectedSymbol, ev.sector);
    const boxes = [
      ["Close", fmtNum(ev.close)],
      ["Breakout", fmtNum(ev.breakout_level)],
      ["Stop", fmtNum(ev.stop)],
      ["2R Target", fmtNum(ev.target_2r)],
      ["Risk%", Number.isFinite(Number(ev.risk_pct)) ? `${fmtNum(ev.risk_pct)}%` : "-"],
      ["CoilW%", `${fmtNum(ev.coil_width_pct)}% (${ev.coil_bars ?? "-"}b)`],
      ["RSI(14)", fmtNum(ev.rsi14, 1)],
      ["RS Nifty", ev.rs_nifty_pct != null ? `${ev.rs_nifty_pct > 0 ? "+" : ""}${fmtNum(ev.rs_nifty_pct)}%` : "-"],
      ["52W High%", ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high)}%` : "-"],
      ["Ready", `${ev.readiness_score ?? 0}/4`],
      ["DryVol", ev.coil_dry_vol ? "Yes" : "No"],
      ["Confluence", ev.confluence || "-"],
      ["Sector", secInfo ? `${secInfo.sector}${secInfo.rank ? ` (#${secInfo.rank})` : ""}` : (ev.sector || "-")],
    ];
    metricsEl.innerHTML = boxes
      .map(([k, v]) => `<div class="metric-box">${esc(k)}<strong>${esc(v)}</strong></div>`)
      .join("");
    enlargeChartHeaderWithSector(ev.sector, secInfo);

    const failed = new Set(ev.failed_rules || []);
    const entries = Object.entries(ev.rule_details || {});
    const reqRules = (ev.timeframe === "1d" || ev.timeframe === "1w")
      ? ["trend", "emas_rising", "breakout", "fresh_breakout", "not_extended", "strong_close"]
      : ["trend", "emas_rising", "breakout", "fresh_breakout", "not_extended", "strong_close", "coil_range", "coil_contraction"];
    const reqPassed = reqRules.filter((r) => !failed.has(r)).length;
    if (sumEl) {
      sumEl.textContent = `${reqPassed} of ${reqRules.length} required rules passed · Ready ${ev.readiness_score ?? 0}/4`;
    }

    if (!entries.length) {
      listEl.innerHTML = '<div class="empty-state-box">No individual rules recorded.</div>';
    } else {
      const readyRuleIds = new Set(["coil_range", "coil_contraction"]);
      listEl.innerHTML = entries
        .map(([name, detail]) => {
          const text = String(detail ?? "");
          const m = text.match(/^\s*(PASS|FAIL|WARN(?:\s*\(optional\))?)\b\s*/i);
          const tagWord = m ? m[1].toUpperCase() : "";
          const body = m ? text.slice(m[0].length) : text;
          let cls = "rule-pass";
          let label = "PASS";
          if (failed.has(name) || tagWord === "FAIL") {
            cls = "rule-fail";
            label = "FAIL";
          } else if (tagWord.startsWith("WARN")) {
            cls = "rule-warn";
            label = "WARN";
          }
          const readyNote = readyRuleIds.has(name) ? '<span class="ready-badge">Ready rule</span>' : "";
          return `<div class="rule-item ${cls}"><div class="rule-top"><strong>${label} &middot; ${esc(humanRule(name))}</strong>${readyNote}</div><div>${esc(body)}</div></div>`;
        })
        .join("");
    }
    updatePositionSizeHelper(ev);
  }

  // ---- Position Size Helper (Unified with Tools Calculator) ----
  function loadPosInputs() {
    try {
      const raw = JSON.parse(localStorage.getItem(POS_STORAGE_KEY) || "{}");
      const cap = document.getElementById("posCapital");
      const rsk = document.getElementById("posRiskPct");
      const rm = document.getElementById("posRMult");
      const brk = document.getElementById("posBrokerage");
      if (cap && raw.capital != null) cap.value = raw.capital;
      if (rsk && raw.riskPct != null) rsk.value = raw.riskPct;
      if (rm && raw.rMult != null) rm.value = raw.rMult;
      if (brk && raw.brokerage != null) brk.value = raw.brokerage;
    } catch (e) {}
  }

  function savePosInputs() {
    try {
      const prev = JSON.parse(localStorage.getItem(POS_STORAGE_KEY) || "{}");
      const cap = document.getElementById("posCapital")?.value || prev.capital || "100000";
      const rsk = document.getElementById("posRiskPct")?.value || prev.riskPct || "1.0";
      const rm = document.getElementById("posRMult")?.value || prev.rMult || "2.0";
      const brk = document.getElementById("posBrokerage")?.value ?? prev.brokerage ?? "40";
      localStorage.setItem(POS_STORAGE_KEY, JSON.stringify({ ...prev, capital: cap, riskPct: rsk, rMult: rm, brokerage: brk }));
    } catch (e) {}
  }

  function updatePositionSizeHelper(evOpt) {
    const outEl = document.getElementById("posOutput");
    if (!outEl) return;
    let ev = evOpt;
    if (ev === undefined && state.selectedSymbol) {
      const payload = state.chartDataCache.get(state.selectedSymbol);
      ev = payload?.timeframes?.[state.chartTf]?.eval || null;
    }
    if (!ev || (ev.stop == null && !ev.close)) {
      outEl.textContent = "Select a stock to calculate quantity.";
      return;
    }
    const capital = Number(document.getElementById("posCapital")?.value);
    const riskPct = Number(document.getElementById("posRiskPct")?.value);
    const rMult = Number(document.getElementById("posRMult")?.value) || 2.0;
    const brokerage = Math.max(0, Number(document.getElementById("posBrokerage")?.value) || 0);
    const entry = Number(ev.passed_required ? ev.close : (ev.breakout_level || ev.close));
    const stop = Number(ev.stop);
    const perShare = entry - stop;

    if (!Number.isFinite(capital) || !Number.isFinite(riskPct) || capital <= 0 || riskPct <= 0 || !Number.isFinite(perShare) || perShare <= 0) {
      outEl.textContent = "Invalid entry/stop or inputs for sizing. Open Tools for manual target/stop.";
      return;
    }
    const riskAmt = capital * (riskPct / 100);
    const qty = Math.floor(Math.max(0, riskAmt - brokerage) / perShare);
    const posVal = qty * entry;
    const target = entry + perShare * rMult;
    const netProfit = Math.max(0, qty * perShare * rMult - brokerage);
    outEl.innerHTML = `<strong>Qty: ${qty} shares</strong> &middot; Entry ${fmtNum(entry)} / SL ${fmtNum(stop)} / Target(${rMult}R): ${fmtNum(target)}<br/>Position: &#8377;${Math.round(posVal).toLocaleString("en-IN")} &middot; Net Risk: &#8377;${Math.round(qty * perShare + brokerage).toLocaleString("en-IN")} &middot; Exp Profit: &#8377;${Math.round(netProfit).toLocaleString("en-IN")}`;
  }

  // ---- Browser Notifications ----
  function syncNotifyBtn() {
    const btn = document.getElementById("notifyToggle");
    const lbl = document.getElementById("notifyLabel");
    if (!btn || !lbl) return;
    btn.setAttribute("aria-pressed", state.notifyEnabled ? "true" : "false");
    lbl.textContent = state.notifyEnabled ? "Notify: On" : "Notify: Off";
  }

  async function toggleBrowserNotify() {
    if (state.notifyEnabled) {
      state.notifyEnabled = false;
      try { localStorage.setItem(NOTIFY_STORAGE_KEY, "off"); } catch (e) {}
      syncNotifyBtn();
      announce("Browser notifications turned off");
      return;
    }
    if (typeof Notification === "undefined") {
      announce("Browser notifications are not supported here");
      return;
    }
    let perm = Notification.permission;
    if (perm === "default") {
      perm = await Notification.requestPermission();
    }
    if (perm !== "granted") {
      announce("Notification permission was not granted");
      return;
    }
    state.notifyEnabled = true;
    try { localStorage.setItem(NOTIFY_STORAGE_KEY, "on"); } catch (e) {}
    syncNotifyBtn();
    checkBreakoutNotifications(false);
    announce("Browser alerts enabled for new breakouts");
  }

  function checkBreakoutNotifications(fireAlerts) {
    if (!state.summary) return;
    const currentKeys = [];
    const rowsByKey = new Map();
    for (const [tf, obj] of Object.entries(state.summary.results || {})) {
      for (const r of (obj.breakouts || [])) {
        const k = `${tf}|${r.symbol}|${r.timestamp}`;
        currentKeys.push(k);
        rowsByKey.set(k, r);
      }
    }
    let prev = [];
    try { prev = JSON.parse(localStorage.getItem(SEEN_BK_KEY) || "[]"); } catch (e) {}
    const prevSet = new Set(prev);
    const fresh = currentKeys.filter((k) => !prevSet.has(k));
    try { localStorage.setItem(SEEN_BK_KEY, JSON.stringify(currentKeys)); } catch (e) {}

    if (fireAlerts && state.notifyEnabled && prev.length && fresh.length && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const sample = fresh.slice(0, 3).map((k) => {
        const r = rowsByKey.get(k);
        return `${r.symbol} (${String(r.timeframe).toUpperCase()}) @ ${fmtNum(r.close)}`;
      }).join(", ");
      new Notification(`Tight-Coil: ${fresh.length} new breakout(s)`, { body: sample });
    }
  }

  // ---- Navigation & Synced Filters ----
  function setUniverse(univVal) {
    state.univ = univVal;
    document.querySelectorAll("#univTabs .univ-item").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-univ") === univVal);
    });
    document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-muniv") === univVal);
    });
    renderTables();
  }

  function setSearchQuery(val) {
    state.search = val || "";
    const desk = document.getElementById("searchInput");
    const mob = document.getElementById("mobileSearchInput");
    if (desk && desk.value !== state.search) desk.value = state.search;
    if (mob && mob.value !== state.search) mob.value = state.search;
    renderTables();
    if (window.TightCoilSector && typeof window.TightCoilSector.onSearchChange === "function") {
      try { window.TightCoilSector.onSearchChange(state.search); } catch (e) {}
    }
  }

  function closeMobileMoreSheet() {
    document.getElementById("mobileMoreSheet")?.classList.add("hidden");
    document.getElementById("mobileMoreBackdrop")?.classList.add("hidden");
    document.getElementById("mobileMoreBtn")?.setAttribute("aria-expanded", "false");
  }

  function openMobileMoreSheet() {
    document.getElementById("mobileMoreBackdrop")?.classList.remove("hidden");
    document.getElementById("mobileMoreSheet")?.classList.remove("hidden");
    document.getElementById("mobileMoreBtn")?.setAttribute("aria-expanded", "true");
  }

  function switchView(viewName, scrollTargetId, opts) {
    const view = ALL_VIEWS.has(viewName) ? viewName : "scanner";
    state.activeView = view;
    state.activeNav = scrollTargetId || view;

    document.querySelectorAll("#viewTabs .view-tab").forEach((b) => {
      const active = b.getAttribute("data-view") === view;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });

    const viewIds = {
      scanner: "scannerView",
      signals: "signalsView",
      outcomes: "outcomesView",
      sectors: "sectorsView",
      rotation: "rotationView",
      swing: "swingView",
      journal: "journalView",
      tools: "toolsView",
    };
    Object.entries(viewIds).forEach(([k, id]) => {
      document.getElementById(id)?.classList.toggle("hidden", k !== view);
    });

    const crumbSection = document.getElementById("breadcrumbSection");
    if (crumbSection) {
      const labelMap = {
        scanner: "Scanner",
        signals: "Signals Log",
        outcomes: "Track Record",
        watchlist: "Watchlist",
        nearmisses: "Near Misses",
        sectors: "Sectors",
        rotation: "Rotation (RRG)",
        swing: "Swing Setups",
        journal: "Trade Journal",
        tools: "Tools & Finder",
      };
      crumbSection.textContent = labelMap[scrollTargetId || view] || "Scanner";
    }

    if (SECTOR_VIEWS.has(view)) {
      const targetEl = document.getElementById(viewIds[view]);
      if (targetEl && !targetEl.getAttribute("data-sd-mounted")) {
        targetEl.innerHTML = '<div class="sec-block"><div class="empty-state-box">Loading module...</div></div>';
      }
      ensureSectorModules()
        .then(() => {
          if (window.TightCoilSector && typeof window.TightCoilSector.renderView === "function") {
            window.TightCoilSector.renderView(view, {
              sectorFocus: state.sectorFocus,
              ...(opts || {}),
            });
          }
        })
        .catch((err) => {
          if (targetEl) {
            targetEl.innerHTML = `<div class="sec-block"><div class="empty-state-box"><strong>Couldn't load ${esc(view)} module (${esc(err.message)})</strong><div style="margin-top:8px;"><button type="button" class="press btn-sm" id="retrySecModBtn">Retry</button></div></div></div>`;
            targetEl.querySelector("#retrySecModBtn")?.addEventListener("click", () => switchView(view, scrollTargetId, opts));
          }
        });
    }

    if (scrollTargetId === "watchlist") {
      maybeHydrateHoldings();
    }

    if (scrollTargetId) {
      const map = { watchlist: "watchlistCard", nearmisses: "nearMissCard" };
      const el = document.getElementById(map[scrollTargetId]);
      if (el) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      }
    } else if (view !== "scanner") {
      window.scrollTo({ top: 0, behavior: "auto" });
    }

    if (state.urlReady && !(opts && opts.fromPopstate)) {
      syncUrlState(Boolean(opts && opts.pushHistory));
    }
  }

  function setNavActive(nav) {
    document.querySelectorAll("#sidebarNav .nav-item, #sidebarNavMarket .nav-item, #mobileBottomNav .mnav-item[data-nav], #mobileMoreSheet [data-more-nav]").forEach((n) => {
      const target = n.getAttribute("data-nav") || n.getAttribute("data-more-nav");
      const isAct = target === nav;
      n.classList.toggle("active", isAct);
      if (isAct) n.setAttribute("aria-current", "page");
      else n.removeAttribute("aria-current");
    });
    const moreBtn = document.getElementById("mobileMoreBtn");
    if (moreBtn) {
      moreBtn.classList.toggle("active", MORE_SHEET_NAVS.has(nav));
    }
  }

  function goTo(nav, opts) {
    closeMobileMoreSheet();
    setNavActive(nav);
    const navOpts = { pushHistory: true, ...(opts || {}) };
    if (nav === "signals") switchView("signals", "signals", navOpts);
    else if (nav === "outcomes") switchView("outcomes", null, navOpts);
    else if (SECTOR_VIEWS.has(nav)) switchView(nav, null, navOpts);
    else switchView("scanner", nav === "scanner" ? null : nav, navOpts);
  }

  function enhanceTabs() {
    const panels = { scanner: "scannerView", signals: "signalsView", outcomes: "outcomesView" };
    document.querySelectorAll("#viewTabs .view-tab").forEach((b) => {
      const v = b.getAttribute("data-view");
      const panel = document.getElementById(panels[v]);
      b.id = `tab-${v}`;
      b.setAttribute("aria-controls", panels[v]);
      if (panel) {
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", b.id);
      }
    });
  }

  function stepSymbolSelection(delta) {
    const order = [state.activeTableKey, "breakouts", "watchlist", "near_misses", "forward", "signals"];
    let activeList = [];
    for (const k of order) {
      const rows = state.renderedRows[k] || [];
      if (rows.length && (!activeList.length || rows.some((r) => r.symbol === state.selectedSymbol))) {
        activeList = rows;
        state.activeTableKey = k;
        if (rows.some((r) => r.symbol === state.selectedSymbol)) break;
      }
    }
    if (!activeList.length) return;
    const curIdx = activeList.findIndex((r) => r.symbol === state.selectedSymbol);
    const nextIdx = curIdx < 0 ? 0 : Math.max(0, Math.min(activeList.length - 1, curIdx + delta));
    const nextRow = activeList[nextIdx];
    const nextSym = nextRow && nextRow.symbol;
    if (nextSym && nextSym !== state.selectedSymbol) {
      const nextTf = nextRow.timeframe ? String(nextRow.timeframe).toLowerCase() : state.tf;
      selectSymbol(nextSym, nextTf, false);
      const rowEl = document.querySelector(`.data-table tbody tr[data-symbol="${CSS.escape(nextSym)}"]`);
      rowEl?.scrollIntoView({ block: "nearest" });
      announce(`Selected ${nextSym}`);
    }
  }

  function wireControls() {
    const toggleTheme = () => applyTheme(state.theme === "dark" ? "light" : "dark", true);
    document.getElementById("themeToggle")?.addEventListener("click", toggleTheme);
    document.getElementById("themeToggleMob")?.addEventListener("click", toggleTheme);

    document.getElementById("howItWorksBtn")?.addEventListener("click", (e) => openDrawer(e.currentTarget));
    document.getElementById("howItWorksSideBtn")?.addEventListener("click", (e) => openDrawer(e.currentTarget));
    document.getElementById("howItWorksMobBtn")?.addEventListener("click", (e) => openDrawer(e.currentTarget));
    document.getElementById("drawerCloseBtn")?.addEventListener("click", closeDrawer);
    document.getElementById("drawerBackdrop")?.addEventListener("click", closeDrawer);
    document.getElementById("termPopoverClose")?.addEventListener("click", closeTermPopover);
    document.getElementById("notifyToggle")?.addEventListener("click", toggleBrowserNotify);
    document.getElementById("closeMobileChartBtn")?.addEventListener("click", () => closeChartDrawer(false));
    document.getElementById("chartDrawerBackdrop")?.addEventListener("click", () => closeChartDrawer(false));
    document.getElementById("prevChartBtn")?.addEventListener("click", () => stepSymbolSelection(-1));
    document.getElementById("nextChartBtn")?.addEventListener("click", () => stepSymbolSelection(1));

    document.getElementById("mobSearchJump")?.addEventListener("click", () => {
      closeMobileMoreSheet();
      const mob = document.getElementById("mobileSearchInput");
      if (mob) {
        mob.scrollIntoView({ behavior: "smooth", block: "center" });
        mob.focus();
      }
    });

    document.getElementById("mobileMoreBtn")?.addEventListener("click", () => {
      const sheet = document.getElementById("mobileMoreSheet");
      if (sheet && sheet.classList.contains("hidden")) openMobileMoreSheet();
      else closeMobileMoreSheet();
    });
    document.getElementById("mobileMoreBackdrop")?.addEventListener("click", closeMobileMoreSheet);
    document.getElementById("mobileMoreCloseBtn")?.addEventListener("click", closeMobileMoreSheet);

    document.getElementById("heroCoverageBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const pop = document.getElementById("skippedPopover");
      const btn = e.currentTarget;
      if (!pop) return;
      const hidden = pop.classList.toggle("hidden");
      btn.setAttribute("aria-expanded", hidden ? "false" : "true");
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#termPopover") && !e.target.closest(".th-help")) closeTermPopover();
      if (!e.target.closest(".hero-coverage-wrap")) {
        document.getElementById("skippedPopover")?.classList.add("hidden");
        document.getElementById("heroCoverageBtn")?.setAttribute("aria-expanded", "false");
      }
    });

    document.querySelectorAll("#tfTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tf = btn.getAttribute("data-tf");
        document.querySelectorAll("#tfTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        state.selectedSymbol = null;
        renderTables();
      });
    });

    document.querySelectorAll("#forwardTfTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.forwardTf = btn.getAttribute("data-ftf") || "ALL";
        document.querySelectorAll("#forwardTfTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderOutcomesView();
      });
    });

    document.querySelectorAll("#univTabs .univ-item").forEach((btn) => {
      btn.addEventListener("click", () => setUniverse(btn.getAttribute("data-univ")));
    });
    document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => setUniverse(btn.getAttribute("data-muniv")));
    });

    document.getElementById("tightOnlyToggle").addEventListener("change", (e) => {
      state.tightOnly = e.target.checked;
      renderTables();
    });
    document.getElementById("dryVolOnlyToggle").addEventListener("change", (e) => {
      state.dryVolOnly = e.target.checked;
      renderTables();
    });
    document.getElementById("starredOnlyToggle")?.addEventListener("change", (e) => {
      state.starredOnly = e.target.checked;
      renderTables();
    });
    document.getElementById("leadingSectorsToggle")?.addEventListener("change", (e) => {
      state.leadingOnly = e.target.checked;
      renderTables();
    });
    document.getElementById("bestSetupsBtn")?.addEventListener("click", (e) => {
      state.bestSetups = !state.bestSetups;
      const btn = e.currentTarget;
      btn.classList.toggle("active", state.bestSetups);
      btn.setAttribute("aria-pressed", state.bestSetups ? "true" : "false");
      if (state.bestSetups) {
        delete state.sort.breakoutTable;
        delete state.sort.watchlistTable;
      }
      renderTables();
    });

    document.getElementById("searchInput").addEventListener("input", (e) => setSearchQuery(e.target.value));
    document.getElementById("mobileSearchInput")?.addEventListener("input", (e) => setSearchQuery(e.target.value));

    document.querySelectorAll("#viewTabs .view-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.getAttribute("data-view");
        setNavActive(v);
        switchView(v, null, { pushHistory: true });
      });
    });

    document.querySelectorAll("#sidebarNav .nav-item, #sidebarNavMarket .nav-item, #mobileBottomNav .mnav-item[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => goTo(btn.getAttribute("data-nav")));
    });

    document.querySelectorAll("#mobileMoreSheet [data-more-nav]").forEach((btn) => {
      btn.addEventListener("click", () => goTo(btn.getAttribute("data-more-nav")));
    });

    document.querySelectorAll("[data-export]").forEach((btn) => {
      btn.addEventListener("click", () => exportTableCsv(btn.getAttribute("data-export")));
    });
    document.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", () => copyTableSymbols(btn.getAttribute("data-copy"), btn));
    });

    document.querySelectorAll("#chartTfTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.selectedSymbol) return;
        const ctf = btn.getAttribute("data-ctf");
        const payload = state.chartDataCache.get(state.selectedSymbol);
        if (payload && payload.timeframes[ctf]) {
          state.chartTf = ctf;
          updateChartTfButtons(payload);
          renderChart(payload);
        }
      });
    });

    ["showEmas", "showLevels", "showTargets", "showCoil", "showPivots", "showRsi"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", () => {
        renderChartLegend();
        if (!state.selectedSymbol) return;
        const payload = state.chartDataCache.get(state.selectedSymbol);
        if (payload) renderChart(payload);
      });
    });

    ["posCapital", "posRiskPct", "posRMult", "posBrokerage"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", () => {
        savePosInputs();
        updatePositionSizeHelper();
        if (window.TightCoilSector && typeof window.TightCoilSector.syncCalculatorFromDrawer === "function") {
          try { window.TightCoilSector.syncCalculatorFromDrawer(); } catch (e) {}
        }
      });
    });

    document.getElementById("openFullCalcBtn")?.addEventListener("click", () => {
      let entryVal = "";
      let stopVal = "";
      if (state.selectedSymbol) {
        const payload = state.chartDataCache.get(state.selectedSymbol);
        const ev = payload?.timeframes?.[state.chartTf]?.eval;
        if (ev) {
          entryVal = ev.passed_required ? ev.close : (ev.breakout_level || ev.close);
          stopVal = ev.stop || "";
        }
      }
      closeChartDrawer(false);
      goTo("tools");
      ensureSectorModules().then(() => {
        window.TightCoilSector?.prefillCalculator?.({ entry: entryVal, stop: stopVal });
      }).catch(() => {});
    });

    document.getElementById("shotBtn").addEventListener("click", () => {
      if (!state.tvChart || typeof state.tvChart.takeScreenshot !== "function") return;
      const canvas = state.tvChart.takeScreenshot();
      const link = document.createElement("a");
      link.download = `${state.selectedSymbol || "chart"}_${state.chartTf}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
    });

    document.getElementById("shareCardBtn")?.addEventListener("click", exportShareCardPng);

    document.getElementById("copyLinkBtn")?.addEventListener("click", async (e) => {
      syncUrlState();
      const btn = e.currentTarget;
      try {
        await navigator.clipboard.writeText(window.location.href);
        const orig = btn.textContent;
        btn.textContent = "Link Copied";
        setTimeout(() => { btn.textContent = orig; }, 1600);
        announce("Copied shareable link");
      } catch (err) {
        announce("Copy failed");
      }
    });

    // Global shortcuts: Ctrl/Cmd+K focuses search, Up/Down/j/k flip charts, Esc closes overlays
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const mob = document.getElementById("mobileSearchInput");
        const target = (window.innerWidth <= 960 && mob) ? mob : document.getElementById("searchInput");
        if (target) {
          target.focus();
          target.select();
        }
        return;
      }
      const activeTag = (document.activeElement && document.activeElement.tagName) || "";
      const isTyping = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "ArrowDown" || e.key.toLowerCase() === "j") {
          e.preventDefault();
          stepSymbolSelection(1);
          return;
        }
        if (e.key === "ArrowUp" || e.key.toLowerCase() === "k") {
          e.preventDefault();
          stepSymbolSelection(-1);
          return;
        }
      }
      if (e.key === "Escape") {
        if (!document.getElementById("mobileMoreSheet")?.classList.contains("hidden")) {
          closeMobileMoreSheet();
        } else if (!document.getElementById("rulesDrawer")?.classList.contains("hidden")) {
          closeDrawer();
        } else if (!document.getElementById("skippedPopover")?.classList.contains("hidden")) {
          document.getElementById("skippedPopover")?.classList.add("hidden");
          document.getElementById("heroCoverageBtn")?.setAttribute("aria-expanded", "false");
        } else if (!document.getElementById("termPopover")?.classList.contains("hidden")) {
          closeTermPopover();
        } else if (document.getElementById("chartInspectorSection")?.classList.contains("inspector-drawer-open")) {
          closeChartDrawer(false);
        } else if (document.activeElement === document.getElementById("searchInput") || document.activeElement === document.getElementById("mobileSearchInput")) {
          setSearchQuery("");
        }
      }
    });

    // Back/forward button & horizontal swipe-right gesture closes chart drawer or restores view
    window.addEventListener("popstate", () => {
      const insp = document.getElementById("chartInspectorSection");
      if (insp && insp.classList.contains("inspector-drawer-open") && !(history.state && history.state.chartDrawer)) {
        closeChartDrawer(true);
        return;
      }
      const p = new URLSearchParams(window.location.search);
      const v = p.get("view") || "scanner";
      setNavActive(v);
      switchView(ALL_VIEWS.has(v) ? v : "scanner", (v === "watchlist" || v === "nearmisses") ? v : null, { fromPopstate: true });
    });
    let touchStartX = null;
    const inspSec = document.getElementById("chartInspectorSection");
    if (inspSec) {
      inspSec.addEventListener("touchstart", (e) => {
        touchStartX = e.touches[0] ? e.touches[0].clientX : null;
      }, { passive: true });
      inspSec.addEventListener("touchend", (e) => {
        if (touchStartX != null && e.changedTouches[0] && e.changedTouches[0].clientX - touchStartX > 90) {
          closeChartDrawer(false);
        }
        touchStartX = null;
      }, { passive: true });
    }
  }

  function syncUrlState(push) {
    if (!state.urlReady) return;
    try {
      const p = new URLSearchParams();
      if (state.activeView && state.activeView !== "scanner") p.set("view", state.activeView);
      else if (state.activeNav === "watchlist" || state.activeNav === "nearmisses") p.set("view", state.activeNav);
      if (state.tf && state.tf !== "1d") p.set("tf", state.tf);
      if (state.univ && state.univ !== "ALL") p.set("univ", state.univ);
      if (state.sectorFilter && state.sectorFilter !== "ALL") p.set("sec", state.sectorFilter);
      if (state.tightOnly) p.set("tight", "1");
      if (state.dryVolOnly) p.set("dry", "1");
      if (state.starredOnly) p.set("star", "1");
      if (state.leadingOnly) p.set("lead", "1");
      if (state.bestSetups) p.set("best", "1");
      if (state.selectedSymbol) p.set("sym", state.selectedSymbol);
      if (state.chartTf && state.chartTf !== state.tf) p.set("ctf", state.chartTf);
      const q = p.toString();
      const target = q ? `${window.location.pathname}?${q}` : window.location.pathname;
      if (push && window.location.search !== (q ? `?${q}` : "")) {
        window.history.pushState({ view: state.activeView, nav: state.activeNav }, "", target);
      } else {
        window.history.replaceState(window.history.state, "", target);
      }
    } catch (e) {}
  }

  function applyUrlParams() {
    try {
      const p = new URLSearchParams(window.location.search);
      const tf = p.get("tf");
      if (tf === "1w" || tf === "1d" || tf === "1h" || tf === "15m") {
        state.tf = tf;
        state.chartTf = tf;
        document.querySelectorAll("#tfTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tf") === tf));
      }
      const ctf = p.get("ctf");
      if (ctf === "1w" || ctf === "1d" || ctf === "1h" || ctf === "15m") state.chartTf = ctf;
      const univ = p.get("univ");
      if (univ === "ALL" || univ === "F&O" || univ === "YoungIPO") {
        state.univ = univ;
        document.querySelectorAll("#univTabs .univ-item").forEach((b) => b.classList.toggle("active", b.getAttribute("data-univ") === univ));
        document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-muniv") === univ));
      }
      const sec = p.get("sec");
      if (sec) state.sectorFilter = sec;
      if (p.get("tight") === "1") {
        state.tightOnly = true;
        const el = document.getElementById("tightOnlyToggle");
        if (el) el.checked = true;
      }
      if (p.get("dry") === "1") {
        state.dryVolOnly = true;
        const el = document.getElementById("dryVolOnlyToggle");
        if (el) el.checked = true;
      }
      if (p.get("star") === "1") {
        state.starredOnly = true;
        const el = document.getElementById("starredOnlyToggle");
        if (el) el.checked = true;
      }
      if (p.get("lead") === "1") {
        state.leadingOnly = true;
        const el = document.getElementById("leadingSectorsToggle");
        if (el) el.checked = true;
      }
      if (p.get("best") === "1") {
        state.bestSetups = true;
        const el = document.getElementById("bestSetupsBtn");
        if (el) {
          el.classList.add("active");
          el.setAttribute("aria-pressed", "true");
        }
      }
      const sym = p.get("sym");
      if (sym) state.selectedSymbol = sym.trim().toUpperCase();
      const view = p.get("view");
      if (view && (ALL_VIEWS.has(view) || view === "watchlist" || view === "nearmisses")) {
        setNavActive(view);
        if (view === "watchlist" || view === "nearmisses") {
          switchView("scanner", view);
        } else {
          switchView(view);
        }
      }
    } catch (e) {}
    state.urlReady = true;
  }

  function exportShareCardPng() {
    if (!state.tvChart || typeof state.tvChart.takeScreenshot !== "function" || !state.selectedSymbol) return;
    const chartCanvas = state.tvChart.takeScreenshot();
    const payload = state.chartDataCache.get(state.selectedSymbol);
    const ev = payload?.timeframes?.[state.chartTf]?.eval || null;
    const isLight = state.theme === "light";

    const cw = Math.max(chartCanvas.width || 960, 820);
    const ch = chartCanvas.height || 450;
    const pad = 28;
    const headH = 82;
    const metricsH = 74;
    const footH = 44;
    const outW = cw + pad * 2;
    const outH = headH + ch + metricsH + footH + pad * 2;

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    const bg = isLight ? "#f4f0e8" : "#101010";
    const card = isLight ? "#ffffff" : "#1d1d1b";
    const ink = isLight ? "#111111" : "#f4f0e8";
    const muted = isLight ? "#5f5b52" : "#9f9a8e";
    const edge = isLight ? "#111111" : "#3e3d37";

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, outW, outH);

    ctx.fillStyle = card;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 3;
    ctx.fillRect(pad, pad, cw, headH);
    ctx.strokeRect(pad, pad, cw, headH);

    ctx.fillStyle = "#ffd84d";
    ctx.fillRect(pad + 14, pad + 16, 10, headH - 32);

    ctx.fillStyle = ink;
    ctx.font = "800 28px 'Plus Jakarta Sans', sans-serif";
    const tagTxt = ev ? (ev.is_tight_coil ? "TIGHT COIL" : "WIDE COIL") : "CHART";
    const statusTxt = ev ? (ev.status_label || (ev.passed_required ? "BREAKOUT" : "WATCHLIST")).toUpperCase() : "";
    ctx.fillText(`${state.selectedSymbol}  ·  ${state.chartTf.toUpperCase()}  ·  ${tagTxt}`, pad + 36, pad + 42);

    ctx.fillStyle = muted;
    ctx.font = "600 14px 'JetBrains Mono', monospace";
    const sub = ev
      ? `${payload.universe || "NSE"}  |  ${ev.sector || "NSE"}  |  ${statusTxt}  |  ${state.summary?.generated_at_ist || ""}`
      : (state.summary?.generated_at_ist || "");
    ctx.fillText(sub, pad + 36, pad + 66);

    const chartY = pad + headH + 10;
    ctx.drawImage(chartCanvas, pad, chartY, cw, ch);
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, chartY, cw, ch);

    const metY = chartY + ch + 10;
    ctx.fillStyle = card;
    ctx.fillRect(pad, metY, cw, metricsH);
    ctx.strokeRect(pad, metY, cw, metricsH);

    const cells = ev
      ? [
          ["CLOSE", fmtNum(ev.close)],
          ["TRIGGER / STOP", `${fmtNum(ev.breakout_level)} / ${fmtNum(ev.stop)}`],
          ["2R / 3R", `${fmtNum(ev.target_2r)} / ${fmtNum(ev.target_3r)}`],
          ["RISK%", `${fmtNum(ev.risk_pct)}%`],
          ["RSI(14)", fmtNum(ev.rsi14, 1)],
          ["RS NIFTY / 52W", `${ev.rs_nifty_pct != null ? `${fmtNum(ev.rs_nifty_pct)}%` : "-"} / ${ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high)}%` : "-"}`],
        ]
      : [["SYMBOL", state.selectedSymbol]];
    const cellW = cw / cells.length;
    cells.forEach(([k, v], i) => {
      const cx = pad + i * cellW + 14;
      ctx.fillStyle = muted;
      ctx.font = "700 11px 'JetBrains Mono', monospace";
      ctx.fillText(k, cx, metY + 26);
      ctx.fillStyle = ink;
      ctx.font = "800 15px 'JetBrains Mono', monospace";
      ctx.fillText(v, cx, metY + 52);
    });

    const footY = metY + metricsH + 12;
    ctx.fillStyle = "#ffd84d";
    ctx.fillRect(pad, footY, cw, footH - 8);
    ctx.strokeStyle = "#111111";
    ctx.strokeRect(pad, footY, cw, footH - 8);
    ctx.fillStyle = "#111111";
    ctx.font = "800 14px 'JetBrains Mono', monospace";
    ctx.fillText("TIGHT-COIL NSE SCREENER   ·   t.me/tradematricx   ·   Educational only", pad + 16, footY + 23);

    const link = document.createElement("a");
    link.download = `${state.selectedSymbol}_${state.chartTf}_tradematricx_card.png`;
    link.href = c.toDataURL("image/png");
    link.click();
    announce(`Downloaded ${state.selectedSymbol} share card PNG`);
  }

  async function loadSummary(isPoll) {
    const errEl = document.getElementById("loadErrorBanner");
    try {
      const resp = await fetch("data/summary.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.summary = await resp.json();
      try {
        if (state.summary.generated_at_ist) localStorage.setItem(LAST_GOOD_KEY, state.summary.generated_at_ist);
      } catch (e) {}
      errEl?.classList.add("hidden");
      renderTopAndHero();
      renderTables();
      if (state.selectedSymbol && !state.chartDataCache.has(state.selectedSymbol)) {
        selectSymbol(state.selectedSymbol, state.chartTf, false);
      }
      renderSignalsLog();
      renderOutcomesView();
      checkBreakoutNotifications(Boolean(isPoll));
    } catch (err) {
      let lastGood = "";
      try { lastGood = localStorage.getItem(LAST_GOOD_KEY) || ""; } catch (e) {}
      if (!isPoll) {
        document.getElementById("statusPills").innerHTML = '<span class="pill pill-stale-danger">Data Unavailable</span>';
        const hm = document.getElementById("heroMarketStatus");
        const hl = document.getElementById("heroLastScan");
        const hc = document.getElementById("heroCoverageText");
        const hp = document.getElementById("heroMarketPillText");
        const hf = document.getElementById("heroFreshPill");
        const mkt = getIstClock().marketOpen ? "Market Open" : "Market Closed";
        if (hm) hm.textContent = mkt;
        if (hp) hp.textContent = mkt;
        if (hf) hf.textContent = "Data unavailable";
        if (hl) hl.textContent = lastGood || "-";
        if (hc) hc.textContent = "Unavailable";
        const kpi = document.getElementById("kpiGrid");
        if (kpi) kpi.innerHTML = "";
        ["breakoutCount", "watchlistCount", "nearMissCount", "signalsCount"].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.textContent = "0";
        });
        destroyChart();
        const chartEl = document.getElementById("tvChart");
        if (chartEl) chartEl.innerHTML = '<div class="empty-state-box" style="margin:24px;">Chart data unavailable until summary.json loads.</div>';
      }
      if (errEl) {
        errEl.classList.remove("hidden");
        errEl.innerHTML = `<div><strong>Failed to load summary.json (${esc(err.message)})</strong>${lastGood ? `<div class="hint">Last good data: ${esc(lastGood)}</div>` : ""}</div><button type="button" class="btn-outline" id="retryLoadBtn">Retry</button>`;
        document.getElementById("retryLoadBtn")?.addEventListener("click", () => loadSummary(false));
      }
      announce(`Failed to load summary.json: ${err.message}`);
    }
  }

  function getPromoApiBase() {
    const fromGlobal = window.TIGHTCOIL_CONFIG && window.TIGHTCOIL_CONFIG.apiBase;
    let saved = "";
    try { saved = localStorage.getItem(WORKER_URL_KEY) || ""; } catch (e) {}
    return String(fromGlobal || saved || "").trim().replace(/\/+$/, "");
  }

  function getVisitorId() {
    try {
      let id = localStorage.getItem(VISITOR_ID_KEY);
      if (!id) {
        id = (crypto && crypto.randomUUID ? crypto.randomUUID() : `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
        localStorage.setItem(VISITOR_ID_KEY, id);
      }
      return id;
    } catch (e) {
      return "anon";
    }
  }

  function recordLocalTelemetry(type, promoId) {
    try {
      const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      const raw = JSON.parse(localStorage.getItem(LOCAL_STATS_KEY) || "{}") || {};
      if (!raw.byDay) raw.byDay = {};
      if (!raw.clicks) raw.clicks = {};
      if (type === "visit") {
        raw.totalViews = Number(raw.totalViews || 0) + 1;
        raw.byDay[today] = Number(raw.byDay[today] || 0) + 1;
      } else if (type === "click" && promoId) {
        raw.clicks[promoId] = Number(raw.clicks[promoId] || 0) + 1;
      }
      localStorage.setItem(LOCAL_STATS_KEY, JSON.stringify(raw));
    } catch (e) {}
  }

  function initGoogleAnalyticsIfSet() {
    const gaId = String((window.TIGHTCOIL_CONFIG && window.TIGHTCOIL_CONFIG.gaId) || "").trim();
    if (!gaId || !/^G-[A-Z0-9]+$/i.test(gaId) || window.__tightcoilGaLoaded) return;
    window.__tightcoilGaLoaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", gaId);
    const s = document.createElement("script");
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
    document.head.appendChild(s);
  }

  function trackPromoEvent(type, promoId) {
    recordLocalTelemetry(type, promoId);
    if (type === "click" && promoId && typeof window.gtag === "function") {
      try { window.gtag("event", "promo_click", { promo_id: promoId }); } catch (e) {}
    }
    const apiBase = getPromoApiBase();
    if (!apiBase) return;
    const payload = JSON.stringify({
      type: type || "visit",
      promoId: promoId || "",
      vid: getVisitorId(),
    });
    try {
      fetch(`${apiBase}/api/track`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    } catch (e) {}
  }

  function renderPromotions(promos) {
    const tgSlot = document.getElementById("promoBannerSlot");
    const spSlot = document.getElementById("sponsorStripSlot");
    const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "");

    if (tgSlot) {
      const tg = promos && promos.telegram;
      let dismissed = false;
      try { dismissed = sessionStorage.getItem(`tightcoil-dismiss-${(tg && tg.id) || "tg"}`) === "1"; } catch (e) {}
      const tgUrl = tg && safeUrl(tg.url);
      if (tg && tg.enabled && tgUrl && !dismissed) {
        const theme = tg.theme === "cyan" ? "cyan" : tg.theme === "mint" ? "mint" : "yellow";
        const chipBg = theme === "cyan" ? "bg-cyan" : theme === "mint" ? "bg-mint" : "bg-yellow";
        const id = tg.id || "tg-tradematricx";
        tgSlot.className = "promo-banner-slot";
        tgSlot.innerHTML = `
          <div class="promo-banner theme-${esc(theme)}" role="region" aria-label="Channel announcement">
            <div class="promo-banner-main">
              <span class="idx-chip ${chipBg}">${esc(tg.badge || "TELEGRAM")}</span>
              <div class="promo-copy">
                <strong>${esc(tg.title || "")}</strong>
                ${tg.subtitle ? `<span>${esc(tg.subtitle)}</span>` : ""}
              </div>
            </div>
            <div class="promo-banner-actions">
              <a href="${esc(tgUrl)}" target="_blank" rel="noopener noreferrer" class="press btn-sm btn-primary-cta" data-track-promo="${esc(id)}">${esc(tg.ctaText || "Join Channel")} &rarr;</a>
              <button type="button" class="btn-icon" id="dismissPromoBannerBtn" aria-label="Dismiss banner">&times;</button>
            </div>
          </div>`;
        tgSlot.querySelector("[data-track-promo]")?.addEventListener("click", () => trackPromoEvent("click", id));
        document.getElementById("dismissPromoBannerBtn")?.addEventListener("click", () => {
          try { sessionStorage.setItem(`tightcoil-dismiss-${id}`, "1"); } catch (e) {}
          tgSlot.classList.add("hidden");
          tgSlot.innerHTML = "";
        });
      } else {
        tgSlot.classList.add("hidden");
        tgSlot.innerHTML = "";
      }
    }

    if (spSlot) {
      const list = ((promos && promos.sponsors) || []).filter((s) => s && s.enabled && safeUrl(s.url));
      if (list.length) {
        spSlot.classList.remove("hidden");
        spSlot.innerHTML = `
          <div class="sponsor-strip-head"><span class="idx-chip bg-cyan">SPONSORS</span><span class="label-mono">Featured Partners</span></div>
          <div class="sponsor-cards-grid">
            ${list
              .map((sp) => {
                const theme = sp.theme === "yellow" ? "yellow" : sp.theme === "mint" ? "mint" : "cyan";
                const chipBg = theme === "yellow" ? "bg-yellow" : theme === "mint" ? "bg-mint" : "bg-cyan";
                const href = safeUrl(sp.url);
                return `
                  <article class="card-frame sponsor-card theme-${esc(theme)}">
                    <div class="sponsor-card-top">
                      <span class="idx-chip ${chipBg}">${esc(sp.badge || "SPONSOR")}</span>
                      <strong>${esc(sp.name || "")}</strong>
                    </div>
                    <h4 class="sponsor-title">${esc(sp.title || "")}</h4>
                    ${sp.subtitle ? `<p class="sponsor-sub">${esc(sp.subtitle)}</p>` : ""}
                    <a href="${esc(href)}" target="_blank" rel="noopener noreferrer sponsored" class="press btn-sm btn-primary-cta" data-track-promo="${esc(sp.id || sp.name)}">${esc(sp.ctaText || "Visit")} &rarr;</a>
                  </article>`;
              })
              .join("")}
          </div>`;
        spSlot.querySelectorAll("[data-track-promo]").forEach((a) => {
          a.addEventListener("click", () => trackPromoEvent("click", a.getAttribute("data-track-promo")));
        });
      } else {
        spSlot.classList.add("hidden");
        spSlot.innerHTML = "";
      }
    }
  }

  async function loadPromotions() {
    const apiBase = getPromoApiBase();
    if (apiBase) {
      try {
        const resp = await fetch(`${apiBase}/api/public`, { cache: "no-store" });
        if (resp.ok) {
          renderPromotions(await resp.json());
          return;
        }
      } catch (e) {}
    }
    try {
      const preview = JSON.parse(localStorage.getItem(PROMO_PREVIEW_KEY) || "null");
      if (preview) {
        renderPromotions(preview);
        return;
      }
    } catch (e) {}
    try {
      const resp = await fetch("data/promotions.json", { cache: "no-store" });
      if (resp.ok) renderPromotions(await resp.json());
    } catch (e) {}
  }

  window.TightCoilApp = {
    esc,
    fmtNum,
    fmtPct,
    announce,
    getTheme: () => state.theme,
    getSearch: () => state.search,
    setSearchQuery,
    getSummary: () => state.summary,
    getSectorMeta: () => state.sectorMeta,
    fetchSectorJson,
    getSectorInfoForSymbol,
    isTop7SectorRow,
    selectSymbol: (sym, tf) => selectSymbol(sym, tf || state.tf, true),
    openSectorFocus,
    goTo,
    isStarred: (sym) => state.starred.has(String(sym || "").toUpperCase()),
    getStarredList: () => Array.from(state.starred),
    toggleStar,
    getPosConfig: () => {
      try {
        return JSON.parse(localStorage.getItem(POS_STORAGE_KEY) || "{}");
      } catch (e) {
        return {};
      }
    },
    setPosConfig: (cfg) => {
      try {
        const prev = JSON.parse(localStorage.getItem(POS_STORAGE_KEY) || "{}");
        const merged = { ...prev, ...(cfg || {}) };
        localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(merged));
        const cap = document.getElementById("posCapital");
        const rsk = document.getElementById("posRiskPct");
        const rm = document.getElementById("posRMult");
        const brk = document.getElementById("posBrokerage");
        if (cap && merged.capital != null) cap.value = merged.capital;
        if (rsk && merged.riskPct != null) rsk.value = merged.riskPct;
        if (rm && merged.rMult != null) rm.value = merged.rMult;
        if (brk && merged.brokerage != null) brk.value = merged.brokerage;
        updatePositionSizeHelper();
      } catch (e) {}
    },
  };

  async function init() {
    loadPosInputs();
    loadStarred();
    try {
      state.notifyEnabled = localStorage.getItem(NOTIFY_STORAGE_KEY) === "on" && typeof Notification !== "undefined" && Notification.permission === "granted";
    } catch (e) {}
    syncNotifyBtn();
    applyTheme(readSavedTheme(), false);
    wireControls();
    enhanceTabs();
    applyUrlParams();
    renderChartLegend();
    initGoogleAnalyticsIfSet();
    trackPromoEvent("visit");
    loadPromotions();
    await loadSummary(false);
    loadSectorMetaLight();
    setInterval(() => loadSummary(true), 5 * 60 * 1000);
  }

  init();
})();
