(function () {
  "use strict";

  const THEME_STORAGE_KEY = "tightcoil-theme";
  const POS_STORAGE_KEY = "tightcoil-pos-helper";
  const NOTIFY_STORAGE_KEY = "tightcoil-notify";
  const SEEN_BK_KEY = "tightcoil-seen-breakouts";
  const LAST_GOOD_KEY = "tightcoil-last-good-time";
  const STARRED_STORAGE_KEY = "tightcoil-starred";
  const LEADING_STORAGE_KEY = "tightcoil-leading-only";
  const HOLDINGS_STORAGE_KEY = "tightcoil-holdings";
  const WORKER_URL_KEY = "tightcoil-worker-url";
  const PROMO_PREVIEW_KEY = "tightcoil-admin-promo-preview";
  const LOCAL_STATS_KEY = "tightcoil-local-stats";
  const VISITOR_ID_KEY = "tightcoil-vid";
  const SECTOR_ASSET_VER = "20261229a";
  try {
    if (new URLSearchParams(window.location.search).get("oi_csv") === "1") {
      localStorage.setItem("tightcoil-owner-oi", "1");
    }
  } catch (e) {}

  const ALL_VIEWS = new Set(["dashboard", "scanner", "signals", "outcomes", "alt_signals", "ipo_base", "fundamentals", "news", "events", "sectors", "rotation", "swing", "journal", "tools", "fii_dii", "leaders", "clusters", "explorer", "faq", "learn"]);
  const SECTOR_VIEWS = new Set(["sectors", "rotation", "swing", "journal", "tools", "fii_dii"]);
  const ANALYTICS_TOOL_VIEWS = new Set(["leaders", "clusters", "explorer"]);
  const MORE_SHEET_NAVS = new Set(["dashboard", "scanner", "ipo_base", "news", "events", "leaders", "clusters", "explorer", "nearmisses", "signals", "outcomes", "alt_signals", "rotation", "fii_dii", "faq", "learn"]);

  const HEADER_TERMS = new Set(["CoilW%", "DryVol", "RVol", "Conf", "Dist%", "Ready", "Risk%", "RSI(14)", "RS Nifty", "Target", "2R Target", "Sector", "Industry", "Industry rank at signal", "52W High%"]);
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
    fnoOnly: false,
    rsHighOnly: false,
    readyOnly: false,
    multiTfOnly: false,
    closestOnly: false,
    fromCoilOnly: false,
    reentryOnly: false,
    visualGrid: false,
    altSignals: null,
    altSignalType: "ALL",
    sectorFilter: "ALL",
    industryFilter: "ALL",
    bestSetups: false,
    activeView: "scanner",
    activeNav: "scanner",
    sectorFocus: "",
    starred: new Set(),
    activeTableKey: "breakouts",
    search: "",
    selectedSymbol: null,
    chartTf: "1d",
    chartLogScale: false,
    chartExpanded: false,
    chartRangeBars: 0,
    chartEngine: (function () {
      try {
        const saved = localStorage.getItem("tightcoil-chart-engine");
        return saved === "lwc" ? "lwc" : "kline";
      } catch (e) {
        return "kline";
      }
    })(),
    chartDataCache: new Map(),
    chartFetchPromises: new Map(),
    tvChart: null,
    resizeObserver: null,
    theme: "dark",
    sort: {},
    renderedRows: { breakouts: [], watchlist: [], near_misses: [], signals: [], forward: [] },
    forwardTf: "ALL",
    notifyEnabled: false,
    lastFocusedEl: null,
    sectorMeta: { read: null, sectors: null, sectorMap: null, indices: null, rsMap: {}, bandsMap: {}, newsFlags: {}, eventFlags: {}, loaded: false, staleDays: 0 },
    sectorJsonCache: new Map(),
    sectorScriptPromise: null,
    sectorRrgPromise: null,
    klinePromise: null,
    klineLoaded: false,
    inspectorViewed: false,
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
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtNum(v, digits);
    if (v == null || v === "") return "\u2014";
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(digits) : "\u2014";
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
    const ymd = `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${String(ist.getUTCDate()).padStart(2, "0")}`;
    const calHoliday = Boolean(window.TightCoilAlerts && window.TightCoilAlerts.isNseHolidayYmd(ymd));
    const isHoliday = Boolean((state.summary && state.summary.is_holiday) || calHoliday);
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
    const clk = getIstClock();
    if (window.TightCoilAlerts && typeof window.TightCoilAlerts.getFreshnessStamps === "function") {
      const st = window.TightCoilAlerts.getFreshnessStamps(state.summary, state.sectorMeta, clk);
      return { cls: st.scanCls, text: st.scanText, tip: st.scanTip, stamps: st };
    }
    const s = state.summary;
    if (!s) return { cls: "pill-muted", text: "Scan: -", tip: "" };
    return { cls: "pill-muted", text: `Scan: ${s.generated_at_ist || "-"}`, tip: "" };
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
    const showPocketVol = Boolean(document.getElementById("showPocketVol")?.checked);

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
      ["showPocketVol", "PP Vol", "#2962ff", showPocketVol],
      ["showPocketVol", "Vol>SMA50 (Up)", "#26a69a", showPocketVol],
      ["showPocketVol", "Vol>SMA50 (Dn)", "#ef5350", showPocketVol],
      ["showPocketVol", "Dry Vol", "#ff9800", showPocketVol],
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

  function alertBellBtnHtml(symbol) {
    const sym = String(symbol || "").trim().toUpperCase();
    const on = Boolean(sym && window.TightCoilAlerts && window.TightCoilAlerts.hasAlert(sym));
    return `<button type="button" class="alert-bell-btn${on ? " alerted" : ""}" data-alert-sym="${esc(sym)}" aria-pressed="${on ? "true" : "false"}" aria-label="${on ? "Remove alert for" : "Alert me when"} ${esc(sym)} triggers" title="Alert me when this triggers or enters the Breakouts table">&#128276;</button>`;
  }

  function syncInspectorAlertBtn() {
    const btn = document.getElementById("inspectorAlertBtn");
    if (!btn) return;
    const sym = String(state.selectedSymbol || "").toUpperCase();
    const on = Boolean(sym && window.TightCoilAlerts && window.TightCoilAlerts.hasAlert(sym));
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.title = sym
      ? `Alert me when ${sym} triggers or enters the Breakouts table`
      : "Alert me when this triggers or enters the Breakouts table";
    const lbl = document.getElementById("inspectorAlertLabel");
    if (lbl) lbl.textContent = on ? "Alert On" : "Alert";
  }

  function renderWatchlistAlertsSection() {
    const host = document.getElementById("watchlistAlertsPanel");
    if (!host || !window.TightCoilAlerts) return;
    window.TightCoilAlerts.renderWatchlistAlertsPanel(host, state.summary, {
      selectSymbol: (sym, tf) => selectSymbol(sym, tf || state.tf, true),
      onAlertsChanged: () => {
        renderTables();
        syncInspectorAlertBtn();
      },
    });
  }

  function wireAlertButtons(rootEl) {
    if (!rootEl || !window.TightCoilAlerts) return;
    rootEl.querySelectorAll(".alert-bell-btn[data-alert-sym]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sym = btn.getAttribute("data-alert-sym");
        const on = window.TightCoilAlerts.toggleAlert(sym, state.tf);
        btn.classList.toggle("alerted", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        syncInspectorAlertBtn();
        renderWatchlistAlertsSection();
        announce(on ? `Breakout alert enabled for ${sym}` : `Breakout alert removed for ${sym}`);
      });
    });
  }

  // ---- Sector Integration Helpers & Lazy Loader ----
  function countTradingDaysSince(asofYmd) {
    if (window.TightCoilAlerts && typeof window.TightCoilAlerts.countTradingDaysSince === "function") {
      return window.TightCoilAlerts.countTradingDaysSince(asofYmd);
    }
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

  function ensureKLineLoaded() {
    if (window.klinecharts && window.TightCoilKLine) {
      state.klineLoaded = true;
      return Promise.resolve();
    }
    if (!state.klinePromise) {
      state.klinePromise = loadScriptOnce("vendor/klinecharts-10.1.2.min.js")
        .then(() => loadScriptOnce("app/kline-inspector.js?v=20261229b"))
        .then(() => {
          state.klineLoaded = true;
        })
        .catch((err) => {
          state.klinePromise = null;
          throw err;
        });
    }
    return state.klinePromise;
  }

  let _eventsPinCache = null;
  let _eventsPinPromise = null;
  function getSymbolEventPins(symbol) {
    const sym = String(symbol || "").toUpperCase();
    if (!sym) return Promise.resolve([]);
    if (_eventsPinCache) return Promise.resolve(_eventsPinCache.get(sym) || []);
    if (!_eventsPinPromise) {
      const map = new Map();
      const pushPin = (s, date, kind, note) => {
        const key = String(s || "").toUpperCase();
        if (!key || !date) return;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({ date, kind, note: note || "" });
      };
      _eventsPinPromise = Promise.all([
        fetch("data/events.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("data/news_filings.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]).then(([evDoc, nfDoc]) => {
        if (evDoc && Array.isArray(evDoc.groups)) {
          evDoc.groups.forEach((g) => {
            (g.events || []).forEach((it) => pushPin(it.symbol, it.date || g.date, "event", it.note || it.type));
          });
        }
        if (nfDoc && nfDoc.tabs) {
          Object.values(nfDoc.tabs).forEach((arr) => {
            if (!Array.isArray(arr)) return;
            arr.forEach((it) => {
              const dt = String(it.date || it.filed_at || it.ts || "").slice(0, 10);
              pushPin(it.symbol || it.sym, dt, "filing", it.title || it.subject || "");
            });
          });
        }
        _eventsPinCache = map;
        return map;
      });
    }
    return _eventsPinPromise.then((m) => m.get(sym) || []);
  }

  function syncChartEngineUI() {
    const isKline = state.chartEngine === "kline";
    document.querySelectorAll("#chartEngineTabs [data-cengine]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-cengine") === state.chartEngine);
    });
    const tools = document.getElementById("klineDrawTools");
    if (tools) tools.classList.toggle("hidden", !isKline);
    document.querySelectorAll(".kline-only-ctrl").forEach((el) => {
      el.classList.toggle("hidden", !isKline);
    });
  }

  function syncDrawToolUI(tool) {
    document.querySelectorAll("#klineDrawTools [data-kdraw]").forEach((btn) => {
      const on = Boolean(tool) && btn.getAttribute("data-kdraw") === tool;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function ensureSectorScript() {
    if (window.TightCoilSector) return Promise.resolve();
    if (!state.sectorScriptPromise) {
      state.sectorScriptPromise = loadScriptOnce(`sector.js?v=${SECTOR_ASSET_VER}`).catch((err) => {
        state.sectorScriptPromise = null;
        throw err;
      });
    }
    return state.sectorScriptPromise;
  }

  function ensureRrgScript() {
    if (window.TightCoilRRG) return Promise.resolve();
    if (!state.sectorRrgPromise) {
      state.sectorRrgPromise = loadScriptOnce(`sector-rrg.js?v=${SECTOR_ASSET_VER}`).catch((err) => {
        state.sectorRrgPromise = null;
        throw err;
      });
    }
    return state.sectorRrgPromise;
  }

  function ensureExportsScript() {
    if (window.TightCoilExports) return Promise.resolve();
    if (!state.exportsScriptPromise) {
      state.exportsScriptPromise = loadScriptOnce(`exports.js?v=${SECTOR_ASSET_VER}`).catch((err) => {
        state.exportsScriptPromise = null;
        throw err;
      });
    }
    return state.exportsScriptPromise;
  }

  function ensureToolModule(viewName) {
    const fileMap = {
      leaders: { src: `sector-leaders.js?v=${SECTOR_ASSET_VER}`, global: "TightCoilLeaders", fn: "renderLeadersView", host: "leadersView" },
      clusters: { src: `sector-clusters.js?v=${SECTOR_ASSET_VER}`, global: "TightCoilClusters", fn: "renderClustersView", host: "clustersView" },
      explorer: { src: `breadth-explorer.js?v=${SECTOR_ASSET_VER}`, global: "TightCoilExplorer", fn: "renderExplorerView", host: "explorerView" },
    };
    const cfg = fileMap[viewName];
    if (!cfg) return Promise.resolve();
    const host = document.getElementById(cfg.host);
    return Promise.all([
      ensureExportsScript(),
      window[cfg.global] ? Promise.resolve() : loadScriptOnce(cfg.src),
    ]).then(() => {
      if (viewName === "clusters") {
        fetchSectorJson("clusters").then((cd) => {
          if (cd && Array.isArray(cd.top5_industries)) {
            state.sectorMeta.top5Clusters = new Set(cd.top5_industries.map((x) => String(x).toLowerCase()));
          }
        }).catch(() => {});
      }
      const mod = window[cfg.global];
      if (mod && typeof mod[cfg.fn] === "function" && host) {
        return mod[cfg.fn](host);
      }
    });
  }

  function ensureSectorModules(includeRrg) {
    if (includeRrg) {
      return Promise.all([ensureRrgScript(), ensureSectorScript()]);
    }
    return ensureSectorScript();
  }

  function getSectorMapEntry(symbol) {
    const sym = String(symbol || "").toUpperCase();
    const sm = state.sectorMeta.sectorMap;
    if (!sm) return null;
    if (sm.symbols && sm.symbols[sym]) return sm.symbols[sym];
    return sm[sym] || null;
  }

  function getBroadSectorForRow(row) {
    if (!row) return "Other";
    const mapped = getSectorMapEntry(row.symbol);
    if (row.sector && row.sector !== "-" && row.sector !== "Other") return row.sector;
    return (mapped && mapped.sector) || row.sector || "Other";
  }

  function getIndustryInfoForSymbol(symbol, fallbackSector) {
    const sym = String(symbol || "").toUpperCase();
    const hit = state.sectorMeta.sectors && state.sectorMeta.sectors.lookup_by_symbol && state.sectorMeta.sectors.lookup_by_symbol[sym];
    const mapped = getSectorMapEntry(sym);
    const top = (state.sectorMeta.sectors && state.sectorMeta.sectors.top_sectors) || [];

    const indName = (hit && hit.sector) || (mapped && mapped.industry) || "";
    const broadSec = (mapped && mapped.sector) || (hit && hit.parent_sector) || (fallbackSector && fallbackSector !== "-" ? fallbackSector : "");
    if (hit) {
      return { ...hit, industry: indName || hit.sector, sector: broadSec || hit.parent_sector || hit.sector };
    }
    if (indName) {
      const norm = indName.trim().toLowerCase();
      const match = top.find((t) => String(t.sector || "").trim().toLowerCase() === norm);
      return {
        sector: broadSec || (match && match.parent_sector) || "Other",
        industry: indName,
        parent_sector: broadSec || (match && match.parent_sector) || "Other",
        rank: match ? match.rank : null,
        score: match ? match.score : null,
        in_top7: Boolean(match),
      };
    }
    if (fallbackSector && fallbackSector !== "-") {
      return { sector: fallbackSector, industry: fallbackSector, parent_sector: fallbackSector, rank: null, score: null, in_top7: false };
    }
    return null;
  }

  function getSectorInfoForSymbol(symbol, fallbackSector) {
    return getIndustryInfoForSymbol(symbol, fallbackSector);
  }

  function isTop7SectorRow(row) {
    if (!row) return false;
    const info = getIndustryInfoForSymbol(row.symbol, row.sector);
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
    const p50 = rd.today.p50 != null && Number.isFinite(Number(rd.today.p50)) ? `${Number(rd.today.p50).toFixed(1)}%` : "\u2014";
    const hasNifty = rd.nifty_pct_from_high != null && Number.isFinite(Number(rd.nifty_pct_from_high));
    const nOff = hasNifty ? `${Number(rd.nifty_pct_from_high).toFixed(1)}%` : "\u2014";
    const h52 = rd.today.h52 ?? "\u2014";
    const l52 = rd.today.l52 ?? "\u2014";
    const trackedN = rd.total_stocks != null ? Number(rd.total_stocks).toLocaleString("en-IN") : "\u2014";
    host.classList.remove("hidden");
    host.removeAttribute("role");
    host.removeAttribute("tabindex");
    host.innerHTML = `
      <div class="hero-mread-top">
        <span class="idx-chip ${vCls}">${esc(v)}</span>
        <strong class="hero-mread-title">Market Read (${esc(trackedN)} tracked)</strong>
        <span class="hero-mread-mono">&gt;50DMA: ${esc(p50)} &nbsp; Nifty vs 52W High: ${esc(nOff)}</span>
      </div>
      <div class="hero-mread-bot">
        <span class="hero-mread-hl">52W H/L: <strong class="pos">${esc(h52)}</strong> / <strong class="neg">${esc(l52)}</strong></span>
        ${rd.asof ? `<span class="hero-mread-asof">as of ${esc(rd.asof)}</span>` : ""}
        <button type="button" class="press hero-sectors-btn" id="heroSectorsDeskBtn">Sectors Desk &rarr;</button>
      </div>
      <div class="hero-mread-mobile">
        <div class="hero-mread-mob-row1">
          <div class="hero-mread-mob-left">
            <span class="hero-mread-mob-lbl">MARKET READ</span>
            <span class="idx-chip ${vCls}">${esc(v)}</span>
            <a href="?view=sectors" class="hero-mread-mob-link" id="mobOpenSectorsLink">Open sectors</a>
          </div>
          ${rd.asof ? `<span class="hero-mread-mob-asof">as of ${esc(rd.asof)}</span>` : ""}
        </div>
        <div class="hero-mread-mob-cols">
          <div class="hero-mread-mob-col">
            <span class="hero-mread-mob-clbl">Above 50-DMA</span>
            <strong class="hero-mread-mob-cval">${esc(p50)}</strong>
          </div>
          <div class="hero-mread-mob-col">
            <span class="hero-mread-mob-clbl">Nifty vs 52W high</span>
            <strong class="hero-mread-mob-cval">${esc(nOff)}</strong>
          </div>
          <div class="hero-mread-mob-col">
            <span class="hero-mread-mob-clbl">52W highs / lows</span>
            <strong class="hero-mread-mob-cval"><span class="pos">${esc(h52)}</span> / <span class="neg">${esc(l52)}</span></strong>
          </div>
        </div>
      </div>
    `;
    host.querySelector("#heroSectorsDeskBtn")?.addEventListener("click", () => goTo("sectors"));
    host.querySelector("#mobOpenSectorsLink")?.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      goTo("sectors");
    });
  }

  function renderLeadingIndustries() {
    const listEl = document.getElementById("leadingIndList");
    const asofEl = document.getElementById("leadingIndAsof");
    const footLink = document.getElementById("openSectorsFootLink");
    if (footLink && !footLink.getAttribute("data-wired")) {
      footLink.setAttribute("data-wired", "1");
      footLink.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        goTo("sectors");
      });
    }
    if (!listEl) return;
    const secData = state.sectorMeta.sectors;
    const rows = secData && Array.isArray(secData.top_sectors) ? secData.top_sectors.slice(0, 7) : [];
    if (asofEl) {
      asofEl.textContent = secData && secData.asof ? `as of ${secData.asof}` : "\u2014";
    }
    if (!rows.length) {
      listEl.innerHTML = '<div class="empty-state-box">Industry rankings unavailable.</div>';
      return;
    }
    listEl.innerHTML = rows.map((row, idx) => {
      const rank = Number(row.rank || idx + 1);
      const score = Math.max(0, Math.min(100, Math.round(Number(row.score) || 0)));
      const barCls = rank <= 3 ? "is-top3" : "is-next4";
      return `
        <button type="button" class="lead-ind-row" data-sector="${esc(row.sector)}" title="Open ${esc(row.sector)} in Sectors">
          <span class="lead-ind-rank">${rank}</span>
          <span class="lead-ind-name">${esc(row.sector)}</span>
          <span class="lead-ind-bar" aria-hidden="true"><span class="lead-ind-fill ${barCls}" style="width:${score}%"></span></span>
          <span class="lead-ind-score">${score}</span>
        </button>
      `;
    }).join("");
    listEl.querySelectorAll(".lead-ind-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = btn.getAttribute("data-sector") || "";
        goTo("sectors", { sectorFocus: sec });
      });
    });
  }

  async function loadSectorMetaLight(forceReload) {
    try {
      const [readData, sectorsData, sectorMapData, rsData, bandsData, newsResp, evResp] = await Promise.all([
        fetchSectorJson("read", forceReload),
        fetchSectorJson("sectors", forceReload),
        fetchSectorJson("sector_map", forceReload).catch(() => null),
        fetchSectorJson("rs", forceReload).catch(() => null),
        fetchSectorJson("price_bands", forceReload).catch(() => null),
        fetch("data/news_filings.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("data/events.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      state.sectorMeta.read = readData;
      state.sectorMeta.sectors = sectorsData;
      state.sectorMeta.sectorMap = sectorMapData;
      state.sectorMeta.rsMap = (rsData && rsData.stocks) || {};
      state.sectorMeta.bandsMap = (bandsData && bandsData.bands) || {};

      // Build compact per-symbol News sentiment flag map (Negative takes priority over Positive)
      const nFlags = {};
      if (newsResp && newsResp.tabs) {
        ["ipos", "swing", "weekly"].forEach((tabKey) => {
          (newsResp.tabs[tabKey] || []).forEach((it) => {
            const sym = String(it.symbol || "").toUpperCase();
            if (!sym || (it.sentiment !== "Positive" && it.sentiment !== "Negative")) return;
            const prev = nFlags[sym];
            if (!prev || (prev.sentiment !== "Negative" && it.sentiment === "Negative")) {
              nFlags[sym] = { sentiment: it.sentiment, subject: String(it.subject || ""), time: String(it.time_ist || "") };
            }
          });
        });
      }
      state.sectorMeta.newsFlags = nFlags;

      // Build compact per-symbol upcoming Events flag map (Results & verified Lock-in)
      const eFlags = {};
      if (evResp && Array.isArray(evResp.groups)) {
        evResp.groups.forEach((g) => {
          (g.events || []).forEach((ev) => {
            const sym = String(ev.symbol || "").toUpperCase();
            if (!sym) return;
            const dShort = String(g.label || ev.date || "").replace(/^[A-Za-z]+,\s*/, "").replace(/\s+\d{4}$/, "");
            eFlags[sym] = eFlags[sym] || {};
            if (ev.type === "results" && !eFlags[sym].results) {
              eFlags[sym].results = { label: `Results ${dShort}`, date: ev.date };
            }
            if (ev.type === "lockin" && !eFlags[sym].lockin) {
              eFlags[sym].lockin = { label: `Lock-in – ${dShort}`, date: ev.date };
            }
          });
        });
      }
      state.sectorMeta.eventFlags = eFlags;
      state.sectorMeta.loaded = true;
      const asof = (sectorsData && sectorsData.asof) || (readData && readData.asof) || "";
      state.sectorMeta.staleDays = countTradingDaysSince(asof);
      renderTopAndHero();
      renderMarketReadStrip();
      renderLeadingIndustries();
      if (state.lastPromotions) renderPromotions(state.lastPromotions);
      if (state.summary) {
        renderTables();
        renderSignalsLog();
      }
      if (state.activeView === "outcomes" && window.TightCoilSector) {
        renderOutcomesView();
      }
      maybeHydrateHoldings();
    } catch (e) {
      const strip = document.getElementById("marketReadStrip");
      if (strip) {
        strip.classList.remove("hidden");
        strip.removeAttribute("role");
        strip.removeAttribute("tabindex");
        strip.innerHTML = `<div class="sd-mread-left"><span class="sd-mread-label">Couldn't load Market Read (${esc(e.message)})</span></div><button type="button" class="press btn-sm" id="retryMarketReadBtn">Retry</button>`;
        strip.querySelector("#retryMarketReadBtn")?.addEventListener("click", (ev) => {
          ev.stopPropagation();
          loadSectorMetaLight(true);
        });
      }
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

  function filterScannerByIndustry(industryName) {
    const val = String(industryName || "").trim();
    state.industryFilter = val || "ALL";
    state.sectorFilter = "ALL";
    state._pushUrlNext = true;
    closeChartDrawer(false);
    goTo("scanner");
    renderTables();
    renderSignalsLog();
    announce(val ? `Filtered scanner to Industry: ${val}` : "Cleared industry filter");
  }

  function renderSectorStrip() {
    const host = document.getElementById("sectorStrip");
    if (!host) return;
    const list = (state.summary && state.summary.sector_counts) || [];
    if (!list.length && state.industryFilter === "ALL") {
      host.classList.add("hidden");
      host.innerHTML = "";
      return;
    }
    host.classList.remove("hidden");
    const pills = [
      `<button type="button" class="press sector-pill${state.sectorFilter === "ALL" && state.industryFilter === "ALL" ? " active" : ""}" data-sector="ALL">All Sectors</button>`,
      ...list.slice(0, 10).map(
        (item) =>
          `<button type="button" class="press sector-pill${state.sectorFilter === item.sector ? " active" : ""}" data-sector="${esc(item.sector)}">${esc(item.sector)} <span class="sec-cnt">${esc(item.count)}</span></button>`
      ),
    ];
    if (state.industryFilter !== "ALL") {
      pills.push(`<button type="button" class="press sector-pill active" id="clearIndustryPillBtn" title="Clear Industry filter">Industry: ${esc(state.industryFilter)} &times;</button>`);
    }
    host.innerHTML = `<span class="label-mono">Sector</span><div class="sector-pills">${pills.join("")}</div>`;
    host.querySelectorAll(".sector-pill[data-sector]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = btn.getAttribute("data-sector") || "ALL";
        if (sec === "ALL") state.industryFilter = "ALL";
        state.sectorFilter = state.sectorFilter === sec && sec !== "ALL" ? "ALL" : sec;
        state._pushUrlNext = true;
        renderTables();
        renderSignalsLog();
      });
    });
    host.querySelector("#clearIndustryPillBtn")?.addEventListener("click", () => {
      state.industryFilter = "ALL";
      state._pushUrlNext = true;
      renderTables();
      renderSignalsLog();
    });
  }

  function rowIndustryBadgeHtml(row) {
    if (!row || !row.symbol) return "";
    if (window.TightCoilSector && typeof window.TightCoilSector.renderIndustryBadge === "function") {
      return window.TightCoilSector.renderIndustryBadge(row.symbol, state.sectorMeta);
    }
    const sym = String(row.symbol || "").toUpperCase();
    const hit = state.sectorMeta.sectors && state.sectorMeta.sectors.lookup_by_symbol && state.sectorMeta.sectors.lookup_by_symbol[sym];
    const mapped = getSectorMapEntry(sym);
    if (!hit && !mapped) return "";
    const indName = (hit && hit.sector) || (mapped && mapped.industry) || "";
    if (!indName) return "";
    const rk = hit && hit.rank ? ` #${hit.rank}` : "";
    const cls = hit && hit.in_top7 ? "tag-forming" : "tag-wide";
    return `<button type="button" class="tag ${cls} sd-ind-badge" data-sector-jump="${esc(indName)}" title="Industry: ${esc(indName)} (click for Sectors view)">${esc(indName)}${esc(rk)}</button>`;
  }

  function wireSectorJumpButtons(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll(".sd-sec-chip[data-sector-jump], .sd-ind-badge[data-sector-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSectorFocus(btn.getAttribute("data-sector-jump"));
      });
    });
  }

  // ---- Filtering & Badges ----
  function universeMatch(rowUniv, filter) {
    if (filter === "ALL") return true;
    if (filter === "NSE") return rowUniv !== "YoungIPO";
    if (filter === "F&O") return rowUniv === "F&O" || rowUniv === "F&O+IPO";
    if (filter === "YoungIPO") return rowUniv === "YoungIPO" || rowUniv === "F&O+IPO";
    return rowUniv === filter;
  }

  function matchIndustryName(rowInd, filterInd) {
    const a = String(rowInd || "").trim().toLowerCase();
    const b = String(filterInd || "").trim().toLowerCase();
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
  }

  function filterRows(rows) {
    const q = state.search.trim().toUpperCase();
    return (rows || []).filter((r) => {
      if (!universeMatch(r.universe, state.univ)) return false;
      if (state.tightOnly && !r.is_tight_coil) return false;
      if (state.dryVolOnly && !r.coil_dry_vol) return false;
      if (state.starredOnly && !state.starred.has(String(r.symbol).toUpperCase())) return false;
      if (state.leadingOnly && !isTop7SectorRow(r)) return false;
      if (state.fnoOnly && !String(r.universe || "").includes("F&O")) return false;
      if (state.readyOnly && (Number(r.readiness_score) || 0) < 4) return false;
      if (state.multiTfOnly && !String(r.confluence || "").includes("+")) return false;
      if (state.closestOnly) {
        const d = Number(r.dist_to_breakout_pct);
        if (!Number.isFinite(d) || d > 2.0) return false;
      }
      if (state.fromCoilOnly && !r.from_coil) return false;
      if (state.rsHighOnly) {
        const symKey = String(r.symbol || "").toUpperCase();
        const rsMap = state.sectorMeta && state.sectorMeta.rsMap;
        if (rsMap) {
          const rsVal = Number(rsMap[symKey] && rsMap[symKey].rs);
          if (!Number.isFinite(rsVal) || rsVal < 80) return false;
        } else if (!(Number(r.rs_nifty_pct) > 0)) {
          return false;
        }
      }
      if (state.sectorFilter !== "ALL") {
        if (getBroadSectorForRow(r) !== state.sectorFilter) return false;
      }
      if (state.industryFilter !== "ALL") {
        const info = getIndustryInfoForSymbol(r.symbol, r.sector);
        const rowInd = (info && info.industry) || "";
        if (!matchIndustryName(rowInd, state.industryFilter)) return false;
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

  function shortHistBadge(r) {
    const tag = r && r.short_history_tag;
    if (!tag) return "";
    const tip = tag === "EMA21"
      ? "Short-history Young IPO (<50 bars): evaluated with Close > EMA21 fallback"
      : "Short-history Young IPO (<210 bars): evaluated with EMA50 fallback (no EMA200 yet)";
    return ` <span class="tag tag-ipo" title="${esc(tip)}">${esc(tag)}</span>`;
  }

  function coilBadge(r) {
    return r.is_tight_coil
      ? '<span class="tag tag-tight">TIGHT</span>'
      : '<span class="tag tag-wide">WIDE</span>';
  }

  function statusBadge(r) {
    const isForming = r.is_forming || r.status === "forming";
    let label = r.status_label || (isForming ? "Forming (Unconfirmed)" : String(r.status || "Confirmed").replace(/_/g, " "));
    if (isForming && !getIstClock().marketOpen) {
      const m = String(state.summary?.generated_at_ist || "").match(/(\d{2}:\d{2})/);
      if (m) label = `${label} @ ${m[1]}`;
    }
    const fromCoilHtml = r.from_coil
      ? ` <span class="tag tag-from-coil" title="Graduated from prior Coiling Watchlist (${esc((r.from_coil_tfs || []).map((t) => String(t).toUpperCase()).join(", "))})">From Coil</span>`
      : "";
    return `<span class="tag ${isForming ? "tag-forming" : "tag-confirmed"}">${esc(label)}</span>${fromCoilHtml}`;
  }

  function fmtPct(v) {
    if (window.TightCoilFormatters) {
      const s = window.TightCoilFormatters.fmtPct(v, 2);
      if (s === window.TightCoilFormatters.DASH) return window.TightCoilFormatters.DASH;
      const n = Number(v);
      const cls = n >= 0 ? "pos" : "neg";
      return `<span class="${cls}">${s}</span>`;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) return "\u2014";
    const cls = n >= 0 ? "pos" : "neg";
    const sign = n > 0 ? "+" : "";
    return `<span class="${cls}">${sign}${n.toFixed(2)}%</span>`;
  }

  function fmtRisk(v) {
    const n = window.TightCoilFormatters ? window.TightCoilFormatters.toFinite(v) : Number(v);
    if (n === null || !Number.isFinite(n)) return "\u2014";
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
    const stamps = fresh.stamps || {};
    const marketText = clk.isHoliday ? "NSE Market: Holiday" : clk.marketOpen ? "NSE Market: Open" : "NSE Market: Closed";
    const marketTip = "NSE trading hours 09:15–15:30 IST (market status only, not data freshness)";
    const marketCls = clk.isHoliday ? "pill-closed" : clk.marketOpen ? "pill-market-open" : "pill-closed";
    const counts = s.universe_counts || {};

    const isStale = Boolean(stamps.scanStale || s.status === "STALE" || s.scan_status === "failed");
    const isSlow = Boolean(stamps.isSlow && !isStale);
    const dataState = isStale ? "STALE" : (s.status === "DELAYED" ? "DELAYED" : "STATIC");
    const badgeAsOf = isStale
      ? (stamps.staleSinceTime || s.data_as_of_ist || s.generated_at_ist || "")
      : (s.data_as_of_ist || s.generated_at_ist || "");

    const setupBadge = document.getElementById("setupStatusBadge");
    if (setupBadge && window.TightCoilStatusBadge) {
      window.TightCoilStatusBadge.renderStatusElement(setupBadge, {
        state: dataState,
        provider: "Yahoo Finance",
        asOf: badgeAsOf,
        delayMinutes: s.delay_seconds ? Math.round(Number(s.delay_seconds) / 60) : 6,
        title: stamps.scanTip || fresh.tip || "",
      });
    }

    if (pillsEl) {
      const scanTip = stamps.scanTip || fresh.tip || "";
      const secText = stamps.sectorsText || "";
      const secCls = stamps.sectorsCls || "pill-muted";
      const secTip = stamps.sectorsTip || "";
      pillsEl.innerHTML = [
        `<span class="pill ${marketCls}" title="${esc(marketTip)}"><span class="status-dot" aria-hidden="true"></span>${esc(marketText)}</span>`,
        `<span class="pill ${fresh.cls}"${scanTip ? ` title="${esc(scanTip)}"` : ""}>${esc(fresh.text)}</span>`,
        secText ? `<span class="pill ${secCls}"${secTip ? ` title="${esc(secTip)}"` : ""}>${esc(secText)}</span>` : "",
      ].filter(Boolean).join("");
    }

    const heroChipsEl = document.getElementById("heroChipsRow");
    if (heroChipsEl) {
      const scanStamp = window.TightCoilStatusBadge
        ? window.TightCoilStatusBadge.buildStatusText({
            state: dataState,
            provider: "Yahoo Finance",
            asOf: badgeAsOf,
            delayMinutes: s.delay_seconds ? Math.round(Number(s.delay_seconds) / 60) : 6,
          })
        : fresh.text;
      const slowPill = isSlow
        ? `<span class="pill pill-muted" title="${esc(stamps.scanTip || fresh.tip || "")}">SLOW SCAN</span>`
        : "";
      heroChipsEl.innerHTML = `
        <span class="pill pill-hero-market ${marketCls}" title="${esc(marketTip)}"><span class="ring-dot" aria-hidden="true"></span>${esc(marketText)}</span>
        <span class="pill pill-hero-scan"${(stamps.scanTip || fresh.tip) ? ` title="${esc(stamps.scanTip || fresh.tip)}"` : ""}>${esc(scanStamp)}</span>
        ${slowPill}
        <a href="https://t.me/tradematricx" target="_blank" rel="noopener noreferrer" class="pill pill-hero-tg">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
          <span>@tradematricx</span>
        </a>
      `;
    }

    const fnoN = Number(counts["F&O"] ?? 0);
    const ipoN = Number(counts.YoungIPO ?? 0);
    const totalN = Number(counts.TotalUnique ?? counts.ALL ?? counts.AllNSE ?? (fnoN + ipoN));
    const evalN = Number(s.evaluated_count ?? (s.results?.[state.tf]?.evaluated ?? 0));
    const skipN = Number(s.skipped_count ?? 0);

    const countsLineEl = document.getElementById("heroCountsLine");
    const countsText = (window.TightCoilAlerts && typeof window.TightCoilAlerts.formatUniverseCountsLine === "function")
      ? window.TightCoilAlerts.formatUniverseCountsLine(s, state.univ)
      : `${totalN.toLocaleString("en-IN")} stocks \u00b7 ${evalN.toLocaleString("en-IN")} scanned \u00b7 ${skipN.toLocaleString("en-IN")} skipped`;
    if (countsLineEl) countsLineEl.textContent = countsText;
    const mobCountsEl = document.getElementById("heroMobCountsLine");
    if (mobCountsEl) mobCountsEl.textContent = countsText;

    const mc = document.getElementById("mobileMarketChip");
    if (mc) {
      const mTime = String(s.generated_at_ist || "").match(/(\d{2}:\d{2})/);
      const timePart = mTime ? ` \u00b7 ${mTime[1]}` : "";
      const mState = clk.marketOpen ? "Open" : clk.isHoliday ? "Holiday" : "Closed";
      mc.classList.toggle("is-open", Boolean(clk.marketOpen && !clk.isHoliday));
      mc.innerHTML = `<span class="dot"></span>${esc(mState)}${esc(timePart)}`;
    }

    const uAll = document.getElementById("univCountAll");
    const uFno = document.getElementById("univCountFno");
    const uIpo = document.getElementById("univCountIpo");
    if (uAll) uAll.textContent = String(totalN);
    if (uFno) uFno.textContent = String(fnoN);
    if (uIpo) uIpo.textContent = String(ipoN);

    const univSelect = document.getElementById("toolbarUnivSelect");
    if (univSelect) {
      const optAll = univSelect.querySelector('option[value="ALL"]');
      const optFno = univSelect.querySelector('option[value="F&O"]');
      const optIpo = univSelect.querySelector('option[value="YoungIPO"]');
      if (optAll) optAll.textContent = `Universe: Liquid >300Cr (${totalN.toLocaleString("en-IN")})`;
      if (optFno) optFno.textContent = `Universe: NSE F&O (${fnoN.toLocaleString("en-IN")})`;
      if (optIpo) optIpo.textContent = `Universe: Young IPOs (${ipoN.toLocaleString("en-IN")})`;
    }

    const pop = document.getElementById("skippedPopover");
    if (pop) {
      const skipped = s.skipped_symbols || [];
      pop.innerHTML = skipped.length
        ? `<strong>Skipped symbols (${skipped.length})</strong><div style="margin-top:4px;">${esc(skipped.slice(0, 80).join(", "))}${skipped.length > 80 ? ` ... +${skipped.length - 80} more` : ""}</div>`
        : "<strong>No symbols skipped</strong>";
    }
    if (state.lastPromotions) renderPromotions(state.lastPromotions);
  }

  function renderKpis(breakouts, watchlist, evaluated) {
    const tightWatch = watchlist.filter((r) => r.is_tight_coil).length;
    const ready4 = watchlist.filter((r) => Number(r.readiness_score) >= 4).length;

    const crumbTf = document.getElementById("breadcrumbTf");
    if (crumbTf) crumbTf.textContent = state.tf.toUpperCase();

    const univSuffix = (state.univ && state.univ !== "ALL" && state.univ !== "NSE" && window.TightCoilAlerts && typeof window.TightCoilAlerts.universeDisplayName === "function")
      ? ` \u00b7 ${window.TightCoilAlerts.universeDisplayName(state.univ)}`
      : "";
    const cards = [
      { label: `Breakouts (${state.tf.toUpperCase()})`, val: breakouts.length, cls: breakouts.length > 0 ? "pos" : "", badge: "TRIGGER", bg: breakouts.length > 0 ? "bg-mint" : "bg-neutral", sub: `Open table${univSuffix}`, target: "breakoutCard" },
      { label: "Coiling watchlist", val: watchlist.length, cls: "", badge: "COIL", bg: "bg-yellow", sub: `Pre-breakout setups${univSuffix}`, target: "watchlistCard" },
      { label: "Tight coils", val: tightWatch, cls: "", badge: "TIGHT", bg: "bg-cyan", sub: `Strict narrow box${univSuffix}`, target: "watchlistCard" },
      { label: "Ready 4 of 4", val: ready4, cls: "", badge: ready4 > 0 ? "READY" : "NONE TODAY", bg: ready4 > 0 ? "bg-mint" : "bg-neutral", sub: `All 4 checks pass${univSuffix}`, target: "watchlistCard" },
    ];
    const grid = document.getElementById("kpiGrid");
    if (!grid) return;
    grid.innerHTML = cards
      .map(
        (c) => `
      <button type="button" class="bento-cell kpi-link-card" data-kpi-scroll="${esc(c.target)}">
        <div class="bento-cell-top">
          <span class="bento-label">${esc(c.label)}</span>
          <span class="bento-tag ${c.bg}">${esc(c.badge)}</span>
        </div>
        <div class="bento-val ${c.cls}">${esc(c.val)}</div>
        <div class="bento-sub">${esc(c.sub)}</div>
      </button>`
      )
      .join("");
    grid.querySelectorAll("[data-kpi-scroll]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tgt = document.getElementById(btn.getAttribute("data-kpi-scroll"));
        if (tgt) {
          const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          tgt.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
        }
      });
    });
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
      Target: "Target is set at twice the risk, measured from the latest close (close + 2 x (close - stop)).",
      "2R Target": "Projected 2:1 Reward:Risk price target = Entry + 2 x (Entry - Stop) for coiling setups, or Close + 2 x (Close - Stop) for breakouts.",
      Sector: "Broad NSE equity sector classification.",
      Industry: "Granular Sectors industry group and current relative strength rank (#1-#36). Click badge to open Sectors view.",
      "Industry rank at signal": "Sectors industry rank on the signal's date. Shows — for historical signals logged before Sectors snapshots began.",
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
    const clsAttr = c.cls ? ` class="${esc(c.cls)}"` : "";
    const helpBtn = HEADER_TERMS.has(c.label)
      ? `<button type="button" class="th-help" data-term="${esc(c.label)}" aria-label="Explain ${esc(c.label)}">?</button>`
      : "";
    if (!c.sort) return `<th${clsAttr}${c.title ? ` title="${esc(c.title)}"` : ""}><span class="th-inner">${esc(c.label)}${helpBtn}</span></th>`;
    const active = sortState && sortState.idx === i;
    const aria = active ? (sortState.dir === "desc" ? "descending" : "ascending") : "none";
    const arrow = active ? (sortState.dir === "desc" ? "&#9660;" : "&#9650;") : "";
    const thCls = ["sortable", c.cls || ""].filter(Boolean).join(" ");
    const thTitle = c.title || `Sort by ${c.label}`;
    return `<th class="${esc(thCls)}" data-idx="${i}" tabindex="0" aria-sort="${aria}" title="${esc(thTitle)}"><span class="th-inner">${esc(c.label)}${helpBtn}<span class="sort-ind" aria-hidden="true">${arrow}</span></span></th>`;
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
        const tds = cols.map((c) => `<td${c.cls ? ` class="${esc(c.cls)}"` : ""}>${c.render(r)}</td>`).join("");
        return `<tr class="${clsList}" data-symbol="${esc(r.symbol)}" data-tf="${esc(r.timeframe || "")}" tabindex="0"${sel ? ' aria-current="true"' : ""}>${tds}</tr>`;
      })
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
    wireSort(table, tableId);
    wireStarButtons(table);
    wireAlertButtons(table);
    wireSectorJumpButtons(table);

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
          const indBadge = rowIndustryBadgeHtml(r);
          const rkInfo = window.TightCoilSector?.getRankAtSignal?.(r, state.sectorMeta);
          const rkTxt = rkInfo && !rkInfo.predates && rkInfo.rank != null ? `#${rkInfo.rank}` : "—";
          const broadSec = getBroadSectorForRow(r);
          return `
          <div class="m-card" data-symbol="${sym}" data-tf="${esc(r.timeframe || "")}">
            <div class="m-card-top">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button type="button" class="star-btn${isStarred ? " starred" : ""}" data-star="${sym}" aria-pressed="${isStarred ? "true" : "false"}" aria-label="Star ${sym}">${isStarred ? "&#9733;" : "&#9734;"}</button>
                <strong>${sym} (${esc(String(r.timeframe || "").toUpperCase())})</strong>
                ${indBadge}
              </div>
              ${fmtOutcomeTag(r)}
            </div>
            <div class="m-card-grid">
              <div class="m-kv"><span>Date</span>${esc(r.date || "-")}</div>
              <div class="m-kv"><span>Price</span>${fmtNum(r.price)}</div>
              <div class="m-kv"><span>% Gain (7D)</span>${r.gain_7d_pct != null ? fmtPct(r.gain_7d_pct) : "-"}</div>
              <div class="m-kv"><span>SL</span>${fmtNum(r.sl)}</div>
              <div class="m-kv"><span>Target</span>${fmtNum(r.target)}</div>
              <div class="m-kv"><span>Rank @ Sig</span>${esc(rkTxt)}</div>
              <div class="m-kv"><span>Sector</span>${esc(broadSec && broadSec !== "-" ? broadSec : "-")}</div>
              <div class="m-kv"><span>Peak 7D%</span>${r.peak_7d_pct != null ? fmtPct(r.peak_7d_pct) : "-"}</div>
            </div>
          </div>`;
        }
        if (storeKey === "signals") {
          const indBadge = rowIndustryBadgeHtml(r);
          return `
          <div class="m-card" data-symbol="${sym}" data-tf="${esc(r.timeframe || "")}">
            <div class="m-card-top">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${sym} (${esc(String(r.timeframe || "").toUpperCase())})</strong>
                ${indBadge}
              </div>
              ${fmtSignalCell("confirmed", r.confirmed)}
            </div>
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
        const indTag = rowIndustryBadgeHtml(r);
        const tags = [
          univBadge(r.universe) + shortHistBadge(r),
          coilBadge(r),
          indTag,
          r.readiness_score != null ? `<span class="tag tag-fno">Ready ${esc(r.readiness_score)}/4</span>` : "",
        ].filter(Boolean).join(" ");
        const detailsHtml = `
          <div><span>2R Target:</span> ${fmtNum(r.target_2r)}</div>
          <div><span>RSI(14):</span> ${fmtNum(r.rsi14, 1)}</div>
          <div><span>RS Nifty:</span> ${r.rs_nifty_pct != null ? `${fmtNum(r.rs_nifty_pct)}%` : "-"}</div>
          <div><span>Sector:</span> ${esc(r.sector || "-")}</div>
          <div><span>CoilW%:</span> ${fmtNum(r.coil_width_pct)}%</div>
          <div><span>Contr:</span> ${r.contraction_ratio == null || !Number.isFinite(Number(r.contraction_ratio)) ? "N/A" : fmtNum(r.contraction_ratio)}</div>
          <div><span>DryVol:</span> ${r.coil_dry_vol ? "Yes" : "No"}</div>
          <div><span>Conf:</span> ${esc(r.confluence || "-")}</div>
          ${r.rvol_ratio != null ? `<div><span>RVol:</span> ${fmtNum(r.rvol_ratio)}x</div>` : ""}
          ${(r.failed_rules || []).length ? `<div style="grid-column:1/-1;"><span>Failed:</span> ${esc(r.failed_rules.map(humanRule).join(", "))}${r.failed_rules.length === 1 && r.failed_rules[0] === "fresh_breakout" ? ' <span class="tag tag-tight" title="Every rule passed except the 5-bar fresh-breakout cooldown — watch as a re-entry candidate">Re-entry (fresh only)</span>' : ""}</div>` : ""}
        `;
        const isStarred = state.starred.has(String(r.symbol).toUpperCase());
        return `
        <div class="m-card ${isSelected ? "selected" : ""} ${lowQual ? "row-low-quality" : ""}" data-symbol="${sym}">
          <div class="m-card-top">
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="star-btn${isStarred ? " starred" : ""}" data-star="${sym}" aria-pressed="${isStarred ? "true" : "false"}" aria-label="Star ${sym}">${isStarred ? "&#9733;" : "&#9734;"}</button>
              ${storeKey === "watchlist" ? alertBellBtnHtml(r.symbol) : ""}
              <div><strong>${sym}</strong> ${lowQual && !r.is_tight_coil ? '<span class="low-quality-note">Wide coil, lower quality</span>' : ""}</div>
            </div>
            ${statusBadge(r)}
          </div>
          <div class="m-card-compact-sub">
            <div class="m-card-compact-ind">${indTag || univBadge(r.universe)}</div>
            <div class="m-card-compact-levels">${fmtNum(r.breakout_level)} / ${fmtNum(r.stop)} / ${fmtNum(r.target_2r)}</div>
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
    wireSectorJumpButtons(host);
    wireStarButtons(host);
    wireAlertButtons(host);
  }

  function renderEarlyEntryStrip() {
    const host = document.getElementById("earlyEntryStrip");
    if (!host) return;
    const list = (state.summary && state.summary.early_entries) || [];
    const filtered = list.filter((item) => {
      if (!universeMatch(item.universe, state.univ)) return false;
      if (state.leadingOnly && !isTop7SectorRow(item)) return false;
      if (state.sectorFilter !== "ALL" && getBroadSectorForRow(item) !== state.sectorFilter) return false;
      if (state.industryFilter !== "ALL") {
        const info = getIndustryInfoForSymbol(item.symbol, item.sector);
        if (!matchIndustryName((info && info.industry) || "", state.industryFilter)) return false;
      }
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
    const bkTfEl = document.getElementById("breakoutTfLabel");
    if (bkTfEl) bkTfEl.textContent = state.tf.toUpperCase();
    document.getElementById("watchlistCount").textContent = String(watchlist.length);
    document.getElementById("nearMissCount").textContent = String(nearMisses.length);
    const tabScanEl = document.getElementById("tabCountScanner");
    if (tabScanEl) tabScanEl.textContent = String(breakouts.length + watchlist.length);
    renderTopAndHero();
    renderSectorStrip();
    renderDailyRoutineCard();
    renderEarlyEntryStrip();
    renderKpis(breakouts, watchlist, tfData.evaluated ?? 0);
    syncUrlState(Boolean(state._pushUrlNext));
    state._pushUrlNext = false;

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
    const rsCktBadgesHtml = (sym) => {
      const up = String(sym || "").toUpperCase();
      const rsMap = (state.sectorMeta && state.sectorMeta.rsMap) || {};
      const bandsMap = (state.sectorMeta && state.sectorMeta.bandsMap) || {};
      const parts = [];
      const rv = rsMap[up] && rsMap[up].rs != null ? Number(rsMap[up].rs) : null;
      if (rv != null && Number.isFinite(rv)) {
        const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
        parts.push(`<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`);
      }
      if (up in bandsMap) {
        const b = Number(bandsMap[up]);
        if (b === 0) parts.push(`<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`);
        else if (Number.isFinite(b) && b > 0) parts.push(`<span class="tc-ckt-badge">Ckt ${b}%</span>`);
      }
      const nf = ((state.sectorMeta && state.sectorMeta.newsFlags) || {})[up];
      if (nf) {
        const tip = esc(`${nf.sentiment} filing (${nf.time}): ${nf.subject}`);
        if (nf.sentiment === "Negative") {
          parts.push(`<a href="?view=news" class="tc-news-flag is-neg" title="${tip}" onclick="event.stopPropagation()">&#9660; News</a>`);
        } else {
          parts.push(`<a href="?view=news" class="tc-news-flag is-pos" title="${tip}" onclick="event.stopPropagation()">&#9650; News</a>`);
        }
      }
      const ef = ((state.sectorMeta && state.sectorMeta.eventFlags) || {})[up];
      if (ef && ef.results) {
        parts.push(`<a href="?view=events" class="tc-ev-flag is-res" title="Upcoming ${esc(ef.results.label)} (${esc(ef.results.date)})" onclick="event.stopPropagation()">&#9733; ${esc(ef.results.label)}</a>`);
      }
      if (ef && ef.lockin) {
        parts.push(`<a href="?view=events" class="tc-ev-flag is-lock" title="Anchor ${esc(ef.lockin.label)} (${esc(ef.lockin.date)})" onclick="event.stopPropagation()">${esc(ef.lockin.label)}</a>`);
      }
      return parts.length ? ` ${parts.join(" ")}` : "";
    };
    const symCol = {
      label: "Symbol",
      render: (r) => {
        const s = esc(r.symbol);
        const on = state.starred.has(String(r.symbol).toUpperCase());
        return `<span class="sym-cell"><button type="button" class="star-btn${on ? " starred" : ""}" data-star="${s}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${s}">${on ? "&#9733;" : "&#9734;"}</button><strong>${s}</strong>${rsCktBadgesHtml(r.symbol)}${earningsBadge(r)}</span>`;
      },
      sort: str("symbol"),
    };
    const watchlistSymCol = {
      label: "Symbol",
      render: (r) => {
        const s = esc(r.symbol);
        const on = state.starred.has(String(r.symbol).toUpperCase());
        return `<span class="sym-cell"><button type="button" class="star-btn${on ? " starred" : ""}" data-star="${s}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${s}">${on ? "&#9733;" : "&#9734;"}</button>${alertBellBtnHtml(r.symbol)}<strong>${s}</strong>${rsCktBadgesHtml(r.symbol)}${earningsBadge(r)}</span>`;
      },
      sort: str("symbol"),
    };
    const sectorCol = {
      label: "Sector",
      render: (r) => `<span class="sector-txt">${esc(getBroadSectorForRow(r) || "-")}</span>`,
      sort: (r) => getBroadSectorForRow(r),
    };
    const indBadgeCol = {
      label: "Industry and rank",
      cls: "col-ind-badge",
      render: (r) => {
        const base = rowIndustryBadgeHtml(r) || '<span class="muted-dash">&mdash;</span>';
        const top5 = state.sectorMeta && state.sectorMeta.top5Clusters;
        if (!top5 || !top5.size) return base;
        const info = getIndustryInfoForSymbol(r.symbol, r.sector);
        const ind = info && info.industry ? String(info.industry).toLowerCase() : "";
        if (!ind || !top5.has(ind)) return base;
        return `${base} <span class="tag tag-tight tc-cl-top5" title="Industry is in today's Top 5 High Clusters">Top 5 HC</span>`;
      },
      sort: (r) => {
        const info = getIndustryInfoForSymbol(r.symbol, r.sector);
        return (info && info.industry) || "";
      },
    };
    const high52Col = { label: "52W High%", render: (r) => fmt52w(r.pct_from_52w_high), sort: n("pct_from_52w_high") };
    const rsCol = { label: "RS Nifty", render: (r) => (r.rs_nifty_pct != null ? fmtPct(r.rs_nifty_pct) : "-"), sort: n("rs_nifty_pct") };
    const rsiCol = { label: "RSI(14)", render: (r) => fmtNum(r.rsi14, 1), sort: n("rsi14") };
    const targetCol = { label: "2R Target", render: (r) => fmtNum(r.target_2r), sort: n("target_2r") };
    const univCol = { label: "Univ", render: (r) => `${univBadge(r.universe)}${shortHistBadge(r)}`, sort: str("universe") };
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
    const cmpCol = { label: "CMP", render: (r) => fmtNum(r.close), sort: n("close") };
    const chgCol = { label: "Chg%", render: (r) => fmtPct(r.pct_change), sort: n("pct_change") };
    const stopCol = { label: "Stop", render: (r) => fmtNum(r.stop), sort: n("stop") };
    const riskCol = { label: "Risk%", render: (r) => fmtRisk(r.risk_pct), sort: n("risk_pct") };
    const coilWCol = { label: "CoilW%", render: (r) => `${fmtNum(r.coil_width_pct)}%`, sort: n("coil_width_pct") };
    const dryCol = { label: "DryVol", render: (r) => (r.coil_dry_vol ? "Yes" : "No"), sort: flag("coil_dry_vol") };
    const confCol = { label: "Conf", render: (r) => esc(r.confluence || "-"), sort: str("confluence") };

    const emptyBkTitle = "No breakouts right now";
    const emptyBkHint = !clk.marketOpen
      ? `Market closed, showing last session. Next scan around ${nextScanHint()}.`
      : `No ${state.tf.toUpperCase()} breakouts match your filters right now. Next scan around ${nextScanHint()}.`;

    renderTable(
      "breakoutTable",
      "breakouts",
      breakouts,
      [
        symCol,
        indBadgeCol,
        cmpCol,
        chgCol,
        { label: "Entry", render: (r) => fmtNum(r.breakout_level), sort: n("breakout_level") },
        stopCol,
        { label: "Target", title: "Target is set at twice the risk, measured from the latest close (close + 2 x (close - stop)).", render: (r) => fmtNum(r.target_2r), sort: n("target_2r") },
        { label: "RS", render: (r) => (r.rs_nifty_pct != null ? fmtPct(r.rs_nifty_pct) : "\u2014"), sort: n("rs_nifty_pct") },
        statusCol,
      ],
      emptyBkTitle,
      emptyBkHint
    );
    renderMobileCards("breakoutMobileCards", "breakouts", state.renderedRows.breakouts, emptyBkTitle, emptyBkHint);

    const emptyWlHint = !clk.marketOpen
      ? `Market closed, showing last session. Try switching timeframe or clearing filters.`
      : `Try viewing Liquid >300Cr or switching timeframe.`;
    renderTable(
      "watchlistTable",
      "watchlist",
      watchlist,
      [
        watchlistSymCol,
        univCol,
        indBadgeCol,
        sectorCol,
        coilCol,
        { label: "Ready", render: (r) => `<strong>${esc(r.readiness_score)}/4</strong>`, sort: n("readiness_score") },
        cmpCol,
        chgCol,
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
    renderFnoCoilingRadar();

    const nmRows = state.reentryOnly
      ? nearMisses.filter((r) => {
          const f = r.failed_rules || [];
          return f.length === 1 && f[0] === "fresh_breakout";
        })
      : nearMisses;
    renderTable(
      "nearMissTable",
      "near_misses",
      nmRows,
      [
        symCol,
        univCol,
        indBadgeCol,
        cmpCol,
        chgCol,
        coilWCol,
        { label: "Dist%", render: (r) => `${fmtNum(r.dist_to_breakout_pct)}%`, sort: n("dist_to_breakout_pct") },
        {
          label: "Failed Rules",
          render: (r) => {
            const f = r.failed_rules || [];
            if (!f.length) return "-";
            const chips = f.map((x) => `<span class="rule-chip">${esc(humanRule(x))}</span>`).join(" ");
            if (f.length === 1 && f[0] === "fresh_breakout") {
              return `${chips} <span class="tag tag-tight" title="Every rule passed except the 5-bar fresh-breakout cooldown — watch as a re-entry candidate">Re-entry</span>`;
            }
            return chips;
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
    renderBreakoutVisualGrid(breakouts, watchlist);
    renderOutcomesView();
  }

  function renderFnoCoilingRadar() {
    const host = document.getElementById("fnoCoilingRadar");
    if (!host) return;
    const res = state.summary?.results || {};
    const bySym = new Map();
    for (const tf of ["1w", "1d", "1h", "15m"]) {
      const wl = res[tf]?.watchlist || [];
      for (const r of wl) {
        if (!String(r.universe || "").includes("F&O")) continue;
        const sym = String(r.symbol || "").toUpperCase();
        if (!sym) continue;
        let entry = bySym.get(sym);
        if (!entry) {
          entry = { symbol: sym, items: [], tfs: [], tightCount: 0, maxReady: 0, minDist: 999, bestTf: tf };
          bySym.set(sym, entry);
        }
        entry.items.push({ tf, row: r });
        entry.tfs.push(tf.toUpperCase());
        if (r.is_tight_coil) entry.tightCount += 1;
        const rd = Number(r.readiness_score || 0);
        const dist = Number(r.dist_to_breakout_pct ?? 999);
        if (rd > entry.maxReady || (rd === entry.maxReady && dist < entry.minDist)) {
          entry.maxReady = rd;
          entry.minDist = dist;
          entry.bestTf = tf;
        } else if (dist < entry.minDist) {
          entry.minDist = dist;
        }
      }
    }
    const allItems = Array.from(bySym.values()).sort(
      (a, b) => ((a.minDist <= 0.5 ? 0 : 1) - (b.minDist <= 0.5 ? 0 : 1)) || (b.tightCount - a.tightCount) || (b.maxReady - a.maxReady) || (a.minDist - b.minDist) || a.symbol.localeCompare(b.symbol)
    );
    if (!allItems.length) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    const mode = state.fnoRadarMode || "tight";
    const immCount = allItems.filter((x) => Number.isFinite(x.minDist) && x.minDist <= 0.5).length;
    const tightCount = allItems.filter((x) => x.tightCount > 0).length;
    const filtered = mode === "imminent"
      ? allItems.filter((x) => Number.isFinite(x.minDist) && x.minDist <= 0.5)
      : mode === "tight"
        ? allItems.filter((x) => x.tightCount > 0)
        : allItems;
    const shown = (state.fnoRadarExpanded ? filtered : filtered.slice(0, 14));
    host.hidden = false;
    host.innerHTML = `
      <div class="fno-radar-head">
        <div class="fno-radar-title">
          <span class="fno-radar-dot" aria-hidden="true"></span>
          <strong>F&amp;O Coiling Radar (All TFs)</strong>
          <span class="hint">${filtered.length} ${mode === "imminent" ? "imminent (&le;0.5%) " : mode === "tight" ? "tight " : ""}F&amp;O stock${filtered.length === 1 ? "" : "s"} coiling across 1W / 1D / 1H / 15M</span>
        </div>
        <div class="fno-radar-actions">
          <button type="button" class="press btn-sm ${mode === "imminent" ? "is-active" : ""}" id="fnoRadarImminentBtn" title="Within 0.5% of breakout trigger">🔥 Imminent &le;0.5% (${immCount})</button>
          <button type="button" class="press btn-sm ${mode === "tight" ? "is-active" : ""}" id="fnoRadarTightBtn">Tight Only (${tightCount})</button>
          <button type="button" class="press btn-sm ${mode === "all" ? "is-active" : ""}" id="fnoRadarAllBtn">All (${allItems.length})</button>
          ${filtered.length > 14 ? `<button type="button" class="press btn-sm" id="fnoRadarMoreBtn">${state.fnoRadarExpanded ? "Show Top 14" : `Show All (${filtered.length})`}</button>` : ""}
        </div>
      </div>
      <div class="fno-radar-chips">
        ${shown.length ? shown.map((x) => {
          const isImm = Number.isFinite(x.minDist) && x.minDist <= 0.5;
          return `
          <button type="button" class="fno-radar-chip${x.tightCount > 0 ? " is-tight" : ""}${isImm ? " is-imminent" : ""}${state.selectedSymbol === x.symbol ? " is-selected" : ""}" data-radar-sym="${esc(x.symbol)}" data-radar-tf="${esc(x.bestTf)}" title="Click to inspect ${esc(x.symbol)} (${esc(x.bestTf.toUpperCase())})${isImm ? " · Imminent <=0.5%" : ""}">
            ${isImm ? '<span aria-hidden="true">🔥</span>' : ""}<strong>${esc(x.symbol)}</strong>
            <span class="radar-tfs">${esc(x.tfs.join("·"))}</span>
            <span class="radar-meta">${x.maxReady}/4 · ${Number.isFinite(x.minDist) && x.minDist < 900 ? `${x.minDist.toFixed(1)}%` : "—"}</span>
          </button>`;
        }).join("") : `<span class="hint">No ${mode === "imminent" ? "imminent (&le;0.5%)" : "tight"} F&amp;O coils right now — switch to All (${allItems.length}).</span>`}
      </div>
    `;
    host.querySelector("#fnoRadarImminentBtn")?.addEventListener("click", () => {
      state.fnoRadarMode = "imminent";
      renderFnoCoilingRadar();
    });
    host.querySelector("#fnoRadarTightBtn")?.addEventListener("click", () => {
      state.fnoRadarMode = "tight";
      renderFnoCoilingRadar();
    });
    host.querySelector("#fnoRadarAllBtn")?.addEventListener("click", () => {
      state.fnoRadarMode = "all";
      renderFnoCoilingRadar();
    });
    host.querySelector("#fnoRadarMoreBtn")?.addEventListener("click", () => {
      state.fnoRadarExpanded = !state.fnoRadarExpanded;
      renderFnoCoilingRadar();
    });
    host.querySelectorAll("[data-radar-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-radar-sym");
        const tf = btn.getAttribute("data-radar-tf") || state.tf;
        if (sym) selectSymbol(sym, tf, true);
      });
    });
  }

  function renderDailyRoutineCard() {
    const card = document.getElementById("dailyRoutineCard");
    if (!card) return;
    const istDate = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const KEY = "tightcoil-daily-routine-v1";
    let saved = { date: istDate, done: {}, collapsed: false };
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "null");
      if (raw && typeof raw === "object" && raw.date === istDate) {
        saved = { date: istDate, done: raw.done || {}, collapsed: Boolean(raw.collapsed) };
      }
    } catch (e) {}
    const steps = [
      ["mm", "1. Check MM Regime & Size Rule"],
      ["sec", "2. Review Top 7 Sectors / Clusters"],
      ["flt", "3. Filter Ready 4/4 & Multi-TF"],
      ["risk", "4. Review Open Risk & SL Proximity"],
    ];
    const doneCnt = steps.filter(([k]) => Boolean(saved.done[k])).length;

    // Optional open-trade SL/Target proximity check from localStorage
    const proxItems = [];
    try {
      const openJ = (JSON.parse(localStorage.getItem("tightcoil-journal") || "[]") || []).filter((t) => String(t?.status || "Open") !== "Closed");
      if (openJ.length) {
        const pxMap = new Map();
        (state.evaluations || []).forEach((r) => {
          const s = String(r.symbol || "").toUpperCase();
          if (s && Number(r.close) > 0 && !pxMap.has(s)) pxMap.set(s, Number(r.close));
        });
        const rsMap = state.sectorMeta && state.sectorMeta.rsMap;
        openJ.forEach((t) => {
          const sym = String(t.symbol || "").toUpperCase();
          const cmp = Number((rsMap && rsMap[sym] && rsMap[sym].close) || pxMap.get(sym) || 0);
          const stop = Number(t.stop || 0), tgt = Number(t.target || 0);
          if (!(cmp > 0)) return;
          const isShort = String(t.side || "Long") === "Short";
          if (stop > 0) {
            const dSl = isShort ? ((stop - cmp) / cmp) * 100 : ((cmp - stop) / cmp) * 100;
            if (dSl <= 1.5) proxItems.push(`${sym}: ${dSl <= 0 ? "Below SL" : `${dSl.toFixed(1)}% to SL`}`);
          }
          if (tgt > 0) {
            const dTgt = isShort ? ((cmp - tgt) / cmp) * 100 : ((tgt - cmp) / cmp) * 100;
            if (dTgt <= 2.0) proxItems.push(`${sym}: ${dTgt <= 0 ? "At Target" : `${dTgt.toFixed(1)}% to Target`}`);
          }
        });
      }
    } catch (e) {}

    card.classList.remove("hidden");
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong>Daily Routine (${esc(istDate)} IST)</strong>
          <span class="tag ${doneCnt === steps.length ? "tag-tight" : "tag-fno"}">${doneCnt}/${steps.length} done</span>
          ${proxItems.length ? `<span class="tag tag-wide">Level Watch: ${esc(proxItems.slice(0, 3).join(" · "))}</span>` : ""}
        </div>
        <button type="button" class="press btn-sm" id="dailyRoutineToggleBtn">${saved.collapsed ? "Show" : "Hide"}</button>
      </div>
      ${saved.collapsed ? "" : `
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
          ${steps.map(([k, lbl]) => `
            <label class="toggle-pill" style="font-size:12px;">
              <input type="checkbox" data-routine-step="${k}" ${saved.done[k] ? "checked" : ""}/>
              <span>${esc(lbl)}</span>
            </label>`).join("")}
        </div>`}`;

    card.querySelector("#dailyRoutineToggleBtn")?.addEventListener("click", () => {
      saved.collapsed = !saved.collapsed;
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {}
      renderDailyRoutineCard();
    });
    card.querySelectorAll("[data-routine-step]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const k = cb.getAttribute("data-routine-step");
        if (k) saved.done[k] = Boolean(cb.checked);
        try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {}
        renderDailyRoutineCard();
      });
    });
  }

  function renderBreakoutVisualGrid(breakouts, watchlist) {
    const gridEl = document.getElementById("breakoutVisualGrid");
    const tblWrap = document.getElementById("breakoutTableWrap");
    const mobWrap = document.getElementById("breakoutMobileCards");
    if (!gridEl) return;
    if (!state.visualGrid) {
      gridEl.classList.add("hidden");
      if (tblWrap) tblWrap.classList.remove("hidden");
      if (mobWrap) mobWrap.classList.remove("hidden");
      return;
    }
    gridEl.classList.remove("hidden");
    if (tblWrap) tblWrap.classList.add("hidden");
    if (mobWrap) mobWrap.classList.add("hidden");

    const cards = (breakouts && breakouts.length ? breakouts : (watchlist || [])).slice(0, 4);
    if (!cards.length) {
      gridEl.innerHTML = '<div class="empty-state-box" style="grid-column:1/-1;">No setups match the current filters for 2&times;2 Grid view.</div>';
      return;
    }

    const drawMiniSvg = (candles, boPx, slPx) => {
      if (!Array.isArray(candles) || candles.length < 3) {
        return '<svg class="vg-svg" viewBox="0 0 220 92"><text x="110" y="50" text-anchor="middle" fill="currentColor" font-size="11" opacity="0.55">Loading chart...</text></svg>';
      }
      const slice = candles.slice(-30);
      const highs = slice.map((c) => Number(c.high ?? c.close)).filter(Number.isFinite);
      const lows = slice.map((c) => Number(c.low ?? c.close)).filter(Number.isFinite);
      if (Number.isFinite(boPx) && boPx > 0) highs.push(boPx);
      if (Number.isFinite(slPx) && slPx > 0) lows.push(slPx);
      const maxP = Math.max(...highs);
      const minP = Math.min(...lows);
      const span = Math.max(maxP - minP, 1e-6);
      const W = 220, H = 92, pad = 6;
      const yOf = (p) => pad + ((maxP - p) / span) * (H - pad * 2);
      const step = (W - pad * 2) / Math.max(slice.length, 1);
      const cw = Math.max(2, Math.min(5, step * 0.6));
      const bars = slice.map((c, i) => {
        const x = pad + i * step + step * 0.5;
        const o = Number(c.open ?? c.close), cl = Number(c.close);
        const hi = Number(c.high ?? Math.max(o, cl)), lo = Number(c.low ?? Math.min(o, cl));
        const col = cl >= o ? "#22c55e" : "#ef4444";
        const topY = yOf(Math.max(o, cl)), botY = Math.max(topY + 1, yOf(Math.min(o, cl)));
        return `<line x1="${x.toFixed(1)}" y1="${yOf(hi).toFixed(1)}" x2="${x.toFixed(1)}" y2="${yOf(lo).toFixed(1)}" stroke="${col}" stroke-width="1"/><rect x="${(x - cw / 2).toFixed(1)}" y="${topY.toFixed(1)}" width="${cw.toFixed(1)}" height="${(botY - topY).toFixed(1)}" fill="${col}"/>`;
      }).join("");
      const boLine = Number.isFinite(boPx) && boPx > 0 ? `<line x1="${pad}" y1="${yOf(boPx).toFixed(1)}" x2="${W - pad}" y2="${yOf(boPx).toFixed(1)}" stroke="#22c55e" stroke-dasharray="3 2" stroke-width="1"/>` : "";
      const slLine = Number.isFinite(slPx) && slPx > 0 ? `<line x1="${pad}" y1="${yOf(slPx).toFixed(1)}" x2="${W - pad}" y2="${yOf(slPx).toFixed(1)}" stroke="#ef4444" stroke-dasharray="3 2" stroke-width="1"/>` : "";
      return `<svg class="vg-svg" viewBox="0 0 ${W} ${H}">${boLine}${slLine}${bars}</svg>`;
    };

    const tfKey = String(state.tf || "1d").toLowerCase();
    gridEl.innerHTML = cards.map((r) => {
      const sym = String(r.symbol || "").toUpperCase();
      const cached = state.chartDataCache.get(sym);
      const rawTf = cached && cached.timeframes ? (cached.timeframes[tfKey] || cached.timeframes[state.tf]) : null;
      const tfData = unpackChartTf(rawTf);
      const candles = tfData && tfData.candles ? tfData.candles : null;
      const chg = Number(r.pct_change);
      const chgTxt = Number.isFinite(chg) ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "-";
      const chgCls = Number.isFinite(chg) && chg >= 0 ? "pos" : "neg";
      return `
        <button type="button" class="vg-card" data-vg-sym="${esc(sym)}">
          <div class="vg-head">
            <span><strong>${esc(sym)}</strong> <span class="tag tag-fno">${esc(tfKey.toUpperCase())}</span> ${coilBadge(r)}</span>
            <span class="mono-num"><strong>&#8377;${fmtNum(r.close)}</strong> <span class="${chgCls}">${esc(chgTxt)}</span></span>
          </div>
          ${drawMiniSvg(candles, Number(r.breakout_level), Number(r.stop ?? r.coil_low))}
          <div class="vg-foot">
            <span>BO ${fmtNum(r.breakout_level)} &middot; SL ${fmtNum(r.stop ?? r.coil_low)}</span>
            <span>Ready ${esc(r.readiness_score ?? 0)}/4</span>
          </div>
        </button>`;
    }).join("");

    gridEl.querySelectorAll("[data-vg-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-vg-sym");
        if (sym) selectSymbol(sym, state.tf, true);
      });
    });

    const missing = cards.map((r) => String(r.symbol || "").toUpperCase()).filter((sym) => !state.chartDataCache.has(sym) && !state.chartFetchPromises.has(sym));
    if (missing.length) {
      Promise.all(missing.map((sym) => {
        const p = fetch(`data/charts/${encodeURIComponent(sym)}.json`, { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .then((payload) => {
            if (payload) state.chartDataCache.set(sym, payload);
          })
          .catch(() => {})
          .finally(() => {
            state.chartFetchPromises.delete(sym);
          });
        state.chartFetchPromises.set(sym, p);
        return p;
      })).then(() => {
        if (state.visualGrid) renderBreakoutVisualGrid(breakouts, watchlist);
      });
    }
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
      if (v === "false") return '<span class="tag tag-forming">Forming (Unconfirmed)</span>';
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

  function renderAltSignalsView() {
    const host = document.getElementById("altSignalsView");
    if (!host) return;
    const data = state.altSignals;
    if (!data) {
      host.innerHTML = '<section class="sec-block"><div class="empty-state-box">Loading companion momentum signals...</div></section>';
      return;
    }
    const allRows = Array.isArray(data.signals) ? data.signals : [];
    const univRows = allRows.filter((r) => universeMatch(r.universe, state.univ));
    const counts = {
      pocket_pivot: 0,
      ema_pullback: 0,
      high_tight_flag: 0,
      gap_hold: 0,
      high_rs_pullback: 0,
    };
    univRows.forEach((r) => {
      if (r.signal_type && Object.prototype.hasOwnProperty.call(counts, r.signal_type)) {
        counts[r.signal_type] += 1;
      }
    });
    const meta = data.meta || {};
    const tabEl = document.getElementById("tabCountAltSignals");
    if (tabEl) tabEl.textContent = String(univRows.length);

    const activeType = state.altSignalType || "ALL";
    const q = String(state.search || "").trim().toUpperCase();
    const filtered = univRows.filter((r) => {
      if (activeType !== "ALL" && r.signal_type !== activeType) return false;
      if (q && !String(r.symbol || "").toUpperCase().includes(q) && !String(r.sector || "").toUpperCase().includes(q)) return false;
      return true;
    });

    const tabs = [
      ["ALL", "All Signals", univRows.length],
      ["pocket_pivot", "Pocket Pivot", counts.pocket_pivot || 0],
      ["ema_pullback", "10/21 EMA Pullback", counts.ema_pullback || 0],
      ["high_tight_flag", "High Tight Flag", counts.high_tight_flag || 0],
      ["gap_hold", "Gap & Go Hold", counts.gap_hold || 0],
      ["high_rs_pullback", "High-RS Re-Entry", counts.high_rs_pullback || 0],
    ];
    const activeDesc = activeType === "ALL"
      ? "Companion swing & momentum signals computed on daily OHLCV bars (separate from Tight-Coil rules)."
      : ((meta[activeType] && meta[activeType].desc) || "");

    host.innerHTML = `
      <section class="sec-block">
        <header class="sec-head">
          <div class="sec-title-col">
            <p class="sec-eyebrow"><span class="idx-chip bg-cyan">OTHER</span>Companion Swing Signals</p>
            <h2>Other Momentum Setups</h2>
            <p class="sec-sub">${esc(activeDesc)}${data.generated_at_ist ? ` &middot; Generated ${esc(data.generated_at_ist)}` : ""}</p>
          </div>
          <span class="sec-rule" aria-hidden="true"></span>
          <div class="sec-meta-right">
            <div class="sec-big-count">
              <span class="mono-num">${filtered.length}</span>
              <span class="label-mono">setups</span>
            </div>
          </div>
        </header>

        <div class="seg-group" style="margin-bottom:12px;" role="tablist" aria-label="Companion signal types">
          ${tabs.map(([k, lbl, cnt]) => `<button type="button" class="press seg-btn${activeType === k ? " active" : ""}" data-alt-sig="${k}">${esc(lbl)} (${cnt})</button>`).join("")}
        </div>

        <div class="card-frame">
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Symbol</th><th>Signal</th><th>Sector</th><th class="r">CMP</th><th class="r">Chg%</th><th class="r">Stop</th><th class="r">2R Target</th><th class="r">Risk%</th><th class="r">RVol</th><th class="r">RS</th><th>Notes</th></tr></thead>
              <tbody>
                ${filtered.length ? filtered.slice(0, 120).map((r) => {
                  const sym = esc(r.symbol);
                  const chg = Number(r.pct_change);
                  const chgCls = Number.isFinite(chg) ? (chg >= 0 ? "pos" : "neg") : "";
                  return `
                    <tr class="row-clickable" data-alt-sym="${sym}" tabindex="0">
                      <td><strong>${sym}</strong></td>
                      <td><span class="tag tag-fno">${esc(r.signal_label)}</span></td>
                      <td>${esc(r.sector || "-")}</td>
                      <td class="r num">${fmtNum(r.close)}</td>
                      <td class="r num ${chgCls}">${Number.isFinite(chg) ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "-"}</td>
                      <td class="r num">${fmtNum(r.stop)}</td>
                      <td class="r num">${fmtNum(r.target_2r)}</td>
                      <td class="r num">${fmtNum(r.risk_pct)}%</td>
                      <td class="r num">${fmtNum(r.rvol_ratio)}x</td>
                      <td class="r num"><strong>${r.rs != null ? esc(r.rs) : "-"}</strong></td>
                      <td class="hint">${esc(r.reason || "-")}</td>
                    </tr>`;
                }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No companion signals match this filter.</div></td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </section>`;

    host.querySelectorAll("[data-alt-sig]").forEach((b) => {
      b.addEventListener("click", () => {
        state.altSignalType = b.getAttribute("data-alt-sig") || "ALL";
        renderAltSignalsView();
      });
    });
    host.querySelectorAll("[data-alt-sym]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const sym = tr.getAttribute("data-alt-sym");
        if (sym) selectSymbol(sym, "1d", true);
      });
    });
  }

  async function ensureAltSignalsLoadedAndRender() {
    if (!state.altSignals) {
      renderAltSignalsView();
      try {
        const res = await fetch(`data/companion_signals.json?t=${Date.now()}`, { cache: "no-store" });
        if (res.ok) {
          state.altSignals = await res.json();
          const tabEl = document.getElementById("tabCountAltSignals");
          if (tabEl && Array.isArray(state.altSignals?.signals)) {
            const cnt = state.altSignals.signals.filter((r) => universeMatch(r.universe, state.univ)).length;
            tabEl.textContent = String(cnt);
          }
        }
      } catch (e) {}
    }
    if (state.activeView === "alt_signals") renderAltSignalsView();
  }

  async function renderOfflineBacktest() {
    const host = document.getElementById("offlineBacktestPanel");
    if (!host) return;
    try {
      const r = await fetch("data/backtest_summary.json", { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const cfg = d.config || {};
      const trades = d.recent_trades || [];
      const lims = d.limitations || [];
      host.innerHTML = `
        <div class="card-frame" style="padding:14px 16px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px;">
            <h3 style="margin:0;font-size:16px;font-weight:900;">Offline Backtest &mdash; 1D Tight-Coil Breakouts</h3>
            <span class="hint" style="font-family:var(--mono);font-size:11px;">Generated ${esc(d.generated_at_ist || "—")} &middot; ${esc(d.symbols_tested || 0)} symbols (offline only)</span>
          </div>
          <p class="hint" style="margin:4px 0 10px;font-size:12px;">
            Next-bar open entry, stop before target tie-breaker, ${esc(cfg.slippage_bps ?? 10)} bps slippage/side, ${esc(cfg.round_trip_cost_pct ?? 0.25)}% round-trip cost, ${esc(cfg.target_r ?? 2)}R target, ${esc(cfg.max_hold_bars ?? 20)}-bar max hold.
          </p>
          <div class="bento-grid" style="margin-bottom:12px;">
            <div class="bento-cell"><div class="bento-label">Trades</div><div class="bento-val">${esc(d.trades_count ?? 0)}</div><div class="bento-sub">${esc(d.wins ?? 0)}W / ${esc(d.losses ?? 0)}L</div></div>
            <div class="bento-cell"><div class="bento-label">Win Rate</div><div class="bento-val">${d.win_rate_pct != null ? `${d.win_rate_pct}%` : "N/A"}</div><div class="bento-sub">Profit factor: ${esc(d.profit_factor ?? "N/A")}</div></div>
            <div class="bento-cell"><div class="bento-label">Avg / Med R</div><div class="bento-val">${d.avg_r != null ? `${d.avg_r > 0 ? "+" : ""}${d.avg_r}R` : "N/A"}</div><div class="bento-sub">Median: ${d.median_r != null ? `${d.median_r > 0 ? "+" : ""}${d.median_r}R` : "N/A"}</div></div>
            <div class="bento-cell"><div class="bento-label">Max Drawdown</div><div class="bento-val neg">${d.max_drawdown_pct != null ? `${d.max_drawdown_pct}%` : "N/A"}</div><div class="bento-sub">Total ret: ${d.total_return_pct != null ? `${d.total_return_pct > 0 ? "+" : ""}${d.total_return_pct}%` : "N/A"}</div></div>
          </div>
          ${trades.length ? `
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Symbol</th><th>Signal</th><th>Entry</th><th>Exit</th><th class="r">R</th><th class="r">Ret%</th><th>Outcome</th></tr></thead>
                <tbody>
                  ${trades.slice(0, 12).map((t) => `
                    <tr>
                      <td><strong>${esc(t.symbol)}</strong></td>
                      <td class="mono">${esc(t.signal_date)}</td>
                      <td class="mono">${esc(t.entry_date)}</td>
                      <td class="mono">${esc(t.exit_date)}</td>
                      <td class="r mono ${t.r_mult >= 0 ? "pos" : "neg"}">${t.r_mult > 0 ? "+" : ""}${t.r_mult}R</td>
                      <td class="r mono ${t.ret_pct >= 0 ? "pos" : "neg"}">${t.ret_pct > 0 ? "+" : ""}${t.ret_pct}%</td>
                      <td>${esc(t.outcome)}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>` : ""}
          <ul class="hint" style="margin:10px 0 0;padding-left:18px;font-size:11.5px;line-height:1.45;">
            ${lims.map((x) => `<li>${esc(x)}</li>`).join("")}
          </ul>
        </div>`;
    } catch (e) {
      host.innerHTML = `<div class="card-frame hint" style="padding:12px;">Offline backtest summary not generated yet. Run <code>python backtest_tightcoil.py</code> locally.</div>`;
    }
  }

  async function renderIpoListPerformance() {
    const host = document.getElementById("ipoListPerfPanel");
    if (!host) return;
    try {
      const r = await fetch("data/ipo_lists_perf.json", { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const fmtVal = (v, suffix = "%", sign = true) => {
        if (v == null || !Number.isFinite(Number(v))) return '<span class="hint">Pending</span>';
        const n = Number(v);
        const cls = n > 0 ? "pos" : n < 0 ? "neg" : "";
        return `<span class="${cls}">${sign && n > 0 ? "+" : ""}${n.toFixed(suffix === "%" ? 2 : 1)}${suffix}</span>`;
      };
      const rows = [
        ["ready", "● Ready"],
        ["watch", "◆ Watch"],
        ["avoid", "▼ Avoid"],
      ].map(([k, lbl]) => {
        const s5 = ((d.summary || {})[k] || {})["5d"] || {};
        const s10 = ((d.summary || {})[k] || {})["10d"] || {};
        return `
          <tr>
            <td><strong>${lbl}</strong></td>
            <td class="r num">${s5.total ?? 0} (${s5.pending ?? 0} pend)</td>
            <td class="r num">${s5.completed ? fmtVal(s5.positive_pct, "%", false) : '<span class="hint">Pending</span>'}</td>
            <td class="r num">${s5.completed ? fmtVal(s5.avg_pct) : '<span class="hint">Pending</span>'}</td>
            <td class="r num">${s5.completed ? fmtVal(s5.median_pct) : '<span class="hint">Pending</span>'}</td>
            <td class="r num">${s10.completed ? fmtVal(s10.positive_pct, "%", false) : '<span class="hint">Pending</span>'}</td>
            <td class="r num">${s10.completed ? fmtVal(s10.avg_pct) : '<span class="hint">Pending</span>'}</td>
            <td class="r num">${s10.completed ? fmtVal(s10.median_pct) : '<span class="hint">Pending</span>'}</td>
          </tr>`;
      }).join("");
      host.innerHTML = `
        <div class="card-frame" style="padding:14px 16px;margin:14px 0;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:6px 12px;margin-bottom:8px;">
            <div>
              <h3 style="margin:0;font-size:15px;">IPO List Performance (5 &amp; 10 Sessions)</h3>
              <p class="hint" style="margin:3px 0 0;font-size:12px;">${esc(d.note || "")}</p>
            </div>
            <span class="hint mono-num" style="font-size:11px;">${d.history_days || 0} day(s) &middot; Updated ${esc(d.updated_at_ist || "N/A")}</span>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>List</th>
                  <th class="r">Entries</th>
                  <th class="r">5D % Pos</th>
                  <th class="r">5D Avg</th>
                  <th class="r">5D Med</th>
                  <th class="r">10D % Pos</th>
                  <th class="r">10D Avg</th>
                  <th class="r">10D Med</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="hint" style="margin-top:8px;font-size:11px;">Education only, not investment advice, not SEBI-registered.</div>
        </div>`;
    } catch (e) {
      host.innerHTML = `<div class="card-frame hint" style="padding:12px 14px;margin:14px 0;font-size:12px;">Could not load IPO List Performance (${esc(e.message)}).</div>`;
    }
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
    if (window.TightCoilSector && typeof window.TightCoilSector.renderTrackRecordOverview === "function") {
      window.TightCoilSector.renderTrackRecordOverview(document.getElementById("outcomesOverallSummary"), out);
    }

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
      if (state.leadingOnly && !isTop7SectorRow(t)) return false;
      if (state.sectorFilter !== "ALL" && getBroadSectorForRow(t) !== state.sectorFilter) return false;
      if (state.industryFilter !== "ALL") {
        const info = getIndustryInfoForSymbol(t.symbol, t.sector);
        if (!matchIndustryName((info && info.industry) || "", state.industryFilter)) return false;
      }
      if (q && !String(t.symbol).toUpperCase().includes(q)) return false;
      return true;
    });
    const tabOutEl = document.getElementById("tabCountOutcomes");
    if (tabOutEl) tabOutEl.textContent = String(trades.length);

    const sumHost = document.getElementById("trackRecordSectorSummary");
    if (window.TightCoilSector && typeof window.TightCoilSector.renderTrackRecordSummary === "function") {
      window.TightCoilSector.renderTrackRecordSummary(sumHost, trades, state.sectorMeta);
    }

    const getTradeRankInfo = (r) => {
      if (window.TightCoilSector && typeof window.TightCoilSector.getRankAtSignal === "function") {
        return window.TightCoilSector.getRankAtSignal(r, state.sectorMeta);
      }
      const asof = (state.sectorMeta.sectors && state.sectorMeta.sectors.asof) || "";
      const dt = String(r.date || "").slice(0, 10);
      if (!asof || !dt || dt < asof) return { rank: null, predates: true };
      const info = getIndustryInfoForSymbol(r.symbol, r.sector);
      return { rank: info && info.rank ? Number(info.rank) : null, predates: false };
    };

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
        {
          label: "Sector",
          render: (r) => {
            const b = getBroadSectorForRow(r);
            return b && b !== "Other" ? `<span class="sector-txt">${esc(b)}</span>` : '<span class="muted-dash">&mdash;</span>';
          },
          sort: (r) => getBroadSectorForRow(r),
        },
        {
          label: "Industry",
          cls: "col-ind-badge",
          render: (r) => rowIndustryBadgeHtml(r) || '<span class="muted-dash">&mdash;</span>',
          sort: (r) => {
            const info = getIndustryInfoForSymbol(r.symbol, r.sector);
            return (info && info.industry) || "";
          },
        },
        {
          label: "Industry rank at signal",
          render: (r) => {
            const rk = getTradeRankInfo(r);
            if (rk.predates || rk.rank == null) return '<span class="muted-dash" title="Signal predates available sector rank snapshot">&mdash;</span>';
            return `<span class="mono-num${rk.inTop7 ? " pos" : ""}">#${esc(rk.rank)}</span>`;
          },
          sort: (r) => {
            const rk = getTradeRankInfo(r);
            return rk.predates || rk.rank == null ? 9999 : rk.rank;
          },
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
    const deduped = dedupeSignals(raw);
    const q = state.search.trim().toUpperCase();
    const rows = deduped.filter((r) => {
      if (state.leadingOnly && !isTop7SectorRow(r)) return false;
      if (state.starredOnly && !state.starred.has(String(r.symbol).toUpperCase())) return false;
      if (state.sectorFilter !== "ALL" && getBroadSectorForRow(r) !== state.sectorFilter) return false;
      if (state.industryFilter !== "ALL") {
        const info = getIndustryInfoForSymbol(r.symbol, r.sector);
        if (!matchIndustryName((info && info.industry) || "", state.industryFilter)) return false;
      }
      if (q && !String(r.symbol).toUpperCase().includes(q)) return false;
      return true;
    });
    state.renderedRows.signals = rows;
    const countEl = document.getElementById("signalsCount");
    countEl.textContent = String(rows.length);
    const tabSigEl = document.getElementById("tabCountSignals");
    if (tabSigEl) tabSigEl.textContent = String(rows.length);
    const removed = raw.length - deduped.length;
    countEl.title = removed > 0 ? `${removed} duplicate rows hidden` : "";

    const table = document.getElementById("signalsTable");
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="empty-row"><div class="empty-state-box"><strong>No historical triggered signals match your filters</strong><div>Confirmed breakout logs from signals_log.csv appear here automatically.</div></div></td></tr></tbody>';
      renderMobileCards("signalsMobileCards", "signals", [], "No matching triggered signals", "Try relaxing search or sector filters.");
      return;
    }
    const keySet = new Set();
    rows.forEach((r) => Object.keys(r || {}).forEach((k) => keySet.add(k)));
    const headers = Array.from(keySet).slice(0, 8);
    const symIdx = headers.indexOf("symbol");
    const headCells = headers.map((h) => `<th>${esc(SIGNAL_LABELS[h] || h)}</th>`);
    const indHead = `<th class="col-ind-badge">Industry</th>`;
    if (symIdx >= 0) headCells.splice(symIdx + 1, 0, indHead);
    else headCells.push(indHead);
    const thead = `<thead><tr>${headCells.join("")}</tr></thead>`;
    const tbody = rows
      .map((r) => {
        const cells = headers.map((h) => `<td>${fmtSignalCell(h, r[h])}</td>`);
        const indCell = `<td class="col-ind-badge">${rowIndustryBadgeHtml(r) || '<span class="muted-dash">&mdash;</span>'}</td>`;
        if (symIdx >= 0) cells.splice(symIdx + 1, 0, indCell);
        else cells.push(indCell);
        return `<tr data-symbol="${esc(r.symbol || "")}" data-tf="${esc(String(r.timeframe || state.tf).toLowerCase())}" tabindex="0">${cells.join("")}</tr>`;
      })
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
    wireSectorJumpButtons(table);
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

  // ---- CSV & Copy Export (delegates lazily to docs/exports.js) ----
  function getExportColsForKey(key, rows) {
    const sigKeys = new Set();
    if (key === "signals") rows.forEach((r) => Object.keys(r || {}).forEach((k) => sigKeys.add(k)));
    return key === "signals"
      ? Array.from(sigKeys)
      : key === "forward"
      ? ["symbol", "timeframe", "date", "price", "gain_7d_pct", "peak_7d_pct", "dd_7d_pct", "sl", "target", "risk_pct", "days_tracked", "hit_day", "outcome"]
      : ["symbol", "universe", "sector", "timeframe", "status_label", "close", "pct_change", "breakout_level", "stop", "target_2r", "target_3r", "risk_pct", "rsi14", "rs_nifty_pct", "dist_to_breakout_pct", "coil_width_pct", "coil_dry_vol", "rvol_ratio", "readiness_score", "confluence", "setup"];
  }

  async function exportTableCsv(key) {
    const rows = state.renderedRows[key] || [];
    if (!rows.length) {
      announce(`No ${key} rows to export`);
      return;
    }
    await ensureExportsScript();
    const cols = getExportColsForKey(key, rows);
    window.TightCoilExports?.downloadCsv(cols, rows, `tightcoil-${key}-${state.tf}`);
    announce(`Downloaded ${rows.length} ${key} rows as CSV`);
  }

  async function copyTableSymbols(key, btnEl) {
    const rows = state.renderedRows[key] || [];
    const syms = rows.map((r) => r.symbol).filter(Boolean);
    if (!syms.length) {
      announce("No symbols to copy");
      return;
    }
    await ensureExportsScript();
    const ok = await window.TightCoilExports?.copySymbols(syms, btnEl);
    announce(ok ? `Copied ${syms.length} symbols` : "Could not access clipboard");
  }

  async function copyTableTradingView(key, btnEl) {
    const rows = state.renderedRows[key] || [];
    const syms = rows.map((r) => r.symbol).filter(Boolean);
    if (!syms.length) {
      announce("No symbols to copy");
      return;
    }
    await ensureExportsScript();
    const ok = await window.TightCoilExports?.copyForTradingView(syms, btnEl);
    announce(ok ? `Copied ${syms.length} TradingView symbols` : "Could not access clipboard");
  }

  async function downloadTableTvTxt(key) {
    const rows = state.renderedRows[key] || [];
    if (!rows.length) {
      announce(`No ${key} rows to export`);
      return;
    }
    await ensureExportsScript();
    const grpMap = new Map();
    rows.forEach((r) => {
      const info = getIndustryInfoForSymbol(r.symbol, r.sector);
      const ind = (info && info.industry) || getBroadSectorForRow(r) || "Other";
      if (!grpMap.has(ind)) grpMap.set(ind, []);
      grpMap.get(ind).push(r.symbol);
    });
    const groups = Array.from(grpMap.entries()).map(([industry, symbols]) => ({ industry, symbols }));
    window.TightCoilExports?.downloadTradingViewTxt(groups, `tightcoil-${key}-${state.tf}`);
    announce(`Downloaded TradingView .txt for ${key}`);
  }

  // ---- Chart & Mobile Full-Screen Panel ----
  function destroyChart() {
    document.querySelectorAll(".kline-hud-bar").forEach((el) => el.remove());
    if (window.TightCoilKLine && typeof window.TightCoilKLine.destroy === "function") {
      try { window.TightCoilKLine.destroy(); } catch (e) {}
    }
    syncDrawToolUI(null);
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
    if (window.TightCoilKLine && window.TightCoilKLine.isActive && window.TightCoilKLine.isActive()) {
      window.TightCoilKLine.resize();
      return;
    }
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
    state.inspectorViewed = true;
    sec.classList.remove("hidden");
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
    const isScanFam = state.activeView === "scanner" || state.activeView === "signals" || state.activeView === "outcomes" || state.activeView === "alt_signals";
    if (!isScanFam) sec.classList.add("hidden");
    document.getElementById("chartDrawerBackdrop")?.classList.add("hidden");
    document.body.style.overflow = "";
    destroyChart();
    const chartBox = document.getElementById("tvChart");
    if (chartBox && state.chartEngine === "kline" && state.selectedSymbol) {
      chartBox.innerHTML = `<div class="empty-state-box kline-lazy-prompt"><strong>Chart closed</strong><div>Click any row above or open this chart again to load KLineChart.</div><div style="margin-top:8px;"><button type="button" class="press btn-sm" id="klineReloadClosedBtn">Load ${esc(state.selectedSymbol)}</button></div></div>`;
      chartBox.querySelector("#klineReloadClosedBtn")?.addEventListener("click", () => {
        state.inspectorViewed = true;
        openChartDrawer();
        const cached = state.chartDataCache.get(state.selectedSymbol);
        if (cached) renderChart(cached);
        else selectSymbol(state.selectedSymbol, state.chartTf, true);
      });
    }
    if (!fromPopstate && history.state && history.state.chartDrawer) {
      state._closingChartDrawer = true;
      history.back();
    }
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
        chartSubtitle.textContent = `Couldn't load ${fallbackSym} chart (${errMessage})`;
        if (container) {
          container.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>Couldn't load ${esc(fallbackSym)} chart</strong><div>${esc(errMessage)}</div><div style="margin-top:8px;"><button type="button" class="press btn-sm" id="retryChartBtn">Retry</button></div></div>`;
          container.querySelector("#retryChartBtn")?.addEventListener("click", () => selectSymbol(symbol, state.chartTf, false, true));
        }
        renderMetricsAndChecklist(null, null);
        return;
      }
      const isStarred = state.starred.has(fallbackSym);
      chartSubtitle.textContent = `Sectors overview · ${rsRow ? rsRow.name : "Daily RS Universe"}`;
      const chgBadge = rsRow && rsRow.chg_pct != null ? fmtPct(rsRow.chg_pct) : "-";
      const setupTags = [
        dailyHit ? `<span class="tag tag-confirmed">Daily Setup (${esc(dailyHit.sector)})</span>` : "",
        weeklyHit ? `<span class="tag tag-forming">Weekly Setup (${esc(weeklyHit.sector)})</span>` : "",
      ].filter(Boolean).join(" ") || '<span class="muted-dash">No Sectors swing setup tag</span>';

      if (container) {
        container.innerHTML = `
          <div class="sd-chart-fallback">
            <div class="sd-fb-head">
              <div>
                <div class="eyebrow">SECTORS SYMBOL OVERVIEW</div>
                <h3 class="sd-fb-title">${esc(fallbackSym)} &mdash; ${esc((rsRow && rsRow.name) || "NSE Equity")}</h3>
                <p class="hint">Intraday chart bars are generated for F&amp;O &amp; Young IPO scanner symbols (~600); Sectors breadth metrics are shown below.</p>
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

  function fetchChartJson(symbol, forceReload) {
    if (!forceReload && state.chartDataCache.has(symbol)) {
      return Promise.resolve(state.chartDataCache.get(symbol));
    }
    if (!forceReload && state.chartFetchPromises.has(symbol)) {
      return state.chartFetchPromises.get(symbol);
    }
    const p = fetch(`data/charts/${safeFilename(symbol)}.json`, { cache: "no-store" })
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json();
      })
      .then((payload) => {
        state.chartDataCache.set(symbol, payload);
        state.chartFetchPromises.delete(symbol);
        return payload;
      })
      .catch((err) => {
        state.chartFetchPromises.delete(symbol);
        throw err;
      });
    state.chartFetchPromises.set(symbol, p);
    return p;
  }

  function unpackChartTf(tfData) {
    if (!tfData) return null;
    if (Array.isArray(tfData.candles)) return tfData;
    if (tfData._unpacked) return tfData._unpacked;
    if (!Array.isArray(tfData.bars)) return tfData;
    const candles = [];
    const ema9 = [];
    const ema21 = [];
    const ema50 = [];
    const ema200 = [];
    const rsi14 = [];
    for (const row of tfData.bars) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const t = row[0];
      candles.push({ time: t, open: row[1], high: row[2], low: row[3], close: row[4], volume: row[5] ?? 0 });
      if (row[6] != null) ema9.push({ time: t, value: row[6] });
      if (row[7] != null) ema21.push({ time: t, value: row[7] });
      if (row[8] != null) ema50.push({ time: t, value: row[8] });
      if (row[9] != null) ema200.push({ time: t, value: row[9] });
      if (row[10] != null) rsi14.push({ time: t, value: row[10] });
    }
    const unpacked = { ...tfData, candles, ema9, ema21, ema50, ema200, rsi14 };
    tfData._unpacked = unpacked;
    return unpacked;
  }

  function computeEmaSeries(pts, period) {
    if (!pts.length) return [];
    const k = 2 / (period + 1);
    let ema = null;
    const out = [];
    for (let i = 0; i < pts.length; i += 1) {
      const c = pts[i].close;
      if (ema === null) {
        if (i + 1 < period) continue;
        let sum = 0;
        for (let j = i - period + 1; j <= i; j += 1) sum += pts[j].close;
        ema = sum / period;
      } else {
        ema = c * k + ema * (1 - k);
      }
      out.push({ time: pts[i].time, value: Math.round(ema * 100) / 100 });
    }
    return out;
  }

  function computeRsiSeries(pts, period) {
    if (pts.length <= period) return [];
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i += 1) {
      const diff = pts[i].close - pts[i - 1].close;
      if (diff >= 0) avgGain += diff;
      else avgLoss -= diff;
    }
    avgGain /= period;
    avgLoss /= period;
    const out = [];
    for (let i = period; i < pts.length; i += 1) {
      if (i > period) {
        const diff = pts[i].close - pts[i - 1].close;
        const g = diff > 0 ? diff : 0;
        const l = diff < 0 ? -diff : 0;
        avgGain = (avgGain * (period - 1) + g) / period;
        avgLoss = (avgLoss * (period - 1) + l) / period;
      }
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + rs);
      out.push({ time: pts[i].time, value: Math.round(rsi * 10) / 10 });
    }
    return out;
  }

  function resampleDailyToWeeklyPts(dailyPts) {
    if (!dailyPts || dailyPts.length < 2) return [];
    const byWeek = new Map();
    for (const p of dailyPts) {
      const d = new Date(`${p.time}T00:00:00Z`);
      if (Number.isNaN(d.getTime())) continue;
      // Compute Monday of ISO week as bucket key
      const day = (d.getUTCDay() + 6) % 7;
      const mon = new Date(d.getTime() - day * 86400000);
      const key = mon.toISOString().slice(0, 10);
      byWeek.set(key, p); // last trading day in that week wins
    }
    const out = [];
    for (const p of byWeek.values()) {
      const prevC = out.length ? out[out.length - 1].close : p.close;
      out.push({
        time: p.time,
        open: prevC,
        high: Math.max(prevC, p.close),
        low: Math.min(prevC, p.close),
        close: p.close,
        volume: 0,
      });
    }
    return out;
  }

  async function tryBuildChartFromCloses(symbol) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym) return null;
    const closesData = await fetchSectorJson("closes").catch(() => null);
    if (!closesData || !Array.isArray(closesData.symbols) || !Array.isArray(closesData.dates)) return null;
    const idx = closesData.symbols.indexOf(sym);
    if (idx < 0 || !Array.isArray(closesData.closes && closesData.closes[idx])) return null;
    const scale = Number(closesData.scale) || 100;
    const raw = closesData.closes[idx];
    const dates = closesData.dates;
    const pts = [];
    for (let i = 0; i < dates.length && i < raw.length; i += 1) {
      const v = raw[i];
      if (v === null || v === undefined || Number(v) <= 0) continue;
      const c = Math.round((Number(v) / scale) * 100) / 100;
      const prevC = pts.length ? pts[pts.length - 1].close : c;
      pts.push({
        time: dates[i],
        open: prevC,
        high: Math.max(prevC, c),
        low: Math.min(prevC, c),
        close: c,
        volume: 0,
      });
    }
    if (pts.length < 2) return null;

    const rsData = await fetchSectorJson("rs").catch(() => null);
    const rsRow = (rsData && rsData.stocks && rsData.stocks[sym]) || null;
    const secInfo = getSectorInfoForSymbol(sym);
    const curClose = pts[pts.length - 1].close;
    const prevClose = pts[pts.length - 2].close;
    const pctChg = prevClose > 0 ? Math.round(((curClose - prevClose) / prevClose) * 10000) / 100 : null;
    let hi52 = curClose;
    for (const p of pts) if (p.close > hi52) hi52 = p.close;
    const from52 = hi52 > 0 ? Math.round(((curClose - hi52) / hi52) * 1000) / 10 : null;

    const wkPts = resampleDailyToWeeklyPts(pts);
    const tfs = {
      "1d": {
        close_only: true,
        candles: pts,
        ema9: computeEmaSeries(pts, 9),
        ema21: computeEmaSeries(pts, 21),
        ema50: computeEmaSeries(pts, 50),
        ema200: computeEmaSeries(pts, 200),
        rsi14: computeRsiSeries(pts, 14),
        eval: null,
      },
    };
    if (wkPts.length >= 2) {
      tfs["1w"] = {
        close_only: true,
        candles: wkPts,
        ema9: computeEmaSeries(wkPts, 9),
        ema21: computeEmaSeries(wkPts, 21),
        ema50: computeEmaSeries(wkPts, 50),
        ema200: computeEmaSeries(wkPts, 200),
        rsi14: computeRsiSeries(wkPts, 14),
        eval: null,
      };
    }

    const payload = {
      symbol: sym,
      universe: "NSE",
      generated_at_ist: closesData.asof || "-",
      close_only: true,
      _rsRow: rsRow,
      _secInfo: secInfo,
      _pctChg: pctChg,
      _from52: rsRow && rsRow.from_52w_pct != null ? rsRow.from_52w_pct : from52,
      timeframes: tfs,
    };
    state.chartDataCache.set(sym, payload);
    return payload;
  }

  async function selectSymbol(symbol, preferredTf, userInitiated, forceReload) {
    state.selectedSymbol = symbol;
    if (preferredTf) state.chartTf = preferredTf;
    if (userInitiated) state.inspectorViewed = true;
    syncUrlState(Boolean(userInitiated));
    syncInspectorAlertBtn();
    renderTablesHighlight();
    if (userInitiated) openChartDrawer();

    let payload = !forceReload ? state.chartDataCache.get(symbol) : null;
    if (!payload) {
      document.getElementById("chartTitle").textContent = symbol;
      document.getElementById("chartSubtitle").textContent = "Fetching chart bars and overlays...";
      const chartBox = document.getElementById("tvChart");
      destroyChart();
      if (chartBox) chartBox.innerHTML = '<div class="skeleton skeleton-chart"></div>';
      try {
        payload = await fetchChartJson(symbol, forceReload);
      } catch (err) {
        payload = await tryBuildChartFromCloses(symbol).catch(() => null);
        if (!payload) {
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

  function renderPvStripForStat(pvStripEl, stat, showPocketVol) {
    if (!pvStripEl) return;
    if (!showPocketVol || !stat) {
      pvStripEl.style.display = "none";
      pvStripEl.innerHTML = "";
      return;
    }
    const fmtVolL = (v) => {
      if (!Number.isFinite(v) || v <= 0) return "0";
      if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
      if (v >= 1e5) return `${(v / 1e5).toFixed(2)} L`;
      if (v >= 1e3) return `${(v / 1e3).toFixed(1)} K`;
      return String(Math.round(v));
    };
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const rvolNum = stat.rvolPct;
    const rvolOk = rvolNum != null && rvolNum >= 100;
    const greyBg = isDark ? "rgba(148,163,184,0.18)" : "rgba(100,116,139,0.16)";
    const greyFg = isDark ? "#e2e8f0" : "#334155";
    const greenBg = isDark ? "rgba(38,166,154,0.22)" : "rgba(38,166,154,0.18)";
    const greenFg = isDark ? "#5eead4" : "#0f766e";
    const redBg = isDark ? "rgba(239,83,80,0.22)" : "rgba(239,83,80,0.16)";
    const redFg = isDark ? "#fca5a5" : "#991b1b";
    const tagBadge = stat.tag
      ? `<span style="padding:2px 7px;border-radius:5px;background:${stat.tag === "PP" ? "rgba(33,150,243,0.18)" : stat.tag === "DRY" ? "rgba(255,152,0,0.20)" : greyBg};color:${stat.tag === "PP" ? "#1e88e5" : stat.tag === "DRY" ? "#c2410c" : greyFg};">${stat.tag === "PP" ? "Pocket Pivot" : stat.tag === "DRY" ? "Dry Vol" : stat.tag}</span>`
      : "";
    pvStripEl.style.display = "flex";
    pvStripEl.innerHTML = [
      `<span style="padding:2px 8px;border-radius:5px;background:${greyBg};color:${greyFg};">Vol ${fmtVolL(stat.vol)}</span>`,
      stat.avgValCr != null ? `<span style="padding:2px 8px;border-radius:5px;background:${greenBg};color:${greenFg};">Avg &#8377;Vol: ${stat.avgValCr.toFixed(2)} Cr</span>` : "",
      rvolNum != null ? `<span style="padding:2px 8px;border-radius:5px;background:${rvolOk ? greenBg : redBg};color:${rvolOk ? greenFg : redFg};">RVol: ${Math.round(rvolNum)}%</span>` : "",
      tagBadge,
    ].filter(Boolean).join("");
  }

  function renderChartWithKLine(payload, tfData, container) {
    const sec = document.getElementById("chartInspectorSection");
    const drawerOpen = Boolean(sec && sec.classList.contains("inspector-drawer-open"));
    const shouldLoad = drawerOpen || state.chartExpanded;
    const ev = tfData.eval;
    const lastC = tfData.candles[tfData.candles.length - 1];

    if (!shouldLoad) {
      if (container) {
        container.innerHTML = `<div class="empty-state-box kline-lazy-prompt"><strong>${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())}</strong><div>KLineChart loads on demand when the Chart Inspector opens.</div><div style="margin-top:8px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;"><button type="button" class="press btn-sm" id="klineLoadNowBtn">Open Chart</button></div></div>`;
        container.querySelector("#klineLoadNowBtn")?.addEventListener("click", () => {
          state.inspectorViewed = true;
          openChartDrawer();
          renderChart(payload);
        });
      }
      renderMetricsAndChecklist(payload.close_only ? {
        close: lastC.close,
        sector: (payload._secInfo && payload._secInfo.sector) || (payload._rsRow && payload._rsRow.sector) || "-",
        pct_from_52w_high: payload._from52,
        rs_nifty_pct: null,
        _sd_rs: payload._rsRow ? payload._rsRow.rs : null,
      } : ev, lastC, Boolean(payload.close_only));
      return;
    }

    const reqSym = payload.symbol;
    const reqTf = state.chartTf;
    if (!state.klineLoaded && container) {
      container.innerHTML = `<div class="kline-loading-state"><div class="skeleton skeleton-chart"></div><span class="kline-loading-label">Loading KLineChart v10.1.2&hellip;</span></div>`;
    }

    Promise.all([
      ensureKLineLoaded(),
      Boolean(document.getElementById("showEvents")?.checked) ? getSymbolEventPins(reqSym) : Promise.resolve([]),
    ])
      .then(([, eventPins]) => {
        if (state.chartEngine !== "kline" || state.selectedSymbol !== reqSym || state.chartTf !== reqTf) return;
        const host = document.getElementById("tvChart");
        if (!host) return;
        const showEmas = Boolean(document.getElementById("showEmas")?.checked);
        const showLevels = Boolean(document.getElementById("showLevels")?.checked);
        const showTargets = Boolean(document.getElementById("showTargets")?.checked);
        const showCoil = Boolean(document.getElementById("showCoil")?.checked);
        const showPivots = Boolean(document.getElementById("showPivots")?.checked);
        const showRsi = Boolean(document.getElementById("showRsi")?.checked);
        const showPocketVol = Boolean(document.getElementById("showPocketVol")?.checked);
        const showBoll = Boolean(document.getElementById("showBoll")?.checked);
        const showVwap = Boolean(document.getElementById("showVwap")?.checked);
        const showMacd = Boolean(document.getElementById("showMacd")?.checked);
        const showAtr = Boolean(document.getElementById("showAtr")?.checked);
        const chartType = (document.getElementById("klineChartType")?.value) || "candle_solid";
        const pvStripEl = document.getElementById("pocketVolStrip");

        const stage = host.parentElement;
        if (stage) {
          stage.querySelectorAll(".kline-hud-bar").forEach((el) => el.remove());
        }
        const hudEl = document.createElement("div");
        hudEl.className = "tv-chart-hud kline-hud-bar";
        hudEl.id = "tvChartHud";

        const metaBadges = [];
        if (ev) {
          if (ev.rs_nifty_pct != null && Number.isFinite(Number(ev.rs_nifty_pct))) {
            const rsN = Number(ev.rs_nifty_pct);
            metaBadges.push(`<span class="kline-chip ${rsN >= 0 ? "pos" : "neg"}">RS ${rsN >= 0 ? "+" : ""}${rsN.toFixed(1)}%</span>`);
          }
          if (ev.coil_width_pct != null && Number.isFinite(Number(ev.coil_width_pct))) {
            metaBadges.push(`<span class="kline-chip">Coil ${Number(ev.coil_width_pct).toFixed(1)}%</span>`);
          }
          if (ev.contraction_ratio != null && Number.isFinite(Number(ev.contraction_ratio))) {
            metaBadges.push(`<span class="kline-chip">CR ${Number(ev.contraction_ratio).toFixed(2)}</span>`);
          }
          if (ev.dist_to_breakout_pct != null && Number.isFinite(Number(ev.dist_to_breakout_pct))) {
            const db = Number(ev.dist_to_breakout_pct);
            metaBadges.push(`<span class="kline-chip">BO ${db >= 0 ? "+" : ""}${db.toFixed(1)}%</span>`);
          }
        }
        if (eventPins && eventPins.length) {
          metaBadges.push(`<span class="kline-chip kline-chip-ev" title="${esc(eventPins.map((p) => `${p.date}: ${p.note}`).slice(0, 5).join(" | "))}">${eventPins.length} Event${eventPins.length > 1 ? "s" : ""}</span>`);
        }

        const res = window.TightCoilKLine.render({
          container: host,
          payload,
          tfData,
          tf: reqTf,
          theme: state.theme,
          chartType,
          logScale: state.chartLogScale,
          rangeBars: state.chartRangeBars,
          showEmas,
          showLevels,
          showTargets,
          showCoil,
          showPivots,
          showRsi,
          showPocketVol,
          showBoll,
          showVwap,
          showMacd,
          showAtr,
          events: eventPins,
          onDrawToolChange: syncDrawToolUI,
          onPv: (stat) => renderPvStripForStat(pvStripEl, stat, showPocketVol && !tfData.close_only),
          onHud: (b, prev) => {
            if (!b) return;
            const chg = prev && prev.close ? ((b.close - prev.close) / prev.close) * 100 : null;
            const chgCls = chg != null ? (chg >= 0 ? "pos" : "neg") : "";
            const vol = Number(b.volume || 0);
            const volTxt = vol >= 1e5 ? `${(vol / 1e5).toFixed(2)}L` : vol > 0 ? Math.round(vol).toLocaleString("en-IN") : "-";
            hudEl.innerHTML = [
              `<span>O <b>${fmtNum(b.open ?? b.close)}</b></span>`,
              `<span>H <b>${fmtNum(b.high ?? b.close)}</b></span>`,
              `<span>L <b>${fmtNum(b.low ?? b.close)}</b></span>`,
              `<span>C <b class="${chgCls}">${fmtNum(b.close)}</b></span>`,
              chg != null ? `<span class="${chgCls}"><b>${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</b></span>` : "",
              `<span>Vol <b>${volTxt}</b></span>`,
              tfData.close_only ? `<span class="kline-badge-muted">Close-only</span>` : "",
              ...metaBadges,
            ].filter(Boolean).join("");
          },
        });

        if (!res || !res.ok) {
          host.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>Unable to render KLineChart</strong><div>${res && res.reason === "empty" ? `No candle bars found for ${esc(reqSym)} (${esc(reqTf.toUpperCase())}).` : "Chart renderer failed to initialize."}</div><div style="margin-top:8px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;"><button type="button" class="press btn-sm" id="klineSwitchLegacyBtn">Switch to Legacy Chart</button></div></div>`;
          host.querySelector("#klineSwitchLegacyBtn")?.addEventListener("click", () => {
            setChartEngine("lwc");
          });
          return;
        }
        if (stage) stage.insertBefore(hudEl, host);
        else host.appendChild(hudEl);
        const shotBtn = document.getElementById("shotBtn");
        if (shotBtn) shotBtn.disabled = false;
      })
      .catch((err) => {
        if (state.chartEngine !== "kline" || state.selectedSymbol !== reqSym) return;
        const host = document.getElementById("tvChart");
        if (host) {
          host.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>Couldn't load KLineChart</strong><div>${esc(err && err.message || "Network or script error")}</div><div style="margin-top:8px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;"><button type="button" class="press btn-sm" id="klineRetryBtn">Retry</button><button type="button" class="press btn-sm" id="klineFallbackLwcBtn">Use Legacy Chart</button></div></div>`;
          host.querySelector("#klineRetryBtn")?.addEventListener("click", () => renderChart(payload));
          host.querySelector("#klineFallbackLwcBtn")?.addEventListener("click", () => setChartEngine("lwc"));
        }
      });

    if (payload.close_only) {
      const rsRow = payload._rsRow;
      const secInfo = payload._secInfo;
      renderMetricsAndChecklist({
        close: lastC.close,
        sector: (secInfo && secInfo.sector) || (rsRow && rsRow.sector) || "-",
        pct_from_52w_high: payload._from52,
        rs_nifty_pct: null,
        _sd_rs: rsRow ? rsRow.rs : null,
      }, lastC, true);
    } else {
      renderMetricsAndChecklist(ev, lastC);
    }
  }

  function renderChart(payload) {
    syncChartEngineUI();
    const rawTfData = (payload.timeframes || {})[state.chartTf];
    const tfData = unpackChartTf(rawTfData);
    const container = document.getElementById("tvChart");
    destroyChart();

    if (!tfData || !tfData.candles || !tfData.candles.length) {
      document.getElementById("chartTitle").innerHTML = `${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())}`;
      document.getElementById("chartSubtitle").textContent = "No candle data available for this timeframe";
      const avail = Object.keys(payload.timeframes || {}).filter((k) => payload.timeframes[k]?.bars?.length || payload.timeframes[k]?.candles?.length);
      if (container) {
        container.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>No ${esc(state.chartTf.toUpperCase())} candle history for ${esc(payload.symbol)}</strong><div>${avail.length ? `Available timeframes: ${avail.map((k) => `<button type="button" class="press btn-sm" data-empty-tf="${esc(k)}">${esc(k.toUpperCase())}</button>`).join(" ")}` : "No candle timeframes exist in this file."}</div></div>`;
        container.querySelectorAll("[data-empty-tf]").forEach((b) => {
          b.addEventListener("click", () => selectSymbol(payload.symbol, b.getAttribute("data-empty-tf"), true));
        });
      }
      renderMetricsAndChecklist(null, null);
      return;
    }

    const pal = getChartPalette();
    const ev = tfData.eval;
    const lastC = tfData.candles[tfData.candles.length - 1];
    const prevC = tfData.candles.length >= 2 ? tfData.candles[tfData.candles.length - 2] : null;
    const cmpVal = ev?.close ?? lastC?.close;
    const chgVal = ev?.pct_change ?? (lastC?.close != null && prevC?.close ? ((lastC.close - prevC.close) / prevC.close) * 100 : null);
    const cmpChip = cmpVal != null && Number.isFinite(Number(cmpVal)) ? `<span class="chart-cmp-pill">&#8377;${fmtNum(cmpVal)}</span>` : "";
    const chgChip = chgVal != null && Number.isFinite(Number(chgVal)) ? `<span class="chart-chg-pill ${Number(chgVal) >= 0 ? "is-pos" : "is-neg"}">${fmtPct(chgVal)}</span>` : "";
    document.getElementById("chartTitle").innerHTML = `${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())} ${univBadge(payload.universe)} ${cmpChip} ${chgChip}`;
    document.getElementById("chartSubtitle").textContent = ev
      ? `${ev.passed_required ? "BREAKOUT" : ev.is_coiling_watchlist ? "WATCHLIST" : "NEAR MISS"} | ${ev.status_label || ev.status} | Ready ${ev.readiness_score}/4 | Coil ${ev.coil_tag || (ev.is_tight_coil ? "TIGHT" : "WIDE")}`
      : payload.close_only
      ? `Daily Close Chart (${tfData.candles.length}d) · EMAs & RSI(14) · As of ${payload.generated_at_ist}`
      : `Updated ${payload.generated_at_ist}`;

    if (state.chartEngine === "kline") {
      renderChartWithKLine(payload, tfData, container);
      return;
    }

    if (typeof LightweightCharts === "undefined" || typeof LightweightCharts.createChart !== "function") {
      if (container) {
        container.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>Charts unavailable</strong><div>Could not load the charting library.</div><button type="button" class="press btn-sm" id="chartLibRetryBtn" style="margin-top:8px;">Retry</button></div>`;
        const retryBtn = container.querySelector("#chartLibRetryBtn");
        retryBtn?.addEventListener("click", () => {
          retryBtn.disabled = true;
          retryBtn.textContent = "Retrying...";
          const sc = document.createElement("script");
          sc.src = "vendor/lightweight-charts.standalone.production.js?v=4.2.1&r=" + Date.now();
          sc.onload = () => renderChart(payload);
          sc.onerror = () => {
            retryBtn.disabled = false;
            retryBtn.textContent = "Retry";
          };
          document.head.appendChild(sc);
        });
      }
      renderMetricsAndChecklist(ev, payload);
      return;
    }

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
      rightPriceScale: {
        borderColor: pal.border,
        mode: (state.chartLogScale && LightweightCharts.PriceScaleMode) ? LightweightCharts.PriceScaleMode.Logarithmic : 0,
      },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
    state.tvChart = chart;

    if (typeof ResizeObserver === "function") {
      state.resizeObserver = new ResizeObserver((entries) => {
        if (!state.tvChart || !entries.length) return;
        const w = Math.floor(entries[0].contentRect.width);
        const h = Math.floor(entries[0].contentRect.height);
        if (w > 0 && h > 0) state.tvChart.applyOptions({ width: w, height: h });
        else if (w > 0) state.tvChart.applyOptions({ width: w });
      });
      state.resizeObserver.observe(container);
    }

    const shotBtn = document.getElementById("shotBtn");
    if (shotBtn) {
      shotBtn.disabled = typeof chart.takeScreenshot !== "function";
    }

    let candleSeries;
    if (tfData.close_only) {
      candleSeries = chart.addAreaSeries({
        lineColor: pal.up,
        topColor: "rgba(16, 185, 129, 0.25)",
        bottomColor: "rgba(16, 185, 129, 0.02)",
        lineWidth: 2,
      });
      candleSeries.setData(tfData.candles.map((c) => ({ time: c.time, value: c.close })));
    } else {
      candleSeries = chart.addCandlestickSeries({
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
    }

    const showRsi = Boolean(document.getElementById("showRsi")?.checked && tfData.rsi14 && tfData.rsi14.length);
    const showPocketVol = Boolean(document.getElementById("showPocketVol")?.checked);
    const pvStripEl = document.getElementById("pocketVolStrip");

    if (showRsi) {
      candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.40 } });
    } else {
      candleSeries.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.28 } });
    }

    const volScaleMargins = showRsi ? { top: 0.62, bottom: 0.20 } : { top: 0.74, bottom: 0.0 };
    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      base: 0,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("vol").applyOptions({
      scaleMargins: volScaleMargins,
      autoScale: true,
      borderVisible: false,
    });

    const pvStatsByTime = new Map();
    const renderPvStrip = (timeKey) => {
      if (!pvStripEl) return;
      if (!showPocketVol || !tfData.candles.length) {
        pvStripEl.style.display = "none";
        pvStripEl.innerHTML = "";
        return;
      }
      const stat = pvStatsByTime.get(String(timeKey)) || pvStatsByTime.get(String(tfData.candles[tfData.candles.length - 1].time));
      if (!stat) {
        pvStripEl.style.display = "none";
        return;
      }
      const fmtVolL = (v) => {
        if (!Number.isFinite(v) || v <= 0) return "0";
        if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
        if (v >= 1e5) return `${(v / 1e5).toFixed(2)} L`;
        if (v >= 1e3) return `${(v / 1e3).toFixed(1)} K`;
        return String(Math.round(v));
      };
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const rvolNum = stat.rvolPct;
      const rvolOk = rvolNum != null && rvolNum >= 100;
      const greyBg = isDark ? "rgba(148,163,184,0.18)" : "rgba(100,116,139,0.16)";
      const greyFg = isDark ? "#e2e8f0" : "#334155";
      const greenBg = isDark ? "rgba(38,166,154,0.22)" : "rgba(38,166,154,0.18)";
      const greenFg = isDark ? "#5eead4" : "#0f766e";
      const redBg = isDark ? "rgba(239,83,80,0.22)" : "rgba(239,83,80,0.16)";
      const redFg = isDark ? "#fca5a5" : "#991b1b";
      const tagBadge = stat.tag
        ? `<span style="padding:2px 7px;border-radius:5px;background:${stat.tag === "PP" ? "rgba(33,150,243,0.18)" : stat.tag === "DRY" ? "rgba(255,152,0,0.20)" : greyBg};color:${stat.tag === "PP" ? "#1e88e5" : stat.tag === "DRY" ? "#c2410c" : greyFg};">${stat.tag === "PP" ? "Pocket Pivot" : stat.tag === "DRY" ? "Dry Vol" : stat.tag}</span>`
        : "";
      pvStripEl.style.display = "flex";
      pvStripEl.innerHTML = [
        `<span style="padding:2px 8px;border-radius:5px;background:${greyBg};color:${greyFg};">Vol ${fmtVolL(stat.vol)}</span>`,
        stat.avgValCr != null ? `<span style="padding:2px 8px;border-radius:5px;background:${greenBg};color:${greenFg};">Avg &#8377;Vol: ${stat.avgValCr.toFixed(2)} Cr</span>` : "",
        rvolNum != null ? `<span style="padding:2px 8px;border-radius:5px;background:${rvolOk ? greenBg : redBg};color:${rvolOk ? greenFg : redFg};">RVol: ${Math.round(rvolNum)}%</span>` : "",
        tagBadge,
      ].filter(Boolean).join("");
    };

    if (showPocketVol) {
      const candles = tfData.candles;
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      const mutedColor = isDark ? "#475569" : "#525866";
      const smaData = [];
      let rollingSum = 0;
      let rollingValSum = 0;
      const coloredCandles = [];
      const volBars = [];
      let maxVolQIdx = -1;
      let maxVolQVal = -1;
      let minVolQIdx = -1;
      let minVolQVal = Infinity;
      const qStart = Math.max(0, candles.length - 63);
      let maxVolYIdx = -1;
      let maxVolYVal = -1;
      const yStart = Math.max(0, candles.length - 252);

      candles.forEach((c, i) => {
        const v = Number(c.volume || 0);
        const closePx = Number(c.close || 0);
        rollingSum += v;
        rollingValSum += v * closePx;
        if (i >= 50) {
          const old = candles[i - 50];
          rollingSum -= Number(old.volume || 0);
          rollingValSum -= Number(old.volume || 0) * Number(old.close || 0);
        }
        const winLen = Math.min(i + 1, 50);
        const sma50 = winLen > 0 ? rollingSum / winLen : 0;
        const avgValCr = winLen > 0 ? (rollingValSum / winLen) / 1e7 : null;
        if (sma50 > 0) smaData.push({ time: c.time, value: sma50 });

        if (i >= qStart && v > maxVolQVal) { maxVolQVal = v; maxVolQIdx = i; }
        if (i >= qStart && v > 0 && v < minVolQVal) { minVolQVal = v; minVolQIdx = i; }
        if (i >= yStart && v > maxVolYVal) { maxVolYVal = v; maxVolYIdx = i; }

        const prevClose = i > 0 ? Number(candles[i - 1].close) : Number(c.open);
        const isUp = closePx >= prevClose;

        // Pocket Pivot: up-day volume > highest down-day volume in prior 10 sessions
        let maxDown10 = 0;
        for (let j = Math.max(0, i - 10); j < i; j++) {
          const pjPrev = j > 0 ? Number(candles[j - 1].close) : Number(candles[j].open);
          if (Number(candles[j].close) < pjPrev) {
            const djv = Number(candles[j].volume || 0);
            if (djv > maxDown10) maxDown10 = djv;
          }
        }
        const isPocketPivot = isUp && maxDown10 > 0 && v > maxDown10;
        let color = mutedColor;
        let tag = "";
        if (isPocketPivot) {
          color = "#2196f3";
          tag = "PP";
        } else if (sma50 > 0 && v > sma50) {
          color = isUp ? "#26a69a" : "#ef5350";
          tag = isUp ? "High Up" : "High Dn";
        } else if (sma50 > 0 && v <= sma50 * 0.25) {
          color = "#ff9800";
          tag = "DRY";
        }
        pvStatsByTime.set(String(c.time), {
          vol: v,
          avgValCr,
          rvolPct: sma50 > 0 ? (v / sma50) * 100 : null,
          tag,
        });
        volBars.push({ time: c.time, value: v, color });
        coloredCandles.push({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          color,
          wickColor: color,
          borderColor: color,
        });
      });

      volSeries.setData(volBars);
      if (typeof candleSeries.setData === "function" && candleSeries.seriesType && candleSeries.seriesType() === "Candlestick") {
        candleSeries.setData(coloredCandles);
      } else if (typeof candleSeries.setData === "function") {
        candleSeries.setData(coloredCandles);
      }

      // HVQ / HVY / Dry-Q markers on volume pane (matching TradingView script)
      if (typeof volSeries.setMarkers === "function") {
        const vMarkers = [];
        if (maxVolYIdx >= 0 && maxVolYIdx === maxVolQIdx && candles.length >= 120) {
          vMarkers.push({ time: candles[maxVolYIdx].time, position: "aboveBar", color: "#1e88e5", shape: "circle", text: "HVY" });
        } else if (maxVolQIdx >= 0) {
          vMarkers.push({ time: candles[maxVolQIdx].time, position: "aboveBar", color: "#1e88e5", shape: "circle", text: "HVQ" });
        }
        if (minVolQIdx >= 0 && minVolQIdx !== maxVolQIdx) {
          vMarkers.push({ time: candles[minVolQIdx].time, position: "aboveBar", color: "#ff9800", shape: "circle", text: "Q" });
        }
        vMarkers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
        volSeries.setMarkers(vMarkers);
      }

      if (smaData.length) {
        const volSmaSeries = chart.addLineSeries({
          priceScaleId: "vol",
          color: isDark ? "rgba(251,191,36,0.75)" : "rgba(180,83,9,0.55)",
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          title: "Vol SMA50",
        });
        volSmaSeries.setData(smaData);
      }
      renderPvStrip(candles[candles.length - 1]?.time);
    } else {
      volSeries.setData(
        tfData.candles.map((c) => ({
          time: c.time,
          value: c.volume,
          color: c.close >= c.open ? pal.upVol : pal.downVol,
        }))
      );
      renderPvStrip(null);
    }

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
            axisLabelVisible: false,
            title: `${modeChar} ${k}`,
          });
        }
      }
    }

    const totalBarsCount = tfData.candles.length;
    if (state.chartRangeBars > 0 && totalBarsCount > state.chartRangeBars) {
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, totalBarsCount - state.chartRangeBars),
        to: totalBarsCount + 2,
      });
    } else {
      chart.timeScale().fitContent();
    }

    // Live OHLCV Crosshair Legend HUD
    const hudEl = document.createElement("div");
    hudEl.className = "tv-chart-hud";
    hudEl.id = "tvChartHud";
    container.appendChild(hudEl);
    const barByTime = new Map();
    tfData.candles.forEach((b, idx) => barByTime.set(String(b.time), { b, prev: idx > 0 ? tfData.candles[idx - 1] : null }));
    const renderHud = (b, prev) => {
      if (!b) return;
      const chg = prev && prev.close ? ((b.close - prev.close) / prev.close) * 100 : null;
      const chgCls = chg != null ? (chg >= 0 ? "pos" : "neg") : "";
      const vol = Number(b.volume || 0);
      const volTxt = vol >= 1e5 ? `${(vol / 1e5).toFixed(2)}L` : vol > 0 ? Math.round(vol).toLocaleString("en-IN") : "-";
      hudEl.innerHTML = [
        `<span>O <b>${fmtNum(b.open ?? b.close)}</b></span>`,
        `<span>H <b>${fmtNum(b.high ?? b.close)}</b></span>`,
        `<span>L <b>${fmtNum(b.low ?? b.close)}</b></span>`,
        `<span>C <b class="${chgCls}">${fmtNum(b.close)}</b></span>`,
        chg != null ? `<span class="${chgCls}"><b>${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</b></span>` : "",
        `<span>Vol <b>${volTxt}</b></span>`,
      ].filter(Boolean).join("");
    };
    renderHud(lastC, prevC);
    if (typeof chart.subscribeCrosshairMove === "function") {
      chart.subscribeCrosshairMove((param) => {
        if (!param || !param.time) {
          renderHud(lastC, prevC);
          renderPvStrip(lastC?.time);
          return;
        }
        const hit = barByTime.get(String(param.time));
        if (hit) renderHud(hit.b, hit.prev);
        renderPvStrip(param.time);
      });
    }
    if (payload.close_only) {
      const rsRow = payload._rsRow;
      const secInfo = payload._secInfo;
      const lastBar = tfData.candles[tfData.candles.length - 1];
      renderMetricsAndChecklist({
        close: lastBar.close,
        sector: (secInfo && secInfo.sector) || (rsRow && rsRow.sector) || "-",
        pct_from_52w_high: payload._from52,
        rs_nifty_pct: null,
        _sd_rs: rsRow ? rsRow.rs : null,
      }, lastBar, true);
    } else {
      renderMetricsAndChecklist(ev, tfData.candles[tfData.candles.length - 1]);
    }
  }

  function enlargeChartHeaderWithSector(fallbackSector, secInfo) {
    const sym = String(state.selectedSymbol || "").toUpperCase();
    if (!sym) return;
    const titleEl = document.getElementById("chartTitle");
    const indLabel = secInfo && (secInfo.industry || secInfo.sector);
    if (titleEl && indLabel && !titleEl.querySelector(".sd-sec-chip")) {
      const rankTxt = secInfo.rank ? ` #${secInfo.rank}` : "";
      const topCls = secInfo.in_top7 ? " sd-sec-top7" : "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sd-sec-chip${topCls}`;
      btn.textContent = `${indLabel}${rankTxt}`;
      btn.title = `Open Sectors view for Industry: ${indLabel} (Sector: ${secInfo.sector || fallbackSector || "-"})`;
      btn.addEventListener("click", () => openSectorFocus(indLabel));
      titleEl.appendChild(document.createTextNode(" "));
      titleEl.appendChild(btn);
    }
  }

  function updateInspectorSectorBlock(symbol, ev, isFallback) {
    const host = document.getElementById("inspectorSectorBlock");
    if (!host) return;
    if (window.TightCoilSector && typeof window.TightCoilSector.renderInspectorSectorBlock === "function") {
      window.TightCoilSector.renderInspectorSectorBlock(host, symbol, ev, isFallback);
      return;
    }
    if (!state.inspectorViewed && state.activeView === "scanner") {
      host.classList.add("hidden");
      return;
    }
    ensureSectorModules(false)
      .then(() => {
        if (String(state.selectedSymbol || "").toUpperCase() === String(symbol || "").toUpperCase()) {
          window.TightCoilSector?.renderInspectorSectorBlock?.(host, symbol, ev, isFallback);
        }
      })
      .catch(() => {
        host.classList.add("hidden");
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
      document.getElementById("inspectorSectorBlock")?.classList.add("hidden");
      if (sumEl) sumEl.textContent = "";
      listEl.innerHTML = '<div class="empty-state-box">No rule checklist attached for this bar.</div>';
      updatePositionSizeHelper(null);
      return;
    }
    if (isFallback) {
      const sym = String(state.selectedSymbol || "").toUpperCase();
      const boxes = [
        ["Close", fmtNum(ev.close)],
        ["SD RS Rating", ev._sd_rs != null ? String(ev._sd_rs) : "—"],
        ["52W High%", ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high, 1)}%` : "-"],
        ["Sector", ev.sector || "-"],
      ];
      metricsEl.innerHTML = boxes
        .map(([k, v]) => `<div class="metric-box">${esc(k)}<strong>${esc(v)}</strong></div>`)
        .join("");
      if (sumEl) sumEl.textContent = "Sectors coverage symbol (daily close & breadth dataset).";
      listEl.innerHTML = `
        <div class="rule-item ${ev._sd_daily ? "rule-pass" : "rule-warn"}"><div class="rule-top"><strong>${ev._sd_daily ? "PASS" : "INFO"} &middot; Daily Swing Setup</strong></div><div>${ev._sd_daily ? `${esc(sym)} appears in today's Sectors Daily Setups.` : "Not listed in today's Daily Swing Setups."}</div></div>
        <div class="rule-item ${ev._sd_weekly ? "rule-pass" : "rule-warn"}"><div class="rule-top"><strong>${ev._sd_weekly ? "PASS" : "INFO"} &middot; Weekly Swing Setup</strong></div><div>${ev._sd_weekly ? `${esc(sym)} appears in Sectors Weekly Setups.` : "Not listed in Weekly Swing Setups."}</div></div>`;
      updateInspectorSectorBlock(state.selectedSymbol, ev, true);
      updatePositionSizeHelper(ev);
      return;
    }

    const secInfo = getIndustryInfoForSymbol(state.selectedSymbol, ev.sector);
    const broadSec = getBroadSectorForRow({ symbol: state.selectedSymbol, sector: ev.sector });
    const indTxt = secInfo && secInfo.industry && secInfo.industry !== broadSec
      ? `${secInfo.industry}${secInfo.rank ? ` (#${secInfo.rank})` : ""}`
      : (secInfo && secInfo.rank ? `#${secInfo.rank}` : "-");
    const symCur = String(state.selectedSymbol || "").toUpperCase();
    const cachedCur = symCur ? state.chartDataCache.get(symCur) : null;
    const rawTfCur = cachedCur && cachedCur.timeframes ? (cachedCur.timeframes[String(state.chartTf || "1d").toLowerCase()] || cachedCur.timeframes[state.chartTf]) : null;
    const tfUnpacked = unpackChartTf(rawTfCur);
    const curCandles = tfUnpacked && Array.isArray(tfUnpacked.candles) ? tfUnpacked.candles : [];
    const ema10Pts = curCandles.length >= 10 ? computeEmaSeries(curCandles, 10) : [];
    const ema21Pts = (tfUnpacked && Array.isArray(tfUnpacked.ema21) && tfUnpacked.ema21.length) ? tfUnpacked.ema21 : (curCandles.length >= 21 ? computeEmaSeries(curCandles, 21) : []);
    const ema10Val = ema10Pts.length ? ema10Pts[ema10Pts.length - 1].value : null;
    const ema21Val = ema21Pts.length ? ema21Pts[ema21Pts.length - 1].value : null;
    const boxes = [
      ["Close", fmtNum(ev.close)],
      ["Breakout", fmtNum(ev.breakout_level)],
      ["Stop", fmtNum(ev.stop)],
      ["2R Target", fmtNum(ev.target_2r)],
      ["10 EMA", ema10Val != null ? fmtNum(ema10Val) : "-"],
      ["21 EMA", ema21Val != null ? fmtNum(ema21Val) : "-"],
      ["Risk%", Number.isFinite(Number(ev.risk_pct)) ? `${fmtNum(ev.risk_pct)}%` : "-"],
      ["CoilW%", `${fmtNum(ev.coil_width_pct)}% (${ev.coil_bars ?? "-"}b)`],
      ["RSI(14)", fmtNum(ev.rsi14, 1)],
      ["RS Nifty", ev.rs_nifty_pct != null ? `${ev.rs_nifty_pct > 0 ? "+" : ""}${fmtNum(ev.rs_nifty_pct)}%` : "-"],
      ["52W High%", ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high)}%` : "-"],
      ["Ready", `${ev.readiness_score ?? 0}/4`],
      ["DryVol", ev.coil_dry_vol ? "Yes" : "No"],
      ["Confluence", ev.confluence || "-"],
      ["Sector", broadSec || "-"],
      ["Industry", indTxt],
    ];
    metricsEl.innerHTML = boxes
      .map(([k, v]) => `<div class="metric-box">${esc(k)}<strong>${esc(v)}</strong></div>`)
      .join("");
    enlargeChartHeaderWithSector(ev.sector, secInfo);
    updateInspectorSectorBlock(state.selectedSymbol, ev, false);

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
      let f9Pass = 0, f9Fail = 0, f9Warn = 0, f9Unknown = 0;
      const itemsHtml = entries
        .map(([name, detail]) => {
          const raw = detail === null || detail === undefined ? "" : String(detail).trim();
          const m = raw.match(/^\s*(PASS|FAIL|UNKNOWN|WARN(?:\s*\(optional\))?)\b\s*/i);
          const tagWord = m ? m[1].toUpperCase() : "";
          const body = m ? raw.slice(m[0].length) : raw;
          let cls = "rule-pass";
          let label = "PASS";
          if (!raw || raw.toUpperCase() === "N/A" || tagWord === "UNKNOWN") {
            cls = "rule-warn";
            label = "UNKNOWN";
            f9Unknown += 1;
          } else if (failed.has(name) || tagWord === "FAIL") {
            cls = "rule-fail";
            label = "FAIL";
            f9Fail += 1;
          } else if (tagWord.startsWith("WARN")) {
            cls = "rule-warn";
            label = "WARN";
            f9Warn += 1;
          } else {
            f9Pass += 1;
          }
          const readyNote = readyRuleIds.has(name) ? '<span class="ready-badge">Ready rule</span>' : "";
          return `<div class="rule-item ${cls}"><div class="rule-top"><strong>${label} &middot; ${esc(humanRule(name))}</strong>${readyNote}</div><div>${esc(body || "Missing input")}</div></div>`;
        })
        .join("");
      const f9Confirmed = f9Fail === 0 && f9Unknown === 0 && entries.length > 0;
      const f9Badge = f9Confirmed
        ? "CONFIRMED"
        : f9Unknown > 0
        ? "PENDING / UNKNOWN"
        : "NOT CONFIRMED";
      const f9Card = `<div class="rule-item ${f9Confirmed ? "rule-pass" : "rule-warn"}" data-f9-panel="true" style="margin-bottom:8px;"><div class="rule-top"><strong>Rule Breakdown &middot; ${f9Pass}/${entries.length} PASS</strong><span class="ready-badge">${esc(f9Badge)}</span></div><div>Pass: ${f9Pass} &middot; Fail: ${f9Fail} &middot; Warn: ${f9Warn} &middot; Unknown: ${f9Unknown}${ev.timestamp ? ` &middot; Bar: ${esc(String(ev.timestamp).slice(0, 16))}` : ""}</div></div>`;
      listEl.innerHTML = f9Card + itemsHtml;
      const exp = window.TightCoilAlerts?.buildSignalExplanation?.(ev);
      const mtf = window.TightCoilAlerts?.computeMultiTimeframeAlignment?.(state.selectedSymbol, state.summary);
      if (exp) {
        const mtfHtml = mtf && mtf.count > 0 ? `<div style="margin-top:4px;"><strong>MTF alignment:</strong> ${esc(mtf.label)}</div>` : "";
        listEl.innerHTML = `<div class="rule-item rule-pass" style="margin-bottom:8px;"><div class="rule-top"><strong>Setup Context</strong></div><div><strong>Why it fired:</strong> ${esc(exp.why)}</div><div style="margin-top:4px;"><strong>Invalidation:</strong> ${esc(exp.invalidate)}</div>${mtfHtml}</div>` + listEl.innerHTML;
      }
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
    state._pushUrlNext = true;
    document.querySelectorAll("#univTabs .univ-item").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-univ") === univVal);
    });
    document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-muniv") === univVal);
    });
    const sel = document.getElementById("toolbarUnivSelect");
    if (sel && sel.value !== univVal) sel.value = univVal;
    renderTopAndHero();
    renderTables();
    if (state.altSignals && Array.isArray(state.altSignals.signals)) {
      const tabEl = document.getElementById("tabCountAltSignals");
      if (tabEl) {
        tabEl.textContent = String(state.altSignals.signals.filter((r) => universeMatch(r.universe, state.univ)).length);
      }
    }
    if (state.activeView === "alt_signals") renderAltSignalsView();
  }

  function setSearchQuery(val) {
    state.search = val || "";
    const desk = document.getElementById("searchInput");
    const mob = document.getElementById("mobileSearchInput");
    const mobHdr = document.getElementById("mobileHeaderSearchInput");
    if (desk && desk.value !== state.search) desk.value = state.search;
    if (mob && mob.value !== state.search) mob.value = state.search;
    if (mobHdr && mobHdr.value !== state.search) mobHdr.value = state.search;
    renderTables();
    renderSignalsLog();
    if (state.activeView === "alt_signals") renderAltSignalsView();
    if (window.TightCoilSector && typeof window.TightCoilSector.onSearchChange === "function") {
      try { window.TightCoilSector.onSearchChange(state.search); } catch (e) {}
    }
  }

  function closeMobileMoreSheet(restoreFocus) {
    const sheet = document.getElementById("mobileMoreSheet");
    const wasOpen = sheet && !sheet.classList.contains("hidden");
    sheet?.classList.add("hidden");
    document.getElementById("mobileMoreBackdrop")?.classList.add("hidden");
    const moreBtn = document.getElementById("mobileMoreBtn");
    moreBtn?.setAttribute("aria-expanded", "false");
    if (wasOpen && restoreFocus !== false) moreBtn?.focus();
  }

  function openMobileMoreSheet() {
    document.getElementById("mobileMoreBackdrop")?.classList.remove("hidden");
    const sheet = document.getElementById("mobileMoreSheet");
    sheet?.classList.remove("hidden");
    document.getElementById("mobileMoreBtn")?.setAttribute("aria-expanded", "true");
    sheet?.querySelector(".sd-more-item, #mobileMoreCloseBtn")?.focus();
  }

  function switchView(viewName, scrollTargetId, opts) {
    const view = ALL_VIEWS.has(viewName) ? viewName : "scanner";
    const prevView = state.activeView;
    if (prevView && prevView !== view && window.TightCoilECharts && typeof window.TightCoilECharts.disposeView === "function") {
      try {
        window.TightCoilECharts.disposeView(prevView);
        if (prevView === "fii_dii") window.TightCoilECharts.disposeView("fii_dii_oi");
      } catch (e) {}
    }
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
      alt_signals: "altSignalsView",
      sectors: "sectorsView",
      leaders: "leadersView",
      clusters: "clustersView",
      explorer: "explorerView",
      rotation: "rotationView",
      swing: "swingView",
      journal: "journalView",
      tools: "toolsView",
      fii_dii: "fiiDiiView",
      faq: "faqView",
      learn: "learnView",
      ipo_base: "ipoBaseView",
      fundamentals: "fundamentalsView",
      news: "newsView",
      events: "eventsView",
      dashboard: "dashboardView",
    };
    Object.entries(viewIds).forEach(([k, id]) => {
      document.getElementById(id)?.classList.toggle("hidden", k !== view);
    });

    const isScanner = view === "scanner";
    const isScannerFamily = isScanner || view === "signals" || view === "outcomes" || view === "alt_signals";
    document.getElementById("scannerHeroSection")?.classList.toggle("hidden", !isScanner);
    document.getElementById("sectorStrip")?.classList.toggle("hidden", !isScanner);
    document.getElementById("sectorBurstStrip")?.classList.toggle("hidden", !isScanner || !(state.sectorBursts && state.sectorBursts.bursts && state.sectorBursts.bursts.length));
    document.getElementById("viewTabs")?.classList.toggle("hidden", !isScannerFamily);
    document.querySelector(".mobile-filters")?.classList.toggle("hidden", !isScanner);
    document.getElementById("statusPills")?.classList.toggle("hidden", isScanner);
    document.getElementById("breadcrumbTf")?.classList.toggle("hidden", !isScanner);
    document.getElementById("chartInspectorSection")?.classList.toggle("hidden", !isScannerFamily);

    const crumbGroup = document.getElementById("breadcrumbGroup");
    const crumbSection = document.getElementById("breadcrumbSection");
    if (crumbSection) {
      const groupMap = {
        scanner: "Scanner",
        signals: "Scanner",
        outcomes: "Scanner",
        watchlist: "Scanner",
        nearmisses: "Scanner",
        sectors: "Sectors",
        leaders: "Sectors",
        clusters: "Sectors",
        explorer: "Sectors",
        rotation: "Sectors",
        fii_dii: "Sectors",
        swing: "Trading",
        journal: "Trading",
        tools: "Trading",
        faq: "Help",
        learn: "Help",
        ipo_base: "Scanner",
        fundamentals: "Research",
        news: "Research",
        events: "Research",
        dashboard: "Overview",
      };
      const labelMap = {
        scanner: "Breakouts",
        signals: "Signals log",
        outcomes: "Track record",
        watchlist: "Watchlist",
        nearmisses: "Near misses",
        sectors: "Overview",
        leaders: "Leaders and laggards",
        clusters: "High clusters",
        explorer: "Breadth explorer",
        rotation: "Rotation",
        fii_dii: "FII / DII Flow",
        swing: "Swing setups",
        journal: "Journal",
        tools: "Tools",
        faq: "FAQ",
        learn: "Learning Library",
        ipo_base: "IPO Base Setup",
        fundamentals: "Fundamentals",
        news: "News (NSE Filings)",
        events: "Events Calendar",
        dashboard: "My Dashboard",
      };
      const key = scrollTargetId || view;
      if (crumbGroup) crumbGroup.textContent = groupMap[key] || "Scanner";
      crumbSection.textContent = labelMap[key] || "Breakouts";
    }

    if (view === "outcomes") {
      renderIpoListPerformance();
      renderOfflineBacktest();
      if (!window.TightCoilSector) {
        ensureSectorModules(false).then(() => renderOutcomesView()).catch(() => {});
      }
    }

    if (view === "alt_signals") {
      ensureAltSignalsLoadedAndRender();
    }

    if (view === "faq") {
      ensureFaqLoadedAndRender(opts && opts.faqId);
    }

    if (view === "learn") {
      ensureLearnLoadedAndRender();
    }

    if (view === "ipo_base") {
      const targetEl = document.getElementById("ipoBaseView");
      if (targetEl && window.TightCoilIpoBase && typeof window.TightCoilIpoBase.render === "function") {
        window.TightCoilIpoBase.render(targetEl);
      }
    }

    if (view === "fundamentals") {
      const targetEl = document.getElementById("fundamentalsView");
      if (targetEl && window.TightCoilFundamentals && typeof window.TightCoilFundamentals.render === "function") {
        window.TightCoilFundamentals.render(targetEl, opts);
      }
    }

    if (view === "news") {
      const targetEl = document.getElementById("newsView");
      if (targetEl && window.TightCoilNews && typeof window.TightCoilNews.render === "function") {
        window.TightCoilNews.render(targetEl);
      }
    }

    if (view === "events") {
      const targetEl = document.getElementById("eventsView");
      if (targetEl && window.TightCoilEvents && typeof window.TightCoilEvents.render === "function") {
        window.TightCoilEvents.render(targetEl);
      }
    }

    if (view === "dashboard") {
      const targetEl = document.getElementById("dashboardView");
      if (targetEl && window.TightCoilDashboard && typeof window.TightCoilDashboard.render === "function") {
        window.TightCoilDashboard.render(targetEl);
      }
    }

    if (ANALYTICS_TOOL_VIEWS.has(view)) {
      const targetEl = document.getElementById(viewIds[view]);
      if (targetEl && !targetEl.children.length) {
        targetEl.innerHTML = '<div class="sec-block"><div class="skel-row"></div><div class="skel-row"></div></div>';
      }
      ensureToolModule(view).catch((err) => {
        if (targetEl) {
          targetEl.innerHTML = `<div class="inline-error-card"><span>Couldn't load ${esc(view)} &mdash; ${esc(err.message)}</span><button type="button" class="press btn-sm" id="retryToolModBtn">Retry</button></div>`;
          targetEl.querySelector("#retryToolModBtn")?.addEventListener("click", () => switchView(view, scrollTargetId, opts));
        }
      });
    }

    if (SECTOR_VIEWS.has(view)) {
      const targetEl = document.getElementById(viewIds[view]);
      if (targetEl && !targetEl.getAttribute("data-sd-mounted")) {
        targetEl.innerHTML = '<div class="sec-block"><div class="empty-state-box">Loading module...</div></div>';
      }
      ensureSectorModules(view === "rotation")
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
    document.querySelectorAll("#sidebarNav .nav-item, #sidebarNavMarket .nav-item, #sidebarNavTrading .nav-item, #sidebarNavHelp .nav-item, #mobileBottomNav .mnav-item[data-nav], #mobileMoreSheet [data-more-nav]").forEach((n) => {
      const target = n.getAttribute("data-nav") || n.getAttribute("data-more-nav");
      const isAct = target === nav;
      n.classList.toggle("active", isAct);
      if (isAct) n.setAttribute("aria-current", "page");
      else n.removeAttribute("aria-current");
    });
    const moreBtn = document.getElementById("mobileMoreBtn");
    if (moreBtn) {
      const moreActive = MORE_SHEET_NAVS.has(nav);
      moreBtn.classList.toggle("active", moreActive);
      if (moreActive) moreBtn.setAttribute("aria-current", "page");
      else moreBtn.removeAttribute("aria-current");
    }
  }

  function goTo(nav, opts) {
    closeMobileMoreSheet(false);
    setNavActive(nav);
    const navOpts = { pushHistory: true, ...(opts || {}) };
    if (nav === "signals") switchView("signals", "signals", navOpts);
    else if (nav === "outcomes") switchView("outcomes", null, navOpts);
    else if (nav === "alt_signals") switchView("alt_signals", null, navOpts);
    else if (nav === "faq") switchView("faq", null, navOpts);
    else if (nav === "learn") switchView("learn", null, navOpts);
    else if (nav === "ipo_base") switchView("ipo_base", null, navOpts);
    else if (nav === "fundamentals") switchView("fundamentals", null, navOpts);
    else if (nav === "news") switchView("news", null, navOpts);
    else if (nav === "events") switchView("events", null, navOpts);
    else if (nav === "dashboard") switchView("dashboard", null, navOpts);
    else if (SECTOR_VIEWS.has(nav) || ANALYTICS_TOOL_VIEWS.has(nav)) switchView(nav, null, navOpts);
    else switchView("scanner", nav === "scanner" ? null : nav, navOpts);
  }

  function enhanceTabs() {
    const panels = { scanner: "scannerView", signals: "signalsView", outcomes: "outcomesView", alt_signals: "altSignalsView" };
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
    function setChartEngine(next) {
      const eng = next === "lwc" ? "lwc" : "kline";
      state.chartEngine = eng;
      try { localStorage.setItem("tightcoil-chart-engine", eng); } catch (e) {}
      syncChartEngineUI();
      if (state.selectedSymbol) {
        if (eng === "kline") state.inspectorViewed = true;
        const cached = state.chartDataCache.get(state.selectedSymbol);
        if (cached) renderChart(cached);
        else selectSymbol(state.selectedSymbol, state.chartTf, true);
      }
      announce(eng === "kline" ? "Switched to KLineChart" : "Switched to Legacy chart");
    }

    syncChartEngineUI();
    document.querySelectorAll("#chartEngineTabs [data-cengine]").forEach((btn) => {
      btn.addEventListener("click", () => setChartEngine(btn.getAttribute("data-cengine")));
    });
    document.querySelectorAll("#klineDrawTools [data-kdraw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!window.TightCoilKLine || !window.TightCoilKLine.isActive()) return;
        const tool = btn.getAttribute("data-kdraw");
        const cur = window.TightCoilKLine.getActiveTool();
        window.TightCoilKLine.setDrawingTool(cur === tool ? null : tool);
        if (cur !== tool) {
          announce(tool === "trendline" ? "Trendline tool active: click or tap 2 points" : "Horizontal line tool active: click or tap a price level");
        }
      });
    });
    document.getElementById("klineClearDrawBtn")?.addEventListener("click", () => {
      if (window.TightCoilKLine) {
        window.TightCoilKLine.clearDrawings();
        announce("Cleared drawings on this chart");
      }
    });
    document.querySelectorAll("[data-crange]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.chartRangeBars = Number(btn.getAttribute("data-crange") || 0);
        document.querySelectorAll("[data-crange]").forEach((b) => b.classList.toggle("active", b === btn));
        if (state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive()) {
          window.TightCoilKLine.applyRange(state.chartRangeBars);
          return;
        }
        if (state.tvChart && state.selectedSymbol) {
          const cached = state.chartDataCache.get(state.selectedSymbol);
          const tfData = unpackChartTf(cached?.timeframes?.[state.chartTf]);
          const n = tfData?.candles?.length || 0;
          if (state.chartRangeBars > 0 && n > state.chartRangeBars) {
            state.tvChart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - state.chartRangeBars), to: n + 2 });
          } else {
            state.tvChart.timeScale().fitContent();
          }
        }
      });
    });
    document.getElementById("chartLogToggle")?.addEventListener("click", (e) => {
      state.chartLogScale = !state.chartLogScale;
      const btn = e.currentTarget;
      btn.classList.toggle("active", state.chartLogScale);
      btn.setAttribute("aria-pressed", state.chartLogScale ? "true" : "false");
      if (state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive()) {
        window.TightCoilKLine.applyLogScale(state.chartLogScale);
        return;
      }
      if (state.tvChart && typeof LightweightCharts !== "undefined" && LightweightCharts.PriceScaleMode) {
        state.tvChart.applyOptions({
          rightPriceScale: { mode: state.chartLogScale ? LightweightCharts.PriceScaleMode.Logarithmic : 0 },
        });
      }
    });
    function syncExpandedChartSize() {
      if (state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive()) {
        requestAnimationFrame(() => window.TightCoilKLine.resize());
        return;
      }
      const canvas = document.getElementById("tvChart");
      if (!canvas || !state.tvChart) return;
      requestAnimationFrame(() => {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(240, Math.floor(rect.width || canvas.clientWidth || document.documentElement.clientWidth));
        const h = Math.max(220, Math.floor(rect.height || canvas.clientHeight || (state.chartExpanded ? window.innerHeight - 92 : 420)));
        try {
          state.tvChart.applyOptions({
            width: w,
            height: h,
            rightPriceScale: { visible: true, borderVisible: true },
          });
          if (state.chartExpanded) {
            state.tvChart.timeScale().fitContent();
          }
        } catch (_) {}
      });
    }

    function ensureFsTopbar(card) {
      let bar = card.querySelector(".fs-chart-topbar");
      if (!bar) {
        bar = document.createElement("div");
        bar.className = "fs-chart-topbar";
        bar.innerHTML = `
          <div class="fs-tb-left">
            <span class="fs-sym" id="fsSymLabel">—</span>
            <span class="fs-px" id="fsPxLabel"></span>
            <span class="fs-chg" id="fsChgLabel"></span>
          </div>
          <div class="fs-tb-center">
            <button type="button" class="press btn-sm" data-fs-tf="15m">15m</button>
            <button type="button" class="press btn-sm" data-fs-tf="1h">1H</button>
            <button type="button" class="press btn-sm" data-fs-tf="1d">D</button>
            <button type="button" class="press btn-sm" data-fs-tf="1w">W</button>
          </div>
          <div class="fs-tb-right">
            <a class="fs-tv-link" id="fsTvLink" href="#" target="_blank" rel="noopener noreferrer">Live in TradingView &#8599;</a>
            <button type="button" class="fs-collapse-btn" id="fsCollapseBtn" title="Exit expanded view (Esc)">Collapse &times;</button>
          </div>
        `;
        card.insertBefore(bar, card.firstChild);
        bar.querySelector("#fsCollapseBtn")?.addEventListener("click", () => setChartExpanded(false));
        bar.querySelectorAll("[data-fs-tf]").forEach((tb) => {
          tb.addEventListener("click", () => {
            const tf = tb.getAttribute("data-fs-tf");
            if (tf && state.selectedSymbol) {
              selectSymbol(state.selectedSymbol, tf);
              setTimeout(syncFsTopbarMeta, 80);
            }
          });
        });
      }
      return bar;
    }

    function syncFsTopbarMeta() {
      const card = document.querySelector(".inspector-card");
      if (!card) return;
      const bar = ensureFsTopbar(card);
      const sym = String(state.selectedSymbol || "").trim().toUpperCase();
      const symEl = bar.querySelector("#fsSymLabel");
      const pxEl = bar.querySelector("#fsPxLabel");
      const chgEl = bar.querySelector("#fsChgLabel");
      const tvLink = bar.querySelector("#fsTvLink");
      if (symEl) symEl.textContent = sym || "—";
      const pxTxt = document.getElementById("inspectorPrice")?.textContent || "";
      const chgTxt = document.getElementById("inspectorChange")?.textContent || "";
      if (pxEl) pxEl.textContent = pxTxt;
      if (chgEl) {
        chgEl.textContent = chgTxt;
        chgEl.className = "fs-chg " + (chgTxt.includes("-") ? "down" : chgTxt.includes("+") ? "up" : "");
      }
      if (tvLink) {
        tvLink.href = sym ? `https://www.tradingview.com/chart/?symbol=NSE%3A${encodeURIComponent(sym)}` : "#";
      }
      const curTf = String(state.chartTf || "1d").toLowerCase();
      bar.querySelectorAll("[data-fs-tf]").forEach((tb) => {
        tb.classList.toggle("active", tb.getAttribute("data-fs-tf") === curTf);
      });
    }

    let _fsPlaceholder = null;
    function setChartExpanded(next) {
      state.chartExpanded = Boolean(next);
      const btn = document.getElementById("chartExpandToggle");
      if (btn) {
        btn.classList.toggle("active", state.chartExpanded);
        btn.setAttribute("aria-pressed", state.chartExpanded ? "true" : "false");
        btn.textContent = state.chartExpanded ? "Collapse" : "Expand";
      }
      const card = document.querySelector(".inspector-card");
      if (card) {
        if (state.chartExpanded) {
          ensureFsTopbar(card);
          syncFsTopbarMeta();
          // Portal directly to document.body so no ancestor transform/filter offsets position:fixed
          if (card.parentNode !== document.body) {
            _fsPlaceholder = document.createComment("fs-inspector-home");
            card.parentNode.insertBefore(_fsPlaceholder, card);
            document.body.appendChild(card);
          }
        } else if (_fsPlaceholder && _fsPlaceholder.parentNode) {
          _fsPlaceholder.parentNode.insertBefore(card, _fsPlaceholder);
          _fsPlaceholder.parentNode.removeChild(_fsPlaceholder);
          _fsPlaceholder = null;
        }
        card.classList.toggle("is-expanded", state.chartExpanded);
      }
      document.body.classList.toggle("is-chart-expanded", state.chartExpanded);
      syncExpandedChartSize();
      setTimeout(syncExpandedChartSize, 120);
    }
    state._setChartExpanded = setChartExpanded;

    document.getElementById("chartExpandToggle")?.addEventListener("click", () => {
      setChartExpanded(!state.chartExpanded);
    });
    window.addEventListener("resize", () => {
      if (state.chartExpanded) syncExpandedChartSize();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && window.TightCoilKLine && window.TightCoilKLine.getActiveTool && window.TightCoilKLine.getActiveTool()) {
        ev.stopImmediatePropagation();
        window.TightCoilKLine.setDrawingTool(null);
        return;
      }
      if (ev.key === "Escape" && state.chartExpanded) {
        setChartExpanded(false);
      }
    });
    document.getElementById("inspectorAlertBtn")?.addEventListener("click", () => {
      if (!state.selectedSymbol || !window.TightCoilAlerts) return;
      const on = window.TightCoilAlerts.toggleAlert(state.selectedSymbol, state.chartTf);
      syncInspectorAlertBtn();
      renderTables();
      renderWatchlistAlertsSection();
      announce(on ? `Breakout alert enabled for ${state.selectedSymbol}` : `Breakout alert removed for ${state.selectedSymbol}`);
    });

    function buildInspectorTradeDraft() {
      const sym = String(state.selectedSymbol || "").trim().toUpperCase();
      if (!sym) return null;
      const tfKey = String(state.chartTf || "1d").toLowerCase();
      const cached = state.chartDataCache.get(sym);
      const rawTfBars = cached && cached.timeframes ? (cached.timeframes[tfKey] || cached.timeframes[state.chartTf]) : null;
      const tfBars = unpackChartTf(rawTfBars);
      const evalRow = (tfBars && tfBars.eval)
        || (Array.isArray(state.evaluations)
          ? state.evaluations.find((r) => String(r.symbol || "").toUpperCase() === sym && String(r.timeframe || "").toLowerCase() === tfKey)
          : null);
      const lastCandle = tfBars && Array.isArray(tfBars.candles) && tfBars.candles.length
        ? tfBars.candles[tfBars.candles.length - 1]
        : null;
      const closePx = Number(evalRow?.close ?? lastCandle?.close ?? 0);
      const entryPx = Number(evalRow?.breakout_level ?? closePx) || closePx;
      const stopPx = Number(evalRow?.stop ?? evalRow?.coil_low ?? 0);
      const riskPs = (entryPx > 0 && stopPx > 0 && entryPx > stopPx) ? (entryPx - stopPx) : 0;
      const targetPx = Number(evalRow?.target_2r) > 0
        ? Number(Number(evalRow.target_2r).toFixed(2))
        : (riskPs > 0 ? Number((entryPx + 2 * riskPs).toFixed(2)) : "");
      return {
        symbol: sym,
        entry: entryPx ? Number(entryPx.toFixed(2)) : "",
        stop: stopPx ? Number(stopPx.toFixed(2)) : "",
        target: targetPx,
        setup: `Tight Coil (${tfKey.toUpperCase()})`,
      };
    }

    document.getElementById("inspectorSizeTradeBtn")?.addEventListener("click", () => {
      const draft = buildInspectorTradeDraft();
      if (!draft) return;
      window.__tcPendingToolsDraft = draft;
      closeChartDrawer(false);
      goTo("tools");
    });

    document.getElementById("inspectorLogTradeBtn")?.addEventListener("click", () => {
      const draft = buildInspectorTradeDraft();
      if (!draft) return;
      window.__tcPendingJournalDraft = draft;
      closeChartDrawer(false);
      goTo("journal");
    });

    document.getElementById("mobMoreHowItWorks")?.addEventListener("click", (e) => {
      closeMobileMoreSheet(false);
      openDrawer(document.getElementById("mobileMoreBtn") || e.currentTarget);
    });

    document.getElementById("mobSearchJump")?.addEventListener("click", () => {
      closeMobileMoreSheet(false);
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
        state._pushUrlNext = true;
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
    document.getElementById("toolbarUnivSelect")?.addEventListener("change", (e) => {
      setUniverse(e.target.value);
    });

    const syncChipBtn = (id, active) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle("active", Boolean(active));
      el.setAttribute("aria-pressed", active ? "true" : "false");
    };

    document.getElementById("tightOnlyToggle")?.addEventListener("click", () => {
      state.tightOnly = !state.tightOnly;
      state._pushUrlNext = true;
      syncChipBtn("tightOnlyToggle", state.tightOnly);
      renderTables();
    });
    document.getElementById("dryVolOnlyToggle")?.addEventListener("click", () => {
      state.dryVolOnly = !state.dryVolOnly;
      state._pushUrlNext = true;
      syncChipBtn("dryVolOnlyToggle", state.dryVolOnly);
      renderTables();
    });
    document.getElementById("starredOnlyToggle")?.addEventListener("click", () => {
      state.starredOnly = !state.starredOnly;
      state._pushUrlNext = true;
      syncChipBtn("starredOnlyToggle", state.starredOnly);
      renderTables();
      renderSignalsLog();
    });
    document.getElementById("leadingSectorsToggle")?.addEventListener("click", () => {
      state.leadingOnly = !state.leadingOnly;
      state._pushUrlNext = true;
      syncChipBtn("leadingSectorsToggle", state.leadingOnly);
      try { localStorage.setItem(LEADING_STORAGE_KEY, state.leadingOnly ? "1" : "0"); } catch (err) {}
      renderTables();
      renderSignalsLog();
    });
    document.getElementById("fnoOnlyToggle")?.addEventListener("click", () => {
      state.fnoOnly = !state.fnoOnly;
      syncChipBtn("fnoOnlyToggle", state.fnoOnly);
      renderTables();
    });
    document.getElementById("rsHighOnlyToggle")?.addEventListener("click", async () => {
      state.rsHighOnly = !state.rsHighOnly;
      syncChipBtn("rsHighOnlyToggle", state.rsHighOnly);
      if (state.rsHighOnly && !state.sectorMeta.rsMap) {
        try {
          const res = await fetch("data/sector/rs.json", { cache: "no-store" });
          const rsDoc = res.ok ? await res.json() : null;
          state.sectorMeta.rsMap = (rsDoc && rsDoc.stocks) || {};
        } catch (err) {
          state.sectorMeta.rsMap = null;
        }
      }
      renderTables();
    });
    document.getElementById("readyOnlyToggle")?.addEventListener("click", () => {
      state.readyOnly = !state.readyOnly;
      syncChipBtn("readyOnlyToggle", state.readyOnly);
      renderTables();
    });
    document.getElementById("multiTfOnlyToggle")?.addEventListener("click", () => {
      state.multiTfOnly = !state.multiTfOnly;
      syncChipBtn("multiTfOnlyToggle", state.multiTfOnly);
      renderTables();
    });
    document.getElementById("closestOnlyToggle")?.addEventListener("click", () => {
      state.closestOnly = !state.closestOnly;
      syncChipBtn("closestOnlyToggle", state.closestOnly);
      renderTables();
    });
    document.getElementById("fromCoilOnlyToggle")?.addEventListener("click", () => {
      state.fromCoilOnly = !state.fromCoilOnly;
      syncChipBtn("fromCoilOnlyToggle", state.fromCoilOnly);
      renderTables();
    });
    function syncAllFilterChips() {
      syncChipBtn("tightOnlyToggle", state.tightOnly);
      syncChipBtn("dryVolOnlyToggle", state.dryVolOnly);
      syncChipBtn("starredOnlyToggle", state.starredOnly);
      syncChipBtn("leadingSectorsToggle", state.leadingOnly);
      syncChipBtn("fnoOnlyToggle", state.fnoOnly);
      syncChipBtn("rsHighOnlyToggle", state.rsHighOnly);
      syncChipBtn("readyOnlyToggle", state.readyOnly);
      syncChipBtn("multiTfOnlyToggle", state.multiTfOnly);
      syncChipBtn("closestOnlyToggle", state.closestOnly);
      syncChipBtn("fromCoilOnlyToggle", state.fromCoilOnly);
      syncChipBtn("reentryOnlyToggle", state.reentryOnly);
      const bestBtn = document.getElementById("bestSetupsBtn");
      if (bestBtn) {
        bestBtn.classList.toggle("active", state.bestSetups);
        bestBtn.setAttribute("aria-pressed", state.bestSetups ? "true" : "false");
      }
    }
    document.getElementById("reentryOnlyToggle")?.addEventListener("click", () => {
      state.reentryOnly = !state.reentryOnly;
      syncChipBtn("reentryOnlyToggle", state.reentryOnly);
      renderTables();
    });
    document.getElementById("presetALeadersBtn")?.addEventListener("click", async () => {
      state.tightOnly = true;
      state.dryVolOnly = true;
      state.leadingOnly = true;
      state.rsHighOnly = true;
      state.fnoOnly = false;
      state.readyOnly = false;
      state.multiTfOnly = false;
      state.closestOnly = false;
      state.fromCoilOnly = false;
      state.bestSetups = true;
      if (!state.sectorMeta.rsMap) {
        try {
          const res = await fetch("data/sector/rs.json", { cache: "no-store" });
          const rsDoc = res.ok ? await res.json() : null;
          state.sectorMeta.rsMap = (rsDoc && rsDoc.stocks) || {};
        } catch (err) {}
      }
      syncAllFilterChips();
      renderTables();
      announce("Applied A+ Leaders preset");
    });
    document.getElementById("presetFnoSqueezeBtn")?.addEventListener("click", () => {
      state.tightOnly = true;
      state.dryVolOnly = false;
      state.leadingOnly = false;
      state.rsHighOnly = false;
      state.fnoOnly = true;
      state.readyOnly = true;
      state.multiTfOnly = false;
      state.closestOnly = false;
      state.fromCoilOnly = false;
      state.bestSetups = true;
      syncAllFilterChips();
      renderTables();
      announce("Applied F&O Squeeze preset");
    });
    document.getElementById("presetResetBtn")?.addEventListener("click", () => {
      state.tightOnly = false;
      state.dryVolOnly = false;
      state.starredOnly = false;
      state.leadingOnly = false;
      state.fnoOnly = false;
      state.rsHighOnly = false;
      state.readyOnly = false;
      state.multiTfOnly = false;
      state.closestOnly = false;
      state.fromCoilOnly = false;
      state.reentryOnly = false;
      state.bestSetups = false;
      state.sectorFilter = "ALL";
      state.industryFilter = "ALL";
      syncAllFilterChips();
      setSearchQuery("");
      announce("Reset scanner filters");
    });
    document.getElementById("visualGridToggle")?.addEventListener("click", () => {
      state.visualGrid = !state.visualGrid;
      syncChipBtn("visualGridToggle", state.visualGrid);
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
    document.getElementById("mobileHeaderSearchInput")?.addEventListener("input", (e) => setSearchQuery(e.target.value));

    document.querySelectorAll("#viewTabs .view-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.getAttribute("data-view");
        setNavActive(v);
        switchView(v, null, { pushHistory: true });
      });
    });

    const closeSidebarDrawer = () => {
      document.querySelector(".sidebar")?.classList.remove("drawer-open");
      document.getElementById("sidebarDrawerBackdrop")?.classList.add("hidden");
      document.getElementById("sidebarMenuBtn")?.setAttribute("aria-expanded", "false");
    };
    document.getElementById("sidebarMenuBtn")?.addEventListener("click", () => {
      const sb = document.querySelector(".sidebar");
      const open = sb?.classList.toggle("drawer-open");
      document.getElementById("sidebarDrawerBackdrop")?.classList.toggle("hidden", !open);
      document.getElementById("sidebarMenuBtn")?.setAttribute("aria-expanded", open ? "true" : "false");
    });
    document.getElementById("sidebarDrawerBackdrop")?.addEventListener("click", closeSidebarDrawer);
    document.getElementById("sidebarCloseBtn")?.addEventListener("click", closeSidebarDrawer);
    const closeMobileSearchBar = (restoreFocus) => {
      const bar = document.getElementById("mobileSearchBar");
      const btn = document.getElementById("mobileHeaderSearchBtn");
      if (bar && !bar.classList.contains("hidden")) {
        bar.classList.add("hidden");
        btn?.setAttribute("aria-expanded", "false");
        if (restoreFocus) btn?.focus();
      }
    };
    document.getElementById("mobileSearchCloseBtn")?.addEventListener("click", () => {
      if (state.search) setSearchQuery("");
      closeMobileSearchBar(true);
    });
    document.getElementById("mobileHeaderSearchInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeMobileSearchBar(true);
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeSidebarDrawer();
        closeMobileSearchBar(false);
      }
    });
    document.getElementById("mobileHeaderSearchBtn")?.addEventListener("click", () => {
      const bar = document.getElementById("mobileSearchBar");
      const inp = document.getElementById("mobileHeaderSearchInput");
      const btn = document.getElementById("mobileHeaderSearchBtn");
      if (bar && inp) {
        const willOpen = bar.classList.contains("hidden");
        bar.classList.toggle("hidden", !willOpen);
        btn?.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (willOpen) {
          inp.value = state.search || "";
          inp.focus();
        }
        return;
      }
      const mob = document.getElementById("mobileSearchInput");
      if (mob && mob.offsetParent !== null) {
        mob.scrollIntoView({ behavior: "smooth", block: "center" });
        mob.focus();
      } else {
        document.getElementById("searchInput")?.focus();
      }
    });

    document.querySelectorAll("#sidebarNav .nav-item, #sidebarNavMarket .nav-item, #sidebarNavTrading .nav-item, #sidebarNavHelp .nav-item, #mobileBottomNav .mnav-item[data-nav]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (typeof e.button === "number" && e.button !== 0)) return;
        e.preventDefault();
        closeSidebarDrawer();
        goTo(btn.getAttribute("data-nav"));
      });
    });

    document.getElementById("footerFaqLink")?.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (typeof e.button === "number" && e.button !== 0)) return;
      e.preventDefault();
      goTo("faq");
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
    document.querySelectorAll("[data-copy-tv]").forEach((btn) => {
      btn.addEventListener("click", () => copyTableTradingView(btn.getAttribute("data-copy-tv"), btn));
    });
    document.querySelectorAll("[data-dl-tv]").forEach((btn) => {
      btn.addEventListener("click", () => downloadTableTvTxt(btn.getAttribute("data-dl-tv")));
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

    ["showEmas", "showLevels", "showTargets", "showCoil", "showPivots", "showRsi", "showPocketVol", "showBoll", "showVwap", "showMacd", "showAtr", "showEvents"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", () => {
        renderChartLegend();
        if (!state.selectedSymbol) return;
        const payload = state.chartDataCache.get(state.selectedSymbol);
        if (payload) renderChart(payload);
      });
    });

    document.getElementById("klineChartType")?.addEventListener("change", (e) => {
      const val = e.target.value;
      if (window.TightCoilKLine && window.TightCoilKLine.isActive()) {
        window.TightCoilKLine.setChartType(val);
      }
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

    document.getElementById("shotBtn").addEventListener("click", async () => {
      if (state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive()) {
        const dataUrl = window.TightCoilKLine.getPictureDataUrl();
        if (!dataUrl) {
          announce("Could not export chart PNG");
          return;
        }
        const link = document.createElement("a");
        link.download = `${state.selectedSymbol || "chart"}_${state.chartTf}.png`;
        link.href = dataUrl;
        link.click();
        announce(`Exported ${link.download}`);
        return;
      }
      if (!state.tvChart || typeof state.tvChart.takeScreenshot !== "function") return;
      const canvas = await captureExpandedChartScreenshot();
      if (!canvas) return;
      const link = document.createElement("a");
      link.download = `${state.selectedSymbol || "chart"}_${state.chartTf}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
    });

    document.getElementById("shareCardBtn")?.addEventListener("click", exportShareCardPng);

    document.getElementById("copyLinkBtn")?.addEventListener("click", async (e) => {
      syncUrlState();
      const btn = e.currentTarget;
      const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
      const shareText = `${window.location.href}\n${disclaimer}`;
      try {
        await navigator.clipboard.writeText(shareText);
        const orig = btn.textContent;
        btn.textContent = "Link Copied";
        setTimeout(() => { btn.textContent = orig; }, 1600);
        window.TightCoilAlerts?.showToast?.("Link copied", disclaimer);
        announce("Copied shareable link with disclaimer");
      } catch (err) {
        announce("Copy failed");
      }
    });

    document.getElementById("breakoutsXSnapshotBtn")?.addEventListener("click", openBreakoutsXSnapshotModal);

    function setShortcutsModal(open) {
      const m = document.getElementById("shortcutsModal");
      if (!m) return;
      m.classList.toggle("hidden", !open);
      m.style.display = open ? "flex" : "none";
    }
    document.getElementById("shortcutsHelpBtn")?.addEventListener("click", () => setShortcutsModal(true));
    document.getElementById("shortcutsCloseBtn")?.addEventListener("click", () => setShortcutsModal(false));
    document.getElementById("shortcutsModal")?.addEventListener("click", (e) => {
      if (e.target && e.target.id === "shortcutsModal") setShortcutsModal(false);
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
        if (e.key === "?") {
          e.preventDefault();
          const m = document.getElementById("shortcutsModal");
          setShortcutsModal(Boolean(m && m.classList.contains("hidden")));
          return;
        }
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
        if (state.selectedSymbol && state.activeNav === "scanner") {
          const keyL = e.key.toLowerCase();
          if (keyL === "s") {
            e.preventDefault();
            toggleStar(state.selectedSymbol);
            return;
          }
          if (keyL === "a") {
            e.preventDefault();
            document.getElementById("inspectorAlertBtn")?.click();
            return;
          }
          if (keyL === "t") {
            e.preventDefault();
            document.getElementById("inspectorSizeTradeBtn")?.click();
            return;
          }
          if (keyL === "l") {
            e.preventDefault();
            document.getElementById("inspectorLogTradeBtn")?.click();
            return;
          }
        }
      }
      if (e.key === "Escape") {
        if (!document.getElementById("shortcutsModal")?.classList.contains("hidden")) {
          setShortcutsModal(false);
        } else if (!document.getElementById("mobileMoreSheet")?.classList.contains("hidden")) {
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

    // Back/forward button & horizontal swipe-right gesture closes chart drawer or restores full deep-link state
    window.addEventListener("popstate", () => {
      if (state._closingChartDrawer) {
        state._closingChartDrawer = false;
        return;
      }
      const insp = document.getElementById("chartInspectorSection");
      if (insp && insp.classList.contains("inspector-drawer-open") && !(history.state && history.state.chartDrawer)) {
        closeChartDrawer(true);
        return;
      }
      applyUrlParams(window.location.search, { fromPopstate: true });
      if (state.summary) {
        renderTables();
        renderSignalsLog();
      }
      if (state.selectedSymbol) {
        selectSymbol(state.selectedSymbol, state.chartTf, false);
      }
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
      const isScanFam = state.activeView === "scanner" || state.activeView === "signals" || state.activeView === "outcomes" || state.activeView === "alt_signals";
      const drawerOpen = Boolean(document.getElementById("chartInspectorSection")?.classList.contains("inspector-drawer-open"));
      const linkState = (isScanFam || drawerOpen) ? state : { ...state, selectedSymbol: "" };
      const q = (window.TightCoilAlerts && typeof window.TightCoilAlerts.buildDeepLinkSearch === "function")
        ? window.TightCoilAlerts.buildDeepLinkSearch(linkState)
        : "";
      const hash = state.activeView === "faq" && window.location.hash && window.location.hash.startsWith("#faq-")
        ? window.location.hash
        : "";
      const target = (q ? `${window.location.pathname}?${q}` : window.location.pathname) + hash;
      if (push && window.location.search !== (q ? `?${q}` : "")) {
        window.history.pushState({ view: state.activeView, nav: state.activeNav }, "", target);
      } else {
        window.history.replaceState(window.history.state, "", target);
      }
    } catch (e) {}
  }

  function applyUrlParams(searchOverride, opts) {
    const fromPopstate = Boolean(opts && opts.fromPopstate);
    try {
      const searchStr = searchOverride != null ? searchOverride : window.location.search;
      const parsed = (window.TightCoilAlerts && typeof window.TightCoilAlerts.parseDeepLinkParams === "function")
        ? window.TightCoilAlerts.parseDeepLinkParams(searchStr, { validViews: new Set([...ALL_VIEWS, "watchlist", "nearmisses"]) })
        : {};

      if (fromPopstate) {
        state.tf = "1d";
        state.chartTf = "1d";
        state.univ = "ALL";
        state.sectorFilter = "ALL";
        state.industryFilter = "ALL";
        state.tightOnly = false;
        state.dryVolOnly = false;
        state.starredOnly = false;
        state.leadingOnly = false;
        state.bestSetups = false;
        state.selectedSymbol = null;
      }

      if (parsed.tf) {
        state.tf = parsed.tf;
        state.chartTf = parsed.tf;
      }
      if (parsed.ctf) state.chartTf = parsed.ctf;
      if (parsed.univ) state.univ = parsed.univ;
      if (parsed.sector) state.sectorFilter = parsed.sector;
      if (parsed.industry) state.industryFilter = parsed.industry;
      if (typeof parsed.tight === "boolean") state.tightOnly = parsed.tight;
      if (typeof parsed.dry === "boolean") state.dryVolOnly = parsed.dry;
      if (typeof parsed.star === "boolean") state.starredOnly = parsed.star;
      if (typeof parsed.lead === "boolean") {
        state.leadingOnly = parsed.lead;
        try { localStorage.setItem(LEADING_STORAGE_KEY, state.leadingOnly ? "1" : "0"); } catch (err) {}
      }
      if (typeof parsed.best === "boolean") state.bestSetups = parsed.best;
      if (parsed.sym) state.selectedSymbol = parsed.sym;

      document.querySelectorAll("#tfTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tf") === state.tf));
      document.querySelectorAll("#univTabs .univ-item").forEach((b) => b.classList.toggle("active", b.getAttribute("data-univ") === state.univ));
      document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((b) => b.classList.toggle("active", b.getAttribute("data-muniv") === state.univ));
      const syncBtn = (id, on) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle("active", Boolean(on));
        el.setAttribute("aria-pressed", on ? "true" : "false");
      };
      const selEl = document.getElementById("toolbarUnivSelect");
      if (selEl && selEl.value !== state.univ) selEl.value = state.univ;
      syncBtn("tightOnlyToggle", state.tightOnly);
      syncBtn("dryVolOnlyToggle", state.dryVolOnly);
      syncBtn("starredOnlyToggle", state.starredOnly);
      syncBtn("leadingSectorsToggle", state.leadingOnly);
      syncBtn("bestSetupsBtn", state.bestSetups);

      const hashFaqId = window.location.hash && window.location.hash.startsWith("#faq-")
        ? window.location.hash.slice(5)
        : "";
      const hasSymLink = Boolean(new URLSearchParams(searchStr || "").get("sym"));
      const view = parsed.view || (hashFaqId ? "faq" : (hasSymLink ? "scanner" : "dashboard"));
      if (view && (ALL_VIEWS.has(view) || view === "watchlist" || view === "nearmisses")) {
        setNavActive(view);
        if (view === "watchlist" || view === "nearmisses") {
          switchView("scanner", view, { fromPopstate });
        } else {
          switchView(view, null, { fromPopstate, faqId: hashFaqId || undefined });
        }
      }
    } catch (e) {}
    state.urlReady = true;
  }

  function openBreakoutsXSnapshotModal() {
    document.getElementById("breakoutsXModal")?.remove();
    const tf = String(state.tf || "1d").toUpperCase();
    const bks = (state.renderedRows?.breakouts || []).slice(0, 8);
    const immMap = new Map();
    for (const tfKey of ["1w", "1d", "1h", "15m"]) {
      for (const r of (state.summary?.results?.[tfKey]?.watchlist || [])) {
        if (!String(r.universe || "").includes("F&O")) continue;
        const d = Number(r.dist_to_breakout_pct ?? 99);
        if (!Number.isFinite(d) || d > 0.5) continue;
        const sym = String(r.symbol || "").toUpperCase();
        const prev = immMap.get(sym);
        if (!prev || d < Number(prev.dist_to_breakout_pct ?? 99)) {
          immMap.set(sym, { ...r, _tf: tfKey.toUpperCase() });
        }
      }
    }
    const wls = Array.from(immMap.values())
      .sort((a, b) => Number(a.dist_to_breakout_pct ?? 99) - Number(b.dist_to_breakout_pct ?? 99))
      .slice(0, 6);
    const mm = state.marketMomentum?.latest || {};
    const mmScore = Number(mm.mm_score ?? state.summary?.market_momentum_score);
    const mmTxt = Number.isFinite(mmScore) ? `MM ${mmScore.toFixed(2)}` : "";
    const genIst = String(state.summary?.generated_at_ist || "").trim() || "-";

    const W = 1200, H = 675;
    const canvas = document.createElement("canvas");
    canvas.width = W * 2;
    canvas.height = H * 2;
    const c = canvas.getContext("2d");
    c.scale(2, 2);

    const INK = "#141414", PAPER = "#FAF6EE", CARD = "#FFFFFF", GREEN = "#0F8A5F", RED = "#D13B2B", AMBER = "#D97706", MUTED = "#5C5850";
    const rr = (x, y, w, h, r, fill, sh) => {
      if (sh) {
        c.fillStyle = INK;
        c.beginPath();
        c.roundRect(x + sh, y + sh, w, h, r);
        c.fill();
      }
      c.fillStyle = fill;
      c.strokeStyle = INK;
      c.lineWidth = 2.5;
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
      c.stroke();
    };

    c.fillStyle = PAPER;
    c.fillRect(0, 0, W, H);
    c.fillStyle = INK;
    c.font = "800 13px ui-monospace, monospace";
    c.fillText(`NSE TIGHT-COIL SCREENER  ·  ${genIst}`, 36, 42);
    c.font = "900 32px system-ui, sans-serif";
    c.fillText(`${tf} Breakouts & Setup Recap`, 36, 80);

    rr(W - 260, 26, 224, 52, 12, "#FEF3C7", 4);
    c.fillStyle = INK;
    c.font = "800 11px ui-monospace, monospace";
    c.fillText("ACTIVE SETUPS", W - 242, 46);
    c.font = "900 18px system-ui, sans-serif";
    c.fillText(`${(state.renderedRows?.breakouts || []).length} Breakouts${mmTxt ? ` · ${mmTxt}` : ""}`, W - 242, 68, 195);

    rr(36, 102, 740, 496, 14, CARD, 5);
    c.fillStyle = INK;
    c.font = "900 18px system-ui, sans-serif";
    c.fillText(`Top ${tf} Tight-Coil Breakouts`, 56, 136);
    c.font = "700 11px ui-monospace, monospace";
    c.fillStyle = MUTED;
    c.fillText("SYMBOL", 56, 166);
    c.fillText("CMP", 260, 166);
    c.fillText("CHG%", 370, 166);
    c.fillText("ENTRY", 465, 166);
    c.fillText("STOP", 565, 166);
    c.fillText("STATUS", 660, 166);

    if (!bks.length) {
      c.fillStyle = MUTED;
      c.font = "600 15px system-ui, sans-serif";
      c.fillText(`No ${tf} breakouts matched current filters.`, 56, 215);
    } else {
      bks.forEach((r, idx) => {
        const y = 204 + idx * 46;
        c.fillStyle = INK;
        c.font = "800 15px ui-monospace, monospace";
        c.fillText(String(r.symbol || ""), 56, y);
        c.font = "600 14px ui-monospace, monospace";
        c.fillText(`₹${Number(r.close || 0).toFixed(1)}`, 260, y);
        const chg = Number(r.pct_change || 0);
        c.fillStyle = chg >= 0 ? GREEN : RED;
        c.fillText(`${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`, 370, y);
        c.fillStyle = INK;
        c.fillText(`₹${Number(r.breakout_level || 0).toFixed(1)}`, 465, y);
        c.fillText(`₹${Number(r.stop || 0).toFixed(1)}`, 565, y);
        c.fillStyle = r.from_coil ? GREEN : AMBER;
        c.font = "700 12px ui-monospace, monospace";
        c.fillText(r.from_coil ? "FROM COIL" : (r.is_tight_coil ? "TIGHT" : "WIDE"), 660, y);
      });
    }

    rr(796, 102, 368, 496, 14, CARD, 5);
    c.fillStyle = INK;
    c.font = "900 18px system-ui, sans-serif";
    c.fillText("Imminent F&O Coils (<=0.5%)", 816, 136);
    if (!wls.length) {
      c.fillStyle = MUTED;
      c.font = "600 14px system-ui, sans-serif";
      c.fillText("No F&O coils within 0.5% right now.", 816, 180);
    } else {
      wls.forEach((w, idx) => {
        const y = 180 + idx * 64;
        c.fillStyle = INK;
        c.font = "800 15px ui-monospace, monospace";
        c.fillText(`🔥 ${w.symbol} (${w._tf || tf})`, 816, y);
        c.fillStyle = MUTED;
        c.font = "600 12px ui-monospace, monospace";
        c.fillText(`Dist ${Number(w.dist_to_breakout_pct || 0).toFixed(2)}% · Trig ₹${Number(w.breakout_level || 0).toFixed(1)} · ${w.readiness_score}/4`, 816, y + 20);
      });
    }

    c.fillStyle = MUTED;
    c.font = "800 13px ui-monospace, monospace";
    c.fillText("TradeMatrix · Tight-Coil NSE Screener", 36, 642);
    c.textAlign = "right";
    c.fillText("https://trade-matrix.pages.dev/  ·  @tradematricx", W - 36, 642);
    c.textAlign = "left";

    const dataUrl = canvas.toDataURL("image/png");
    const capLines = [
      `🚀 Tight-Coil NSE ${tf} Breakouts (${genIst})${mmTxt ? ` · ${mmTxt}` : ""}`,
      `━━━━━━━━━━━━━━━━━━━━`,
      ...(bks.length
        ? bks.slice(0, 6).map((r) => `• ${r.symbol}: ₹${Number(r.close || 0).toFixed(1)} (${Number(r.pct_change || 0) >= 0 ? "+" : ""}${Number(r.pct_change || 0).toFixed(2)}%) | SL ₹${Number(r.stop || 0).toFixed(1)}${r.from_coil ? " 🎯 From Coil" : ""}`)
        : [`No ${tf} breakouts matched filters.`]),
      ...(wls.length ? [`\n🔥 Imminent F&O Coils (<=0.5%): ${wls.map((w) => `${w.symbol} (${Number(w.dist_to_breakout_pct).toFixed(2)}%)`).join(", ")}`] : []),
      ``,
      `🔎 Live Screener: https://trade-matrix.pages.dev/`,
      `📲 Telegram: https://t.me/tradematricx`,
    ];
    const caption = capLines.join("\n");

    const copyImg = () => new Promise((resolve) => {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined" || !canvas.toBlob) return resolve(false);
      canvas.toBlob((blob) => {
        if (!blob) return resolve(false);
        navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(() => resolve(true)).catch(() => resolve(false));
      }, "image/png");
    });

    const modal = document.createElement("div");
    modal.id = "breakoutsXModal";
    modal.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML = `
      <div class="card-frame sd-panel-pad" style="max-width:760px;width:100%;max-height:92vh;overflow:auto;background:var(--paper, #faf6ee);color:var(--ink, #141414);">
        <div class="sd-sub-head" style="margin-bottom:10px;">
          <strong>Breakouts X / Twitter Snapshot (1200×675)</strong>
          <button type="button" class="press btn-sm" id="bkXCloseBtn">Close</button>
        </div>
        <img src="${dataUrl}" alt="Breakouts X Snapshot" style="width:100%;height:auto;border:1.5px solid var(--edge);border-radius:10px;display:block;margin-bottom:12px;" />
        <label class="hint" style="display:block;margin-bottom:4px;">Ready-to-post X caption. Click <strong>Copy Image</strong> or <strong>Post on X</strong>, then press <strong>Ctrl+V</strong> in X to attach the PNG:</label>
        <textarea id="bkXCaptionBox" rows="9" style="width:100%;font-family:var(--mono);font-size:12px;padding:8px;border:1.5px solid var(--edge);border-radius:8px;background:var(--paper, #faf6ee);color:var(--ink);margin-bottom:10px;">${esc(caption)}</textarea>
        <div class="card-actions" style="justify-content:flex-end;">
          <button type="button" class="press btn-sm" id="bkXCopyImgBtn">Copy Image (PNG)</button>
          <button type="button" class="press btn-sm" id="bkXCopyBtn">Copy Caption</button>
          <a class="press btn-sm" id="bkXDownloadBtn" href="${dataUrl}" download="tradematrix-breakouts-${esc(tf.toLowerCase())}-x.png" style="text-decoration:none;">Download PNG</a>
          <a class="press btn-sm" id="bkXPostBtn" target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(caption)}" style="text-decoration:none;background:var(--ink);color:var(--paper);">Post on X &rarr;</a>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.remove(); });
    modal.querySelector("#bkXCloseBtn")?.addEventListener("click", () => modal.remove());
    modal.querySelector("#bkXCopyImgBtn")?.addEventListener("click", async () => {
      const ok = await copyImg();
      announce(ok ? "Copied PNG image — press Ctrl+V in X to attach" : "Clipboard image copy blocked; use Download PNG");
    });
    modal.querySelector("#bkXPostBtn")?.addEventListener("click", () => { copyImg(); });
    modal.querySelector("#bkXCopyBtn")?.addEventListener("click", () => {
      const txt = modal.querySelector("#bkXCaptionBox")?.value || caption;
      navigator.clipboard?.writeText(txt).then(() => announce("Copied X/Twitter caption to clipboard")).catch(() => {});
    });
  }

  async function captureExpandedChartScreenshot() {
    if (state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive()) {
      return window.TightCoilKLine.takeScreenshotCanvas();
    }
    if (!state.tvChart || typeof state.tvChart.takeScreenshot !== "function") return null;
    const wasExpanded = Boolean(state.chartExpanded);
    const canvasEl = document.getElementById("tvChart");
    const prevW = canvasEl ? canvasEl.clientWidth : 0;
    const prevH = canvasEl ? canvasEl.clientHeight : 0;
    const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

    if (!wasExpanded && typeof state._setChartExpanded === "function") {
      state._setChartExpanded(true);
      await waitFrame();
      await new Promise((r) => setTimeout(r, 180));
      await waitFrame();
    } else {
      await waitFrame();
    }

    let shot = null;
    try {
      shot = state.tvChart.takeScreenshot();
    } finally {
      if (!wasExpanded && typeof state._setChartExpanded === "function") {
        state._setChartExpanded(false);
        await waitFrame();
        if (prevW > 0 && prevH > 0) {
          try {
            state.tvChart.applyOptions({ width: Math.floor(prevW), height: Math.floor(prevH) });
          } catch (_) {}
        }
      }
    }
    return shot;
  }

  async function exportShareCardPng() {
    const klineActive = state.chartEngine === "kline" && window.TightCoilKLine && window.TightCoilKLine.isActive();
    if ((!klineActive && (!state.tvChart || typeof state.tvChart.takeScreenshot !== "function")) || !state.selectedSymbol) return;
    await loadScriptOnce("app/share-card.js?v=20261212a");
    if (window.TightCoilShareCard && typeof window.TightCoilShareCard.exportShareCardPng === "function") {
      const expandedShot = await captureExpandedChartScreenshot();
      const chartArg = expandedShot
        ? Object.assign(Object.create(state.tvChart || {}), { takeScreenshot: () => expandedShot })
        : state.tvChart;
      window.TightCoilShareCard.exportShareCardPng({
        tvChart: chartArg,
        selectedSymbol: state.selectedSymbol,
        payload: state.chartDataCache.get(state.selectedSymbol),
        chartTf: state.chartTf,
        theme: state.theme,
        summary: state.summary,
        fmtNum,
        announce,
      });
    }
  }

  async function loadSummary(isPoll) {
    const errEl = document.getElementById("loadErrorBanner");
    try {
      const resp = await fetch("data/summary.json", { cache: "no-store", credentials: "omit" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.summary = await resp.json();
      try {
        if (state.summary.generated_at_ist) localStorage.setItem(LAST_GOOD_KEY, state.summary.generated_at_ist);
      } catch (e) {}
      errEl?.classList.add("hidden");
      renderTopAndHero();
      renderTables();
      renderDataCheckFooter(false);
      if (state.selectedSymbol && !state.chartDataCache.has(state.selectedSymbol) && !state.chartFetchPromises.has(state.selectedSymbol)) {
        selectSymbol(state.selectedSymbol, state.chartTf, false);
      }
      renderSignalsLog();
      renderOutcomesView();
      renderWatchlistAlertsSection();
      if (faqState.loaded && faqState.data) renderFaqView();
      checkBreakoutNotifications(Boolean(isPoll));
      window.TightCoilAlerts?.evaluateAlerts?.(state.summary, {
        notifyEnabled: state.notifyEnabled,
        onInspect: (sym, tf) => selectSymbol(sym, tf || state.tf, true),
      });
      if (!isPoll) {
        initDelayedSnapshotPoller();
      }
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
        [
          ["breakoutTable", "breakouts"],
          ["watchlistTable", "coiling watchlist"],
          ["nearMissTable", "near misses"],
          ["signalsTable", "signals log"],
          ["forwardTradesTable", "track record ledger"],
          ["outcomesTable", "track record outcomes"],
        ].forEach(([tblId, thing]) => {
          const tbl = document.getElementById(tblId);
          if (!tbl) return;
          tbl.innerHTML = `<tbody><tr><td class="empty-row"><div class="empty-state-box"><strong>Couldn't load ${esc(thing)} (${esc(err.message)})</strong><div style="margin-top:8px;"><button type="button" class="press btn-sm tc-retry-summary">Retry</button></div></div></td></tr></tbody>`;
          tbl.querySelector(".tc-retry-summary")?.addEventListener("click", () => loadSummary(false));
        });
        destroyChart();
        const chartEl = document.getElementById("tvChart");
        if (chartEl) {
          chartEl.innerHTML = `<div class="empty-state-box" style="margin:24px;"><strong>Couldn't load chart summary (${esc(err.message)})</strong><div style="margin-top:8px;"><button type="button" class="press btn-sm" id="retryChartSummaryBtn">Retry</button></div></div>`;
          chartEl.querySelector("#retryChartSummaryBtn")?.addEventListener("click", () => loadSummary(false));
        }
      }
      if (errEl) {
        errEl.classList.remove("hidden");
        errEl.innerHTML = `<div><strong>Couldn't load summary data (${esc(err.message)})</strong>${lastGood ? `<div class="hint">Last good data: ${esc(lastGood)}</div>` : ""}</div><button type="button" class="btn-outline" id="retryLoadBtn">Retry</button>`;
        document.getElementById("retryLoadBtn")?.addEventListener("click", () => loadSummary(false));
      }
      announce(`Failed to load summary.json: ${err.message}`);
    }
  }

  let _delayedPoller = null;
  let _delayedPollerInitStarted = false;

  async function initDelayedSnapshotPoller() {
    if (_delayedPollerInitStarted || !window.TightCoilSnapshotPoller) return;
    _delayedPollerInitStarted = true;
    try {
      const resp = await fetch("data/snapshot_config.json", { cache: "no-store", credentials: "omit" });
      if (!resp.ok) return;
      const cfg = await resp.json();
      if (!cfg || !cfg.PUBLIC_DELAYED_ENABLED || !String(cfg.snapshot_base_url || "").trim()) {
        return; // Flag OFF: keep exact current static behavior
      }
      _delayedPoller = window.TightCoilSnapshotPoller.createSnapshotPoller({
        config: cfg,
        initialSummary: state.summary,
        onUpdate: (merged, meta) => {
          state.summary = merged;
          const badge = document.getElementById("setupStatusBadge");
          if (badge && window.TightCoilStatusBadge) {
            window.TightCoilStatusBadge.renderStatusElement(badge, {
              state: meta.snapshotStatus === "STALE" ? "STALE" : "DELAYED",
              provider: "Yahoo Finance",
              asOf: merged.data_as_of_ist || merged.generated_at_ist || "",
              delayMinutes: cfg.delay_seconds ? Math.round(Number(cfg.delay_seconds) / 60) : 6,
            });
          }
          renderTopAndHero();
          if (meta.changedCount > 0) {
            renderTables();
            renderSignalsLog();
          }
        },
        onError: (_err, meta) => {
          if (meta && meta.lastGood) {
            state.summary = meta.lastGood;
            state.summary.status = meta.snapshotStatus || "STALE";
            const badge = document.getElementById("setupStatusBadge");
            if (badge && window.TightCoilStatusBadge && meta.snapshotStatus === "STALE") {
              window.TightCoilStatusBadge.renderStatusElement(badge, {
                state: "STALE",
                provider: "Yahoo Finance",
                asOf: state.summary.data_as_of_ist || state.summary.generated_at_ist || "",
              });
            }
          }
        },
      });
      await _delayedPoller.pollOnce();
      _delayedPoller.start();
    } catch (e) {
      // Non-blocking fallback to static summary.json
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
    state.lastPromotions = promos;
    const tgSlot = document.getElementById("promoBannerSlot");
    const spSlot = document.getElementById("sponsorStripSlot");
    const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : "");

    if (tgSlot) {
      const tg = promos && promos.telegram;
      let dismissed = false;
      try { dismissed = localStorage.getItem(`tightcoil-dismiss-${(tg && tg.id) || "tg"}`) === "1"; } catch (e) {}
      const tgUrl = tg && safeUrl(tg.url);
      if (tg && tg.enabled && tgUrl && !dismissed) {
        const id = tg.id || "tg-tradematricx";
        const titleTxt = tg.title || "Tight-Coil alerts";
        const subTxt = tg.subtitle || "Breakouts on 1W, 1D, 1H and 15M, plus a daily close wrap. Free on Telegram.";
        const sigs = (state.summary && Array.isArray(state.summary.recent_signals) && state.summary.recent_signals) || [];
        const newest = sigs[0];
        const lastAlertLabel = window.TightCoilAlerts && typeof window.TightCoilAlerts.formatLastAlertLabel === "function"
          ? window.TightCoilAlerts.formatLastAlertLabel(newest)
          : "";

        tgSlot.className = "promo-banner-slot";
        tgSlot.innerHTML = `
          <div class="tg-strip-card" role="region" aria-label="Telegram alerts">
            <div class="tg-strip-main">
              <div class="tg-strip-left">
                <svg width="36" height="36" viewBox="0 0 64 64" aria-hidden="true" class="tg-strip-logo tc-logo-mark">
                  <rect x="1.0" y="1.0" width="62.0" height="62.0" rx="14" fill="#FFD23F" stroke="#15130F" stroke-width="2" class="tc-logo-box"/>
                  <g transform="translate(-2 2)">
                    <path d="M8 12L34 29M8 52L34 35" fill="none" stroke="#15130F" stroke-width="2.4" stroke-linecap="round" class="tc-logo-stroke"/>
                    <rect x="11" y="18.0" width="4" height="28" rx="1" fill="#15130F" class="tc-logo-fill"/>
                    <rect x="17" y="22.0" width="4" height="20" rx="1" fill="#15130F" class="tc-logo-fill"/>
                    <rect x="23" y="26.0" width="4" height="12" rx="1" fill="#15130F" class="tc-logo-fill"/>
                    <rect x="29" y="29.5" width="4" height="5" rx="1" fill="#15130F" class="tc-logo-fill"/>
                    <path d="M40 24V46" stroke="#15130F" stroke-width="1.8" stroke-linecap="round" class="tc-logo-stroke"/>
                    <rect x="38" y="28" width="4" height="12" rx="1" fill="#B7F34A" stroke="#15130F" stroke-width="1.4"/>
                    <path d="M52 8l8 10h-5.5v22h-5V18H44z" fill="#B7F34A" stroke="#15130F" stroke-width="1.8" stroke-linejoin="round"/>
                  </g>
                </svg>
                <div class="tg-strip-copy">
                  <div class="tg-strip-title-row">
                    <strong class="tg-strip-title">${esc(titleTxt)}</strong>
                    <strong class="tg-mob-title">Free alerts on Telegram</strong>
                    ${lastAlertLabel ? `<span class="tg-last-pill"><span class="tg-last-dot" aria-hidden="true"></span>${esc(lastAlertLabel)}</span>` : ""}
                  </div>
                  <p class="tg-strip-sub">${esc(subTxt)}</p>
                </div>
              </div>
              <div class="tg-strip-actions">
                <a href="${esc(tgUrl)}" target="_blank" rel="noopener noreferrer" class="press tg-join-btn" data-track-promo="${esc(id)}">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
                  <span class="tg-join-full">Join the channel</span>
                  <span class="tg-join-short">Join</span>
                </a>
                <button type="button" class="press tg-dismiss-btn" id="dismissPromoBannerBtn" aria-label="Dismiss announcement">&times;</button>
              </div>
            </div>
          </div>`;

        tgSlot.querySelector("[data-track-promo]")?.addEventListener("click", () => trackPromoEvent("click", id));
        document.getElementById("dismissPromoBannerBtn")?.addEventListener("click", () => {
          try { localStorage.setItem(`tightcoil-dismiss-${id}`, "1"); } catch (e) {}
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
    getSelectedSymbol: () => state.selectedSymbol,
    unpackChartTf,
    getSectorMeta: () => state.sectorMeta,
    getSectorMap: () => state.sectorMeta.sectorMap,
    loadScriptOnce,
    fetchSectorJson,
    getSectorInfoForSymbol,
    getIndustryInfoForSymbol,
    isTop7SectorRow,
    selectSymbol: (sym, tf) => selectSymbol(sym, tf || state.tf, true),
    closeChartDrawer,
    openSectorFocus,
    filterScannerByIndustry,
    jumpToScannerIndustry: filterScannerByIndustry,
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

  // ---- FAQ View & JSON-LD ----
  const faqState = {
    loaded: false,
    loading: false,
    error: "",
    data: null,
    category: "All",
    query: "",
    openId: "",
  };

  function injectFaqJsonLd(data) {
    if (!data || !Array.isArray(data.items) || !data.items.length) return;
    let el = document.getElementById("faqJsonLd");
    if (!el) {
      el = document.createElement("script");
      el.type = "application/ld+json";
      el.id = "faqJsonLd";
      document.head.appendChild(el);
    }
    const ld = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: data.items.map((item) => ({
        "@type": "Question",
        name: String(item.question || ""),
        acceptedAnswer: {
          "@type": "Answer",
          text: String(item.answer || ""),
        },
      })),
    };
    el.textContent = JSON.stringify(ld);
  }

  function scrollToFaqItem(id) {
    if (!id) return;
    const row = document.getElementById(`faq-${id}`);
    if (!row) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }

  async function ensureFaqLoadedAndRender(targetId) {
    const host = document.getElementById("faqView");
    if (!host) return;
    if (targetId) {
      faqState.openId = targetId;
      faqState.category = "All";
      faqState.query = "";
    }
    if (faqState.loaded && faqState.data) {
      renderFaqView();
      if (targetId) scrollToFaqItem(targetId);
      return;
    }
    if (faqState.loading) return;
    faqState.loading = true;
    faqState.error = "";
    host.innerHTML = `<div class="sec-block"><div class="skeleton skeleton-line-lg"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div></div>`;
    try {
      const resp = await fetch("data/faq.json?v=20261214a", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      faqState.data = data;
      faqState.loaded = true;
      if (!faqState.openId && window.location.hash && window.location.hash.startsWith("#faq-")) {
        faqState.openId = window.location.hash.slice(5);
      }
      renderFaqView();
      if (faqState.openId) scrollToFaqItem(faqState.openId);
    } catch (err) {
      faqState.error = err.message || "Failed to load FAQ";
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box"><strong>Could not load FAQ (${esc(faqState.error)})</strong><div style="margin-top:8px;"><button type="button" class="press btn-sm" id="retryFaqBtn">Retry</button></div></div></div>`;
      host.querySelector("#retryFaqBtn")?.addEventListener("click", () => {
        faqState.loaded = false;
        ensureFaqLoadedAndRender(targetId);
      });
    } finally {
      faqState.loading = false;
    }
  }

  function renderFaqView() {
    const host = document.getElementById("faqView");
    if (!host || !faqState.data) return;
    const items = (window.TightCoilAlerts && typeof window.TightCoilAlerts.resolveFaqItems === "function")
      ? window.TightCoilAlerts.resolveFaqItems(faqState.data, state.summary)
      : (Array.isArray(faqState.data.items) ? faqState.data.items : []);
    injectFaqJsonLd({ ...faqState.data, items });
    const reviewed = faqState.data.reviewed || "";
    const categories = ["All", "Getting started", "Setups", "Data", "Alerts", "Risk"];
    const q = faqState.query.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (faqState.category !== "All" && item.category !== faqState.category) return false;
      if (!q) return true;
      return (
        String(item.question || "").toLowerCase().includes(q) ||
        String(item.answer || "").toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q)
      );
    });

    const tgUrl = (state.lastPromotions && state.lastPromotions.telegram && state.lastPromotions.telegram.url) || "https://t.me/tradematricx";

    host.innerHTML = `
      <section class="faq-layout" aria-label="Frequently Asked Questions">
        <div class="faq-main">
          <div class="faq-header">
            <span class="faq-help-tag">HELP</span>
            <h1 class="faq-title">Questions, <span class="faq-highlight">answered.</span></h1>
            <p class="faq-subtitle">Plain-English answers on Tight-Coil setups, delayed NSE data, alerts, and risk.</p>
          </div>

          <div class="faq-search-bar">
            <label class="sr-only" for="faqSearchInput">Search FAQ questions and answers</label>
            <div class="search-field faq-search-field">
              <svg class="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.34-4.34"/></svg>
              <input type="search" id="faqSearchInput" placeholder="Search questions or keywords..." value="${esc(faqState.query)}" autocomplete="off" />
              ${faqState.query ? `<button type="button" class="faq-search-clear" id="faqSearchClearBtn" aria-label="Clear FAQ search">&times;</button>` : ""}
            </div>
          </div>

          <div class="faq-cats" role="group" aria-label="FAQ categories">
            ${categories.map((cat) => {
              const active = faqState.category === cat;
              return `<button type="button" class="press faq-cat-btn${active ? " active" : ""}" data-faq-cat="${esc(cat)}" aria-pressed="${active ? "true" : "false"}">${esc(cat)}</button>`;
            }).join("")}
          </div>

          <div class="faq-accordion-card">
            ${filtered.length ? filtered.map((item) => {
              const isOpen = faqState.openId === item.id;
              const btnId = `faqBtn-${item.id}`;
              const panelId = `faqPanel-${item.id}`;
              return `
                <div class="faq-item${isOpen ? " is-open" : ""}" id="faq-${esc(item.id)}">
                  <button type="button" class="faq-q-btn" id="${esc(btnId)}" aria-expanded="${isOpen ? "true" : "false"}" aria-controls="${esc(panelId)}" data-faq-id="${esc(item.id)}">
                    <span class="faq-q-meta">
                      <span class="faq-q-cat">${esc(item.category)}</span>
                      <span class="faq-q-text">${esc(item.question)}</span>
                    </span>
                    <span class="faq-plus-box" aria-hidden="true">${isOpen ? "&minus;" : "+"}</span>
                  </button>
                  <div class="faq-a-panel${isOpen ? "" : " hidden"}" id="${esc(panelId)}" role="region" aria-labelledby="${esc(btnId)}">
                    <p class="faq-a-text">${esc(item.answer)}</p>
                    <div class="faq-a-foot">
                      <button type="button" class="press btn-sm faq-copy-btn" data-faq-copy="${esc(item.id)}">Copy link</button>
                    </div>
                  </div>
                </div>
              `;
            }).join("") : `
              <div class="faq-empty">
                <p>No matches found${faqState.query ? ` for "${esc(faqState.query)}"` : ""}.</p>
                <button type="button" class="press btn-sm" id="faqClearFiltersBtn">Clear search &amp; filters</button>
              </div>
            `}
          </div>

          ${reviewed ? `<p class="faq-reviewed">Last reviewed ${esc(reviewed)}</p>` : ""}
        </div>

        <aside class="faq-aside" aria-label="Help resources and data status key">
          <div class="faq-side-card">
            <h2 class="faq-side-title">Still stuck?</h2>
            <p class="faq-side-text">Get breakout alerts, pre-market digests, and daily wraps on Telegram.</p>
            <a href="${esc(tgUrl)}" target="_blank" rel="noopener noreferrer" class="press tg-join-btn faq-tg-btn">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
              <span>Join the channel</span>
            </a>
          </div>

          <div class="faq-side-card faq-advice-box">
            <h2 class="faq-side-title">Not investment advice</h2>
            <p class="faq-side-text">Tight-Coil is strictly an educational screener, not a SEBI-registered adviser. Always verify live prices on your broker or NSE.</p>
          </div>

          <div class="faq-side-card">
            <h2 class="faq-side-title">Data status key</h2>
            <ul class="faq-status-list">
              <li><span class="faq-st-chip is-delayed">DELAYED</span><span>Yahoo Finance bars refreshed every 30m in market hours.</span></li>
              <li><span class="faq-st-chip is-static">STATIC</span><span>Pre-built JSON snapshot served from edge CDN.</span></li>
              <li><span class="faq-st-chip is-stale">STALE</span><span>Snapshot older than expected or last scan failed.</span></li>
            </ul>
          </div>
        </aside>
      </section>
    `;

    const searchInput = host.querySelector("#faqSearchInput");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        const val = e.target.value;
        const pos = e.target.selectionStart;
        faqState.query = val;
        renderFaqView();
        const nextInput = document.getElementById("faqSearchInput");
        if (nextInput) {
          nextInput.focus();
          try { nextInput.setSelectionRange(pos, pos); } catch (err) {}
        }
      });
    }

    host.querySelector("#faqSearchClearBtn")?.addEventListener("click", () => {
      faqState.query = "";
      renderFaqView();
      document.getElementById("faqSearchInput")?.focus();
    });

    host.querySelector("#faqClearFiltersBtn")?.addEventListener("click", () => {
      faqState.query = "";
      faqState.category = "All";
      renderFaqView();
      document.getElementById("faqSearchInput")?.focus();
    });

    host.querySelectorAll("[data-faq-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        faqState.category = btn.getAttribute("data-faq-cat") || "All";
        renderFaqView();
      });
    });

    host.querySelectorAll(".faq-q-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-faq-id") || "";
        const nextOpen = faqState.openId === id ? "" : id;
        faqState.openId = nextOpen;
        const nextHash = nextOpen ? `#faq-${nextOpen}` : "";
        try {
          const base = `${window.location.pathname}${window.location.search}`;
          window.history.replaceState(window.history.state, "", base + nextHash);
        } catch (err) {}
        renderFaqView();
        document.getElementById(`faqBtn-${id}`)?.focus();
      });
    });

    host.querySelectorAll("[data-faq-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-faq-copy") || "";
        const url = `${window.location.origin}${window.location.pathname}?view=faq#faq-${id}`;
        try {
          await navigator.clipboard.writeText(url);
          btn.textContent = "Copied!";
          setTimeout(() => { btn.textContent = "Copy link"; }, 1400);
        } catch (err) {
          btn.textContent = "Copy failed";
          setTimeout(() => { btn.textContent = "Copy link"; }, 1400);
        }
      });
    });
  }

  window.addEventListener("hashchange", () => {
    if (window.location.hash && window.location.hash.startsWith("#faq-")) {
      const id = window.location.hash.slice(5);
      if (state.activeView !== "faq") {
        goTo("faq", { faqId: id, pushHistory: false });
      } else {
        faqState.openId = id;
        faqState.category = "All";
        faqState.query = "";
        renderFaqView();
        scrollToFaqItem(id);
      }
    }
  });

  async function loadMarketBanner() {
    const el = document.getElementById("marketBannerBar");
    if (!el) return;
    try {
      const r = await fetch("data/market_banner.json", { cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      const reg = String(d.regime || "Unknown");
      const cls = reg === "Strong" ? "is-strong" : reg === "Weak" ? "is-weak" : "is-mixed";
      const e50 = d.pct_above_ema50 != null ? `${Number(d.pct_above_ema50).toFixed(1)}%` : "N/A";
      const e200 = d.pct_above_ema200 != null ? `${Number(d.pct_above_ema200).toFixed(1)}%` : "N/A";
      const mmTxt = d.mm_today != null ? `MM ${Number(d.mm_today).toFixed(2)}${d.mm_zone ? ` (${esc(d.mm_zone)})` : ""}` : "";
      el.innerHTML = `<span class="mb-badge ${cls}">Market: ${esc(reg.toUpperCase())}</span>` +
        `<span class="mb-stat"><b>&gt; EMA 50:</b> ${esc(e50)}${d.total_ema50 ? ` <small>(${d.above_ema50_count}/${d.total_ema50})</small>` : ""}</span>` +
        `<span class="mb-stat"><b>&gt; EMA 200:</b> ${esc(e200)}${d.total_ema200 ? ` <small>(${d.above_ema200_count}/${d.total_ema200})</small>` : ""}</span>` +
        (mmTxt ? `<span class="mb-stat">${mmTxt}</span>` : "") +
        `<span class="mb-asof">As of ${esc(d.asof || "—")}</span>`;
      el.classList.remove("hidden");
    } catch (e) {}
  }

  function setupPwaAndOfflineBanner() {
    const banner = document.getElementById("offlineBanner");
    const syncOfflineUi = () => {
      if (!banner) return;
      if (navigator.onLine) {
        banner.classList.add("hidden");
        banner.textContent = "";
      } else {
        const dtTxt = (state.summary && (state.summary.generated_at_ist || state.summary.daily_summary_date))
          || (() => { try { return localStorage.getItem(LAST_GOOD_KEY) || "unknown date"; } catch (e) { return "unknown date"; } })();
        banner.textContent = `Offline mode — showing last cached data from ${dtTxt}.`;
        banner.classList.remove("hidden");
      }
    };
    window.addEventListener("online", syncOfflineUi);
    window.addEventListener("offline", syncOfflineUi);
    syncOfflineUi();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js", { scope: "./" })
        .then((reg) => {
          reg.addEventListener("updatefound", () => {
            const nw = reg.installing;
            if (!nw) return;
            nw.addEventListener("statechange", () => {
              if (nw.state === "installed" && navigator.serviceWorker.controller) {
                nw.postMessage({ type: "SKIP_WAITING" });
              }
            });
          });
        })
        .catch(() => {});
    }
  }

  async function init() {
    loadMarketBanner();
    setupPwaAndOfflineBanner();
    window.TightCoilAlerts?.migrateSectorDeskStorage?.();
    loadPosInputs();
    loadStarred();
    try {
      if (localStorage.getItem(LEADING_STORAGE_KEY) === "1") {
        state.leadingOnly = true;
        const leadEl = document.getElementById("leadingSectorsToggle");
        if (leadEl) {
          leadEl.classList.add("active");
          leadEl.setAttribute("aria-pressed", "true");
        }
      }
    } catch (e) {}
    try {
      state.notifyEnabled = localStorage.getItem(NOTIFY_STORAGE_KEY) === "on" && typeof Notification !== "undefined" && Notification.permission === "granted";
    } catch (e) {}
    syncNotifyBtn();
    applyTheme(readSavedTheme(), false);
    wireControls();
    enhanceTabs();
    applyUrlParams();
    renderChartLegend();
    const inspSection = document.getElementById("chartInspectorSection");
    if (inspSection && typeof IntersectionObserver === "function") {
      const obs = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          state.inspectorViewed = true;
          obs.disconnect();
          if (state.selectedSymbol) {
            const payload = state.chartDataCache.get(state.selectedSymbol);
            const tfObj = payload && payload.timeframes && payload.timeframes[state.chartTf];
            if (tfObj) updateInspectorSectorBlock(state.selectedSymbol, tfObj.eval, false);
          }
        }
      }, { threshold: 0.05 });
      obs.observe(inspSection);
    }
    initGoogleAnalyticsIfSet();
    trackPromoEvent("visit");
    loadPromotions();
    await loadSummary(false);
    ensureAltSignalsLoadedAndRender();
    loadSectorMetaLight();
    loadAndRenderSectorBursts();
    initQuotesStrip();
    setInterval(() => loadSummary(true), 5 * 60 * 1000);
    document.getElementById("dataCheckFooter")?.addEventListener("toggle", (e) => {
      if (e.target && e.target.open) renderDataCheckFooter(true);
    });
  }

  async function loadAndRenderSectorBursts() {
    const host = document.getElementById("sectorBurstStrip");
    if (!host) return;
    try {
      const res = await fetch(`data/sector_burst.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      const doc = await res.json();
      const bursts = doc && Array.isArray(doc.bursts) ? doc.bursts : [];
      state.sectorBursts = doc;
      if (!bursts.length || state.activeView !== "scanner") {
        host.classList.add("hidden");
        return;
      }
      const badgeTxt = doc.state === "FINAL" ? "FINAL" : "DELAYED";
      host.innerHTML = `
        <details class="card-frame" style="padding:8px 12px;" open>
          <summary style="cursor:pointer;font-size:12.5px;font-weight:800;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span>&#128293; Group Movers &amp; Sector Bursts (${bursts.length}) <span class="hint" style="font-weight:500;">&middot; &ge;${esc(doc.min_up_count || 3)} stocks up &ge;+${esc(doc.min_pct_chg || 2)}%</span></span>
            <span class="hint" style="font-size:11px;font-weight:600;">${esc(badgeTxt)} &middot; ${esc(doc.generated_at_ist || "")}</span>
          </summary>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin-top:8px;">
            ${bursts.slice(0, 6).map((b) => `
              <div style="border:1.5px solid var(--border,#141413);border-radius:8px;padding:7px 9px;background:var(--surface,#fff);font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
                  <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(b.industry)}</strong>
                  <span class="pos" style="font-size:11.5px;white-space:nowrap;">avg ${Number(b.avg_chg_pct) >= 0 ? "+" : ""}${Number(b.avg_chg_pct).toFixed(2)}%</span>
                </div>
                <div class="hint" style="font-size:11px;margin-bottom:5px;">${b.up_2pct_count} up &ge;+${esc(doc.min_pct_chg || 2)}% &middot; ${b.up_count}/${b.total_tracked} green (${b.breadth_pct}%)</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">
                  ${(b.leaders || []).slice(0, 5).map((l) => `<button type="button" class="press btn-sm" data-burst-sym="${esc(l.symbol)}" style="padding:2px 6px;font-size:11px;">${esc(l.symbol)} <span class="pos">+${Number(l.pct_chg).toFixed(1)}%</span></button>`).join("")}
                </div>
              </div>`).join("")}
          </div>
        </details>`;
      host.classList.remove("hidden");
      host.querySelectorAll("[data-burst-sym]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sym = btn.getAttribute("data-burst-sym");
          if (sym) selectSymbol(sym, "1d", true);
        });
      });
    } catch (e) {}
  }

  function renderDataCheckFooter(fetchMissingSector) {
    const lineEl = document.getElementById("dataHealthLine");
    const bodyEl = document.getElementById("dataCheckBody");
    const fmt = window.TightCoilAlerts && window.TightCoilAlerts.formatDataHealthSummary;
    if (!fmt) return;

    const readCached = (name) => {
      if (!state.sectorJsonCache.has(name)) return Promise.resolve(null);
      return state.sectorJsonCache.get(name).catch(() => null);
    };
    const loadOrCached = (name) => (fetchMissingSector ? fetchSectorJson(name).catch(() => null) : readCached(name));

    Promise.all([loadOrCached("read"), loadOrCached("rs"), loadOrCached("sectors")]).then(([read, rs, sectors]) => {
      const info = fmt(state.summary, {
        read,
        rs,
        sectors,
        newsFilings: state.sectorMeta && state.sectorMeta.newsFilings ? { asof: "loaded", lookback_days: 10 } : null,
        events: state.sectorMeta && state.sectorMeta.eventsBySym
          ? { asof: "loaded", total_events: Object.values(state.sectorMeta.eventsBySym).reduce((a, x) => a + (x.results ? 1 : 0) + (x.lockin ? 1 : 0), 0), horizon_days: 30 }
          : null,
      });
      if (lineEl) {
        lineEl.textContent = info.line;
        lineEl.style.color = info.scanFailed ? "#DC2626" : (info.isStale ? "#D97706" : "");
        lineEl.style.fontWeight = (info.scanFailed || info.isStale) ? "700" : "";
      }
      if (bodyEl) {
        bodyEl.innerHTML = info.rows.map((r) => {
          const cls = r.status === "OK" ? "dc-ok" : ((r.status === "STALE" || r.status === "FAILED") ? "dc-stale" : "dc-miss");
          return `<div class="dc-row"><span class="dc-file">${esc(r.file)}</span><span class="dc-badge ${cls}">${esc(r.status)}</span><span class="dc-asof">${esc(r.asOf)}</span><span class="dc-det">${esc(r.details)}</span></div>`;
        }).join("");
      }
    });
  }

  const learnState = { loaded: false, data: null, query: "" };

  async function ensureLearnLoadedAndRender() {
    const host = document.getElementById("learnView");
    if (!host) return;
    if (!learnState.loaded) {
      host.innerHTML = '<div class="sec-block"><div class="empty-state-box">Loading Learning Library...</div></div>';
      try {
        await loadScriptOnce("learn.js?v=20261219a");
        const resp = await fetch("data/learn/chapters.json", { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        learnState.data = await resp.json();
        learnState.loaded = true;
      } catch (err) {
        host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Couldn't load Learning Library (${esc(err.message)}).</div></div>`;
        return;
      }
    }
    renderLearnView();
  }

  function renderLearnView() {
    const host = document.getElementById("learnView");
    const L = window.TightCoilLearn;
    if (!host || !L || !learnState.data) return;
    const chapters = learnState.data.chapters || [];
    const readSet = L.loadReadSet();
    const prog = L.computeProgress(chapters, readSet);
    const shown = L.filterChapters(chapters, learnState.query);

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">HELP &middot; TRADER LEARNING LIBRARY</div>
            <h2 class="sec-title">Learning Library</h2>
            <p class="hint">${esc(learnState.data.disclaimer || "Educational only. Not investment advice.")} &middot; Reviewed ${esc(learnState.data.reviewed || "")}</p>
          </div>
          <span class="idx-chip bg-yellow">${prog.readCount} of ${prog.total} read (${prog.pct}%)</span>
        </div>
        <div class="tc-controls-row" style="margin-bottom:10px;">
          <input type="search" id="learnSearchInp" class="search-input" placeholder="Search chapters or rules..." value="${esc(learnState.query)}" style="max-width:340px;" />
        </div>
        <div class="lr-toc" aria-label="Jump to chapter">
          ${chapters.map((c) => {
            const isRead = readSet.has(c.id);
            return `<button type="button" class="press btn-sm lr-toc-btn${isRead ? " is-read" : ""}" data-learn-jump="learn-${esc(c.id)}">CH ${c.num} &middot; ${esc(c.title.split(":")[0])}</button>`;
          }).join("")}
        </div>
        <div class="sections-stack">
          ${shown.length ? shown.map((ch) => {
            const isRead = readSet.has(ch.id);
            const visuals = typeof L.renderChapterVisuals === "function" ? L.renderChapterVisuals(ch) : "";
            const sectionsHtml = (ch.sections || []).map((sec) => `
              <div class="lr-subsec">
                ${sec.heading ? `<h3>${esc(sec.heading)}</h3>` : ""}
                ${sec.text ? `<p>${esc(sec.text)}</p>` : ""}
                ${(sec.bullets && sec.bullets.length) ? `<ul class="hint lr-bullets">${sec.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
              </div>`).join("");
            const tableHtml = ch.table && Array.isArray(ch.table.rows) ? `
              <div class="table-scroll" style="margin:10px 0;">
                <table class="lr-vgt">
                  <thead><tr>${(ch.table.headers || []).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
                  <tbody>${ch.table.rows.map((r) => `<tr>${r.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody>
                </table>
              </div>` : "";
            const checkHtml = ch.checklist ? `<div class="lr-key">${esc(ch.checklist)}</div>` : "";
            return `
              <article class="card-frame sd-panel-pad" id="learn-${esc(ch.id)}">
                <div class="sd-sub-head">
                  <div>
                    <span class="idx-chip ${isRead ? "bg-mint" : "bg-cyan"}">CH ${ch.num}</span>
                    <strong style="margin-left:8px;">${esc(ch.title)}</strong>
                    <span class="hint" style="margin-left:6px;">${ch.readTimeMin} min read</span>
                  </div>
                  <button type="button" class="press btn-sm" data-learn-toggle="${esc(ch.id)}">${isRead ? "Read ✓" : "Mark as read"}</button>
                </div>
                <p style="margin:8px 0;">${esc(ch.body)}</p>
                ${visuals}
                ${sectionsHtml}
                ${tableHtml}
                ${checkHtml}
                <ul class="hint" style="margin:8px 0 0;padding-left:18px;">
                  ${(ch.takeaways || []).map((t) => `<li>${esc(t)}</li>`).join("")}
                </ul>
              </article>`;
          }).join("") : '<div class="empty-state-box">No chapters match your search.</div>'}
        </div>
      </section>`;

    host.querySelector("#learnSearchInp")?.addEventListener("input", (e) => {
      learnState.query = e.target.value || "";
      renderLearnView();
    });
    host.querySelectorAll("[data-learn-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.getElementById(btn.getAttribute("data-learn-jump"));
        target?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    host.querySelectorAll("[data-learn-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-learn-toggle");
        const cur = L.loadReadSet();
        if (cur.has(id)) cur.delete(id);
        else cur.add(id);
        L.saveReadSet(cur);
        renderLearnView();
      });
    });
    if (typeof L.observeAnimations === "function") L.observeAnimations(host);
  }

  let quotesTimer = null;
  let quotesEtag = "";
  const KEY_QUOTE_INDICES = ["NIFTY 50", "NIFTY 500", "NIFTY MIDCAP 100", "NIFTY SMALLCAP 100", "NIFTY MIDSMALLCAP 400"];

  function renderQuotesStrip(slot, stLabel, asofTxt, quotes, mmInfo) {
    if (!slot || !Array.isArray(quotes) || !quotes.length) {
      slot?.classList.add("hidden");
      return;
    }
    const mmVal = mmInfo && Number.isFinite(Number(mmInfo.mm_today)) ? Number(mmInfo.mm_today) : null;
    if (mmVal != null) window.__tcLatestMm = mmVal;
    const dotCls = mmVal == null ? "" : mmVal >= 15 ? "is-sup" : mmVal >= 9.5 ? "is-mix" : "is-cau";
    const mmHtml = mmVal != null
      ? `<button type="button" class="qs-mm-pill" id="qsMmJumpBtn" title="Market Momentum (10D sum of 4.5%+ movers / 100) · Click to view Market momentum"><span class="qs-mm-dot ${dotCls}"></span>MM ${mmVal.toFixed(2)}</button>`
      : "";
    let closedBadgeHtml = "";
    try {
      const clk = getIstClock();
      if (!clk.marketOpen) {
        const hols = new Set((window.TightCoilAlerts && window.TightCoilAlerts.NSE_HOLIDAYS) || []);
        const istBase = new Date(Date.now() + 5.5 * 3600 * 1000);
        const minsNow = clk.hour * 60 + clk.minute;
        const isTradingDay = Boolean(clk.isWeekday && !clk.isHoliday);
        let offset = (isTradingDay && minsNow < (9 * 60 + 15)) ? 0 : 1;
        let nextDayLbl = "Mon";
        for (let i = 0; i < 10; i += 1) {
          const cand = new Date(istBase.getTime() + (offset + i) * 86400000);
          const dow = cand.getUTCDay();
          const ymd = cand.toISOString().slice(0, 10);
          if (dow !== 0 && dow !== 6 && !hols.has(ymd)) {
            nextDayLbl = cand.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
            break;
          }
        }
        closedBadgeHtml = `<span class="qs-badge" title="NSE regular hours: Mon-Fri 09:15-15:30 IST">Market Closed &middot; Next ${esc(nextDayLbl)} 09:15 IST</span>`;
      }
    } catch (e) {}
    slot.classList.remove("hidden");
    slot.innerHTML = `
      <span class="qs-badge">${esc(stLabel)}${asofTxt ? ` &middot; ${esc(asofTxt)}` : ""}</span>
      ${closedBadgeHtml}
      ${mmHtml}
      ${quotes.map((q) => {
        const chg = Number(q.chg_pct);
        const cls = Number.isFinite(chg) ? (chg >= 0 ? "pos" : "neg") : "";
        const chgTxt = Number.isFinite(chg) ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "—";
        return `<span class="qs-item"><strong>${esc(q.name)}</strong> <span class="${cls}">${esc(chgTxt)}</span></span>`;
      }).join("")}`;
    slot.querySelector("#qsMmJumpBtn")?.addEventListener("click", () => {
      if (window.TightCoilSector && window.TightCoilSector._ctx && window.TightCoilSector._ctx.localState) {
        window.TightCoilSector._ctx.localState.swingCtxTab = "momentum";
      } else {
        window.__tcPendingSwingCtxTab = "momentum";
      }
      goTo("swing");
    });
  }

  async function loadFallbackIndexQuotes(slot) {
    try {
      const [idxResp, mmResp] = await Promise.all([
        fetch(`data/sector/indices.json?v=${SECTOR_ASSET_VER}`, { cache: "no-store", credentials: "omit" }),
        fetch(`data/sector/market_momentum.json?v=${SECTOR_ASSET_VER}`, { cache: "no-store", credentials: "omit" }).catch(() => null),
      ]);
      if (!idxResp.ok) {
        slot.classList.add("hidden");
        return;
      }
      const idxData = await idxResp.json();
      const mmInfo = mmResp && mmResp.ok ? await mmResp.json().catch(() => null) : null;
      const rows = Array.isArray(idxData.indices) ? idxData.indices : [];
      const byName = new Map();
      rows.forEach((r) => {
        const nm = String(r.sector || r.name || "").trim().toUpperCase();
        if (nm) byName.set(nm, r);
      });
      const quotes = KEY_QUOTE_INDICES
        .map((k) => byName.get(k))
        .filter(Boolean)
        .slice(0, 4)
        .map((r) => ({ name: r.sector || r.name, chg_pct: r.ret_1d_pct }));
      if (!quotes.length) {
        slot.classList.add("hidden");
        return;
      }
      const asof = String(idxData.asof || "").trim();
      const isStale = Boolean(asof && window.TightCoilAlerts?.isSectorDataStale?.(asof));
      renderQuotesStrip(slot, isStale ? "STALE" : "STATIC", asof ? `${asof} EOD` : "", quotes, mmInfo);
      if (quotesTimer) {
        clearInterval(quotesTimer);
        quotesTimer = null;
      }
    } catch (e) {
      slot.classList.add("hidden");
    }
  }

  async function pollQuotesOnce() {
    const slot = document.getElementById("quotesStrip");
    if (!slot || (typeof document !== "undefined" && document.hidden)) return;
    try {
      const headers = quotesEtag ? { "If-None-Match": quotesEtag } : {};
      const [resp, mmResp] = await Promise.all([
        fetch("data/quotes.json", { headers, cache: "no-store", credentials: "omit" }),
        fetch(`data/sector/market_momentum.json?v=${SECTOR_ASSET_VER}`, { cache: "no-store", credentials: "omit" }).catch(() => null),
      ]);
      const mmData = mmResp && mmResp.ok ? await mmResp.json().catch(() => null) : null;
      if (resp.status === 304) return;
      if (!resp.ok) {
        await loadFallbackIndexQuotes(slot);
        return;
      }
      quotesEtag = resp.headers.get("ETag") || quotesEtag;
      const data = await resp.json();
      const quotesDate = String(data.asof_ist || "").slice(0, 10);
      const mmDate = String((mmData && mmData.asof) || "").slice(0, 10);
      if (mmDate && quotesDate && mmDate > quotesDate) {
        await loadFallbackIndexQuotes(slot);
        return;
      }
      const quotes = Array.isArray(data.quotes) ? data.quotes : [];
      if (!quotes.length) {
        await loadFallbackIndexQuotes(slot);
        return;
      }
      const rawSt = String(data.state || "FINAL").toUpperCase();
      const stLabel = (rawSt === "FINAL" || rawSt === "STALE" || rawSt === "DELAYED") ? rawSt : "DELAYED";
      const bestMm = (mmData && mmData.mm_today != null) ? mmData.mm_today : data.mm_today;
      const mmInfo = bestMm != null ? { mm_today: bestMm } : null;
      renderQuotesStrip(slot, stLabel, data.asof_ist || "", quotes, mmInfo);
      if (stLabel === "FINAL" && quotesTimer) {
        clearInterval(quotesTimer);
        quotesTimer = null;
      }
    } catch (e) {
      await loadFallbackIndexQuotes(slot);
    }
  }

  function initQuotesStrip() {
    pollQuotesOnce();
    if (!quotesTimer) {
      quotesTimer = setInterval(pollQuotesOnce, 60000);
    }
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollQuotesOnce();
    });
  }

  init();
})();
