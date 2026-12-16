(function () {
  "use strict";
  const ctx = () => (typeof window !== "undefined" && window.TightCoilSector && window.TightCoilSector._ctx) || {};
  const app = () => (ctx().app ? ctx().app() : (typeof window !== "undefined" ? window.TightCoilApp : undefined));
  const esc = (v) => (ctx().esc ? ctx().esc(v) : String(v ?? ""));
  const fmtNum = (v, d = 2) => (ctx().fmtNum ? ctx().fmtNum(v, d) : Number(v ?? 0).toFixed(d));
  const fmtPct = (v) => (ctx().fmtPct ? ctx().fmtPct(v) : String(v ?? ""));
  const fmtScore = (v, d, s) => (ctx().fmtScore ? ctx().fmtScore(v, d, s) : String(v ?? ""));
  const renderErrorCard = (...a) => ctx().renderErrorCard(...a);
  const starBtnHtml = (...a) => ctx().starBtnHtml(...a);
  const wireSdInteractive = (...a) => ctx().wireSdInteractive(...a);

  const getLocalState = () => ctx().localState;
  const DEFAULT_CHARGES_CFG = {
    asof: "2025-10-01",
    stt_pct: 0.1,
    stamp_duty_pct: 0.015,
    exchange_txn_pct: 0.00297,
    sebi_turnover_pct: 0.0001,
    gst_pct: 18.0,
  };

  function calcDeliveryCharges(buyTurnover, sellTurnover, brokerage, cfg) {
    const c = cfg || DEFAULT_CHARGES_CFG;
    const buy = Math.max(0, Number(buyTurnover || 0));
    const sell = Math.max(0, Number(sellTurnover || 0));
    const brk = Math.max(0, Number(brokerage || 0));
    const total = buy + sell;
    const stt = Math.round(total * (Number(c.stt_pct ?? 0.1) / 100));
    const stamp = Math.round(buy * (Number(c.stamp_duty_pct ?? 0.015) / 100));
    const exchange = total * (Number(c.exchange_txn_pct ?? 0.00297) / 100);
    const sebi = total * (Number(c.sebi_turnover_pct ?? 0.0001) / 100);
    const gst = (brk + exchange + sebi) * (Number(c.gst_pct ?? 18.0) / 100);
    const totalCharges = brk + stt + stamp + exchange + sebi + gst;
    return {
      asof: String(c.asof || DEFAULT_CHARGES_CFG.asof),
      brokerage: brk,
      stt,
      stamp,
      exchange: Number(exchange.toFixed(2)),
      sebi: Number(sebi.toFixed(2)),
      gst: Number(gst.toFixed(2)),
      totalCharges: Number(totalCharges.toFixed(2)),
    };
  }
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

    const ladder = [1, 2, 3, 4, 5].map((r) => {
      const p = entry + perShare * r;
      const gain = qty * perShare * r - brokerage;
      return `<tr><td class="num"><strong>${r}R</strong></td><td class="num">${fmtNum(p)}</td><td class="num pos">&#8377;${Math.round(gain).toLocaleString("en-IN")}</td><td class="num">+${(((p - entry) / entry) * 100).toFixed(2)}%</td></tr>`;
    }).join("");
    const breakEven = qty > 0 ? (entry + brokerage / qty) : entry;
    const estCharges = calcDeliveryCharges(deployed, deployed, brokerage, vals.chargesCfg || DEFAULT_CHARGES_CFG);
    const allInBreakEven = qty > 0 ? (entry + estCharges.totalCharges / qty) : entry;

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
      breakEven,
      estCharges,
      allInBreakEven,
      ladder,
    };
  }

  async function renderToolsView(host, opts) {
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Stock Finder (3,000+ NSE stocks) &amp; Calculator...</div></div>`;
    }

    let rsData = { stocks: {} }, dailyData = { by_symbol: {} }, weeklyData = { by_symbol: {} }, sectorMapData = { symbols: {} };
    let rsError = null;
    try {
      [rsData, dailyData, weeklyData, sectorMapData] = await Promise.all([
        app().fetchSectorJson("rs"),
        app().fetchSectorJson("setups-daily").catch(() => ({ by_symbol: {} })),
        app().fetchSectorJson("setups-weekly").catch(() => ({ by_symbol: {} })),
        app().fetchSectorJson("sector_map").catch(() => ({ symbols: {} })),
      ]);
    } catch (err) {
      rsError = err;
    }

    const pendingDraft = window.__tcPendingToolsDraft || null;
    if (pendingDraft) window.__tcPendingToolsDraft = null;
    const draftMeta = {
      symbol: (opts && opts.symbol) || (pendingDraft && pendingDraft.symbol) || "",
      setup: (opts && opts.setup) || (pendingDraft && pendingDraft.setup) || "",
    };

    const posCfg = app()?.getPosConfig?.() || {};
    const calcVals = {
      capital: posCfg.capital ?? 100000,
      riskPct: posCfg.riskPct ?? 1.0,
      rMult: posCfg.rMult ?? 2.0,
      brokerage: posCfg.brokerage ?? 40,
      maxPosPct: posCfg.maxPosPct ?? 25,
      entry: (pendingDraft && pendingDraft.entry) || (opts && opts.entry) || posCfg.entry || 500,
      stop: (pendingDraft && pendingDraft.stop) || (opts && opts.stop) || posCfg.stop || 475,
      target: (pendingDraft && pendingDraft.target) || posCfg.target || "",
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
          <div class="sd-sub-head"><strong>Position Size &amp; R:R Calculator${draftMeta.symbol ? ` &middot; <span class="pill pill-accent">${esc(draftMeta.symbol)}</span>` : ""}</strong><span class="pill pill-muted">Educational Helper &middot; Not Advice</span></div>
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

        <figure class="card-frame sd-panel-pad sd-quote-card" style="margin-bottom:18px;" id="tcQuoteCard">
          <div class="sd-sub-head" style="margin-bottom:8px;">
            <span class="eyebrow" style="margin:0;">TRADING QUOTE &middot; DISCIPLINE</span>
            <span class="pill pill-muted num" id="tcQuoteCount">1 / 10</span>
          </div>
          <blockquote class="sd-quote-body" id="tcQuoteText"></blockquote>
          <figcaption class="sd-quote-foot">
            <strong id="tcQuoteAuthor"></strong>
            <button type="button" class="press btn-sm" id="tcNextQuoteBtn">Next quote &rarr;</button>
          </figcaption>
        </figure>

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
                ${sectorsList.map((s) => `<option value="${esc(s)}"${getLocalState().finderSector === s ? " selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </label>
            <label><span>Min RS Rating</span>
              <select class="search-input sd-inp-sm" id="sdFindRs">
                <option value="0"${getLocalState().finderRsMin === 0 ? " selected" : ""}>Any RS</option>
                <option value="70"${getLocalState().finderRsMin === 70 ? " selected" : ""}>RS &gt;= 70</option>
                <option value="80"${getLocalState().finderRsMin === 80 ? " selected" : ""}>RS &gt;= 80</option>
                <option value="90"${getLocalState().finderRsMin === 90 ? " selected" : ""}>RS &gt;= 90</option>
              </select>
            </label>
            <label><span>Distance from 52W High</span>
              <select class="search-input sd-inp-sm" id="sdFind52">
                <option value="100"${getLocalState().finderNear52 === 100 ? " selected" : ""}>Any</option>
                <option value="10"${getLocalState().finderNear52 === 10 ? " selected" : ""}>Within 10%</option>
                <option value="20"${getLocalState().finderNear52 === 20 ? " selected" : ""}>Within 20%</option>
              </select>
            </label>
            <label class="toggle-pill" style="align-self:end;"><input type="checkbox" id="sdFindSetupCheck" ${getLocalState().finderSetupOnly ? "checked" : ""}/><span>Has Swing Setup</span></label>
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
      const sMap = (sectorMapData && sectorMapData.symbols) || {};
      let openTrades = [];
      let acctCap = Number(vals.capital) || 100000;
      try {
        const rawJ = JSON.parse(localStorage.getItem("tightcoil-journal") || "[]");
        if (Array.isArray(rawJ)) openTrades = rawJ.filter((t) => String(t?.status || "Open") !== "Closed");
        const rawAcct = Number(localStorage.getItem("tightcoil-journal-acct") || 0);
        if (Number.isFinite(rawAcct) && rawAcct >= 1000) acctCap = rawAcct;
      } catch (e) {}
      const curOpenRisk = openTrades.reduce((acc, t) => {
        const e = Number(t.entry || 0), sl = Number(t.stop || 0), q = Number(t.qty || 0);
        if (!(e > 0 && sl > 0 && q > 0)) return acc;
        const rPs = String(t.side || "Long") === "Short" ? Math.max(0, sl - e) : Math.max(0, e - sl);
        return acc + rPs * q;
      }, 0);
      const curRiskPct = acctCap > 0 ? (curOpenRisk / acctCap) * 100 : 0;
      const newRiskPct = acctCap > 0 ? ((curOpenRisk + (res.actualRisk || 0)) / acctCap) * 100 : 0;
      const targetSym = String(draftMeta.symbol || "").toUpperCase();
      const targetSec = targetSym ? ((sMap[targetSym] && sMap[targetSym].sector) || (stocksObj[targetSym] && stocksObj[targetSym].sector) || "") : "";
      const sameSecCount = targetSec
        ? openTrades.filter((t) => {
            const ts = String(t.symbol || "").toUpperCase();
            const tSec = (sMap[ts] && sMap[ts].sector) || (stocksObj[ts] && stocksObj[ts].sector) || "";
            return tSec && tSec === targetSec;
          }).length
        : 0;
      const guardWarn = newRiskPct > 6 || sameSecCount >= 2;
      const guardHtml = `
        <div id="tcRiskGuardrail" class="sd-guard-bar ${guardWarn ? "is-warn" : ""}" style="margin:0 0 10px;padding:8px 10px;border-radius:8px;border:1px solid ${guardWarn ? "var(--neg, #ef4444)" : "var(--border)"};background:var(--surface-2, var(--surface));font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span><strong>Portfolio Risk Guardrail:</strong> Open Risk <strong>${curRiskPct.toFixed(2)}% &rarr; ${newRiskPct.toFixed(2)}%</strong> of &#8377;${Math.round(acctCap).toLocaleString("en-IN")} (${openTrades.length} open)${targetSec ? ` &middot; ${esc(targetSec)}: ${sameSecCount} open` : ""}</span>
          ${guardWarn ? `<span class="tag tag-wide">${newRiskPct > 6 ? "High Total Risk (>6%)" : "Sector Concentration"}</span>` : `<span class="tag tag-tight">Within Guardrail</span>`}
        </div>`;

      out.innerHTML = `
        <div class="bento-grid sd-bento-4" style="margin-bottom:12px;">
          <div class="bento-cell"><span class="bento-label">Recommended Qty</span><div class="bento-val pos">${esc(res.qty)}</div><div class="bento-sub">${esc(res.limiting)}</div></div>
          <div class="bento-cell"><span class="bento-label">Capital Deployed</span><div class="bento-val">&#8377;${Math.round(res.deployed).toLocaleString("en-IN")}</div><div class="bento-sub">${fmtNum(res.capPctUsed, 1)}% of capital</div></div>
          <div class="bento-cell"><span class="bento-label">Net Risk</span><div class="bento-val neg">&#8377;${Math.round(res.actualRisk).toLocaleString("en-IN")}</div><div class="bento-sub">Risk/sh ${fmtNum(res.perShare)}</div></div>
          <div class="bento-cell"><span class="bento-label">Target (${fmtNum(res.rrActual, 2)}R)</span><div class="bento-val pos">${fmtNum(res.targetPrice)}</div><div class="bento-sub">Exp +&#8377;${Math.round(res.expNetProfit).toLocaleString("en-IN")}</div></div>
        </div>
        ${guardHtml}
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>R-Multiple</th><th>Target Price</th><th>Est. Net Profit</th><th>Move %</th></tr></thead>
            <tbody>${res.ladder}</tbody>
          </table>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:8px;">
          <div class="hint" style="margin:0;">Break-even (brokerage only): <strong>${fmtNum(res.breakEven)}</strong> &middot; All-in break-even (est. delivery taxes &amp; charges &#8377;${Math.round(res.estCharges.totalCharges).toLocaleString("en-IN")}, rates as of ${esc(res.estCharges.asof)}): <strong>${fmtNum(res.allInBreakEven)}</strong> &middot; Planning calculator, not advice.</div>
          <button type="button" class="press btn-sm" id="tcLogWithQtyBtn" title="Send this sized trade (${esc(res.qty)} shares) to your Trade Journal">+ Log with Qty (${esc(res.qty)})</button>
        </div>
      `;
      out.querySelector("#tcLogWithQtyBtn")?.addEventListener("click", () => {
        window.__tcPendingJournalDraft = {
          symbol: draftMeta.symbol || "",
          entry: Number(vals.entry) || "",
          stop: Number(vals.stop) || "",
          target: res.targetPrice ? Number(Number(res.targetPrice).toFixed(2)) : "",
          qty: res.qty > 0 ? res.qty : "",
          setup: draftMeta.setup || "",
        };
        app()?.goTo?.("journal");
      });
    }

    const TRADING_QUOTES = [
      { q: "The elements of good trading are: (1) cutting losses, (2) cutting losses, and (3) cutting losses.", a: "Ed Seykota" },
      { q: "Losers average losers.", a: "Paul Tudor Jones" },
      { q: "Every once in a while the market does something so stupid it takes your breath away.", a: "Jim Cramer" },
      { q: "It is not how often you are right that matters, it is how much you make when you are right versus how much you lose when you are wrong.", a: "George Soros" },
      { q: "The whole secret to winning big in the stock market is not to be right all the time, but to lose the least amount possible when you are wrong.", a: "William O'Neil" },
      { q: "Risk comes from not knowing what you are doing.", a: "Warren Buffett" },
      { q: "Never let a good profit turn into a loss, and never widen a stop after entry.", a: "Mark Minervini" },
      { q: "Markets are never wrong — opinions often are.", a: "Jesse Livermore" },
      { q: "I have no ego when it comes to the market. If I am wrong, I get out immediately.", a: "Nicolas Darvas" },
      { q: "You do not trade the markets; you trade your beliefs about the markets, so keep your rules objective.", a: "Van K. Tharp" },
    ];
    let quoteIdx = Math.floor(Math.random() * TRADING_QUOTES.length);

    function renderTradingQuote(animate) {
      const qEl = host.querySelector("#tcQuoteText");
      const aEl = host.querySelector("#tcQuoteAuthor");
      const cEl = host.querySelector("#tcQuoteCount");
      const item = TRADING_QUOTES[quoteIdx % TRADING_QUOTES.length];
      if (!qEl || !aEl || !item) return;
      const apply = () => {
        qEl.textContent = `\u201C${item.q}\u201D`;
        aEl.textContent = `\u2014 ${item.a}`;
        if (cEl) cEl.textContent = `${quoteIdx + 1} / ${TRADING_QUOTES.length}`;
        qEl.classList.remove("is-fading");
      };
      const reduced = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (animate && !reduced) {
        qEl.classList.add("is-fading");
        setTimeout(apply, 140);
      } else {
        apply();
      }
    }

    ["#tcCap", "#tcRsk", "#tcEnt", "#tcSl", "#tcTgt", "#tcRm", "#tcBrk", "#tcCapPct"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", updateToolsCalc);
    });
    host.querySelector("#tcNextQuoteBtn")?.addEventListener("click", () => {
      quoteIdx = (quoteIdx + 1) % TRADING_QUOTES.length;
      renderTradingQuote(true);
    });
    renderTradingQuote(false);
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
        if (getLocalState().finderSector !== "ALL" && r.sector !== getLocalState().finderSector) return false;
        if (getLocalState().finderRsMin > 0 && (!Number.isFinite(r.rs) || r.rs < getLocalState().finderRsMin)) return false;
        if (getLocalState().finderNear52 < 100 && Math.abs(r.from_52w_pct || 0) > getLocalState().finderNear52) return false;
        if (getLocalState().finderSetupOnly && !r.hasDaily && !r.hasWeekly) return false;
        if (q && !r.sym.includes(q) && !r.name.toUpperCase().includes(q) && !r.sector.toUpperCase().includes(q)) return false;
        return true;
      });

      const sk = getLocalState().finderSort.key;
      const dir = getLocalState().finderSort.dir === "asc" ? 1 : -1;
      arr.sort((a, b) => {
        const va = a[sk];
        const vb = b[sk];
        if (typeof va === "string" || typeof vb === "string") return String(va || "").localeCompare(String(vb || "")) * dir;
        return ((Number(va) || -9999) - (Number(vb) || -9999)) * dir;
      });

      const perPage = 25;
      const totalPages = Math.max(1, Math.ceil(arr.length / perPage));
      if (getLocalState().finderPage > totalPages) getLocalState().finderPage = totalPages;
      const start = (getLocalState().finderPage - 1) * perPage;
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
              <th>Action</th>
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
                  <td data-stop-row><button type="button" class="press btn-sm" data-tool-size="${esc(r.sym)}" data-tool-cmp="${esc(r.close)}">Size</button></td>
                </tr>`).join("") : `<tr><td colspan="8" class="empty-row"><div class="empty-state-box">No stocks match your finder criteria.</div></td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="sd-pager">
          <span class="hint">Showing ${arr.length ? start + 1 : 0}-${Math.min(start + perPage, arr.length)} of ${arr.length} matching stocks</span>
          ${arr.length > perPage ? `
            <div class="sd-pager-btns">
              <button type="button" class="press btn-sm" id="sdFindPrev" ${getLocalState().finderPage <= 1 ? "disabled" : ""}>Prev</button>
              <span>Page ${getLocalState().finderPage} / ${totalPages}</span>
              <button type="button" class="press btn-sm" id="sdFindNext" ${getLocalState().finderPage >= totalPages ? "disabled" : ""}>Next</button>
            </div>` : ""}
        </div>`;

      finderHost.querySelectorAll("[data-f-sort]").forEach((th) => {
        th.addEventListener("click", () => {
          const k = th.getAttribute("data-f-sort");
          if (getLocalState().finderSort.key === k) getLocalState().finderSort.dir = getLocalState().finderSort.dir === "desc" ? "asc" : "desc";
          else getLocalState().finderSort = { key: k, dir: k === "sym" || k === "sector" ? "asc" : "desc" };
          getLocalState().finderPage = 1;
          renderFinderRows();
        });
      });
      finderHost.querySelector("#sdFindPrev")?.addEventListener("click", () => { getLocalState().finderPage -= 1; renderFinderRows(); });
      finderHost.querySelector("#sdFindNext")?.addEventListener("click", () => { getLocalState().finderPage += 1; renderFinderRows(); });
      finderHost.querySelectorAll("[data-tool-size]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const sym = String(btn.getAttribute("data-tool-size") || "").trim().toUpperCase();
          const cmp = Number(btn.getAttribute("data-tool-cmp") || 0);
          if (!sym || !(cmp > 0)) return;
          draftMeta.symbol = sym;
          const headStrong = host.querySelector("#sdToolsCalcCard .sd-sub-head strong");
          if (headStrong) headStrong.innerHTML = `Position Size &amp; R:R Calculator &middot; <span class="pill pill-accent">${esc(sym)}</span>`;
          const entEl = host.querySelector("#tcEnt");
          const slEl = host.querySelector("#tcSl");
          const tgtEl = host.querySelector("#tcTgt");
          if (entEl) entEl.value = cmp.toFixed(2);
          if (slEl) slEl.value = (cmp * 0.95).toFixed(2);
          if (tgtEl) tgtEl.value = "";
          updateToolsCalc();
          host.querySelector("#sdToolsCalcCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
      wireSdInteractive(finderHost);
    }

    host.querySelector("#sdFindSector")?.addEventListener("change", (e) => { getLocalState().finderSector = e.target.value; getLocalState().finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFindRs")?.addEventListener("change", (e) => { getLocalState().finderRsMin = Number(e.target.value); getLocalState().finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFind52")?.addEventListener("change", (e) => { getLocalState().finderNear52 = Number(e.target.value); getLocalState().finderPage = 1; renderFinderRows(); });
    host.querySelector("#sdFindSetupCheck")?.addEventListener("change", (e) => { getLocalState().finderSetupOnly = e.target.checked; getLocalState().finderPage = 1; renderFinderRows(); });
    renderFinderRows();
  }


  if (typeof window !== "undefined" && window.TightCoilSector) {
    window.TightCoilSector._renderToolsView = renderToolsView;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { calcPositionHtml, calcDeliveryCharges };
  }
})();
