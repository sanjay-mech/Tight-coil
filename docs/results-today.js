(function () {
  "use strict";

  const state = {
    data: null,
    loading: false,
    error: null,
    scope: "all", // today | all (last 4 days)
    search: "",
    verdict: "ALL",
    fnoOnly: false,
    bigOnly: false,
    peadOnly: false,
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return "—";
    const n = Number(v);
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
  }

  async function ensureLoaded(container) {
    if (state.data || state.loading) return;
    state.loading = true;
    state.error = null;
    container.innerHTML = `<div class="rt-wrap"><div class="rt-header"><div><h2 class="rt-title">Results &amp; Reaction</h2><p class="rt-sub">Loading announced results...</p></div></div></div>`;
    try {
      const resp = await fetch("data/results_today.json", { cache: "no-store" });
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      if (!resp.ok || !ct.includes("json")) {
        throw new Error("Waiting for first scan — data will appear after the next Update site workflow run.");
      }
      state.data = await resp.json();
    } catch (err) {
      state.error = err.message || String(err);
    } finally {
      state.loading = false;
    }
  }

  function getFiltered() {
    const rows = (state.data && state.data.rows) || [];
    const q = state.search.trim().toUpperCase();
    return rows.filter((r) => {
      if (state.scope === "today" && !r.is_today) return false;
      if (q && !String(r.symbol || "").toUpperCase().includes(q)) return false;
      if (state.verdict !== "ALL" && r.verdict !== state.verdict) return false;
      if (state.fnoOnly && !r.is_fno) return false;
      if (state.bigOnly && !r.big_reaction) return false;
      if (state.peadOnly && !r.pead_signal) return false;
      return true;
    });
  }

  function verdictPill(v) {
    if (v === "Strong") return `<span class="bfno-pill bfno-pill-green">&#128994; Strong</span>`;
    if (v === "Weak") return `<span class="bfno-pill bfno-pill-red">&#128308; Weak</span>`;
    if (v === "Mixed") return `<span class="bfno-pill bfno-pill-warn">&#128993; Mixed</span>`;
    return `<span class="bfno-pill">&#9898; Pending</span>`;
  }

  function renderAll(container) {
    if (!container) return;
    if (state.error) {
      container.innerHTML = `<div class="rt-wrap"><div class="rt-header"><div><h2 class="rt-title">Results &amp; Reaction</h2><p class="rt-sub">${esc(state.error)}</p></div></div></div>`;
      return;
    }
    if (!state.data) return;
    const d = state.data;
    const c = d.counts || {};
    const rows = getFiltered();

    container.innerHTML = `
      <div class="rt-wrap">
        <div class="rt-header">
          <div>
            <h2 class="rt-title">Results &amp; Market Reaction</h2>
            <p class="rt-sub">Stocks that announced results today &amp; last ${d.lookback_days || 7} days — verdict (Sales/PAT YoY or filing sentiment) + real price reaction.</p>
          </div>
          <div class="rt-meta">
            <div>Updated: ${esc(d.generated_at_ist || "—")}</div>
            <div>As of: ${esc(d.asof_date || "—")}</div>
          </div>
        </div>

        <div class="rt-kpis">
          <div class="rt-kpi"><div class="rt-kpi-lbl">Today</div><div class="rt-kpi-val">${c.today || 0}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">Strong</div><div class="rt-kpi-val">${c.Strong || 0}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">Mixed</div><div class="rt-kpi-val">${c.Mixed || 0}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">Weak</div><div class="rt-kpi-val">${c.Weak || 0}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">Upcoming 14d</div><div class="rt-kpi-val">${c.upcoming || (d.upcoming || []).length}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">Big Move (&ge;4%)</div><div class="rt-kpi-val">${c.big_reaction || 0}</div></div>
          <div class="rt-kpi"><div class="rt-kpi-lbl">PEAD Setups</div><div class="rt-kpi-val">${(c.pead_long || 0) + (c.pead_short || 0)}</div></div>
        </div>

        ${Array.isArray(d.upcoming) && d.upcoming.length ? `
          <div class="rt-filters" style="flex-wrap:wrap;gap:6px 10px;align-items:center;">
            <strong style="font-size:12px;">&#128197; Upcoming Results (Next 14d${c.upcoming_fno ? ` &middot; ${c.upcoming_fno} F&amp;O` : ""}):</strong>
            ${d.upcoming.slice(0, 12).map((u) => `
              <button type="button" class="press bfno-pill ${u.is_fno ? "bfno-pill-blue" : ""}" data-rt-sym="${esc(u.symbol)}" title="${esc(u.note || "Scheduled results")} (${esc(u.date)})">
                <strong>${esc(u.symbol)}</strong>${u.is_fno ? " F&amp;O" : ""} &middot; ${esc(String(u.date || "").slice(5))}
              </button>
            `).join("")}
            ${d.upcoming.length > 12 ? `<span class="bfno-mono" style="font-size:11px;color:var(--ink-3);">+${d.upcoming.length - 12} more</span>` : ""}
          </div>
        ` : ""}

        <div class="bfno-subtabs">
          <button type="button" class="bfno-subtab ${state.scope === "today" ? "active" : ""}" data-rt-scope="today">Today (${c.today || 0})</button>
          <button type="button" class="bfno-subtab ${state.scope === "all" ? "active" : ""}" data-rt-scope="all">Last ${d.lookback_days || 7} Days (${c.total || 0})</button>
        </div>

        <div class="rt-filters">
          <input type="search" class="bfno-input" id="rtSearch" placeholder="Search symbol..." value="${esc(state.search)}" />
          <select class="bfno-select" id="rtVerdict">
            <option value="ALL" ${state.verdict === "ALL" ? "selected" : ""}>All verdicts</option>
            <option value="Strong" ${state.verdict === "Strong" ? "selected" : ""}>Strong</option>
            <option value="Mixed" ${state.verdict === "Mixed" ? "selected" : ""}>Mixed</option>
            <option value="Weak" ${state.verdict === "Weak" ? "selected" : ""}>Weak</option>
            <option value="Pending" ${state.verdict === "Pending" ? "selected" : ""}>Pending</option>
          </select>
          <label class="bfno-check"><input type="checkbox" id="rtFno" ${state.fnoOnly ? "checked" : ""} /> F&amp;O Only</label>
          <label class="bfno-check"><input type="checkbox" id="rtBig" ${state.bigOnly ? "checked" : ""} /> Big Reaction (&ge;4%)</label>
          <label class="bfno-check"><input type="checkbox" id="rtPead" ${state.peadOnly ? "checked" : ""} /> PEAD Only</label>
          <span class="bfno-mono" style="margin-left:auto;font-size:11.5px;color:var(--ink-3);">${rows.length} stocks</span>
        </div>

        ${rows.length ? `
          <div class="rt-grid">
            ${rows.map((r) => {
              const vCls = `is-${String(r.verdict || "pending").toLowerCase()}`;
              const rxCls = r.chg_1d_pct == null ? "" : (r.chg_1d_pct >= 0 ? "rt-pos" : "rt-neg");
              return `
                <div class="rt-card ${vCls}" role="button" tabindex="0" data-rt-sym="${esc(r.symbol)}">
                  <div class="rt-top">
                    <strong style="font-size:15px;">${esc(r.symbol)}</strong>
                    ${verdictPill(r.verdict)}
                  </div>
                  <div class="bfno-tags">
                    <span class="bfno-pill">${esc(r.result_date)}</span>
                    ${r.is_fno ? `<span class="bfno-pill bfno-pill-blue">F&amp;O</span>` : ""}
                    ${r.quarter ? `<span class="bfno-pill">${esc(r.quarter)}</span>` : ""}
                    ${r.pead_signal ? `<span class="bfno-pill ${r.pead_signal === "PEAD Long" ? "bfno-pill-green" : "bfno-pill-red"}" title="Post-Earnings Announcement Drift: verdict + reaction + RVol &ge; 2.0x">${r.pead_signal === "PEAD Long" ? "&#128640; PEAD Long" : "&#128315; PEAD Short"}</span>` : ""}
                    ${r.big_reaction ? `<span class="bfno-pill ${r.chg_1d_pct >= 0 ? "bfno-pill-green" : "bfno-pill-red"}">Big Move</span>` : ""}
                    ${r.pdf_url ? `<a class="rt-pdf" href="${esc(r.pdf_url)}" target="_blank" rel="noopener noreferrer" data-rt-pdf="1">PDF &#8599;</a>` : ""}
                  </div>
                  <div class="rt-metrics">
                    <span>Sales ${fmtPct(r.sales_yoy_pct)}</span>
                    <span>PAT ${fmtPct(r.pat_yoy_pct)}</span>
                    ${r.opm_pct != null ? `<span>OPM ${fmtPct(r.opm_pct)}</span>` : ""}
                    <span class="${rxCls}">1D ${fmtPct(r.chg_1d_pct)}</span>
                    ${r.rvol != null ? `<span>RVol ${Number(r.rvol).toFixed(1)}x</span>` : ""}
                  </div>
                  <div class="rt-summary">${r.summary_source === "ai" ? `<span class="bfno-pill bfno-pill-blue" style="margin-right:4px;font-size:10px;padding:1px 6px;">&#10024; AI</span>` : ""}${esc(r.summary || r.subject || "")}</div>
                </div>`;
            }).join("")}
          </div>
        ` : `<div class="rt-filters" style="color:var(--ink-3);">No announced results match your current filter.</div>`}
      </div>
    `;

    container.querySelectorAll("[data-rt-scope]").forEach((b) => {
      b.addEventListener("click", () => { state.scope = b.getAttribute("data-rt-scope"); renderAll(container); });
    });
    const srch = container.querySelector("#rtSearch");
    if (srch) {
      srch.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const next = container.querySelector("#rtSearch");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }
    container.querySelector("#rtVerdict")?.addEventListener("change", (e) => { state.verdict = e.target.value; renderAll(container); });
    container.querySelector("#rtFno")?.addEventListener("change", (e) => { state.fnoOnly = e.target.checked; renderAll(container); });
    container.querySelector("#rtBig")?.addEventListener("change", (e) => { state.bigOnly = e.target.checked; renderAll(container); });
    container.querySelector("#rtPead")?.addEventListener("change", (e) => { state.peadOnly = e.target.checked; renderAll(container); });
    container.querySelectorAll("[data-rt-pdf]").forEach((a) => a.addEventListener("click", (e) => e.stopPropagation()));
    container.querySelectorAll("[data-rt-sym]").forEach((card) => {
      card.addEventListener("click", () => {
        const sym = card.getAttribute("data-rt-sym");
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });
  }

  window.TightCoilResultsToday = {
    async render(container) {
      if (!container) return;
      await ensureLoaded(container);
      renderAll(container);
    },
  };
})();
