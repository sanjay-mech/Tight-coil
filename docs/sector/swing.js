(function () {
  "use strict";
  const ctx = () => (window.TightCoilSector && window.TightCoilSector._ctx) || {};
  const app = () => (ctx().app ? ctx().app() : window.TightCoilApp);
  const esc = (v) => (ctx().esc ? ctx().esc(v) : String(v ?? ""));
  const fmtNum = (v, d) => (ctx().fmtNum ? ctx().fmtNum(v, d) : String(v ?? ""));
  const fmtPct = (v) => (ctx().fmtPct ? ctx().fmtPct(v) : String(v ?? ""));
  const fmtScore = (v, d, s) => (ctx().fmtScore ? ctx().fmtScore(v, d, s) : String(v ?? ""));
  const renderErrorCard = (...a) => ctx().renderErrorCard(...a);
  const starBtnHtml = (...a) => ctx().starBtnHtml(...a);
  const wireSdInteractive = (...a) => ctx().wireSdInteractive(...a);

  const getLocalState = () => ctx().localState;
  // 3. SWING SETUPS VIEW (Daily + Weekly + Weekly-only Sectors)
  // =========================================================================
  async function renderSwingView(host, opts) {
    if (opts && opts.swingTab) getLocalState().swingTab = opts.swingTab;
    if (opts && typeof opts.swingSectorFilter === "string") getLocalState().swingSectorFilter = opts.swingSectorFilter;
    if (opts && typeof opts.swingHighlightSymbol === "string") {
      getLocalState().swingHighlightSymbol = opts.swingHighlightSymbol.trim().toUpperCase();
      if (getLocalState().swingHighlightSymbol) {
        getLocalState().swingTop7Only = false;
        getLocalState().swingSectorFilter = "";
      }
    }
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Daily &amp; Weekly Swing Setups...</div></div>`;
    }

    let dailyData, weeklyData, readData, sessionsData, rsData;
    try {
      [dailyData, weeklyData, readData, sessionsData, rsData] = await Promise.all([
        app().fetchSectorJson("setups-daily"),
        app().fetchSectorJson("setups-weekly"),
        app().fetchSectorJson("read").catch(() => null),
        app().fetchSectorJson("sessions").catch(() => null),
        app().fetchSectorJson("rs").catch(() => null),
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
    const secFilter = getLocalState().swingSectorFilter;
    const onlyTop7 = getLocalState().swingTop7Only;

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
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="press btn-sm" data-sw-copy-grp="${esc(g.symbols.join(","))}" title="Copy ${esc(g.sector)} for TradingView">Copy TV</button>
              <span class="pill pill-muted">${g.symbols.length}</span>
            </div>
          </div>
          <div class="sd-chip-wrap">
            ${g.symbols.map((sym) => {
              const isHi = getLocalState().swingHighlightSymbol && String(sym).toUpperCase() === getLocalState().swingHighlightSymbol;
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
    const ctxTab = getLocalState().swingCtxTab || "conditions";
    const rdToday = (readData && readData.today) || {};
    const p50Val = Number(rdToday.p50 ?? 0);
    const n1Val = Number(rdToday.h1 ?? 0) - Number(rdToday.l1 ?? 0);
    const sessArr = (sessionsData && Array.isArray(sessionsData.sessions)) ? sessionsData.sessions : [];
    const lastSess = sessArr.length ? sessArr[sessArr.length - 1] : {};
    const thrustVal = Number(lastSess.thrust ?? 50);
    const condLabel = (p50Val >= 60 && n1Val > 0) ? "Supportive" : ((p50Val <= 40 && n1Val < 0) ? "Cautious" : "Mixed");
    const condBadge = condLabel === "Supportive" ? "bg-mint" : (condLabel === "Cautious" ? "bg-coral" : "bg-yellow");
    const momScore = Math.max(0, Math.min(100, Math.round(0.45 * p50Val + 0.35 * thrustVal + 0.20 * (n1Val > 0 ? 75 : (n1Val < 0 ? 25 : 50)))));
    const allStocks = Object.values((rsData && rsData.stocks) || {});
    const near52Share = allStocks.length
      ? ((allStocks.filter((s) => s && s.from_52w_pct != null && Number(s.from_52w_pct) >= -10).length / allStocks.length) * 100).toFixed(1)
      : "-";
    const ctxBasis = window.TightCoilStatusBadge?.formatBreadthBasisTag
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: (readData && readData.asof) || dailyData.asof || "-", basis: "close" })
      : `Close-basis · FINAL as of ${(readData && readData.asof) || dailyData.asof || "-"}`;

    host.innerHTML = `
      <section class="sec-block">
        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;" id="sdSwingContextCard">
          <div class="sd-sub-head">
            <div>
              <strong>Market Context</strong>
              <span class="idx-chip ${condBadge}" style="margin-left:6px;">${esc(condLabel)}</span>
              <span class="hint" style="margin-left:6px;">${esc(ctxBasis)}</span>
            </div>
            <div class="seg-group" role="tablist" aria-label="Market context tabs">
              <button type="button" class="press seg-btn ${ctxTab === "conditions" ? "active" : ""}" data-sw-ctx="conditions">Conditions</button>
              <button type="button" class="press seg-btn ${ctxTab === "momentum" ? "active" : ""}" data-sw-ctx="momentum">Momentum</button>
              <button type="button" class="press seg-btn ${ctxTab === "ipo" ? "active" : ""}" data-sw-ctx="ipo">Main Board</button>
              <button type="button" class="press seg-btn ${ctxTab === "flow" ? "active" : ""}" data-sw-ctx="flow">Money Flow</button>
            </div>
          </div>
          ${ctxTab === "conditions" ? `
            <div class="bento-grid sd-bento-4" style="margin-top:10px;">
              <div class="bento-cell"><span class="bento-label">&gt;50-DMA</span><div class="bento-val">${fmtNum(p50Val, 1)}%</div></div>
              <div class="bento-cell"><span class="bento-label">Session Thrust</span><div class="bento-val">${esc(thrustVal)}%</div></div>
              <div class="bento-cell"><span class="bento-label">1M Net H/L</span><div class="bento-val ${n1Val >= 0 ? "pos" : "neg"}">${n1Val > 0 ? "+" : ""}${n1Val}</div></div>
              <div class="bento-cell"><span class="bento-label">52W Highs / Lows</span><div class="bento-val">${esc(rdToday.h52 ?? 0)} / ${esc(rdToday.l52 ?? 0)}</div></div>
            </div>
            <div class="hint" style="margin-top:8px;">Last 10 sessions: ${sessArr.slice(-10).map((s) => `${esc(s.label || s.date)}: ${esc(s.read || "-")}`).join(" · ") || "-"}</div>
          ` : ctxTab === "momentum" ? `
            <div style="margin-top:10px;">
              <strong>TradeMatrix Momentum Reading: ${momScore}/100</strong>
              <p class="hint" style="margin:4px 0 0;">Derived from &gt;50-DMA (${fmtNum(p50Val, 1)}%), session thrust (${thrustVal}%), and 1M net highs-lows (${n1Val}).</p>
            </div>
          ` : ctxTab === "ipo" ? `
            <div style="margin-top:10px;">
              <strong>Tracked Equity Breadth (${allStocks.length} stocks)</strong>
              <p class="hint" style="margin:4px 0 0;">${near52Share}% of tracked stocks sit within 10% of their 52-week high (close-basis). Use the Scanner's Young IPO universe filter for under-1-year listings.</p>
            </div>
          ` : `
            <div style="margin-top:10px;">
              <strong>Money Flow (Pending Task S Bhavcopy Turnover)</strong>
              <p class="hint" style="margin:4px 0 0;">Advancing/declining traded value and delivery-% require official NSE Bhavcopy volume/turnover ingestion (see NSE_BHAVCOPY_EVALUATION.md).</p>
            </div>
          `}
          <details style="margin-top:8px;"><summary class="hint" style="cursor:pointer;">How this is calculated (educational only, not advice)</summary><p class="hint" style="margin-top:4px;">Conditions = Supportive when &gt;50-DMA &ge; 60% and 1M Net &gt; 0; Cautious when &gt;50-DMA &le; 40% and 1M Net &lt; 0; otherwise Mixed. Momentum = 0.45&times;(&gt;50-DMA%) + 0.35&times;(Thrust%) + 0.20&times;(1M Net regime).</p></details>
        </div>

        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTORS SWING ENGINE &middot; CLOSE-BASIS &middot; FINAL AS OF ${esc(dailyData.asof || "-")}</div>
            <h2 class="sec-title">Swing Setups</h2>
            <p class="hint">Daily (${dailyData.count || 0}) &amp; Weekly (${weeklyData.count || 0}) setups grouped by sector. Click any symbol to open Tight-Coil's Chart Inspector.</p>
          </div>
          <div class="card-actions">
            <label class="toggle-pill"><input type="checkbox" id="sdSwingTop7Check" ${onlyTop7 ? "checked" : ""}/><span>Top 7 Sectors Only</span></label>
            <button type="button" class="press btn-sm" id="sdSwingCopyAllTvBtn">Copy All for TradingView</button>
            <button type="button" class="press btn-sm" id="sdSwingRrgBtn">Open Rotation (RRG) &rarr;</button>
          </div>
        </div>

        ${getLocalState().swingHighlightSymbol ? `
          <div class="sd-filter-banner">
            <span>Highlighted Stock: <strong>${esc(getLocalState().swingHighlightSymbol)}</strong></span>
            <button type="button" class="press btn-sm" id="sdClearSwingHiBtn">Clear Highlight</button>
          </div>` : ""}

        ${secFilter ? `
          <div class="sd-filter-banner">
            <span>Filtered by Sector: <strong>${esc(secFilter)}</strong></span>
            <button type="button" class="press btn-sm" id="sdClearSwingSecBtn">Clear Sector Filter</button>
          </div>` : ""}

        <div class="view-tabs-bar" style="margin-bottom:14px;">
          <div class="seg-group" id="sdSwingModeTabs" role="tablist">
            <button type="button" class="press seg-btn${getLocalState().swingTab === "daily" ? " active" : ""}" data-sw-tab="daily">Daily Setups (${dailyCount})</button>
            <button type="button" class="press seg-btn${getLocalState().swingTab === "weekly" ? " active" : ""}" data-sw-tab="weekly">Weekly Setups (${weeklyCount})</button>
            <button type="button" class="press seg-btn${getLocalState().swingTab === "both" ? " active" : ""}" data-sw-tab="both">Both Together</button>
          </div>
        </div>

        ${(getLocalState().swingTab === "daily" || getLocalState().swingTab === "both") ? `
          <h3 class="sd-group-title">Daily Setups (${dailyCount})</h3>
          ${renderGroupCards(groupsDaily, "1d")}` : ""}

        ${(getLocalState().swingTab === "weekly" || getLocalState().swingTab === "both") ? `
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
      getLocalState().swingTop7Only = e.target.checked;
      renderSwingView(host);
    });
    host.querySelector("#sdClearSwingHiBtn")?.addEventListener("click", () => {
      getLocalState().swingHighlightSymbol = "";
      renderSwingView(host);
    });
    host.querySelector("#sdClearSwingSecBtn")?.addEventListener("click", () => {
      getLocalState().swingSectorFilter = "";
      renderSwingView(host);
    });
    host.querySelectorAll("[data-sw-ctx]").forEach((b) => {
      b.addEventListener("click", () => {
        getLocalState().swingCtxTab = b.getAttribute("data-sw-ctx") || "conditions";
        renderSwingView(host);
      });
    });
    host.querySelectorAll("[data-sw-copy-grp]").forEach((b) => {
      b.addEventListener("click", async () => {
        const syms = String(b.getAttribute("data-sw-copy-grp") || "").split(",").filter(Boolean).map((s) => `NSE:${s.toUpperCase()}`);
        if (!syms.length) return;
        try {
          await navigator.clipboard.writeText(syms.join(","));
          app()?.announce?.(`Copied ${syms.length} symbols for TradingView`);
        } catch (e) {}
      });
    });
    host.querySelector("#sdSwingCopyAllTvBtn")?.addEventListener("click", async () => {
      const syms = Array.from(new Set([...groupsDaily.flatMap((g) => g.symbols), ...groupsWeekly.flatMap((g) => g.symbols)])).map((s) => `NSE:${String(s).toUpperCase()}`);
      if (!syms.length) return;
      try {
        await navigator.clipboard.writeText(syms.join(","));
        app()?.announce?.(`Copied ${syms.length} swing symbols for TradingView`);
      } catch (e) {}
    });
    host.querySelector("#sdSwingRrgBtn")?.addEventListener("click", () => app().goTo("rotation"));
    host.querySelectorAll("[data-sw-tab]").forEach((b) => {
      b.addEventListener("click", () => {
        getLocalState().swingTab = b.getAttribute("data-sw-tab") || "daily";
        renderSwingView(host);
      });
    });
    host.querySelectorAll("[data-sw-only-sec]").forEach((b) => {
      b.addEventListener("click", () => {
        getLocalState().swingTab = "weekly";
        getLocalState().swingSectorFilter = b.getAttribute("data-sw-only-sec") || "";
        renderSwingView(host);
      });
    });
    wireSdInteractive(host);
    if (getLocalState().swingHighlightSymbol) {
      const hiEl = host.querySelector(".sd-sym-highlighted");
      if (hiEl) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        setTimeout(() => hiEl.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" }), 60);
      }
    }
  }

  // =========================================================================

  if (window.TightCoilSector) window.TightCoilSector._renderSwingView = renderSwingView;
})();
