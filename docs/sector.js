(function () {
  "use strict";

  const JOURNAL_KEY = "tightcoil-journal";
  const HOLDINGS_KEY = "tightcoil-holdings";

  function app() {
    return window.TightCoilApp;
  }

  function esc(v) {
    return app() ? app().esc(v) : String(v ?? "");
  }

  function fmtNum(v, d = 2) {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtNum(v, d);
    return app() ? app().fmtNum(v, d) : (v == null || !Number.isFinite(Number(v)) ? "\u2014" : Number(v).toFixed(d));
  }

  function fmtPct(v) {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtPct(v, 2);
    if (app() && typeof app().fmtPct === "function") return app().fmtPct(v);
    const n = Number(v);
    if (!Number.isFinite(n)) return "\u2014";
    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  }

  function fmtScore(v, d = 0, suffix = "") {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtScore(v, d, suffix);
    const n = v == null || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? `${n.toFixed(d)}${suffix}` : "\u2014";
  }

  const localState = {
    activeView: "sectors",
    sectorFocus: "",
    sessionsWindow: 125,
    indicesPage: 1,
    indicesSort: { key: "rank", dir: "asc" },
    swingTab: "daily",
    swingSectorFilter: "",
    swingTop7Only: false,
    swingHighlightSymbol: "",
    journalFilter: "ALL",
    journalEditingId: null,
    finderPage: 1,
    finderRsMin: 0,
    finderNear52: 100,
    finderSector: "ALL",
    finderSetupOnly: false,
    finderSort: { key: "rs", dir: "desc" },
    rrgInstance: null,
  };

  function normSector(s) {
    return String(s || "").trim().toLowerCase().replace(/^nifty\s+/, "");
  }

  function sectorsMatch(a, b) {
    if (!a || !b) return false;
    const na = normSector(a);
    const nb = normSector(b);
    return na === nb || na.includes(nb) || nb.includes(na);
  }

  function renderErrorCard(host, title, message, onRetry) {
    if (!host) return;
    host.innerHTML = `
      <div class="sec-block">
        <div class="empty-state-box">
          <strong>${esc(title)}</strong>
          <div>${esc(message || "Network or file read error.")}</div>
          <div style="margin-top:10px;"><button type="button" class="press btn-sm" id="sdRetryBtn">Retry</button></div>
        </div>
      </div>`;
    host.querySelector("#sdRetryBtn")?.addEventListener("click", onRetry);
  }

  function starBtnHtml(sym) {
    const s = String(sym || "").toUpperCase();
    const on = app()?.isStarred?.(s);
    return `<button type="button" class="star-btn${on ? " starred" : ""}" data-sd-star="${esc(s)}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${esc(s)}">${on ? "&#9733;" : "&#9734;"}</button>`;
  }

  function wireSdInteractive(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll("[data-sd-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sym = btn.getAttribute("data-sd-star");
        app()?.toggleStar?.(sym);
      });
    });
    rootEl.querySelectorAll("[data-sd-sym]").forEach((el) => {
      const open = (e) => {
        if (e.target.closest("[data-sd-star]") || e.target.closest("a")) return;
        const sym = el.getAttribute("data-sd-sym");
        const tf = el.getAttribute("data-sd-tf") || "1d";
        if (sym) app()?.selectSymbol?.(sym, tf);
      };
      el.addEventListener("click", open);
      if (el.tagName === "TR" || el.getAttribute("tabindex") === "0") {
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); }
        });
      }
    });
  }

  // =========================================================================
  // 1. SECTORS VIEW (Market Read, Last Sessions, Top 7, High/Low, All Indices)
  // =========================================================================
  async function renderSectorsView(host, opts) {
    if (opts && typeof opts.sectorFocus === "string") {
      localState.sectorFocus = opts.sectorFocus;
    }
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading sectors, market breadth, and NSE index rankings...</div></div>`;
    }

    let readData, sessionsData, sectorsData, highsData, indicesData;
    try {
      [readData, sessionsData, sectorsData, highsData, indicesData] = await Promise.all([
        app().fetchSectorJson("read"),
        app().fetchSectorJson("sessions"),
        app().fetchSectorJson("sectors"),
        app().fetchSectorJson("highs-lows"),
        app().fetchSectorJson("indices"),
      ]);
    } catch (err) {
      renderErrorCard(host, "Couldn't load Sector data", err.message, () => {
        ["read", "sessions", "sectors", "highs-lows", "indices"].forEach((k) => app().fetchSectorJson(k, true).catch(() => {}));
        renderSectorsView(host, opts);
      });
      return;
    }

    const norm = (s) => String(s || "").trim().toLowerCase();
    const sectorsMatch = (a, b) => {
      const na = norm(a).replace(/^nifty\s+/, "");
      const nb = norm(b).replace(/^nifty\s+/, "");
      return Boolean(na && nb && (na === nb || na.includes(nb) || nb.includes(na)));
    };

    function formatSupportSentence(rawText, rawLevel) {
      const txt = String(rawText || "").trim();
      const lvl = String(rawLevel || "").trim().toLowerCase();
      if (/some,\s*part of/i.test(txt)) return "some of the group is in an uptrend";
      if (/strong,\s*most of/i.test(txt)) return "strong \u2014 most of the group is in an uptrend";
      if (/weak/i.test(txt) || lvl === "weak") return txt ? txt.replace(/,\s*/g, " \u2014 ") : "weak \u2014 limited uptrend participation";
      if (txt) return txt.replace(/,\s*/g, " \u2014 ");
      if (lvl === "strong") return "strong \u2014 most of the group is in an uptrend";
      if (lvl === "some") return "some of the group is in an uptrend";
      return "neutral participation";
    }

    function sortRankedDeterministic(rows) {
      const sorted = (rows || []).slice().sort((a, b) => {
        const scA = a.score != null && Number.isFinite(Number(a.score)) ? Number(a.score) : -1e9;
        const scB = b.score != null && Number.isFinite(Number(b.score)) ? Number(b.score) : -1e9;
        if (scB !== scA) return scB - scA;
        const mA = a.ret_1m_pct != null && Number.isFinite(Number(a.ret_1m_pct)) ? Number(a.ret_1m_pct) : -1e9;
        const mB = b.ret_1m_pct != null && Number.isFinite(Number(b.ret_1m_pct)) ? Number(b.ret_1m_pct) : -1e9;
        if (mB !== mA) return mB - mA;
        const wA = a.ret_1w_pct != null && Number.isFinite(Number(a.ret_1w_pct)) ? Number(a.ret_1w_pct) : -1e9;
        const wB = b.ret_1w_pct != null && Number.isFinite(Number(b.ret_1w_pct)) ? Number(b.ret_1w_pct) : -1e9;
        if (wB !== wA) return wB - wA;
        return String(a.sector || "").toLowerCase().localeCompare(String(b.sector || "").toLowerCase());
      });
      return sorted.map((item, i) => ({ ...item, rank: i + 1 }));
    }

    const focus = localState.sectorFocus;
    const verdict = String(readData.verdict || "MIXED").toUpperCase();
    const verdictCls = (verdict === "BULLISH" || verdict === "BROAD STRENGTH" || verdict === "HEALTHY, IMPROVING")
      ? "bg-mint"
      : (verdict === "BEARISH" || verdict === "SOFT" || verdict === "BROAD WEAKNESS")
      ? "bg-coral"
      : "bg-yellow";
    const today = readData.today || {};
    const sectorMap = app()?.getSectorMap?.() || null;
    const indToSec = (sectorMap && sectorMap.industries) || {};
    const getParentSec = (indName, fallback) => {
      if (fallback && fallback !== "Other") return fallback;
      const key = Object.keys(indToSec).find((k) => k.toLowerCase() === String(indName || "").toLowerCase());
      return (key && indToSec[key]) || fallback || "Other";
    };

    const topList = sortRankedDeterministic(sectorsData.top_sectors || []);
    const filteredTop = focus ? topList.filter((s) => sectorsMatch(s.sector, focus)) : topList;
    const displayTop = filteredTop;
    const normIndices = sortRankedDeterministic(indicesData.indices || []);

    const horizons = highsData.horizons || [];
    const hlHtml = horizons.map((h) => {
      const hi = Number(h.highs || 0);
      const lo = Number(h.lows || 0);
      const tot = Math.max(1, hi + lo);
      const hiPct = Math.round((hi / tot) * 100);
      const loPct = 100 - hiPct;
      const net = Number(h.net || 0);
      return `
        <div class="sd-hl-row">
          <div class="sd-hl-meta">
            <strong>${esc(h.period)} Highs vs Lows</strong>
            <span><strong class="pos">${hi}</strong> Highs &middot; <strong class="neg">${lo}</strong> Lows &middot; Net <strong class="${net >= 0 ? "pos" : "neg"}">${net > 0 ? "+" : ""}${net}</strong> <small class="hint">(prev ${h.yday_net > 0 ? "+" : ""}${h.yday_net})</small></span>
          </div>
          <div class="sd-hl-bar" aria-label="${esc(h.period)} highs ${hi} vs lows ${lo}">
            <div class="sd-hl-hi" style="width:${hiPct}%"></div>
            <div class="sd-hl-lo" style="width:${loPct}%"></div>
          </div>
        </div>`;
    }).join("");

    // Last sessions squares (strictly chronological oldest -> newest ending at latest trading session)
    const allSessions = ((sessionsData && sessionsData.sessions) || [])
      .slice()
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const winN = localState.sessionsWindow === 250 ? 250 : 125;
    const sliceSess = allSessions.slice(-winN);
    const sessRangeText = sliceSess.length ? `${sliceSess[0].date} \u2192 ${sliceSess[sliceSess.length - 1].date}` : "";
    const latestSess = sliceSess.length ? sliceSess[sliceSess.length - 1] : null;
    const fmtSessTip = (s) => `${s.date}: ${s.read || "thrust only"}${s.p50 != null ? ` \u00b7 >50DMA ${Number(s.p50).toFixed(1)}%` : ""}${s.thrust != null ? ` \u00b7 Thrust ${s.thrust}` : ""}`;
    const sessHtml = sliceSess.map((s) => {
      const rd = String(s.read || "").trim().toLowerCase();
      let cls = "sd-sq-none";
      if (rd === "strength" || rd === "healthy" || rd === "bullish") cls = "sd-sq-bull";
      else if (rd === "weak" || rd === "soft" || rd === "bearish") cls = "sd-sq-bear";
      else if (rd === "mixed") cls = "sd-sq-mix";
      const tip = fmtSessTip(s);
      return `<button type="button" class="sd-sess-sq ${cls}" title="${esc(tip)}" aria-label="${esc(tip)}" data-sess-tip="${esc(tip)}"></button>`;
    }).join("");

    // Top 7 Industry cards (clean single sentence header + parent Sector badge + click Industry to filter Scanner)
    const topCardsHtml = displayTop.map((sec) => {
      const delta = Number(sec.rank_delta || 0);
      const dStr = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : "=";
      const dCls = delta > 0 ? "pos" : delta < 0 ? "neg" : "";
      const parentSec = getParentSec(sec.sector, sec.parent_sector);
      const scNum = Number(sec.score);
      const scFmt = Number.isInteger(scNum) ? String(scNum) : fmtNum(scNum, 2);
      const streakTxt = String(sec.streak || "").trim();
      const trendTxt = formatSupportSentence(sec.support_text, sec.support_level);
      const metaParts = [`Score ${esc(scFmt)}`, streakTxt ? esc(streakTxt) : "", `Trend: ${esc(trendTxt)}`].filter(Boolean);

      const stocksHtml = (sec.stocks || []).map((st) => `
        <div class="sd-stock-row" data-sd-sym="${esc(st.sym)}" tabindex="0" role="button" aria-label="Inspect ${esc(st.sym)}">
          <div class="sd-stock-left">
            ${starBtnHtml(st.sym)}
            <strong>${esc(st.sym)}</strong>
          </div>
          <div class="sd-stock-metrics num">
            <span class="${Number(st.ret_1d_pct) >= 0 ? "pos" : "neg"}">1D ${Number(st.ret_1d_pct) >= 0 ? "+" : ""}${fmtNum(st.ret_1d_pct, 1)}%</span>
            <span class="${Number(st.ret_1w_pct) >= 0 ? "pos" : "neg"}">1W ${Number(st.ret_1w_pct) >= 0 ? "+" : ""}${fmtNum(st.ret_1w_pct, 1)}%</span>
            <span class="hint">${fmtNum(st.from_high_pct, 1)}% 52W</span>
          </div>
        </div>`).join("");

      return `
        <article class="card-frame sd-sector-card${focus && sectorsMatch(sec.sector, focus) ? " sd-card-focused" : ""}">
          <div class="sd-sc-head">
            <div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="idx-chip bg-mint">#${esc(sec.rank)} <span class="${dCls}">(${esc(dStr)})</span></span>
                <span class="idx-chip bg-cyan" title="Broad parent Sector">Sector: ${esc(parentSec)}</span>
              </div>
              <h3 class="sd-sc-title">
                <button type="button" class="sd-ind-title-btn" data-filter-ind="${esc(sec.sector)}" title="Click to filter Tight-Coil Scanner to Industry: ${esc(sec.sector)}">${esc(sec.sector)}</button>
              </h3>
              <div class="hint">${metaParts.join(" &middot; ")}</div>
            </div>
            <button type="button" class="press btn-sm" data-sec-swing="${esc(sec.sector)}">Swing Setups &rarr;</button>
          </div>
          <div class="sd-sc-stats num">
            <div><span>1D</span><strong class="${Number(sec.ret_1d_pct) >= 0 ? "pos" : "neg"}">${Number(sec.ret_1d_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1d_pct, 1)}%</strong></div>
            <div><span>1W</span><strong class="${Number(sec.ret_1w_pct) >= 0 ? "pos" : "neg"}">${Number(sec.ret_1w_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1w_pct, 1)}%</strong></div>
            <div><span>1M</span><strong class="${Number(sec.ret_1m_pct) >= 0 ? "pos" : "neg"}">${Number(sec.ret_1m_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1m_pct, 1)}%</strong></div>
            <div><span>Leaders</span><strong>${esc(sec.leaders_passed)}/${esc(sec.leaders_total)}</strong></div>
            <div><span>Near 52W</span><strong>${esc(sec.near_52w_count)}/${esc(sec.near_52w_total)}</strong></div>
            <div><span>Setups</span><strong>${esc(sec.in_setup_count)}</strong></div>
          </div>
          <div class="sd-sc-stocks">
            <div class="label-mono">Strongest Leaders</div>
            ${stocksHtml || '<div class="hint">No leader breakdown listed.</div>'}
          </div>
        </article>`;
    }).join("");

    const hasNifty = readData.nifty_pct_from_high != null && Number.isFinite(Number(readData.nifty_pct_from_high));
    const trackedN = Number(readData.total_stocks || 0);
    const trackedFmt = trackedN ? `${trackedN.toLocaleString("en-IN")} tracked` : "Sector Desk";

    host.innerHTML = `
      ${focus ? `
        <div class="sd-filter-banner">
          <span>Focused on Industry: <strong>${esc(focus)}</strong></span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="press btn-sm" id="sdClearSecFocusBtn">Show All Industries</button>
            <button type="button" class="press btn-sm" id="sdFilterFocusScannerBtn">Filter Scanner to ${esc(focus)}</button>
            <button type="button" class="press btn-sm" id="sdJumpFocusSwingBtn">View Swing Setups for ${esc(focus)} &rarr;</button>
          </div>
        </div>` : ""}

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTOR DESK BREADTH &middot; ${esc(trackedFmt.toUpperCase())} &middot; AS OF ${esc(readData.asof || "-")}</div>
            <h2 class="sec-title">Market Read: <span class="idx-chip ${verdictCls}">${esc(verdict)}</span></h2>
            <p class="hint">${esc(readData.summary_text || `Evaluating ${trackedFmt} NSE stocks (separate from Tight-Coil scanner universe).`)}</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="sdGoRotationBtn">Rotation (RRG) &rarr;</button>
            <button type="button" class="press btn-sm" id="sdGoSwingBtn">Swing Setups &rarr;</button>
          </div>
        </div>

        <div class="bento-grid ${hasNifty ? "sd-bento-4" : "sd-bento-3"}">
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">&gt; 50-DMA Breadth</span><span class="bento-tag bg-mint">BREADTH</span></div><div class="bento-val">${fmtNum(today.p50, 1)}%</div><div class="bento-sub">${esc(trackedFmt)} (Sector Desk)</div></div>
          ${hasNifty ? `<div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Nifty vs 52W High</span><span class="bento-tag bg-cyan">INDEX</span></div><div class="bento-val">${fmtNum(readData.nifty_pct_from_high, 1)}%</div><div class="bento-sub">Distance from 52W peak</div></div>` : ""}
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Fresh 52W Highs</span><span class="bento-tag bg-mint">HIGHS</span></div><div class="bento-val pos">${esc(today.h52 ?? "-")}</div><div class="bento-sub">${esc(today.l52 ?? "-")} fresh 52W lows</div></div>
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Fresh 1M Net</span><span class="bento-tag bg-yellow">NET</span></div><div class="bento-val ${(Number(today.h1) - Number(today.l1)) >= 0 ? "pos" : "neg"}">${Number(today.h1) - Number(today.l1) > 0 ? "+" : ""}${Number(today.h1 || 0) - Number(today.l1 || 0)}</div><div class="bento-sub">${esc(today.h1 ?? 0)} highs / ${esc(today.l1 ?? 0)} lows</div></div>
        </div>

        <div class="sd-split-2" style="margin-top:14px;">
          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>Fresh Highs vs Lows</strong><span class="hint">${esc(highsData.asof || readData.asof || "")}</span></div>
            <div class="sd-hl-list">${hlHtml || '<div class="hint">No horizon counts available.</div>'}</div>
          </div>

          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head">
              <div>
                <strong>Last Sessions</strong>
                <span class="hint" style="margin-left:6px;">${esc(sessRangeText)}</span>
              </div>
              <div class="seg-group" id="sdSessWinTabs">
                <button type="button" class="press seg-btn${winN === 125 ? " active" : ""}" data-sess-win="125">6M (125)</button>
                <button type="button" class="press seg-btn${winN === 250 ? " active" : ""}" data-sess-win="250">1Y (250)</button>
              </div>
            </div>
            <div class="sd-sess-grid" role="group" aria-label="Historical market breadth sessions (${esc(sessRangeText)})">${sessHtml}</div>
            <div class="sd-sess-legend hint">
              <span><i class="sd-sess-sq sd-sq-bull"></i> Strength / Healthy</span>
              <span><i class="sd-sess-sq sd-sq-mix"></i> Mixed</span>
              <span><i class="sd-sess-sq sd-sq-bear"></i> Soft / Weak</span>
              <span><i class="sd-sess-sq sd-sq-none"></i> Thrust only</span>
            </div>
            <div class="sd-sess-hover hint" id="sdSessHoverInfo">${latestSess ? `Latest (${esc(fmtSessTip(latestSess))}) \u2014 hover or tap squares to inspect past dates.` : "Hover or tap any session square to inspect breadth details."}</div>
          </div>
        </div>
      </section>

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">INDUSTRY LEADERS &middot; TOP 7</div>
            <h2 class="sec-title">Industries &mdash; ranked by Tight-Coil sector score <span class="th-help" tabindex="0" aria-label="Tight-Coil sector score method" data-tip="Ranks fine industries (sectors.json) 0-100 using equal-weight 1W/1M/3M returns, % of stocks above 50-DMA, and average RS rating.">?</span></h2>
            <p class="hint">Showing the current Top 7 industries and their strongest stocks. Click an Industry name to filter the Tight-Coil Scanner, or click any stock to inspect its chart.</p>
          </div>
        </div>
        ${displayTop.length ? `<div class="sd-sectors-grid">${topCardsHtml}</div>` : `<div class="empty-state-box"><strong>${esc(focus)} is outside the current Top 7</strong><div>See full NSE sector &amp; industry ranking in the table below.</div></div>`}
      </section>

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">FULL NSE INDUSTRY &amp; INDEX UNIVERSE</div>
            <h2 class="sec-title">NSE sector indices &mdash; ranked by index score (${esc(normIndices.length)}) <span class="th-help" tabindex="0" aria-label="NSE index score method" data-tip="Ranks NSE sector indices and tracked groups 0-100 using percentile-weighted 1W (15%), 1M (30%), 3M (25%), and 1Y (15%) returns plus 52W-high proximity (15%).">?</span></h2>
            <p class="hint">Ranked uniquely by Score, then 1M return, 1W return, and name. Click any Industry name to filter the Scanner, or click a row for Swing Setups.</p>
          </div>
        </div>
        <div class="card-frame">
          <div class="table-scroll">
            <table class="data-table" id="sdAllIndicesTable"></table>
          </div>
          <div class="sd-pager" id="sdIndicesPager"></div>
        </div>
      </section>
    `;

    host.querySelector("#sdClearSecFocusBtn")?.addEventListener("click", () => {
      localState.sectorFocus = "";
      renderSectorsView(host, { sectorFocus: "" });
    });
    host.querySelector("#sdFilterFocusScannerBtn")?.addEventListener("click", () => {
      app()?.filterScannerByIndustry?.(focus);
    });
    host.querySelector("#sdJumpFocusSwingBtn")?.addEventListener("click", () => {
      localState.swingSectorFilter = focus;
      app().goTo("swing");
    });
    host.querySelector("#sdGoRotationBtn")?.addEventListener("click", () => app().goTo("rotation"));
    host.querySelector("#sdGoSwingBtn")?.addEventListener("click", () => app().goTo("swing"));
    host.querySelectorAll("[data-filter-ind]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.filterScannerByIndustry?.(b.getAttribute("data-filter-ind"));
      });
    });
    host.querySelectorAll("[data-sec-swing]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.swingSectorFilter = b.getAttribute("data-sec-swing") || "";
        app().goTo("swing");
      });
    });
    host.querySelectorAll("[data-sess-win]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.sessionsWindow = Number(b.getAttribute("data-sess-win")) === 250 ? 250 : 125;
        renderSectorsView(host, opts);
      });
    });
    const hoverBox = host.querySelector("#sdSessHoverInfo");
    host.querySelectorAll("[data-sess-tip]").forEach((sq) => {
      const show = () => { if (hoverBox) hoverBox.textContent = sq.getAttribute("data-sess-tip"); };
      sq.addEventListener("mouseenter", show);
      sq.addEventListener("focus", show);
      sq.addEventListener("click", show);
    });

    wireSdInteractive(host);
    renderIndicesTable(host, normIndices, getParentSec);
  }

  function renderIndicesTable(host, allRows, getParentSec) {
    const tbl = host.querySelector("#sdAllIndicesTable");
    const pager = host.querySelector("#sdIndicesPager");
    if (!tbl) return;

    const q = (app()?.getSearch?.() || "").trim().toLowerCase();
    const focus = localState.sectorFocus;
    let rows = (allRows || []).map((r) => ({
      ...r,
      parent_sector: getParentSec ? getParentSec(r.sector, r.parent_sector) : (r.parent_sector || "Other"),
    })).filter((r) => {
      if (focus && !sectorsMatch(r.sector, focus)) return false;
      if (q && !String(r.sector || "").toLowerCase().includes(q) && !String(r.parent_sector || "").toLowerCase().includes(q) && !String(r.note || "").toLowerCase().includes(q)) return false;
      return true;
    });

    const sk = localState.indicesSort.key;
    const dir = localState.indicesSort.dir === "desc" ? -1 : 1;
    rows = rows.slice().sort((a, b) => {
      if (sk === "rank") return ((Number(a.rank) || 999) - (Number(b.rank) || 999)) * dir;
      const va = a[sk];
      const vb = b[sk];
      if (typeof va === "string" || typeof vb === "string") {
        return String(va || "").localeCompare(String(vb || "")) * dir;
      }
      const diff = ((Number(va) || 0) - (Number(vb) || 0)) * dir;
      if (diff !== 0) return diff;
      // Deterministic tie-break on score/numeric sort too: higher 1M, then 1W, then name
      const mDiff = (Number(b.ret_1m_pct) || -999) - (Number(a.ret_1m_pct) || -999);
      if (mDiff !== 0) return mDiff;
      const wDiff = (Number(b.ret_1w_pct) || -999) - (Number(a.ret_1w_pct) || -999);
      if (wDiff !== 0) return wDiff;
      return String(a.sector || "").localeCompare(String(b.sector || ""));
    });

    const perPage = 20;
    const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
    if (localState.indicesPage > totalPages) localState.indicesPage = totalPages;
    const start = (localState.indicesPage - 1) * perPage;
    const pageRows = rows.slice(start, start + perPage);

    const cols = [
      ["rank", "Rank"],
      ["sector", "Industry / Index"],
      ["parent_sector", "Sector"],
      ["score", "Score"],
      ["near_52w", "Near 52W"],
      ["ret_1d_pct", "1D%"],
      ["ret_1w_pct", "1W%"],
      ["ret_1m_pct", "1M%"],
      ["ret_1y_pct", "1Y%"],
      ["under_high_pct", "Off High%"],
      ["up_down", "Adv/Dec"],
    ];

    tbl.innerHTML = `
      <thead><tr>
        ${cols.map(([k, lbl]) => {
          const active = sk === k;
          const arrow = active ? (localState.indicesSort.dir === "desc" ? " &#9660;" : " &#9650;") : "";
          return `<th class="sortable" data-idx-sort="${esc(k)}" tabindex="0">${esc(lbl)}${arrow}</th>`;
        }).join("")}
      </tr></thead>
      <tbody>
        ${pageRows.length ? pageRows.map((r) => {
          const ownTag = r.note === "own group"
            ? `<button type="button" class="sd-own-tag" title="Equal-weight custom stock basket tracked by Sector Desk (no official NSE sector index)" aria-label="own group: equal-weight custom stock basket">own group &#9432;</button>`
            : (r.note ? `<span class="tag tag-wide">${esc(r.note)}</span>` : "");
          return `
          <tr data-idx-sec="${esc(r.sector)}" tabindex="0">
            <td class="num"><strong>#${esc(r.rank)}</strong></td>
            <td><button type="button" class="sd-ind-inline-btn" data-filter-ind="${esc(r.sector)}" title="Filter Tight-Coil Scanner to Industry: ${esc(r.sector)}">${esc(r.sector)}</button> ${ownTag}</td>
            <td><span class="tag tag-fno">${esc(r.parent_sector)}</span></td>
            <td class="num">${fmtScore(r.score, 2)}</td>
            <td>${esc(r.near_52w || "\u2014")}</td>
            <td class="num">${fmtPct(r.ret_1d_pct)}</td>
            <td class="num">${fmtPct(r.ret_1w_pct)}</td>
            <td class="num">${fmtPct(r.ret_1m_pct)}</td>
            <td class="num">${fmtPct(r.ret_1y_pct)}</td>
            <td class="num">${window.TightCoilFormatters ? window.TightCoilFormatters.fmtPct(r.under_high_pct, 1, { plus: false }) : (r.under_high_pct != null ? `${fmtNum(r.under_high_pct, 1)}%` : "\u2014")}</td>
            <td>${esc(r.up_down || "\u2014")}</td>
          </tr>`;
        }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No indices match your filter.</div></td></tr>`}
      </tbody>`;

    tbl.querySelectorAll("[data-idx-sort]").forEach((th) => {
      const toggle = () => {
        const k = th.getAttribute("data-idx-sort");
        if (localState.indicesSort.key === k) {
          localState.indicesSort.dir = localState.indicesSort.dir === "asc" ? "desc" : "asc";
        } else {
          localState.indicesSort = { key: k, dir: k === "rank" || k === "sector" || k === "parent_sector" ? "asc" : "desc" };
        }
        renderIndicesTable(host, allRows, getParentSec);
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    });

    tbl.querySelectorAll("[data-filter-ind]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.filterScannerByIndustry?.(btn.getAttribute("data-filter-ind"));
      });
    });

    tbl.querySelectorAll(".sd-own-tag").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.announce?.("own group: equal-weight custom stock basket tracked by Sector Desk (no official NSE sector index)");
      });
    });

    tbl.querySelectorAll("tbody tr[data-idx-sec]").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("[data-filter-ind]") || e.target.closest(".sd-own-tag")) return;
        localState.swingSectorFilter = tr.getAttribute("data-idx-sec") || "";
        app().goTo("swing");
      });
    });

    if (pager) {
      pager.innerHTML = rows.length > perPage
        ? `<span class="hint">Showing ${start + 1}-${Math.min(start + perPage, rows.length)} of ${rows.length}</span>
           <div class="sd-pager-btns">
             <button type="button" class="press btn-sm" id="sdIdxPrev" ${localState.indicesPage <= 1 ? "disabled" : ""}>Prev</button>
             <span>Page ${localState.indicesPage} / ${totalPages}</span>
             <button type="button" class="press btn-sm" id="sdIdxNext" ${localState.indicesPage >= totalPages ? "disabled" : ""}>Next</button>
           </div>`
        : `<span class="hint">${rows.length} index(es)</span>`;
      pager.querySelector("#sdIdxPrev")?.addEventListener("click", () => { localState.indicesPage -= 1; renderIndicesTable(host, allRows, getParentSec); });
      pager.querySelector("#sdIdxNext")?.addEventListener("click", () => { localState.indicesPage += 1; renderIndicesTable(host, allRows, getParentSec); });
    }
  }

  // =========================================================================
  // 2. ROTATION VIEW (RRG)
  // =========================================================================
  async function renderRotationView(host) {
    host.setAttribute("data-sd-mounted", "1");
    host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Relative Rotation Graph...</div></div>`;
    try {
      const rrgData = await app().fetchSectorJson("rrg");
      if (localState.rrgInstance && typeof localState.rrgInstance.destroy === "function") {
        localState.rrgInstance.destroy();
      }
      host.innerHTML = `<section class="sec-block" id="sdRrgContainer"></section>`;
      const wrap = host.querySelector("#sdRrgContainer");
      localState.rrgInstance = window.TightCoilRRG.mountRRG(wrap, rrgData, {
        onSelectSector: (secName) => {
          localState.swingSectorFilter = secName || "";
          app().goTo("swing");
        },
      });
    } catch (err) {
      renderErrorCard(host, "Couldn't load RRG rotation data", err.message, () => {
        app().fetchSectorJson("rrg", true).catch(() => {});
        renderRotationView(host);
      });
    }
  }

  // =========================================================================
  // 3. SWING SETUPS VIEW (Daily + Weekly + Weekly-only Sectors)
  // =========================================================================
  async function renderSwingView(host, opts) {
    if (opts && opts.swingTab) localState.swingTab = opts.swingTab;
    if (opts && typeof opts.swingSectorFilter === "string") localState.swingSectorFilter = opts.swingSectorFilter;
    if (opts && typeof opts.swingHighlightSymbol === "string") {
      localState.swingHighlightSymbol = opts.swingHighlightSymbol.trim().toUpperCase();
      if (localState.swingHighlightSymbol) {
        localState.swingTop7Only = false;
        localState.swingSectorFilter = "";
      }
    }
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Daily &amp; Weekly Swing Setups...</div></div>`;
    }

    let dailyData, weeklyData;
    try {
      [dailyData, weeklyData] = await Promise.all([
        app().fetchSectorJson("setups-daily"),
        app().fetchSectorJson("setups-weekly"),
      ]);
    } catch (err) {
      renderErrorCard(host, "Couldn't load Swing Setups", err.message, () => {
        app().fetchSectorJson("setups-daily", true).catch(() => {});
        app().fetchSectorJson("setups-weekly", true).catch(() => {});
        renderSwingView(host);
      });
      return;
    }

    const q = (app()?.getSearch?.() || "").trim().toUpperCase();
    const secFilter = localState.swingSectorFilter;
    const onlyTop7 = localState.swingTop7Only;

    const groupsDaily = (dailyData.groups || []).filter((g) => {
      if (onlyTop7 && !g.in_top7) return false;
      if (secFilter && !sectorsMatch(g.sector, secFilter)) return false;
      return true;
    }).map((g) => ({
      ...g,
      symbols: (g.symbols || []).filter((sym) => !q || sym.toUpperCase().includes(q)),
    })).filter((g) => g.symbols.length > 0);

    // Group weekly items by sector preserving Top 7 priority
    const weeklyBySec = new Map();
    for (const item of (weeklyData.items || [])) {
      if (onlyTop7 && !item.in_top7) continue;
      if (secFilter && !sectorsMatch(item.sector, secFilter)) continue;
      if (q && !String(item.sym || "").toUpperCase().includes(q)) continue;
      if (!weeklyBySec.has(item.sector)) {
        weeklyBySec.set(item.sector, { sector: item.sector, in_top7: item.in_top7, symbols: [] });
      }
      weeklyBySec.get(item.sector).symbols.push(item.sym);
    }
    const groupsWeekly = Array.from(weeklyBySec.values()).sort((a, b) => (b.in_top7 ? 1 : 0) - (a.in_top7 ? 1 : 0));

    const dailyCount = groupsDaily.reduce((acc, g) => acc + g.symbols.length, 0);
    const weeklyCount = groupsWeekly.reduce((acc, g) => acc + g.symbols.length, 0);

    function renderGroupCards(groups, tfTag) {
      if (!groups.length) {
        return `<div class="empty-state-box"><strong>No setups match your filters</strong><div>Clear search or sector filter above to inspect all setups.</div></div>`;
      }
      return `<div class="sd-swing-grid">${groups.map((g) => `
        <article class="card-frame sd-swing-card">
          <div class="sd-sc-head">
            <div>
              <strong>${esc(g.sector)}</strong>
              ${g.in_top7 ? '<span class="idx-chip bg-mint">TOP 7</span>' : ""}
              ${g.weekly_only ? '<span class="idx-chip bg-yellow">WEEKLY-ONLY</span>' : ""}
            </div>
            <span class="pill pill-muted">${g.symbols.length} stock(s)</span>
          </div>
          <div class="sd-chip-wrap">
            ${g.symbols.map((sym) => {
              const isHi = localState.swingHighlightSymbol && String(sym).toUpperCase() === localState.swingHighlightSymbol;
              return `
              <button type="button" class="press sd-sym-pill${isHi ? " sd-sym-highlighted" : ""}" data-sd-sym="${esc(sym)}" data-sd-tf="${esc(tfTag)}">
                ${starBtnHtml(sym)}
                <span>${esc(sym)}</span>
              </button>`;
            }).join("")}
          </div>
        </article>`).join("")}</div>`;
    }

    const wOnly = weeklyData.weekly_only_sectors || [];
    const top7OnlyNote = weeklyData.top7_weekly_only || [];

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTOR DESK SWING ENGINE &middot; AS OF ${esc(dailyData.asof || "-")}</div>
            <h2 class="sec-title">Swing Setups</h2>
            <p class="hint">Daily (${dailyData.count || 0}) &amp; Weekly (${weeklyData.count || 0}) setups grouped by sector. Click any symbol to open Tight-Coil's Chart Inspector.</p>
          </div>
          <div class="card-actions">
            <label class="toggle-pill"><input type="checkbox" id="sdSwingTop7Check" ${onlyTop7 ? "checked" : ""}/><span>Top 7 Sectors Only</span></label>
            <button type="button" class="press btn-sm" id="sdSwingRrgBtn">Open Rotation (RRG) &rarr;</button>
          </div>
        </div>

        ${localState.swingHighlightSymbol ? `
          <div class="sd-filter-banner">
            <span>Highlighted Stock: <strong>${esc(localState.swingHighlightSymbol)}</strong></span>
            <button type="button" class="press btn-sm" id="sdClearSwingHiBtn">Clear Highlight</button>
          </div>` : ""}

        ${secFilter ? `
          <div class="sd-filter-banner">
            <span>Filtered by Sector: <strong>${esc(secFilter)}</strong></span>
            <button type="button" class="press btn-sm" id="sdClearSwingSecBtn">Clear Sector Filter</button>
          </div>` : ""}

        <div class="view-tabs-bar" style="margin-bottom:14px;">
          <div class="seg-group" id="sdSwingModeTabs" role="tablist">
            <button type="button" class="press seg-btn${localState.swingTab === "daily" ? " active" : ""}" data-sw-tab="daily">Daily Setups (${dailyCount})</button>
            <button type="button" class="press seg-btn${localState.swingTab === "weekly" ? " active" : ""}" data-sw-tab="weekly">Weekly Setups (${weeklyCount})</button>
            <button type="button" class="press seg-btn${localState.swingTab === "both" ? " active" : ""}" data-sw-tab="both">Both Together</button>
          </div>
        </div>

        ${(localState.swingTab === "daily" || localState.swingTab === "both") ? `
          <h3 class="sd-group-title">Daily Setups (${dailyCount})</h3>
          ${renderGroupCards(groupsDaily, "1d")}` : ""}

        ${(localState.swingTab === "weekly" || localState.swingTab === "both") ? `
          <h3 class="sd-group-title" style="margin-top:18px;">Weekly Setups (${weeklyCount})</h3>
          ${renderGroupCards(groupsWeekly, "1w")}` : ""}

        ${(wOnly.length || top7OnlyNote.length) ? `
          <div class="card-frame sd-panel-pad" style="margin-top:18px;">
            <div class="sd-sub-head"><strong>Weekly-Only &amp; Top 7 Context</strong></div>
            ${top7OnlyNote.length ? `<div class="hint" style="margin-bottom:8px;"><strong>Top 7 Weekly-Only:</strong> ${top7OnlyNote.map((x) => `${esc(x.sector)} (${esc(x.note)})`).join(" &middot; ")}</div>` : ""}
            <div class="sd-chip-wrap">${wOnly.map((s) => `<button type="button" class="press btn-sm" data-sw-only-sec="${esc(s)}">${esc(s)}</button>`).join("")}</div>
          </div>` : ""}
      </section>
    `;

    host.querySelector("#sdSwingTop7Check")?.addEventListener("change", (e) => {
      localState.swingTop7Only = e.target.checked;
      renderSwingView(host);
    });
    host.querySelector("#sdClearSwingHiBtn")?.addEventListener("click", () => {
      localState.swingHighlightSymbol = "";
      renderSwingView(host);
    });
    host.querySelector("#sdClearSwingSecBtn")?.addEventListener("click", () => {
      localState.swingSectorFilter = "";
      renderSwingView(host);
    });
    host.querySelector("#sdSwingRrgBtn")?.addEventListener("click", () => app().goTo("rotation"));
    host.querySelectorAll("[data-sw-tab]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.swingTab = b.getAttribute("data-sw-tab") || "daily";
        renderSwingView(host);
      });
    });
    host.querySelectorAll("[data-sw-only-sec]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.swingTab = "weekly";
        localState.swingSectorFilter = b.getAttribute("data-sw-only-sec") || "";
        renderSwingView(host);
      });
    });
    wireSdInteractive(host);
    if (localState.swingHighlightSymbol) {
      const hiEl = host.querySelector(".sd-sym-highlighted");
      if (hiEl) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        setTimeout(() => hiEl.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" }), 60);
      }
    }
  }

  // =========================================================================
  // 4. HOLDINGS & NEWS PANEL INSIDE WATCHLIST
  // =========================================================================
  function loadHoldings() {
    try {
      const arr = JSON.parse(localStorage.getItem(HOLDINGS_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function saveHoldings(arr) {
    try { localStorage.setItem(HOLDINGS_KEY, JSON.stringify(arr || [])); } catch (e) {}
  }

  async function renderHoldingsPanel() {
    const panel = document.getElementById("holdingsPanel");
    if (!panel) return;
    const holdings = loadHoldings();
    const starred = app()?.getStarredList?.() || [];

    let rsData = null;
    let newsData = null;
    try {
      [rsData, newsData] = await Promise.all([
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("news").catch(() => null),
      ]);
    } catch (e) {}

    const stocksMap = (rsData && rsData.stocks) || {};
    const newsMap = (newsData && newsData.items) || {};
    const trackedSyms = Array.from(new Set([
      ...holdings.map((h) => String(h.symbol || "").toUpperCase()),
      ...starred.map((s) => String(s).toUpperCase()),
    ])).filter(Boolean);

    const rowsHtml = holdings.map((h, idx) => {
      const sym = String(h.symbol || "").toUpperCase();
      const info = stocksMap[sym];
      const ltp = info ? Number(info.close) : null;
      const avg = Number(h.avgPrice || 0);
      const qty = Number(h.qty || 0);
      const pnlPct = ltp && avg > 0 ? ((ltp - avg) / avg) * 100 : null;
      return `
        <tr data-sd-sym="${esc(sym)}" tabindex="0">
          <td><strong>${esc(sym)}</strong></td>
          <td class="num">${esc(qty || "-")}</td>
          <td class="num">${avg ? fmtNum(avg) : "-"}</td>
          <td class="num">${ltp ? fmtNum(ltp) : "-"}</td>
          <td class="num">${info && info.chg_pct != null ? fmtPct(info.chg_pct) : "-"}</td>
          <td class="num">${pnlPct != null ? fmtPct(pnlPct) : "-"}</td>
          <td class="num">${info && info.rs != null ? esc(info.rs) : "-"}</td>
          <td><button type="button" class="press btn-sm" data-hold-del="${idx}" aria-label="Remove ${esc(sym)}">&times;</button></td>
        </tr>`;
    }).join("");

    // Collect top news for holdings + starred
    const newsRows = [];
    for (const sym of trackedSyms) {
      const items = newsMap[sym] || [];
      for (const it of items.slice(0, 2)) {
        newsRows.push({ sym, dt: it[0] || "", title: it[1] || "", src: it[2] || "", url: it[3] || "" });
      }
    }
    newsRows.sort((a, b) => String(b.dt).localeCompare(String(a.dt)));

    panel.innerHTML = `
      <div class="sd-hold-box">
        <div class="sd-sub-head">
          <div>
            <strong>Portfolio Holdings &amp; Filings</strong>
            <span class="hint">Stored locally in your browser. Announcements cover both Holdings (${holdings.length}) and Starred Watchlist (${starred.length}).</span>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="tcHoldExportBtn">Export JSON</button>
            <button type="button" class="press btn-sm" id="tcHoldImportBtn">Import JSON</button>
            <input type="file" id="tcHoldImportFile" accept=".json,application/json" class="sr-only" />
          </div>
        </div>
        <div id="tcHoldStatusMsg" class="hint" style="margin-bottom:6px;display:none;"></div>

        <form class="sd-hold-form" id="sdHoldForm">
          <input type="text" class="search-input sd-inp-sm" id="sdHoldSym" placeholder="Symbol (e.g. RELIANCE)" required />
          <input type="number" class="num-input" id="sdHoldQty" placeholder="Qty" min="0" step="1" />
          <input type="number" class="num-input" id="sdHoldAvg" placeholder="Avg Price" min="0" step="0.05" />
          <button type="submit" class="press btn-sm">+ Add / Update</button>
        </form>

        ${holdings.length ? `
          <div class="table-scroll" style="margin-top:10px;">
            <table class="data-table">
              <thead><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>Close</th><th>Day Chg%</th><th>Unrealized%</th><th>RS</th><th></th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>` : '<div class="hint" style="margin-top:8px;">No holdings saved yet. Star any stock in the Scanner or add your holdings above to see corporate news here.</div>'}

        ${newsRows.length ? `
          <div class="sd-news-list" style="margin-top:12px;">
            <div class="label-mono" style="margin-bottom:6px;">Latest Announcements (Holdings &amp; Starred)</div>
            ${newsRows.slice(0, 10).map((n) => `
              <div class="sd-news-item">
                <span class="idx-chip bg-cyan" data-sd-sym="${esc(n.sym)}" style="cursor:pointer;">${esc(n.sym)}</span>
                <div class="sd-news-copy">
                  ${/^https?:\/\//i.test(n.url)
                    ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>`
                    : `<span>${esc(n.title)}</span>`}
                  <div class="hint">${esc(n.dt)} ${n.src ? `&middot; ${esc(n.src)}` : ""}</div>
                </div>
              </div>`).join("")}
          </div>` : ""}
      </div>
    `;

    panel.querySelector("#tcHoldExportBtn")?.addEventListener("click", () => {
      const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), disclaimer, holdings: loadHoldings() }, null, 2);
      const blob = new Blob([payload], { type: "application/json;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tightcoil_holdings.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const importFileEl = panel.querySelector("#tcHoldImportFile");
    panel.querySelector("#tcHoldImportBtn")?.addEventListener("click", () => importFileEl?.click());
    importFileEl?.addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      const msgEl = panel.querySelector("#tcHoldStatusMsg");
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.holdings) ? parsed.holdings : null);
        if (!arr) throw new Error("Expected a JSON array or { holdings: [...] }");
        const merged = new Map(loadHoldings().map((h) => [String(h.symbol || "").toUpperCase(), h]));
        let added = 0;
        for (const item of arr) {
          const sym = String((item && (item.symbol || item.sym)) || "").trim().toUpperCase();
          if (!sym || !/^[A-Z0-9._&-]{1,24}$/.test(sym)) continue;
          const qty = Math.max(0, Number(item.qty ?? item.quantity ?? 0) || 0);
          const avgPrice = Math.max(0, Number(item.avgPrice ?? item.avg ?? item.average_price ?? 0) || 0);
          merged.set(sym, { symbol: sym, qty, avgPrice });
          added += 1;
        }
        saveHoldings(Array.from(merged.values()));
        renderHoldingsPanel();
        app()?.announce?.(`Imported ${added} holding(s)`);
      } catch (err) {
        if (msgEl) {
          msgEl.textContent = `Couldn't import JSON: ${err.message}`;
          msgEl.style.display = "block";
        }
      }
      e.target.value = "";
    });

    panel.querySelector("#sdHoldForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const sym = String(panel.querySelector("#sdHoldSym")?.value || "").trim().toUpperCase();
      if (!sym) return;
      const qty = Number(panel.querySelector("#sdHoldQty")?.value || 0);
      const avgPrice = Number(panel.querySelector("#sdHoldAvg")?.value || 0);
      const cur = loadHoldings().filter((h) => String(h.symbol).toUpperCase() !== sym);
      cur.unshift({ symbol: sym, qty, avgPrice });
      saveHoldings(cur);
      renderHoldingsPanel();
    });

    panel.querySelectorAll("[data-hold-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-hold-del"));
        const cur = loadHoldings();
        cur.splice(idx, 1);
        saveHoldings(cur);
        renderHoldingsPanel();
      });
    });

    wireSdInteractive(panel);
  }

  // =========================================================================
  // 5. TRADE JOURNAL VIEW
  // =========================================================================
  function loadJournal() {
    try {
      const arr = JSON.parse(localStorage.getItem(JOURNAL_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function saveJournal(arr) {
    try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(arr || [])); } catch (e) {}
  }

  function computeTradeStats(t) {
    const entry = Number(t.entry || 0);
    const sl = Number(t.stop || 0);
    const qty = Number(t.qty || 0);
    const exit = Number(t.exit || 0);
    const isShort = String(t.side || "Long") === "Short";
    const riskPerShare = isShort ? (sl - entry) : (entry - sl);
    if (t.status !== "Closed" || !entry || !exit || !qty) {
      return { pnl: null, rMult: null };
    }
    const diff = isShort ? (entry - exit) : (exit - entry);
    const pnl = diff * qty;
    const rMult = riskPerShare > 0 ? (diff / riskPerShare) : null;
    return { pnl, rMult };
  }

  function renderEquitySvg(closedTrades) {
    if (!closedTrades.length) {
      return '<div class="empty-state-box">Close at least one trade to plot your cumulative R-Multiple equity curve.</div>';
    }
    let cumR = 0;
    const pts = [{ label: "Start", val: 0 }];
    const ordered = closedTrades.slice().sort((a, b) => String(a.exitDate || a.entryDate || "").localeCompare(String(b.exitDate || b.entryDate || "")));
    for (const t of ordered) {
      const st = computeTradeStats(t);
      if (st.rMult != null) {
        cumR += st.rMult;
        pts.push({ label: `${t.symbol} (${st.rMult >= 0 ? "+" : ""}${st.rMult.toFixed(2)}R)`, val: cumR });
      }
    }
    if (pts.length < 2) return '<div class="empty-state-box">Need closed trades with valid Stop-Loss to compute R equity curve.</div>';

    const vals = pts.map((p) => p.val);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0.5, ...vals);
    const range = Math.max(1, maxV - minV);
    const W = 680;
    const H = 170;
    const padX = 24;
    const padY = 18;
    const toX = (i) => padX + (i / (pts.length - 1)) * (W - padX * 2);
    const toY = (v) => padY + ((maxV - v) / range) * (H - padY * 2);
    const zeroY = toY(0);
    const dPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(p.val).toFixed(1)}`).join(" ");
    const strokeCol = cumR >= 0 ? "var(--up)" : "var(--down)";

    return `
      <svg viewBox="0 0 ${W} ${H}" class="sd-eq-svg" role="img" aria-label="Cumulative R-multiple equity curve">
        <line x1="${padX}" y1="${zeroY.toFixed(1)}" x2="${W - padX}" y2="${zeroY.toFixed(1)}" stroke="var(--ink-3)" stroke-dasharray="4 4" stroke-width="1"/>
        <path d="${dPath}" fill="none" stroke="${strokeCol}" stroke-width="2.5" stroke-linejoin="round"/>
        ${pts.map((p, i) => `<circle cx="${toX(i).toFixed(1)}" cy="${toY(p.val).toFixed(1)}" r="3.5" fill="${strokeCol}"><title>${esc(p.label)} | Cum: ${p.val.toFixed(2)}R</title></circle>`).join("")}
      </svg>`;
  }

  function renderJournalView(host) {
    host.setAttribute("data-sd-mounted", "1");
    const trades = loadJournal();
    const closed = trades.filter((t) => t.status === "Closed");
    const open = trades.filter((t) => t.status !== "Closed");
    const statsList = closed.map((t) => ({ t, ...computeTradeStats(t) }));
    const wins = statsList.filter((s) => s.pnl != null && s.pnl > 0).length;
    const rVals = statsList.map((s) => s.rMult).filter((r) => r != null && Number.isFinite(r));
    const avgR = rVals.length ? (rVals.reduce((a, b) => a + b, 0) / rVals.length) : null;
    const netPnl = statsList.reduce((a, s) => a + (s.pnl || 0), 0);
    const winRate = closed.length ? (wins / closed.length) * 100 : null;

    const editing = localState.journalEditingId ? trades.find((t) => t.id === localState.journalEditingId) : null;
    const todayYmd = new Date().toISOString().slice(0, 10);

    const q = (app()?.getSearch?.() || "").trim().toUpperCase();
    const shown = trades.filter((t) => {
      if (localState.journalFilter === "Open" && t.status === "Closed") return false;
      if (localState.journalFilter === "Closed" && t.status !== "Closed") return false;
      if (q && !String(t.symbol || "").toUpperCase().includes(q) && !String(t.setup || "").toUpperCase().includes(q)) return false;
      return true;
    });

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">PRIVATE BROWSER LEDGER</div>
            <h2 class="sec-title">Trade Journal</h2>
            <p class="hint">Log entries, stop-losses, R-multiples, and mistakes. Data persists locally in your browser; export JSON anytime for backup.</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="sdJournalExportBtn">Export JSON</button>
            <label class="press btn-sm" style="cursor:pointer;">Import JSON<input type="file" id="sdJournalImportInp" accept=".json,application/json" style="display:none;"/></label>
          </div>
        </div>

        <div class="bento-grid sd-bento-4" style="margin-bottom:14px;">
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Total Trades</span><span class="bento-tag bg-cyan">LOG</span></div><div class="bento-val">${trades.length}</div><div class="bento-sub">${open.length} open / ${closed.length} closed</div></div>
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Win Rate</span><span class="bento-tag bg-mint">WIN</span></div><div class="bento-val">${winRate != null ? `${fmtNum(winRate, 1)}%` : "-"}</div><div class="bento-sub">${wins} of ${closed.length} closed</div></div>
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Avg R-Multiple</span><span class="bento-tag bg-yellow">R</span></div><div class="bento-val ${avgR != null && avgR >= 0 ? "pos" : avgR != null ? "neg" : ""}">${avgR != null ? `${avgR >= 0 ? "+" : ""}${fmtNum(avgR, 2)}R` : "-"}</div><div class="bento-sub">Expectancy per risk unit</div></div>
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Net P&amp;L</span><span class="bento-tag ${netPnl >= 0 ? "bg-mint" : "bg-coral"}">INR</span></div><div class="bento-val ${netPnl >= 0 ? "pos" : "neg"}">&#8377;${Math.round(netPnl).toLocaleString("en-IN")}</div><div class="bento-sub">Closed gross total</div></div>
        </div>

        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;">
          <div class="sd-sub-head"><strong>Cumulative Equity Curve (R-Multiple)</strong></div>
          ${renderEquitySvg(closed)}
        </div>

        <form class="card-frame sd-panel-pad sd-j-form" id="sdJournalForm" style="margin-bottom:16px;">
          <div class="sd-sub-head">
            <strong>${editing ? `Edit Trade: ${esc(editing.symbol)}` : "Log New Trade"}</strong>
            ${editing ? `<button type="button" class="press btn-sm" id="sdJCancelEdit">Cancel Edit</button>` : ""}
          </div>
          <div class="sd-j-grid">
            <label><span>Symbol</span><input type="text" class="search-input sd-inp-sm" id="sdJSym" value="${esc(editing?.symbol || "")}" placeholder="INFY" required/></label>
            <label><span>Side</span><select class="search-input sd-inp-sm" id="sdJSide"><option value="Long"${editing?.side !== "Short" ? " selected" : ""}>Long</option><option value="Short"${editing?.side === "Short" ? " selected" : ""}>Short</option></select></label>
            <label><span>Entry Date</span><input type="date" class="search-input sd-inp-sm" id="sdJEntryDate" value="${esc(editing?.entryDate || todayYmd)}"/></label>
            <label><span>Entry Price</span><input type="number" step="0.05" class="num-input" id="sdJEntry" value="${esc(editing?.entry || "")}" required/></label>
            <label><span>Stop Loss</span><input type="number" step="0.05" class="num-input" id="sdJStop" value="${esc(editing?.stop || "")}" required/></label>
            <label><span>Target</span><input type="number" step="0.05" class="num-input" id="sdJTarget" value="${esc(editing?.target || "")}"/></label>
            <label><span>Quantity</span><input type="number" step="1" min="1" class="num-input" id="sdJQty" value="${esc(editing?.qty || "")}" required/></label>
            <label><span>Status</span><select class="search-input sd-inp-sm" id="sdJStatus"><option value="Open"${editing?.status !== "Closed" ? " selected" : ""}>Open</option><option value="Closed"${editing?.status === "Closed" ? " selected" : ""}>Closed</option></select></label>
            <label><span>Exit Price</span><input type="number" step="0.05" class="num-input" id="sdJExit" value="${esc(editing?.exit || "")}"/></label>
            <label><span>Exit Date</span><input type="date" class="search-input sd-inp-sm" id="sdJExitDate" value="${esc(editing?.exitDate || "")}"/></label>
            <label><span>Setup Tag</span><input type="text" class="search-input sd-inp-sm" id="sdJSetup" value="${esc(editing?.setup || "")}" placeholder="Tight Coil / Wedge"/></label>
            <label><span>Notes / Mistakes</span><input type="text" class="search-input sd-inp-sm" id="sdJNotes" value="${esc(editing?.notes || "")}" placeholder="Clean volume expansion"/></label>
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end;">
            <button type="submit" class="press btn-sm">${editing ? "Update Trade" : "+ Save Trade"}</button>
          </div>
        </form>

        <div class="card-frame">
          <div class="sd-sub-head sd-panel-pad" style="border-bottom:1.5px solid var(--edge);">
            <strong>Trades (${shown.length})</strong>
            <div class="seg-group">
              ${["ALL", "Open", "Closed"].map((f) => `<button type="button" class="press seg-btn${localState.journalFilter === f ? " active" : ""}" data-j-filt="${f}">${f}</button>`).join("")}
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Symbol</th><th>Side</th><th>Date</th><th>Qty</th><th>Entry</th><th>SL</th><th>Exit</th><th>R</th><th>P&amp;L</th><th>Setup / Notes</th><th>Actions</th></tr></thead>
              <tbody>
                ${shown.length ? shown.map((t) => {
                  const st = computeTradeStats(t);
                  const rBadge = st.rMult != null ? `<strong class="${st.rMult >= 0 ? "pos" : "neg"}">${st.rMult >= 0 ? "+" : ""}${st.rMult.toFixed(2)}R</strong>` : `<span class="tag tag-forming">${esc(t.status || "Open")}</span>`;
                  const pnlTxt = st.pnl != null ? `<strong class="${st.pnl >= 0 ? "pos" : "neg"}">&#8377;${Math.round(st.pnl).toLocaleString("en-IN")}</strong>` : "-";
                  return `
                    <tr data-sd-sym="${esc(t.symbol)}" tabindex="0">
                      <td><strong>${esc(t.symbol)}</strong></td>
                      <td>${esc(t.side || "Long")}</td>
                      <td>${esc(t.entryDate || "-")}</td>
                      <td class="num">${esc(t.qty)}</td>
                      <td class="num">${fmtNum(t.entry)}</td>
                      <td class="num">${fmtNum(t.stop)}</td>
                      <td class="num">${t.exit ? fmtNum(t.exit) : "-"}</td>
                      <td class="num">${rBadge}</td>
                      <td class="num">${pnlTxt}</td>
                      <td><strong>${esc(t.setup || "-")}</strong>${t.notes ? ` <span class="hint">&middot; ${esc(t.notes)}</span>` : ""}</td>
                      <td>
                        <div style="display:flex;gap:4px;" data-stop-row>
                          <button type="button" class="press btn-sm" data-j-edit="${esc(t.id)}">Edit</button>
                          <button type="button" class="press btn-sm" data-j-del="${esc(t.id)}">&times;</button>
                        </div>
                      </td>
                    </tr>`;
                }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No trades in your journal yet. Log your first trade above.</div></td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    `;

    host.querySelector("#sdJCancelEdit")?.addEventListener("click", () => {
      localState.journalEditingId = null;
      renderJournalView(host);
    });

    host.querySelector("#sdJournalForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const item = {
        id: editing ? editing.id : `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        symbol: String(host.querySelector("#sdJSym").value || "").trim().toUpperCase(),
        side: host.querySelector("#sdJSide").value || "Long",
        entryDate: host.querySelector("#sdJEntryDate").value || todayYmd,
        entry: Number(host.querySelector("#sdJEntry").value),
        stop: Number(host.querySelector("#sdJStop").value),
        target: Number(host.querySelector("#sdJTarget").value) || null,
        qty: Number(host.querySelector("#sdJQty").value),
        status: host.querySelector("#sdJStatus").value || "Open",
        exit: Number(host.querySelector("#sdJExit").value) || null,
        exitDate: host.querySelector("#sdJExitDate").value || "",
        setup: String(host.querySelector("#sdJSetup").value || "").trim(),
        notes: String(host.querySelector("#sdJNotes").value || "").trim(),
      };
      const list = loadJournal();
      if (editing) {
        const idx = list.findIndex((x) => x.id === editing.id);
        if (idx >= 0) list[idx] = item;
        else list.unshift(item);
      } else {
        list.unshift(item);
      }
      saveJournal(list);
      localState.journalEditingId = null;
      renderJournalView(host);
      app()?.announce?.(`Saved trade for ${item.symbol}`);
    });

    host.querySelectorAll("[data-j-filt]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.journalFilter = b.getAttribute("data-j-filt") || "ALL";
        renderJournalView(host);
      });
    });

    host.querySelectorAll("[data-j-edit]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        localState.journalEditingId = b.getAttribute("data-j-edit");
        renderJournalView(host);
      });
    });

    host.querySelectorAll("[data-j-del]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = b.getAttribute("data-j-del");
        saveJournal(loadJournal().filter((x) => x.id !== id));
        if (localState.journalEditingId === id) localState.journalEditingId = null;
        renderJournalView(host);
      });
    });

    host.querySelector("#sdJournalExportBtn")?.addEventListener("click", () => {
      const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
      const payload = { exportedAt: new Date().toISOString(), disclaimer, trades: loadJournal() };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tightcoil_journal_${todayYmd}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    host.querySelector("#sdJournalImportInp")?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const raw = JSON.parse(String(reader.result || "[]"));
          const parsed = Array.isArray(raw) ? raw : (Array.isArray(raw?.trades) ? raw.trades : null);
          if (!parsed) throw new Error("JSON must be a trade list or { trades: [...] }");
          const cur = loadJournal();
          const ids = new Set(cur.map((x) => x.id));
          let added = 0;
          for (const row of parsed) {
            if (!row || !row.symbol) continue;
            const id = row.id || `imp_${Date.now().toString(36)}_${added}`;
            if (!ids.has(id)) {
              cur.push({ ...row, id });
              ids.add(id);
              added += 1;
            }
          }
          saveJournal(cur);
          renderJournalView(host);
          app()?.announce?.(`Imported ${added} trade(s)`);
        } catch (err) {
          alert(`Invalid journal JSON: ${err.message}`);
        }
      };
      reader.readAsText(file);
    });

    wireSdInteractive(host);
  }

  // =========================================================================
  // 6. TOOLS VIEW (Stock Finder + Unified Position Size Calculator)
  // =========================================================================
  function calcPositionHtml(vals) {
    const cap = Number(vals.capital);
    const rskPct = Number(vals.riskPct);
    const maxPosPct = Number(vals.maxPosPct || 100);
    const entry = Number(vals.entry);
    const stop = Number(vals.stop);
    const rMult = Number(vals.rMult || 2);
    const brokerage = Math.max(0, Number(vals.brokerage || 0));
    const userTarget = Number(vals.target);

    const perShare = entry - stop;
    if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(rskPct) || rskPct <= 0 || !Number.isFinite(perShare) || perShare <= 0) {
      return { error: "Enter Capital > 0, Risk% > 0, and Entry > Stop-Loss." };
    }
    const maxRiskRs = cap * (rskPct / 100);
    const qtyByRisk = Math.floor(Math.max(0, maxRiskRs - brokerage) / perShare);
    const capLimitRs = cap * (maxPosPct / 100);
    const qtyByCap = Math.floor(capLimitRs / entry);
    const qty = Math.max(0, Math.min(qtyByRisk, qtyByCap));
    const limiting = qtyByCap < qtyByRisk ? `Max Position ${maxPosPct}% Cap` : "Risk % Limit";
    const deployed = qty * entry;
    const capPctUsed = (deployed / cap) * 100;
    const targetPrice = Number.isFinite(userTarget) && userTarget > entry ? userTarget : (entry + perShare * rMult);
    const rrActual = (targetPrice - entry) / perShare;
    const expNetProfit = qty * (targetPrice - entry) - brokerage;
    const actualRisk = qty * perShare + brokerage;

    const ladder = [1, 2, 3, 5].map((r) => {
      const p = entry + perShare * r;
      const gain = qty * perShare * r - brokerage;
      return `<tr><td class="num"><strong>${r}R</strong></td><td class="num">${fmtNum(p)}</td><td class="num pos">&#8377;${Math.round(gain).toLocaleString("en-IN")}</td><td class="num">+${(((p - entry) / entry) * 100).toFixed(2)}%</td></tr>`;
    }).join("");

    return {
      qty,
      limiting,
      deployed,
      capPctUsed,
      actualRisk,
      perShare,
      targetPrice,
      rrActual,
      expNetProfit,
      ladder,
    };
  }

  async function renderToolsView(host, opts) {
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Stock Finder (3,000+ NSE stocks) &amp; Calculator...</div></div>`;
    }

    let rsData = { stocks: {} }, dailyData = { by_symbol: {} }, weeklyData = { by_symbol: {} };
    let rsError = null;
    try {
      [rsData, dailyData, weeklyData] = await Promise.all([
        app().fetchSectorJson("rs"),
        app().fetchSectorJson("setups-daily").catch(() => ({ by_symbol: {} })),
        app().fetchSectorJson("setups-weekly").catch(() => ({ by_symbol: {} })),
      ]);
    } catch (err) {
      rsError = err;
    }

    const posCfg = app()?.getPosConfig?.() || {};
    const calcVals = {
      capital: posCfg.capital ?? 100000,
      riskPct: posCfg.riskPct ?? 1.0,
      rMult: posCfg.rMult ?? 2.0,
      brokerage: posCfg.brokerage ?? 40,
      maxPosPct: posCfg.maxPosPct ?? 25,
      entry: (opts && opts.entry) || posCfg.entry || 500,
      stop: (opts && opts.stop) || posCfg.stop || 475,
      target: posCfg.target || "",
    };

    const stocksObj = (rsData && rsData.stocks) || {};
    const sectorsList = Array.from(new Set(Object.values(stocksObj).map((x) => x.sector).filter(Boolean))).sort();

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">UNIFIED CALCULATOR &amp; STOCK FINDER</div>
            <h2 class="sec-title">Tools</h2>
            <p class="hint">Calculator inputs stay synced with the Chart Inspector Position Helper. All sizing figures are educational helpers, not investment advice.</p>
          </div>
        </div>

        <div class="card-frame sd-panel-pad" style="margin-bottom:18px;" id="sdToolsCalcCard">
          <div class="sd-sub-head"><strong>Position Size &amp; R:R Calculator</strong><span class="pill pill-muted">Educational Helper &middot; Not Advice</span></div>
          <div class="sd-calc-grid">
            <label><span>Capital (&#8377;)</span><input type="number" class="num-input" id="tcCap" value="${esc(calcVals.capital)}" step="5000"/></label>
            <label><span>Risk / Trade (%)</span><input type="number" class="num-input" id="tcRsk" value="${esc(calcVals.riskPct)}" step="0.25" min="0.1"/></label>
            <label><span>Entry Price</span><input type="number" class="num-input" id="tcEnt" value="${esc(calcVals.entry)}" step="0.05"/></label>
            <label><span>Stop-Loss</span><input type="number" class="num-input" id="tcSl" value="${esc(calcVals.stop)}" step="0.05"/></label>
            <label><span>Target (optional)</span><input type="number" class="num-input" id="tcTgt" value="${esc(calcVals.target)}" placeholder="Auto from R" step="0.05"/></label>
            <label><span>R-Multiple</span><input type="number" class="num-input" id="tcRm" value="${esc(calcVals.rMult)}" step="0.5" min="0.5"/></label>
            <label><span>Brokerage (&#8377;)</span><input type="number" class="num-input" id="tcBrk" value="${esc(calcVals.brokerage)}" step="10" min="0"/></label>
            <label><span>Max Pos Cap (%)</span><input type="number" class="num-input" id="tcCapPct" value="${esc(calcVals.maxPosPct)}" step="5" min="5" max="100"/></label>
          </div>
          <div id="tcCalcOut" style="margin-top:12px;"></div>
        </div>

        <div class="card-frame sd-panel-pad" id="sdFinderCard">
          <div class="sd-sub-head">
            <div>
              <strong>NSE Stock Finder (${Object.keys(stocksObj).length} Equities)</strong>
              <span class="hint">Synced with Ctrl+K Search. Click any row to open Tight-Coil's Chart Inspector.</span>
            </div>
          </div>
          <div class="sd-finder-filters">
            <label><span>Industry</span>
              <select class="search-input sd-inp-sm" id="sdFindSector">
                <option value="ALL">All Industries</option>
                ${sectorsList.map((s) => `<option value="${esc(s)}"${localState.finderSector === s ? " selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </label>
            <label><span>Min RS Rating</span>
              <select class="search-input sd-inp-sm" id="sdFindRs">
                <option value="0"${localState.finderRsMin === 0 ? " selected" : ""}>Any RS</option>
                <option value="70"${localState.finderRsMin === 70 ? " selected" : ""}>RS &gt;= 70</option>
                <option value="80"${localState.finderRsMin === 80 ? " selected" : ""}>RS &gt;= 80</option>
                <option value="90"${localState.finderRsMin === 90 ? " selected" : ""}>RS &gt;= 90</option>
              </select>
            </label>
            <label><span>Distance from 52W High</span>
              <select class="search-input sd-inp-sm" id="sdFind52">
                <option value="100"${localState.finderNear52 === 100 ? " selected" : ""}>Any</option>
                <option value="10"${localState.finderNear52 === 10 ? " selected" : ""}>Within 10%</option>
                <option value="20"${localState.finderNear52 === 20 ? " selected" : ""}>Within 20%</option>
              </select>
            </label>
            <label class="toggle-pill" style="align-self:end;"><input type="checkbox" id="sdFindSetupCheck" ${localState.finderSetupOnly ? "checked" : ""}/><span>Has Swing Setup</span></label>
          </div>
          <div id="sdFinderHost"></div>
        </div>
      </section>
    `;

    function updateToolsCalc() {
      const vals = {
        capital: host.querySelector("#tcCap").value,
        riskPct: host.querySelector("#tcRsk").value,
        entry: host.querySelector("#tcEnt").value,
        stop: host.querySelector("#tcSl").value,
        target: host.querySelector("#tcTgt").value,
        rMult: host.querySelector("#tcRm").value,
        brokerage: host.querySelector("#tcBrk").value,
        maxPosPct: host.querySelector("#tcCapPct").value,
      };
      app()?.setPosConfig?.(vals);
      const res = calcPositionHtml(vals);
      const out = host.querySelector("#tcCalcOut");
      if (!out) return;
      if (res.error) {
        out.innerHTML = `<div class="empty-state-box">${esc(res.error)}</div>`;
        return;
      }
      out.innerHTML = `
        <div class="bento-grid sd-bento-4" style="margin-bottom:12px;">
          <div class="bento-cell"><span class="bento-label">Recommended Qty</span><div class="bento-val pos">${esc(res.qty)}</div><div class="bento-sub">${esc(res.limiting)}</div></div>
          <div class="bento-cell"><span class="bento-label">Capital Deployed</span><div class="bento-val">&#8377;${Math.round(res.deployed).toLocaleString("en-IN")}</div><div class="bento-sub">${fmtNum(res.capPctUsed, 1)}% of capital</div></div>
          <div class="bento-cell"><span class="bento-label">Net Risk</span><div class="bento-val neg">&#8377;${Math.round(res.actualRisk).toLocaleString("en-IN")}</div><div class="bento-sub">Risk/sh ${fmtNum(res.perShare)}</div></div>
          <div class="bento-cell"><span class="bento-label">Target (${fmtNum(res.rrActual, 2)}R)</span><div class="bento-val pos">${fmtNum(res.targetPrice)}</div><div class="bento-sub">Exp +&#8377;${Math.round(res.expNetProfit).toLocaleString("en-IN")}</div></div>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>R-Multiple</th><th>Target Price</th><th>Est. Net Profit</th><th>Move %</th></tr></thead>
            <tbody>${res.ladder}</tbody>
          </table>
        </div>
        <div class="hint" style="margin-top:6px;">Position sizing helper only — educational tool, not financial advice.</div>
      `;
    }

    ["#tcCap", "#tcRsk", "#tcEnt", "#tcSl", "#tcTgt", "#tcRm", "#tcBrk", "#tcCapPct"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", updateToolsCalc);
    });
    updateToolsCalc();

    const finderHost = host.querySelector("#sdFinderHost");
    if (rsError) {
      renderErrorCard(finderHost, "Couldn't load Stock Finder dataset", rsError.message, () => {
        app().fetchSectorJson("rs", true).catch(() => {});
        renderToolsView(host, opts);
      });
      return;
    }

    function renderFinderRows() {
      const q = (app()?.getSearch?.() || "").trim().toUpperCase();
      const dMap = (dailyData && dailyData.by_symbol) || {};
      const wMap = (weeklyData && weeklyData.by_symbol) || {};
      let arr = Object.entries(stocksObj).map(([sym, obj]) => ({
        sym,
        name: obj.name || "",
        close: Number(obj.close),
        chg_pct: Number(obj.chg_pct),
        rs: Number(obj.rs),
        from_52w_pct: Number(obj.from_52w_pct),
        sector: obj.sector || "",
        hasDaily: Boolean(dMap[sym]),
        hasWeekly: Boolean(wMap[sym]),
      })).filter((r) => {
        if (localState.finderSector !== "ALL" && r.sector !== localState.finderSector) return false;
        if (localState.finderRsMin > 0 && (!Number.isFinite(r.rs) || r.rs < localState.finderRsMin)) return false;
        if (localState.finderNear52 < 100 && Math.abs(r.from_52w_pct || 0) > localState.finderNear52) return false;
        if (localState.finderSetupOnly && !r.hasDaily && !r.hasWeekly) return false;
        if (q && !r.sym.includes(q) && !r.name.toUpperCase().includes(q) && !r.sector.toUpperCase().includes(q)) return false;
        return true;
      });

      const sk = localState.finderSort.key;
      const dir = localState.finderSort.dir === "asc" ? 1 : -1;
      arr.sort((a, b) => {
        const va = a[sk];
        const vb = b[sk];
        if (typeof va === "string" || typeof vb === "string") return String(va || "").localeCompare(String(vb || "")) * dir;
        return ((Number(va) || -9999) - (Number(vb) || -9999)) * dir;
      });

      const perPage = 25;
      const totalPages = Math.max(1, Math.ceil(arr.length / perPage));
      if (localState.finderPage > totalPages) localState.finderPage = totalPages;
      const start = (localState.finderPage - 1) * perPage;
      const slice = arr.slice(start, start + perPage);

      finderHost.innerHTML = `
        <div class="table-scroll" style="margin-top:10px;">
          <table class="data-table">
            <thead><tr>
              <th class="sortable" data-f-sort="sym">Symbol</th>
              <th class="sortable" data-f-sort="close">Close</th>
              <th class="sortable" data-f-sort="chg_pct">Chg%</th>
              <th class="sortable" data-f-sort="rs">RS</th>
              <th class="sortable" data-f-sort="from_52w_pct">Off 52W%</th>
              <th class="sortable" data-f-sort="sector">Industry</th>
              <th>Swing Status</th>
            </tr></thead>
            <tbody>
              ${slice.length ? slice.map((r) => `
                <tr data-sd-sym="${esc(r.sym)}" tabindex="0">
                  <td><span class="sym-cell">${starBtnHtml(r.sym)}<strong>${esc(r.sym)}</strong> <span class="hint">${esc(r.name)}</span></span></td>
                  <td class="num">${fmtNum(r.close)}</td>
                  <td class="num">${fmtPct(r.chg_pct)}</td>
                  <td class="num"><strong>${Number.isFinite(r.rs) ? esc(r.rs) : "-"}</strong></td>
                  <td class="num">${fmtNum(r.from_52w_pct, 1)}%</td>
                  <td>${esc(r.sector || "-")}</td>
                  <td>${r.hasDaily ? '<span class="tag tag-confirmed">Daily</span> ' : ""}${r.hasWeekly ? '<span class="tag tag-forming">Weekly</span>' : (!r.hasDaily ? '<span class="muted-dash">-</span>' : "")}</td>
                </tr>`).join("") : `<tr><td colspan="7" class="empty-row"><div class="empty-state-box">No stocks match your finder criteria.</div></td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="sd-pager">
          <span class="hint">Showing ${arr.length ? start + 1 : 0}-${Math.min(start + perPage, arr.length)} of ${arr.length} matching stocks</span>
          ${arr.length > perPage ? `
            <div class="sd-pager-btns">
              <button type="button" class="press btn-sm" id="sdFindPrev" ${localState.finderPage <= 1 ? "disabled" : ""}>Prev</button>
              <span>Page ${localState.finderPage} / ${totalPages}</span>
              <button type="button" class="press btn-sm" id="sdFindNext" ${localState.finderPage >= totalPages ? "disabled" : ""}>Next</button>
            </div>` : ""}
        </div>`;

      finderHost.querySelectorAll("[data-f-sort]").forEach((th) => {
        th.addEventListener("click", () => {
          const k = th.getAttribute("data-f-sort");
          if (localState.finderSort.key === k) localState.finderSort.dir = localState.finderSort.dir === "desc" ? "asc" : "desc";
          else localState.finderSort = { key: k, dir: k === "sym" || k === "sector" ? "asc" : "desc" };
          localState.finderPage = 1;
          renderFinderRows();
        });
      });
      finderHost.querySelector("#sdFindPrev")?.addEventListener("click", () => { localState.finderPage -= 1; renderFinderRows(); });
      finderHost.querySelector("#sdFindNext")?.addEventListener("click", () => { localState.finderPage += 1; renderFinderRows(); });
      wireSdInteractive(finderHost);
    }

    host.querySelector("#sdFindSector")?.addEventListener("change", (e) => { localState.finderSector = e.target.value; localState.finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFindRs")?.addEventListener("change", (e) => { localState.finderRsMin = Number(e.target.value); localState.finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFind52")?.addEventListener("change", (e) => { localState.finderNear52 = Number(e.target.value); localState.finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFindSetupCheck")?.addEventListener("change", (e) => { localState.finderSetupOnly = e.target.checked; localState.finderPage = 1; renderFinderRows(); });
    renderFinderRows();
  }

  // =========================================================================
  // SHARED SCANNER JOIN, BADGES, INSPECTOR & TRACK RECORD HELPERS
  // =========================================================================
  function sortRankedRows(rows) {
    return (rows || [])
      .slice()
      .sort((a, b) => {
        const scA = a.score != null && Number.isFinite(Number(a.score)) ? Number(a.score) : -1e9;
        const scB = b.score != null && Number.isFinite(Number(b.score)) ? Number(b.score) : -1e9;
        if (scB !== scA) return scB - scA;
        const mA = a.ret_1m_pct != null && Number.isFinite(Number(a.ret_1m_pct)) ? Number(a.ret_1m_pct) : -1e9;
        const mB = b.ret_1m_pct != null && Number.isFinite(Number(b.ret_1m_pct)) ? Number(b.ret_1m_pct) : -1e9;
        if (mB !== mA) return mB - mA;
        const wA = a.ret_1w_pct != null && Number.isFinite(Number(a.ret_1w_pct)) ? Number(a.ret_1w_pct) : -1e9;
        const wB = b.ret_1w_pct != null && Number.isFinite(Number(b.ret_1w_pct)) ? Number(b.ret_1w_pct) : -1e9;
        if (wB !== wA) return wB - wA;
        return String(a.sector || "").toLowerCase().localeCompare(String(b.sector || "").toLowerCase());
      })
      .map((item, i) => ({ ...item, rank: i + 1 }));
  }

  function buildIndustryIndex(meta) {
    const map = new Map();
    const sectorsData = meta && meta.sectors;
    const indicesData = meta && meta.indices;
    const addKey = (name, obj) => {
      const k = normSector(name);
      if (!k) return;
      const prev = map.get(k) || {};
      map.set(k, { ...prev, ...obj });
      const rawK = String(name || "").trim().toLowerCase();
      if (rawK && rawK !== k) map.set(rawK, { ...(map.get(rawK) || {}), ...obj });
    };
    const rankedIndices = sortRankedRows((indicesData && indicesData.indices) || []);
    for (const row of rankedIndices) {
      addKey(row.sector, {
        industry: row.sector,
        parent_sector: row.parent_sector || "",
        rank: row.rank,
        score: row.score != null ? Number(row.score) : null,
        ret_1m_pct: row.ret_1m_pct != null ? Number(row.ret_1m_pct) : null,
        ret_1w_pct: row.ret_1w_pct != null ? Number(row.ret_1w_pct) : null,
        in_top7: Number(row.rank) <= 7,
      });
    }
    const rankedTop = sortRankedRows((sectorsData && sectorsData.top_sectors) || []);
    for (const sec of rankedTop) {
      addKey(sec.sector, {
        industry: sec.sector,
        parent_sector: sec.parent_sector || "",
        rank: sec.rank,
        score: sec.score != null ? Number(sec.score) : null,
        ret_1m_pct: sec.ret_1m_pct != null ? Number(sec.ret_1m_pct) : null,
        ret_1w_pct: sec.ret_1w_pct != null ? Number(sec.ret_1w_pct) : null,
        support_level: String(sec.support_level || "").toLowerCase(),
        in_top7: true,
      });
    }
    return map;
  }

  function classifyTrendTone(info) {
    if (!info) return "neutral";
    const lvl = String(info.support_level || "").toLowerCase();
    const sc = info.score != null && Number.isFinite(Number(info.score)) ? Number(info.score) : null;
    const m1 = info.ret_1m_pct != null && Number.isFinite(Number(info.ret_1m_pct)) ? Number(info.ret_1m_pct) : null;
    const w1 = info.ret_1w_pct != null && Number.isFinite(Number(info.ret_1w_pct)) ? Number(info.ret_1w_pct) : null;
    if (lvl === "strong" || (info.in_top7 && sc != null && sc >= 85 && (m1 == null || m1 > 0)) || (sc != null && sc >= 70 && m1 != null && m1 > 0 && (w1 == null || w1 >= 0))) {
      return "strong";
    }
    if (lvl === "some" || info.in_top7 || (sc != null && sc >= 50 && (m1 == null || m1 >= 0))) {
      return "moderate";
    }
    if (lvl === "weak" || (sc != null && sc < 40 && (m1 == null || m1 < 0))) {
      return "weak";
    }
    return "neutral";
  }

  function resolveSymbolSector(symbol, meta) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym || !meta) return null;
    const hit = meta.sectors && meta.sectors.lookup_by_symbol && meta.sectors.lookup_by_symbol[sym];
    const mapped = (meta.sectorMap && meta.sectorMap.symbols && meta.sectorMap.symbols[sym]) || (meta.sectorMap && meta.sectorMap[sym]) || null;
    const indRaw = (hit && hit.sector) || (mapped && mapped.industry) || "";
    if (!hit && !indRaw) return null;

    const idxMap = buildIndustryIndex(meta);
    const stats = idxMap.get(normSector(indRaw)) || idxMap.get(String(indRaw).trim().toLowerCase()) || null;
    const broad = (mapped && mapped.sector) || (hit && hit.parent_sector) || (stats && stats.parent_sector) || "";
    const industry = (stats && stats.industry) || indRaw || "";
    if (!industry) return null;
    const rank = (hit && hit.rank != null ? Number(hit.rank) : null) ?? (stats && stats.rank != null ? Number(stats.rank) : null);
    const score = (hit && hit.score != null ? Number(hit.score) : null) ?? (stats && stats.score != null ? Number(stats.score) : null);
    const inTop7 = Boolean((hit && hit.in_top7) || (stats && stats.in_top7) || (rank != null && rank <= 7));
    const merged = {
      symbol: sym,
      sector: broad || "-",
      industry,
      rank,
      score,
      in_top7: inTop7,
      support_level: (stats && stats.support_level) || "",
      ret_1m_pct: stats ? stats.ret_1m_pct : null,
      ret_1w_pct: stats ? stats.ret_1w_pct : null,
    };
    merged.trendTone = classifyTrendTone(merged);
    return merged;
  }

  function renderIndustryBadge(symbol, meta) {
    const info = resolveSymbolSector(symbol, meta);
    if (!info || !info.industry) return "";
    const tagCls = info.trendTone === "strong"
      ? "tag-tight"
      : info.trendTone === "moderate"
      ? "tag-forming"
      : info.trendTone === "weak"
      ? "tag-hit-sl"
      : "tag-wide";
    const label = `${info.industry}${info.rank ? ` #${info.rank}` : ""}`;
    const tipParts = [`Industry: ${info.industry}`];
    if (info.sector && info.sector !== "-") tipParts.push(`Sector: ${info.sector}`);
    if (info.rank) tipParts.push(`Rank #${info.rank}`);
    if (info.score != null) tipParts.push(`Score ${info.score}`);
    tipParts.push("Click to open Sectors view");
    return `<button type="button" class="tag ${tagCls} sd-ind-badge" data-sector-jump="${esc(info.industry)}" title="${esc(tipParts.join(" · "))}">${esc(label)}</button>`;
  }

  function openSwingForSymbol(symbol, tabName) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym || !app()) return;
    localState.swingHighlightSymbol = sym;
    localState.swingTab = tabName === "weekly" ? "weekly" : "daily";
    localState.swingSectorFilter = "";
    localState.swingTop7Only = false;
    app().closeChartDrawer?.(false);
    app().goTo?.("swing", {
      swingTab: localState.swingTab,
      swingHighlightSymbol: sym,
      swingSectorFilter: "",
    });
  }

  async function renderInspectorSectorBlock(containerEl, symbol, ev, isFallback) {
    const host = containerEl || document.getElementById("inspectorSectorBlock");
    const sym = String(symbol || "").trim().toUpperCase();
    if (!host || !sym || !app()) return;

    const meta = app().getSectorMeta?.() || {};
    let info = resolveSymbolSector(sym, meta);
    let rsData = null;
    let dailyData = null;
    let weeklyData = null;
    let indicesData = meta.indices || null;

    try {
      [rsData, dailyData, weeklyData, indicesData] = await Promise.all([
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("setups-daily").catch(() => null),
        app().fetchSectorJson("setups-weekly").catch(() => null),
        indicesData ? Promise.resolve(indicesData) : app().fetchSectorJson("indices").catch(() => null),
      ]);
    } catch (e) {}

    if (String(app().getSelectedSymbol?.() || "").toUpperCase() !== sym) return;
    if (indicesData && !info) {
      info = resolveSymbolSector(sym, { ...meta, indices: indicesData });
    } else if (indicesData && info && !info.rank) {
      info = resolveSymbolSector(sym, { ...meta, indices: indicesData }) || info;
    }

    const rsRow = rsData && rsData.stocks && rsData.stocks[sym];
    const dailyHit = dailyData && dailyData.by_symbol && dailyData.by_symbol[sym];
    const weeklyHit = weeklyData && weeklyData.by_symbol && weeklyData.by_symbol[sym];

    if (!info && !rsRow && !dailyHit && !weeklyHit) {
      host.classList.add("hidden");
      host.innerHTML = "";
      return;
    }

    const broadSec = (info && info.sector && info.sector !== "-")
      ? info.sector
      : (ev && ev.sector && ev.sector !== "-" ? ev.sector : "-");
    const indName = (info && info.industry) || "";
    const rankStr = info && info.rank ? `#${info.rank}` : "—";
    const scoreStr = info && info.score != null ? `${fmtNum(info.score, 0)}/100` : "—";
    const rsRating = rsRow && rsRow.rs != null
      ? `SD RS ${rsRow.rs}`
      : (ev && ev.rs_nifty_pct != null ? `Nifty ${ev.rs_nifty_pct > 0 ? "+" : ""}${fmtNum(ev.rs_nifty_pct)}%` : "—");
    const rsAsof = rsData && rsData.asof ? String(rsData.asof) : "—";
    const rsTooltip = `RS as of ${rsAsof}`;
    const dist52wRaw = (rsRow && rsRow.from_52w_pct != null)
      ? Number(rsRow.from_52w_pct)
      : (ev && ev.pct_from_52w_high != null ? Number(ev.pct_from_52w_high) : null);
    const dist52wStr = dist52wRaw != null && Number.isFinite(dist52wRaw) ? `${dist52wRaw.toFixed(1)}%` : "—";

    const badgeHtml = info
      ? renderIndustryBadge(sym, { ...meta, indices: indicesData })
      : "";
    const swingBtns = [
      dailyHit ? `<button type="button" class="press btn-sm sd-insp-jump" data-insp-swing="daily" data-insp-sym="${esc(sym)}">Daily Setup &rarr;</button>` : "",
      weeklyHit ? `<button type="button" class="press btn-sm sd-insp-jump" data-insp-swing="weekly" data-insp-sym="${esc(sym)}">Weekly Setup &rarr;</button>` : "",
    ].filter(Boolean).join(" ");

    host.classList.remove("hidden");
    host.innerHTML = `
      <div class="sd-insp-head">
        <span class="label-mono">Sector Desk Context</span>
        ${badgeHtml || (broadSec !== "-" ? `<span class="tag tag-fno">${esc(broadSec)}</span>` : "")}
      </div>
      <div class="sd-insp-grid">
        <div class="sd-insp-item">
          <span>Sector</span>
          <strong>${esc(broadSec)}</strong>
        </div>
        <div class="sd-insp-item">
          <span>Industry</span>
          <strong>${indName ? `<button type="button" class="sd-ind-inline-btn" data-sector-jump="${esc(indName)}">${esc(indName)}</button>` : "—"}</strong>
        </div>
        <div class="sd-insp-item">
          <span>Rank &amp; Score</span>
          <strong>${esc(rankStr)} &middot; ${esc(scoreStr)}</strong>
        </div>
        <div class="sd-insp-item" title="${esc(rsTooltip)}">
          <span>RS Rating <span class="th-help" tabindex="0" aria-label="${esc(rsTooltip)}" data-tip="${esc(rsTooltip)}">?</span></span>
          <strong title="${esc(rsTooltip)}">${esc(rsRating)}</strong>
        </div>
        <div class="sd-insp-item">
          <span>52W High Dist</span>
          <strong>${esc(dist52wStr)}</strong>
        </div>
        <div class="sd-insp-item sd-insp-swing-cell">
          <span>Swing Setups</span>
          <div class="sd-insp-swing-links">${swingBtns || '<span class="muted-dash">Not in Daily / Weekly list</span>'}</div>
        </div>
      </div>`;

    host.querySelectorAll("[data-sector-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app().openSectorFocus?.(btn.getAttribute("data-sector-jump"));
      });
    });
    host.querySelectorAll("[data-insp-swing]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSwingForSymbol(btn.getAttribute("data-insp-sym"), btn.getAttribute("data-insp-swing"));
      });
    });
  }

  function computeTradeR(t) {
    if (!t) return null;
    const out = String(t.outcome || "").toUpperCase();
    const px = Number(t.price);
    const sl = Number(t.sl);
    const tgt = Number(t.target);
    const risk = Number.isFinite(px) && Number.isFinite(sl) && px > sl ? (px - sl) : null;
    if (out === "TARGET HIT") {
      return risk && Number.isFinite(tgt) && tgt > px ? (tgt - px) / risk : 2.0;
    }
    if (out === "SL HIT") return -1.0;
    if (t.gain_7d_pct == null || t.gain_7d_pct === "") return null;
    const g = Number(t.gain_7d_pct);
    if (!Number.isFinite(g)) return null;
    const rskPct = Number(t.risk_pct);
    if (Number.isFinite(rskPct) && rskPct > 0) return g / rskPct;
    if (risk && px > 0) return ((px * g) / 100) / risk;
    return null;
  }

  function getRankAtSignal(trade, meta) {
    if (!trade) return { rank: null, inTop7: null, predates: true };
    if (trade.industry_rank_at_signal != null && Number.isFinite(Number(trade.industry_rank_at_signal))) {
      const rk = Number(trade.industry_rank_at_signal);
      return { rank: rk, inTop7: rk <= 7, predates: false };
    }
    const asof = (meta && meta.sectors && (meta.sectors.rank_since || meta.sectors.asof)) || (meta && meta.indices && meta.indices.asof) || "";
    const sigDate = String(trade.date || "").slice(0, 10);
    if (!asof || !sigDate || sigDate < asof) {
      return { rank: null, inTop7: null, predates: true };
    }
    const info = resolveSymbolSector(trade.symbol, meta);
    const rk = info && info.rank != null ? Number(info.rank) : null;
    return { rank: rk, inTop7: rk != null ? rk <= 7 : Boolean(info && info.in_top7), predates: false };
  }

  function computeTrackRecordSectorStats(trades, meta) {
    const mkBucket = () => ({ n: 0, wins: 0, rs: [] });
    const top7Pit = mkBucket();
    const otherPit = mkBucket();
    const top7Fallback = mkBucket();
    const otherFallback = mkBucket();

    for (const t of (trades || [])) {
      const rVal = computeTradeR(t);
      if (rVal == null || !Number.isFinite(rVal)) continue;
      const out = String(t.outcome || "").toUpperCase();
      const isWin = out === "TARGET HIT" || (out !== "SL HIT" && rVal > 0);
      const rkInfo = getRankAtSignal(t, meta);
      const curInfo = resolveSymbolSector(t.symbol, meta);

      if (!rkInfo.predates) {
        const b = rkInfo.inTop7 ? top7Pit : otherPit;
        b.n += 1;
        if (isWin) b.wins += 1;
        b.rs.push(rVal);
      }
      const fb = curInfo && curInfo.in_top7 ? top7Fallback : otherFallback;
      fb.n += 1;
      if (isWin) fb.wins += 1;
      fb.rs.push(rVal);
    }

    const usingPit = (top7Pit.n + otherPit.n) > 0;
    const top7 = usingPit ? top7Pit : top7Fallback;
    const other = usingPit ? otherPit : otherFallback;
    const summarize = (b) => ({
      n: b.n,
      winRatePct: b.n ? (b.wins / b.n) * 100 : null,
      avgR: b.rs.length ? b.rs.reduce((a, c) => a + c, 0) / b.rs.length : null,
    });
    return {
      usingPointInTime: usingPit,
      rankAsof: (meta && meta.sectors && (meta.sectors.rank_since || meta.sectors.asof)) || (meta && meta.indices && meta.indices.asof) || "",
      top7: summarize(top7),
      other: summarize(other),
    };
  }

  function renderTrackRecordSummary(hostEl, trades, meta) {
    if (!hostEl) return;
    if (!trades || !trades.length) {
      hostEl.classList.add("hidden");
      hostEl.innerHTML = "";
      return;
    }
    const stats = computeTrackRecordSectorStats(trades, meta);
    const fmtBucket = (b) => {
      if (!b.n) return `— (n=0)`;
      const wr = b.winRatePct != null ? `${b.winRatePct.toFixed(1)}%` : "—";
      const avg = b.avgR != null ? `${b.avgR >= 0 ? "+" : ""}${b.avgR.toFixed(2)}R` : "—";
      return `${wr} win · Avg ${avg} (n=${b.n})`;
    };
    const pitNote = !stats.usingPointInTime && stats.rankAsof
      ? ` · Grouping uses current industry map until signals on/after ${esc(stats.rankAsof)} close.`
      : "";
    hostEl.classList.remove("hidden");
    hostEl.innerHTML = `
      <div class="sd-tr-sum-stats">
        <span class="sd-tr-stat"><strong>Top-7 Industries:</strong> <span class="mono-num">${esc(fmtBucket(stats.top7))}</span></span>
        <span class="sd-tr-stat"><strong>All Other Signals:</strong> <span class="mono-num">${esc(fmtBucket(stats.other))}</span></span>
      </div>
      <div class="sd-tr-sum-note">Small samples (n &lt; 30) are unreliable — evaluate early industry differences cautiously.${pitNote}</div>
    `;
  }

  function computeTrackRecordOverview(out) {
    const trades = (out && out.forward_trades) || [];
    const byTf = (out && out.by_timeframe) || {};
    const overall = (out && out.overall) || {};
    const buckets = new Map();
    const total = { tf: "TOTAL", label: "All Timeframes", n: 0, wins: 0, rs: [] };

    for (const tf of ["1w", "1d", "1h", "15m"]) {
      buckets.set(tf, { tf: tf.toUpperCase(), label: tf.toUpperCase(), n: 0, wins: 0, rs: [] });
    }
    for (const t of trades) {
      const rVal = computeTradeR(t);
      if (rVal == null || !Number.isFinite(rVal)) continue;
      const outStr = String(t.outcome || "").toUpperCase();
      const isWin = outStr === "TARGET HIT" || (outStr !== "SL HIT" && rVal > 0);
      total.n += 1;
      if (isWin) total.wins += 1;
      total.rs.push(rVal);

      const tfKey = String(t.timeframe || "").toLowerCase();
      if (!buckets.has(tfKey)) buckets.set(tfKey, { tf: tfKey.toUpperCase(), label: tfKey.toUpperCase(), n: 0, wins: 0, rs: [] });
      const b = buckets.get(tfKey);
      b.n += 1;
      if (isWin) b.wins += 1;
      b.rs.push(rVal);
    }

    const fmtHorizonChips = (hzMap) => {
      if (!hzMap) return [];
      return ["1b", "3b", "5b", "10b"]
        .filter((k) => hzMap[k])
        .map((k) => `+${k}: ${Number(hzMap[k].win_rate_pct).toFixed(0)}% (${hzMap[k].avg_ret_pct > 0 ? "+" : ""}${Number(hzMap[k].avg_ret_pct).toFixed(2)}%)`);
    };

    const finalize = (b, hzList, fallbackWr, fallbackN) => {
      const effN = b.n > 0 ? b.n : (fallbackN || 0);
      const winRatePct = b.n > 0 ? (b.wins / b.n) * 100 : (fallbackWr != null ? Number(fallbackWr) : null);
      const avgR = b.rs.length ? b.rs.reduce((a, c) => a + c, 0) / b.rs.length : null;
      return {
        tf: b.tf,
        label: b.label,
        n: effN,
        winRatePct,
        avgR,
        smallSample: effN < 30,
        horizons: hzList,
      };
    };

    const rows = [
      finalize(total, [
        overall.win_rate_5b_pct != null ? `+5b: ${Number(overall.win_rate_5b_pct).toFixed(1)}% (${overall.avg_ret_5b_pct > 0 ? "+" : ""}${fmtNum(overall.avg_ret_5b_pct)}%)` : null,
        overall.avg_mdd_10b_pct != null ? `10b MaxDD: ${fmtNum(overall.avg_mdd_10b_pct)}%` : null,
      ].filter(Boolean), overall.win_rate_7d_pct, overall.count),
      ...Array.from(buckets.entries()).map(([k, b]) => {
        const tfStat = byTf[k] || {};
        const h = tfStat.horizons || {};
        return finalize(b, fmtHorizonChips(h), h["5b"]?.win_rate_pct, tfStat.count || 0);
      }),
    ];
    return { rows, hasSmallSample: rows.some((r) => r.smallSample) };
  }

  function renderTrackRecordOverview(hostEl, out) {
    if (!hostEl) return;
    if (!out || (!out.evaluated_signals && !(out.forward_trades || []).length)) {
      hostEl.classList.add("hidden");
      hostEl.innerHTML = "";
      return;
    }
    const ov = computeTrackRecordOverview(out);
    hostEl.classList.remove("hidden");
    hostEl.innerHTML = `
      <div class="sd-ov-grid">
        ${ov.rows.map((r) => `
          <div class="sd-ov-card${r.tf === "TOTAL" ? " sd-ov-total" : ""}">
            <div class="sd-ov-top">
              <strong>${esc(r.label)}</strong>
              <span class="pill ${r.smallSample ? "pill-stale-warn" : "pill-muted"}" title="${r.smallSample ? "Fewer than 30 evaluated signals — interpret cautiously" : "30+ evaluated signals"}">n=${esc(r.n)}${r.smallSample ? " (&lt;30)" : ""}</span>
            </div>
            <div class="sd-ov-metrics num">
              <span>Win: <strong>${r.winRatePct != null ? `${r.winRatePct.toFixed(1)}%` : "—"}</strong></span>
              <span>Avg R: <strong class="${r.avgR != null && r.avgR >= 0 ? "pos" : "neg"}">${r.avgR != null ? `${r.avgR >= 0 ? "+" : ""}${r.avgR.toFixed(2)}R` : "—"}</strong></span>
            </div>
            ${r.horizons.length ? `<div class="sd-ov-hz">${r.horizons.map((h) => `<span>${esc(h)}</span>`).join(" &middot; ")}</div>` : '<div class="sd-ov-hz">No completed horizon bars yet</div>'}
          </div>`).join("")}
      </div>
      ${ov.hasSmallSample ? '<div class="sd-tr-sum-note" style="margin-top:6px;">Caveat: Timeframes marked <strong>n &lt; 30</strong> have small sample sizes and wider variance until more closed sessions accumulate.</div>' : ""}
    `;
  }

  // =========================================================================
  // PUBLIC CONTROLLER BRIDGE
  // =========================================================================
  function renderView(view, opts) {
    localState.activeView = view;
    const map = {
      sectors: ["sectorsView", renderSectorsView],
      rotation: ["rotationView", renderRotationView],
      swing: ["swingView", renderSwingView],
      journal: ["journalView", renderJournalView],
      tools: ["toolsView", renderToolsView],
    };
    const entry = map[view];
    if (!entry) return;
    const host = document.getElementById(entry[0]);
    if (host) entry[1](host, opts || {});
  }

  window.TightCoilSector = {
    renderView,
    renderHoldingsPanel,
    resolveSymbolSector,
    renderIndustryBadge,
    renderInspectorSectorBlock,
    renderTrackRecordOverview,
    computeTrackRecordOverview,
    renderTrackRecordSummary,
    computeTrackRecordSectorStats,
    getRankAtSignal,
    openSwingForSymbol,
    sortRankedRows,
    onThemeChange: () => {
      if (localState.rrgInstance && localState.activeView === "rotation") {
        try { localState.rrgInstance.redraw(); } catch (e) {}
      }
    },
    onSearchChange: () => {
      const av = localState.activeView;
      const el = document.getElementById(`${av}View`);
      if (el && !el.classList.contains("hidden") && (av === "sectors" || av === "swing" || av === "journal" || av === "tools")) {
        renderView(av);
      }
    },
    onStarChange: () => {
      const av = localState.activeView;
      const el = document.getElementById(`${av}View`);
      if (el && !el.classList.contains("hidden") && (av === "sectors" || av === "swing" || av === "tools")) {
        renderView(av);
      }
      renderHoldingsPanel();
    },
    prefillCalculator: (vals) => {
      const host = document.getElementById("toolsView");
      if (!host || host.classList.contains("hidden")) return;
      if (vals && vals.entry) {
        const ent = host.querySelector("#tcEnt");
        if (ent) ent.value = vals.entry;
      }
      if (vals && vals.stop) {
        const sl = host.querySelector("#tcSl");
        if (sl) sl.value = vals.stop;
      }
      host.querySelector("#tcEnt")?.dispatchEvent(new Event("input"));
    },
    prefillJournal: (vals) => {
      const host = document.getElementById("journalView");
      if (!host) return;
      if (vals && vals.symbol) {
        const el = host.querySelector("#sdJSym");
        if (el) el.value = vals.symbol;
      }
      if (vals && vals.entry) {
        const el = host.querySelector("#sdJEntry");
        if (el) el.value = vals.entry;
      }
    },
    syncCalculatorFromDrawer: () => {
      const host = document.getElementById("toolsView");
      if (!host || host.classList.contains("hidden")) return;
      const cfg = app()?.getPosConfig?.() || {};
      const cap = host.querySelector("#tcCap");
      const rsk = host.querySelector("#tcRsk");
      const rm = host.querySelector("#tcRm");
      const brk = host.querySelector("#tcBrk");
      if (cap && cfg.capital != null) cap.value = cfg.capital;
      if (rsk && cfg.riskPct != null) rsk.value = cfg.riskPct;
      if (rm && cfg.rMult != null) rm.value = cfg.rMult;
      if (brk && cfg.brokerage != null) brk.value = cfg.brokerage;
    },
  };
})();
