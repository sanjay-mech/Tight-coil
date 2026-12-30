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
    if (window.__tcPendingSwingCtxTab) {
      getLocalState().swingCtxTab = window.__tcPendingSwingCtxTab;
      window.__tcPendingSwingCtxTab = null;
    }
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

    let dailyData, weeklyData, readData, sessionsData, rsData, indicesData, sectorsData, flowData, ipoData, leadersData, mmData, summaryData;
    try {
      [dailyData, weeklyData, readData, sessionsData, rsData, indicesData, sectorsData, flowData, ipoData, leadersData, mmData, summaryData] = await Promise.all([
        app().fetchSectorJson("setups-daily"),
        app().fetchSectorJson("setups-weekly"),
        app().fetchSectorJson("read").catch(() => null),
        app().fetchSectorJson("sessions").catch(() => null),
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("indices").catch(() => null),
        app().fetchSectorJson("sectors").catch(() => null),
        app().fetchSectorJson("flow").catch(() => null),
        app().fetchSectorJson("ipo_vs_main").catch(() => null),
        app().fetchSectorJson("leaders").catch(() => null),
        app().fetchSectorJson("market_momentum").catch(() => null),
        fetch("data/summary.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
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
    const dailySymSet = new Set(Object.keys(dailyData.by_symbol || {}).map((s) => String(s).toUpperCase()));
    const weeklySymSet = new Set(Object.keys(weeklyData.by_symbol || {}).map((s) => String(s).toUpperCase()));
    const bothTfSet = new Set([...dailySymSet].filter((s) => weeklySymSet.has(s)));
    const dualOnly = Boolean(getLocalState().swingDualOnly);
    const filterGroupsByDual = (groups) => {
      if (!dualOnly) return groups;
      return (groups || [])
        .map((g) => ({ ...g, symbols: (g.symbols || []).filter((s) => bothTfSet.has(String(s).toUpperCase())) }))
        .filter((g) => g.symbols.length > 0);
    };

    const rankBySector = new Map();
    ((sectorsData && sectorsData.top_sectors) || []).forEach((s) => {
      if (s && s.sector && s.rank != null) {
        rankBySector.set(String(s.sector).trim().toLowerCase(), Number(s.rank));
      }
    });
    const dailyNewSet = new Set(((dailyData && dailyData.new_symbols) || []).map((s) => String(s).toUpperCase()));
    const weeklyNewSet = new Set(((weeklyData && weeklyData.new_symbols) || []).map((s) => String(s).toUpperCase()));
    const getRealRank = (g) => {
      if (g && g.rank != null && Number.isFinite(Number(g.rank)) && Number(g.rank) > 0) return Number(g.rank);
      const key = String((g && g.sector) || "").trim().toLowerCase();
      return rankBySector.has(key) ? rankBySector.get(key) : null;
    };

    function renderGroupCards(groups, tfTag) {
      if (!groups.length) {
        return `<div class="empty-state-box"><strong>No setups match your filters</strong><div>Clear search or sector filter above to inspect all setups.</div></div>`;
      }
      const newSet = tfTag === "1w" ? weeklyNewSet : dailyNewSet;
      const ordered = groups.slice().sort((a, b) => {
        const ra = getRealRank(a);
        const rb = getRealRank(b);
        if (ra != null && rb != null && ra !== rb) return ra - rb;
        if (ra != null && rb == null) return -1;
        if (ra == null && rb != null) return 1;
        return (b.symbols ? b.symbols.length : 0) - (a.symbols ? a.symbols.length : 0);
      });
      return `<div class="sd-swing-grid">${ordered.map((g) => {
        const rk = getRealRank(g);
        const rankBadge = rk != null
          ? `<span class="idx-chip bg-mint" title="Sector rank #${rk}">#${rk}</span>`
          : (g.in_top7 ? '<span class="idx-chip bg-mint">TOP 7</span>' : "");
        return `
        <article class="card-frame sd-swing-card">
          <div class="sd-sc-head">
            <div>
              <strong>${esc(g.sector)}</strong>
              ${rankBadge}
              ${g.weekly_only ? '<span class="idx-chip bg-yellow">WEEKLY-ONLY</span>' : ""}
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="press btn-sm" data-sw-copy-grp="${esc(g.symbols.join(","))}" title="Copy ${esc(g.sector)} for TradingView">Copy TV</button>
              <span class="pill pill-muted">${g.symbols.length}</span>
            </div>
          </div>
          <div class="sd-chip-wrap">
            ${g.symbols.map((sym) => {
              const symUp = String(sym).toUpperCase();
              const isHi = getLocalState().swingHighlightSymbol && symUp === getLocalState().swingHighlightSymbol;
              const isMtf = bothTfSet.has(symUp);
              const isNew = newSet.has(symUp);
              return `
              <span class="press sd-sym-pill${isHi ? " sd-sym-highlighted" : ""}">
                ${starBtnHtml(sym)}
                <button type="button" class="sd-sym-open" data-sd-sym="${esc(sym)}" data-sd-tf="${esc(tfTag)}">${esc(sym)}</button>${isNew ? '<span class="tc-new-badge" title="New entry today">NEW</span>' : ""}${isMtf ? `<span class="sd-mtf-badge" title="Setup active on both 1W and 1D">1W+1D</span>` : ""}
              </span>`;
            }).join("")}
          </div>
        </article>`;
      }).join("")}</div>`;
    }

    const wOnly = weeklyData.weekly_only_sectors || [];
    const top7OnlyNote = weeklyData.top7_weekly_only || [];
    const ctxTab = getLocalState().swingCtxTab || "conditions";
    const rdToday = (readData && readData.today) || {};
    const p10Val = rdToday.p10_ema != null && Number.isFinite(Number(rdToday.p10_ema)) ? Number(rdToday.p10_ema) : null;
    const p20Val = rdToday.p20_ema != null && Number.isFinite(Number(rdToday.p20_ema)) ? Number(rdToday.p20_ema) : null;
    const hasEma1020 = p10Val != null && p20Val != null;
    const emaAvgVal = hasEma1020 ? (p10Val + p20Val) / 2 : 0;
    const n1Val = Number(rdToday.h1 ?? 0) - Number(rdToday.l1 ?? 0);
    const sessArr = (sessionsData && Array.isArray(sessionsData.sessions)) ? sessionsData.sessions : [];
    const lastSess = sessArr.length ? sessArr[sessArr.length - 1] : {};
    const _emaHist = sessArr.filter((s) => s && s.p10_ema != null && s.p20_ema != null && Number.isFinite(Number(s.p10_ema)) && Number.isFinite(Number(s.p20_ema)));
    const _pickBack = (n) => (_emaHist.length > n ? _emaHist[_emaHist.length - 1 - n] : null);
    const _prev1 = _pickBack(1);
    const _prev3 = _pickBack(3);
    const p10D1 = (p10Val != null && _prev1) ? p10Val - Number(_prev1.p10_ema) : null;
    const p20D1 = (p20Val != null && _prev1) ? p20Val - Number(_prev1.p20_ema) : null;
    const p10D3 = (p10Val != null && _prev3) ? p10Val - Number(_prev3.p10_ema) : null;
    const p20D3 = (p20Val != null && _prev3) ? p20Val - Number(_prev3.p20_ema) : null;
    const fmtEmaDelta = (d1, d3) => {
      const parts = [];
      if (d1 != null && Number.isFinite(d1)) {
        const cls = d1 > 0.05 ? "pos" : d1 < -0.05 ? "neg" : "";
        const arrow = d1 > 0.05 ? "↑" : d1 < -0.05 ? "↓" : "→";
        parts.push(`<span class="${cls}" style="font-weight:600;">${arrow} ${d1 > 0 ? "+" : ""}${d1.toFixed(1)}%</span> <span class="hint">1D</span>`);
      }
      if (d3 != null && Number.isFinite(d3)) {
        const cls3 = d3 > 0.05 ? "pos" : d3 < -0.05 ? "neg" : "";
        parts.push(`<span class="hint">3D:</span> <span class="${cls3}">${d3 > 0 ? "+" : ""}${d3.toFixed(1)}%</span>`);
      }
      return parts.length ? ` ${parts.join(" · ")}` : "";
    };
    const thrustVal = Number(lastSess.thrust ?? 50);
    const rawVerdict = String((readData && readData.verdict) || "").trim().toLowerCase();
    const p50Legacy = (rdToday.p50 != null && Number.isFinite(Number(rdToday.p50))) ? Number(rdToday.p50) : null;
    const condLabel = hasEma1020
      ? ((p10Val >= 60 && p20Val >= 60 && n1Val > 0) ? "Supportive" : ((p10Val <= 40 && p20Val <= 40 && n1Val < 0) ? "Cautious" : "Mixed"))
      : (rawVerdict === "bearish" || (p50Legacy != null && p50Legacy <= 40 && n1Val < 0))
        ? "Cautious"
        : (rawVerdict === "bullish" || (p50Legacy != null && p50Legacy >= 60 && n1Val > 0))
          ? "Supportive"
          : "Mixed";
    const condBadge = condLabel === "Supportive" ? "bg-mint" : (condLabel === "Cautious" ? "bg-coral" : "bg-yellow");
    const condDesc = !hasEma1020
      ? (condLabel === "Cautious"
        ? "Market read is Bearish (weak breadth & net lows outnumber highs). Showing interim regime while 10/20 EMA breadth refreshes."
        : condLabel === "Supportive"
          ? "Market read is Bullish. Showing interim regime while 10/20 EMA breadth refreshes."
          : "10/20 EMA breadth data will populate on the next export refresh.")
      : condLabel === "Supportive"
      ? "10 & 20 EMA breadth and new highs are expanding across liquid stocks. Conditions are broadly supportive for breakout follow-through."
      : condLabel === "Cautious"
      ? "10 & 20 EMA breadth is weak and new lows outnumber highs. Extra selectivity and tight risk control are warranted."
      : "10 & 20 EMA breadth signals are mixed. Selective focus on top-ranked sectors and tighter stops helps manage noise.";
    const momBreadthInput = hasEma1020 ? emaAvgVal : (p50Legacy != null ? p50Legacy : 0);
    const momScore = Math.max(0, Math.min(100, Math.round(0.45 * momBreadthInput + 0.35 * thrustVal + 0.20 * (n1Val > 0 ? 75 : (n1Val < 0 ? 25 : 50)))));
    const allStocks = Object.values((rsData && rsData.stocks) || {});
    const near52Share = allStocks.length
      ? ((allStocks.filter((s) => s && s.from_52w_pct != null && Number(s.from_52w_pct) >= -10).length / allStocks.length) * 100).toFixed(1)
      : "-";
    const ctxBasis = window.TightCoilStatusBadge?.formatBreadthBasisTag
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: (readData && readData.asof) || dailyData.asof || "-", basis: "close" })
      : `Close-basis · FINAL as of ${(readData && readData.asof) || dailyData.asof || "-"}`;

    // Situational awareness helpers from real data
    const idxRows = (indicesData && indicesData.indices) || [];
    const findIdx = (nm) => idxRows.find((r) => String(r.sector || r.name || "").toUpperCase() === nm);
    const midIdx = findIdx("NIFTY MIDCAP 100");
    const smlIdx = findIdx("NIFTY SMALLCAP 100");
    const topSecs = (sectorsData && sectorsData.top_sectors) || [];
    const topLdrPassed = topSecs.reduce((acc, s) => acc + Number(s.leaders_passed || 0), 0);
    const topLdrTotal = topSecs.reduce((acc, s) => acc + Number(s.leaders_total || 0), 0);
    const topLdrPct = topLdrTotal ? Math.round((topLdrPassed / topLdrTotal) * 100) : 0;
    const btStats = (summaryData && summaryData.backtest) || {};
    const btN = Number(btStats.evaluated_signals || btStats.total_evaluated || 0);
    const btWin = btStats.win_rate_5b_pct != null ? `${fmtNum(btStats.win_rate_5b_pct, 1)}%` : "-";

    const last10 = sessArr.slice(-10);
    const mapReadTone = (r) => {
      const s = String(r || "").toLowerCase();
      if (s === "strength" || s === "healthy" || s === "bullish") return { lbl: "Supportive", cls: "is-sup" };
      if (s === "weak" || s === "soft" || s === "bearish") return { lbl: "Cautious", cls: "is-cau" };
      return { lbl: "Mixed", cls: "is-mix" };
    };
    let streakSame = 0;
    for (let k = last10.length - 1; k >= 0; k--) {
      if (mapReadTone(last10[k].read).lbl === condLabel) streakSame += 1;
      else break;
    }

    const last20 = sessArr.slice(-20);
    const maxAbsThr = Math.max(10, ...last20.map((s) => Math.abs(Number(s.thrust || 0))));
    const chkRow = (ok, text) => `<li class="sw-chk ${ok ? "is-ok" : "is-no"}"><span class="sw-ico" aria-hidden="true">${ok ? "✓" : "✕"}</span><span>${text}</span></li>`;
    const midOk = Boolean(midIdx && Number(midIdx.ret_1m_pct) > 0 && Number(midIdx.under_high_pct) >= -8);
    const smlOk = Boolean(smlIdx && Number(smlIdx.ret_1m_pct) > 0 && Number(smlIdx.under_high_pct) >= -10);
    const tlZone = !hasEma1020
      ? (condLabel === "Cautious" ? "RED" : condLabel === "Supportive" ? "GREEN" : "YELLOW")
      : (p10Val >= 50 && p20Val >= 50)
        ? "GREEN"
        : (p10Val < 40 && p20Val < 40)
          ? "RED"
          : "YELLOW";
    const tlHead = !hasEma1020
      ? (tlZone === "RED"
        ? "RED: breakouts are failing (interim read)"
        : tlZone === "GREEN"
          ? "GREEN: breakouts working (interim read)"
          : "YELLOW: awaiting 10/20 EMA breadth refresh")
      : tlZone === "GREEN"
        ? "GREEN: breakouts working"
        : tlZone === "YELLOW"
          ? "YELLOW: mixed conditions"
          : "RED: breakouts are failing";
    const tlCls = tlZone === "GREEN" ? "is-g" : tlZone === "YELLOW" ? "is-y" : "is-r";
    const tlAvg5 = btStats.avg_ret_5b_pct != null ? `${Number(btStats.avg_ret_5b_pct) > 0 ? "+" : ""}${btStats.avg_ret_5b_pct}%` : "N/A";
    const tlHtml = `
      <div class="card-frame sd-panel-pad" style="margin-bottom:12px;">
        <div class="sd-sub-head" style="margin-bottom:8px;"><strong>Breakout Signal</strong><span class="hint">Traffic light · % above 10 &amp; 20 EMA</span></div>
        <div class="db-tl-top">
          <div class="db-tl-lamp" aria-label="Breakout signal light: ${tlZone}">
            <span class="lamp-dot is-r${tlZone === "RED" ? " on" : ""}"></span>
            <span class="lamp-dot is-y${tlZone === "YELLOW" ? " on" : ""}"></span>
            <span class="lamp-dot is-g${tlZone === "GREEN" ? " on" : ""}"></span>
          </div>
          <div class="db-tl-copy">
            <div class="db-tl-title ${tlCls}">${esc(tlHead)}</div>
            <div class="db-meta">${hasEma1020 ? `<b>${fmtNum(p10Val, 1)}%</b> above 10 EMA${fmtEmaDelta(p10D1, null)} &middot; <b>${fmtNum(p20Val, 1)}%</b> above 20 EMA${fmtEmaDelta(p20D1, null)}` : "10/20 EMA breadth pending next export refresh"}</div>
          </div>
        </div>
        <div class="db-tl-zones">
          <div class="db-tl-z${tlZone === "GREEN" ? " active" : ""}"><span class="z-dot is-g"></span><b>GREEN</b>${tlZone === "GREEN" ? ' <span class="db-tag">Today</span>' : ""}<span>50%+ above both 10 &amp; 20 EMA. Breakouts work best.</span></div>
          <div class="db-tl-z${tlZone === "YELLOW" ? " active" : ""}"><span class="z-dot is-y"></span><b>YELLOW</b>${tlZone === "YELLOW" ? ' <span class="db-tag">Today</span>' : ""}<span>Mixed 10/20 EMA breadth (40%–50% or split). Breakouts often fail.</span></div>
          <div class="db-tl-z${tlZone === "RED" ? " active" : ""}"><span class="z-dot is-r"></span><b>RED</b>${tlZone === "RED" ? ' <span class="db-tag">Today</span>' : ""}<span>Under 40% above both 10 &amp; 20 EMA. Breakouts fail most.</span></div>
        </div>
        <div class="db-tl-stats">
          <span><b>5B Win Rate:</b> ${esc(btWin || "N/A")}</span>
          <span><b>Avg 5B Ret:</b> ${esc(tlAvg5)}</span>
          <span><b>Evaluated:</b> ${esc(btN || 0)} signals</span>
        </div>
      </div>
    `;

    // Regime + 10/20 EMA slope auto-sizing reminder (educational only)
    const emaSlopeUp = (p10D1 != null && p10D1 > 0.05) && (p20D1 == null || p20D1 >= -0.05);
    const emaSlopeDn = (p10D1 != null && p10D1 < -0.05) && (p20D1 == null || p20D1 <= 0.05);
    const sizingText = condLabel === "Supportive"
      ? (emaSlopeDn ? "Half–Normal (0.5%–0.75% risk/trade) · breadth cooling" : "Full size (0.75%–1.0% risk/trade) · press quality setups")
      : condLabel === "Cautious"
        ? (emaSlopeUp ? "Pilot / Small (0.25%–0.5% risk/trade) · early bounce test" : "Defensive (0%–0.25% risk/trade) · protect capital / cash")
        : (emaSlopeUp ? "Half–Normal (0.5%–0.75% risk/trade) · improving tape" : "Half / Selective (0.25%–0.5% risk/trade) · tight stops");
    const sizingCls = condLabel === "Supportive" ? "bg-mint" : (condLabel === "Cautious" ? "bg-coral" : "bg-yellow");

    // 10 vs 20 EMA dual sparkline (last 30 sessions) + crossover badge
    const emaSeries30 = _emaHist.slice(-30);
    const emaCrossDiff = hasEma1020 ? (p10Val - p20Val) : null;
    const emaCrossBadge = emaCrossDiff == null
      ? `<span class="idx-chip">Awaiting EMA series</span>`
      : emaCrossDiff >= 2
        ? `<span class="idx-chip bg-mint">10 EMA &gt; 20 EMA (+${emaCrossDiff.toFixed(1)}%) · Thrust</span>`
        : emaCrossDiff <= -2
          ? `<span class="idx-chip bg-coral">10 EMA &lt; 20 EMA (${emaCrossDiff.toFixed(1)}%) · Pullback</span>`
          : `<span class="idx-chip bg-yellow">10/20 EMA Flat (${emaCrossDiff >= 0 ? "+" : ""}${emaCrossDiff.toFixed(1)}%)</span>`;
    const emaSparkHtml = (() => {
      if (emaSeries30.length < 2) {
        return `<div class="card-frame sd-panel-pad" style="margin-bottom:12px;">
          <div class="sd-sub-head"><strong>10 vs 20 EMA Breadth Crossover</strong>${emaCrossBadge}</div>
          <p class="hint" style="margin:6px 0 0;">Dual-line breadth chart will appear once 2+ sessions of <code>p10_ema</code> / <code>p20_ema</code> are exported.</p>
        </div>`;
      }
      const w = 520, h = 110, padX = 8, padY = 10;
      const plotW = w - padX * 2, plotH = h - padY * 2;
      const xOf = (i) => padX + (i / Math.max(1, emaSeries30.length - 1)) * plotW;
      const yOf = (v) => padY + (1 - Math.max(0, Math.min(100, Number(v))) / 100) * plotH;
      const pts10 = emaSeries30.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.p10_ema).toFixed(1)}`).join(" ");
      const pts20 = emaSeries30.map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.p20_ema).toFixed(1)}`).join(" ");
      const guide = (pct, col) => `<line x1="${padX}" y1="${yOf(pct).toFixed(1)}" x2="${w - padX}" y2="${yOf(pct).toFixed(1)}" stroke="${col}" stroke-width="1" stroke-dasharray="3 3" opacity="0.55" />`;
      return `<div class="card-frame sd-panel-pad" style="margin-bottom:12px;">
        <div class="sd-sub-head" style="margin-bottom:6px;">
          <strong>10 vs 20 EMA Breadth Crossover <span class="hint">(${emaSeries30.length} sessions)</span></strong>
          ${emaCrossBadge}
        </div>
        <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:110px;display:block;" role="img" aria-label="10 EMA vs 20 EMA breadth sparkline">
          ${guide(60, "#10b981")}${guide(50, "#94a3b8")}${guide(40, "#ef4444")}
          <polyline fill="none" stroke="#6366f1" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts20}" />
          <polyline fill="none" stroke="#0d9488" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="${pts10}" />
        </svg>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;font-size:11px;">
          <span class="hint"><b style="color:#0d9488;">&#9473; 10 EMA (${fmtNum(p10Val, 1)}%)</b> &nbsp;&middot;&nbsp; <b style="color:#6366f1;">&#9473; 20 EMA (${fmtNum(p20Val, 1)}%)</b></span>
          <span class="hint">Guides: 60% supportive &middot; 50% neutral &middot; 40% weak</span>
        </div>
      </div>`;
    })();

    // My Book & Watchlist Check (local journal + 2/10 vs 6/10 follow-through)
    const jTrades = (() => {
      try {
        const raw = JSON.parse(localStorage.getItem("tightcoil-journal") || "[]");
        return Array.isArray(raw) ? raw : [];
      } catch (e) {
        return [];
      }
    })();
    const jOpen = jTrades.filter((t) => t && t.status !== "Closed");
    const jMissingStops = jOpen.filter((t) => !t.stop || !Number.isFinite(Number(t.stop)) || Number(t.stop) <= 0);
    const jClosedLast10 = jTrades
      .filter((t) => t && t.status === "Closed" && Number(t.entry) > 0 && Number(t.exit) > 0)
      .sort((a, b) => String(a.exitDate || a.entryDate || "").localeCompare(String(b.exitDate || b.entryDate || "")))
      .slice(-10);
    const jWins = jClosedLast10.filter((t) => {
      const isShort = String(t.side || "Long").toLowerCase() === "short";
      return isShort ? Number(t.exit) < Number(t.entry) : Number(t.exit) > Number(t.entry);
    }).length;
    const jLosses = jClosedLast10.length - jWins;
    const jWinRate = jClosedLast10.length ? Math.round((jWins / jClosedLast10.length) * 100) : null;
    const ldrOutOf10 = topLdrTotal ? Math.round((topLdrPassed / topLdrTotal) * 10) : null;
    const btOutOf10 = (btN > 0 && btStats.win_rate_5b_pct != null) ? Math.round(Number(btStats.win_rate_5b_pct) / 10) : null;
    const newSetupsCount = dailyNewSet.size + weeklyNewSet.size;
    const totalSetupsCount = ((dailyData && dailyData.setups) ? dailyData.setups.length : 0) + ((weeklyData && weeklyData.setups) ? weeklyData.setups.length : 0);
    const ftTone = ldrOutOf10 == null ? "Mixed" : ldrOutOf10 >= 6 ? "Favorable (6+/10)" : ldrOutOf10 <= 3 ? "Poor (≤3/10)" : "Selective (4–5/10)";
    const ftBadge = ldrOutOf10 == null ? "bg-yellow" : ldrOutOf10 >= 6 ? "bg-mint" : ldrOutOf10 <= 3 ? "bg-coral" : "bg-yellow";
    const myBookHtml = `
      <div class="card-frame sd-panel-pad sw-diag-card" style="margin-top:12px;">
        <div class="sd-sub-head"><strong>My Book &amp; Watchlist Check</strong><span class="idx-chip ${ftBadge}">${esc(ftTone)}</span></div>
        <ul class="sw-chk-list">
          ${chkRow(newSetupsCount > 0, `Setups radar: <strong>${newSetupsCount} NEW</strong> today (${totalSetupsCount} total active 1D+1W setups)`)}
          ${chkRow(ldrOutOf10 != null && ldrOutOf10 >= 6, ldrOutOf10 != null ? `2/10 vs 6/10 rule (leaders): <strong>${ldrOutOf10}/10</strong> Top-7 sector leaders holding uptrend` : "Top-7 leader ratio unavailable")}
          ${chkRow(btOutOf10 != null && btOutOf10 >= 5, btOutOf10 != null ? `2/10 vs 6/10 rule (breakouts): <strong>${btOutOf10}/10</strong> 5-bar follow-through (${btWin}, N=${btN})` : "Breakout follow-through sample loading")}
          ${jClosedLast10.length
            ? chkRow(jWinRate >= 50, `My Journal (last ${jClosedLast10.length} closed): <strong>${jWins}W / ${jLosses}L</strong> (${jWinRate}% win rate)`)
            : `<li class="sw-chk"><span class="sw-ico" aria-hidden="true">&middot;</span><span class="hint">My Journal: log closed trades in the Journal tab to track your personal edge &amp; stop-out rate.</span></li>`}
          ${chkRow(jMissingStops.length === 0, jOpen.length
            ? `Open positions: <strong>${jOpen.length}</strong>${jMissingStops.length ? ` &middot; <span class="neg"><b>${jMissingStops.length} missing stop-loss</b></span>` : " &middot; all stops defined"}`
            : "Open positions: 0 (flat / cash)")}
        </ul>
      </div>
    `;

    host.innerHTML = `
      <section class="sec-block">
        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;" id="sdSwingContextCard">
          <div class="sd-sub-head">
            <div>
              <strong>Situational Awareness &amp; Market Context</strong>
              <span class="idx-chip ${condBadge}" style="margin-left:6px;">${esc(condLabel)}</span>
              <span class="hint" style="margin-left:6px;">${esc(ctxBasis)}</span>
            </div>
            <div class="seg-group" role="tablist" aria-label="Market context tabs">
              <button type="button" class="press seg-btn ${ctxTab === "conditions" ? "active" : ""}" data-sw-ctx="conditions">Situational awareness</button>
              <button type="button" class="press seg-btn ${ctxTab === "flow" ? "active" : ""}" data-sw-ctx="flow">Money flow</button>
              <button type="button" class="press seg-btn ${ctxTab === "ipo" ? "active" : ""}" data-sw-ctx="ipo">IPO vs Main</button>
              <button type="button" class="press seg-btn ${ctxTab === "sectors" ? "active" : ""}" data-sw-ctx="sectors">Main board sectors</button>
              <button type="button" class="press seg-btn ${ctxTab === "momentum" ? "active" : ""}" data-sw-ctx="momentum">Market momentum</button>
            </div>
          </div>
          ${ctxTab === "conditions" ? `
            ${tlHtml}
            ${emaSparkHtml}
            <div class="sw-regime-box">
              <div class="sw-regime-pills" role="group" aria-label="Market regime scale">
                <span class="sw-reg-step${condLabel === "Cautious" ? " active is-cau" : ""}">Cautious</span>
                <span class="sw-reg-step${condLabel === "Mixed" ? " active is-mix" : ""}">Mixed</span>
                <span class="sw-reg-step${condLabel === "Supportive" ? " active is-sup" : ""}">Supportive</span>
              </div>
              <p class="sw-regime-desc">${esc(condDesc)}</p>
              <div style="margin:6px 0 8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="idx-chip ${sizingCls}">Sizing guide</span>
                <span style="font-size:12.5px;font-weight:600;">${esc(sizingText)}</span>
              </div>
              <div class="sw-strip-row">
                <span class="hint">Last 10 sessions:</span>
                <span class="sw-10-strip" aria-label="Last 10 sessions regime">
                  ${last10.map((s) => {
                    const t = mapReadTone(s.read);
                    const emaTip = (s.p10_ema != null && s.p20_ema != null) ? `${s.p10_ema}% >10EMA · ${s.p20_ema}% >20EMA` : "EMA pending";
                    return `<i class="sw-sq ${t.cls}" title="${esc(s.label || s.date)}: ${esc(t.lbl)} (${esc(emaTip)})"></i>`;
                  }).join("")}
                </span>
                <span class="hint">${streakSame ? `${esc(condLabel)} for ${streakSame} session${streakSame === 1 ? "" : "s"} in a row` : `Current read: ${esc(condLabel)}`}</span>
              </div>
            </div>

            ${myBookHtml}

            <div class="sw-diag-grid" style="margin-top:12px;">
              <div class="card-frame sd-panel-pad sw-diag-card">
                <div class="sd-sub-head"><strong>Trend &amp; Index Check</strong><span class="idx-chip ${condBadge}">${esc(condLabel)}</span></div>
                <ul class="sw-chk-list">
                  ${chkRow(midOk, midIdx ? `Nifty Midcap 100: 1M ${fmtPct(midIdx.ret_1m_pct)} · ${fmtNum(midIdx.under_high_pct, 1)}% off 52W high` : "Nifty Midcap 100 data unavailable")}
                  ${chkRow(smlOk, smlIdx ? `Nifty Smallcap 100: 1M ${fmtPct(smlIdx.ret_1m_pct)} · ${fmtNum(smlIdx.under_high_pct, 1)}% off 52W high` : "Nifty Smallcap 100 data unavailable")}
                  ${chkRow(topLdrPct >= 60, `Top-7 sector leaders holding uptrend: ${topLdrPassed}/${topLdrTotal} (${topLdrPct}%)`)}
                  ${chkRow(Number(btStats.win_rate_5b_pct || 0) >= 50, btN ? `Tight-Coil 5-bar track record: ${btWin} win rate (${btN} evaluated signals)` : "Track record sample loading")}
                </ul>
              </div>
              <div class="card-frame sd-panel-pad sw-diag-card">
                <div class="sd-sub-head"><strong>Breadth &amp; Participation Check</strong><span class="idx-chip ${condBadge}">${esc(condLabel)}</span></div>
                <ul class="sw-chk-list">
                  ${chkRow(p10Val != null && p10Val >= 50, p10Val != null ? `${fmtNum(p10Val, 1)}% of tracked liquid stocks above 10 EMA${fmtEmaDelta(p10D1, p10D3)}` : "10 EMA breadth pending refresh")}
                  ${chkRow(p20Val != null && p20Val >= 50, p20Val != null ? `${fmtNum(p20Val, 1)}% of tracked liquid stocks above 20 EMA${fmtEmaDelta(p20D1, p20D3)}` : "20 EMA breadth pending refresh")}
                  ${chkRow(n1Val >= 0, `1M net highs vs lows: ${n1Val > 0 ? "+" : ""}${n1Val} (${rdToday.h1 ?? 0} highs / ${rdToday.l1 ?? 0} lows)`)}
                  ${chkRow((Number(rdToday.h52 ?? 0) - Number(rdToday.l52 ?? 0)) >= 0, `52W highs vs lows: ${rdToday.h52 ?? 0} highs / ${rdToday.l52 ?? 0} lows`)}
                  ${chkRow(thrustVal > 0, `20-session thrust (25%+ movers net): ${thrustVal > 0 ? "+" : ""}${thrustVal}`)}
                </ul>
              </div>
            </div>

            <div class="card-frame sd-panel-pad" style="margin-top:12px;">
              <div class="sd-sub-head"><strong>Market Breadth &amp; Trend Readings</strong><span class="hint">Close-basis snapshot</span></div>
              <div class="table-scroll" style="margin-top:8px;">
                <table class="sd-flow-tbl">
                  <tbody>
                    <tr><td>Stocks above 10 EMA</td><td class="r num"><strong>${p10Val != null ? `${fmtNum(p10Val, 1)}%` : "—"}</strong>${fmtEmaDelta(p10D1, p10D3)}</td></tr>
                    <tr><td>Stocks above 20 EMA</td><td class="r num"><strong>${p20Val != null ? `${fmtNum(p20Val, 1)}%` : "—"}</strong>${fmtEmaDelta(p20D1, p20D3)}</td></tr>
                    <tr><td>1-month fresh highs vs lows</td><td class="r num ${n1Val >= 0 ? "pos" : "neg"}"><strong>${n1Val > 0 ? "+" : ""}${n1Val}</strong> (${rdToday.h1 ?? 0} / ${rdToday.l1 ?? 0})</td></tr>
                    <tr><td>52-week fresh highs vs lows</td><td class="r num"><strong>${rdToday.h52 ?? 0}</strong> / ${rdToday.l52 ?? 0}</td></tr>
                    <tr><td>20-session momentum thrust</td><td class="r num ${thrustVal >= 0 ? "pos" : "neg"}"><strong>${thrustVal > 0 ? "+" : ""}${thrustVal}</strong></td></tr>
                    <tr><td>Top-7 sector leaders in uptrend</td><td class="r num"><strong>${topLdrPct}%</strong> (${topLdrPassed}/${topLdrTotal})</td></tr>
                    ${flowData && flowData.leader ? `<tr><td>Leading market-cap segment</td><td class="r"><strong>${esc(flowData.leader)}</strong></td></tr>` : ""}
                    ${btN ? `<tr><td>Breakout 5-bar win rate (sample N=${btN})</td><td class="r num"><strong>${btWin}</strong></td></tr>` : ""}
                  </tbody>
                </table>
              </div>
            </div>

            ${last20.length ? `
              <div class="card-frame sd-panel-pad" style="margin-top:12px;">
                <div class="sd-sub-head">
                  <strong>20-Session Thrust (Net 25%+ Movers)</strong>
                  <span class="hint">${esc(last20[0].label || last20[0].date)} &rarr; ${esc(last20[last20.length - 1].label || last20[last20.length - 1].date)}</span>
                </div>
                <div class="sw-thrust-chart" role="img" aria-label="20-session net momentum thrust bar chart">
                  ${last20.map((s) => {
                    const v = Number(s.thrust || 0);
                    const hPct = Math.max(6, Math.min(100, Math.round((Math.abs(v) / maxAbsThr) * 100)));
                    const emaTip = (s.p10_ema != null && s.p20_ema != null) ? `>10EMA ${s.p10_ema}% · >20EMA ${s.p20_ema}%` : "EMA pending";
                    return `<div class="sw-bar-col" title="${esc(s.label || s.date)}: Thrust ${v > 0 ? "+" : ""}${v} · ${esc(emaTip)}">
                      <span class="sw-bar ${v >= 0 ? "is-pos" : "is-neg"}" style="height:${hPct}%"></span>
                    </div>`;
                  }).join("")}
                </div>
              </div>` : ""}
          ` : ctxTab === "momentum" ? (() => {
            if (!mmData || !Array.isArray(mmData.series_30d) || !mmData.series_30d.length) {
              return `<div style="margin-top:10px;">
                <strong>TradeMatrix Momentum Reading: ${momScore}/100</strong>
                <p class="hint" style="margin:4px 0 8px;">Derived from 10 EMA (${p10Val != null ? `${fmtNum(p10Val, 1)}%` : "—"}), 20 EMA (${p20Val != null ? `${fmtNum(p20Val, 1)}%` : "—"}), session thrust (${thrustVal}), and 1M net highs-lows (${n1Val}).</p>
                <button type="button" class="press btn-sm" id="swJumpToolsBtn">Open Position Size Calculator &rarr;</button>
              </div>`;
            }
            const s30 = mmData.series_30d;
            const usePct = mmData.active_metric === "mm_up_pct" && mmData.mm_up_pct != null;
            const metricKey = usePct ? "mm_up_pct" : "mm";
            const mmNow = usePct
              ? (Number.isFinite(Number(mmData.mm_up_pct)) ? Number(mmData.mm_up_pct) : null)
              : (mmData.mm_today != null && Number.isFinite(Number(mmData.mm_today)) ? Number(mmData.mm_today) : null);
            const brE10Now = mmData.breadth_ema10 != null && Number.isFinite(Number(mmData.breadth_ema10)) ? Number(mmData.breadth_ema10) : null;
            const brE20Now = mmData.breadth_ema20 != null && Number.isFinite(Number(mmData.breadth_ema20)) ? Number(mmData.breadth_ema20) : null;
            const hasMmEma = brE10Now != null && brE20Now != null;
            const brNow = hasMmEma
              ? ((brE10Now + brE20Now) / 200.0)
              : (mmData.breadth != null && Number.isFinite(Number(mmData.breadth)) ? Number(mmData.breadth) : null);
            const brLabel = brNow == null ? "N/A" : brNow >= 0.60 ? "Strong" : brNow >= 0.45 ? "Mixed" : "Weak";
            const regimeName = mmData.zone || "N/A";
            const zHealthy = usePct ? 5.28 : 15.0;
            const zCautious = usePct ? 3.71 : 9.5;
            const regimeCls = mmNow == null ? "is-mix" : mmNow >= zHealthy ? "is-sup" : mmNow >= zCautious ? "is-mix" : "is-cau";

            const baseMinMax = usePct ? 10 : 30;
            const maxMm = Math.max(baseMinMax, ...s30.map((d) => Number(d[metricKey] || 0))) + (usePct ? 1 : 2);
            const svgW = 720;
            const svgH = 210;
            const padL = 12;
            const padR = 14;
            const padT = 10;
            const padB = 26;
            const plotW = svgW - padL - padR;
            const plotH = svgH - padT - padB;
            const yP = (v) => padT + ((maxMm - Math.max(0, Math.min(maxMm, v))) / maxMm) * plotH;
            const xP = (i) => (s30.length <= 1 ? padL : padL + (i / (s30.length - 1)) * plotW);

            const bands = usePct ? [
              { lo: 6.59, hi: maxMm, fill: "rgba(234, 148, 70, 0.34)" },
              { lo: 5.28, hi: 6.59, fill: "rgba(110, 198, 154, 0.30)" },
              { lo: 4.88, hi: 5.28, fill: "rgba(120, 180, 232, 0.28)" },
              { lo: 3.71, hi: 4.88, fill: "rgba(232, 130, 130, 0.28)" },
              { lo: 0, hi: 3.71, fill: "rgba(160, 160, 155, 0.20)" },
            ] : [
              { lo: 25.0, hi: maxMm, fill: "rgba(234, 148, 70, 0.34)" },
              { lo: 15.0, hi: 25.0, fill: "rgba(110, 198, 154, 0.30)" },
              { lo: 12.0, hi: 15.0, fill: "rgba(120, 180, 232, 0.28)" },
              { lo: 9.5, hi: 12.0, fill: "rgba(232, 130, 130, 0.28)" },
              { lo: 0, hi: 9.5, fill: "rgba(160, 160, 155, 0.20)" },
            ];
            const pts = s30.map((d, i) => `${xP(i).toFixed(1)},${yP(Number(d[metricKey] || 0)).toFixed(1)}`).join(" ");
            const labelIdxs = [0, 5, 11, 17, 23, s30.length - 1].filter((v, idx, a) => v >= 0 && v < s30.length && a.indexOf(v) === idx);

            const mmSvg = `
              <svg viewBox="0 0 ${svgW} ${svgH}" class="sw-flow-svg" role="img" aria-label="30-session Market Momentum chart">
                ${bands.map((b) => {
                  const y1 = yP(b.hi);
                  const y2 = yP(b.lo);
                  return `<rect x="${padL}" y="${y1.toFixed(1)}" width="${plotW}" height="${Math.max(0, y2 - y1).toFixed(1)}" fill="${b.fill}" />`;
                }).join("")}
                <polyline fill="none" stroke="var(--ink, #111)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
                ${labelIdxs.map((idx) => {
                  const d = s30[idx];
                  const val = d[metricKey];
                  const cx = xP(idx);
                  const cy = yP(Number(val || 0));
                  return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.8" fill="var(--ink, #111)" />
                    <text x="${cx.toFixed(1)}" y="${Math.max(12, cy - 6).toFixed(1)}" text-anchor="${idx === 0 ? "start" : idx === s30.length - 1 ? "end" : "middle"}" font-size="10" font-weight="700" fill="var(--ink, #111)">${fmtNum(val, 1)}${usePct ? "%" : ""}</text>
                    <text x="${cx.toFixed(1)}" y="${svgH - 6}" text-anchor="${idx === 0 ? "start" : idx === s30.length - 1 ? "end" : "middle"}" font-size="10" fill="var(--ink-3)">${esc(String(d.date || "").slice(5))}</text>`;
                }).join("")}
              </svg>
            `;

            const last7 = Array.isArray(mmData.last_7d) ? mmData.last_7d : s30.slice(-7);
            const fmtShortD = (ymd) => {
              if (!ymd) return "";
              const dt = new Date(`${ymd}T00:00:00Z`);
              return Number.isNaN(dt.getTime()) ? ymd : dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
            };

            return `
              <div class="sw-mm-top">
                <div>
                  <div class="eyebrow">MARKET MOMENTUM &middot; 30-SESSION VIEW &middot; CLOSE-BASIS</div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:4px 0 6px;">
                    <span class="sw-glance-pill">${esc(mmData.zone || "N/A")}</span>
                    <span class="sw-glance-pill">${esc(mmData.zone_note || "")}</span>
                  </div>
                  <div class="eyebrow">${usePct ? "MM% TODAY (10D AVG % OF 4.5%+ MOVERS)" : "MM TODAY (10D SUM OF 4.5%+ MOVERS &divide; 100)"}</div>
                  <div class="sw-mm-big">${fmtNum(mmNow, 2)}${usePct ? "%" : ""}</div>
                </div>
                <div class="sw-mm-regime-box ${regimeCls}">
                  <div class="eyebrow">NEXT-SESSION CONTEXT</div>
                  <div class="sw-mm-regime-title">${esc(regimeName)}</div>
                  <div class="hint">${esc(mmData.zone_note || "")}</div>
                </div>
              </div>

              <div class="sw-mm-chart-wrap">
                ${mmSvg}
              </div>

              <div class="sw-mm-zones">
                <span class="eyebrow">ZONES</span>
                ${usePct ? `
                  <span class="sw-z-pill" style="background:rgba(234,148,70,0.34)">6.59%+</span>
                  <span class="sw-z-pill" style="background:rgba(110,198,154,0.30)">5.28&ndash;6.59%</span>
                  <span class="sw-z-pill" style="background:rgba(120,180,232,0.28)">4.88&ndash;5.28%</span>
                  <span class="sw-z-pill" style="background:rgba(232,130,130,0.28)">3.71&ndash;4.88%</span>
                  <span class="sw-z-pill" style="background:rgba(160,160,155,0.20)">below 3.71%</span>
                ` : `
                  <span class="sw-z-pill" style="background:rgba(234,148,70,0.34)">25+</span>
                  <span class="sw-z-pill" style="background:rgba(110,198,154,0.30)">15&ndash;25</span>
                  <span class="sw-z-pill" style="background:rgba(120,180,232,0.28)">12&ndash;15</span>
                  <span class="sw-z-pill" style="background:rgba(232,130,130,0.28)">9.5&ndash;12</span>
                  <span class="sw-z-pill" style="background:rgba(160,160,155,0.20)">below 9.5</span>
                `}
              </div>

              <div class="sw-mm-flat-note">
                ${(() => {
                  if (!usePct) {
                    return `If the market stays flat tomorrow, MM will be about <strong>${fmtNum(mmData.if_flat, 2)}</strong>.`;
                  }
                  const valid9 = s30.slice(-9);
                  if (valid9.length === 9 && valid9.every((x) => Number.isFinite(Number(x.up_45)) && Number(x.valid_stocks) > 0)) {
                    const sumPct = valid9.reduce((acc, x) => acc + (Number(x.up_45) / Number(x.valid_stocks)) * 100, 0);
                    return `If the market stays flat tomorrow, MM% will be about <strong>${(sumPct / 10).toFixed(2)}%</strong> (raw MM count: ${fmtNum(mmData.if_flat, 2)} vs ${fmtNum(mmData.mm_today, 2)} today).`;
                  }
                  return `If the market stays flat tomorrow, raw MM count will be about <strong>${fmtNum(mmData.if_flat, 2)}</strong> (vs ${fmtNum(mmData.mm_today, 2)} today).`;
                })()}
              </div>

              <div class="sw-mm-stats">
                <div class="sw-mm-stat-card">
                  <div class="eyebrow">52W HIGHS</div>
                  <div class="sw-mm-stat-val">${fmtNum(mmData.pct_52wh, 2)}%</div>
                </div>
                <div class="sw-mm-stat-card">
                  <div class="eyebrow">52W LOWS</div>
                  <div class="sw-mm-stat-val">${fmtNum(mmData.pct_52wl, 2)}%</div>
                </div>
                <div class="sw-mm-stat-card">
                  <div class="eyebrow">BREADTH (&gt;10 / &gt;20 EMA)</div>
                  <div class="sw-mm-stat-val">${hasMmEma ? `${brE10Now.toFixed(1)}% / ${brE20Now.toFixed(1)}%` : "—"}</div>
                </div>
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div style="margin-bottom:6px;">
                  <strong>Profit booking</strong>
                </div>
                <div style="margin-bottom:8px;">
                  <span class="sw-pb-pill"><span class="sw-pb-dot ${brNow >= 0.60 ? "is-sup" : brNow >= 0.45 ? "is-mix" : "is-cau"}"></span>${hasMmEma ? "10/20 EMA " : ""}Breadth ${fmtNum(brNow, 2)} &middot; ${brNow >= 0.60 ? "Strong: trail winners" : brNow >= 0.45 ? "Mixed: scale gradually" : "Weak: book fast"}</span>
                </div>
                <div class="sw-pb-rows">
                  ${brNow < 0.45
                    ? `<div class="sw-pb-row">&rarr; Book 50% at 2R to 5R.</div>
                       <div class="sw-pb-row">&rarr; Trail the other 50% on the 10 EMA.</div>`
                    : brNow < 0.60
                      ? `<div class="sw-pb-row">&rarr; Book 30%&ndash;50% at 3R to 5R.</div>
                         <div class="sw-pb-row">&rarr; Trail the remaining size on the 10 or 21 EMA.</div>`
                      : `<div class="sw-pb-row">&rarr; Scale partial profits into strength at 4R+.</div>
                         <div class="sw-pb-row">&rarr; Trail the core position on the 10 or 21 EMA.</div>`}
                </div>
                <div style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span class="hint">Educational framework only, not financial advice.</span>
                  <button type="button" class="press btn-sm" id="swJumpToolsBtn">Open Position Size Calculator &rarr;</button>
                </div>
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>Last ${last7.length} days</strong>
                  <span class="hint">Data to ${esc(mmData.asof)} close</span>
                </div>
                <div class="table-scroll">
                  <table class="sd-flow-tbl">
                    <thead><tr><th>DATE</th><th class="r">MM</th><th class="r">4.5%+</th><th class="r">IF FLAT</th><th class="r">&gt;10E / &gt;20E</th><th class="r">52WH %</th><th class="r">52WL %</th></tr></thead>
                    <tbody>
                      ${last7.map((d, idx) => `
                        <tr class="${idx === last7.length - 1 ? "is-lead" : ""}">
                          <td><strong>${esc(fmtShortD(d.date))}</strong></td>
                          <td class="r num">${fmtNum(d.mm, 2)}</td>
                          <td class="r num">${esc(d.up_45)}</td>
                          <td class="r num">${fmtNum(d.if_flat, 2)}</td>
                          <td class="r num">${(d.breadth_ema10 != null && d.breadth_ema20 != null) ? `${fmtNum(d.breadth_ema10, 1)}% / ${fmtNum(d.breadth_ema20, 1)}%` : "—"}</td>
                          <td class="r num">${fmtNum(d.pct_52wh, 2)}</td>
                          <td class="r num">${fmtNum(d.pct_52wl, 2)}</td>
                        </tr>`).join("")}
                    </tbody>
                  </table>
                </div>
              </div>
            `;
          })() : ctxTab === "sectors" ? (() => {
            const topSecs = Array.isArray(sectorsData?.top_sectors) ? sectorsData.top_sectors : [];
            const top5 = topSecs.slice(0, 5);
            const top5Set = new Set(top5.map((x) => x.sector));
            const allInds = Array.isArray(leadersData?.groups?.industries) ? leadersData.groups.industries : [];
            const rsStocks = rsData?.stocks || {};

            // Map symbols in active Tight-Coil setups
            const setupInfoBySym = new Map();
            [...(dailyData.setups || []), ...(weeklyData.setups || [])].forEach((r) => {
              const s = String(r.sym || r.symbol || "").toUpperCase();
              if (s && !setupInfoBySym.has(s)) {
                setupInfoBySym.set(s, {
                  sym: s,
                  sector: r.sector || sectorsData?.lookup_by_symbol?.[s]?.sector || "Unclassified",
                  rs: rsStocks[s]?.rs ?? r.rs ?? null,
                  tag: r.setup_type || r.tag || "setup",
                });
              }
            });

            const chipHtml = (sym, extraMeta) => {
              const st = setupInfoBySym.get(sym);
              const rsVal = st?.rs ?? rsStocks[sym]?.rs ?? null;
              const tagStr = st ? ` &middot; &#10003; ${esc(st.tag)}` : "";
              return `<button type="button" class="press btn-sm sw-sec-chip" data-sd-sym="${esc(sym)}"><strong>${esc(sym)}</strong>${rsVal != null ? ` <span class="sw-rs-tag">RS ${esc(rsVal)}</span>` : ""}${tagStr}${extraMeta ? ` <span class="hint">${extraMeta}</span>` : ""}</button>`;
            };

            // Outside Top 5 setups
            const outSetups = Array.from(setupInfoBySym.values())
              .filter((r) => !top5Set.has(r.sector))
              .sort((a, b) => Number(b.rs || 0) - Number(a.rs || 0))
              .slice(0, 15);

            // Outside Top 5 other momentum leaders (RS >= 90 not in setups)
            const outLeaders = Object.entries(rsStocks)
              .filter(([sym, info]) => {
                const sec = info?.sector || sectorsData?.lookup_by_symbol?.[sym]?.sector || "";
                return Number(info?.rs || 0) >= 90 && !top5Set.has(sec) && !setupInfoBySym.has(sym);
              })
              .sort((a, b) => Number(b[1].rs || 0) - Number(a[1].rs || 0))
              .slice(0, 15);

            // Categorize all industries for "All groups at a glance"
            const topBySec = new Map(topSecs.map((x) => [x.sector, x]));
            const hotGroups = [];
            const earlyGroups = [];
            const quietGroups = [];
            const seenNames = new Set();

            const addGroup = (name, count, rsAvg, rankDelta, allRed, ret1w) => {
              if (!name || seenNames.has(name)) return;
              seenNames.add(name);
              const item = { name, count, rsAvg, rankDelta, allRed, ret1w };
              if (top5Set.has(name) || Number(rsAvg || 0) >= 62) {
                hotGroups.push(item);
              } else if (Number(rsAvg || 0) >= 50 || topBySec.has(name)) {
                earlyGroups.push(item);
              } else {
                quietGroups.push(item);
              }
            };

            topSecs.forEach((s) => addGroup(s.sector, s.leaders_passed, s.score, s.rank_delta, false, s.ret_1w_pct));
            allInds.forEach((g) => addGroup(g.name, g.up_count, g.rs_avg, 0, g.all_red, g.ret_1w_pct));

            // 3-column summary: Strong & Supported | Watchlist | Weak / Fading
            const strongPlan = top5.filter((s) => s.support_level === "strong" || s.support_level === "some");
            const watchPlan = [
              ...topSecs.filter((s) => s.support_level === "thin" && Number(s.rank_delta || 0) >= 0),
              ...earlyGroups.slice(0, 3).map((g) => ({ sector: g.name, note: "early momentum, watch for broader participation" })),
            ].slice(0, 4);
            const weakPlan = [
              ...topSecs.filter((s) => Number(s.rank_delta || 0) <= -2).map((s) => ({ sector: s.sector, note: `rank slipped (was #${s.was_rank}, now #${s.rank})` })),
              ...allInds.filter((g) => g.all_red || Number(g.ret_1w_pct || 0) <= -2.0).slice(0, 3).map((g) => ({ sector: g.name, note: `weak 1W (${fmtNum(g.ret_1w_pct, 1)}%), broad selling` })),
            ].slice(0, 4);

            return `
              <div class="sw-ctx-strips">
                <div class="sw-ctx-strip">
                  <span><strong>Market: ${esc(condLabel)}</strong> &middot; <span class="hint">${esc(condDesc)}</span></span>
                  <button type="button" class="press btn-sm" data-sw-jump-ctx="conditions">See Situational awareness</button>
                </div>
                ${ipoData ? `
                  <div class="sw-ctx-strip">
                    <span><strong>IPO vs Main board: ${esc(ipoData.verdict)}</strong> &middot; <span class="hint">Score ${Number(ipoData.score_3d) > 0 ? "+" : ""}${fmtNum(ipoData.score_3d, 2)} (${esc(ipoData.ipo_wins)} IPO / ${esc(ipoData.main_wins)} Main)</span></span>
                    <button type="button" class="press btn-sm" data-sw-jump-ctx="ipo">See IPO vs Main</button>
                  </div>` : ""}
                <div><button type="button" class="press btn-sm" id="swJumpPlanBtn">&darr; Jump to today&rsquo;s sector summary</button></div>
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>Top momentum groups (Top 5)</strong>
                  <span class="hint">Close-basis &middot; ${esc(sectorsData?.asof || "-")}</span>
                </div>
                <p class="hint" style="margin:0 0 10px;">The industries holding the strongest Tight-Coil sector scores and breadth right now.</p>
                <div class="sw-mbs-list">
                  ${top5.map((s) => {
                    const stks = Array.isArray(s.stocks) ? s.stocks.slice(0, 6) : [];
                    return `
                      <div class="sw-mbs-card">
                        <div class="sw-mbs-head">
                          <span class="sw-mbs-rank">${esc(s.rank)}</span>
                          <strong>${esc(s.sector)}</strong>
                          <span class="idx-chip bg-mint">&#9650; Hot</span>
                          <span class="hint">${esc(s.streak || "")}</span>
                        </div>
                        <p class="sw-mbs-desc">${esc(s.leaders_passed)} of ${esc(s.leaders_total)} tracked stocks are momentum leaders; ${esc(s.in_setup_count)} in a Tight-Coil setup right now. 1W ${Number(s.ret_1w_pct) > 0 ? "+" : ""}${fmtNum(s.ret_1w_pct, 1)}% &middot; 1M ${Number(s.ret_1m_pct) > 0 ? "+" : ""}${fmtNum(s.ret_1m_pct, 1)}%.</p>
                        <div class="hint" style="margin-bottom:8px;">Broad support: <strong>${esc(s.support_level)}</strong> (${esc(s.support_text)})</div>
                        <div class="sd-chip-wrap">
                          <span class="hint" style="align-self:center;margin-right:4px;">Leaders to watch:</span>
                          ${stks.length ? stks.map((st) => chipHtml(st.s || st.sym)).join("") : `<span class="hint">No qualifying leaders listed</span>`}
                        </div>
                      </div>`;
                  }).join("")}
                </div>
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>Momentum stocks outside the Top 5</strong>
                  <span class="hint">So strong individual charts aren&rsquo;t missed</span>
                </div>
                <div style="margin-top:6px;">
                  <strong style="font-size:13px;">In a Tight-Coil setup now (${outSetups.length})</strong>
                  ${outSetups.length ? `
                    <div class="sd-chip-wrap" style="margin-top:6px;">
                      ${outSetups.map((r) => chipHtml(r.sym, esc(r.sector))).join("")}
                    </div>` : `<div class="hint" style="margin-top:4px;">No active setups outside the Top 5 industries right now.</div>`}
                </div>
                ${outLeaders.length ? `
                  <details style="margin-top:10px;">
                    <summary class="hint" style="cursor:pointer;">Other RS &ge; 90 leaders outside Top 5 (${outLeaders.length}) &ndash; show</summary>
                    <div class="sd-chip-wrap" style="margin-top:8px;">
                      ${outLeaders.map(([sym, info]) => chipHtml(sym, esc(info.sector || ""))).join("")}
                    </div>
                  </details>` : ""}
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>All groups at a glance</strong>
                  <span class="hint">Hot = high RS / Top 5 &middot; Early = building &middot; Quiet = lagging</span>
                </div>
                <div class="sw-glance-group">
                  <div class="sw-glance-lbl pos">&#9650; Hot (${hotGroups.length})</div>
                  <div class="sd-chip-wrap">${hotGroups.map((g) => `<span class="sw-glance-pill">${esc(g.name)} (${esc(g.count ?? 0)})${g.rankDelta >= 2 ? " &#9650;" : g.rankDelta <= -2 ? " &#9660;" : ""}</span>`).join("")}</div>
                </div>
                <div class="sw-glance-group">
                  <div class="sw-glance-lbl sw-neu-txt">&#9670; Early (${earlyGroups.length})</div>
                  <div class="sd-chip-wrap">${earlyGroups.map((g) => `<span class="sw-glance-pill">${esc(g.name)} (${esc(g.count ?? 0)})</span>`).join("")}</div>
                </div>
                ${quietGroups.length ? `
                  <details style="margin-top:8px;">
                    <summary class="hint" style="cursor:pointer;">&bull; Quiet (${quietGroups.length} groups with lower relative strength) &ndash; show</summary>
                    <div class="sd-chip-wrap" style="margin-top:6px;">${quietGroups.map((g) => `<span class="sw-glance-pill is-quiet">${esc(g.name)} (${esc(g.count ?? 0)})</span>`).join("")}</div>
                  </details>` : ""}
              </div>

              <div class="sw-diag-card" id="swSecPlan" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>Today&rsquo;s sector summary</strong>
                  <span class="hint">Grouped by breadth support &amp; rank momentum</span>
                </div>
                <div class="sw-plan-grid">
                  <div class="sw-plan-col">
                    <div class="sw-plan-title pos">&#10003; Strong &amp; supported</div>
                    ${strongPlan.length ? strongPlan.map((s) => `
                      <div class="sw-plan-item">
                        <strong>${esc(s.sector)}</strong>
                        <div class="hint">${esc(s.leaders_passed)} leaders, ${esc(s.in_setup_count)} in setup</div>
                        <div class="sd-chip-wrap" style="margin-top:4px;">${(s.stocks || []).slice(0, 3).map((st) => chipHtml(st.s || st.sym)).join("")}</div>
                      </div>`).join("") : `<div class="hint">No groups currently meet strong/some criteria.</div>`}
                  </div>
                  <div class="sw-plan-col">
                    <div class="sw-plan-title sw-neu-txt">&#9670; Watchlist</div>
                    ${watchPlan.length ? watchPlan.map((w) => `
                      <div class="sw-plan-item">
                        <strong>${esc(w.sector)}</strong>
                        <div class="hint">${esc(w.note || "thin support; only leaders moving")}</div>
                      </div>`).join("") : `<div class="hint">None today.</div>`}
                  </div>
                  <div class="sw-plan-col">
                    <div class="sw-plan-title neg">&#10005; Weak / fading</div>
                    ${weakPlan.length ? weakPlan.map((w) => `
                      <div class="sw-plan-item">
                        <strong>${esc(w.sector)}</strong>
                        <div class="hint">${esc(w.note)}</div>
                      </div>`).join("") : `<div class="hint">None today.</div>`}
                  </div>
                </div>
              </div>
            `;
          })() : ctxTab === "ipo" ? (() => {
            if (!ipoData || !Array.isArray(ipoData.tests) || !ipoData.tests.length) {
              return `<div class="hint" style="margin-top:10px;">IPO vs Main Board dataset unavailable.</div>`;
            }
            const ver = ipoData.verdict || "Even";
            const sc3 = Number(ipoData.score_3d || 0);
            const sc1 = Number(ipoData.score_today || 0);
            const headline = ver === "IPOs leading"
              ? "IPOS ARE STRONGER RIGHT NOW"
              : ver === "Main board leading"
                ? "MAIN BOARD IS STRONGER RIGHT NOW"
                : "EVEN: BOTH SIDES SIMILAR";
            const descLine = ver === "IPOs leading"
              ? "Young IPOs are showing stronger relative breadth and returns than the broader main board."
              : ver === "Main board leading"
                ? "Established main-board stocks are holding stronger relative breadth and returns than recent IPOs."
                : "Recent IPOs and main-board stocks are performing closely; compare individual setups by RS and structure.";

            const h10 = Array.isArray(ipoData.history_10d) ? ipoData.history_10d : [];
            const ipoDays = h10.filter((x) => x.verdict === "IPOs leading").length;
            const mainDays = h10.filter((x) => x.verdict === "Main board leading").length;
            const evenDays = h10.length - ipoDays - mainDays;

            const bks = ipoData.buckets || {};
            const bucketCards = [
              { title: "New IPOs", sub: `listed recently &middot; ${bks.new_ipos?.count || 0} stocks`, dot: "#c2590a", d: bks.new_ipos || {} },
              { title: "IPOs of the last year", sub: `listed earlier in the last year &middot; ${bks.year_ipos?.count || 0} stocks`, dot: "#e09f67", d: bks.year_ipos || {} },
              { title: "Main board", sub: `listed over 1 year ago &middot; ${bks.main_board?.count || 0} stocks`, dot: "#2563eb", d: bks.main_board || {} },
            ];

            const idx1m = ipoData.indexed_1m || {};
            const iDates = Array.isArray(idx1m.dates) ? idx1m.dates : [];
            const iSeries = idx1m.series || {};
            const ipoArr = Array.isArray(iSeries.ipo_stocks) ? iSeries.ipo_stocks : [];
            const mainArr = Array.isArray(iSeries.main_board) ? iSeries.main_board : [];
            const allV = [...ipoArr, ...mainArr].filter((v) => Number.isFinite(Number(v))).map(Number);
            const yMin = allV.length ? Math.floor(Math.min(...allV, 100) - 0.5) : 96;
            const yMax = allV.length ? Math.ceil(Math.max(...allV, 100) + 0.5) : 104;
            const ySpan = Math.max(1, yMax - yMin);
            const svgW = 680;
            const svgH = 200;
            const padL = 36;
            const padR = 122;
            const padT = 16;
            const padB = 26;
            const plotW = svgW - padL - padR;
            const plotH = svgH - padT - padB;
            const yP = (v) => padT + ((yMax - v) / ySpan) * plotH;
            const xP = (i, n) => (n <= 1 ? padL : padL + (i / (n - 1)) * plotW);
            const yStep = ySpan <= 5 ? 1 : ySpan <= 12 ? 2 : Math.ceil(ySpan / 5);
            const yTicks = [];
            for (let t = Math.ceil(yMin); t <= Math.floor(yMax); t += yStep) yTicks.push(t);
            if (!yTicks.includes(100) && 100 >= yMin && 100 <= yMax) yTicks.push(100);
            yTicks.sort((a, b) => a - b);
            const fmtD = (ymd) => {
              if (!ymd) return "";
              const dt = new Date(`${ymd}T00:00:00Z`);
              return Number.isNaN(dt.getTime()) ? ymd : dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
            };
            const ipoChg = ipoArr.length ? (Number(ipoArr[ipoArr.length - 1]) - 100) : 0;
            const mainChg = mainArr.length ? (Number(mainArr[mainArr.length - 1]) - 100) : 0;

            const niftyIpoArr = Array.isArray(iSeries.nifty_ipo) ? iSeries.nifty_ipo : [];
            const mid100Arr = Array.isArray(iSeries.midcap_100) ? iSeries.midcap_100 : [];
            const allLineInputs = [
              { arr: ipoArr, col: "#c2590a", name: "IPO stocks", dash: "" },
              { arr: mainArr, col: "#2563eb", name: "Main board", dash: "" },
              { arr: niftyIpoArr, col: "#c2590a", name: "Nifty IPO", dash: "5 4" },
              { arr: mid100Arr, col: "#2563eb", name: "Midcap 100", dash: "5 4" },
            ];
            const lineDefs = allLineInputs.filter((l) => l.arr.length >= 2).map((l) => {
              const chg = Number(l.arr[l.arr.length - 1]) - 100;
              const lx = xP(l.arr.length - 1, l.arr.length);
              const ly = yP(Number(l.arr[l.arr.length - 1]));
              return { ...l, lbl: `${l.name} ${chg >= 0 ? "+" : ""}${fmtNum(chg, 1)}%`, lx, ly, labelY: ly };
            });

            // Prevent overlapping end labels with minimum vertical separation
            const minGap = 15;
            const sortedLbls = [...lineDefs].sort((a, b) => a.labelY - b.labelY);
            for (let i = 1; i < sortedLbls.length; i++) {
              if (sortedLbls[i].labelY - sortedLbls[i - 1].labelY < minGap) {
                sortedLbls[i].labelY = sortedLbls[i - 1].labelY + minGap;
              }
            }
            const maxLblY = padT + plotH;
            if (sortedLbls.length && sortedLbls[sortedLbls.length - 1].labelY > maxLblY) {
              const shift = sortedLbls[sortedLbls.length - 1].labelY - maxLblY;
              sortedLbls.forEach((s) => { s.labelY -= shift; });
            }

            const hoverPayloadJson = JSON.stringify({
              dates: iDates.map(fmtD),
              padL,
              plotW,
              svgW,
              lines: lineDefs.map((l) => ({
                name: l.name,
                col: l.col,
                vals: l.arr.map((v) => Number(v)),
              })),
            }).replace(/</g, "\\u003c");

            const ipoChartSvg = iDates.length >= 2 ? `
              <div class="sw-ipo-chart-wrap" style="position:relative;width:100%;" data-ipo-hover='${hoverPayloadJson}'>
                <svg viewBox="0 0 ${svgW} ${svgH}" class="sw-flow-svg" role="img" aria-label="1-month IPO vs Main board performance starting at 100" style="display:block;width:100%;">
                  ${yTicks.map((t) => {
                    const y = yP(t).toFixed(1);
                    return `<line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}" stroke="var(--edge)" stroke-width="1" ${t === 100 ? 'stroke-dasharray="4 4" opacity="0.65"' : 'opacity="0.16"'} />
                      <text x="${padL - 7}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="var(--ink-3)">${t}</text>`;
                  }).join("")}
                  <line class="sw-ipo-crosshair" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--ink-3)" stroke-width="1" opacity="0.55" style="display:none;pointer-events:none;" />
                  ${lineDefs.map((line) => {
                    const pts = line.arr.map((v, i) => `${xP(i, line.arr.length).toFixed(1)},${yP(Number(v)).toFixed(1)}`).join(" ");
                    const tickLine = Math.abs(line.labelY - line.ly) > 1.5
                      ? `<line x1="${(line.lx + 3).toFixed(1)}" y1="${line.ly.toFixed(1)}" x2="${(line.lx + 9).toFixed(1)}" y2="${line.labelY.toFixed(1)}" stroke="${line.col}" stroke-width="1" opacity="0.6" />`
                      : "";
                    const dashAttr = line.dash ? ` stroke-dasharray="${line.dash}"` : "";
                    return `<polyline fill="none" stroke="${line.col}" stroke-width="${line.dash ? "1.8" : "2.2"}"${dashAttr} stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
                      <circle cx="${line.lx.toFixed(1)}" cy="${line.ly.toFixed(1)}" r="3.4" fill="${line.col}" />
                      ${tickLine}
                      <text x="${(line.lx + 11).toFixed(1)}" y="${(line.labelY + 3.5).toFixed(1)}" font-size="10.5" font-weight="700" fill="${line.col}">${esc(line.lbl)}</text>`;
                  }).join("")}
                  <text x="${padL}" y="${svgH - 6}" text-anchor="start" font-size="10" fill="var(--ink-3)">${esc(fmtD(iDates[0]))}</text>
                  <text x="${padL + plotW / 2}" y="${svgH - 6}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${esc(fmtD(iDates[Math.floor(iDates.length / 2)]))}</text>
                  <text x="${svgW - padR}" y="${svgH - 6}" text-anchor="end" font-size="10" fill="var(--ink-3)">${esc(fmtD(iDates[iDates.length - 1]))}</text>
                  <rect class="sw-ipo-hit" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;" />
                </svg>
                <div class="sw-ipo-tooltip" style="display:none;position:absolute;top:12px;left:12px;min-width:168px;padding:8px 10px;border-radius:10px;background:var(--surface,#fff);color:var(--ink,#111);border:2px solid var(--edge,#111);box-shadow:3px 3px 0 rgba(0,0,0,0.18);font-size:11.5px;line-height:1.45;pointer-events:none;z-index:5;"></div>
              </div>
            ` : `<div class="hint">1-month comparison series unavailable.</div>`;

            const ipoSet = new Set(Array.isArray(ipoData.ipo_symbols) ? ipoData.ipo_symbols : []);
            const setupMap = new Map();
            [...(dailyData.setups || []), ...(weeklyData.setups || [])].forEach((r) => {
              const s = String(r.sym || r.symbol || "").toUpperCase();
              if (s && ipoSet.has(s) && !setupMap.has(s)) {
                setupMap.set(s, {
                  sym: s,
                  rs: rsData?.stocks?.[s]?.rs ?? r.rs ?? null,
                  tag: r.setup_type || r.tag || "setup",
                });
              }
            });
            const ipoSetupList = Array.from(setupMap.values()).sort((a, b) => Number(b.rs || 0) - Number(a.rs || 0)).slice(0, 18);

            const idxCtxEntries = Object.entries(ipoData.index_context || {});

            const allRetTests = (ipoData.tests || []).filter((t) => String(t.label || "").includes("move"));
            const bothFalling = allRetTests.length > 0 && allRetTests.every((t) => Number(t.ipo) < 0 && Number(t.main) < 0);
            const fallbackFalling = allRetTests.length >= 2 && Number(allRetTests[allRetTests.length - 1].ipo) < 0 && Number(allRetTests[allRetTests.length - 1].main) < 0;
            const showBothFalling = bothFalling || fallbackFalling;
            const ipo2w = allRetTests.length >= 2 ? Number(allRetTests[1].ipo) : null;
            const main2w = allRetTests.length >= 2 ? Number(allRetTests[1].main) : null;
            const noteFalling = showBothFalling || (ipo2w != null && main2w != null && ipo2w < 0 && main2w < 0);

            return `
              <div class="sw-flow-banner">
                <div class="eyebrow">WHERE IS THE MOMENTUM: IPOS OR MAIN BOARD? &middot; CLOSE-BASIS</div>
                <div class="sw-flow-headline">${esc(headline)}</div>
                <div class="sw-regime-pills" role="group" aria-label="IPO vs Main board regime" style="margin-bottom:8px;">
                  <span class="sw-reg-step${ver === "Main board leading" ? " active is-main" : ""}">Main board first</span>
                  <span class="sw-reg-step${ver === "Even" ? " active is-mix" : ""}">Even: best chart</span>
                  <span class="sw-reg-step${ver === "IPOs leading" ? " active is-ipo" : ""}">IPOs first</span>
                </div>
                <p class="sw-flow-sub">${esc(descLine)}</p>
                <p class="hint" style="margin:4px 0 6px;">Breadth score ${sc3 > 0 ? "+" : ""}${fmtNum(sc3, 2)} (3-day average; today ${sc1 > 0 ? "+" : ""}${fmtNum(sc1, 2)}; above +0.50 IPOs lead, below &minus;0.50 Main board leads). IPOs led on ${esc(ipoData.ipo_wins)} of 4 tests, Main board on ${esc(ipoData.main_wins)}.</p>
                ${noteFalling ? `<div style="margin:6px 0;padding:6px 10px;border-radius:8px;border:1.5px solid #d97706;background:rgba(245,158,11,0.12);font-size:12px;font-weight:700;">&#9888; Both sides are falling. Stronger here only means falling less, so follow the Situational awareness verdict and keep your size small.</div>` : ""}
                ${h10.length ? `
                  <div class="sw-strip-row">
                    <span class="hint">Last ${h10.length} sessions:</span>
                    <span class="sw-10-strip" aria-label="Last 10 sessions IPO vs Main">
                      ${h10.map((d) => {
                        const cls = d.verdict === "IPOs leading" ? "is-ipo" : d.verdict === "Main board leading" ? "is-main" : "is-mix";
                        return `<span class="sw-sq ${cls}" title="${esc(d.date)}: ${esc(d.verdict)} (score ${d.score > 0 ? "+" : ""}${fmtNum(d.score, 2)})"></span>`;
                      }).join("")}
                    </span>
                    <span class="hint">IPOs stronger on ${ipoDays}, Main board on ${mainDays}, level on ${evenDays}.</span>
                  </div>` : ""}
                <p class="hint" style="margin:6px 0 0;">How much you trade comes from the <strong>Situational awareness</strong> verdict. This tab only tells you where to look first.</p>
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>The score: IPO stocks vs main board stocks</strong>
                  <span class="hint">Close-basis &middot; ${esc(ipoData.asof)}</span>
                </div>
                <p class="hint" style="margin:0 0 8px;">Fair test: ${esc(ipoData.ipo_count)} Young IPO stocks (&lt;1Y) vs ${esc(ipoData.main_count)} Main board stocks (listed &gt;1Y). A test is counted only when the gap exceeds day-to-day noise.</p>
                <div class="table-scroll">
                  <table class="sd-flow-tbl">
                    <thead><tr><th>TEST</th><th class="r">IPO STOCKS</th><th class="r">MAIN BOARD</th><th class="r">LEADER</th></tr></thead>
                    <tbody>
                      ${ipoData.tests.map((t) => {
                        const iVal = Number(t.ipo);
                        const mVal = Number(t.main);
                        const isRet = String(t.label).includes("move");
                        const iStr = `${isRet && iVal > 0 ? "+" : ""}${fmtNum(iVal, isRet ? 1 : 0)}${esc(t.unit || "%")}`;
                        const mStr = `${isRet && mVal > 0 ? "+" : ""}${fmtNum(mVal, isRet ? 1 : 0)}${esc(t.unit || "%")}`;
                        const wHtml = t.winner === "IPOs"
                          ? `<span class="sw-win-ipo">&#10003; IPO stocks</span>`
                          : t.winner === "Main board"
                            ? `<span class="sw-win-main">&#10003; Main board</span>`
                            : `<span class="hint">Too close</span>`;
                        return `<tr>
                          <td>${esc(t.label)}</td>
                          <td class="r num ${isRet ? (iVal >= 0 ? "pos" : "neg") : ""}">${iStr}</td>
                          <td class="r num ${isRet ? (mVal >= 0 ? "pos" : "neg") : ""}">${mStr}</td>
                          <td class="r">${wHtml}</td>
                        </tr>`;
                      }).join("")}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td><strong>Score ${sc3 > 0 ? "+" : ""}${fmtNum(sc3, 2)}</strong></td>
                        <td class="r num"><strong>${esc(ipoData.ipo_wins)}</strong></td>
                        <td class="r num"><strong>${esc(ipoData.main_wins)}</strong></td>
                        <td class="r"><strong>${esc(ver)}</strong></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                ${idxCtxEntries.length ? `<div class="hint" style="margin-top:8px;">${idxCtxEntries.map(([nm, v]) => `<strong>${esc(nm)}:</strong> 1W ${v.ret_1w_pct != null ? `${v.ret_1w_pct > 0 ? "+" : ""}${fmtNum(v.ret_1w_pct, 1)}%` : "-"}, 1M ${v.ret_1m_pct != null ? `${v.ret_1m_pct > 0 ? "+" : ""}${fmtNum(v.ret_1m_pct, 1)}%` : "-"}`).join(" &middot; ")}</div>` : ""}
              </div>

              <div class="sw-ipo-grid">
                ${bucketCards.map((c) => `
                  <div class="sw-flow-card">
                    <div class="sw-flow-card-head"><span class="sw-flow-dot" style="background:${c.dot}"></span><strong>${esc(c.title)}</strong></div>
                    <div class="hint" style="margin-bottom:8px;">${c.sub}</div>
                    <div class="sw-flow-rows">
                      <div class="sw-flow-row"><span>1 week (median)</span><span class="num ${Number(c.d.ret_1w_pct) >= 0 ? "pos" : "neg"}">${c.d.ret_1w_pct != null ? `${Number(c.d.ret_1w_pct) > 0 ? "+" : ""}${fmtNum(c.d.ret_1w_pct, 1)}%` : "&mdash;"}</span></div>
                      <div class="sw-flow-row"><span>10 days (median)</span><span class="num ${Number(c.d.ret_10d_pct) >= 0 ? "pos" : "neg"}">${c.d.ret_10d_pct != null ? `${Number(c.d.ret_10d_pct) > 0 ? "+" : ""}${fmtNum(c.d.ret_10d_pct, 1)}%` : "&mdash;"}</span></div>
                      <div class="sw-flow-row"><span>Up over 10 days</span><span class="num">${c.d.up_10d_pct != null ? `${fmtNum(c.d.up_10d_pct, 0)}%` : "&mdash;"}</span></div>
                    </div>
                  </div>`).join("")}
              </div>

              <div class="sw-flow-chart-card" style="margin-top:12px;">
                <strong>Last 1 month: who is rising faster?</strong>
                <div class="hint" style="margin:2px 0 8px;">Average tracked stock on each side, starting at 100.</div>
                <div class="sw-flow-legend">
                  <span class="sw-flow-leg-item"><span class="sw-flow-dot" style="background:#c2590a"></span>IPO stocks</span>
                  <span class="sw-flow-leg-item"><span class="sw-flow-dot" style="background:#2563eb"></span>Main board stocks</span>
                  ${(Array.isArray(iSeries.nifty_ipo) && iSeries.nifty_ipo.length >= 2) ? `<span class="sw-flow-leg-item"><span style="display:inline-block;width:14px;border-top:2px dashed #c2590a;"></span>Nifty IPO (index)</span>` : ""}
                  ${(Array.isArray(iSeries.midcap_100) && iSeries.midcap_100.length >= 2) ? `<span class="sw-flow-leg-item"><span style="display:inline-block;width:14px;border-top:2px dashed #2563eb;"></span>Midcap (MIDCAPETF)</span>` : ""}
                </div>
                ${ipoChartSvg}
              </div>

              <div class="sw-diag-card" style="margin-top:12px;">
                <div class="sw-diag-head">
                  <strong>Young IPOs in a Tight-Coil setup now (${ipoSetupList.length})</strong>
                  <span class="hint">Click any symbol to inspect its chart</span>
                </div>
                ${ipoSetupList.length ? `
                  <div class="sd-chip-wrap" style="margin-top:8px;">
                    ${ipoSetupList.map((st) => {
                      const rsBadge = st.rs != null ? ` <span class="tc-rs-badge ${Number(st.rs) >= 80 ? "tc-rs-hi" : Number(st.rs) >= 60 ? "tc-rs-mid" : "tc-rs-lo"}">RS ${esc(Math.round(Number(st.rs)))}</span>` : "";
                      const bMap = (window.TightCoilApp && window.TightCoilApp.state && window.TightCoilApp.state.sectorMeta && window.TightCoilApp.state.sectorMeta.bandsMap) || (typeof app === "function" && app()?.state?.sectorMeta?.bandsMap) || {};
                      const bVal = bMap[st.sym];
                      const cktBadge = bVal != null && Number.isFinite(Number(bVal))
                        ? (Number(bVal) === 0 ? ` <span class="tc-ckt-badge tc-ckt-none">No ckt</span>` : ` <span class="tc-ckt-badge">Ckt ${bVal}%</span>`)
                        : "";
                      return `<button type="button" class="press btn-sm" data-sd-sym="${esc(st.sym)}" style="display:inline-flex;align-items:center;gap:5px;"><strong>${esc(st.sym)}</strong>${rsBadge}${cktBadge} <span class="hint">${esc(st.tag)}</span></button>`;
                    }).join("")}
                  </div>` : `<div class="hint" style="margin-top:6px;">No Young IPOs currently appear in the Daily or Weekly Tight-Coil setups list.</div>`}
              </div>
            `;
          })() : (() => {
            if (!flowData || !Array.isArray(flowData.segments) || !flowData.segments.length) {
              return `<div class="hint" style="margin-top:10px;">Cap-size flow dataset unavailable.</div>`;
            }
            const segColors = {
              "Large Cap": "#2563eb",
              "Mid Cap": "#d97706",
              "Small Cap": "#0d9488",
              "Micro Cap": "#a16207",
            };
            const segs = flowData.segments;
            const maxPts = flowData.max_points || 12;
            const leaderSeg = segs.find((x) => x.leading) || segs[0];
            const highlights = [];
            if (leaderSeg.best_1w) highlights.push("best 1-week move");
            if (leaderSeg.best_1m) highlights.push("best 1-month move");
            if (leaderSeg.best_uptrend) highlights.push("most stocks above the 20-day average");
            if (leaderSeg.best_share_change) highlights.push("highest turnover share gain");
            const hlText = highlights.length ? ` and had the ${highlights.join(", ")}` : "";
            const fmtShortDate = (ymd) => {
              if (!ymd) return "";
              const d = new Date(`${ymd}T00:00:00Z`);
              if (Number.isNaN(d.getTime())) return ymd;
              return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
            };

            const idx1m = flowData.indexed_1m || {};
            const idxDates = Array.isArray(idx1m.dates) ? idx1m.dates : [];
            const idxSeries = idx1m.series || {};
            const allIdxVals = Object.values(idxSeries).flat().filter((v) => Number.isFinite(Number(v))).map(Number);
            const yMinRaw = allIdxVals.length ? Math.min(...allIdxVals, 100) : 96;
            const yMaxRaw = allIdxVals.length ? Math.max(...allIdxVals, 100) : 104;
            const yMin = Math.floor(yMinRaw - 0.5);
            const yMax = Math.ceil(yMaxRaw + 0.5);
            const ySpan = Math.max(1, yMax - yMin);
            const svgW = 460;
            const svgH = 195;
            const padL = 34;
            const padR = 14;
            const padT = 12;
            const padB = 26;
            const plotW = svgW - padL - padR;
            const plotH = svgH - padT - padB;
            const yPos = (val) => padT + ((yMax - val) / ySpan) * plotH;
            const xPos = (i, n) => (n <= 1 ? padL : padL + (i / (n - 1)) * plotW);
            const yTicks = [yMin, Math.round((yMin + yMax) / 2), yMax];
            if (!yTicks.includes(100) && 100 > yMin && 100 < yMax) yTicks.push(100);
            yTicks.sort((a, b) => a - b);

            const lineChartSvg = idxDates.length >= 2 ? `
              <svg viewBox="0 0 ${svgW} ${svgH}" class="sw-flow-svg" role="img" aria-label="1-month segment performance starting at 100">
                ${yTicks.map((t) => {
                  const y = yPos(t).toFixed(1);
                  return `<line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}" stroke="var(--edge)" stroke-width="1" ${t === 100 ? 'stroke-dasharray="3 3"' : 'opacity="0.45"'} />
                    <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="var(--ink-3)">${t}</text>`;
                }).join("")}
                ${segs.map((sg) => {
                  const arr = Array.isArray(idxSeries[sg.name]) ? idxSeries[sg.name] : [];
                  if (arr.length < 2) return "";
                  const col = segColors[sg.name] || "#2563eb";
                  const pts = arr.map((v, i) => `${xPos(i, arr.length).toFixed(1)},${yPos(Number(v)).toFixed(1)}`).join(" ");
                  const lx = xPos(arr.length - 1, arr.length).toFixed(1);
                  const ly = yPos(Number(arr[arr.length - 1])).toFixed(1);
                  return `<polyline fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
                    <circle cx="${lx}" cy="${ly}" r="3" fill="${col}" />`;
                }).join("")}
                <text x="${padL}" y="${svgH - 6}" text-anchor="start" font-size="10" fill="var(--ink-3)">${esc(fmtShortDate(idxDates[0]))}</text>
                <text x="${padL + plotW / 2}" y="${svgH - 6}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${esc(fmtShortDate(idxDates[Math.floor(idxDates.length / 2)]))}</text>
                <text x="${svgW - padR}" y="${svgH - 6}" text-anchor="end" font-size="10" fill="var(--ink-3)">${esc(fmtShortDate(idxDates[idxDates.length - 1]))}</text>
              </svg>
            ` : `<div class="hint">1-month index series unavailable.</div>`;

            const weeks = Array.isArray(flowData.weekly_shares) ? flowData.weekly_shares : [];
            const stackOrder = ["Large Cap", "Mid Cap", "Small Cap", "Micro Cap"];
            const shortNames = { "Large Cap": "Large", "Mid Cap": "Mid", "Small Cap": "Small", "Micro Cap": "Micro" };
            const wSvgW = 460;
            const wSvgH = 195;
            const wPadL = 36;
            const wPadR = 72;
            const wPadT = 12;
            const wPadB = 26;
            const wPlotW = wSvgW - wPadL - wPadR;
            const wPlotH = wSvgH - wPadT - wPadB;
            const barStep = weeks.length ? wPlotW / weeks.length : 30;
            const barW = Math.max(8, Math.min(26, barStep * 0.76));

            const stackedBarSvg = weeks.length ? `
              <svg viewBox="0 0 ${wSvgW} ${wSvgH}" class="sw-flow-svg" role="img" aria-label="Weekly value traded share by cap segment">
                ${[0, 50, 100].map((pct) => {
                  const y = (wPadT + ((100 - pct) / 100) * wPlotH).toFixed(1);
                  return `<line x1="${wPadL}" y1="${y}" x2="${wSvgW - wPadR}" y2="${y}" stroke="var(--edge)" stroke-width="1" opacity="0.45" />
                    <text x="${wPadL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="var(--ink-3)">${pct}%</text>`;
                }).join("")}
                ${weeks.map((wk, wi) => {
                  const x = wPadL + wi * barStep + (barStep - barW) / 2;
                  let cum = 0;
                  const rects = stackOrder.map((nm) => {
                    const pct = Math.max(0, Number(wk.shares?.[nm] || 0));
                    const h = (pct / 100) * wPlotH;
                    const y = wPadT + wPlotH - ((cum + pct) / 100) * wPlotH;
                    const midY = y + h / 2;
                    cum += pct;
                    const col = segColors[nm] || "#2563eb";
                    const label = (wi === weeks.length - 1 && pct >= 4)
                      ? `<text x="${(wSvgW - wPadR + 6).toFixed(1)}" y="${(midY + 3).toFixed(1)}" font-size="10" font-weight="600" fill="var(--ink-2)">${shortNames[nm]} ${Math.round(pct)}%</text>`
                      : "";
                    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, h - 0.8).toFixed(1)}" fill="${col}" rx="1"><title>${esc(wk.end)} · ${esc(nm)}: ${fmtNum(pct, 1)}%</title></rect>${label}`;
                  }).join("");
                  const lastIdx = weeks.length - 1;
                  const showLbl = wi === 0 || wi === Math.floor(lastIdx / 3) || wi === Math.floor((lastIdx * 2) / 3) || wi === lastIdx;
                  const dtLbl = showLbl ? `<text x="${(x + barW / 2).toFixed(1)}" y="${wSvgH - 6}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${esc(fmtShortDate(wk.end))}</text>` : "";
                  return rects + dtLbl;
                }).join("")}
              </svg>
            ` : `<div class="hint">Weekly traded-value breakdown populates after the next sector export run.</div>`;

            const legendHtml = `
              <div class="sw-flow-legend">
                ${segs.map((sg) => `<span class="sw-flow-leg-item"><span class="sw-flow-dot" style="background:${segColors[sg.name] || "#2563eb"}"></span>${esc(sg.name.replace(" Cap", " cap"))}</span>`).join("")}
              </div>`;

            const allWeak = segs.length > 0 && segs.every((sg) => sg.trend !== "Up");
            const totalStocks = segs.reduce((acc, sg) => acc + Number(sg.count || 0), 0);
            const avgAbove20 = totalStocks > 0
              ? segs.reduce((acc, sg) => acc + Number(sg.above_20dma_pct || 0) * Number(sg.count || 0), 0) / totalStocks
              : null;
            const flowHeadline = allWeak
              ? "MONEY IS LEAVING THE MARKET"
              : `MONEY IS FLOWING INTO ${esc((leaderSeg.name || "Large Cap").toUpperCase())}S`;
            const flowSub = allWeak
              ? `Every segment is weak. ${esc(leaderSeg.name)} held up best${avgAbove20 != null ? `, but only ${Math.round(avgAbove20)}% of liquid stocks are above their 20-day average` : ""}.`
              : `${esc(leaderSeg.name)} scored ${esc(leaderSeg.points)} of ${esc(maxPts)} points${esc(hlText)}.`;

            return `
              <div class="sw-flow-banner">
                <div class="eyebrow">WHERE IS THE MONEY GOING? &middot; CLOSE-BASIS</div>
                <div class="sw-flow-headline">${flowHeadline}</div>
                <p class="sw-flow-sub">${flowSub}</p>
                <p class="hint" style="margin:2px 0 0;">Large cap = Nifty 100 &middot; Mid = Midcap 150 &middot; Small = Smallcap 250 &middot; Micro = Microcap 250.</p>
              </div>

              <div class="sw-flow-grid">
                ${segs.map((sg) => {
                  const col = segColors[sg.name] || "#2563eb";
                  const trendHtml = sg.trend === "Up"
                    ? `<span class="pos">&#10003; Up</span>`
                    : sg.trend === "Mixed"
                      ? `<span class="sw-neu-txt">Mixed</span>`
                      : `<span class="neg">&#10005; Not up</span>`;
                  const showLeadPill = Boolean(sg.leading && !allWeak);
                  return `
                    <div class="sw-flow-card${showLeadPill ? " is-leading" : ""}">
                      ${showLeadPill ? `<span class="sw-flow-lead-pill">MONEY FLOWING HERE</span>` : ""}
                      <div class="sw-flow-card-head">
                        <span class="sw-flow-dot" style="background:${col}"></span>
                        <strong>${esc(sg.name.replace(" Cap", " cap"))}</strong>
                      </div>
                      <div class="hint" style="margin-bottom:8px;">${esc(sg.points)} of ${esc(maxPts)} points &middot; ${esc(sg.count)} tracked stocks</div>
                      <div class="sw-flow-rows">
                        <div class="sw-flow-row"><span>1 week (median)</span><span class="num ${Number(sg.ret_1w_pct) >= 0 ? "pos" : "neg"}">${Number(sg.ret_1w_pct) > 0 ? "+" : ""}${fmtNum(sg.ret_1w_pct, 1)}%${sg.best_1w ? ' <span class="sw-best-pill">best</span>' : ""}</span></div>
                        <div class="sw-flow-row"><span>1 month (median)</span><span class="num ${Number(sg.ret_1m_pct) >= 0 ? "pos" : "neg"}">${Number(sg.ret_1m_pct) > 0 ? "+" : ""}${fmtNum(sg.ret_1m_pct, 1)}%${sg.best_1m ? ' <span class="sw-best-pill">best</span>' : ""}</span></div>
                        <div class="sw-flow-row"><span>In an uptrend (&gt;20-DMA)</span><span class="num">${fmtNum(sg.above_20dma_pct, 1)}%${sg.best_uptrend ? ' <span class="sw-best-pill">best</span>' : ""}</span></div>
                        <div class="sw-flow-row"><span>Share of money</span><span class="num">${sg.share_of_money_pct != null ? `${fmtNum(sg.share_of_money_pct, 1)}%` : "&mdash;"}</span></div>
                        <div class="sw-flow-row"><span>Share change (1M)</span><span class="num ${Number(sg.share_change_pts) >= 0 ? "pos" : "neg"}">${sg.share_change_pts != null ? `${Number(sg.share_change_pts) > 0 ? "+" : ""}${fmtNum(sg.share_change_pts, 1)} pts` : "&mdash;"}${sg.best_share_change ? ' <span class="sw-best-pill">best</span>' : ""}</span></div>
                        <div class="sw-flow-row"><span>Money vs last month</span><span class="num">${sg.money_vs_last_month != null ? `${fmtNum(sg.money_vs_last_month, 2)}&times;` : "&mdash;"}</span></div>
                        <div class="sw-flow-row"><span>Trend</span><span>${trendHtml}</span></div>
                      </div>
                    </div>`;
                }).join("")}
              </div>

              <div class="sw-flow-charts">
                <div class="sw-flow-chart-card">
                  <strong>Which segment is rising? Last 1 month</strong>
                  <div class="hint" style="margin:2px 0 8px;">Average stock in each segment, starting at 100.</div>
                  ${legendHtml}
                  ${lineChartSvg}
                </div>
                <div class="sw-flow-chart-card">
                  <strong>Where is the money traded? Week by week</strong>
                  <div class="hint" style="margin:2px 0 8px;">Each bar = 5 trading days of value traded (100%). A growing slice = money moving there.</div>
                  ${legendHtml}
                  ${stackedBarSvg}
                </div>
              </div>
            `;
          })()}
          <details style="margin-top:10px;"><summary class="hint" style="cursor:pointer;">How this is calculated (educational only, not SEBI-registered advice)</summary><p class="hint" style="margin-top:4px;">Conditions = Supportive when &gt;10 EMA &ge; 60%, &gt;20 EMA &ge; 60%, and 1M Net &gt; 0; Cautious when &gt;10 EMA &le; 40%, &gt;20 EMA &le; 40%, and 1M Net &lt; 0; otherwise Mixed. Momentum = 0.45&times;(avg of &gt;10 EMA% and &gt;20 EMA%) + 0.35&times;(Thrust%) + 0.20&times;(1M Net regime).</p></details>
        </div>

        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTORS SWING ENGINE &middot; CLOSE-BASIS &middot; FINAL AS OF ${esc(dailyData.asof || "-")}</div>
            <h2 class="sec-title">Swing Setups</h2>
            <p class="hint">Daily (${dailyData.count || 0}) &amp; Weekly (${weeklyData.count || 0}) setups grouped by sector &middot; <strong>Above 21 EMA only</strong>. Click any symbol to open Tight-Coil's Chart Inspector.</p>
          </div>
          <div class="card-actions">
            <label class="toggle-pill"><input type="checkbox" id="sdSwingTop7Check" ${onlyTop7 ? "checked" : ""}/><span>Top 7 Sectors Only</span></label>
            <label class="toggle-pill"><input type="checkbox" id="sdSwingDualCheck" ${dualOnly ? "checked" : ""}/><span>1D+1W Dual (${bothTfSet.size})</span></label>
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

        ${(getLocalState().swingTab === "daily" || getLocalState().swingTab === "both") ? (() => {
          const dShown = filterGroupsByDual(groupsDaily);
          const dCnt = dShown.reduce((a, g) => a + g.symbols.length, 0);
          return `<h3 class="sd-group-title">Daily Setups (${dCnt})</h3>${renderGroupCards(dShown, "1d")}`;
        })() : ""}

        ${(getLocalState().swingTab === "weekly" || getLocalState().swingTab === "both") ? (() => {
          const wShown = filterGroupsByDual(groupsWeekly);
          const wCnt = wShown.reduce((a, g) => a + g.symbols.length, 0);
          return `<h3 class="sd-group-title" style="margin-top:18px;">Weekly Setups (${wCnt})</h3>${renderGroupCards(wShown, "1w")}`;
        })() : ""}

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
    host.querySelector("#sdSwingDualCheck")?.addEventListener("change", (e) => {
      getLocalState().swingDualOnly = e.target.checked;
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
    host.querySelectorAll("[data-ipo-hover]").forEach((wrap) => {
      const hit = wrap.querySelector(".sw-ipo-hit");
      const line = wrap.querySelector(".sw-ipo-crosshair");
      const tip = wrap.querySelector(".sw-ipo-tooltip");
      if (!hit || !line || !tip) return;
      let payload = null;
      try { payload = JSON.parse(wrap.getAttribute("data-ipo-hover") || "null"); } catch (e) {}
      if (!payload || !payload.dates || payload.dates.length < 2) return;
      const n = payload.dates.length;
      const hideTip = () => {
        line.style.display = "none";
        tip.style.display = "none";
      };
      hit.addEventListener("mouseleave", hideTip);
      hit.addEventListener("mousemove", (ev) => {
        const rect = wrap.querySelector("svg").getBoundingClientRect();
        if (!rect.width) return;
        const svgX = ((ev.clientX - rect.left) / rect.width) * payload.svgW;
        const frac = Math.max(0, Math.min(1, (svgX - payload.padL) / payload.plotW));
        const idx = Math.round(frac * (n - 1));
        const cx = payload.padL + (idx / (n - 1)) * payload.plotW;
        line.setAttribute("x1", cx.toFixed(1));
        line.setAttribute("x2", cx.toFixed(1));
        line.style.display = "";
        const rows = payload.lines.map((l) => {
          const val = l.vals[idx];
          if (!Number.isFinite(val)) return "";
          const chg = val - 100;
          return `<div style="display:flex;align-items:center;gap:6px;"><span style="width:7px;height:7px;border-radius:50%;background:${l.col};flex-shrink:0;"></span><span>${esc(l.name)}: <b>${chg >= 0 ? "+" : ""}${fmtNum(chg, 1)}%</b></span></div>`;
        }).filter(Boolean).join("");
        tip.innerHTML = `<div style="font-weight:800;margin-bottom:3px;">${esc(payload.dates[idx])}</div>${rows}`;
        tip.style.display = "block";
        const pxX = (cx / payload.svgW) * rect.width;
        const placeRight = pxX < rect.width * 0.62;
        tip.style.left = placeRight ? `${Math.min(rect.width - 175, Math.max(8, pxX + 12)).toFixed(0)}px` : `${Math.max(8, pxX - 182).toFixed(0)}px`;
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
    host.querySelector("#swJumpToolsBtn")?.addEventListener("click", () => app().goTo("tools"));
    host.querySelectorAll("[data-sw-jump-ctx]").forEach((b) => {
      b.addEventListener("click", () => {
        getLocalState().swingCtxTab = b.getAttribute("data-sw-jump-ctx") || "conditions";
        renderSwingView(host);
      });
    });
    host.querySelector("#swJumpPlanBtn")?.addEventListener("click", () => {
      host.querySelector("#swSecPlan")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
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
