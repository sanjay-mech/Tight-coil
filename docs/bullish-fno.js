(function () {
  "use strict";

  const state = {
    data: null,
    loading: false,
    error: null,
    activeTab: "setups",
    search: "",
    setupFilter: "ALL",
    statusFilter: "ALL",
    aPlusOnly: false,
    high50Only: false,
    alignOnly: false,
    above200Only: false,
    highVolOnly: false,
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(v, d = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  async function ensureLoaded(container) {
    if (state.data || state.loading) return;
    state.loading = true;
    state.error = null;
    container.innerHTML = `<div class="bfno-wrap"><div class="bfno-header"><div><h2 class="bfno-title">Bullish F&amp;O (CE Setups)</h2><p class="bfno-sub">Loading scanner data...</p></div></div></div>`;
    try {
      const resp = await fetch("data/bullish_fno.json", { cache: "no-store" });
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

  function getFilteredRows() {
    const rows = (state.data && state.data.rows) || [];
    const q = state.search.trim().toUpperCase();
    return rows.filter((r) => {
      if (q && !String(r.symbol || "").toUpperCase().includes(q)) return false;
      if (state.setupFilter !== "ALL" && r.setup !== state.setupFilter) return false;
      if (state.statusFilter !== "ALL" && r.status !== state.statusFilter) return false;
      if (state.aPlusOnly && (r.score || 0) < 70) return false;
      if (state.high50Only && !r.brk_50d_high) return false;
      if (state.alignOnly && !r.tf_1h_align) return false;
      if (state.above200Only && r.above_ema200 !== true) return false;
      if (state.highVolOnly && r.mod_vol) return false;
      return true;
    });
  }

  function renderSetupsTab() {
    const rows = getFilteredRows();
    return `
      <div class="bfno-filters">
        <input type="search" class="bfno-input" id="cfnoSearch" placeholder="Search F&amp;O symbol..." value="${esc(state.search)}" />
        <select class="bfno-select" id="cfnoSetupSel">
          <option value="ALL" ${state.setupFilter === "ALL" ? "selected" : ""}>All setups</option>
          <option value="Tight-Coil BO" ${state.setupFilter === "Tight-Coil BO" ? "selected" : ""}>Tight-Coil BO</option>
          <option value="Bull Flag" ${state.setupFilter === "Bull Flag" ? "selected" : ""}>Bull Flag</option>
          <option value="20D High BO" ${state.setupFilter === "20D High BO" ? "selected" : ""}>20D High BO</option>
        </select>
        <select class="bfno-select" id="cfnoStatusSel">
          <option value="ALL" ${state.statusFilter === "ALL" ? "selected" : ""}>All statuses</option>
          <option value="Triggered" ${state.statusFilter === "Triggered" ? "selected" : ""}>Triggered</option>
          <option value="Ready" ${state.statusFilter === "Ready" ? "selected" : ""}>Ready</option>
        </select>
        <label class="bfno-check"><input type="checkbox" id="cfnoAPlus" ${state.aPlusOnly ? "checked" : ""} /> A+ Only (&ge;70)</label>
        <label class="bfno-check"><input type="checkbox" id="cfnoHigh50" ${state.high50Only ? "checked" : ""} /> 50D High Brk</label>
        <label class="bfno-check"><input type="checkbox" id="cfnoAlign" ${state.alignOnly ? "checked" : ""} /> 1D+1H ★</label>
        <label class="bfno-check"><input type="checkbox" id="cfnoAbove200" ${state.above200Only ? "checked" : ""} /> &gt; EMA200</label>
        <label class="bfno-check"><input type="checkbox" id="cfnoHighVol" ${state.highVolOnly ? "checked" : ""} /> High Vol &ge;2x</label>
        <span class="bfno-mono" style="margin-left:auto;font-size:11.5px;color:var(--ink-3);">${rows.length} setups</span>
      </div>
      ${rows.length ? `
        <div class="bfno-grid">
          ${rows.map((r) => `
            <button type="button" class="bfno-card ${r.status === "Triggered" ? "cfno-card is-triggered" : "is-ready"} ${r.gap_up_break ? "cfno-card is-gapup" : ""}" data-cfno-sym="${esc(r.symbol)}">
              <div class="bfno-card-top">
                <strong style="font-size:15px;">${esc(r.symbol)}</strong>
                <span class="bfno-score ${(r.score || 0) >= 70 ? "is-aplus" : ""}">Score ${r.score || 0}</span>
              </div>
              <div class="bfno-tags">
                <span class="bfno-pill ${r.status === "Triggered" ? "bfno-pill-green" : "bfno-pill-warn"}">${esc(r.status)}</span>
                <span class="bfno-pill">${esc(r.setup)}</span>
                ${r.in_fno_ban ? `<span class="bfno-pill bfno-pill-red" title="Stock in NSE F&amp;O Ban — avoid new CE">&#128683; BAN</span>` : ""}
                ${r.brk_50d_high ? `<span class="bfno-pill bfno-pill-green">50D High Brk</span>` : ""}
                ${r.strong_body ? `<span class="bfno-pill bfno-pill-green">Strong Body</span>` : ""}
                ${r.gap_up_break ? `<span class="bfno-pill bfno-pill-green" title="Breakaway gap up (87.8% hist. WR)">&#9889; Gap Up +${fmtNum(r.gap_up_pct, 1)}%</span>` : ""}
                ${r.rsi_hot ? `<span class="bfno-pill bfno-pill-green" title="Strong uptrend momentum (66.5% hist. WR)">&#128293; RSI ${r.rsi14 != null ? Math.round(r.rsi14) : "&gt;70"}</span>` : ""}
                ${r.rvol != null ? `<span class="bfno-pill ${r.rvol >= 2 ? "bfno-pill-green" : "bfno-pill-warn"}">RVol ${fmtNum(r.rvol, 2)}x</span>` : ""}
                ${r.mod_vol ? `<span class="bfno-pill bfno-pill-warn" title="Moderate volume watch tier (1.2x–2.0x RVol; 68.9% hist. WR, +0.41R vs +0.68R at ≥2x)">Mod Vol</span>` : ""}
                ${r.tf_1h_align ? `<span class="bfno-pill bfno-pill-blue">1D+1H ★</span>` : ""}
                ${r.above_ema200 === true ? `<span class="bfno-pill bfno-pill-green">&gt; EMA200</span>` : (r.above_ema200 === false ? `<span class="bfno-pill bfno-pill-warn">&le; EMA200</span>` : "")}
                ${r.rs_20d_pct != null ? `<span class="bfno-pill ${r.rs_20d_pct >= 0 ? "bfno-pill-green" : "bfno-pill-warn"}">RS ${r.rs_20d_pct >= 0 ? "+" : ""}${fmtNum(r.rs_20d_pct, 1)}%</span>` : ""}
                ${r.shooting_star ? `<span class="bfno-pill bfno-pill-warn" title="Upper wick &gt; 35% — selling pressure (47% hist. WR)">&#9888; Shooting Star</span>` : ""}
                ${r.iv_risk ? `<span class="bfno-pill bfno-pill-red">${esc(r.iv_risk_label || "IV Risk")}</span>` : ""}
              </div>
              <div class="bfno-levels">
                <span>E ${fmtNum(r.entry)}</span>
                <span>SL ${fmtNum(r.stop)}</span>
                <span>1.5R ${fmtNum(r.target_r)}</span>
                <span>TS ${r.time_stop_bars || 3}d</span>
              </div>
              <div class="bfno-reason">${esc(r.reason || "")}</div>
            </button>
          `).join("")}
        </div>
      ` : `<div class="bfno-filters" style="color:var(--ink-3);">No bullish F&amp;O setups match your current filters.</div>`}
    `;
  }

  function renderBacktestTab() {
    const bs = (state.data && state.data.backtest_stats) || {};
    const sigs = (state.data && state.data.backtest_signals) || [];
    const cards = [
      ["Overall", bs.overall],
      ["20D High BO", bs.high_20d_bo],
      ["Bull Flag", bs.bull_flag],
      ["Tight-Coil BO", bs.tight_coil_bo],
    ];
    return `
      <div class="bfno-bt-grid">
        ${cards.map(([title, s]) => {
          const b = s || {};
          return `
            <div class="bfno-bt-card">
              <h4>${esc(title)}</h4>
              <div class="bfno-bt-nums">
                <div><small style="color:var(--ink-3)">Signals</small><br/><strong>${b.count || 0}</strong></div>
                <div><small style="color:var(--ink-3)">Win Rate (1.5R)</small><br/><strong>${b.win_rate_pct != null ? b.win_rate_pct + "%" : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Avg R</small><br/><strong>${b.avg_r != null ? (b.avg_r > 0 ? "+" : "") + fmtNum(b.avg_r, 2) : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Time Stops</small><br/><strong>${b.time_stops || 0}</strong></div>
                <div><small style="color:var(--ink-3)">Avg 2D Gain</small><br/><strong>${b.avg_2d_gain_pct != null ? fmtNum(b.avg_2d_gain_pct, 2) + "%" : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Avg 5D Gain</small><br/><strong>${b.avg_5d_gain_pct != null ? fmtNum(b.avg_5d_gain_pct, 2) + "%" : "—"}</strong></div>
              </div>
            </div>`;
        }).join("")}
      </div>
      <div class="bfno-table-wrap">
        <table class="bfno-table">
          <thead>
            <tr>
              <th>Symbol</th><th>Setup</th><th>Date</th>
              <th class="bfno-num">Entry</th><th class="bfno-num">Stop</th>
              <th class="bfno-num">RVol</th><th>Outcome</th><th class="bfno-num">R</th><th class="bfno-num">Max Gain%</th>
            </tr>
          </thead>
          <tbody>
            ${sigs.slice(0, 120).map((s) => `
              <tr>
                <td><strong>${esc(s.symbol)}</strong></td>
                <td>${esc(s.setup)}</td>
                <td class="bfno-mono">${esc(s.date)}</td>
                <td class="bfno-mono bfno-num">${fmtNum(s.entry)}</td>
                <td class="bfno-mono bfno-num">${fmtNum(s.stop)}</td>
                <td class="bfno-mono bfno-num">${s.rvol != null ? fmtNum(s.rvol, 2) + "x" : "—"}</td>
                <td>${esc(s.outcome)}</td>
                <td class="bfno-mono bfno-num">${s.r_multiple != null ? (s.r_multiple > 0 ? "+" : "") + fmtNum(s.r_multiple, 2) : "—"}</td>
                <td class="bfno-mono bfno-num">${s.max_gain_pct != null ? fmtNum(s.max_gain_pct, 1) + "%" : "—"}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function bindEvents(container) {
    container.querySelectorAll(".bfno-subtab").forEach((el) => {
      el.addEventListener("click", () => { state.activeTab = el.getAttribute("data-tab") || "setups"; renderAll(container); });
    });
    const srch = container.querySelector("#cfnoSearch");
    if (srch) {
      srch.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const next = container.querySelector("#cfnoSearch");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }
    container.querySelector("#cfnoSetupSel")?.addEventListener("change", (e) => { state.setupFilter = e.target.value; renderAll(container); });
    container.querySelector("#cfnoStatusSel")?.addEventListener("change", (e) => { state.statusFilter = e.target.value; renderAll(container); });
    container.querySelector("#cfnoAPlus")?.addEventListener("change", (e) => { state.aPlusOnly = e.target.checked; renderAll(container); });
    container.querySelector("#cfnoHigh50")?.addEventListener("change", (e) => { state.high50Only = e.target.checked; renderAll(container); });
    container.querySelector("#cfnoAlign")?.addEventListener("change", (e) => { state.alignOnly = e.target.checked; renderAll(container); });
    container.querySelector("#cfnoAbove200")?.addEventListener("change", (e) => { state.above200Only = e.target.checked; renderAll(container); });
    container.querySelector("#cfnoHighVol")?.addEventListener("change", (e) => { state.highVolOnly = e.target.checked; renderAll(container); });

    container.querySelectorAll("[data-cfno-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-cfno-sym");
        const row = ((state.data && state.data.rows) || []).find((x) => x.symbol === sym);
        const rMult = (state.data && state.data.config && state.data.config.partial_exit_r) || 1.5;
        const plan = row && row.entry != null ? {
          side: "long",
          entry: Number(row.entry),
          stop: Number(row.stop),
          target: Number(row.target_r),
          entryLabel: "CE Entry",
          stopLabel: "Stop",
          targetLabel: `${rMult}R Tgt`,
        } : null;
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d", plan);
        }
      });
    });
  }

  function renderAll(container) {
    if (!container) return;
    if (state.error) {
      container.innerHTML = `<div class="bfno-wrap"><div class="bfno-header"><div><h2 class="bfno-title">Bullish F&amp;O (CE Setups)</h2><p class="bfno-sub">${esc(state.error)}</p></div></div></div>`;
      return;
    }
    if (!state.data) return;
    const d = state.data;
    const rows = d.rows || [];
    const mr = d.market_regime;
    const rCls = mr ? (mr.regime === "Risk-On" ? "cfno-regime-on" : mr.regime === "Risk-Off" ? "cfno-regime-off" : "cfno-regime-caut") : "";
    const counts = d.counts || {};

    container.innerHTML = `
      <div class="bfno-wrap">
        <div class="bfno-header">
          <div>
            <div class="bfno-title-row">
              <h2 class="bfno-title">Bullish F&amp;O (CE Setups)</h2>
              <span class="bfno-pill bfno-pill-green">Option Buying</span>
              ${d.session_mode ? `<span class="bfno-pill ${d.session_mode === "Live" ? "bfno-pill-green" : ""}">${esc(d.session_mode)}</span>` : ""}
            </div>
            <p class="bfno-sub">Tight-Coil Breakout, Bull Flag, and 20D High Breakout on liquid NSE F&amp;O stocks (High Vol &ge; 2.0x; Mod Vol watch tier 1.2–2.0x, 1.5R, 3d TS).</p>
          </div>
          <div class="bfno-meta">
            <div>Updated: ${esc(d.generated_at_ist || "—")}</div>
            <div>Scanned: ${d.scanned_count || 0}/${d.universe_count || 0} F&amp;O</div>
          </div>
        </div>

        ${mr ? `
          <div class="bfno-regime ${rCls}">
            <strong>Market Regime: ${esc(mr.regime)} (${esc(mr.ce_bias || "")})</strong>
            <span class="bfno-mono">Nifty50 ${fmtNum(mr.close)} &middot; SMA20 ${fmtNum(mr.sma20)}${mr.sma50 != null ? ` &middot; SMA50 ${fmtNum(mr.sma50)}` : ""} &middot; 10D ${mr.ret_10d_pct >= 0 ? "+" : ""}${fmtNum(mr.ret_10d_pct, 2)}%</span>
          </div>` : ""}

        <div class="bfno-disclaimer">
          <strong>Education only, not investment advice, not SEBI-registered.</strong> Call buying guide: prefer ATM / 1-strike ITM CE, next-month expiry in final 5 days, and honor the <strong>3-session time stop</strong>.
        </div>

        <div class="bfno-kpis">
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Triggered</div><div class="bfno-kpi-val">${counts.Triggered || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Mod Vol</div><div class="bfno-kpi-val">${counts.ModVol || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Ready</div><div class="bfno-kpi-val">${counts.Ready || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">A+ (Score &ge;70)</div><div class="bfno-kpi-val">${counts.A_Plus || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">50D High Brk</div><div class="bfno-kpi-val">${counts.High50 || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Gap Up &ge;3%</div><div class="bfno-kpi-val">${counts.GapUp || 0}</div></div>
        </div>

        <div class="bfno-subtabs">
          <button type="button" class="bfno-subtab ${state.activeTab === "setups" ? "active" : ""}" data-tab="setups">Live Setups (${rows.length})</button>
          <button type="button" class="bfno-subtab ${state.activeTab === "backtest" ? "active" : ""}" data-tab="backtest">Backtest (${(d.backtest_signals || []).length})</button>
        </div>

        ${state.activeTab === "setups" ? renderSetupsTab() : renderBacktestTab()}
      </div>
    `;
    bindEvents(container);
  }

  window.TightCoilBullishFno = {
    async render(container) {
      if (!container) return;
      await ensureLoaded(container);
      renderAll(container);
    },
  };
})();
