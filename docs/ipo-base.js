(function () {
  "use strict";

  const state = {
    summary: null,
    ipoLists: null,
    ipoListsError: null,
    listExpanded: { avoid: false, ready: true, watch: false },
    loading: false,
    error: null,
    activeTab: "scanner",
    timeframe: "1d",
    ageFilter: "ALL",
    hpQuickFilter: "ALL",
    search: "",
    statusFilter: "ALL",
    volConfirmedOnly: false,
    cautionOnly: false,
    sortKey: "rank",
    sortDir: "asc",
    selectedSymbol: null,
    detailPayload: null,
    detailLoading: false,
    rsMap: {},
    bandsMap: {},
    newsFlags: {},
    eventFlags: {},
    showEma9: true,
    showEma21: true,
    showEma50: false,
    showPocketVol: true,
    showBoll: false,
    showVwap: false,
    showMacd: false,
    showAtr: false,
    chartType: "candle_solid",
    chartLogScale: false,
    chartExpanded: false,
    btFilter: "ALL",
    btSearch: "",
    btVolConfirmedOnly: false,
    chartInstance: null,
    resizeObserver: null,
    resizeHandler: null,
    liveTimer: null,
    liveUpdateMsg: "",
    calc: {
      capital: 100000,
      entry: 0,
      stopPct: 5.0,
      riskPct: 1.0,
      slippagePct: 0.25,
      partialR: 2.0,
      trailMode: "ema21",
    },
  };

  const PINS_KEY = "tightcoil-ipob-pins-v1";
  const NOTES_KEY = "tightcoil-ipob-notes-v1";

  function loadPins() {
    try { return new Set(JSON.parse(localStorage.getItem(PINS_KEY) || "[]")); } catch (_) { return new Set(); }
  }
  function savePins(set) {
    try { localStorage.setItem(PINS_KEY, JSON.stringify([...set])); } catch (_) {}
  }
  function togglePin(sym) {
    const s = loadPins();
    const u = String(sym || "").toUpperCase();
    if (s.has(u)) s.delete(u); else s.add(u);
    savePins(s);
    return s.has(u);
  }
  function loadNotes() {
    try { return JSON.parse(localStorage.getItem(NOTES_KEY) || "{}") || {}; } catch (_) { return {}; }
  }
  function saveNote(sym, text) {
    const notes = loadNotes();
    const u = String(sym || "").toUpperCase();
    const clean = String(text || "").trim();
    if (clean) notes[u] = clean.slice(0, 280);
    else delete notes[u];
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch (_) {}
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(v, d = 2) {
    if (v == null || Number.isNaN(Number(v))) return "—";
    return Number(v).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtInr(v) {
    if (v == null || Number.isNaN(Number(v))) return "—";
    return "₹" + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function statusPill(status) {
    const s = String(status || "");
    if (s === "Ready") return `<span class="ipob-pill ipob-pill-ready">Ready</span>`;
    if (s === "Triggered") return `<span class="ipob-pill ipob-pill-triggered">Triggered</span>`;
    if (s === "Forming") return `<span class="ipob-pill ipob-pill-forming">Forming</span>`;
    if (s === "Failed") return `<span class="ipob-pill ipob-pill-failed">Failed</span>`;
    if (s === "Watching") return `<span class="ipob-pill ipob-pill-watching">Watching</span>`;
    return `<span class="ipob-pill ipob-pill-nodata">Not enough data</span>`;
  }

  function freshStatusLabel(status) {
    if (status === "Triggered") return "Breaking Out";
    if (status === "Ready") return "Ready";
    if (status === "Forming") return "Forming";
    return status || "";
  }

  function getActiveRows() {
    if (!state.summary) return [];
    return state.timeframe === "1h" ? (state.summary.rows_1h || []) : (state.summary.rows || []);
  }

  function getActiveCounts() {
    if (!state.summary) return {};
    return state.timeframe === "1h" ? (state.summary.counts_1h || {}) : (state.summary.counts || {});
  }

  function priorityGroup(r) {
    const st = r.status;
    if (st === "Failed") return 5;
    if (st === "Watching" || st === "Not enough data") return 4;
    if (r.is_fresh_ipo) {
      if (st === "Triggered") return 0;
      if (st === "Ready") return 1;
      if (st === "Forming") return 2;
    }
    return 3;
  }

  function sortPriority(list) {
    return list.slice().sort((a, b) => {
      const ga = priorityGroup(a);
      const gb = priorityGroup(b);
      if (ga !== gb) return ga - gb;
      const da = a.trading_day_num ?? 99999;
      const db = b.trading_day_num ?? 99999;
      if (da !== db) return da - db;
      const qa = a.quiet_window || 0;
      const qb = b.quiet_window || 0;
      if (qa !== qb) return qb - qa;
      const ba = a.base_drop_pct ?? 999;
      const bb = b.base_drop_pct ?? 999;
      if (ba !== bb) return ba - bb;
      return String(a.symbol || "").localeCompare(String(b.symbol || ""));
    });
  }

  function fmtVol(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return "—";
    if (n >= 1e7) return (n / 1e7).toFixed(2) + "Cr";
    if (n >= 1e5) return (n / 1e5).toFixed(2) + "L";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return Math.round(n).toString();
  }

  function destroyChart() {
    if (state.resizeObserver) {
      try { state.resizeObserver.disconnect(); } catch (e) {}
      state.resizeObserver = null;
    }
    if (state.resizeHandler) {
      window.removeEventListener("resize", state.resizeHandler);
      state.resizeHandler = null;
    }
    if (state.chartInstance) {
      try { state.chartInstance.remove(); } catch (e) {}
      state.chartInstance = null;
    }
    if (window.TightCoilKLine && typeof window.TightCoilKLine.destroy === "function") {
      try { window.TightCoilKLine.destroy(); } catch (e) {}
    }
  }

  let klineLoadPromise = null;
  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-ipob-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === "1") return resolve();
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.dataset.ipobSrc = src;
      s.addEventListener("load", () => { s.dataset.loaded = "1"; resolve(); }, { once: true });
      s.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
      document.head.appendChild(s);
    });
  }

  function ensureKLineLoaded() {
    if (window.klinecharts && window.TightCoilKLine) return Promise.resolve();
    if (klineLoadPromise) return klineLoadPromise;
    klineLoadPromise = loadScriptOnce("vendor/klinecharts-10.1.2.min.js")
      .then(() => loadScriptOnce("app/kline-inspector.js?v=20261229l"))
      .catch((err) => {
        klineLoadPromise = null;
        throw err;
      });
    return klineLoadPromise;
  }

  async function ensureSummaryLoaded(container) {
    if (state.summary) return;
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    renderLoading(container);
    try {
      const [resp, listsResp, rsResp, bandsResp, newsResp, evResp] = await Promise.all([
        fetch("data/ipo_base_summary.json", { cache: "no-store" }),
        fetch("data/ipo_lists.json", { cache: "no-store" }).catch(() => null),
        fetch("data/sector/rs.json", { cache: "no-store" }).catch(() => null),
        fetch("data/sector/price_bands.json", { cache: "no-store" }).catch(() => null),
        fetch("data/news_filings.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch("data/events.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.summary = await resp.json();
      if (listsResp && listsResp.ok) {
        state.ipoLists = await listsResp.json();
        state.ipoListsError = null;
      } else {
        state.ipoListsError = listsResp ? `HTTP ${listsResp.status}` : "Could not load IPO lists.";
      }
      if (rsResp && rsResp.ok) {
        const rd = await rsResp.json();
        state.rsMap = (rd && rd.stocks) || {};
      }
      if (bandsResp && bandsResp.ok) {
        const bd = await bandsResp.json();
        state.bandsMap = (bd && bd.bands) || {};
      }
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
      state.newsFlags = nFlags;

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
      state.eventFlags = eFlags;
      const cfg = state.summary.config || {};
      state.calc.stopPct = Number(cfg.stop_default_pct ?? 5.0);
      state.calc.riskPct = Number(cfg.risk_default_pct ?? 1.0);
      state.calc.partialR = Number(cfg.partial_exit_r ?? 2.0);
    } catch (err) {
      state.error = err.message || "Failed to load IPO Base data.";
    } finally {
      state.loading = false;
    }
  }

  function rsCktBadges(sym) {
    const up = String(sym || "").toUpperCase();
    const parts = [];
    const rv = state.rsMap[up] && state.rsMap[up].rs != null ? Number(state.rsMap[up].rs) : null;
    if (rv != null && Number.isFinite(rv)) {
      const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
      parts.push(`<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`);
    }
    if (up in state.bandsMap) {
      const b = Number(state.bandsMap[up]);
      if (b === 0) parts.push(`<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`);
      else if (Number.isFinite(b) && b > 0) parts.push(`<span class="tc-ckt-badge">Ckt ${b}%</span>`);
    }
    const nf = (state.newsFlags || {})[up];
    if (nf) {
      const tip = esc(`${nf.sentiment} filing (${nf.time}): ${nf.subject}`);
      if (nf.sentiment === "Negative") {
        parts.push(`<a href="?view=news&sym=${encodeURIComponent(up)}" class="tc-news-flag is-neg" title="${tip}" onclick="event.stopPropagation()">&#9660; News</a>`);
      } else {
        parts.push(`<a href="?view=news&sym=${encodeURIComponent(up)}" class="tc-news-flag is-pos" title="${tip}" onclick="event.stopPropagation()">&#9650; News</a>`);
      }
    }
    const ef = (state.eventFlags || {})[up];
    if (ef && ef.results) {
      parts.push(`<a href="?view=events&sym=${encodeURIComponent(up)}" class="tc-ev-flag is-res" title="Upcoming ${esc(ef.results.label)} (${esc(ef.results.date)})" onclick="event.stopPropagation()">&#9733; ${esc(ef.results.label)}</a>`);
    }
    if (ef && ef.lockin) {
      parts.push(`<a href="?view=events&sym=${encodeURIComponent(up)}" class="tc-ev-flag is-lock" title="Anchor ${esc(ef.lockin.label)} (${esc(ef.lockin.date)})" onclick="event.stopPropagation()">${esc(ef.lockin.label)}</a>`);
    }
    return parts.join(" ");
  }

  const STARRED_KEY = "tightcoil-starred";

  function getStarredSet() {
    try {
      const arr = JSON.parse(localStorage.getItem(STARRED_KEY) || "[]");
      return new Set(Array.isArray(arr) ? arr.map((s) => String(s).toUpperCase()) : []);
    } catch (e) {
      return new Set();
    }
  }

  function toggleStarSym(sym) {
    const up = String(sym || "").toUpperCase();
    if (!up) return false;
    const set = getStarredSet();
    const next = !set.has(up);
    if (next) set.add(up);
    else set.delete(up);
    try {
      localStorage.setItem(STARRED_KEY, JSON.stringify(Array.from(set)));
    } catch (e) {}
    const badge = document.getElementById("starredCountBadge");
    if (badge) badge.textContent = String(set.size);
    return next;
  }

  function renderIpoListBadges(r) {
    const out = [];
    if (r.rs != null && Number.isFinite(Number(r.rs))) {
      out.push(`<span class="ipol-badge ipol-rs">RS ${Math.round(Number(r.rs))}</span>`);
    }
    if (r.circuit_band != null && Number.isFinite(Number(r.circuit_band))) {
      const b = Number(r.circuit_band);
      out.push(b === 0
        ? `<span class="ipol-badge ipol-ckt">No ckt</span>`
        : `<span class="ipol-badge ipol-ckt">Ckt ${b}%</span>`);
    }
    if (r.results_label) {
      out.push(`<span class="ipol-badge ipol-results">&#9733; ${esc(r.results_label)}</span>`);
    }
    if (r.lockin_label) {
      out.push(`<span class="ipol-badge ipol-lockin">${esc(r.lockin_label)}</span>`);
    }
    if (r.momentum_group) {
      out.push(`<span class="ipol-badge ipol-momentum">&#9733; momentum group</span>`);
    }
    const up = String(r.symbol || "").toUpperCase();
    const nf = (state.newsFlags || {})[up];
    if (nf) {
      const tip = esc(`${nf.sentiment} filing (${nf.time}): ${nf.subject}`);
      out.push(
        nf.sentiment === "Negative"
          ? `<a href="?view=news&sym=${encodeURIComponent(up)}" class="tc-news-flag is-neg" title="${tip}" onclick="event.stopPropagation()">&#9660; News</a>`
          : `<a href="?view=news&sym=${encodeURIComponent(up)}" class="tc-news-flag is-pos" title="${tip}" onclick="event.stopPropagation()">&#9650; News</a>`
      );
    }
    return out.join("");
  }

  function renderChangesBox(data) {
    const ch = data && data.changes;
    if (!ch) return "";
    const labelOf = (k) => (k === "avoid" ? "Avoid" : k === "ready" ? "Ready" : k === "watch" ? "Watch" : String(k || ""));
    const clsOf = (k) => (k === "avoid" ? "ipol-chg-avoid" : k === "ready" ? "ipol-chg-ready" : "ipol-chg-watch");

    const holidayNote = ch.skipped_holiday
      ? `<div class="ipol-chg-note">Market closed / NSE holiday (${esc(ch.holiday_date || "")}) — showing latest saved trading day snapshot (${esc(ch.date || "N/A")}).</div>`
      : "";

    if (ch.is_first_day) {
      return `
        <section class="ipol-chg-box" aria-label="What changed today">
          <div class="ipol-chg-head">
            <strong>What changed today</strong>
            <span class="ipob-mono ipol-chg-date">Snapshot ${esc(ch.date || data.snapshot_date || "N/A")}</span>
          </div>
          ${holidayNote}
          <div class="ipol-chg-empty">First snapshot saved (${esc(ch.date || "today")}). Daily added, moved, and removed changes will appear after the next trading day.</div>
        </section>`;
    }

    const added = ch.added || [];
    const moved = ch.moved || [];
    const removed = ch.removed || [];
    const hasAny = added.length || moved.length || removed.length;

    return `
      <section class="ipol-chg-box" aria-label="What changed today">
        <div class="ipol-chg-head">
          <strong>What changed today</strong>
          <span class="ipob-mono ipol-chg-date">${esc(ch.prev_date || "—")} &rarr; ${esc(ch.date || "—")} &middot; ${data.history_days_count || 1} day(s) tracked</span>
        </div>
        ${holidayNote}
        ${!hasAny ? `<div class="ipol-chg-empty">No stocks added, moved, or removed compared with ${esc(ch.prev_date || "the previous session")}.</div>` : `
          <div class="ipol-chg-groups">
            ${moved.length ? `
              <div class="ipol-chg-group">
                <div class="ipol-chg-label">Moved (${moved.length})</div>
                <div class="ipol-chg-pills">
                  ${moved.slice(0, 20).map((m) => `<button type="button" class="ipol-chg-pill" data-ipol-sym="${esc(m.symbol)}"><strong>${esc(m.symbol)}</strong> <span class="${clsOf(m.from)}">${labelOf(m.from)}</span> &rarr; <span class="${clsOf(m.to)}">${labelOf(m.to)}</span></button>`).join("")}
                </div>
              </div>` : ""}
            ${added.length ? `
              <div class="ipol-chg-group">
                <div class="ipol-chg-label">Added (${added.length})</div>
                <div class="ipol-chg-pills">
                  ${added.slice(0, 20).map((a) => `<button type="button" class="ipol-chg-pill" data-ipol-sym="${esc(a.symbol)}"><strong>${esc(a.symbol)}</strong> <span class="${clsOf(a.to)}">+ ${labelOf(a.to)}</span></button>`).join("")}
                </div>
              </div>` : ""}
            ${removed.length ? `
              <div class="ipol-chg-group">
                <div class="ipol-chg-label">Removed (${removed.length})</div>
                <div class="ipol-chg-pills">
                  ${removed.slice(0, 20).map((r) => `<button type="button" class="ipol-chg-pill" data-ipol-sym="${esc(r.symbol)}"><strong>${esc(r.symbol)}</strong> <span class="${clsOf(r.from)}">&minus; ${labelOf(r.from)}</span></button>`).join("")}
                </div>
              </div>` : ""}
          </div>`}
      </section>`;
  }

  function renderIpoListsSection() {
    if (state.ipoListsError) {
      return `<div class="ipob-card ipol-state">Could not load IPO Lists (${esc(state.ipoListsError)}).</div>`;
    }
    const data = state.ipoLists;
    if (!data || !data.lists) return "";

    const starred = getStarredSet();
    const defs = [
      {
        key: "avoid",
        sym: "&#9660;",
        title: "Avoid",
        dotCls: "ipol-dot-red",
        cardCls: "ipol-card-avoid",
        subtitle: "Below its listing-day price — not swing material now.",
      },
      {
        key: "ready",
        sym: "&#9679;",
        title: "Ready",
        dotCls: "ipol-dot-green",
        cardCls: "ipol-card-ready",
        subtitle: `At or above listing-day close with a tight ≤ ${data.config?.ready_max_range_pct ?? 8}% high-low range over the last ${data.config?.ready_lookback_sessions ?? 10} sessions.`,
      },
      {
        key: "watch",
        sym: "&#9670;",
        title: "Watch",
        dotCls: "ipol-dot-amber",
        cardCls: "ipol-card-watch",
        subtitle: "Above listing, but pulled back from its high. Wait for a new tight range.",
      },
    ];

    const cards = defs.map((def) => {
      const rows = data.lists[def.key] || [];
      if (!rows.length) return ""; // Hide empty card
      const expanded = Boolean(state.listExpanded[def.key]);
      const limit = 10;
      const shown = expanded ? rows : rows.slice(0, limit);
      const hasMore = rows.length > limit;
      return `
        <section class="ipol-card ${def.cardCls}" aria-label="${esc(def.title)} IPO list">
          <div class="ipol-head">
            <div>
              <h3 class="ipol-title">
                <span class="ipol-dot ${def.dotCls}" aria-hidden="true"></span>
                <span aria-hidden="true">${def.sym}</span> ${esc(def.title)}
                <span class="ipol-count">${rows.length}</span>
              </h3>
              <p class="ipol-sub">${esc(def.subtitle)}</p>
            </div>
            ${hasMore ? `<button type="button" class="ipol-more-btn" data-ipol-toggle="${def.key}">${expanded ? "Show fewer" : `All (${rows.length})`}</button>` : ""}
          </div>
          <div class="ipol-rows">
            ${shown.map((r) => {
              const up = String(r.symbol || "").toUpperCase();
              const isStar = starred.has(up);
              const vsTxt = r.vs_listing_pct != null ? `${r.vs_listing_pct >= 0 ? "+" : ""}${fmtNum(r.vs_listing_pct, 1)}%` : "";
              const rngTxt = r.range_10d_pct != null ? `${fmtNum(r.range_10d_pct, 1)}% rng` : "";
              const offTxt = r.off_high_pct != null ? `${fmtNum(r.off_high_pct, 1)}% off` : "";
              const metricTxt = def.key === "avoid" ? vsTxt : def.key === "ready" ? [vsTxt, rngTxt].filter(Boolean).join(" · ") : [vsTxt, offTxt].filter(Boolean).join(" · ");
              const badges = renderIpoListBadges(r);
              return `
                <div class="ipol-row ipol-row-compact">
                  <div class="ipol-row-top">
                    <button type="button" class="star-btn${isStar ? " starred" : ""}" data-ipol-star="${esc(up)}" aria-pressed="${isStar ? "true" : "false"}" aria-label="Star ${esc(up)}">${isStar ? "&#9733;" : "&#9734;"}</button>
                    <button type="button" class="ipol-sym-btn" data-ipol-sym="${esc(up)}">${esc(up)}</button>
                    <span class="ipol-metric ipob-mono">${esc(metricTxt)}</span>
                  </div>
                  <div class="ipol-row-sub">
                    ${r.industry ? `<span class="ipol-ind">${esc(r.industry)}</span>` : ""}
                    <span class="ipol-date">${esc(r.listing_date_label || r.listing_date || "N/A")}</span>
                  </div>
                  ${badges ? `<div class="ipol-badges">${badges}</div>` : ""}
                </div>`;
            }).join("")}
          </div>
        </section>`;
    }).filter(Boolean).join("");

    if (!cards) {
      return `<div class="ipob-card ipol-state">No young IPOs (&lt; 1 year) currently match Avoid, Ready, or Watch.</div>`;
    }

    return `
      <div class="ipol-wrap">
        <div class="ipol-meta-bar">
          <strong>Young IPO Lists (&lt; 1 Year)</strong>
          <span>${data.universe_evaluated || 0} evaluated &middot; Tight 10d range view (separate from &le; 2M Base Scanner) &middot; Updated ${esc(data.updated_at_ist || data.asof || "N/A")}</span>
        </div>
        ${renderChangesBox(data)}
        <div class="ipol-grid">${cards}</div>
      </div>`;
  }

  function renderLoading(container) {
    container.innerHTML = `<div class="ipob-wrap"><div class="ipob-card">Loading IPO Base Setup scanner...</div></div>`;
  }

  function getFilteredRows() {
    const rows = getActiveRows();
    const q = state.search.trim().toUpperCase();
    const out = rows.filter((r) => {
      if (q && !String(r.symbol || "").toUpperCase().includes(q)) return false;
      if (state.statusFilter !== "ALL" && r.status !== state.statusFilter) return false;
      if (state.ageFilter === "5-10" && !((r.trading_day_num || 0) >= 5 && (r.trading_day_num || 0) <= 10)) return false;
      if (state.ageFilter === "11-21" && !((r.trading_day_num || 0) >= 11 && (r.trading_day_num || 0) <= 21)) return false;
      if (state.volConfirmedOnly && !r.volume_confirmed) return false;
      if (state.cautionOnly && !r.caution) return false;
      return true;
    });

    if (state.sortKey === "rank") {
      return state.sortDir === "desc" ? sortPriority(out).reverse() : sortPriority(out);
    }
    const dir = state.sortDir === "desc" ? -1 : 1;
    out.sort((a, b) => {
      const k = state.sortKey;
      if (k === "symbol" || k === "status") {
        return String(a[k] || "").localeCompare(String(b[k] || "")) * dir;
      }
      const av = a[k] == null ? -Infinity : Number(a[k]);
      const bv = b[k] == null ? -Infinity : Number(b[k]);
      return (av - bv) * dir;
    });
    return out;
  }

  function computeCalc() {
    const cfg = (state.summary && state.summary.config) || {};
    const stopMax = Number(cfg.stop_max_pct ?? 6.0);
    const capPct = Number(cfg.position_cap_pct ?? 20.0);
    const capital = Number(state.calc.capital);
    const rawEntry = Number(state.calc.entry);
    const slippagePct = Math.max(0, Number(state.calc.slippagePct || 0));
    const entry = rawEntry * (1 + slippagePct / 100);
    const stopPct = Number(state.calc.stopPct);
    const riskPct = Number(state.calc.riskPct);
    const partialR = Number(state.calc.partialR || cfg.partial_exit_r || 2.0);

    if (!(capital > 0 && rawEntry > 0 && stopPct > 0 && riskPct > 0)) {
      return { valid: false, error: "Enter positive values for capital, entry, stop %, and risk %." };
    }
    if (stopPct > stopMax) {
      return { valid: false, error: `Stop ${stopPct.toFixed(2)}% exceeds maximum allowed ${stopMax.toFixed(2)}%.` };
    }
    const stopPrice = Math.round(rawEntry * (1 - stopPct / 100) * 100) / 100;
    const riskPerShare = entry - stopPrice;
    if (riskPerShare <= 0) return { valid: false, error: "Stop price must be below entry." };

    const qtyByRisk = Math.floor((capital * (riskPct / 100)) / riskPerShare);
    const qtyByCap = Math.floor((capital * (capPct / 100)) / entry);
    const qty = Math.max(0, Math.min(qtyByRisk, qtyByCap));
    const invested = qty * entry;
    const plannedLoss = qty * riskPerShare;
    const targetPrice = entry + partialR * riskPerShare;

    return {
      valid: true,
      rawEntry,
      effEntry: Math.round(entry * 100) / 100,
      slippagePct,
      stopPrice,
      riskPerShare,
      qty,
      invested,
      posPct: capital > 0 ? (invested / capital) * 100 : 0,
      plannedLoss,
      actualRiskPct: capital > 0 ? (plannedLoss / capital) * 100 : 0,
      capped: qtyByCap < qtyByRisk,
      capPct,
      partialR,
      targetPrice,
    };
  }

  function renderCalcOutputs(container) {
    const outEl = container.querySelector("#ipobCalcOut");
    if (!outEl) return;
    const res = computeCalc();
    if (!res.valid) {
      outEl.innerHTML = `<div class="ipob-err">${esc(res.error)}</div>`;
      return;
    }
    const sellQty = Math.floor(res.qty / 2);
    outEl.innerHTML = `
      <div class="ipob-calc-out">
        <div class="ipob-out-box"><div class="ipob-out-label">Quantity</div><div class="ipob-out-val">${res.qty.toLocaleString("en-IN")}</div></div>
        <div class="ipob-out-box"><div class="ipob-out-label">Amount Invested (${res.posPct.toFixed(1)}%)</div><div class="ipob-out-val">${fmtInr(res.invested)}</div></div>
        <div class="ipob-out-box"><div class="ipob-out-label">Stop Price</div><div class="ipob-out-val">${fmtInr(res.stopPrice)}</div></div>
        <div class="ipob-out-box"><div class="ipob-out-label">Planned Loss (${res.actualRiskPct.toFixed(2)}%)</div><div class="ipob-out-val">${fmtInr(res.plannedLoss)}</div></div>
      </div>
      <div class="ipob-note">
        ${res.capped ? `<strong>Capped at ${res.capPct}% of capital.</strong> ` : ""}
        ${res.slippagePct > 0 ? `Eff. entry w/ ${res.slippagePct}% buffer: <strong class="ipob-mono">${fmtInr(res.effEntry)}</strong>. ` : ""}
        50% partial exit (${sellQty} sh) at ${res.partialR}R: <strong class="ipob-mono">${fmtInr(res.targetPrice)}</strong>.
        Pre-placed stop orders: suggest <strong>3–4%</strong> (max 6%).
      </div>
      <div style="margin-top:8px;display:flex;align-items:center;gap:8px;">
        <button type="button" class="ipob-close-btn" id="ipobCopyPlanBtn">Copy Trade Plan</button>
        <span id="ipobCopyStatus" class="ipob-mono" style="font-size:11px;color:var(--up);"></span>
      </div>
    `;
    container.querySelector("#ipobCopyPlanBtn")?.addEventListener("click", () => {
      const sym = String(state.selectedSymbol || "").toUpperCase();
      const note = loadNotes()[sym] || "";
      const txt = `${sym} | Entry ${fmtNum(res.effEntry)} (raw ${fmtNum(res.rawEntry)} +${res.slippagePct}% buf) | SL ${fmtNum(res.stopPrice)} | ${res.partialR}R ${fmtNum(res.targetPrice)} | Qty ${res.qty} | Risk ₹${Math.round(res.plannedLoss)}${note ? ` | Note: ${note}` : ""}`;
      const st = container.querySelector("#ipobCopyStatus");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => {
          if (st) { st.textContent = "Copied!"; setTimeout(() => { if (st) st.textContent = ""; }, 2000); }
        }).catch(() => {
          if (st) st.textContent = "Copy failed";
        });
      } else if (st) {
        st.textContent = "Clipboard unavailable";
      }
    });
  }

  function isChartDrawerOpen() {
    const sec = document.getElementById("chartInspectorSection");
    return Boolean(sec && sec.classList.contains("inspector-drawer-open"));
  }

  function buildCustomPayload(sym, dp) {
    if (!dp || dp.error) return null;
    const buildTf = (barsArr, emasObj) => {
      if (!Array.isArray(barsArr) || !barsArr.length) return null;
      const candles = barsArr.map((b) => ({
        time: b.time || b.date,
        open: Number(b.open),
        high: Number(b.high),
        low: Number(b.low),
        close: Number(b.close),
        volume: Number(b.volume || 0),
      }));
      const mkEma = (k) => {
        const arr = (emasObj && emasObj[k]) || [];
        const out = [];
        for (let i = 0; i < barsArr.length; i++) {
          if (arr[i] != null) out.push({ time: barsArr[i].time || barsArr[i].date, value: Number(arr[i]) });
        }
        return out;
      };
      return { candles, ema9: mkEma("ema9"), ema21: mkEma("ema21"), ema50: mkEma("ema50"), ema200: [], rsi14: [], close_only: false };
    };
    const buildIpoEval = (r, lv) => {
      if (!r) return null;
      const maxDrop = Number((state.summary && state.summary.config && state.summary.config.max_base_drop_pct) || 25);
      const dropVal = r.base_drop_pct != null ? Number(r.base_drop_pct) : null;
      const vRatio = r.vol_contraction_ratio != null ? Number(r.vol_contraction_ratio) : null;
      const qWin = Number(r.quiet_window || 0);
      const rng = r.range_pct != null ? Number(r.range_pct) : null;
      const avgRng = r.avg_prev_range_pct != null ? Number(r.avg_prev_range_pct) : null;
      return {
        symbol: sym,
        status: r.status,
        day_badge: r.day_badge,
        close: Number(r.close || 0),
        breakout_level: Number((lv && lv.entry) || r.entry || 0) || null,
        stop: Number((lv && lv.stop) || r.stop || 0) || null,
        target_2r: Number((lv && lv.target_2r) || r.target_2r || 0) || null,
        base_drop_pct: dropVal,
        vol_contraction_ratio: vRatio,
        quiet_window: qWin,
        _ipo_rules: [
          {
            name: `Shallow Base (≤ ${maxDrop}%)`,
            passed: dropVal != null && dropVal <= maxDrop,
            detail: dropVal != null ? `Drop from listing high: ${dropVal.toFixed(1)}%` : "Not enough bars",
          },
          {
            name: "Volume Contraction (Day 1 excl.)",
            passed: vRatio != null && vRatio < 1.0,
            detail: vRatio != null ? `Recent avg / earlier avg = ${vRatio.toFixed(2)}x (< 1.0x needed)` : "Not enough bars",
          },
          {
            name: "Quiet Day (Q3–Q10 low vol)",
            passed: qWin >= 3,
            detail: qWin >= 3 ? `${qWin}-day lowest volume${r.quiet_date ? ` (${r.quiet_date})` : ""}` : "Volume not lowest in last 3–10 sessions",
          },
          {
            name: "Tight Range (< 10d avg)",
            passed: rng != null && avgRng != null && rng < avgRng,
            detail: rng != null && avgRng != null ? `Range ${rng.toFixed(2)}% vs avg ${avgRng.toFixed(2)}%` : "Not enough bars",
          },
        ],
      };
    };
    const tfs = {};
    const dTf = buildTf(dp.bars, dp.emas);
    const hTf = buildTf(dp.bars_1h, dp.emas_1h);
    if (dTf) {
      dTf.eval = buildIpoEval(dp.row, dp.levels);
      tfs["1d"] = dTf;
    }
    if (hTf) {
      hTf.eval = buildIpoEval(dp.row_1h, dp.levels_1h);
      tfs["1h"] = hTf;
    }
    if (!Object.keys(tfs).length) return null;
    const genAt =
      dp.updated_at_ist ||
      (state.summary && (state.summary.updated_at_ist || state.summary.asof)) ||
      dp.asof ||
      "";
    return { symbol: sym, timeframes: tfs, generated_at_ist: genAt };
  }

  async function selectSymbol(container, sym) {
    const is1h = state.timeframe === "1h";
    state.selectedSymbol = sym;
    state.detailLoading = true;
    state.detailPayload = null;
    renderAll(container);
    let plan = null;
    try {
      const resp = await fetch(`data/ipo_base/${encodeURIComponent(sym)}.json`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`No daily chart data (${resp.status})`);
      state.detailPayload = await resp.json();
      const row = is1h ? (state.detailPayload.row_1h || state.detailPayload.row || {}) : (state.detailPayload.row || {});
      const lv = (is1h ? state.detailPayload.levels_1h : state.detailPayload.levels) || {};
      state.calc.entry = Number(row.entry || row.close || 0);
      if (row.is_fresh_ipo || row.parabolic) state.calc.trailMode = "prev_low";
      else if (state.calc.trailMode === "prev_low") state.calc.trailMode = "ema21";
      if (Number(lv.entry || 0) > 0) {
        plan = {
          side: "long",
          entry: Number(lv.entry),
          stop: Number(lv.stop || 0) > 0 ? Number(lv.stop) : null,
          target: Number(lv.target_2r || 0) > 0 ? Number(lv.target_2r) : null,
          entryLabel: "IPO Entry",
          stopLabel: "Stop",
          targetLabel: "2R Tgt",
        };
      }
    } catch (err) {
      state.detailPayload = { error: err.message };
    } finally {
      state.detailLoading = false;
      renderAll(container);
    }
    const customPayload = buildCustomPayload(sym, state.detailPayload);
    if (window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
      window.TightCoilApp.selectSymbol(sym, is1h ? "1h" : "1d", plan, customPayload);
    }
  }

  function mountChart(container) {
    destroyChart();
    const chartEl = container.querySelector("#ipobChartBox");
    const hudEl = container.querySelector("#ipobChartHud");
    const pvStripEl = container.querySelector("#ipobPvStrip");
    const payload = state.detailPayload;
    const is1h = state.timeframe === "1h";
    const bars = payload ? (is1h ? payload.bars_1h : payload.bars) : null;
    if (!chartEl || !payload || !bars || !bars.length) return;

    const reqSym = state.selectedSymbol;
    const reqTf = state.timeframe;
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const upCol = isLight ? "#16A34A" : "#26A69A";
    const dnCol = isLight ? "#DC2626" : "#EF5350";

    const chartH = state.chartExpanded ? 580 : (window.innerWidth <= 760 ? 360 : 480);
    chartEl.style.height = chartH + "px";

    const tsOf = (b) => (is1h ? (b.time || b.date) : b.date);
    const emas = (is1h ? payload.emas_1h : payload.emas) || {};
    const levels = (is1h ? payload.levels_1h : payload.levels) || {};
    const rawMarkers = (is1h ? payload.markers_1h : payload.markers) || [];
    const barByTs = new Map();
    const idxByTs = new Map();
    const candles = bars.map((b, i) => {
      const t = tsOf(b);
      const tMs = typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(String(t));
      if (Number.isFinite(tMs)) {
        barByTs.set(tMs, b);
        idxByTs.set(tMs, i);
      }
      return {
        time: t,
        open: Number(b.open),
        high: Number(b.high),
        low: Number(b.low),
        close: Number(b.close),
        volume: Number(b.volume || 0),
      };
    });

    const mapEmaSeries = (key, enabled) => {
      if (!enabled || !Array.isArray(emas[key])) return [];
      const out = [];
      for (let i = 0; i < bars.length; i += 1) {
        if (emas[key][i] != null) out.push({ time: tsOf(bars[i]), value: Number(emas[key][i]) });
      }
      return out;
    };

    const tfKey = is1h ? "1h" : "1d";
    const tfData = {
      candles,
      ema9: mapEmaSeries("ema9", state.showEma9),
      ema21: mapEmaSeries("ema21", state.showEma21),
      ema50: mapEmaSeries("ema50", state.showEma50),
      ema200: [],
      rsi14: [],
      close_only: false,
    };

    const eventPins = rawMarkers.map((m) => {
      const kind = m.type === "quiet" ? "earnings"
        : m.type === "breakout" ? "deal"
          : m.type === "caution" ? "regulatory"
            : "corp";
      return {
        date: m.date,
        label: m.label || (m.type === "quiet" ? "Q" : m.type === "breakout" ? "BO" : m.type === "caution" ? "!" : "X"),
        title: `${m.date} · ${m.label || m.type}`,
        kind,
      };
    });

    const klineEv = {
      symbol: reqSym,
      timeframe: tfKey,
      close: Number(bars[bars.length - 1].close),
      breakout_level: levels.entry || levels.base_high || null,
      stop: levels.stop || null,
      target_2r: levels.target_2r || null,
      target_3r: null,
    };

    const renderPvStrip = (stat) => {
      if (!pvStripEl) return;
      if (!state.showPocketVol || !stat) {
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
      const isDark = !isLight;
      const rvolNum = stat.rvolPct;
      const rvolOk = rvolNum != null && rvolNum >= 100;
      const greyBg = isDark ? "rgba(148,163,184,0.18)" : "rgba(100,116,139,0.16)";
      const greyFg = isDark ? "#e2e8f0" : "#334155";
      const greenBg = isDark ? "rgba(38,166,154,0.22)" : "rgba(38,166,154,0.18)";
      const greenFg = isDark ? "#5eead4" : "#0f766e";
      const redBg = isDark ? "rgba(239,83,80,0.22)" : "rgba(239,83,80,0.16)";
      const redFg = isDark ? "#fca5a5" : "#991b1b";
      const tagBadge = stat.tag
        ? `<span style="padding:2px 7px;border-radius:5px;background:${stat.tag === "PP" ? "rgba(33,150,243,0.18)" : stat.tag === "DRY" ? "rgba(255,152,0,0.20)" : greyBg};color:${stat.tag === "PP" ? "#1e88e5" : stat.tag === "DRY" ? "#c2410c" : greyFg};">${stat.tag === "PP" ? "Pocket Pivot" : stat.tag === "DRY" ? "Dry Vol" : esc(stat.tag)}</span>`
        : "";
      pvStripEl.style.display = "flex";
      pvStripEl.innerHTML = [
        `<span style="padding:2px 8px;border-radius:5px;background:${greyBg};color:${greyFg};">Vol ${fmtVolL(stat.vol)}</span>`,
        stat.avgValCr != null ? `<span style="padding:2px 8px;border-radius:5px;background:${greenBg};color:${greenFg};">Avg &#8377;Vol: ${stat.avgValCr.toFixed(2)} Cr</span>` : "",
        rvolNum != null ? `<span style="padding:2px 8px;border-radius:5px;background:${rvolOk ? greenBg : redBg};color:${rvolOk ? greenFg : redFg};">RVol: ${Math.round(rvolNum)}%</span>` : "",
        tagBadge,
      ].filter(Boolean).join("");
    };

    const updateHud = (bar, prev) => {
      if (!hudEl || !bar) return;
      const chg = prev && prev.close > 0 ? ((bar.close - prev.close) / prev.close) * 100 : null;
      const up = bar.close >= bar.open;
      const col = up ? upCol : dnCol;
      const e9 = Number.isFinite(Number(bar._ema9)) ? fmtNum(bar._ema9, 2) : null;
      const e21 = Number.isFinite(Number(bar._ema21)) ? fmtNum(bar._ema21, 2) : null;
      const e50 = Number.isFinite(Number(bar._ema50)) ? fmtNum(bar._ema50, 2) : null;
      hudEl.innerHTML = `
        <span class="ipob-hud-sym">${esc(reqSym)}</span>
        <span>O <strong style="color:${col}">${fmtNum(bar.open, 2)}</strong></span>
        <span>H <strong style="color:${col}">${fmtNum(bar.high, 2)}</strong></span>
        <span>L <strong style="color:${col}">${fmtNum(bar.low, 2)}</strong></span>
        <span>C <strong style="color:${col}">${fmtNum(bar.close, 2)}</strong></span>
        ${chg != null ? `<strong style="color:${chg >= 0 ? upCol : dnCol}">${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</strong>` : ""}
        <span>Vol <strong>${fmtVol(bar.volume)}</strong></span>
        ${state.showEma9 && e9 ? `<span style="color:${isLight ? "#D97706" : "#FFD23F"}">E9 ${e9}</span>` : ""}
        ${state.showEma21 && e21 ? `<span style="color:${isLight ? "#2563EB" : "#60A5FA"}">E21 ${e21}</span>` : ""}
        ${state.showEma50 && e50 ? `<span style="color:${isLight ? "#9333EA" : "#C084FC"}">E50 ${e50}</span>` : ""}
      `;
    };

    chartEl.innerHTML = `<div class="skeleton skeleton-chart" style="height:100%;"></div>`;
    ensureKLineLoaded()
      .then(() => {
        if (state.selectedSymbol !== reqSym || state.timeframe !== reqTf) return;
        const liveHost = container.querySelector("#ipobChartBox");
        if (!liveHost) return;
        const tpEntry = Number(levels.entry || levels.base_high || 0);
        const tpStop = Number(levels.stop || 0);
        const tpTgt = Number(levels.target_2r || 0);
        const ipoTradePlan = tpEntry > 0 ? {
          side: "long",
          entry: tpEntry,
          stop: tpStop > 0 ? tpStop : null,
          target: tpTgt > 0 ? tpTgt : null,
          entryLabel: "IPO Entry",
          stopLabel: "Stop",
          targetLabel: "2R Tgt",
        } : null;
        const res = window.TightCoilKLine.render({
          container: liveHost,
          payload: { symbol: reqSym, timeframes: { [tfKey]: tfData } },
          tf: tfKey,
          tfData,
          ev: klineEv,
          tradePlan: ipoTradePlan,
          chartType: state.chartType || "candle_solid",
          logScale: Boolean(state.chartLogScale),
          rangeBars: 0,
          showEmas: Boolean(state.showEma9 || state.showEma21 || state.showEma50),
          showLevels: true,
          showTargets: true,
          showCoil: false,
          showPivots: false,
          showRsi: true,
          showPocketVol: Boolean(state.showPocketVol),
          pvOpts: { ppLen: 10, metric: "rvol", exclCurrent: true, paintCandles: true, showSma: true },
          showBoll: Boolean(state.showBoll),
          showVwap: Boolean(state.showVwap),
          showMacd: Boolean(state.showMacd),
          showAtr: Boolean(state.showAtr),
          events: [],
          onDrawToolChange: (activeTool) => {
            container.querySelectorAll("[data-ipob-draw]").forEach((b) => {
              const on = b.getAttribute("data-ipob-draw") === activeTool;
              b.classList.toggle("active", on);
              b.setAttribute("aria-pressed", on ? "true" : "false");
            });
          },
          onPv: renderPvStrip,
          onHud: updateHud,
        });
        if (!res || !res.ok) {
          liveHost.innerHTML = `<div style="padding:16px;color:var(--ink-3);">Unable to render KLineChart.</div>`;
          return;
        }
        const applySize = () => {
          if (window.TightCoilKLine && typeof window.TightCoilKLine.resize === "function") {
            window.TightCoilKLine.resize();
          }
        };
        if (typeof ResizeObserver !== "undefined") {
          state.resizeObserver = new ResizeObserver(applySize);
          state.resizeObserver.observe(liveHost);
        }
        state.resizeHandler = applySize;
        window.addEventListener("resize", state.resizeHandler);
      })
      .catch(() => {
        const liveHost = container.querySelector("#ipobChartBox");
        if (liveHost) liveHost.innerHTML = `<div style="padding:16px;color:var(--ink-3);">Couldn't load KLineChart.</div>`;
      });
  }

  function renderDetailHtml() {
    if (!state.selectedSymbol) return "";
    if (state.detailLoading) {
      return `<div class="ipob-card" id="ipobDetailCard">Loading chart for <strong>${esc(state.selectedSymbol)}</strong>...</div>`;
    }
    const p = state.detailPayload;
    if (!p || p.error) {
      return `<div class="ipob-card" id="ipobDetailCard">Not enough data for <strong>${esc(state.selectedSymbol)}</strong>${p && p.error ? `: ${esc(p.error)}` : ""}.</div>`;
    }
    const row = (state.timeframe === "1h" ? (p.row_1h || p.row) : p.row) || {};
    const signals = p.backtest_signals || [];
    const trailRef =
      state.calc.trailMode === "ema9"
        ? row.ema9
        : state.calc.trailMode === "prev_low"
          ? row.prev_day_low
          : row.ema21;
    const trailLabel =
      state.calc.trailMode === "ema9"
        ? "Close below EMA 9"
        : state.calc.trailMode === "prev_low"
          ? (row.is_fresh_ipo && !row.parabolic ? "Previous day's low (Fresh IPO)" : "Previous day's low")
          : "Close below EMA 21";

    return `
      <div class="ipob-card" id="ipobDetailCard">
        <div class="ipob-detail-head">
          <div class="ipob-detail-title">
            <h3>${esc(row.symbol)}</h3>
            ${rsCktBadges(row.symbol)}
            <span class="ipob-pill ipob-pill-forming">${state.timeframe.toUpperCase()}</span>
            ${row.day_badge ? `<span class="ipob-pill ipob-pill-day">${esc(row.day_badge)}</span>` : ""}
            ${statusPill(row.status)}
            ${row.risk_label ? `<span class="ipob-pill ipob-pill-risk">${esc(row.risk_label)}</span>` : ""}
            ${row.quiet_label ? `<span class="ipob-pill ipob-pill-mint">${esc(row.quiet_label)}</span>` : ""}
            ${row.volume_confirmed ? `<span class="ipob-pill ipob-pill-ready">Volume confirmed</span>` : ""}
            ${row.chase_warning ? `<span class="ipob-pill ipob-pill-warn">Don't chase (+${fmtNum(row.chase_pct, 1)}%)</span>` : ""}
            ${row.caution ? `<span class="ipob-pill ipob-pill-failed">Caution: heavy-vol red</span>` : ""}
            ${row.parabolic ? `<span class="ipob-pill ipob-pill-warn">Parabolic move</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="ipob-close-btn" id="ipobOpenFullChartBtn">Full Chart &rarr;</button>
            <button type="button" class="ipob-close-btn" id="ipobCloseDetailBtn">Close &times;</button>
          </div>
        </div>
        <div class="ipob-note" style="margin-top:0;margin-bottom:10px;">
          ${esc(row.status_reason || "")} &middot; Listing date: <strong class="ipob-mono">${esc(row.listing_date || "—")}</strong>
          (${row.listing_date_source === "nse" ? "NSE EQUITY_L" : "first cached bar"}) &middot; ${row.bars || 0} sessions
        </div>

        <div class="ipob-chart-controls">
          <div class="ipob-chart-btns">
            <button type="button" class="ipob-ct-btn${state.timeframe === "1d" ? " active" : ""}" data-chart-tf="1d">1D</button>
            <button type="button" class="ipob-ct-btn${state.timeframe === "1h" ? " active" : ""}" data-chart-tf="1h">1H</button>
            <button type="button" class="ipob-ct-btn${state.showEma9 ? " active" : ""}" id="ipobToggleEma9">EMA 9</button>
            <button type="button" class="ipob-ct-btn${state.showEma21 ? " active" : ""}" id="ipobToggleEma21">EMA 21</button>
            <button type="button" class="ipob-ct-btn${state.showEma50 ? " active" : ""}" id="ipobToggleEma50">EMA 50</button>
            <button type="button" class="ipob-ct-btn${state.showPocketVol ? " active" : ""}" id="ipobTogglePocketVol" title="Simple Volume with Pocket Pivots (color-matched candles + HVQ/HVY/Q + Vol SMA50)">Pocket Pivot Vol</button>
            <button type="button" class="ipob-ct-btn${state.showBoll ? " active" : ""}" id="ipobToggleBoll">BOLL</button>
            <button type="button" class="ipob-ct-btn${state.showVwap ? " active" : ""}" id="ipobToggleVwap">VWAP</button>
            <button type="button" class="ipob-ct-btn${state.showMacd ? " active" : ""}" id="ipobToggleMacd">MACD</button>
            <button type="button" class="ipob-ct-btn${state.showAtr ? " active" : ""}" id="ipobToggleAtr">ATR</button>
            <button type="button" class="ipob-ct-btn${state.chartLogScale ? " active" : ""}" id="ipobToggleLog">Log</button>
            <button type="button" class="ipob-ct-btn" id="ipobChartReset">Reset</button>
            <button type="button" class="ipob-ct-btn" id="ipobSavePngBtn" title="Download chart PNG screenshot">Save Chart</button>
            <button type="button" class="ipob-ct-btn${state.chartExpanded ? " active" : ""}" id="ipobChartExpand">${state.chartExpanded ? "Shrink" : "Expand"}</button>
            <select id="ipobChartType" class="kline-type-select" aria-label="Chart type" title="Chart style">
              <option value="candle_solid"${state.chartType === "candle_solid" ? " selected" : ""}>Candles</option>
              <option value="candle_stroke"${state.chartType === "candle_stroke" ? " selected" : ""}>Hollow</option>
              <option value="ohlc"${state.chartType === "ohlc" ? " selected" : ""}>OHLC</option>
              <option value="line"${state.chartType === "line" ? " selected" : ""}>Line</option>
              <option value="area"${state.chartType === "area" ? " selected" : ""}>Area</option>
            </select>
          </div>
          <span class="ipob-mono" style="color:var(--ink-3);font-size:11px;">
            Base drop: <strong>${row.base_drop_pct != null ? fmtNum(row.base_drop_pct, 1) + "%" : "—"}</strong>
          </span>
        </div>

        <div class="chart-range-bar" role="group" aria-label="IPO Base drawing tools" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-bottom:6px;">
          <span class="kline-draw-tools" style="margin-inline-start:0;padding-inline-start:0;border-inline-start:0;">
            <button type="button" class="press btn-sm" data-ipob-draw="trendline" aria-pressed="false" title="Trendline segment (2 points)">&#9585; Trend</button>
            <button type="button" class="press btn-sm" data-ipob-draw="xline" aria-pressed="false" title="Extended straight line (2 points)">&#8596; X-Line</button>
            <button type="button" class="press btn-sm" data-ipob-draw="ray" aria-pressed="false" title="Extended ray (2 points)">&#8599; Ray</button>
            <button type="button" class="press btn-sm" data-ipob-draw="hline" aria-pressed="false" title="Horizontal line (1 point)">&#9473; H-Line</button>
            <button type="button" class="press btn-sm" data-ipob-draw="hray" aria-pressed="false" title="Horizontal ray right (1 point)">&rarr; H-Ray</button>
            <button type="button" class="press btn-sm" data-ipob-draw="vline" aria-pressed="false" title="Vertical date line (1 point)">&#9475; V-Line</button>
            <button type="button" class="press btn-sm" data-ipob-draw="channel" aria-pressed="false" title="Price channel (3 points)">&#9552; Channel</button>
            <button type="button" class="press btn-sm" data-ipob-draw="parallel" aria-pressed="false" title="Parallel lines (3 points)">&#8741; Parallel</button>
            <button type="button" class="press btn-sm" data-ipob-draw="box" aria-pressed="false" title="Shaded base / supply-demand zone (2 points)">&#9645; Box</button>
            <button type="button" class="press btn-sm" data-ipob-draw="fib" aria-pressed="false" title="Fibonacci retracement (2 points)">Fib</button>
            <button type="button" class="press btn-sm" data-ipob-draw="measure" aria-pressed="false" title="Measure price range &amp; % (2 points)">% Ruler</button>
            <button type="button" class="press btn-sm" data-ipob-draw="brush" aria-pressed="false" title="Freehand brush">Brush</button>
            <button type="button" class="press btn-sm" data-ipob-draw="pricetag" aria-pressed="false" title="Price tag on axis (1 point)">&#8377; Tag</button>
            <button type="button" class="press btn-sm" data-ipob-draw="note" aria-pressed="false" title="Pin a text note (1 point)">Note</button>
            <button type="button" class="press btn-sm" id="ipobClearDrawBtn" title="Clear drawings on this chart">Clear</button>
          </span>
        </div>

        <div class="ipob-chart-wrap">
          <div class="ipob-chart-hud" id="ipobChartHud"></div>
          <div class="ipob-chart-box" id="ipobChartBox"></div>
        </div>
        <div id="ipobPvStrip" class="pv-pill-strip" aria-label="Pocket pivot volume summary" style="display:none;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 4px 2px;font-size:11.5px;font-weight:700;"></div>
        <div class="ipob-legend">
          ${state.showEma9 ? `<span><span class="ipob-dot" style="background:#D97706"></span>EMA 9 / Quiet Day</span>` : ""}
          ${state.showEma21 ? `<span><span class="ipob-dot" style="background:#2563EB"></span>EMA 21</span>` : ""}
          ${state.showEma50 ? `<span><span class="ipob-dot" style="background:#9333EA"></span>EMA 50</span>` : ""}
          <span><span class="ipob-dot" style="background:#16A34A"></span>Breakout / 2R Target</span>
          <span><span class="ipob-dot" style="background:#DC2626"></span>Stop / Caution</span>
          ${state.showPocketVol ? `<span><span class="ipob-dot" style="background:#2196f3"></span>PP Vol</span><span><span class="ipob-dot" style="background:#26a69a"></span>High Up</span><span><span class="ipob-dot" style="background:#ef5350"></span>High Dn</span><span><span class="ipob-dot" style="background:#ff9800"></span>Dry Vol</span>` : ""}
        </div>

        <div class="ipob-grid-2">
          <div class="ipob-panel">
            <h4>Risk Calculator</h4>
            <div class="ipob-form-grid">
              <label class="ipob-field">Capital (₹)<input type="number" id="ipobCalcCap" value="${esc(state.calc.capital)}" min="1000" step="1000" /></label>
              <label class="ipob-field">Entry (₹)<input type="number" id="ipobCalcEntry" value="${esc(state.calc.entry)}" min="0.05" step="0.05" /></label>
              <label class="ipob-field">Stop % (default 5, max 6)<input type="number" id="ipobCalcStop" value="${esc(state.calc.stopPct)}" min="0.5" max="10" step="0.25" /></label>
              <label class="ipob-field">Risk per trade %<input type="number" id="ipobCalcRisk" value="${esc(state.calc.riskPct)}" min="0.1" max="5" step="0.1" /></label>
              <label class="ipob-field">Brokerage + Slippage %<input type="number" id="ipobCalcSlip" value="${esc(state.calc.slippagePct)}" min="0" max="2" step="0.05" /></label>
            </div>
            <div id="ipobCalcOut"></div>
          </div>

          <div class="ipob-panel">
            <h4>Exit Plan</h4>
            <div class="ipob-form-grid">
              <label class="ipob-field">Sell 50% at (R multiple)<input type="number" id="ipobPartialR" value="${esc(state.calc.partialR)}" min="1" max="10" step="0.25" /></label>
              <label class="ipob-field">Trail remainder with
                <select id="ipobTrailMode">
                  <option value="ema9" ${state.calc.trailMode === "ema9" ? "selected" : ""}>Close below EMA 9</option>
                  <option value="ema21" ${state.calc.trailMode === "ema21" ? "selected" : ""}>Close below EMA 21</option>
                  <option value="prev_low" ${state.calc.trailMode === "prev_low" ? "selected" : ""}>${row.is_fresh_ipo && !row.parabolic ? "Prev day low (Fresh IPO)" : "Prev day low (parabolic)"}</option>
                </select>
              </label>
            </div>
            <div class="ipob-out-box" style="margin-top:10px;">
              <div class="ipob-out-label">Active trailing reference (${esc(trailLabel)})</div>
              <div class="ipob-out-val">${fmtInr(trailRef)}</div>
            </div>
            <div class="ipob-note">
              ${row.parabolic ? `<strong>Parabolic move detected:</strong> previous day's low (${fmtInr(row.prev_day_low)}) is offered to lock in gains faster.<br/>` : ""}
              ${row.caution ? `<strong>Caution flag:</strong> heavy-volume red candle after a sharp rally.` : "Watch for heavy-volume red candles after sharp rallies as exhaustion warnings."}
            </div>
            <div class="ipob-trade-note-box">
              <label class="ipob-field">My Trade Note (saved in browser)
                <input type="text" id="ipobTradeNote" maxlength="280" placeholder="e.g. Wait for 1H close above high, half size..." value="${esc(loadNotes()[String(row.symbol || "").toUpperCase()] || "")}" />
              </label>
              <span id="ipobNoteSaved" class="ipob-mono" style="font-size:10.5px;color:var(--up);"></span>
            </div>
          </div>
        </div>

        ${signals.length ? `
          <div style="margin-top:14px;">
            <h4 style="margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:0.04em;color:var(--ink-3);">Past Signals on ${esc(row.symbol)} (${signals.length})</h4>
            <div class="ipob-table-wrap">
              <table class="ipob-table" style="min-width:600px;">
                <thead><tr><th>Quiet Day</th><th>Breakout</th><th class="ipob-num">Entry</th><th class="ipob-num">Stop</th><th class="ipob-num">Vol Ratio</th><th>Outcome</th><th class="ipob-num">Max Gain%</th><th class="ipob-num">R</th></tr></thead>
                <tbody>
                  ${signals.slice().reverse().map((s) => `
                    <tr>
                      <td class="ipob-mono">${esc(s.quiet_date)} (${esc(s.quiet_window)}d)</td>
                      <td class="ipob-mono">${esc(s.breakout_date)}</td>
                      <td class="ipob-mono ipob-num">${fmtNum(s.entry)}</td>
                      <td class="ipob-mono ipob-num">${fmtNum(s.stop)}</td>
                      <td class="ipob-mono ipob-num">${s.breakout_vol_ratio != null ? fmtNum(s.breakout_vol_ratio, 2) + "x" : "—"}${s.volume_confirmed ? " ✓" : ""}</td>
                      <td>${esc(s.outcome)}</td>
                      <td class="ipob-mono ipob-num">${s.max_gain_pct != null ? fmtNum(s.max_gain_pct, 1) + "%" : "—"}</td>
                      <td class="ipob-mono ipob-num">${s.r_multiple != null ? (s.r_multiple > 0 ? "+" : "") + fmtNum(s.r_multiple, 2) : (s.current_r != null ? fmtNum(s.current_r, 2) + "*" : "—")}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>
          </div>` : ""}
      </div>
    `;
  }

  function renderHighPrioritySection() {
    const rows = getActiveRows();
    const pins = loadPins();
    const fresh = sortPriority(
      rows.filter((r) => r.is_fresh_ipo && (r.status === "Triggered" || r.status === "Ready" || r.status === "Forming"))
    );
    let filtered = fresh.filter((r) => {
      if (state.ageFilter === "5-10") return (r.trading_day_num || 0) >= 5 && (r.trading_day_num || 0) <= 10;
      if (state.ageFilter === "11-21") return (r.trading_day_num || 0) >= 11 && (r.trading_day_num || 0) <= 21;
      return true;
    });
    if (state.hpQuickFilter === "vol") {
      filtered = filtered.filter((r) => r.volume_confirmed);
    } else if (state.hpQuickFilter === "nocaution") {
      filtered = filtered.filter((r) => !r.caution && !r.has_caution_since_bo);
    } else if (state.hpQuickFilter === "confluence") {
      filtered = filtered.filter((r) => r.confluence_1d_1h);
    } else if (state.hpQuickFilter === "liq") {
      filtered = filtered.filter((r) => !r.low_liquidity);
    } else if (state.hpQuickFilter === "pinned") {
      filtered = filtered.filter((r) => pins.has(String(r.symbol || "").toUpperCase()));
    } else if (state.hpQuickFilter === "tightest") {
      filtered = [...filtered].sort((a, b) => (a.base_drop_pct ?? 999) - (b.base_drop_pct ?? 999));
    }
    // Pinned symbols always float to top while preserving relative order
    if (pins.size > 0 && state.hpQuickFilter !== "tightest") {
      filtered = [...filtered].sort((a, b) => {
        const pa = pins.has(String(a.symbol || "").toUpperCase()) ? 0 : 1;
        const pb = pins.has(String(b.symbol || "").toUpperCase()) ? 0 : 1;
        return pa - pb;
      });
    }
    return `
      <div class="ipob-hp-section">
        <div class="ipob-hp-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3>High Priority: Recent IPOs (${state.timeframe.toUpperCase()})</h3>
            <span class="ipob-pill ipob-pill-risk">Short history - higher risk</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${[["ALL", "All"], ["5-10", "Day 5-10"], ["11-21", "Day 11-21"]].map(([k, lbl]) => `
              <button type="button" class="ipob-close-btn ${state.ageFilter === k ? "ipob-tf-btn active" : ""}" data-age-filter="${k}">${lbl}</button>
            `).join("")}
            <span class="ipob-hp-sep" aria-hidden="true"></span>
            ${[["pinned", `★ Pinned${pins.size ? ` (${pins.size})` : ""}`], ["liq", "Liq OK"], ["vol", "Vol ✓"], ["nocaution", "No Caution"], ["tightest", "Tightest"], ["confluence", "1D+1H ★"]].map(([k, lbl]) => `
              <button type="button" class="ipob-close-btn ${state.hpQuickFilter === k ? "ipob-tf-btn active" : ""}" data-hp-qf="${k}">${lbl}</button>
            `).join("")}
          </div>
        </div>
        ${filtered.length ? `
          <div class="ipob-hp-grid">
            ${filtered.map((r) => {
              const symU = String(r.symbol || "").toUpperCase();
              const isPinned = pins.has(symU);
              const cls = r.status === "Triggered" ? "hp-triggered" : r.status === "Ready" ? "hp-ready" : "hp-forming";
              const isTrig = r.status === "Triggered";
              const boAge = r.breakout_age_bars != null ? r.breakout_age_bars : null;
              const lbl = isTrig
                ? (r.is_fresh_bo ? `Fresh BO${boAge != null ? ` (${boAge}d)` : ""}` : `Extended BO${boAge != null ? ` (${boAge}d)` : ""}`)
                : freshStatusLabel(r.status);
              const rLive = r.current_r != null ? `${r.current_r > 0 ? "+" : ""}${fmtNum(r.current_r, 2)}R` : null;
              const rsVal = r.rs_vs_nifty_pct;
              const vduVal = r.vdu_pct;
              const turnCr = r.avg_turnover_cr;
              return `
                <div class="ipob-hp-card ${cls} ${isTrig && !r.volume_confirmed ? "hp-lowvol" : ""} ${isPinned ? "hp-pinned" : ""}" role="button" tabindex="0" data-sym="${esc(r.symbol)}">
                  <div class="ipob-hp-top">
                    <span style="display:flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;">
                      <strong>${esc(r.symbol)}</strong>
                      ${r.setup_grade ? `<span class="ipob-pill ipob-grade ipob-grade-${esc(String(r.setup_grade).replace("+", "p").toLowerCase())}" title="Setup score ${r.setup_score ?? "—"}/100">${esc(r.setup_grade)}</span>` : ""}
                      ${r.confluence_1d_1h ? `<span class="ipob-pill ipob-pill-conf" title="Active on both 1D and 1H">1D+1H ★</span>` : ""}
                      ${r.base_label ? `<span class="ipob-pill ipob-pill-base">${esc(r.base_label)}</span>` : ""}
                    </span>
                    <span style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                      <button type="button" class="ipob-pin-btn ${isPinned ? "active" : ""}" data-pin-sym="${esc(symU)}" title="${isPinned ? "Unpin" : "Pin to top"}" aria-label="Pin ${esc(symU)}">${isPinned ? "★" : "☆"}</button>
                      ${r.day_badge ? `<span class="ipob-pill ipob-pill-day">${esc(r.day_badge)}</span>` : ""}
                    </span>
                  </div>
                  <div class="ipob-hp-meta">
                    <span class="ipob-pill ${isTrig ? "ipob-pill-triggered" : r.status === "Ready" ? "ipob-pill-ready" : "ipob-pill-day"}">${esc(lbl)}</span>
                    ${isTrig ? (r.volume_confirmed ? `<span class="ipob-pill ipob-pill-mint">Vol ✓</span>` : `<span class="ipob-pill ipob-pill-warn">Low Vol</span>`) : ""}
                    ${vduVal != null ? `<span class="ipob-pill ${vduVal <= 50 ? "ipob-pill-mint" : "ipob-pill-eod"}" title="Today's volume vs prior 10d avg">VDU ${vduVal}%</span>` : ""}
                    ${rsVal != null ? `<span class="ipob-pill ${rsVal >= 0 ? "ipob-pill-mint" : "ipob-pill-risk"}" title="Return vs Nifty 50 since first bar">RS ${rsVal >= 0 ? "+" : ""}${fmtNum(rsVal, 1)}%</span>` : ""}
                    ${r.golden_zone ? `<span class="ipob-pill ipob-pill-warn" title="Fib 0.5–0.618 Golden Zone bounce (${r.fib_618 ?? "—"}–${r.fib_50 ?? "—"})">&#10024; ${esc(r.golden_zone_label || "Golden Zone")}</span>` : ""}
                    ${r.uturn_status === "Triggered" || r.uturn_status === "Ready" ? `<span class="ipob-pill ipob-pill-conf" title="IPO U-turn ${esc(r.uturn_status)} (broke listing low, reclaimed EMA10/20)">&#8634; U-turn</span>` : ""}
                    ${r.low_liquidity ? `<span class="ipob-pill ipob-pill-warn" title="Avg turnover ${turnCr != null ? fmtNum(turnCr, 1) : "—"} Cr">Low Liq</span>` : ""}
                    ${r.near_circuit ? `<span class="ipob-pill ipob-pill-risk">${esc(r.near_circuit)}</span>` : ""}
                    ${(r.chase_warning || r.gap_chase_warning) ? `<span class="ipob-pill ipob-pill-risk">${r.gap_chase_warning ? "Gap Risk" : "Chase Risk"}</span>` : ""}
                    ${(r.caution || r.has_caution_since_bo) ? `<span class="ipob-pill ipob-pill-risk">Caution</span>` : ""}
                    ${r.lockin_alert ? `<span class="ipob-pill ipob-pill-lockin" title="30d: ${esc(r.lockin_30d_date || "—")} · 90d: ${esc(r.lockin_90d_date || "—")}">${esc(r.lockin_alert)}</span>` : ""}
                  </div>
                  <div class="ipob-hp-nums ipob-mono">
                    <span>Close ${fmtNum(r.close)}</span>
                    ${r.base_drop_pct != null ? `<span>Base -${fmtNum(r.base_drop_pct, 1)}%</span>` : ""}
                    ${turnCr != null ? `<span>₹${fmtNum(turnCr, 1)}Cr</span>` : ""}
                  </div>
                  ${isTrig && r.entry != null ? `
                    <div class="ipob-hp-trade ipob-mono">
                      <span>E ${fmtNum(r.entry)}</span>
                      <span>SL ${fmtNum(r.stop)}</span>
                      <span>2R ${fmtNum(r.target_2r)}</span>
                      ${rLive ? `<strong class="${r.current_r >= 0 ? "ipob-r-pos" : "ipob-r-neg"}">${rLive}</strong>` : ""}
                    </div>` : ""}
                </div>`;
            }).join("")}
          </div>
        ` : `<div style="font-size:13px;color:var(--ink-3);padding:6px 2px;">No fresh IPO setups match this filter</div>`}
      </div>
    `;
  }

  function renderScannerTab() {
    const rows = getFilteredRows();
    const sortArrow = (k) => (state.sortKey === k ? (state.sortDir === "asc" ? " ▲" : " ▼") : "");
    return `
      ${renderHighPrioritySection()}
      ${renderDetailHtml()}
      <div class="ipob-card">
        <div class="ipob-filters">
          <input type="search" class="ipob-input" id="ipobSearch" placeholder="Search symbol (e.g. MOLBIO)..." value="${esc(state.search)}" />
          <select class="ipob-select" id="ipobAgeSel" aria-label="Filter by listing age">
            <option value="ALL" ${state.ageFilter === "ALL" ? "selected" : ""}>All ages</option>
            <option value="5-10" ${state.ageFilter === "5-10" ? "selected" : ""}>Day 5-10</option>
            <option value="11-21" ${state.ageFilter === "11-21" ? "selected" : ""}>Day 11-21</option>
          </select>
          <select class="ipob-select" id="ipobStatusSel" aria-label="Filter by status">
            <option value="ALL" ${state.statusFilter === "ALL" ? "selected" : ""}>All statuses</option>
            <option value="Ready" ${state.statusFilter === "Ready" ? "selected" : ""}>Ready</option>
            <option value="Triggered" ${state.statusFilter === "Triggered" ? "selected" : ""}>Triggered</option>
            <option value="Forming" ${state.statusFilter === "Forming" ? "selected" : ""}>Forming</option>
            <option value="Watching" ${state.statusFilter === "Watching" ? "selected" : ""}>Watching</option>
            <option value="Failed" ${state.statusFilter === "Failed" ? "selected" : ""}>Failed</option>
            <option value="Not enough data" ${state.statusFilter === "Not enough data" ? "selected" : ""}>Not enough data</option>
          </select>
          <label class="ipob-check"><input type="checkbox" id="ipobVolOnly" ${state.volConfirmedOnly ? "checked" : ""} /> Volume confirmed</label>
          <label class="ipob-check"><input type="checkbox" id="ipobCautionOnly" ${state.cautionOnly ? "checked" : ""} /> Caution only</label>
          <span class="ipob-mono" style="margin-left:auto;font-size:12px;color:var(--ink-3);">${rows.length} stocks</span>
        </div>

        <div class="ipob-table-wrap">
          <table class="ipob-table">
            <thead>
              <tr>
                <th data-sort="symbol">Symbol${sortArrow("symbol")}</th>
                <th data-sort="trading_day_num">Age${sortArrow("trading_day_num")}</th>
                <th data-sort="status">Status${sortArrow("status")}</th>
                <th data-sort="quiet_window">Quiet Window${sortArrow("quiet_window")}</th>
                <th class="ipob-num" data-sort="base_drop_pct">Base Drop%${sortArrow("base_drop_pct")}</th>
                <th class="ipob-num" data-sort="close">Close${sortArrow("close")}</th>
                <th class="ipob-num" data-sort="entry">Entry${sortArrow("entry")}</th>
                <th class="ipob-num" data-sort="stop">Stop${sortArrow("stop")}</th>
                <th class="ipob-num" data-sort="breakout_vol_ratio">BO Vol${sortArrow("breakout_vol_ratio")}</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map((r) => `
                <tr data-sym="${esc(r.symbol)}" class="${state.selectedSymbol === r.symbol ? "selected" : ""}">
                  <td><strong>${esc(r.symbol)}</strong><div style="margin-top:3px;display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${rsCktBadges(r.symbol)}<span style="font-size:11px;color:var(--ink-4);">${r.bars || 0} bars</span></div></td>
                  <td>${r.day_badge ? `<span class="ipob-pill ${r.is_fresh_ipo ? "ipob-pill-day" : "ipob-pill-forming"}">${esc(r.day_badge)}</span>` : "—"}</td>
                  <td>${statusPill(r.status)}</td>
                  <td>${r.quiet_label ? `<span class="ipob-pill ipob-pill-mint">${esc(r.quiet_label)}</span>` : "—"}</td>
                  <td class="ipob-mono ipob-num">${r.base_drop_pct != null ? fmtNum(r.base_drop_pct, 1) + "%" : "—"}</td>
                  <td class="ipob-mono ipob-num">${fmtNum(r.close)}</td>
                  <td class="ipob-mono ipob-num">${fmtNum(r.entry)}</td>
                  <td class="ipob-mono ipob-num">${fmtNum(r.stop)}</td>
                  <td class="ipob-mono ipob-num">${r.breakout_vol_ratio != null ? fmtNum(r.breakout_vol_ratio, 2) + "x" : "—"}</td>
                  <td>
                    ${r.risk_label ? `<span class="ipob-pill ipob-pill-risk">Short history</span> ` : ""}
                    ${r.volume_confirmed ? `<span class="ipob-pill ipob-pill-ready">Vol ✓</span> ` : ""}
                    ${r.chase_warning ? `<span class="ipob-pill ipob-pill-warn">Chase +${fmtNum(r.chase_pct, 1)}%</span> ` : ""}
                    ${r.caution ? `<span class="ipob-pill ipob-pill-failed">Caution</span>` : ""}
                  </td>
                </tr>`).join("") : `<tr><td colspan="10" style="text-align:center;color:var(--ink-3);padding:20px;">No stocks match your filters.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderUturnTab() {
    const uRows = (state.summary && state.summary.uturn_rows) || [];
    const cu = (state.summary && state.summary.counts_uturn) || {};
    return `
      <div class="ipob-card" style="margin-bottom:12px;">
        <div class="ipob-hp-head">
          <strong>&#8634; IPO U-turn Setups (Priority 2 &middot; L &rarr; Q &rarr; B)</strong>
          <span class="ipob-mono" style="font-size:11.5px;color:var(--ink-3);">Triggered: ${cu.Triggered || 0} &middot; Ready: ${cu.Ready || 0} &middot; Watch: ${cu.Watch || 0}</span>
        </div>
        <div style="font-size:12px;color:var(--ink-3);margin:4px 0 10px;">
          10-year rule: Broke listing-day low (L) in 40d &rarr; Day 11+ reclaim &gt; L / EMA10 / EMA20 &rarr; 3d tight &le;6%, candle &le;4%, Vol &le;40%, &ge;&#8377;10Cr. <strong>SL -3.0%</strong> &middot; <strong>Exit 100% on first close &lt; EMA10</strong> (skip &gt;+5% gap).
        </div>
        ${uRows.length ? `
          <div class="ipob-hp-grid">
            ${uRows.map((u) => {
              const isTrig = u.uturn_status === "Triggered";
              const isReady = u.uturn_status === "Ready";
              return `
                <div class="ipob-hp-card ${isTrig ? "is-trig" : isReady ? "is-ready" : ""}" role="button" tabindex="0" data-sym="${esc(u.symbol)}">
                  <div class="ipob-hp-top">
                    <span style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <strong>${esc(u.symbol)}</strong>
                      <span class="ipob-pill ${isTrig ? "ipob-pill-triggered" : isReady ? "ipob-pill-ready" : "ipob-pill-day"}">${esc(u.uturn_status)}</span>
                      ${u.gap_skip ? `<span class="ipob-pill ipob-pill-risk">Skip Gap +${fmtNum(u.gap_pct, 1)}%</span>` : ""}
                    </span>
                    <span class="ipob-pill ipob-pill-day">${esc(u.day_badge || "")}</span>
                  </div>
                  <div class="ipob-hp-meta">
                    <span class="ipob-pill" title="Listing low broken on ${esc(u.broke_low_date || "—")}">L ${fmtNum(u.listing_low)}</span>
                    <span class="ipob-pill ${u.tight_3d_pct <= 6 ? "ipob-pill-mint" : ""}">3d ${fmtNum(u.tight_3d_pct, 1)}%</span>
                    <span class="ipob-pill ${u.last_candle_pct <= 4 ? "ipob-pill-mint" : ""}">Cdl ${fmtNum(u.last_candle_pct, 1)}%</span>
                    <span class="ipob-pill ${u.vol_pct_avg <= 40 ? "ipob-pill-mint" : ""}">Vol ${Math.round(u.vol_pct_avg || 0)}%</span>
                    ${u.low_liquidity ? `<span class="ipob-pill ipob-pill-warn">Low Liq</span>` : ""}
                    ${u.rs_vs_nifty_pct != null ? `<span class="ipob-pill ${u.rs_vs_nifty_pct >= 0 ? "ipob-pill-mint" : "ipob-pill-risk"}">RS ${u.rs_vs_nifty_pct >= 0 ? "+" : ""}${fmtNum(u.rs_vs_nifty_pct, 1)}%</span>` : ""}
                  </div>
                  <div class="ipob-hp-nums ipob-mono">
                    <span>Close ${fmtNum(u.close)}</span>
                    <span>&#8377;${fmtNum(u.avg_turnover_cr, 1)}Cr</span>
                    ${u.ema10 != null ? `<span>E10 ${fmtNum(u.ema10)}</span>` : ""}
                  </div>
                  ${u.entry != null ? `
                    <div class="ipob-hp-trade ipob-mono">
                      <span>E ${fmtNum(u.entry)}</span>
                      <span>SL ${fmtNum(u.stop)} (-3%)</span>
                      <span>Trail &lt;E10</span>
                    </div>
                  ` : ""}
                </div>`;
            }).join("")}
          </div>
        ` : `<div style="color:var(--ink-3);font-size:12.5px;">No IPO U-turn candidates yet — fresh setups will appear after the next Update site run.</div>`}
      </div>
    `;
  }

  function renderBacktestTab() {
    const all = (state.summary && state.summary.backtest_signals) || [];
    const q = state.btSearch.trim().toUpperCase();
    const filtered = all.filter((s) => {
      if (q && !String(s.symbol || "").toUpperCase().includes(q)) return false;
      if (state.btFilter !== "ALL" && s.outcome !== state.btFilter) return false;
      if (state.btVolConfirmedOnly && !s.volume_confirmed) return false;
      return true;
    });
    const closed = filtered.filter((s) => s.r_multiple != null);
    const avgR = closed.length ? closed.reduce((acc, s) => acc + Number(s.r_multiple), 0) / closed.length : null;
    const wins = filtered.filter((s) => s.outcome === "Target Hit").length;
    const fails = filtered.filter((s) => s.outcome === "Failed").length;
    const bs = (state.summary && state.summary.backtest_stats) || null;
    const fmtBucket = (label, b) => {
      if (!b || !b.count) return `<div class="ipob-bt-stat"><span class="ipob-bt-lbl">${esc(label)}</span><span class="ipob-mono">0</span></div>`;
      return `<div class="ipob-bt-stat">
        <span class="ipob-bt-lbl">${esc(label)}</span>
        <span class="ipob-mono"><strong>${b.count}</strong> &middot; WR ${b.win_rate_pct != null ? b.win_rate_pct + "%" : "—"} &middot; Avg R ${b.avg_r != null ? (b.avg_r > 0 ? "+" : "") + fmtNum(b.avg_r, 2) : "—"} &middot; Max ${b.avg_max_gain_pct != null ? fmtNum(b.avg_max_gain_pct, 1) + "%" : "—"}</span>
      </div>`;
    };

    return `
      ${bs ? `
      <div class="ipob-bt-breakdown">
        <div class="ipob-bt-group">
          <h4>By Breakout Volume</h4>
          ${fmtBucket("Vol ✓ (≥ 2x)", bs.vol_confirmed)}
          ${fmtBucket("Low Vol (< 2x)", bs.vol_unconfirmed)}
        </div>
        <div class="ipob-bt-group">
          <h4>By Listing Age</h4>
          ${fmtBucket("Day 3–10", bs.day_3_10)}
          ${fmtBucket("Day 11–21", bs.day_11_21)}
          ${fmtBucket("Day 22+", bs.day_22_plus)}
        </div>
        <div class="ipob-bt-group">
          <h4>By Base Depth</h4>
          ${fmtBucket("Tight (< 10%)", bs.base_lt_10)}
          ${fmtBucket("Standard (10–25%)", bs.base_10_25)}
        </div>
      </div>` : ""}
      <div class="ipob-card">
        <div class="ipob-filters">
          <input type="search" class="ipob-input" id="ipobBtSearch" placeholder="Filter symbol..." value="${esc(state.btSearch)}" />
          <select class="ipob-select" id="ipobBtFilter">
            <option value="ALL" ${state.btFilter === "ALL" ? "selected" : ""}>All outcomes</option>
            <option value="Target Hit" ${state.btFilter === "Target Hit" ? "selected" : ""}>Target Hit</option>
            <option value="Failed" ${state.btFilter === "Failed" ? "selected" : ""}>Failed</option>
            <option value="Open" ${state.btFilter === "Open" ? "selected" : ""}>Open</option>
            <option value="Open/Time Exit" ${state.btFilter === "Open/Time Exit" ? "selected" : ""}>Time Exit</option>
          </select>
          <label class="ipob-check"><input type="checkbox" id="ipobBtVolOnly" ${state.btVolConfirmedOnly ? "checked" : ""} /> Volume confirmed</label>
          <span class="ipob-mono" style="margin-left:auto;font-size:12px;color:var(--ink-3);">
            ${filtered.length} signals &middot; Wins: ${wins} &middot; Failed: ${fails} &middot; Avg R: ${avgR != null ? fmtNum(avgR, 2) : "—"}
          </span>
        </div>
        <div class="ipob-table-wrap">
          <table class="ipob-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Quiet Day</th>
                <th>Breakout</th>
                <th class="ipob-num">Entry</th>
                <th class="ipob-num">Stop</th>
                <th class="ipob-num">Vol Ratio</th>
                <th>Outcome</th>
                <th class="ipob-num">Max Gain%</th>
                <th class="ipob-num">R</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.slice(0, 200).map((s) => `
                <tr data-sym="${esc(s.symbol)}">
                  <td><strong>${esc(s.symbol)}</strong></td>
                  <td class="ipob-mono">${esc(s.quiet_date)} (${esc(s.quiet_window)}d)</td>
                  <td class="ipob-mono">${esc(s.breakout_date)}</td>
                  <td class="ipob-mono ipob-num">${fmtNum(s.entry)}</td>
                  <td class="ipob-mono ipob-num">${fmtNum(s.stop)}</td>
                  <td class="ipob-mono ipob-num">${s.breakout_vol_ratio != null ? fmtNum(s.breakout_vol_ratio, 2) + "x" : "—"}${s.volume_confirmed ? " ✓" : ""}</td>
                  <td>${s.outcome === "Failed" ? `<span class="ipob-pill ipob-pill-failed">Failed</span>` : s.outcome === "Target Hit" ? `<span class="ipob-pill ipob-pill-ready">Target Hit</span>` : esc(s.outcome)}</td>
                  <td class="ipob-mono ipob-num">${s.max_gain_pct != null ? fmtNum(s.max_gain_pct, 1) + "%" : "—"}</td>
                  <td class="ipob-mono ipob-num">${s.r_multiple != null ? (s.r_multiple > 0 ? "+" : "") + fmtNum(s.r_multiple, 2) : (s.current_r != null ? fmtNum(s.current_r, 2) + "*" : "—")}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        ${filtered.length > 200 ? `<div class="ipob-note">Showing most recent 200 of ${filtered.length} signals. Filter by symbol to inspect older history.</div>` : ""}
      </div>
    `;
  }

  function renderHowItWorksTab() {
    const cfg = (state.summary && state.summary.config) || {};
    return `
      <div class="ipob-card">
        <div class="ipob-rules-list">
          <div class="ipob-rule-box">
            <h4>1. Scanner Rules</h4>
            <ul>
              <li>Universe: NSE stocks listed in the last <strong>${cfg.max_age_days ?? 60} days</strong> (&le; <strong>${cfg.max_trading_days ?? 42}</strong> trading sessions). Older IPOs live in the Young IPOs (&lt; 1Y) section.</li>
              <li>Shallow base: max <strong>${cfg.max_base_drop_pct ?? 25}%</strong> drop from highest high since listing.</li>
              <li>Volume contraction: <strong>${cfg.vol_short_window ?? 5}d</strong> avg vol &lt; <strong>${cfg.vol_long_window ?? 20}d</strong> avg (or available days).</li>
              <li>Quiet day: lowest vol in flexible <strong>${cfg.quiet_min_lookback ?? 3}–${cfg.quiet_max_lookback ?? 10}</strong> sessions; longer windows rank higher.</li>
              <li>Tight range: day's range % below avg of previous <strong>${cfg.tight_range_lookback ?? 10}</strong> sessions.</li>
            </ul>
          </div>
          <div class="ipob-rule-box">
            <h4>2. Entry &amp; Risk</h4>
            <ul>
              <li>Trigger when price crosses above the quiet day's high.</li>
              <li><strong>Volume confirmed</strong> if breakout volume &ge; <strong>${cfg.breakout_vol_mult ?? 2}x</strong> prior 20d avg.</li>
              <li><strong>Don't chase</strong> warning if price is &gt; <strong>${cfg.chase_warn_pct ?? 5}%</strong> above entry.</li>
              <li>Risk default <strong>${cfg.risk_default_pct ?? 1}%</strong>; stop default <strong>${cfg.stop_default_pct ?? 5}%</strong>, max <strong>${cfg.stop_max_pct ?? 6}%</strong> (3–4% suggested for pre-placed orders); position capped at <strong>${cfg.position_cap_pct ?? 20}%</strong> of capital.</li>
            </ul>
          </div>
          <div class="ipob-rule-box">
            <h4>3. Exit &amp; Caution</h4>
            <ul>
              <li>Sell <strong>50%</strong> into strength (default <strong>${cfg.partial_exit_r ?? 2}R</strong>, editable).</li>
              <li>Trail remainder on close below <strong>EMA 9</strong> or <strong>EMA 21</strong> (your choice).</li>
              <li>In parabolic moves, <strong>previous day's low</strong> is offered as trailing stop.</li>
              <li>Heavy-volume red candle (&ge; ${cfg.caution_vol_mult ?? 2}x vol after sharp rally) is flagged <strong>Caution</strong>.</li>
            </ul>
          </div>
        </div>
      </div>
    `;
  }

  function bindEvents(container) {
    container.querySelectorAll(".ipob-kpi").forEach((el) => {
      el.addEventListener("click", () => {
        const st = el.getAttribute("data-status");
        state.statusFilter = st;
        state.activeTab = "scanner";
        renderAll(container);
      });
    });

    container.querySelectorAll(".ipob-subtab").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeTab = el.getAttribute("data-tab");
        renderAll(container);
      });
    });

    const search = container.querySelector("#ipobSearch");
    if (search) {
      search.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const next = container.querySelector("#ipobSearch");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }

    container.querySelectorAll("[data-tf-btn]").forEach((el) => {
      el.addEventListener("click", () => {
        state.timeframe = el.getAttribute("data-tf-btn");
        if (state.detailPayload) {
          const row = state.timeframe === "1h" ? (state.detailPayload.row_1h || state.detailPayload.row || {}) : (state.detailPayload.row || {});
          state.calc.entry = Number(row.entry || row.close || 0);
          if (row.is_fresh_ipo || row.parabolic) state.calc.trailMode = "prev_low";
        }
        renderAll(container);
      });
    });

    container.querySelectorAll("[data-age-filter]").forEach((el) => {
      el.addEventListener("click", () => {
        state.ageFilter = el.getAttribute("data-age-filter");
        renderAll(container);
      });
    });

    container.querySelectorAll("[data-ipol-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.getAttribute("data-ipol-toggle");
        state.listExpanded[k] = !state.listExpanded[k];
        renderAll(container);
      });
    });

    container.querySelectorAll("[data-ipol-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sym = btn.getAttribute("data-ipol-star");
        const on = toggleStarSym(sym);
        btn.classList.toggle("starred", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.innerHTML = on ? "&#9733;" : "&#9734;";
      });
    });

    container.querySelectorAll("[data-ipol-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-ipol-sym");
        if (!sym) return;
        const in2m = (state.summary && state.summary.rows || []).some((r) => r.symbol === sym);
        if (in2m) {
          state.activeTab = "scanner";
          selectSymbol(container, sym);
        } else if (window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        } else {
          selectSymbol(container, sym);
        }
      });
    });

    container.querySelectorAll("[data-pin-sym]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePin(btn.getAttribute("data-pin-sym"));
        renderAll(container);
      });
    });

    container.querySelectorAll(".ipob-hp-card[data-sym]").forEach((el) => {
      el.addEventListener("click", () => {
        const sym = el.getAttribute("data-sym");
        state.activeTab = "scanner";
        selectSymbol(container, sym);
      });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const sym = el.getAttribute("data-sym");
          state.activeTab = "scanner";
          selectSymbol(container, sym);
        }
      });
    });

    container.querySelectorAll("[data-hp-qf]").forEach((el) => {
      el.addEventListener("click", () => {
        const k = el.getAttribute("data-hp-qf");
        state.hpQuickFilter = state.hpQuickFilter === k ? "ALL" : k;
        renderAll(container);
      });
    });

    container.querySelector("#ipobAgeSel")?.addEventListener("change", (e) => {
      state.ageFilter = e.target.value;
      renderAll(container);
    });

    container.querySelector("#ipobStatusSel")?.addEventListener("change", (e) => {
      state.statusFilter = e.target.value;
      renderAll(container);
    });
    container.querySelector("#ipobVolOnly")?.addEventListener("change", (e) => {
      state.volConfirmedOnly = e.target.checked;
      renderAll(container);
    });
    container.querySelector("#ipobCautionOnly")?.addEventListener("change", (e) => {
      state.cautionOnly = e.target.checked;
      renderAll(container);
    });

    container.querySelectorAll(".ipob-table th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.getAttribute("data-sort");
        if (state.sortKey === k) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        else { state.sortKey = k; state.sortDir = k === "symbol" || k === "status" ? "asc" : "desc"; }
        renderAll(container);
      });
    });

    container.querySelectorAll(".ipob-table tbody tr[data-sym]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const sym = tr.getAttribute("data-sym");
        state.activeTab = "scanner";
        selectSymbol(container, sym);
      });
    });

    container.querySelector("#ipobOpenFullChartBtn")?.addEventListener("click", () => {
      const sym = state.selectedSymbol;
      if (!sym || !window.TightCoilApp || typeof window.TightCoilApp.selectSymbol !== "function") return;
      const is1h = state.timeframe === "1h";
      const lv = state.detailPayload ? ((is1h ? state.detailPayload.levels_1h : state.detailPayload.levels) || {}) : {};
      const plan = Number(lv.entry || 0) > 0 ? {
        side: "long",
        entry: Number(lv.entry),
        stop: Number(lv.stop || 0) > 0 ? Number(lv.stop) : null,
        target: Number(lv.target_2r || 0) > 0 ? Number(lv.target_2r) : null,
        entryLabel: "IPO Entry",
        stopLabel: "Stop",
        targetLabel: "2R Tgt",
      } : null;
      const customPayload = buildCustomPayload(sym, state.detailPayload);
      window.TightCoilApp.selectSymbol(sym, is1h ? "1h" : "1d", plan, customPayload);
    });

    container.querySelector("#ipobCloseDetailBtn")?.addEventListener("click", () => {
      destroyChart();
      state.selectedSymbol = null;
      state.detailPayload = null;
      renderAll(container);
    });

    container.querySelectorAll("[data-chart-tf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tf = btn.getAttribute("data-chart-tf") || "1d";
        if (state.timeframe === tf) return;
        state.timeframe = tf;
        renderAll(container);
      });
    });

    container.querySelector("#ipobToggleEma9")?.addEventListener("click", () => {
      state.showEma9 = !state.showEma9;
      renderAll(container);
    });

    container.querySelector("#ipobToggleEma21")?.addEventListener("click", () => {
      state.showEma21 = !state.showEma21;
      renderAll(container);
    });

    container.querySelector("#ipobToggleEma50")?.addEventListener("click", () => {
      state.showEma50 = !state.showEma50;
      renderAll(container);
    });
    container.querySelector("#ipobTogglePocketVol")?.addEventListener("click", () => {
      state.showPocketVol = !state.showPocketVol;
      renderAll(container);
    });
    container.querySelector("#ipobToggleBoll")?.addEventListener("click", () => {
      state.showBoll = !state.showBoll;
      renderAll(container);
    });
    container.querySelector("#ipobToggleVwap")?.addEventListener("click", () => {
      state.showVwap = !state.showVwap;
      renderAll(container);
    });
    container.querySelector("#ipobToggleMacd")?.addEventListener("click", () => {
      state.showMacd = !state.showMacd;
      renderAll(container);
    });
    container.querySelector("#ipobToggleAtr")?.addEventListener("click", () => {
      state.showAtr = !state.showAtr;
      renderAll(container);
    });

    container.querySelector("#ipobToggleLog")?.addEventListener("click", () => {
      state.chartLogScale = !state.chartLogScale;
      renderAll(container);
    });

    container.querySelector("#ipobChartReset")?.addEventListener("click", () => {
      if (window.TightCoilKLine && typeof window.TightCoilKLine.applyRange === "function") {
        window.TightCoilKLine.applyRange(0);
      } else if (state.chartInstance) {
        state.chartInstance.timeScale().fitContent();
      }
    });

    container.querySelector("#ipobSavePngBtn")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      if (!window.TightCoilKLine || typeof window.TightCoilKLine.getPictureDataUrl !== "function") return;
      const url = window.TightCoilKLine.getPictureDataUrl();
      if (!url) return;
      const a = document.createElement("a");
      a.download = `${state.selectedSymbol || "ipo"}_${state.timeframe}.png`;
      a.href = url;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 1500);
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = "Saved ✓";
        setTimeout(() => { btn.textContent = orig; }, 1600);
      }
    });

    container.querySelector("#ipobChartType")?.addEventListener("change", (e) => {
      state.chartType = e.target.value || "candle_solid";
      if (window.TightCoilKLine && typeof window.TightCoilKLine.setChartType === "function") {
        window.TightCoilKLine.setChartType(state.chartType);
      }
    });

    container.querySelectorAll("[data-ipob-draw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!window.TightCoilKLine || !window.TightCoilKLine.isActive()) return;
        const tool = btn.getAttribute("data-ipob-draw");
        const cur = window.TightCoilKLine.getActiveTool();
        window.TightCoilKLine.setDrawingTool(cur === tool ? null : tool);
      });
    });

    container.querySelector("#ipobClearDrawBtn")?.addEventListener("click", () => {
      if (window.TightCoilKLine && typeof window.TightCoilKLine.clearDrawings === "function") {
        window.TightCoilKLine.clearDrawings();
      }
    });

    container.querySelector("#ipobChartExpand")?.addEventListener("click", () => {
      state.chartExpanded = !state.chartExpanded;
      renderAll(container);
    });

    // Risk calculator inputs (live update without full re-render)
    const bindNum = (id, key) => {
      container.querySelector(id)?.addEventListener("input", (e) => {
        state.calc[key] = e.target.value;
        renderCalcOutputs(container);
      });
    };
    bindNum("#ipobCalcCap", "capital");
    bindNum("#ipobCalcEntry", "entry");
    bindNum("#ipobCalcStop", "stopPct");
    bindNum("#ipobCalcRisk", "riskPct");
    bindNum("#ipobCalcSlip", "slippagePct");
    bindNum("#ipobPartialR", "partialR");

    const noteInput = container.querySelector("#ipobTradeNote");
    if (noteInput) {
      noteInput.addEventListener("input", (e) => {
        saveNote(state.selectedSymbol, e.target.value);
        const s = container.querySelector("#ipobNoteSaved");
        if (s) s.textContent = "Saved";
      });
    }

    container.querySelector("#ipobTrailMode")?.addEventListener("change", (e) => {
      state.calc.trailMode = e.target.value;
      renderAll(container);
    });

    // Backtest filters
    const btSearch = container.querySelector("#ipobBtSearch");
    if (btSearch) {
      btSearch.addEventListener("input", (e) => {
        state.btSearch = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const next = container.querySelector("#ipobBtSearch");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }
    container.querySelector("#ipobBtFilter")?.addEventListener("change", (e) => {
      state.btFilter = e.target.value;
      renderAll(container);
    });
    container.querySelector("#ipobBtVolOnly")?.addEventListener("change", (e) => {
      state.btVolConfirmedOnly = e.target.checked;
      renderAll(container);
    });
  }

  function renderAll(container) {
    if (!container) return;
    if (state.error) {
      container.innerHTML = `<div class="ipob-wrap"><div class="ipob-card">Could not load IPO Base Setup: ${esc(state.error)}</div></div>`;
      return;
    }
    if (!state.summary) {
      renderLoading(container);
      return;
    }
    const counts = getActiveCounts();
    const listingNote =
      state.summary.listing_dates_source === "nse_meta"
        ? "Listing dates: NSE EQUITY_L.csv"
        : "Listing dates: first cached bar (refresh NSE meta for exact listing dates)";

    const listCounts = state.ipoLists?.lists
      ? (state.ipoLists.lists.avoid?.length || 0) + (state.ipoLists.lists.ready?.length || 0) + (state.ipoLists.lists.watch?.length || 0)
      : 0;

    container.innerHTML = `
      <div class="ipob-wrap">
        <div class="ipob-header">
          <div>
            <div class="ipob-title-row">
              <h2 class="ipob-title">IPO Base Setup</h2>
              <span class="ipob-pill ipob-pill-mint">Recent IPOs &le; 2M</span>
              <div class="ipob-tf-group" role="group" aria-label="Timeframe">
                <button type="button" class="ipob-tf-btn ${state.timeframe === "1d" ? "active" : ""}" data-tf-btn="1d">1D</button>
                <button type="button" class="ipob-tf-btn ${state.timeframe === "1h" ? "active" : ""}" data-tf-btn="1h">1H</button>
              </div>
            </div>
            <p class="ipob-sub">Shallow base, volume contraction, flexible 3–10d quiet day, and breakout tracker on real 1D &amp; 1H OHLCV.</p>
          </div>
          <div class="ipob-meta">
            <div>Updated: ${esc(state.summary.generated_at_ist || "—")} ${state.summary.session_mode ? `<span class="ipob-pill ${state.summary.session_mode === "Live" ? "ipob-pill-live" : "ipob-pill-eod"}">${esc(state.summary.session_mode)}</span>` : ""}</div>
            <div>${esc(listingNote)}</div>
          </div>
        </div>

        <div class="ipob-subtabs">
          <button type="button" class="ipob-subtab ${state.activeTab === "scanner" ? "active" : ""}" data-tab="scanner">Base Scanner (${state.summary.universe_count || 0})</button>
          <button type="button" class="ipob-subtab ${state.activeTab === "uturn" ? "active" : ""}" data-tab="uturn">U-turn (${(state.summary.uturn_rows || []).length})</button>
          <button type="button" class="ipob-subtab ${state.activeTab === "lists" ? "active" : ""}" data-tab="lists">Young IPO Lists (${listCounts})</button>
          <button type="button" class="ipob-subtab ${state.activeTab === "backtest" ? "active" : ""}" data-tab="backtest">Backtest (${(state.summary.backtest_signals || []).length})</button>
          <button type="button" class="ipob-subtab ${state.activeTab === "how" ? "active" : ""}" data-tab="how">How this works</button>
        </div>

        ${state.activeTab === "scanner" ? `
        <div class="ipob-kpis">
          ${[
            ["ALL", "Tracked", state.summary.universe_count || 0],
            ["Ready", "Ready", counts.Ready || 0],
            ["Triggered", "Triggered", counts.Triggered || 0],
            ["Forming", "Forming", counts.Forming || 0],
            ["Failed", "Failed", counts.Failed || 0],
            ["Not enough data", "No Data", counts["Not enough data"] || 0],
          ].map(([k, lbl, val]) => `
            <button type="button" class="ipob-kpi ${state.statusFilter === k ? "active" : ""}" data-status="${esc(k)}">
              <div class="ipob-kpi-label">${esc(lbl)}</div>
              <div class="ipob-kpi-val">${val}</div>
            </button>`).join("")}
        </div>` : ""}

        <div class="ipob-disclaimer ipob-disclaimer-slim">
          <strong>Education only, not investment advice, not SEBI-registered.</strong> Gaps can cause losses larger than the planned stop.
        </div>

        ${state.summary.market_regime ? (() => {
          const mr = state.summary.market_regime;
          const rCls = mr.regime === "Risk-On" ? "ipob-regime-on" : mr.regime === "Risk-Off" ? "ipob-regime-off" : "ipob-regime-caut";
          return `<div class="ipob-regime-bar ${rCls}">
            <strong>Market Regime: ${esc(mr.regime)}</strong>
            <span class="ipob-mono">Nifty50 ${fmtNum(mr.close)} &middot; SMA20 ${fmtNum(mr.sma20)}${mr.sma50 != null ? ` &middot; SMA50 ${fmtNum(mr.sma50)}` : ""} &middot; 10D ${mr.ret_10d_pct >= 0 ? "+" : ""}${fmtNum(mr.ret_10d_pct, 2)}%</span>
            ${state.liveUpdateMsg ? `<span class="ipob-live-toast">${esc(state.liveUpdateMsg)}</span>` : ""}
          </div>`;
        })() : (state.liveUpdateMsg ? `<div class="ipob-live-toast">${esc(state.liveUpdateMsg)}</div>` : "")}

        ${state.activeTab === "scanner"
          ? renderScannerTab()
          : state.activeTab === "uturn"
            ? renderUturnTab()
            : state.activeTab === "lists"
            ? renderIpoListsSection()
            : state.activeTab === "backtest"
              ? renderBacktestTab()
              : renderHowItWorksTab()}
      </div>
    `;

    bindEvents(container);
    state.rootContainer = container;
    if (state.activeTab === "scanner" && state.selectedSymbol && state.detailPayload && !state.detailPayload.error) {
      renderCalcOutputs(container);
      if (!isChartDrawerOpen()) {
        mountChart(container);
      }
    }
  }

  function startLiveRefresh(container) {
    if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; }
    if (!state.summary || state.summary.session_mode !== "Live") return;
    state.liveTimer = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const resp = await fetch("data/ipo_base_summary.json", { cache: "no-store" });
        if (!resp.ok) return;
        const fresh = await resp.json();
        if (fresh && fresh.generated_at_ist && fresh.generated_at_ist !== state.summary.generated_at_ist) {
          state.summary = fresh;
          state.liveUpdateMsg = `Refreshed ${fresh.generated_at_ist}`;
          renderAll(container);
        }
      } catch (_) {}
    }, 5 * 60 * 1000);
  }

  function handleDrawerClosed() {
    const c = state.rootContainer;
    if (!c || !c.isConnected) return;
    if (state.activeTab === "scanner" && state.selectedSymbol && state.detailPayload && !state.detailPayload.error) {
      requestAnimationFrame(() => {
        if (!isChartDrawerOpen() && c.isConnected && state.selectedSymbol && state.detailPayload && !state.detailPayload.error) {
          mountChart(c);
        }
      });
    }
  }

  window.TightCoilIpoBase = {
    async render(container) {
      if (!container) return;
      state.rootContainer = container;
      if (!state._drawerCloseBound) {
        state._drawerCloseBound = true;
        window.addEventListener("tc:chart-drawer-closed", handleDrawerClosed);
      }
      await ensureSummaryLoaded(container);
      renderAll(container);
      startLiveRefresh(container);
    },
    destroy() {
      if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; }
      destroyChart();
    },
  };
})();
