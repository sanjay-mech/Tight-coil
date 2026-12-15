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

  const JOURNAL_KEY = "tightcoil-journal";
  const HOLDINGS_KEY = "tightcoil-holdings";
  const STARRED_KEY = "tightcoil-starred";
  const POS_CFG_KEY = "tightcoil-pos-cfg";
  const ACCOUNT_KEY = "tightcoil-journal-acct";

  function loadAccountSize() {
    try {
      const v = Number(localStorage.getItem(ACCOUNT_KEY));
      if (Number.isFinite(v) && v > 0) return v;
      const cfg = JSON.parse(localStorage.getItem(POS_CFG_KEY) || "null");
      if (cfg && Number(cfg.capital) > 0) return Number(cfg.capital);
    } catch (e) {}
    return 100000;
  }

  function saveAccountSize(val) {
    try {
      if (Number.isFinite(val) && val > 0) localStorage.setItem(ACCOUNT_KEY, String(val));
    } catch (e) {}
  }

  function computeOpenPortfolioRisk(openTrades, accountSize, sectorMap) {
    const acct = Number(accountSize) > 0 ? Number(accountSize) : 100000;
    const symMeta = (sectorMap && sectorMap.symbols) || {};
    const byIndustry = Object.create(null);
    const bySector = Object.create(null);
    let totalRiskRs = 0;

    for (const t of (openTrades || [])) {
      if (!t || t.status === "Closed") continue;
      const sym = String(t.symbol || "").trim().toUpperCase();
      const entry = Number(t.entry || 0);
      const sl = Number(t.stop || 0);
      const qty = Number(t.qty || 0);
      if (!sym || entry <= 0 || qty <= 0) continue;
      const isShort = String(t.side || "Long") === "Short";
      const riskPerShare = isShort ? Math.max(0, sl - entry) : Math.max(0, entry - sl);
      const riskRs = riskPerShare * qty;
      const riskPct = (riskRs / acct) * 100;
      totalRiskRs += riskRs;

      const meta = symMeta[sym] || {};
      const industry = meta.industry && meta.industry !== "Other" ? meta.industry : "Unclassified";
      const sector = meta.sector && meta.sector !== "Other" ? meta.sector : "Unclassified";

      if (!byIndustry[industry]) byIndustry[industry] = { name: industry, sector, count: 0, riskRs: 0, riskPct: 0, symbols: [] };
      byIndustry[industry].count += 1;
      byIndustry[industry].riskRs += riskRs;
      byIndustry[industry].riskPct = (byIndustry[industry].riskRs / acct) * 100;
      byIndustry[industry].symbols.push(sym);

      if (!bySector[sector]) bySector[sector] = { name: sector, count: 0, riskRs: 0, riskPct: 0 };
      bySector[sector].count += 1;
      bySector[sector].riskRs += riskRs;
      bySector[sector].riskPct = (bySector[sector].riskRs / acct) * 100;
    }

    const industries = Object.values(byIndustry).sort((a, b) => b.riskRs - a.riskRs);
    const sectors = Object.values(bySector).sort((a, b) => b.riskRs - a.riskRs);
    const warnings = industries
      .filter((g) => g.count >= 2 && g.name !== "Unclassified")
      .map((g) => `${g.name}: ${g.count} open trades (${g.riskPct.toFixed(2)}% risk)`);

    return {
      accountSize: acct,
      openCount: (openTrades || []).filter((t) => t && t.status !== "Closed").length,
      totalRiskRs: Math.round(totalRiskRs),
      totalRiskPct: Number(((totalRiskRs / acct) * 100).toFixed(2)),
      industries,
      sectors,
      warnings,
    };
  }

  function buildBackupPayload(data) {
    const d = data || {};
    return {
      schema_version: 2,
      exported_at: new Date().toISOString(),
      note: "Browser backup for TradeMatrix. Clearing browser site data erases local entries unless exported.",
      trades: Array.isArray(d.trades) ? d.trades : [],
      starred: Array.isArray(d.starred) ? d.starred : [],
      holdings: Array.isArray(d.holdings) ? d.holdings : [],
      settings: d.settings && typeof d.settings === "object" ? d.settings : {},
    };
  }

  function validateBackupPayload(raw) {
    if (Array.isArray(raw)) {
      const valid = raw.filter((r) => r && typeof r === "object" && String(r.symbol || "").trim());
      if (raw.length > 0 && valid.length === 0) throw new Error("Array contains no valid trade objects with symbol");
      return { schema_version: 1, trades: valid, starred: null, holdings: null, settings: null };
    }
    if (!raw || typeof raw !== "object") throw new Error("Backup JSON must be an object or trade array");
    const tradesIn = raw.trades ?? raw.journal;
    if (tradesIn !== undefined && !Array.isArray(tradesIn)) throw new Error("Invalid 'trades' field");
    const trades = (tradesIn || []).filter((r) => r && typeof r === "object" && String(r.symbol || "").trim());
    const starred = Array.isArray(raw.starred) ? raw.starred.map((s) => String(s || "").trim().toUpperCase()).filter(Boolean) : null;
    const holdings = Array.isArray(raw.holdings) ? raw.holdings.filter((h) => h && typeof h === "object" && String(h.symbol || "").trim()) : null;
    const settings = raw.settings && typeof raw.settings === "object" ? raw.settings : null;
    if (!Array.isArray(tradesIn) && !starred && !holdings) {
      throw new Error("Backup JSON has no recognizable trades, starred, or holdings fields");
    }
    return { schema_version: Number(raw.schema_version || 1), trades, starred, holdings, settings };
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

  async function renderJournalView(host) {
    host.setAttribute("data-sd-mounted", "1");
    const trades = loadJournal();
    const closed = trades.filter((t) => t.status === "Closed");
    const open = trades.filter((t) => t.status !== "Closed");
    const acctSize = loadAccountSize();
    let sectorMap = null;
    try { sectorMap = await app()?.fetchSectorJson?.("sector_map").catch(() => null); } catch (e) {}
    const portRisk = computeOpenPortfolioRisk(open, acctSize, sectorMap);
    const statsList = closed.map((t) => ({ t, ...computeTradeStats(t) }));
    const wins = statsList.filter((s) => s.pnl != null && s.pnl > 0).length;
    const rVals = statsList.map((s) => s.rMult).filter((r) => r != null && Number.isFinite(r));
    const avgR = rVals.length ? (rVals.reduce((a, b) => a + b, 0) / rVals.length) : null;
    const netPnl = statsList.reduce((a, s) => a + (s.pnl || 0), 0);
    const winRate = closed.length ? (wins / closed.length) * 100 : null;

    const editing = getLocalState().journalEditingId ? trades.find((t) => t.id === getLocalState().journalEditingId) : null;
    const todayYmd = new Date().toISOString().slice(0, 10);

    const q = (app()?.getSearch?.() || "").trim().toUpperCase();
    const shown = trades.filter((t) => {
      if (getLocalState().journalFilter === "Open" && t.status === "Closed") return false;
      if (getLocalState().journalFilter === "Closed" && t.status !== "Closed") return false;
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
          <div class="sd-sub-head">
            <div>
              <strong>Open Portfolio Risk (In-Browser)</strong>
              <span class="hint"> · Calculator only, not a recommendation; nothing is sent anywhere.</span>
            </div>
            <label class="tc-inline-select" style="font-size:12px;">
              <span>Account (&#8377;)</span>
              <input type="number" id="sdJAccountInp" class="num-input" min="1000" step="1000" value="${acctSize}" style="width:120px;" />
            </label>
          </div>
          <div class="bento-grid sd-bento-3" style="margin-top:8px;">
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Open Trades</span></div><div class="bento-val">${portRisk.openCount}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Total Open Risk</span></div><div class="bento-val">&#8377;${portRisk.totalRiskRs.toLocaleString("en-IN")}</div><div class="bento-sub">${portRisk.totalRiskPct}% of account</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Concentration</span></div><div class="bento-val">${portRisk.warnings.length ? `${portRisk.warnings.length} alert` : "Balanced"}</div><div class="bento-sub">${portRisk.warnings.length ? esc(portRisk.warnings[0]) : "No industry has 2+ open trades"}</div></div>
          </div>
          ${portRisk.industries.length ? `<div class="hint" style="margin-top:8px;">By Industry: ${portRisk.industries.map((g) => `${esc(g.name)} (${g.count}, ${g.riskPct.toFixed(2)}%)`).join(" · ")}</div>` : ""}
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
              ${["ALL", "Open", "Closed"].map((f) => `<button type="button" class="press seg-btn${getLocalState().journalFilter === f ? " active" : ""}" data-j-filt="${f}">${f}</button>`).join("")}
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
      getLocalState().journalEditingId = null;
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
      getLocalState().journalEditingId = null;
      renderJournalView(host);
      app()?.announce?.(`Saved trade for ${item.symbol}`);
    });

    host.querySelectorAll("[data-j-filt]").forEach((b) => {
      b.addEventListener("click", () => {
        getLocalState().journalFilter = b.getAttribute("data-j-filt") || "ALL";
        renderJournalView(host);
      });
    });

    host.querySelectorAll("[data-j-edit]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        getLocalState().journalEditingId = b.getAttribute("data-j-edit");
        renderJournalView(host);
      });
    });

    host.querySelectorAll("[data-j-del]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = b.getAttribute("data-j-del");
        saveJournal(loadJournal().filter((x) => x.id !== id));
        if (getLocalState().journalEditingId === id) getLocalState().journalEditingId = null;
        renderJournalView(host);
      });
    });

    host.querySelector("#sdJAccountInp")?.addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= 1000) {
        saveAccountSize(v);
        renderJournalView(host);
      }
    });

    host.querySelector("#sdJournalExportBtn")?.addEventListener("click", () => {
      const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
      let starred = [];
      let holdings = [];
      let posConfig = null;
      try { starred = JSON.parse(localStorage.getItem(STARRED_KEY) || "[]"); } catch (e) {}
      try { holdings = JSON.parse(localStorage.getItem(HOLDINGS_KEY) || "[]"); } catch (e) {}
      try { posConfig = JSON.parse(localStorage.getItem(POS_CFG_KEY) || "null"); } catch (e) {}
      const payload = {
        ...buildBackupPayload({
          trades: loadJournal(),
          starred,
          holdings,
          settings: { posConfig, accountSize: loadAccountSize() },
        }),
        disclaimer,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tradematrix_backup_${todayYmd}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    host.querySelector("#sdJournalImportInp")?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const raw = JSON.parse(String(reader.result || "{}"));
          const parsed = validateBackupPayload(raw);
          const replaceAll = window.confirm("Click OK to MERGE with existing browser data, or Cancel to REPLACE existing data? (Cancel will ask again before overwriting.)") === false
            ? window.confirm("Confirm REPLACE: this will overwrite your current local journal/watchlist/holdings.")
            : false;
          if (replaceAll === null) return;

          const cur = replaceAll ? [] : loadJournal();
          const ids = new Set(cur.map((x) => x.id));
          let added = 0;
          for (const row of parsed.trades) {
            const id = row.id || `imp_${Date.now().toString(36)}_${added}`;
            if (!ids.has(id)) {
              cur.push({ ...row, id });
              ids.add(id);
              added += 1;
            }
          }
          saveJournal(cur);
          if (parsed.starred) {
            try {
              const curStars = replaceAll ? [] : JSON.parse(localStorage.getItem(STARRED_KEY) || "[]");
              const mergedStars = Array.from(new Set([...(Array.isArray(curStars) ? curStars : []), ...parsed.starred]));
              localStorage.setItem(STARRED_KEY, JSON.stringify(mergedStars));
            } catch (ex) {}
          }
          if (parsed.holdings) {
            try {
              const curHold = replaceAll ? [] : JSON.parse(localStorage.getItem(HOLDINGS_KEY) || "[]");
              const mapH = new Map((Array.isArray(curHold) ? curHold : []).map((h) => [String(h.symbol || "").toUpperCase(), h]));
              parsed.holdings.forEach((h) => mapH.set(String(h.symbol || "").toUpperCase(), h));
              localStorage.setItem(HOLDINGS_KEY, JSON.stringify(Array.from(mapH.values())));
            } catch (ex) {}
          }
          if (parsed.settings && parsed.settings.accountSize) {
            saveAccountSize(Number(parsed.settings.accountSize));
          }
          renderJournalView(host);
          app()?.announce?.(`Imported ${added} trade(s) (schema v${parsed.schema_version})`);
        } catch (err) {
          alert(`Invalid backup JSON: ${err.message}`);
        }
      };
      reader.readAsText(file);
    });

    wireSdInteractive(host);
  }

  // =========================================================================

  if (typeof window !== "undefined" && window.TightCoilSector) {
    window.TightCoilSector._renderJournalView = renderJournalView;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { computeOpenPortfolioRisk, buildBackupPayload, validateBackupPayload };
  }
})();
