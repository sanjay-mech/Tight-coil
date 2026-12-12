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
            <span class="pill pill-muted">${g.symbols.length} stock(s)</span>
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
