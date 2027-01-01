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
    hideExtended: false,
    alignOnly: false,
    below200Only: false,
    highVolOnly: false,
    sniperOnly: false,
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
    container.innerHTML = `<div class="bfno-wrap"><div class="bfno-header"><div><h2 class="bfno-title">Bearish F&amp;O (PE Setups)</h2><p class="bfno-sub">Loading scanner data...</p></div></div></div>`;
    try {
      const resp = await fetch("data/bearish_fno.json", { cache: "no-store" });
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
      if (state.hideExtended && r.extended) return false;
      if (state.alignOnly && !r.tf_1h_align) return false;
      if (state.below200Only && r.below_ema200 !== true) return false;
      if (state.highVolOnly && r.mod_vol) return false;
      if (state.sniperOnly && !r.is_sniper) return false;
      return true;
    });
  }

  function renderSetupsTab() {
    const rows = getFilteredRows();
    return `
      <div class="bfno-filters">
        <input type="search" class="bfno-input" id="bfnoSearch" placeholder="Search F&amp;O symbol..." value="${esc(state.search)}" />
        <select class="bfno-select" id="bfnoSetupSel">
          <option value="ALL" ${state.setupFilter === "ALL" ? "selected" : ""}>All setups</option>
          <option value="Tight-Coil BD" ${state.setupFilter === "Tight-Coil BD" ? "selected" : ""}>Tight-Coil BD</option>
          <option value="Bear Flag" ${state.setupFilter === "Bear Flag" ? "selected" : ""}>Bear Flag</option>
          <option value="Support BD" ${state.setupFilter === "Support BD" ? "selected" : ""}>Support BD</option>
        </select>
        <select class="bfno-select" id="bfnoStatusSel">
          <option value="ALL" ${state.statusFilter === "ALL" ? "selected" : ""}>All statuses</option>
          <option value="Triggered" ${state.statusFilter === "Triggered" ? "selected" : ""}>Triggered</option>
          <option value="Ready" ${state.statusFilter === "Ready" ? "selected" : ""}>Ready</option>
        </select>
        <label class="bfno-check"><input type="checkbox" id="bfnoAPlus" ${state.aPlusOnly ? "checked" : ""} /> A+ Only (&ge;70)</label>
        <label class="bfno-check"><input type="checkbox" id="bfnoHideExt" ${state.hideExtended ? "checked" : ""} /> Hide Extended</label>
        <label class="bfno-check"><input type="checkbox" id="bfnoAlign" ${state.alignOnly ? "checked" : ""} /> 1D+1H ★</label>
        <label class="bfno-check"><input type="checkbox" id="bfnoBelow200" ${state.below200Only ? "checked" : ""} /> &lt; EMA200</label>
        <label class="bfno-check"><input type="checkbox" id="bfnoHighVol" ${state.highVolOnly ? "checked" : ""} /> High Vol &ge;2x</label>
        <label class="bfno-check"><input type="checkbox" id="bfnoSniper" ${state.sniperOnly ? "checked" : ""} /> &#127919; A++ Sniper</label>
        <span class="bfno-mono" style="margin-left:auto;font-size:11.5px;color:var(--ink-3);">${rows.length} setups</span>
      </div>
      ${rows.length ? `
        <div class="bfno-grid">
          ${rows.map((r) => `
            <button type="button" class="bfno-card ${r.status === "Triggered" ? "is-triggered" : "is-ready"} ${r.extended ? "is-extended" : ""} ${r.is_sniper ? "is-sniper" : ""}" data-bfno-sym="${esc(r.symbol)}">
              <div class="bfno-card-top">
                <strong style="font-size:15px;">${esc(r.symbol)}${r.is_sniper ? ` <span class="bfno-pill bfno-pill-sniper">&#127919; Sniper</span>` : ""}</strong>
                <span class="bfno-score ${(r.score || 0) >= 70 ? "is-aplus" : ""}">Score ${r.score || 0}</span>
              </div>
              <div class="bfno-tags">
                <span class="bfno-pill ${r.status === "Triggered" ? "bfno-pill-red" : "bfno-pill-warn"}">${esc(r.status)}</span>
                <span class="bfno-pill">${esc(r.setup)}</span>
                ${r.in_fno_ban ? `<span class="bfno-pill bfno-pill-sniper" title="Stock in NSE F&amp;O Ban — avoid new PE">&#128683; BAN</span>` : ""}
                ${r.brk_50d_low ? `<span class="bfno-pill bfno-pill-red">50D Low Brk</span>` : ""}
                ${r.strong_body ? `<span class="bfno-pill bfno-pill-green">Strong Body</span>` : ""}
                ${r.rsi_oversold ? `<span class="bfno-pill bfno-pill-green" title="High breakdown momentum (72% hist. WR)">&#128293; RSI ${r.rsi14 != null ? Math.round(r.rsi14) : "&lt;30"}</span>` : ""}
                ${r.gap_down_break ? `<span class="bfno-pill bfno-pill-green" title="Breakaway gap down (79% hist. WR)">&#9889; Gap Dn -${fmtNum(r.gap_down_pct, 1)}%</span>` : ""}
                ${r.hammer_trap ? `<span class="bfno-pill bfno-pill-warn" title="Long lower wick &gt; 35% — buyers absorbed dip">&#9888; Hammer Trap</span>` : ""}
                ${r.exhaustion ? `<span class="bfno-pill bfno-pill-warn" title="4+ consecutive red candles — bounce risk">&#9888; ${r.consec_red || 4} Red Days</span>` : ""}
                ${r.rvol != null ? `<span class="bfno-pill ${r.rvol >= 2 ? "bfno-pill-green" : "bfno-pill-warn"}">RVol ${fmtNum(r.rvol, 2)}x</span>` : ""}
                ${r.mod_vol ? `<span class="bfno-pill bfno-pill-warn" title="Moderate volume watch tier (1.2x–2.0x RVol)">Mod Vol</span>` : ""}
                ${r.tf_1h_align ? `<span class="bfno-pill bfno-pill-blue">1D+1H ★</span>` : ""}
                ${r.below_ema200 === true ? `<span class="bfno-pill bfno-pill-green">&lt; EMA200</span>` : (r.below_ema200 === false ? `<span class="bfno-pill bfno-pill-warn">&ge; EMA200</span>` : "")}
                ${r.weak_sector ? `<span class="bfno-pill bfno-pill-red">Weak Sec</span>` : ""}
                ${r.rs_20d_pct != null ? `<span class="bfno-pill ${r.rs_20d_pct < 0 ? "bfno-pill-green" : "bfno-pill-warn"}">RS ${r.rs_20d_pct >= 0 ? "+" : ""}${fmtNum(r.rs_20d_pct, 1)}%</span>` : ""}
                ${r.iv_risk ? `<span class="bfno-pill bfno-pill-red">${esc(r.iv_risk_label || "IV Risk")}</span>` : ""}
                ${r.extended ? `<span class="bfno-pill bfno-pill-warn">Extended -${fmtNum(r.extension_pct, 1)}%</span>` : ""}
              </div>
              <div class="bfno-levels">
                <span>E ${fmtNum(r.entry)}</span>
                <span>SL ${fmtNum(r.stop)}</span>
                <span>2R ${fmtNum(r.target_2r)}</span>
                <span>TS ${r.time_stop_bars || 2}d</span>
              </div>
              <div class="bfno-reason">${esc(r.reason || "")}</div>
            </button>
          `).join("")}
        </div>
      ` : `<div class="bfno-filters" style="color:var(--ink-3);">No bearish F&amp;O setups match your current filters.</div>`}
    `;
  }

  function renderBacktestTab() {
    const bs = (state.data && state.data.backtest_stats) || {};
    const sigs = (state.data && state.data.backtest_signals) || [];
    const cards = [
      ["Overall", bs.overall],
      ["Support BD", bs.support_bd],
      ["Tight-Coil BD", bs.tight_coil_bd],
      ["Bear Flag", bs.bear_flag],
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
                <div><small style="color:var(--ink-3)">Win Rate (2R)</small><br/><strong>${b.win_rate_pct != null ? b.win_rate_pct + "%" : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Avg R</small><br/><strong>${b.avg_r != null ? (b.avg_r > 0 ? "+" : "") + fmtNum(b.avg_r, 2) : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Time Stops</small><br/><strong>${b.time_stops || 0}</strong></div>
                <div><small style="color:var(--ink-3)">Avg 2D Drop</small><br/><strong>${b.avg_2d_drop_pct != null ? fmtNum(b.avg_2d_drop_pct, 2) + "%" : "—"}</strong></div>
                <div><small style="color:var(--ink-3)">Avg 5D Drop</small><br/><strong>${b.avg_5d_drop_pct != null ? fmtNum(b.avg_5d_drop_pct, 2) + "%" : "—"}</strong></div>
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
              <th class="bfno-num">RVol</th><th>Outcome</th><th class="bfno-num">R</th><th class="bfno-num">Max Drop%</th>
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
                <td class="bfno-mono bfno-num">${s.max_drop_pct != null ? fmtNum(s.max_drop_pct, 1) + "%" : "—"}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function bindEvents(container) {
    container.querySelectorAll(".bfno-subtab").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeTab = el.getAttribute("data-tab") || "setups";
        renderAll(container);
      });
    });

    const srch = container.querySelector("#bfnoSearch");
    if (srch) {
      srch.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const next = container.querySelector("#bfnoSearch");
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }
    container.querySelector("#bfnoSetupSel")?.addEventListener("change", (e) => { state.setupFilter = e.target.value; renderAll(container); });
    container.querySelector("#bfnoStatusSel")?.addEventListener("change", (e) => { state.statusFilter = e.target.value; renderAll(container); });
    container.querySelector("#bfnoAPlus")?.addEventListener("change", (e) => { state.aPlusOnly = e.target.checked; renderAll(container); });
    container.querySelector("#bfnoHideExt")?.addEventListener("change", (e) => { state.hideExtended = e.target.checked; renderAll(container); });
    container.querySelector("#bfnoAlign")?.addEventListener("change", (e) => { state.alignOnly = e.target.checked; renderAll(container); });
    container.querySelector("#bfnoBelow200")?.addEventListener("change", (e) => { state.below200Only = e.target.checked; renderAll(container); });
    container.querySelector("#bfnoHighVol")?.addEventListener("change", (e) => { state.highVolOnly = e.target.checked; renderAll(container); });
    container.querySelector("#bfnoSniper")?.addEventListener("change", (e) => { state.sniperOnly = e.target.checked; renderAll(container); });

    container.querySelectorAll("[data-bfno-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-bfno-sym");
        const row = ((state.data && state.data.rows) || []).find((x) => x.symbol === sym);
        const rMult = (state.data && state.data.config && state.data.config.partial_exit_r) || 1.5;
        const plan = row && row.entry != null ? {
          side: "short",
          entry: Number(row.entry),
          stop: Number(row.stop),
          target: Number(row.target_2r),
          entryLabel: "PE Entry",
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
      container.innerHTML = `<div class="bfno-wrap"><div class="bfno-header"><div><h2 class="bfno-title">Bearish F&amp;O (PE Setups)</h2><p class="bfno-sub">${esc(state.error)}</p></div></div></div>`;
      return;
    }
    if (!state.data) return;

    const d = state.data;
    const rows = d.rows || [];
    const mr = d.market_regime;
    const rCls = mr ? (mr.regime === "Risk-Off" ? "bfno-regime-off" : mr.regime === "Risk-On" ? "bfno-regime-on" : "bfno-regime-caut") : "";
    const counts = d.counts || {};

    container.innerHTML = `
      <div class="bfno-wrap">
        <div class="bfno-header">
          <div>
            <div class="bfno-title-row">
              <h2 class="bfno-title">Bearish F&amp;O (PE Setups)</h2>
              <span class="bfno-pill bfno-pill-red">Option Buying</span>
              ${d.session_mode ? `<span class="bfno-pill ${d.session_mode === "Live" ? "bfno-pill-green" : ""}">${esc(d.session_mode)}</span>` : ""}
            </div>
            <p class="bfno-sub">Tight-Coil Breakdown, Bear Flag Rejection, and 20D Support Breakdown on liquid NSE F&amp;O stocks.</p>
          </div>
          <div class="bfno-meta">
            <div>Updated: ${esc(d.generated_at_ist || "—")}</div>
            <div>Scanned: ${d.scanned_count || 0}/${d.universe_count || 0} F&amp;O</div>
          </div>
        </div>

        ${mr ? `
          <div class="bfno-regime ${rCls}">
            <strong>Market Regime: ${esc(mr.regime)} (${esc(mr.pe_bias || "")})</strong>
            <span class="bfno-mono">Nifty50 ${fmtNum(mr.close)} &middot; SMA20 ${fmtNum(mr.sma20)}${mr.sma50 != null ? ` &middot; SMA50 ${fmtNum(mr.sma50)}` : ""} &middot; 10D ${mr.ret_10d_pct >= 0 ? "+" : ""}${fmtNum(mr.ret_10d_pct, 2)}%</span>
          </div>` : ""}

        <div class="bfno-disclaimer">
          <strong>Education only, not investment advice, not SEBI-registered.</strong> Put buying guide: prefer ATM / 1-strike ITM PE, next-month expiry in final 5 days, and honor the <strong>2-session time stop</strong>.
        </div>

        <div class="bfno-kpis">
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Triggered</div><div class="bfno-kpi-val">${counts.Triggered || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Mod Vol</div><div class="bfno-kpi-val">${counts.ModVol || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Ready</div><div class="bfno-kpi-val">${counts.Ready || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">A+ (Score &ge;70)</div><div class="bfno-kpi-val">${counts.A_Plus || 0}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Tight-Coil BD</div><div class="bfno-kpi-val">${rows.filter((r) => r.setup === "Tight-Coil BD").length}</div></div>
          <div class="bfno-kpi"><div class="bfno-kpi-lbl">Support BD</div><div class="bfno-kpi-val">${rows.filter((r) => r.setup === "Support BD").length}</div></div>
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

  window.TightCoilBearishFno = {
    async render(container) {
      if (!container) return;
      await ensureLoaded(container);
      renderAll(container);
    },
  };
})();
