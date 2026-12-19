(function () {
  "use strict";
  const ctx = () => (window.TightCoilSector && window.TightCoilSector._ctx) || {};
  const app = () => (ctx().app ? ctx().app() : window.TightCoilApp);
  const esc = (v) => (ctx().esc ? ctx().esc(v) : String(v ?? ""));
  const fmtNum = (v, d = 2) => {
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }) : "-";
  };
  const fmtInt = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n).toLocaleString("en-IN") : "-";
  };
  const fmtSignedPct = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  };
  const renderErrorCard = (...a) => ctx().renderErrorCard(...a);

  const BUILDUP_INFO = {
    long_buildup: { label: "Long Buildup", badge: "bg-mint", desc: "Price rose while futures OI increased — fresh long positions added (bullish participation, educational only)." },
    short_buildup: { label: "Short Buildup", badge: "bg-coral", desc: "Price fell while futures OI increased — fresh short positions added (bearish pressure, educational only)." },
    short_covering: { label: "Short Covering", badge: "bg-cyan", desc: "Price rose while futures OI fell — existing short positions closed out." },
    long_unwinding: { label: "Long Unwinding", badge: "bg-yellow", desc: "Price fell while futures OI fell — existing long positions closed out." },
    no_signal: { label: "No clear signal", badge: "", desc: "Price or OI change below minimum threshold (|Price%| < 0.25% or |OI%| < 1.0%)." },
  };

  const uiState = {
    buildupFilter: "ALL",
    sectorFilter: "ALL",
    preset: "ALL",
    minContractLakhs: 0,
    sectorViewMode: "heatmap",
    search: "",
    liquidOnly: true,
    sortKey: "fut_oi_chg_pct",
    sortAsc: false,
    selectedSym: null,
  };

  const OI_PRESETS = {
    ALL: { label: "All Stocks", desc: "All F&O underlyings matching current filters." },
    long_52w_rs: { label: "Long Buildup + Near 52W + RS ≥70", desc: "Long Buildup stocks within 10% of 52W high and RS >= 70 (descriptive only)." },
    cover_top_sec: { label: "Short Covering + Top Sector", desc: "Short Covering stocks in All-4-Green / Top-RS sectors (descriptive only)." },
    short_weak_rs: { label: "Short Buildup + Weak RS ≤40", desc: "Short Buildup stocks with weak relative strength RS <= 40 (descriptive only)." },
  };

  const OI_GLOSSARY = [
    ["Open Interest (OI)", "Total active futures or options contracts currently open and not yet settled."],
    ["Buildup", "Combines price direction with OI direction to describe whether positions are being added or closed."],
    ["Rollover %", "Share of open futures contracts already shifted from the expiring near month into the next month."],
    ["Max Pain", "Strike price where option buyers as a group would see the lowest total expiry intrinsic value."],
    ["Put-Call Ratio (PCR)", "Total Put OI divided by Total Call OI for the selected expiry."],
    ["MWPL", "Market-Wide Position Limit: NSE cap on total derivative OI in a stock; >=95% triggers F&O ban."],
    ["Futures Basis", "Percentage difference between near-month futures settlement price and spot price."],
  ];

  function loadWatchlistSet() {
    const out = new Set();
    try {
      const s = JSON.parse(localStorage.getItem("tightcoil-watchlist-v1") || "[]");
      if (Array.isArray(s)) s.forEach((x) => { if (x) out.add(String(x).toUpperCase()); });
    } catch (e) {}
    return out;
  }

  function isOiCsvAllowed() {
    if (window.TIGHTCOIL_CONFIG?.PUBLIC_OI_CSV_ENABLED === true) return true;
    try {
      if (new URLSearchParams(window.location.search).get("oi_csv") === "1") return true;
      if (localStorage.getItem("tightcoil-owner-oi") === "1") return true;
    } catch (e) {}
    return false;
  }

  function buildupBadgeHtml(code) {
    const info = BUILDUP_INFO[code] || BUILDUP_INFO.no_signal;
    return `<span class="idx-chip ${info.badge}" title="${esc(info.desc)}">${esc(info.label)}</span>`;
  }

  const STRIKE_ACT_INFO = {
    fresh_buying: { label: "Fresh Buying", cls: "bg-mint" },
    fresh_writing: { label: "Fresh Writing", cls: "bg-coral" },
    short_covering: { label: "Short Covering", cls: "bg-cyan" },
    long_unwinding: { label: "Long Unwinding", cls: "bg-yellow" },
    no_signal: { label: "No clear signal", cls: "" },
  };

  function strikeActBadgeHtml(code) {
    const info = STRIKE_ACT_INFO[code] || STRIKE_ACT_INFO.no_signal;
    return `<span class="idx-chip ${info.cls}" style="font-size:10px;padding:1px 6px;">${esc(info.label)}</span>`;
  }

  function renderStrikeOiProfileSvg(strikes, spot, maxPain) {
    const rows = Array.isArray(strikes) ? strikes : [];
    if (!rows.length) {
      return '<div class="empty-state-box">No strike-level OI data available for this expiry.</div>';
    }
    const W = 720, H = 190, padL = 46, padR = 16, padT = 18, padB = 30;
    const maxOi = Math.max(1, ...rows.map((r) => Math.max(Number(r.ce_oi || 0), Number(r.pe_oi || 0))));
    const slotW = (W - padL - padR) / rows.length;
    const barW = Math.max(4, Math.min(14, slotW * 0.36));
    const yOf = (v) => padT + ((maxOi - v) / maxOi) * (H - padT - padB);
    const baseY = H - padB;

    const bars = rows.map((r, i) => {
      const cx = padL + (i + 0.5) * slotW;
      const ceH = Math.max(1, baseY - yOf(Number(r.ce_oi || 0)));
      const peH = Math.max(1, baseY - yOf(Number(r.pe_oi || 0)));
      const isMp = maxPain != null && Math.abs(Number(r.strike) - Number(maxPain)) < 0.01;
      const lbl = (rows.length <= 10 || i % 2 === 0) ? String(r.strike) : "";
      return `
        <rect x="${(cx - barW - 1).toFixed(1)}" y="${(baseY - ceH).toFixed(1)}" width="${barW.toFixed(1)}" height="${ceH.toFixed(1)}" rx="1.5" fill="#dc2626" opacity="0.86"><title>${r.strike} CE OI: ${fmtInt(r.ce_oi)}</title></rect>
        <rect x="${(cx + 1).toFixed(1)}" y="${(baseY - peH).toFixed(1)}" width="${barW.toFixed(1)}" height="${peH.toFixed(1)}" rx="1.5" fill="#16a34a" opacity="0.86"><title>${r.strike} PE OI: ${fmtInt(r.pe_oi)}</title></rect>
        ${isMp ? `<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${baseY}" stroke="#eab308" stroke-width="1.8" stroke-dasharray="3 2"/>` : ""}
        ${lbl ? `<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="currentColor" font-size="9.5" opacity="0.75">${esc(lbl)}</text>` : ""}
      `;
    }).join("");

    // Nearest strike marker for Spot
    let spotX = null;
    if (Number(spot) > 0) {
      let bestI = 0, bestD = Infinity;
      rows.forEach((r, i) => {
        const d = Math.abs(Number(r.strike) - Number(spot));
        if (d < bestD) { bestD = d; bestI = i; }
      });
      spotX = padL + (bestI + 0.5) * slotW;
    }

    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Call versus Put OI profile by strike">
        <line x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}" stroke="currentColor" stroke-opacity="0.25"/>
        <text x="4" y="${padT + 8}" fill="currentColor" font-size="9.5" opacity="0.65">${fmtInt(maxOi)}</text>
        <text x="4" y="${baseY}" fill="currentColor" font-size="9.5" opacity="0.65">0</text>
        ${bars}
        ${spotX != null ? `<line x1="${spotX.toFixed(1)}" y1="${padT}" x2="${spotX.toFixed(1)}" y2="${baseY}" stroke="#2563eb" stroke-width="1.8" stroke-dasharray="4 2"/><text x="${spotX.toFixed(1)}" y="${padT - 4}" text-anchor="middle" fill="#2563eb" font-size="9.5" font-weight="700">Spot</text>` : ""}
      </svg>`;
  }

  function renderIndexTrendsSvg(indexTrends, fiiTrend) {
    const fRows = Array.isArray(fiiTrend) ? fiiTrend : [];
    const iRows = Array.isArray(indexTrends) ? indexTrends : [];
    if (fRows.length < 2 && iRows.length < 2) {
      return '<div class="empty-state-box">Need at least 2 sessions of index / FII OI history to plot trends.</div>';
    }
    const W = 720, H = 155, padL = 44, padR = 44, padT = 16, padB = 24;
    const ptsFor = (arr, getV, minB, maxB) => {
      const span = Math.max(0.1, maxB - minB);
      return arr.map((r, i) => {
        const x = padL + (i / Math.max(1, arr.length - 1)) * (W - padL - padR);
        const y = padT + ((maxB - Number(getV(r) || 0)) / span) * (H - padT - padB);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");
    };
    const fLine = fRows.length >= 2 ? `<polyline fill="none" stroke="#f59e0b" stroke-width="2.2" points="${ptsFor(fRows, (r) => r.fii_long_pct, 0, 100)}"/>` : "";
    const pcrs = iRows.map((r) => Number(r.nifty_pcr || 0)).filter((v) => v > 0);
    const pLine = iRows.length >= 2 && pcrs.length >= 2
      ? `<polyline fill="none" stroke="#2563eb" stroke-width="2" stroke-dasharray="4 2" points="${ptsFor(iRows, (r) => r.nifty_pcr || 1, 0.4, 1.8)}"/>`
      : "";
    const firstD = (iRows[0]?.date || fRows[0]?.date || "");
    const lastD = (iRows[iRows.length - 1]?.date || fRows[fRows.length - 1]?.date || "");
    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="FII Index Futures Long percentage and Nifty PCR trends">
        <line x1="${padL}" y1="${(padT + (H - padT - padB) / 2).toFixed(1)}" x2="${W - padR}" y2="${(padT + (H - padT - padB) / 2).toFixed(1)}" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="3 3"/>
        ${fLine}
        ${pLine}
        <text x="${padL}" y="${H - 6}" fill="currentColor" font-size="10" opacity="0.7">${esc(firstD)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.7">${esc(lastD)} · Amber: FII Idx Long% | Blue dashed: Nifty PCR</text>
      </svg>`;
  }

  function renderOiHistorySvg(oiHist) {
    const rows = Array.isArray(oiHist) ? oiHist : [];
    if (rows.length < 2) {
      return '<div class="empty-state-box">Need at least 2 sessions of OI history to plot trend.</div>';
    }
    const W = 680, H = 160, padL = 56, padR = 54, padT = 14, padB = 24;
    const ois = rows.map((r) => Number(r.fut_oi || 0));
    const pxs = rows.map((r) => Number(r.underlying || 0));
    const minOi = Math.min(...ois), maxOi = Math.max(...ois, minOi + 1);
    const minPx = Math.min(...pxs), maxPx = Math.max(...pxs, minPx + 1);
    const xOf = (i) => padL + (i / Math.max(1, rows.length - 1)) * (W - padL - padR);
    const yOi = (v) => padT + ((maxOi - v) / Math.max(1, maxOi - minOi)) * (H - padT - padB);
    const yPx = (v) => padT + ((maxPx - v) / Math.max(0.01, maxPx - minPx)) * (H - padT - padB);
    const oiPts = ois.map((v, i) => `${xOf(i).toFixed(1)},${yOi(v).toFixed(1)}`).join(" ");
    const pxPts = pxs.map((v, i) => `${xOf(i).toFixed(1)},${yPx(v).toFixed(1)}`).join(" ");
    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Futures OI and underlying price history">
        <polyline fill="none" stroke="#2563eb" stroke-width="2.2" points="${oiPts}"/>
        <polyline fill="none" stroke="#16a34a" stroke-width="1.8" stroke-dasharray="4 3" points="${pxPts}"/>
        <text x="${padL}" y="${H - 6}" fill="currentColor" font-size="10" opacity="0.7">${esc(rows[0].date)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.7">${esc(rows[rows.length - 1].date)} · Blue: Fut OI | Green dashed: Spot</text>
      </svg>`;
  }

  async function openOiStockDrawer(sym, summaryDoc) {
    const drawer = document.getElementById("oiStockDrawer");
    if (!drawer) return;
    uiState.selectedSym = sym;
    drawer.innerHTML = `<div class="card-frame sd-panel-pad"><div class="empty-state-box">Loading ${esc(sym)} OI details...</div></div>`;
    drawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
    try {
      const resp = await fetch(`data/oi/symbols/${encodeURIComponent(sym)}.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const doc = await resp.json();
      const m = doc.metrics || {};
      const expiries = Array.isArray(doc.expiries) && doc.expiries.length ? doc.expiries : (doc.option_chain?.expiry ? [{ expiry: doc.option_chain.expiry, dte: m.dte ?? 0, kind: "monthly" }] : []);
      const chainsByExp = doc.option_chains_by_expiry || (doc.option_chain?.expiry ? { [doc.option_chain.expiry]: doc.option_chain } : {});
      const selectedExp = (uiState.selectedExpiry && chainsByExp[uiState.selectedExpiry]) ? uiState.selectedExpiry : (expiries[0]?.expiry || doc.option_chain?.expiry);
      const oc = (selectedExp && chainsByExp[selectedExp]) || doc.option_chain || {};
      const optSum = m.options || {};
      const strikes = Array.isArray(oc.strikes) ? oc.strikes : [];
      const hist = Array.isArray(doc.oi_history) ? doc.oi_history : [];
      const wallsHist = Array.isArray(doc.oi_walls_history) ? doc.oi_walls_history : [];

      drawer.innerHTML = `
        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;">
          <div class="sd-sub-head" style="margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <div>
              <strong>${esc(sym)} · EOD OI Detail</strong>
              <span class="hint">As of ${esc(doc.asof_date || summaryDoc.asof_date || "-")} · ${esc(doc.state || "FINAL")} · Expiry ${esc(oc.expiry || "-")}</span>
            </div>
            <div class="card-actions">
              ${expiries.length ? `<select id="oiExpirySel" aria-label="Option expiry" style="padding:5px 8px;border:1.5px solid var(--edge);border-radius:8px;">
                ${expiries.map((ex) => `<option value="${esc(ex.expiry)}" ${ex.expiry === selectedExp ? "selected" : ""}>${esc(ex.expiry)} (${ex.dte}d DTE · ${esc(ex.kind)})</option>`).join("")}
              </select>` : ""}
              <button type="button" class="press btn-sm" id="oiOpenChartBtn">Open Price Chart &rarr;</button>
              <button type="button" class="press btn-sm" id="oiCloseDrawerBtn">Close</button>
            </div>
          </div>

          <div class="sd-kpi-grid" style="margin-bottom:12px;">
            <div class="bento-cell"><span class="bento-label">Buildup</span><div style="margin-top:4px;">${buildupBadgeHtml(m.buildup_code)}</div><div class="bento-sub">${fmtSignedPct(m.price_chg_pct)} Price · ${fmtSignedPct(m.fut_oi_chg_pct)} OI</div></div>
            <div class="bento-cell"><span class="bento-label">PCR (OI / Vol)</span><div class="bento-val">${(oc.pcr_oi ?? optSum.pcr_oi) != null ? Number(oc.pcr_oi ?? optSum.pcr_oi).toFixed(2) : "-"}</div><div class="bento-sub">Vol PCR: ${optSum.pcr_vol != null ? optSum.pcr_vol.toFixed(2) : "-"}</div></div>
            <div class="bento-cell"><span class="bento-label">Highest Call / Put OI</span><div class="bento-val" style="font-size:15px;">CE ${optSum.max_call_strike ?? "-"} · PE ${optSum.max_put_strike ?? "-"}</div><div class="bento-sub">Call ${fmtInt(optSum.max_call_oi)} · Put ${fmtInt(optSum.max_put_oi)}</div></div>
            <div class="bento-cell"><span class="bento-label">Max Pain</span><div class="bento-val">${(oc.max_pain ?? optSum.max_pain) ?? "-"}</div><div class="bento-sub">Spot &#8377;${fmtNum(m.underlying_price)} · Lot ${fmtInt(m.lot_size)}</div></div>
            <div class="bento-cell"><span class="bento-label">ATM IV (Model Est.)</span><div class="bento-val">${m.atm_iv_pct != null ? `${Number(m.atm_iv_pct).toFixed(1)}%` : "n/a"}</div><div class="bento-sub">Rank: ${m.iv_rank != null ? `${Number(m.iv_rank).toFixed(0)} (${m.iv_sample_size}d)` : `n/a (${m.iv_sample_size || 0}/10d)`} · %tile: ${m.iv_pct != null ? `${Number(m.iv_pct).toFixed(0)}%` : "n/a"}</div></div>
          </div>

          <div class="sd-j-2col" style="margin-bottom:12px;">
            <div>
              <strong style="font-size:12px;">Call vs Put OI Profile by Strike (Red: CE · Green: PE · Blue: Spot · Gold: Max Pain)</strong>
              <div style="margin-top:6px;">${renderStrikeOiProfileSvg(strikes, m.underlying_price, oc.max_pain ?? optSum.max_pain)}</div>
            </div>
            <div>
              <strong style="font-size:12px;">Futures OI vs Spot History (${hist.length} sessions)</strong>
              <div style="margin-top:6px;">${renderOiHistorySvg(hist)}</div>
            </div>
          </div>

          <div class="table-scroll" style="margin-bottom:8px;">
            <table class="data-table">
              <thead><tr><th>CE Activity</th><th class="r">CE OI</th><th class="r">CE Chg</th><th class="r">CE Close</th><th class="r" title="Model estimate (Black-Scholes-Merton)">CE IV / &Delta;</th><th class="r">Strike</th><th class="r" title="Model estimate (Black-Scholes-Merton)">PE IV / &Delta;</th><th class="r">PE Close</th><th class="r">PE Chg</th><th class="r">PE OI</th><th>PE Activity</th></tr></thead>
              <tbody>
                ${strikes.length ? strikes.map((s) => {
                  const ceTip = s.ce_iv != null ? `Model Est. | Theta: ${s.ce_theta ?? "n/a"}/d · Vega: ${s.vega ?? "n/a"} · Gamma: ${s.gamma ?? "n/a"}` : "Model estimate n/a (expiry day, deep ITM/OTM, or zero activity)";
                  const peTip = s.pe_iv != null ? `Model Est. | Theta: ${s.pe_theta ?? "n/a"}/d · Vega: ${s.vega ?? "n/a"} · Gamma: ${s.gamma ?? "n/a"}` : "Model estimate n/a (expiry day, deep ITM/OTM, or zero activity)";
                  const ceIvTxt = s.ce_iv != null ? `${Number(s.ce_iv).toFixed(1)}% / ${s.ce_delta != null ? Number(s.ce_delta).toFixed(2) : "n/a"}` : "n/a";
                  const peIvTxt = s.pe_iv != null ? `${Number(s.pe_iv).toFixed(1)}% / ${s.pe_delta != null ? Number(s.pe_delta).toFixed(2) : "n/a"}` : "n/a";
                  return `
                  <tr>
                    <td>${strikeActBadgeHtml(s.ce_act)}</td>
                    <td class="r num">${fmtInt(s.ce_oi)}</td>
                    <td class="r num ${s.ce_chg_oi >= 0 ? "pos" : "neg"}">${s.ce_chg_oi >= 0 ? "+" : ""}${fmtInt(s.ce_chg_oi)}</td>
                    <td class="r num">${fmtNum(s.ce_close)}</td>
                    <td class="r num hint" title="${esc(ceTip)}">${ceIvTxt}</td>
                    <td class="r num"><strong>${s.strike}</strong></td>
                    <td class="r num hint" title="${esc(peTip)}">${peIvTxt}</td>
                    <td class="r num">${fmtNum(s.pe_close)}</td>
                    <td class="r num ${s.pe_chg_oi >= 0 ? "pos" : "neg"}">${s.pe_chg_oi >= 0 ? "+" : ""}${fmtInt(s.pe_chg_oi)}</td>
                    <td class="r num">${fmtInt(s.pe_oi)}</td>
                    <td>${strikeActBadgeHtml(s.pe_act)}</td>
                  </tr>`;
                }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No strike-level option chain stored.</div></td></tr>`}
              </tbody>
            </table>
          </div>
          <p class="hint" style="font-size:11px;margin:0 0 12px 0;">
            <strong>Model Estimates &amp; Assumptions:</strong> IV &amp; Greeks are theoretical Black-76 estimates using near-month futures settlement as forward (falls back to Black-Scholes-Merton spot if unavailable) and EOD option settlement prices (configured r = 6.00% p.a., Actual/365). Shows <code>n/a</code> on expiry day, deep ITM/OTM (|ln(F/K)| &gt; 0.35), zero activity, or below-intrinsic quotes. Educational only.
          </p>

          ${wallsHist.length ? `
            <details class="card-frame sd-panel-pad">
              <summary style="cursor:pointer;font-weight:700;">OI Walls Over Time (Top 3 Call &amp; Put Strikes · ${wallsHist.length} ${wallsHist.length === 1 ? "session" : "sessions"}${wallsHist.length < 3 ? " · building history" : ""})</summary>
              <div class="table-scroll" style="margin-top:8px;">
                <table class="data-table">
                  <caption class="sr-only">Historical top 3 Call resistance and Put support OI strikes</caption>
                  <thead><tr><th scope="col">Date</th><th scope="col">Top 3 Call OI Strikes (&ge; Spot)</th><th scope="col">Top 3 Put OI Strikes (&le; Spot)</th></tr></thead>
                  <tbody>
                    ${wallsHist.slice().reverse().map((w) => `
                      <tr>
                        <td><strong>${esc(w.date)}</strong></td>
                        <td class="num">${(w.top_calls || []).map((x) => `${x.strike} (${fmtInt(x.oi)})`).join(" · ") || "-"}</td>
                        <td class="num">${(w.top_puts || []).map((x) => `${x.strike} (${fmtInt(x.oi)})`).join(" · ") || "-"}</td>
                      </tr>`).join("")}
                  </tbody>
                </table>
              </div>
            </details>` : ""}
        </div>
      `;
      drawer.querySelector("#oiExpirySel")?.addEventListener("change", (e) => {
        uiState.selectedExpiry = e.target.value;
        openOiStockDrawer(sym, summaryDoc);
      });
      drawer.querySelector("#oiCloseDrawerBtn")?.addEventListener("click", () => { uiState.selectedSym = null; uiState.selectedExpiry = null; drawer.innerHTML = ""; });
      drawer.querySelector("#oiOpenChartBtn")?.addEventListener("click", () => app()?.selectSymbol?.(sym, "1d", true));
    } catch (err) {
      drawer.innerHTML = `<div class="card-frame sd-panel-pad"><div class="empty-state-box">Could not load ${esc(sym)} OI details (${esc(err.message)}).</div></div>`;
    }
  }

  async function renderOiView(host) {
    if (!host) return;
    const publicEnabled = window.TIGHTCOIL_CONFIG ? window.TIGHTCOIL_CONFIG.PUBLIC_OI_ENABLED !== false : true;
    if (!publicEnabled) {
      host.innerHTML = `
        <section class="sec-block">
          <div class="card-frame sd-panel-pad">
            <h2>F&amp;O Open Interest Analysis</h2>
            <p class="hint">NSE-derived Open Interest data is currently disabled (<code>PUBLIC_OI_ENABLED: false</code>).</p>
          </div>
        </section>`;
      return;
    }

    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading NSE EOD F&amp;O Open Interest Analysis...</div></div>`;
    }

    let summaryDoc = null;
    let leadersDoc = null;
    let healthDoc = null;
    let rsDoc = null;
    let secLeadersDoc = null;
    try {
      const [rSum, rLed, rHlth, rRs, rSecLd] = await Promise.all([
        fetch(`data/oi/summary.json?t=${Date.now()}`, { cache: "no-store" }),
        fetch(`data/oi/leaders.json?t=${Date.now()}`, { cache: "no-store" }).catch(() => null),
        fetch(`data/oi/health.json?t=${Date.now()}`, { cache: "no-store" }).catch(() => null),
        fetch(`data/sector/rs.json?t=${Date.now()}`, { cache: "no-store" }).catch(() => null),
        fetch(`data/sector/leaders.json?t=${Date.now()}`, { cache: "no-store" }).catch(() => null),
      ]);
      if (!rSum.ok) throw new Error(`HTTP ${rSum.status}`);
      const ctype = String(rSum.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("text/html")) {
        throw new Error("EOD OI data is not published yet (awaiting first Update Sector Data run).");
      }
      const rawTxt = await rSum.text();
      if (rawTxt.trimStart().startsWith("<")) {
        throw new Error("EOD OI data is not published yet (awaiting first Update Sector Data run).");
      }
      summaryDoc = JSON.parse(rawTxt);
      leadersDoc = rLed && rLed.ok ? await rLed.json().catch(() => null) : null;
      healthDoc = rHlth && rHlth.ok ? await rHlth.json().catch(() => null) : null;
      rsDoc = rRs && rRs.ok ? await rRs.json().catch(() => null) : null;
      secLeadersDoc = rSecLd && rSecLd.ok ? await rSecLd.json().catch(() => null) : null;
    } catch (err) {
      renderErrorCard(host, "Couldn't load EOD F&O Open Interest data", err.message, () => renderOiView(host));
      return;
    }

    if (!Array.isArray(summaryDoc.rows)) {
      host.innerHTML = `
        <section class="sec-block">
          <div class="card-frame sd-panel-pad">
            <h2>F&amp;O Open Interest Analysis</h2>
            <p class="hint">EOD F&amp;O Open Interest data has not been published yet. Run the evening <strong>Update Sector Data</strong> workflow to populate <code>data/oi/</code>.</p>
          </div>
        </section>`;
      return;
    }

    const rsStocks = (rsDoc && rsDoc.stocks) || {};
    const topSecNames = new Set(
      ((secLeadersDoc && secLeadersDoc.groups && secLeadersDoc.groups.industries) || [])
        .filter((g) => g.all_green || Number(g.rs_avg || 0) >= 60)
        .map((g) => String(g.name || ""))
    );

    const allRows = (summaryDoc.rows || []).map((r) => {
      const rsRow = rsStocks[r.symbol] || {};
      const cVal = Number(r.contract_value || (Number(r.underlying_price || 0) * Number(r.lot_size || 0)));
      return {
        ...r,
        contract_value: cVal,
        rs: rsRow.rs != null ? Number(rsRow.rs) : null,
        pct_from_52w_high: rsRow.pct_from_52w_high != null ? Number(rsRow.pct_from_52w_high) : null,
        is_top_sector: topSecNames.has(String(r.sector || "")),
      };
    });
    const sectors = ["ALL", ...Array.from(new Set(allRows.map((r) => r.sector || "Other"))).sort()];
    const q = uiState.search.trim().toUpperCase();
    const minValRs = Number(uiState.minContractLakhs || 0) * 100000;
    const filtered = allRows.filter((r) => {
      if (uiState.liquidOnly && !r.liquid) return false;
      if (minValRs > 0 && Number(r.contract_value || 0) < minValRs) return false;
      if (uiState.buildupFilter !== "ALL" && r.buildup_code !== uiState.buildupFilter) return false;
      if (uiState.sectorFilter !== "ALL" && (r.sector || "Other") !== uiState.sectorFilter) return false;
      if (uiState.preset === "long_52w_rs" && !(r.buildup_code === "long_buildup" && r.pct_from_52w_high != null && r.pct_from_52w_high >= -10 && r.rs != null && r.rs >= 70)) return false;
      if (uiState.preset === "cover_top_sec" && !(r.buildup_code === "short_covering" && r.is_top_sector)) return false;
      if (uiState.preset === "short_weak_rs" && !(r.buildup_code === "short_buildup" && r.rs != null && r.rs <= 40)) return false;
      if (q && !String(r.symbol || "").toUpperCase().includes(q)) return false;
      return true;
    });

    // Sector OI breadth aggregation
    const secAggMap = new Map();
    allRows.forEach((r) => {
      const sName = r.sector || "Other";
      if (!secAggMap.has(sName)) {
        secAggMap.set(sName, { sector: sName, count: 0, long_buildup: 0, short_buildup: 0, short_covering: 0, long_unwinding: 0, net_chg_oi: 0 });
      }
      const b = secAggMap.get(sName);
      b.count += 1;
      if (Object.prototype.hasOwnProperty.call(b, r.buildup_code)) b[r.buildup_code] += 1;
      b.net_chg_oi += Number(r.fut_chg_oi || 0);
    });
    const sectorOiRows = Array.from(secAggMap.values()).sort((a, b) => (b.long_buildup - b.short_buildup) - (a.long_buildup - a.short_buildup));

    filtered.sort((a, b) => {
      const av = a[uiState.sortKey];
      const bv = b[uiState.sortKey];
      if (typeof av === "string" || typeof bv === "string") {
        return uiState.sortAsc ? String(av || "").localeCompare(String(bv || "")) : String(bv || "").localeCompare(String(av || ""));
      }
      const na = Number(av ?? -1e15);
      const nb = Number(bv ?? -1e15);
      return uiState.sortAsc ? na - nb : nb - na;
    });

    const cnts = summaryDoc.counts_by_buildup || {};
    const idxs = summaryDoc.indices || {};
    const partDod = summaryDoc.participant_dod || {};
    const banSyms = summaryDoc.ban_symbols || [];
    const nearBanSyms = summaryDoc.near_ban_symbols || [];
    const oiGainers = (leadersDoc && leadersDoc.oi_gainers) || [];
    const oiLosers = (leadersDoc && leadersDoc.oi_losers) || [];
    const rolloverRows = (leadersDoc && leadersDoc.rollover_leaders) || [];
    const isStale = String(summaryDoc.state || "").toUpperCase() === "STALE";
    const defs = summaryDoc.definitions || {};

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">${esc(summaryDoc.source || "NSE Archives (UDiFF EOD)")} &middot; AS OF ${esc(summaryDoc.asof_date || "-")} &middot; <span class="idx-chip ${isStale ? "bg-coral" : "bg-mint"}">${esc(summaryDoc.state || "FINAL")}</span></div>
            <h2 class="sec-title">F&amp;O Open Interest (OI) Analysis</h2>
            <p class="hint">End-of-day futures buildup, rollover, basis, options PCR &amp; Max Pain (${allRows.length} underlyings · ${healthDoc ? `${healthDoc.history_days}d history` : ""}). Educational only; not investment advice or SEBI-registered.</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="oiCopyTvBtn">Copy for TradingView (${filtered.length})</button>
            ${isOiCsvAllowed() ? `<button type="button" class="press btn-sm" id="oiCsvBtn">Download Derived CSV</button>` : `<span class="hint" style="font-size:11px;" title="CSV export is owner-only until NSE redistribution permission is confirmed">CSV: Owner-only</span>`}
          </div>
        </div>

        <details class="card-frame sd-panel-pad" style="margin-bottom:14px;">
          <summary style="cursor:pointer;font-weight:700;">How this is calculated (Formulas &amp; Educational Glossary)</summary>
          <div style="margin-top:8px;font-size:13px;line-height:1.5;">
            <p><strong>Buildup:</strong> ${esc(defs.buildup || "")}</p>
            <p><strong>Rollover:</strong> ${esc(defs.rollover || "")}</p>
            <p><strong>Futures Basis:</strong> ${esc(defs.basis || "")}</p>
            <p><strong>PCR &amp; Max Pain:</strong> ${esc(defs.pcr || "")} ${esc(defs.max_pain || "")}</p>
            <p><strong>Strike Activity:</strong> ${esc(defs.strike_activity || "")}</p>
            <p><strong>Unusual Activity &amp; Streaks:</strong> ${esc(defs.unusual_activity || "")}</p>
            <p><strong>IV &amp; Greeks (Model Estimates):</strong> ${esc(defs.iv_greeks || "")}</p>
            <hr style="margin:8px 0;opacity:0.2;"/>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px;">
              ${OI_GLOSSARY.map(([t, d]) => `<div><strong>${esc(t)}:</strong> <span class="hint">${esc(d)}</span></div>`).join("")}
            </div>
            <p style="margin-top:8px;"><a href="?view=learn" id="oiLearnLink">Open Learning Library &rarr;</a></p>
          </div>
        </details>

        ${(() => {
          const wlSet = loadWatchlistSet();
          const wlRows = allRows.filter((r) => wlSet.has(String(r.symbol || "").toUpperCase()));
          if (!wlRows.length) return "";
          return `
            <details open class="card-frame sd-panel-pad" style="margin-bottom:14px;">
              <summary style="cursor:pointer;font-weight:800;">My Watchlist OI Summary (${wlRows.length})</summary>
              <div class="table-scroll" style="margin-top:8px;">
                <table class="data-table">
                  <thead><tr><th>Symbol</th><th>Buildup</th><th class="r">Price%</th><th class="r">OI%</th><th class="r">PCR</th><th class="r">Max Pain</th></tr></thead>
                  <tbody>
                    ${wlRows.map((r) => `<tr class="row-clickable" data-oi-sym="${esc(r.symbol)}"><td><strong>${esc(r.symbol)}</strong></td><td>${buildupBadgeHtml(r.buildup_code)}</td><td class="r num ${(r.price_chg_pct || 0) >= 0 ? "pos" : "neg"}">${fmtSignedPct(r.price_chg_pct)}</td><td class="r num ${(r.fut_oi_chg_pct || 0) >= 0 ? "pos" : "neg"}">${fmtSignedPct(r.fut_oi_chg_pct)}</td><td class="r num">${r.options?.pcr_oi != null ? Number(r.options.pcr_oi).toFixed(2) : "-"}</td><td class="r num">${r.options?.max_pain ?? "-"}</td></tr>`).join("")}
                  </tbody>
                </table>
              </div>
            </details>`;
        })()}

        <div id="oiStockDrawer"></div>

        <details open class="card-frame sd-panel-pad" style="margin-bottom:14px;">
          <summary style="cursor:pointer;font-weight:800;">Index Context &amp; Participant F&amp;O Positioning (${esc(summaryDoc.asof_date || "-")})</summary>
          <div class="sd-kpi-grid" style="margin-top:10px;">
            ${["Nifty 50", "Nifty Bank", "India VIX"].map((k) => {
              const idx = idxs[k];
              if (!idx) return "";
              const pc = Number(idx.pct_chg || 0);
              return `<div class="bento-cell"><span class="bento-label">${esc(k)}</span><div class="bento-val">${fmtNum(idx.close)}</div><div class="bento-sub ${pc >= 0 ? "pos" : "neg"}">${fmtSignedPct(pc)}</div></div>`;
            }).join("")}
            <div class="bento-cell"><span class="bento-label">Buildup Breadth</span><div class="bento-sub">Long ${cnts.long_buildup || 0} · Short ${cnts.short_buildup || 0} · Cover ${cnts.short_covering || 0} · Unwind ${cnts.long_unwinding || 0} · No Signal ${cnts.no_signal || 0}</div></div>
          </div>
          ${Object.keys(partDod).length ? `
            <div class="table-scroll" style="margin-top:10px;">
              <table class="data-table">
                <caption class="sr-only">Participant-wise F&amp;O positioning in contracts</caption>
                <thead><tr><th scope="col">Participant</th><th scope="col" class="r" title="Net Index Futures contracts (Long minus Short)">Idx Fut Net (Contracts)</th><th scope="col" class="r" title="Day-over-day change in net Index Futures contracts">DoD Chg</th><th scope="col" class="r" title="Index Futures Long share: Long / (Long + Short) * 100">Idx Long%</th><th scope="col" class="r" title="Net Stock Futures contracts">Stk Fut Net</th><th scope="col" class="r" title="Net Index Call Option contracts">Call Net</th><th scope="col" class="r" title="Net Index Put Option contracts">Put Net</th></tr></thead>
                <tbody>
                  ${["FII", "DII", "CLIENT", "PRO"].map((ct) => {
                    const p = partDod[ct];
                    if (!p) return "";
                    return `<tr><td><strong>${ct}</strong></td><td class="r num">${fmtInt(p.fut_idx_net)}</td><td class="r num ${(p.fut_idx_net_chg || 0) >= 0 ? "pos" : "neg"}">${p.fut_idx_net_chg != null ? fmtInt(p.fut_idx_net_chg) : "-"}</td><td class="r num">${Number(p.fut_idx_long_pct || 0).toFixed(1)}%</td><td class="r num">${fmtInt(p.fut_stk_net)}</td><td class="r num">${fmtInt(p.opt_call_net)}</td><td class="r num">${fmtInt(p.opt_put_net)}</td></tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>` : ""}
        </details>

        <details open class="card-frame sd-panel-pad" style="margin-bottom:14px;">
          <summary style="cursor:pointer;font-weight:800;">Futures OI Buildup Screener (${filtered.length})</summary>
          <div class="tc-controls-row" style="margin-top:10px;gap:8px;flex-wrap:wrap;">
            <input type="search" id="oiSearchInp" value="${esc(uiState.search)}" placeholder="Search symbol..." style="padding:6px 10px;border:1.5px solid var(--edge);border-radius:8px;" />
            <div class="seg-group">
              ${[["ALL", "All"], ["long_buildup", "Long Buildup"], ["short_buildup", "Short Buildup"], ["short_covering", "Short Covering"], ["long_unwinding", "Long Unwinding"]].map(([k, l]) => `<button type="button" class="press seg-btn ${uiState.buildupFilter === k ? "active" : ""}" data-oi-b="${k}">${l}</button>`).join("")}
            </div>
            <select id="oiSectorSel" style="padding:6px 8px;border:1.5px solid var(--edge);border-radius:8px;">
              ${sectors.map((s) => `<option value="${esc(s)}" ${uiState.sectorFilter === s ? "selected" : ""}>Sector: ${esc(s)}</option>`).join("")}
            </select>
            <select id="oiMinValSel" aria-label="Minimum contract value" style="padding:6px 8px;border:1.5px solid var(--edge);border-radius:8px;">
              ${[[0, "Contract Val: All"], [5, "Val ≥ ₹5L"], [7.5, "Val ≥ ₹7.5L"], [10, "Val ≥ ₹10L"]].map(([v, l]) => `<option value="${v}" ${Number(uiState.minContractLakhs) === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;"><input type="checkbox" id="oiLiquidChk" ${uiState.liquidOnly ? "checked" : ""}/> Liquid only</label>
          </div>
          <div class="seg-group" style="margin-top:8px;flex-wrap:wrap;">
            ${Object.entries(OI_PRESETS).map(([pk, po]) => `<button type="button" class="press seg-btn ${uiState.preset === pk ? "active" : ""}" data-oi-preset="${pk}" title="${esc(po.desc)}">${esc(po.label)}</button>`).join("")}
          </div>
          ${(() => {
            const parts = [];
            if (uiState.search && uiState.search.trim()) parts.push(`search: ${uiState.search.trim()}`);
            if (uiState.buildupFilter !== "ALL") parts.push(`buildup: ${uiState.buildupFilter}`);
            if (uiState.sectorFilter !== "ALL") parts.push(`sector: ${uiState.sectorFilter}`);
            if (Number(uiState.minContractLakhs) > 0) parts.push(`val >= ₹${uiState.minContractLakhs}L`);
            if (uiState.preset !== "ALL") parts.push(`preset: ${OI_PRESETS[uiState.preset]?.label || uiState.preset}`);
            if (!parts.length) return "";
            return `<div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="idx-chip bg-yellow">${filtered.length} of ${allRows.length} shown (${esc(parts.join(" · "))})</span>
              <button type="button" class="press btn-sm" id="oiClearFiltersBtn">Clear</button>
            </div>`;
          })()}

          <div class="table-scroll" style="margin-top:10px;">
            <table class="data-table">
              <caption class="sr-only">F&amp;O Futures OI buildup screener</caption>
              <thead>
                <tr>
                  <th scope="col" class="sortable" data-oi-sort="symbol">Symbol</th>
                  <th scope="col">Buildup</th>
                  <th scope="col" class="r sortable" data-oi-sort="price_chg_pct">Price%</th>
                  <th scope="col" class="r sortable" data-oi-sort="fut_oi_chg_pct">OI%</th>
                  <th scope="col" class="r sortable" data-oi-sort="fut_oi">Fut OI</th>
                  <th scope="col" class="r">Lot</th>
                  <th scope="col" class="r sortable" data-oi-sort="contract_value">Value</th>
                  <th scope="col" class="r sortable" data-oi-sort="basis_pct">Basis%</th>
                  <th scope="col" class="r">PCR</th>
                  <th scope="col" class="r" title="Nearest ATM Implied Volatility &amp; 60D IV Rank (Model estimate)">ATM IV</th>
                  <th scope="col" class="r">Max Pain</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.length ? filtered.slice(0, 120).map((r) => `
                  <tr class="row-clickable" data-oi-sym="${esc(r.symbol)}" tabindex="0">
                    <td><strong>${esc(r.symbol)}</strong><div class="hint" style="font-size:10px;">${esc(r.sector || "")}${r.rs != null ? ` · RS ${Math.round(r.rs)}` : ""}</div></td>
                    <td>${buildupBadgeHtml(r.buildup_code)}</td>
                    <td class="r num ${(r.price_chg_pct || 0) >= 0 ? "pos" : "neg"}">${fmtSignedPct(r.price_chg_pct)}</td>
                    <td class="r num ${(r.fut_oi_chg_pct || 0) >= 0 ? "pos" : "neg"}">${fmtSignedPct(r.fut_oi_chg_pct)}</td>
                    <td class="r num">${fmtInt(r.fut_oi)}</td>
                    <td class="r num">${fmtInt(r.lot_size)}</td>
                    <td class="r num">&#8377;${(Number(r.contract_value || 0) / 100000).toFixed(1)}L</td>
                    <td class="r num">${fmtSignedPct(r.basis_pct)}</td>
                    <td class="r num">${r.options?.pcr_oi != null ? Number(r.options.pcr_oi).toFixed(2) : "-"}</td>
                    <td class="r num">${r.atm_iv_pct != null ? `${Number(r.atm_iv_pct).toFixed(1)}%` : "n/a"}${r.iv_rank != null ? `<div class="hint" style="font-size:10px;">IVR ${Number(r.iv_rank).toFixed(0)}</div>` : ""}</td>
                    <td class="r num">${r.options?.max_pain ?? "-"}</td>
                  </tr>`).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No F&amp;O stocks match your filter.</div></td></tr>`}
              </tbody>
            </table>
          </div>
        </details>

        <div class="sd-j-2col" style="margin-bottom:14px;">
          <details open class="card-frame sd-panel-pad">
            <summary style="cursor:pointer;font-weight:800;">Stock OI Change Leaders (Top Gainers &amp; Losers)</summary>
            <p class="hint" style="margin-top:6px;">Liquid F&amp;O stocks only (indices excluded; see Index Context above).</p>
            <div class="table-scroll" style="margin-top:8px;">
              <table class="data-table">
                <caption class="sr-only">Top liquid stock OI gainers and losers</caption>
                <thead><tr><th scope="col">Gainer</th><th scope="col" class="r">OI Chg (Abs / %)</th><th scope="col">Loser</th><th scope="col" class="r">OI Chg (Abs / %)</th></tr></thead>
                <tbody>
                  ${Array.from({ length: Math.min(10, Math.max(oiGainers.length, oiLosers.length)) }).map((_, i) => {
                    const g = oiGainers[i], l = oiLosers[i];
                    return `<tr>
                      <td>${g ? `<button type="button" class="sd-ind-inline-btn" data-oi-sym="${esc(g.symbol)}">${esc(g.symbol)}</button>` : "-"}</td>
                      <td class="r num pos">${g ? `${g.fut_chg_oi >= 0 ? "+" : ""}${fmtInt(g.fut_chg_oi)} (${fmtSignedPct(g.fut_oi_chg_pct)})` : "-"}</td>
                      <td>${l ? `<button type="button" class="sd-ind-inline-btn" data-oi-sym="${esc(l.symbol)}">${esc(l.symbol)}</button>` : "-"}</td>
                      <td class="r num neg">${l ? `${l.fut_chg_oi >= 0 ? "+" : ""}${fmtInt(l.fut_chg_oi)} (${fmtSignedPct(l.fut_oi_chg_pct)})` : "-"}</td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>
          </details>

          <details open class="card-frame sd-panel-pad">
            <summary style="cursor:pointer;font-weight:800;">Rollover &amp; Ban / MWPL Watch</summary>
            <p class="hint" style="margin-top:6px;">
              <strong>In Ban (${banSyms.length}):</strong> ${banSyms.length ? banSyms.map((s) => `<span class="idx-chip bg-coral">${esc(s)}</span>`).join(" ") : "None"}
            </p>
            ${(() => {
              const mwplRows = allRows.filter((r) => r.mwpl_pct != null && Number(r.mwpl_pct) >= 80).sort((a, b) => Number(b.mwpl_pct) - Number(a.mwpl_pct));
              if (!mwplRows.length) return `<p class="hint"><strong>Near Ban (&ge;80% MWPL):</strong> None</p>`;
              return `<div class="table-scroll" style="margin:6px 0 10px 0;">
                <table class="data-table">
                  <caption class="sr-only">Stocks near or in F&amp;O ban sorted by MWPL percent</caption>
                  <thead><tr><th scope="col">Near / In Ban</th><th scope="col" class="r">MWPL%</th><th scope="col">Status</th></tr></thead>
                  <tbody>
                    ${mwplRows.slice(0, 10).map((r) => `<tr class="row-clickable" data-oi-sym="${esc(r.symbol)}"><td><strong>${esc(r.symbol)}</strong></td><td class="r num">${Number(r.mwpl_pct).toFixed(1)}%</td><td>${r.in_ban ? '<span class="idx-chip bg-coral">In Ban</span>' : '<span class="idx-chip bg-yellow">Near Ban</span>'}</td></tr>`).join("")}
                  </tbody>
                </table>
              </div>`;
            })()}
            <div class="table-scroll" style="margin-top:8px;">
              <table class="data-table">
                <caption class="sr-only">Futures rollover and annualized carry leaders</caption>
                <thead><tr><th scope="col">Symbol</th><th scope="col" class="r">Rollover%</th><th scope="col" class="r">Basis%</th><th scope="col" class="r" title="Annualized Carry = Basis% * 365 / DTE (hidden as n/a when DTE &lt; 5 days)">Ann. Carry%</th></tr></thead>
                <tbody>
                  ${rolloverRows.slice(0, 10).map((r) => `
                    <tr class="row-clickable" data-oi-sym="${esc(r.symbol)}">
                      <td><strong>${esc(r.symbol)}</strong></td>
                      <td class="r num">${r.rollover_pct != null ? `${r.rollover_pct.toFixed(1)}%` : "-"}</td>
                      <td class="r num">${fmtSignedPct(r.basis_pct)}</td>
                      <td class="r num" ${r.annualized_carry_pct == null && r.dte != null && r.dte < 5 ? `title="Hidden when DTE &lt; 5 days (DTE=${r.dte}) to avoid near-expiry distortion"` : ""}>${r.annualized_carry_pct != null ? fmtSignedPct(r.annualized_carry_pct) : "n/a"}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>
          </details>
        </div>

        <details open class="card-frame sd-panel-pad" style="margin-bottom:14px;">
          <summary style="cursor:pointer;font-weight:800;">Unusual OI Activity &amp; Buildup Streaks</summary>
          <p class="hint" style="margin-top:6px;">20D OI Spike compares today vs. prior 20 sessions excluding today (&ge;5 sessions required); 60D Percentile requires &ge;20 sessions; otherwise shows <code>n/a</code>.</p>
          <div class="table-scroll" style="margin-top:8px;">
            <table class="data-table">
              <caption class="sr-only">Unusual OI spike ratios, percentiles, and buildup streaks</caption>
              <thead><tr><th scope="col">Symbol</th><th scope="col">Buildup</th><th scope="col" class="r">20D OI Spike</th><th scope="col" class="r">60D Pct</th><th scope="col">Streak</th><th scope="col" class="r">Sample</th></tr></thead>
              <tbody>
                ${allRows.filter((r) => !uiState.liquidOnly || r.liquid).slice(0, 40).map((r) => {
                  const ua = r.unusual || {};
                  return `<tr class="row-clickable" data-oi-sym="${esc(r.symbol)}">
                    <td><strong>${esc(r.symbol)}</strong></td>
                    <td>${buildupBadgeHtml(r.buildup_code)}</td>
                    <td class="r num">${ua.oi_20d_ratio != null ? `${Number(ua.oi_20d_ratio).toFixed(2)}x` : "n/a"}</td>
                    <td class="r num">${ua.oi_60d_pct != null ? `${Number(ua.oi_60d_pct).toFixed(0)}%` : "n/a"}</td>
                    <td>${ua.streak_days >= 2 ? `<span class="idx-chip">${ua.streak_days}d ${esc(ua.streak_label || "")}</span>` : "-"}</td>
                    <td class="r num">${ua.sample_size != null ? `${ua.sample_size}d` : "-"}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        </details>

        <div class="sd-j-2col" style="margin-bottom:14px;">
          <details open class="card-frame sd-panel-pad">
            <summary style="cursor:pointer;font-weight:800;">Sector OI Breadth (${uiState.sectorViewMode === "heatmap" ? "Heatmap" : "Table"})</summary>
            <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="hint">Counts of F&amp;O buildup classes per sector</span>
              <button type="button" class="press btn-sm" id="oiSecModeBtn">${uiState.sectorViewMode === "heatmap" ? "Switch to Table" : "Switch to Heatmap"}</button>
            </div>
            ${uiState.sectorViewMode === "heatmap" ? `
              <div class="sd-kpi-grid" style="margin-top:8px;">
                ${sectorOiRows.slice(0, 8).map((b) => {
                  const netL = b.long_buildup - b.short_buildup;
                  const bg = netL > 0 ? "rgba(34,197,94,0.16)" : netL < 0 ? "rgba(239,68,68,0.16)" : "rgba(245,158,11,0.14)";
                  return `<div class="bento-cell" style="background:${bg};">
                    <span class="bento-label">${esc(b.sector)}</span>
                    <div class="bento-sub">Long ${b.long_buildup} · Short ${b.short_buildup} · Cover ${b.short_covering}</div>
                    <div class="bento-sub">Net OI Chg: ${fmtInt(b.net_chg_oi)}</div>
                  </div>`;
                }).join("")}
              </div>
            ` : `
              <div class="table-scroll" style="margin-top:8px;">
                <table class="data-table">
                  <thead><tr><th>Sector</th><th class="r">Long</th><th class="r">Short</th><th class="r">Cover</th><th class="r">Unwind</th><th class="r">Net OI Chg</th></tr></thead>
                  <tbody>
                    ${sectorOiRows.map((b) => `<tr><td><strong>${esc(b.sector)}</strong></td><td class="r num pos">${b.long_buildup}</td><td class="r num neg">${b.short_buildup}</td><td class="r num">${b.short_covering}</td><td class="r num">${b.long_unwinding}</td><td class="r num">${fmtInt(b.net_chg_oi)}</td></tr>`).join("")}
                  </tbody>
                </table>
              </div>
            `}
          </details>

          <details open class="card-frame sd-panel-pad">
            <summary style="cursor:pointer;font-weight:800;">Index PCR &amp; FII Long% Trends</summary>
            <div style="margin-top:8px;">${renderIndexTrendsSvg(summaryDoc.index_trends, summaryDoc.fii_ratio_trend)}</div>
          </details>
        </div>
      </section>
    `;

    host.querySelector("#oiSearchInp")?.addEventListener("input", (e) => {
      uiState.search = e.target.value || "";
      renderOiView(host);
    });
    host.querySelectorAll("[data-oi-b]").forEach((b) => b.addEventListener("click", () => {
      uiState.buildupFilter = b.getAttribute("data-oi-b") || "ALL";
      renderOiView(host);
    }));
    host.querySelector("#oiSectorSel")?.addEventListener("change", (e) => {
      uiState.sectorFilter = e.target.value || "ALL";
      renderOiView(host);
    });
    host.querySelector("#oiMinValSel")?.addEventListener("change", (e) => {
      uiState.minContractLakhs = Number(e.target.value || 0);
      renderOiView(host);
    });
    host.querySelectorAll("[data-oi-preset]").forEach((b) => b.addEventListener("click", () => {
      uiState.preset = b.getAttribute("data-oi-preset") || "ALL";
      renderOiView(host);
    }));
    host.querySelector("#oiSecModeBtn")?.addEventListener("click", () => {
      uiState.sectorViewMode = uiState.sectorViewMode === "heatmap" ? "table" : "heatmap";
      renderOiView(host);
    });
    host.querySelector("#oiLiquidChk")?.addEventListener("change", (e) => {
      uiState.liquidOnly = Boolean(e.target.checked);
      renderOiView(host);
    });
    host.querySelector("#oiClearFiltersBtn")?.addEventListener("click", () => {
      uiState.search = "";
      uiState.buildupFilter = "ALL";
      uiState.sectorFilter = "ALL";
      uiState.minContractLakhs = 0;
      uiState.preset = "ALL";
      renderOiView(host);
    });
    host.querySelectorAll("[data-oi-sort]").forEach((th) => th.addEventListener("click", () => {
      const k = th.getAttribute("data-oi-sort");
      if (uiState.sortKey === k) uiState.sortAsc = !uiState.sortAsc;
      else { uiState.sortKey = k; uiState.sortAsc = k === "symbol"; }
      renderOiView(host);
    }));
    host.querySelectorAll("[data-oi-sym]").forEach((el) => el.addEventListener("click", () => {
      const sym = el.getAttribute("data-oi-sym");
      if (sym) openOiStockDrawer(sym, summaryDoc);
    }));
    host.querySelector("#oiCopyTvBtn")?.addEventListener("click", () => {
      const txt = filtered.map((r) => `NSE:${r.symbol}`).join(",");
      navigator.clipboard?.writeText(txt).then(() => app()?.announce?.(`Copied ${filtered.length} OI symbols for TradingView`)).catch(() => {});
    });
    host.querySelector("#oiCsvBtn")?.addEventListener("click", () => {
      const lines = [
        `# Source: ${summaryDoc.source || "NSE Archives (UDiFF EOD)"} | As-Of: ${summaryDoc.asof_date || "-"} | Educational only`,
        "symbol,sector,buildup,price_chg_pct,oi_chg_pct,fut_oi,lot_size,contract_value,basis_pct,pcr_oi,max_pain",
        ...filtered.map((r) => [
          r.symbol, r.sector || "", r.buildup_label || "", r.price_chg_pct ?? "", r.fut_oi_chg_pct ?? "",
          r.fut_oi ?? "", r.lot_size ?? "", r.contract_value ?? "", r.basis_pct ?? "",
          r.options?.pcr_oi ?? "", r.options?.max_pain ?? "",
        ].join(",")),
      ];
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tradematrix_oi_derived_${summaryDoc.asof_date || "eod"}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
    if (uiState.selectedSym) openOiStockDrawer(uiState.selectedSym, summaryDoc);
  }

  if (typeof window !== "undefined") {
    window.TightCoilSector = window.TightCoilSector || {};
    window.TightCoilSector._renderOiView = renderOiView;
  }
})();
