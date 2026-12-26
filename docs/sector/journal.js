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
  const JCFG_KEY = "tightcoil-journal-cfg";

  const JOURNAL_QUOTES = [
    { text: "Losers average losers.", author: "Paul Tudor Jones" },
    { text: "The elements of good trading are: cutting losses, cutting losses, and cutting losses.", author: "Ed Seykota" },
    { text: "Amateurs think about how much money they can make. Professionals think about how much money they could lose.", author: "Jack Schwager" },
    { text: "It's not whether you're right or wrong, it's how much money you make when you're right and how much you lose when you're wrong.", author: "George Soros" },
    { text: "Risk comes from not knowing what you're doing.", author: "Warren Buffett" },
  ];

  function loadJournalCfg() {
    try {
      const c = JSON.parse(localStorage.getItem(JCFG_KEY) || "null");
      if (c && typeof c === "object") {
        return {
          brokerage: Number.isFinite(Number(c.brokerage)) ? Number(c.brokerage) : 20,
          countCharges: c.countCharges !== false,
        };
      }
    } catch (e) {}
    return { brokerage: 20, countCharges: true };
  }

  function saveJournalCfg(cfg) {
    try { localStorage.setItem(JCFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function estimateDeliveryCharges(buyVal, sellVal, brokeragePerOrder) {
    const turn = buyVal + sellVal;
    const brok = Number(brokeragePerOrder || 0) * 2;
    const stt = turn * 0.001; // 0.1% each side on delivery
    const exch = turn * 0.0000325;
    const sebi = turn * 0.000001;
    const stamp = buyVal * 0.00015;
    const gst = (brok + exch + sebi) * 0.18;
    const dp = 15.93;
    return brok + stt + exch + sebi + stamp + gst + dp;
  }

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
    const missingStops = [];
    let totalRiskRs = 0;

    for (const t of (openTrades || [])) {
      if (!t || t.status === "Closed") continue;
      const sym = String(t.symbol || "").trim().toUpperCase();
      const entry = Number(t.entry || 0);
      const slRaw = t.stop;
      const sl = (slRaw === null || slRaw === undefined || slRaw === "") ? 0 : Number(slRaw);
      const qty = Number(t.qty || 0);
      if (!sym || entry <= 0 || qty <= 0) continue;
      const isShort = String(t.side || "Long") === "Short";
      const hasStop = Number.isFinite(sl) && sl > 0;
      let riskRs = 0;
      if (!hasStop) {
        missingStops.push({ symbol: sym, entry, qty, side: isShort ? "Short" : "Long" });
      } else {
        const riskPerShare = isShort ? Math.max(0, sl - entry) : Math.max(0, entry - sl);
        riskRs = riskPerShare * qty;
        totalRiskRs += riskRs;
      }
      const riskPct = (riskRs / acct) * 100;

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
    if (missingStops.length) {
      warnings.push(`No stop set: ${missingStops.map((m) => m.symbol).join(", ")} (risk undefined)`);
    }

    return {
      accountSize: acct,
      openCount: (openTrades || []).filter((t) => t && t.status !== "Closed").length,
      totalRiskRs: Math.round(totalRiskRs),
      totalRiskPct: Number(((totalRiskRs / acct) * 100).toFixed(2)),
      missingStops,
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
      dashboard_layout: d.dashboard_layout && typeof d.dashboard_layout === "object" ? d.dashboard_layout : null,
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
    let dashboard_layout = null;
    if (raw.dashboard_layout && typeof raw.dashboard_layout === "object" && Array.isArray(raw.dashboard_layout.tabs)) {
      const cleanTabs = raw.dashboard_layout.tabs
        .filter((t) => t && typeof t === "object" && String(t.name || "").trim() && Array.isArray(t.widgets))
        .map((t) => ({
          id: String(t.id || "").trim() || `tab_${Math.random().toString(36).slice(2, 6)}`,
          name: String(t.name).trim().slice(0, 24),
          widgets: t.widgets
            .filter((w) => w && typeof w === "object" && typeof w.type === "string" && w.type.trim())
            .map((w) => ({
              id: String(w.id || "").trim() || `w_${Math.random().toString(36).slice(2, 6)}`,
              type: String(w.type).trim().slice(0, 40),
              size: ["S", "M", "L"].includes(w.size) ? w.size : "M",
            })),
        }));
      if (cleanTabs.length) {
        dashboard_layout = {
          activeTabId: cleanTabs.some((t) => t.id === raw.dashboard_layout.activeTabId) ? raw.dashboard_layout.activeTabId : cleanTabs[0].id,
          locked: Boolean(raw.dashboard_layout.locked),
          linkedSymbol: String(raw.dashboard_layout.linkedSymbol || "PGIL").toUpperCase().slice(0, 24),
          tabs: cleanTabs,
        };
      }
    }
    if (!Array.isArray(tradesIn) && !starred && !holdings && !dashboard_layout) {
      throw new Error("Backup JSON has no recognizable trades, starred, holdings, or dashboard_layout fields");
    }
    return { schema_version: Number(raw.schema_version || 1), trades, starred, holdings, settings, dashboard_layout };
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

  function computeTradeStats(t, cfg) {
    const entry = Number(t.entry || 0);
    const sl = Number(t.stop || 0);
    const qty = Number(t.qty || 0);
    const exit = Number(t.exit || 0);
    const isShort = String(t.side || "Long") === "Short";
    const riskPerShare = isShort ? (sl - entry) : (entry - sl);
    if (t.status !== "Closed" || !entry || !exit || !qty) {
      return { pnl: null, grossPnl: null, charges: 0, rMult: null, holdDays: null };
    }
    const diff = isShort ? (entry - exit) : (exit - entry);
    const grossPnl = diff * qty;
    const buyVal = (isShort ? exit : entry) * qty;
    const sellVal = (isShort ? entry : exit) * qty;
    const charges = cfg && cfg.countCharges ? estimateDeliveryCharges(buyVal, sellVal, cfg.brokerage) : 0;
    const pnl = grossPnl - charges;
    const rMult = riskPerShare > 0 ? (diff / riskPerShare) : null;
    let holdDays = null;
    if (t.entryDate && t.exitDate) {
      const d1 = new Date(`${t.entryDate}T00:00:00Z`);
      const d2 = new Date(`${t.exitDate}T00:00:00Z`);
      if (!Number.isNaN(d1.getTime()) && !Number.isNaN(d2.getTime())) {
        holdDays = Math.max(0, Math.round((d2 - d1) / 86400000));
      }
    }
    return { pnl, grossPnl, charges, rMult, holdDays };
  }

  function renderEquityAndDrawdownSvg(closedTrades, capital, cfg) {
    if (closedTrades.length < 2) {
      return '<div class="empty-state-box">Close at least 2 trades to see your equity curve and drawdown chart.</div>';
    }
    const ordered = closedTrades.slice().sort((a, b) => String(a.exitDate || a.entryDate || "").localeCompare(String(b.exitDate || b.entryDate || "")));
    let eq = Number(capital) > 0 ? Number(capital) : 100000;
    let peak = eq;
    const pts = [{ label: "Start", eq, ddPct: 0 }];
    for (const t of ordered) {
      const st = computeTradeStats(t, cfg);
      if (st.pnl != null) {
        eq += st.pnl;
        if (eq > peak) peak = eq;
        const ddPct = peak > 0 ? ((eq - peak) / peak) * 100 : 0;
        pts.push({ label: `${t.symbol} (${st.pnl >= 0 ? "+" : ""}₹${Math.round(st.pnl).toLocaleString("en-IN")})`, eq, ddPct });
      }
    }
    if (pts.length < 3) return '<div class="empty-state-box">Close at least 2 valid trades to plot your equity curve.</div>';

    const eqVals = pts.map((p) => p.eq);
    const minE = Math.min(...eqVals);
    const maxE = Math.max(...eqVals);
    const spanE = Math.max(100, maxE - minE);
    const W = 680;
    const H1 = 150;
    const H2 = 75;
    const padX = 52;
    const padY = 14;
    const toX = (i) => padX + (i / (pts.length - 1)) * (W - padX - 18);
    const toY1 = (v) => padY + ((maxE - v) / spanE) * (H1 - padY * 2);
    const minDd = Math.min(-0.5, ...pts.map((p) => p.ddPct));
    const toY2 = (v) => 8 + ((0 - v) / Math.max(0.5, -minDd)) * (H2 - 18);

    const dEq = pts.map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY1(p.eq).toFixed(1)}`).join(" ");
    const dDd = `M${toX(0).toFixed(1)},8 ` + pts.map((p, i) => `L${toX(i).toFixed(1)},${toY2(p.ddPct).toFixed(1)}`).join(" ") + ` L${toX(pts.length - 1).toFixed(1)},8 Z`;
    const eqCol = eq >= (Number(capital) || 100000) ? "var(--up)" : "var(--down)";

    return `
      <svg viewBox="0 0 ${W} ${H1}" class="sd-eq-svg" role="img" aria-label="Capital equity curve">
        <line x1="${padX}" y1="${toY1(capital).toFixed(1)}" x2="${W - 18}" y2="${toY1(capital).toFixed(1)}" stroke="var(--ink-3)" stroke-dasharray="3 3" stroke-width="1"/>
        <text x="${padX - 6}" y="${toY1(maxE).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--ink-3)">&#8377;${Math.round(maxE / 1000)}k</text>
        <text x="${padX - 6}" y="${toY1(minE).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--ink-3)">&#8377;${Math.round(minE / 1000)}k</text>
        <path d="${dEq}" fill="none" stroke="${eqCol}" stroke-width="2.2" stroke-linejoin="round"/>
        ${pts.map((p, i) => `<circle cx="${toX(i).toFixed(1)}" cy="${toY1(p.eq).toFixed(1)}" r="3" fill="${eqCol}"><title>${esc(p.label)} | Capital: ₹${Math.round(p.eq).toLocaleString("en-IN")}</title></circle>`).join("")}
      </svg>
      <svg viewBox="0 0 ${W} ${H2}" class="sd-eq-svg" style="margin-top:6px;" role="img" aria-label="Drawdown below peak">
        <line x1="${padX}" y1="8" x2="${W - 18}" y2="8" stroke="var(--edge)" stroke-width="1"/>
        <text x="${padX - 6}" y="12" text-anchor="end" font-size="10" fill="var(--ink-3)">0%</text>
        <text x="${padX - 6}" y="${H2 - 10}" text-anchor="end" font-size="10" fill="var(--ink-3)">${minDd.toFixed(1)}%</text>
        <path d="${dDd}" fill="rgba(220, 38, 38, 0.22)" stroke="var(--down)" stroke-width="1.5"/>
      </svg>`;
  }

  function mondayOfYmd(ymd) {
    if (!ymd) return "Unknown";
    const d = new Date(`${ymd}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "Unknown";
    const day = d.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setUTCDate(d.getUTCDate() + diff);
    return d.toISOString().slice(0, 10);
  }

  function parseZerodhaCsv(text) {
    const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return [];
    const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());
    const idxSym = headers.findIndex((h) => h.includes("symbol") || h.includes("tradingsymbol"));
    const idxType = headers.findIndex((h) => h.includes("trade_type") || h === "type" || h.includes("buy/sell"));
    const idxQty = headers.findIndex((h) => h.includes("quantity") || h === "qty");
    const idxPrice = headers.findIndex((h) => h.includes("price"));
    const idxDate = headers.findIndex((h) => h.includes("trade_date") || h.includes("date"));
    const idxTime = headers.findIndex((h) => h.includes("execution_time") || h.includes("time"));
    if (idxSym < 0 || idxType < 0 || idxQty < 0 || idxPrice < 0) return [];

    const fills = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      const sym = (cols[idxSym] || "").toUpperCase();
      const side = (cols[idxType] || "").toLowerCase();
      const qty = Number(cols[idxQty] || 0);
      const price = Number(cols[idxPrice] || 0);
      const dt = idxDate >= 0 ? (cols[idxDate] || "").slice(0, 10) : "";
      const tm = idxTime >= 0 ? (cols[idxTime] || "").slice(11, 16) || (cols[idxTime] || "").slice(0, 5) : "";
      if (sym && qty > 0 && price > 0 && (side.startsWith("b") || side.startsWith("s"))) {
        fills.push({ sym, isBuy: side.startsWith("b"), qty, price, dt, tm });
      }
    }
    const bySym = new Map();
    fills.sort((a, b) => `${a.dt} ${a.tm}`.localeCompare(`${b.dt} ${b.tm}`));
    const out = [];
    for (const f of fills) {
      if (!bySym.has(f.sym)) bySym.set(f.sym, []);
      const q = bySym.get(f.sym);
      if (f.isBuy) {
        q.push(f);
      } else if (q.length) {
        const b = q.shift();
        const mQty = Math.min(b.qty, f.qty);
        out.push({
          id: `z_${f.sym}_${b.dt}_${f.dt}_${mQty}_${b.price}`,
          symbol: f.sym,
          side: "Long",
          entryDate: b.dt,
          entryTime: b.tm,
          entry: b.price,
          stop: Number((b.price * 0.95).toFixed(2)),
          target: null,
          qty: mQty,
          status: "Closed",
          exit: f.price,
          exitDate: f.dt,
          setup: "Zerodha Import",
          mistakes: "",
          notes: "Imported from CSV",
        });
      }
    }
    for (const [sym, rem] of bySym.entries()) {
      for (const b of rem) {
        out.push({
          id: `z_${sym}_${b.dt}_${b.qty}_${b.price}`,
          symbol: sym,
          side: "Long",
          entryDate: b.dt,
          entryTime: b.tm,
          entry: b.price,
          stop: Number((b.price * 0.95).toFixed(2)),
          target: null,
          qty: b.qty,
          status: "Open",
          exit: null,
          exitDate: "",
          setup: "Zerodha Import",
          mistakes: "",
          notes: "Imported open position",
        });
      }
    }
    return out;
  }

  const SAMPLE_TRADES = [
    { id: "smp_1", symbol: "KITEX", side: "Long", entryDate: "2026-11-10", entryTime: "09:45", entry: 612, stop: 585, target: 690, qty: 40, status: "Closed", exit: 688, exitDate: "2026-11-19", setup: "Tight Coil", mistakes: "", notes: "Clean breakout on volume" },
    { id: "smp_2", symbol: "ICIL", side: "Long", entryDate: "2026-11-14", entryTime: "10:15", entry: 410, stop: 392, target: 460, qty: 50, status: "Closed", exit: 446, exitDate: "2026-11-24", setup: "Pullback", mistakes: "", notes: "Bounced off 10 EMA" },
    { id: "smp_3", symbol: "INDOMIM", side: "Long", entryDate: "2026-11-21", entryTime: "09:20", entry: 325, stop: 310, target: 370, qty: 60, status: "Closed", exit: 309, exitDate: "2026-11-25", setup: "Tight Coil", mistakes: "Chased open", notes: "Stopped on gap fade" },
    { id: "smp_4", symbol: "FINEORG", side: "Long", entryDate: "2026-11-28", entryTime: "11:10", entry: 5120, stop: 4940, target: 5550, qty: 5, status: "Closed", exit: 5490, exitDate: "2026-12-05", setup: "VCP", mistakes: "", notes: "Trailed 10 EMA" },
    { id: "smp_5", symbol: "SHARDAMOTR", side: "Long", entryDate: "2026-12-03", entryTime: "14:20", entry: 2150, stop: 2070, target: 2350, qty: 12, status: "Closed", exit: 2065, exitDate: "2026-12-08", setup: "Breakout", mistakes: "Wide stop", notes: "Sector faded" },
    { id: "smp_6", symbol: "WELSPUNLIV", side: "Long", entryDate: "2026-12-06", entryTime: "10:05", entry: 182, stop: 173, target: 205, qty: 120, status: "Closed", exit: 201, exitDate: "2026-12-12", setup: "Pullback", mistakes: "", notes: "Booked partial at 2R" },
    { id: "smp_7", symbol: "SYMBIOTEC", side: "Long", entryDate: "2026-12-14", entryTime: "09:50", entry: 488, stop: 465, target: 540, qty: 40, status: "Open", exit: null, exitDate: "", setup: "Tight Coil", mistakes: "", notes: "Holding above pivot" },
    { id: "smp_8", symbol: "MINDACORP", side: "Long", entryDate: "2026-12-15", entryTime: "13:15", entry: 794, stop: 760, target: 865, qty: 25, status: "Open", exit: null, exitDate: "", setup: "VCP", mistakes: "", notes: "Auto sector leader" },
  ];

  async function renderJournalView(host) {
    host.setAttribute("data-sd-mounted", "1");
    const ls = getLocalState();
    if (ls.journalQuoteIdx == null) ls.journalQuoteIdx = 0;
    if (!ls.journalSplitTab) ls.journalSplitTab = "setup";
    const trades = loadJournal();
    const closed = trades.filter((t) => t.status === "Closed");
    const open = trades.filter((t) => t.status !== "Closed");
    const acctSize = loadAccountSize();
    const jCfg = loadJournalCfg();
    const [sectorMap, rsData, mmData] = await Promise.all([
      app()?.fetchSectorJson?.("sector_map").catch(() => null),
      app()?.fetchSectorJson?.("rs").catch(() => null),
      app()?.fetchSectorJson?.("market_momentum").catch(() => null),
    ]).catch(() => [null, null, null]);
    const usePctMm = mmData?.active_metric === "mm_up_pct" && Number.isFinite(Number(mmData?.mm_up_pct));
    const currentMm = usePctMm
      ? Number(mmData.mm_up_pct)
      : Number.isFinite(Number(mmData?.mm_today))
        ? Number(mmData.mm_today)
        : (Number.isFinite(Number(window.__tcLatestMm)) ? Number(window.__tcLatestMm) : null);

    // Cache 10 EMA per open profitable symbol from data/charts/<SYM>.json (non-blocking if missing)
    const ema10Cache = (window.__tcJournalEma10Cache = window.__tcJournalEma10Cache || {});
    const needEmaSyms = Array.from(new Set(
      loadJournal()
        .filter((t) => String(t.status || "Open") !== "Closed")
        .map((t) => String(t.symbol || "").toUpperCase())
        .filter((s) => s && !(s in ema10Cache))
    ));
    if (needEmaSyms.length) {
      await Promise.all(needEmaSyms.slice(0, 8).map(async (sym) => {
        try {
          const resp = await fetch(`data/charts/${encodeURIComponent(sym)}.json`, { cache: "no-store" });
          if (!resp.ok) { ema10Cache[sym] = null; return; }
          const doc = await resp.json();
          const tf1d = doc && doc.timeframes && (doc.timeframes["1d"] || doc.timeframes["1D"]);
          const closes = Array.isArray(tf1d?.candles)
            ? tf1d.candles.map((c) => Number(c.close)).filter(Number.isFinite)
            : Array.isArray(tf1d?.bars)
            ? tf1d.bars.map((b) => Number(b[4])).filter(Number.isFinite)
            : [];
          if (closes.length >= 10) {
            let ema = closes.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
            const k = 2 / 11;
            for (let i = 10; i < closes.length; i += 1) ema = closes[i] * k + ema * (1 - k);
            ema10Cache[sym] = Math.round(ema * 100) / 100;
          } else {
            ema10Cache[sym] = null;
          }
        } catch (e) {
          ema10Cache[sym] = null;
        }
      }));
    }
    const portRisk = computeOpenPortfolioRisk(open, acctSize, sectorMap);
    const rsStocks = (rsData && rsData.stocks) || {};
    const draft = (!getLocalState().journalEditingId && window.__tcPendingJournalDraft) ? window.__tcPendingJournalDraft : null;
    if (draft) window.__tcPendingJournalDraft = null;
    const statsList = closed.map((t) => ({ t, ...computeTradeStats(t, jCfg) }));
    const winList = statsList.filter((s) => s.pnl != null && s.pnl > 0);
    const lossList = statsList.filter((s) => s.pnl != null && s.pnl <= 0);
    const wins = winList.length;
    const grossWin = winList.reduce((a, s) => a + s.pnl, 0);
    const grossLoss = Math.abs(lossList.reduce((a, s) => a + s.pnl, 0));
    const profitFactor = grossLoss > 0 ? (grossWin / grossLoss) : (grossWin > 0 ? 99 : null);
    const avgWin = winList.length ? (grossWin / winList.length) : null;
    const avgLoss = lossList.length ? (-grossLoss / lossList.length) : null;
    const rVals = statsList.map((s) => s.rMult).filter((r) => r != null && Number.isFinite(r));
    const avgR = rVals.length ? (rVals.reduce((a, b) => a + b, 0) / rVals.length) : null;
    const netPnl = statsList.reduce((a, s) => a + (s.pnl || 0), 0);
    const expectancyRs = closed.length ? (netPnl / closed.length) : null;
    const winRate = closed.length ? (wins / closed.length) * 100 : null;

    // Max drawdown on closed equity
    let eqRun = acctSize;
    let eqPeak = acctSize;
    let maxDdRs = 0;
    let maxDdPct = 0;
    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let curStreak = 0;
    statsList.slice().sort((a, b) => String(a.t.exitDate || a.t.entryDate || "").localeCompare(String(b.t.exitDate || b.t.entryDate || ""))).forEach((s) => {
      if (s.pnl != null) {
        eqRun += s.pnl;
        if (eqRun > eqPeak) eqPeak = eqRun;
        const dd = eqPeak - eqRun;
        if (dd > maxDdRs) {
          maxDdRs = dd;
          maxDdPct = eqPeak > 0 ? (dd / eqPeak) * 100 : 0;
        }
        if (s.pnl > 0) {
          curStreak = curStreak > 0 ? curStreak + 1 : 1;
          if (curStreak > maxWinStreak) maxWinStreak = curStreak;
        } else if (s.pnl < 0) {
          curStreak = curStreak < 0 ? curStreak - 1 : -1;
          if (Math.abs(curStreak) > maxLossStreak) maxLossStreak = Math.abs(curStreak);
        }
      }
    });

    const investedNow = open.reduce((a, t) => a + (Number(t.entry || 0) * Number(t.qty || 0)), 0);
    const investedPct = acctSize > 0 ? (investedNow / acctSize) * 100 : 0;
    const quoteObj = JOURNAL_QUOTES[ls.journalQuoteIdx % JOURNAL_QUOTES.length];

    // Weekly review buckets
    const weekMap = new Map();
    statsList.forEach((s) => {
      const wk = mondayOfYmd(s.t.exitDate || s.t.entryDate);
      if (!weekMap.has(wk)) weekMap.set(wk, []);
      weekMap.get(wk).push(s);
    });
    const weeklyRows = Array.from(weekMap.entries()).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 8);

    // Setup-by-setup expectancy table
    const setupMap = new Map();
    statsList.forEach((s) => {
      const key = String(s.t.setup || "").trim() || "Untagged";
      if (!setupMap.has(key)) setupMap.set(key, { name: key, count: 0, wins: 0, pnl: 0, rSum: 0, rCnt: 0 });
      const b = setupMap.get(key);
      b.count += 1;
      if ((s.pnl || 0) > 0) b.wins += 1;
      b.pnl += (s.pnl || 0);
      if (s.rMult != null && Number.isFinite(s.rMult)) {
        b.rSum += s.rMult;
        b.rCnt += 1;
      }
    });
    const setupExpectancyRows = Array.from(setupMap.values()).sort((a, b) => b.pnl - a.pnl);

    // Split breakdowns
    const splitTab = ls.journalSplitTab;
    const splitMap = new Map();
    const addBucket = (k, s) => {
      const key = k || "Unspecified";
      if (!splitMap.has(key)) splitMap.set(key, { name: key, pnl: 0, count: 0, wins: 0 });
      const b = splitMap.get(key);
      b.pnl += (s.pnl || 0);
      b.count += 1;
      if ((s.pnl || 0) > 0) b.wins += 1;
    };
    statsList.forEach((s) => {
      const t = s.t;
      if (splitTab === "setup") addBucket(t.setup || "No setup", s);
      else if (splitTab === "mistakes") addBucket(t.mistakes || "No mistake logged", s);
      else if (splitTab === "day") {
        const dt = t.entryDate ? new Date(`${t.entryDate}T00:00:00Z`) : null;
        addBucket(dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }) : "Unknown", s);
      } else if (splitTab === "hold") {
        const d = s.holdDays;
        addBucket(d == null ? "Unknown" : d <= 1 ? "0–1 days" : d <= 5 ? "2–5 days" : d <= 15 ? "6–15 days" : "16+ days", s);
      } else if (splitTab === "stocks") addBucket(t.symbol, s);
      else if (splitTab === "month") addBucket((t.exitDate || t.entryDate || "").slice(0, 7) || "Unknown", s);
      else if (splitTab === "rmult") {
        const r = s.rMult;
        addBucket(r == null ? "No SL" : r < 0 ? "< 0R (Loss)" : r < 1 ? "0R to 1R" : r < 2 ? "1R to 2R" : r < 3 ? "2R to 3R" : "3R+", s);
      }
    });
    const splitRows = Array.from(splitMap.values()).sort((a, b) => b.pnl - a.pnl);
    const maxAbsSplit = Math.max(1, ...splitRows.map((r) => Math.abs(r.pnl)));

    // Report insights (5+ closed trades)
    const setupAgg = new Map();
    const mistakeAgg = new Map();
    statsList.forEach((s) => {
      const su = s.t.setup || "Unspecified";
      if (!setupAgg.has(su)) setupAgg.set(su, { name: su, pnl: 0, count: 0 });
      setupAgg.get(su).pnl += (s.pnl || 0);
      setupAgg.get(su).count += 1;
      if (s.t.mistakes) {
        const mk = s.t.mistakes;
        if (!mistakeAgg.has(mk)) mistakeAgg.set(mk, { name: mk, pnl: 0, count: 0 });
        mistakeAgg.get(mk).pnl += (s.pnl || 0);
        mistakeAgg.get(mk).count += 1;
      }
    });
    const bestSetup = Array.from(setupAgg.values()).sort((a, b) => b.pnl - a.pnl)[0];
    const costlyMistake = Array.from(mistakeAgg.values()).sort((a, b) => a.pnl - b.pnl)[0];

    const editing = ls.journalEditingId ? trades.find((t) => t.id === ls.journalEditingId) : null;
    const scaling = ls.journalScalingId ? trades.find((t) => t.id === ls.journalScalingId && String(t.status || "Open") !== "Closed") : null;
    const todayYmd = new Date().toISOString().slice(0, 10);

    const proximityAlerts = [];
    open.forEach((t) => {
      const sym = String(t.symbol || "").toUpperCase();
      const cmp = Number(rsStocks[sym]?.close || 0);
      const stop = Number(t.stop || 0);
      const tgt = Number(t.target || 0);
      if (!(cmp > 0)) return;
      const isShort = String(t.side || "Long") === "Short";
      if (stop > 0) {
        const distSl = isShort ? ((stop - cmp) / cmp) * 100 : ((cmp - stop) / cmp) * 100;
        if (distSl <= 1.5) {
          proximityAlerts.push({ sym, kind: "SL", cls: "neg", msg: distSl <= 0 ? `Below SL (${fmtNum(stop)})` : `${distSl.toFixed(2)}% from SL (${fmtNum(stop)})` });
        }
      }
      if (tgt > 0) {
        const distTgt = isShort ? ((cmp - tgt) / cmp) * 100 : ((tgt - cmp) / cmp) * 100;
        if (distTgt <= 2.0) {
          proximityAlerts.push({ sym, kind: "TARGET", cls: "pos", msg: distTgt <= 0 ? `At/Past Target (${fmtNum(tgt)})` : `${distTgt.toFixed(2)}% to Target (${fmtNum(tgt)})` });
        }
      }
    });

    const q = (app()?.getSearch?.() || "").trim().toUpperCase();
    const shown = trades.filter((t) => {
      if (ls.journalFilter === "Open" && t.status === "Closed") return false;
      if (ls.journalFilter === "Closed" && t.status !== "Closed") return false;
      if (q && !String(t.symbol || "").toUpperCase().includes(q) && !String(t.setup || "").toUpperCase().includes(q)) return false;
      return true;
    });

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">PRIVATE BROWSER LEDGER &middot; YOUR TRADES STAY ON THIS DEVICE</div>
            <h2 class="sec-title">Trade Journal</h2>
            <p class="hint">Your trades and imported CSVs stay strictly in this browser&mdash;never uploaded anywhere.</p>
          </div>
          <div class="sd-j-quote-bar">
            <span>&ldquo;${esc(quoteObj.text)}&rdquo; <span class="hint">&mdash; ${esc(quoteObj.author)}</span></span>
            <button type="button" class="press btn-sm" id="sdJNextQuote">Next</button>
          </div>
        </div>

        ${proximityAlerts.length ? `
          <div id="sdJProximityBanner" class="card-frame sd-panel-pad" style="margin-bottom:14px;border-color:var(--accent);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Level Watch:</strong>
            ${proximityAlerts.map((a) => `<span class="tag ${a.kind === "SL" ? "tag-wide" : "tag-tight"}"><strong>${esc(a.sym)}</strong> &middot; ${esc(a.msg)}</span>`).join(" ")}
          </div>` : ""}

        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;">
          <div class="sd-sub-head">
            <div>
              <strong>Performance</strong>
              <span class="hint"> &middot; Closed trades ${jCfg.countCharges ? "after estimated charges" : "(gross)"}. Open trades show capital invested and at risk.</span>
            </div>
            <div class="sd-j-cfg-row">
              <label class="tc-inline-select" style="font-size:12px;"><span>Capital &#8377;</span><input type="number" id="sdJAccountInp" class="num-input" min="1000" step="1000" value="${acctSize}" style="width:105px;"/></label>
              <label class="tc-inline-select" style="font-size:12px;"><span>Brokerage &#8377;</span><input type="number" id="sdJBrokInp" class="num-input" min="0" step="5" value="${jCfg.brokerage}" style="width:65px;"/></label>
              <label class="toggle-pill" style="font-size:12px;"><input type="checkbox" id="sdJChargesChk" ${jCfg.countCharges ? "checked" : ""}/><span>Count charges</span></label>
            </div>
          </div>

          <div class="bento-grid sd-bento-4" style="margin-top:10px;">
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Net P&amp;L</span><span class="bento-tag ${netPnl >= 0 ? "bg-mint" : "bg-coral"}">INR</span></div><div class="bento-val ${netPnl >= 0 ? "pos" : "neg"}">${closed.length ? `${netPnl >= 0 ? "+" : ""}&#8377;${Math.round(netPnl).toLocaleString("en-IN")}` : "&ndash;"}</div><div class="bento-sub">${closed.length ? `${closed.length} closed trades` : "no closed trades"}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Win rate</span><span class="bento-tag bg-mint">WIN</span></div><div class="bento-val">${winRate != null ? `${fmtNum(winRate, 1)}%` : "&ndash;"}</div><div class="bento-sub">${wins} of ${closed.length} closed</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Profit factor</span><span class="bento-tag bg-cyan">PF</span></div><div class="bento-val">${profitFactor != null ? (profitFactor >= 99 ? "&infin;" : fmtNum(profitFactor, 2)) : "&ndash;"}</div><div class="bento-sub">profit &divide; loss</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Expectancy</span><span class="bento-tag bg-yellow">EXP</span></div><div class="bento-val ${expectancyRs != null && expectancyRs >= 0 ? "pos" : expectancyRs != null ? "neg" : ""}">${expectancyRs != null ? `&#8377;${Math.round(expectancyRs).toLocaleString("en-IN")}` : "&ndash;"}</div><div class="bento-sub">${avgR != null ? `${avgR >= 0 ? "+" : ""}${fmtNum(avgR, 2)}R per trade` : "per trade"}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Avg win / loss</span></div><div class="bento-val" style="font-size:16px;">${avgWin != null ? `+&#8377;${Math.round(avgWin).toLocaleString("en-IN")}` : "&ndash;"} / ${avgLoss != null ? `-&#8377;${Math.abs(Math.round(avgLoss)).toLocaleString("en-IN")}` : "&ndash;"}</div><div class="bento-sub">per closed trade</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Win / Loss Streak</span></div><div class="bento-val" style="font-size:16px;">${closed.length ? `${maxWinStreak}W / ${maxLossStreak}L` : "&ndash;"}</div><div class="bento-sub">${closed.length ? `Current: ${curStreak > 0 ? `${curStreak}W` : curStreak < 0 ? `${Math.abs(curStreak)}L` : "0"}` : "no closed trades"}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Max drawdown</span></div><div class="bento-val neg">${maxDdRs > 0 ? `-&#8377;${Math.round(maxDdRs).toLocaleString("en-IN")}` : "&ndash;"}</div><div class="bento-sub">${maxDdRs > 0 ? `${fmtNum(maxDdPct, 2)}% from peak` : "no drawdown yet"}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Invested now</span></div><div class="bento-val">&#8377;${Math.round(investedNow).toLocaleString("en-IN")}</div><div class="bento-sub">${open.length} open trades &middot; ${fmtNum(investedPct, 1)}% of capital</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Open risk</span></div><div class="bento-val">&#8377;${portRisk.totalRiskRs.toLocaleString("en-IN")}</div><div class="bento-sub">${portRisk.totalRiskPct}% of capital</div></div>
          </div>

          <div class="sd-j-actions">
            <button type="button" class="press btn-sm" id="sdJJumpFormBtn">+ Add a trade</button>
            <button type="button" class="press btn-sm" id="sdJLoadSamplesBtn">Load sample trades</button>
            <label class="press btn-sm" style="cursor:pointer;">Import from Zerodha<input type="file" id="sdJZerodhaInp" accept=".csv,text/csv" style="display:none;"/></label>
            <button type="button" class="press btn-sm" id="sdJJumpReportBtn">See your report</button>
            <button type="button" class="press btn-sm" id="sdJCopyReviewBtn">Copy Review</button>
          </div>
          <p class="hint" style="margin:6px 0 0;">Zerodha: Console &rarr; Reports &rarr; Tradebook &rarr; Segment <strong>Equity</strong> &rarr; Download CSV, then tap <strong>Import from Zerodha</strong>. Re-importing skips duplicate trades.</p>
        </div>

        <div class="sd-j-2col" style="margin-bottom:16px;">
          <div class="card-frame sd-panel-pad" id="sdJWeekly">
            <div class="sd-sub-head"><strong>Weekly review</strong><span class="hint">Every week on its own</span></div>
            ${weeklyRows.length ? `
              <div class="table-scroll" style="margin-top:8px;">
                <table class="sd-flow-tbl">
                  <thead><tr><th>Week of</th><th class="r">Trades</th><th class="r">W/L</th><th class="r">Avg R</th><th class="r">Net P&amp;L</th></tr></thead>
                  <tbody>
                    ${weeklyRows.map(([wk, list]) => {
                      const wCnt = list.filter((x) => (x.pnl || 0) > 0).length;
                      const wPnl = list.reduce((a, x) => a + (x.pnl || 0), 0);
                      const rs = list.map((x) => x.rMult).filter((r) => r != null);
                      const wR = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
                      return `<tr>
                        <td><strong>${esc(wk)}</strong></td>
                        <td class="r num">${list.length}</td>
                        <td class="r num">${wCnt}/${list.length - wCnt}</td>
                        <td class="r num">${wR != null ? `${wR >= 0 ? "+" : ""}${fmtNum(wR, 2)}R` : "-"}</td>
                        <td class="r num ${wPnl >= 0 ? "pos" : "neg"}">${wPnl >= 0 ? "+" : ""}&#8377;${Math.round(wPnl).toLocaleString("en-IN")}</td>
                      </tr>`;
                    }).join("")}
                  </tbody>
                </table>
              </div>` : `<div class="empty-state-box" style="margin-top:8px;">Your first weekly review shows after you close a trade.</div>`}
          </div>

          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>Equity curve &amp; drawdown</strong><span class="hint">Capital after each closed trade</span></div>
            <div style="margin-top:8px;">${renderEquityAndDrawdownSvg(closed, acctSize, jCfg)}</div>
          </div>
        </div>

        <div class="card-frame sd-panel-pad" id="sdJSetupExpectancy" style="margin-bottom:16px;">
          <div class="sd-sub-head"><strong>Performance by Setup Tag</strong><span class="hint">Win rate, average R &amp; expectancy per setup</span></div>
          ${setupExpectancyRows.length ? `
            <div class="table-scroll" style="margin-top:8px;">
              <table class="data-table">
                <thead><tr><th>Setup Tag</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Avg R</th><th class="r">Expectancy / Trade</th><th class="r">Net P&amp;L</th></tr></thead>
                <tbody>
                  ${setupExpectancyRows.map((row) => {
                    const winPct = row.count ? (row.wins / row.count) * 100 : 0;
                    const avgSetupR = row.rCnt ? (row.rSum / row.rCnt) : null;
                    const expRs = row.count ? (row.pnl / row.count) : 0;
                    return `<tr>
                      <td><strong>${esc(row.name)}</strong></td>
                      <td class="r num">${row.count}</td>
                      <td class="r num">${fmtNum(winPct, 0)}%</td>
                      <td class="r num ${avgSetupR != null ? (avgSetupR >= 0 ? "pos" : "neg") : ""}">${avgSetupR != null ? `${avgSetupR >= 0 ? "+" : ""}${fmtNum(avgSetupR, 2)}R` : "-"}</td>
                      <td class="r num ${expRs >= 0 ? "pos" : "neg"}">${expRs >= 0 ? "+" : ""}&#8377;${Math.round(expRs).toLocaleString("en-IN")}</td>
                      <td class="r num ${row.pnl >= 0 ? "pos" : "neg"}"><strong>${row.pnl >= 0 ? "+" : ""}&#8377;${Math.round(row.pnl).toLocaleString("en-IN")}</strong></td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>` : `<div class="empty-state-box" style="margin-top:8px;">Close trades with a <strong>Setup Tag</strong> (e.g. Tight Coil (1D)) to compare expectancy by setup.</div>`}
        </div>

        ${(() => {
          const rBins = [
            { label: "< -1R", test: (r) => r < -1, cls: "neg" },
            { label: "-1R to 0R", test: (r) => r >= -1 && r < 0, cls: "neg" },
            { label: "0R to 1R", test: (r) => r >= 0 && r < 1, cls: "pos" },
            { label: "1R to 2R", test: (r) => r >= 1 && r < 2, cls: "pos" },
            { label: "2R to 3R", test: (r) => r >= 2 && r < 3, cls: "pos" },
            { label: "3R+", test: (r) => r >= 3, cls: "pos" },
          ];
          const rCounts = rBins.map((b) => ({
            ...b,
            count: statsList.filter((s) => s.rMult != null && Number.isFinite(s.rMult) && b.test(s.rMult)).length,
          }));
          const maxRCount = Math.max(1, ...rCounts.map((x) => x.count));

          const mmBuckets = [
            { label: "Weak / Cash (MM < 12)", test: (m) => m < 12 },
            { label: "Selective (MM 12–15)", test: (m) => m >= 12 && m < 15 },
            { label: "Healthy / Strong (MM 15+)", test: (m) => m >= 15 },
            { label: "Untagged", test: (m) => m == null || !Number.isFinite(m) },
          ].map((b) => {
            const list = statsList.filter((s) => {
              const mv = s.t.mmAtEntry != null && s.t.mmAtEntry !== "" ? Number(s.t.mmAtEntry) : null;
              return b.label === "Untagged" ? b.test(mv) : (mv != null && Number.isFinite(mv) && b.test(mv));
            });
            const winsCnt = list.filter((s) => (s.pnl || 0) > 0).length;
            const pnlSum = list.reduce((a, s) => a + (s.pnl || 0), 0);
            const rItems = list.filter((s) => s.rMult != null && Number.isFinite(s.rMult));
            const avgRVal = rItems.length ? rItems.reduce((a, s) => a + s.rMult, 0) / rItems.length : null;
            return { label: b.label, count: list.length, winPct: list.length ? (winsCnt / list.length) * 100 : null, avgR: avgRVal, pnl: pnlSum };
          }).filter((row) => row.count > 0);

          return `
            <div class="sd-j-2col" style="margin-bottom:16px;">
              <div class="card-frame sd-panel-pad" id="sdJRDistCard">
                <div class="sd-sub-head"><strong>R-Multiple Distribution</strong><span class="hint">Closed trades binned by R</span></div>
                <div style="display:grid;gap:8px;margin-top:10px;">
                  ${rCounts.map((b) => {
                    const pct = Math.round((b.count / maxRCount) * 100);
                    return `
                      <div style="display:grid;grid-template-columns:72px 1fr 28px;align-items:center;gap:8px;font-size:12px;">
                        <span class="num">${esc(b.label)}</span>
                        <div style="height:10px;border-radius:999px;background:var(--surface-2, var(--surface));border:1px solid var(--border);overflow:hidden;">
                          <div style="width:${b.count ? Math.max(6, pct) : 0}%;height:100%;background:${b.cls === "pos" ? "var(--pos, #22c55e)" : "var(--neg, #ef4444)"};"></div>
                        </div>
                        <strong class="num" style="text-align:right;">${b.count}</strong>
                      </div>`;
                  }).join("")}
                </div>
              </div>
              <div class="card-frame sd-panel-pad" id="sdJMmRegimeCard">
                <div class="sd-sub-head"><strong>Performance by MM Regime</strong><span class="hint">Auto-tagged on new trades${currentMm != null ? ` (Today: MM ${currentMm.toFixed(2)})` : ""}</span></div>
                ${mmBuckets.length ? `
                  <div class="table-scroll" style="margin-top:8px;">
                    <table class="data-table">
                      <thead><tr><th>MM Regime</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Avg R</th><th class="r">Net P&amp;L</th></tr></thead>
                      <tbody>
                        ${mmBuckets.map((row) => `
                          <tr>
                            <td><strong>${esc(row.label)}</strong></td>
                            <td class="r num">${row.count}</td>
                            <td class="r num">${row.winPct != null ? `${fmtNum(row.winPct, 0)}%` : "-"}</td>
                            <td class="r num ${row.avgR != null ? (row.avgR >= 0 ? "pos" : "neg") : ""}">${row.avgR != null ? `${row.avgR >= 0 ? "+" : ""}${fmtNum(row.avgR, 2)}R` : "-"}</td>
                            <td class="r num ${row.pnl >= 0 ? "pos" : "neg"}"><strong>${row.pnl >= 0 ? "+" : ""}&#8377;${Math.round(row.pnl).toLocaleString("en-IN")}</strong></td>
                          </tr>`).join("")}
                      </tbody>
                    </table>
                  </div>` : `<div class="empty-state-box" style="margin-top:8px;">Close trades to see win rate and R expectancy across MM regimes.</div>`}
              </div>
            </div>`;
        })()}

        ${(() => {
          const dayMap = new Map();
          statsList.forEach((s) => {
            const dt = String(s.t.exitDate || s.t.entryDate || "").slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) return;
            if (!dayMap.has(dt)) dayMap.set(dt, { pnl: 0, cnt: 0 });
            const d = dayMap.get(dt);
            d.pnl += (s.pnl || 0);
            d.cnt += 1;
          });
          const allMonths = Array.from(new Set(Array.from(dayMap.keys()).map((d) => d.slice(0, 7)))).sort();
          const curYm = ls.journalCalMonth || allMonths[allMonths.length - 1] || todayYmd.slice(0, 7);
          const [yrStr, moStr] = curYm.split("-");
          const yrNum = Number(yrStr), moNum = Number(moStr);
          const firstDow = new Date(Date.UTC(yrNum, moNum - 1, 1)).getUTCDay();
          const daysInMo = new Date(Date.UTC(yrNum, moNum, 0)).getUTCDate();
          const moName = new Date(Date.UTC(yrNum, moNum - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
          const cells = [];
          for (let b = 0; b < firstDow; b += 1) cells.push(`<div class="sd-cal-cell is-blank"></div>`);
          for (let day = 1; day <= daysInMo; day += 1) {
            const ymd = `${curYm}-${String(day).padStart(2, "0")}`;
            const rec = dayMap.get(ymd);
            const cls = !rec ? "is-empty" : rec.pnl >= 0 ? "is-win" : "is-loss";
            const bg = !rec ? "var(--surface-2, var(--surface))" : rec.pnl >= 0 ? "rgba(34, 197, 94, 0.18)" : "rgba(239, 68, 68, 0.18)";
            const bd = !rec ? "var(--border)" : rec.pnl >= 0 ? "rgba(34, 197, 94, 0.5)" : "rgba(239, 68, 68, 0.5)";
            cells.push(`<div class="sd-cal-cell ${cls}" title="${rec ? `${ymd}: ${rec.pnl >= 0 ? "+" : ""}₹${Math.round(rec.pnl).toLocaleString("en-IN")} (${rec.cnt} trade${rec.cnt > 1 ? "s" : ""})` : ymd}" style="padding:6px;border-radius:8px;border:1px solid ${bd};background:${bg};min-height:46px;font-size:11px;">
              <div style="display:flex;justify-content:space-between;opacity:0.75;"><span>${day}</span>${rec ? `<span>${rec.cnt}t</span>` : ""}</div>
              ${rec ? `<div class="num ${rec.pnl >= 0 ? "pos" : "neg"}" style="font-weight:700;margin-top:2px;">${rec.pnl >= 0 ? "+" : ""}&#8377;${Math.abs(rec.pnl) >= 1000 ? `${(rec.pnl / 1000).toFixed(1)}k` : Math.round(rec.pnl)}</div>` : ""}
            </div>`);
          }
          return `
            <div class="card-frame sd-panel-pad" id="sdJPnlCalendar" style="margin-bottom:16px;">
              <div class="sd-sub-head">
                <div><strong>Monthly P&amp;L Calendar</strong> <span class="hint">&middot; ${esc(moName)}</span></div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="press btn-sm" id="sdJCalPrevBtn" data-cal-ym="${esc(curYm)}">&lsaquo; Prev</button>
                  <button type="button" class="press btn-sm" id="sdJCalNextBtn" data-cal-ym="${esc(curYm)}">Next &rsaquo;</button>
                </div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(7, minmax(0, 1fr));gap:6px;margin-top:10px;text-align:center;font-size:11px;color:var(--ink-soft);">
                <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(7, minmax(0, 1fr));gap:6px;margin-top:6px;">
                ${cells.join("")}
              </div>
            </div>`;
        })()}

        <div class="sd-j-2col" style="margin-bottom:16px;">
          <div class="card-frame sd-panel-pad" id="sdJReport">
            <div class="sd-sub-head"><strong>Your report</strong><span class="hint">Read from your own closed trades</span></div>
            ${closed.length >= 5 ? `
              <div class="sw-flow-rows" style="margin-top:8px;">
                <div class="sw-flow-row"><span>Best performing setup</span><span class="pos"><strong>${esc(bestSetup?.name || "-")}</strong> (${bestSetup?.pnl >= 0 ? "+" : ""}&#8377;${Math.round(bestSetup?.pnl || 0).toLocaleString("en-IN")} across ${bestSetup?.count || 0})</span></div>
                <div class="sw-flow-row"><span>Most costly mistake</span><span class="${costlyMistake ? "neg" : "hint"}">${costlyMistake ? `<strong>${esc(costlyMistake.name)}</strong> (&#8377;${Math.round(costlyMistake.pnl).toLocaleString("en-IN")} across ${costlyMistake.count})` : "No mistakes tagged yet"}</span></div>
                <div class="sw-flow-row"><span>Overall expectancy</span><span class="${avgR >= 0 ? "pos" : "neg"}">${avgR != null ? `${avgR >= 0 ? "+" : ""}${fmtNum(avgR, 2)}R` : "-"} &middot; &#8377;${Math.round(expectancyRs || 0).toLocaleString("en-IN")}/trade</span></div>
              </div>` : `<div class="empty-state-box" style="margin-top:8px;">Your report unlocks after <strong>5 closed trades</strong> (you have ${closed.length}). Add entry times, stop-losses, setups, and mistakes to spot your edge and leaks.</div>`}
          </div>

          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head">
              <strong>Where you make and lose money</strong>
              <div class="seg-group" style="margin-top:4px;">
                ${[["setup", "Setup"], ["mistakes", "Mistakes"], ["day", "Day"], ["hold", "Holding days"], ["stocks", "Stocks"], ["month", "Month"], ["rmult", "R-multiples"]].map(([k, lbl]) => `<button type="button" class="press seg-btn${splitTab === k ? " active" : ""}" data-j-split="${k}">${lbl}</button>`).join("")}
              </div>
            </div>
            ${splitRows.length ? `
              <div class="sd-j-bars" style="margin-top:10px;">
                ${splitRows.slice(0, 8).map((r) => {
                  const wPct = Math.max(4, Math.round((Math.abs(r.pnl) / maxAbsSplit) * 100));
                  return `<div class="sd-j-bar-row">
                    <span class="sd-j-bar-lbl">${esc(r.name)} (${r.count})</span>
                    <div class="sd-j-bar-track"><span class="sd-j-bar-fill ${r.pnl >= 0 ? "is-pos" : "is-neg"}" style="width:${wPct}%"></span></div>
                    <span class="num ${r.pnl >= 0 ? "pos" : "neg"}">${r.pnl >= 0 ? "+" : ""}&#8377;${Math.round(r.pnl).toLocaleString("en-IN")}</span>
                  </div>`;
                }).join("")}
              </div>` : `<div class="empty-state-box" style="margin-top:8px;">Close some trades to see where you make and lose money.</div>`}
          </div>
        </div>

        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;">
          <div class="sd-sub-head">
            <div>
              <strong>Open trades and risk</strong>
              <span class="hint"> &middot; Calculator only, not a recommendation; nothing is sent anywhere.</span>
            </div>
          </div>
          <div class="bento-grid sd-bento-3" style="margin-top:8px;">
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Open Trades</span></div><div class="bento-val">${portRisk.openCount}</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Total Open Risk</span></div><div class="bento-val">&#8377;${portRisk.totalRiskRs.toLocaleString("en-IN")}</div><div class="bento-sub">${portRisk.totalRiskPct}% of account</div></div>
            <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Concentration</span></div><div class="bento-val">${portRisk.warnings.length ? `${portRisk.warnings.length} alert` : "Balanced"}</div><div class="bento-sub">${portRisk.warnings.length ? esc(portRisk.warnings[0]) : "No industry has 2+ open trades"}</div></div>
          </div>
          ${portRisk.missingStops && portRisk.missingStops.length ? `<div class="banner-warn" style="margin-top:8px;padding:7px 10px;border:2px solid #DC2626;border-radius:8px;background:rgba(220,38,38,0.08);color:#DC2626;font-size:12px;font-weight:700;">&#9888; No stop-loss set on: ${esc(portRisk.missingStops.map((m) => m.symbol).join(", "))} &mdash; open risk is not included in the total above.</div>` : ""}
          ${portRisk.sectors && portRisk.sectors.length ? `<div class="hint" style="margin-top:6px;">By Sector: ${portRisk.sectors.map((s) => `${esc(s.name)} (${s.count}, ${s.riskPct.toFixed(2)}%)`).join(" &middot; ")}</div>` : ""}
          ${portRisk.industries.length ? `<div class="hint" style="margin-top:8px;">By Industry: ${portRisk.industries.map((g) => `${esc(g.name)} (${g.count}, ${g.riskPct.toFixed(2)}%)`).join(" &middot; ")}</div>` : `<div class="hint" style="margin-top:8px;">No open trades. Add a trade without an exit price to track it here.</div>`}
          ${(() => {
            const symMetaMap = (sectorMap && sectorMap.symbols) || {};
            const secRiskMap = new Map();
            let totSecRisk = 0;
            open.forEach((t) => {
              const sym = String(t.symbol || "").toUpperCase();
              const e = Number(t.entry || 0), sl = Number(t.stop || 0), q = Number(t.qty || 0);
              if (!(e > 0 && sl > 0 && q > 0)) return;
              const rRs = (String(t.side || "Long") === "Short" ? Math.max(0, sl - e) : Math.max(0, e - sl)) * q;
              if (rRs <= 0) return;
              const secNm = (symMetaMap[sym] && symMetaMap[sym].sector) || "Unclassified";
              secRiskMap.set(secNm, (secRiskMap.get(secNm) || 0) + rRs);
              totSecRisk += rRs;
            });
            if (!(totSecRisk > 0)) return "";
            const palette = ["#3b82f6", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b"];
            const secRows = Array.from(secRiskMap.entries()).sort((a, b) => b[1] - a[1]);
            return `
              <div id="sdJSectorRiskBar" style="margin-top:10px;">
                <div style="display:flex;height:10px;border-radius:999px;overflow:hidden;border:1px solid var(--border);background:var(--surface-2, var(--surface));">
                  ${secRows.map(([nm, rRs], idx) => {
                    const pct = (rRs / totSecRisk) * 100;
                    const col = palette[idx % palette.length];
                    return `<div title="${esc(nm)}: ${pct.toFixed(1)}% of open risk" style="width:${pct.toFixed(2)}%;background:${col};"></div>`;
                  }).join("")}
                </div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;font-size:11px;color:var(--ink-soft);">
                  ${secRows.map(([nm, rRs], idx) => {
                    const pct = (rRs / totSecRisk) * 100;
                    const col = palette[idx % palette.length];
                    return `<span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:8px;height:8px;border-radius:2px;background:${col};display:inline-block;"></span><strong>${esc(nm)}</strong> ${pct.toFixed(0)}%</span>`;
                  }).join("")}
                </div>
              </div>`;
          })()}
          ${open.length ? `
            <div class="table-scroll" style="margin-top:10px;">
              <table class="sd-flow-tbl">
                <thead><tr><th>Open Symbol</th><th class="r">Entry</th><th class="r">CMP</th><th class="r">Stop</th><th class="r">Dist to SL</th><th class="r">Unrealized P&amp;L</th></tr></thead>
                <tbody>
                  ${open.map((t) => {
                    const sym = String(t.symbol || "").toUpperCase();
                    const entry = Number(t.entry || 0);
                    const stop = Number(t.stop || 0);
                    const qty = Number(t.qty || 0);
                    const cmp = Number(rsStocks[sym]?.close || 0);
                    const isShort = String(t.side || "Long") === "Short";
                    const distSl = cmp > 0 && stop > 0 ? (isShort ? ((stop - cmp) / cmp) * 100 : ((cmp - stop) / cmp) * 100) : null;
                    const unPnl = cmp > 0 && entry > 0 && qty > 0 ? (isShort ? (entry - cmp) * qty : (cmp - entry) * qty) : null;
                    const riskPs = isShort ? (stop - entry) : (entry - stop);
                    const unR = (cmp > 0 && entry > 0 && riskPs > 0) ? ((isShort ? entry - cmp : cmp - entry) / riskPs) : null;
                    const canMoveBe = unR != null && unR >= 1.5 && entry > 0 && ((isShort && stop > entry) || (!isShort && stop < entry));
                    const ema10 = ema10Cache[sym];
                    const canTrailEma = ema10 != null && unPnl != null && unPnl > 0 && cmp > 0 && (!isShort ? (cmp > ema10 && ema10 > stop) : (cmp < ema10 && ema10 < stop));
                    return `<tr>
                      <td><strong>${esc(sym)}</strong></td>
                      <td class="r num">${entry ? fmtNum(entry, 2) : "-"}</td>
                      <td class="r num">${cmp ? fmtNum(cmp, 2) : "-"}</td>
                      <td class="r num">${stop ? fmtNum(stop, 2) : "-"}${canMoveBe ? ` <button type="button" class="press btn-sm" data-j-move-be="${esc(t.id)}" title="Raise Stop-Loss to Break-Even (${fmtNum(entry, 2)})" style="margin-left:4px;padding:2px 6px;font-size:11px;">Move SL &rarr; BE</button>` : ""}${canTrailEma ? ` <button type="button" class="press btn-sm" data-j-trail-ema="${esc(t.id)}" data-ema10="${ema10}" title="Trail Stop-Loss to 10 EMA (${fmtNum(ema10, 2)})" style="margin-left:4px;padding:2px 6px;font-size:11px;">Trail SL &rarr; 10 EMA</button>` : ""}</td>
                      <td class="r num ${distSl != null && distSl <= 1.5 ? "neg" : ""}">${distSl != null ? `${distSl.toFixed(2)}%` : "-"}</td>
                      <td class="r num ${unPnl != null ? (unPnl >= 0 ? "pos" : "neg") : ""}">${unPnl != null ? `${unPnl >= 0 ? "+" : ""}&#8377;${Math.round(unPnl).toLocaleString("en-IN")}${unR != null ? ` (${unR >= 0 ? "+" : ""}${unR.toFixed(2)}R)` : ""}` : "-"}</td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>` : ""}
        </div>

        <form class="card-frame sd-panel-pad sd-j-form" id="sdJournalForm" style="margin-bottom:16px;">
          <div class="sd-sub-head">
            <strong>${editing ? `Edit Trade: ${esc(editing.symbol)}` : "Log New Trade"}</strong>
            ${editing ? `<button type="button" class="press btn-sm" id="sdJCancelEdit">Cancel Edit</button>` : ""}
          </div>
          <div class="sd-j-grid">
            <label><span>Symbol</span><input type="text" class="search-input sd-inp-sm" id="sdJSym" value="${esc(editing?.symbol || draft?.symbol || "")}" placeholder="INFY" required/></label>
            <label><span>Side</span><select class="search-input sd-inp-sm" id="sdJSide"><option value="Long"${editing?.side !== "Short" ? " selected" : ""}>Long</option><option value="Short"${editing?.side === "Short" ? " selected" : ""}>Short</option></select></label>
            <label><span>Entry Date</span><input type="date" class="search-input sd-inp-sm" id="sdJEntryDate" value="${esc(editing?.entryDate || todayYmd)}"/></label>
            <label><span>Entry Time</span><input type="time" class="search-input sd-inp-sm" id="sdJEntryTime" value="${esc(editing?.entryTime || "")}"/></label>
            <label><span>Entry Price</span><input type="number" step="0.05" class="num-input" id="sdJEntry" value="${esc(editing?.entry ?? draft?.entry ?? "")}" required/></label>
            <label><span>Stop Loss</span><input type="number" step="0.05" class="num-input" id="sdJStop" value="${esc(editing?.stop ?? draft?.stop ?? "")}" required/></label>
            <label><span>Target</span><input type="number" step="0.05" class="num-input" id="sdJTarget" value="${esc(editing?.target ?? draft?.target ?? "")}"/></label>
            <label><span>Quantity</span><input type="number" step="1" min="1" class="num-input" id="sdJQty" value="${esc(editing?.qty || draft?.qty || "")}" required/></label>
            <label><span>Status</span><select class="search-input sd-inp-sm" id="sdJStatus"><option value="Open"${editing?.status !== "Closed" ? " selected" : ""}>Open</option><option value="Closed"${editing?.status === "Closed" ? " selected" : ""}>Closed</option></select></label>
            <label><span>Exit Price</span><input type="number" step="0.05" class="num-input" id="sdJExit" value="${esc(editing?.exit || "")}"/></label>
            <label><span>Exit Date</span><input type="date" class="search-input sd-inp-sm" id="sdJExitDate" value="${esc(editing?.exitDate || "")}"/></label>
            <label><span>Setup Tag</span><input type="text" class="search-input sd-inp-sm" id="sdJSetup" value="${esc(editing?.setup || draft?.setup || "")}" placeholder="Tight Coil / VCP"/></label>
            <label><span>Mistake Tag</span><input type="text" class="search-input sd-inp-sm" id="sdJMistake" value="${esc(editing?.mistakes || "")}" placeholder="Chased open / Wide stop"/></label>
            <label><span>Notes</span><input type="text" class="search-input sd-inp-sm" id="sdJNotes" value="${esc(editing?.notes || "")}" placeholder="Clean volume expansion"/></label>
          </div>
          <div id="sdJFormGuardrail" style="margin-top:10px;"></div>
          <div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end;">
            <button type="submit" class="press btn-sm">${editing ? "Update Trade" : "+ Save Trade"}</button>
          </div>
        </form>

        <div class="card-frame">
          <div class="sd-sub-head sd-panel-pad" style="border-bottom:1.5px solid var(--edge);">
            <strong>Trade log (${shown.length})</strong>
            <div class="seg-group">
              ${["ALL", "Open", "Closed"].map((f) => `<button type="button" class="press seg-btn${ls.journalFilter === f ? " active" : ""}" data-j-filt="${f}">${f}</button>`).join("")}
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Symbol</th><th>Side</th><th>Date</th><th>Qty</th><th>Entry</th><th>SL</th><th>Exit</th><th>R</th><th>P&amp;L</th><th>Setup / Notes</th><th>Actions</th></tr></thead>
              <tbody>
                ${shown.length ? shown.map((t) => {
                  const st = computeTradeStats(t, jCfg);
                  const rBadge = st.rMult != null ? `<strong class="${st.rMult >= 0 ? "pos" : "neg"}">${st.rMult >= 0 ? "+" : ""}${st.rMult.toFixed(2)}R</strong>` : `<span class="tag tag-forming">${esc(t.status || "Open")}</span>`;
                  const pnlTxt = st.pnl != null ? `<strong class="${st.pnl >= 0 ? "pos" : "neg"}">${st.pnl >= 0 ? "+" : ""}&#8377;${Math.round(st.pnl).toLocaleString("en-IN")}</strong>` : "-";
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
                      <td><strong>${esc(t.setup || "-")}</strong>${t.mistakes ? ` <span class="tag tag-wide">${esc(t.mistakes)}</span>` : ""}${t.notes ? ` <span class="hint">&middot; ${esc(t.notes)}</span>` : ""}</td>
                      <td>
                        <div style="display:flex;gap:4px;flex-wrap:wrap;" data-stop-row>
                          ${String(t.status || "Open") !== "Closed" && Number(t.qty || 0) >= 2 ? `<button type="button" class="press btn-sm" data-j-scale="${esc(t.id)}">Scale Out</button>` : ""}
                          <button type="button" class="press btn-sm" data-j-edit="${esc(t.id)}">Edit</button>
                          <button type="button" class="press btn-sm" data-j-del="${esc(t.id)}">&times;</button>
                        </div>
                      </td>
                    </tr>
                    ${scaling && scaling.id === t.id ? (() => {
                      const symKey = String(t.symbol || "").toUpperCase();
                      const defQty = Math.max(1, Math.floor(Number(t.qty || 2) / 2));
                      const defExit = Number(rsStocks[symKey]?.close || t.target || t.entry || 0);
                      const defStop = Number(t.entry || t.stop || 0);
                      return `<tr class="sd-scale-row"><td colspan="11" style="background:var(--surface-2, var(--surface));padding:10px 12px;">
                        <div style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;">
                          <strong>Scale Out ${esc(t.symbol)} (Open Qty: ${esc(t.qty)}):</strong>
                          <label style="font-size:12px;"><span>Sell Qty</span><input type="number" id="sdJScaleQty" class="num-input" min="1" max="${Math.max(1, Number(t.qty) - 1)}" value="${defQty}" style="width:76px;"/></label>
                          <label style="font-size:12px;"><span>Exit Price</span><input type="number" id="sdJScaleExit" class="num-input" step="0.05" value="${defExit || ""}" style="width:96px;"/></label>
                          <label style="font-size:12px;"><span>New SL (remaining)</span><input type="number" id="sdJScaleStop" class="num-input" step="0.05" value="${defStop || ""}" style="width:96px;"/></label>
                          <button type="button" class="press btn-sm" id="sdJScaleConfirm">Confirm Scale Out</button>
                          <button type="button" class="press btn-sm" id="sdJScaleCancel">Cancel</button>
                        </div>
                      </td></tr>`;
                    })() : ""}`;
                }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No trades yet. Log a trade above, or click <strong>Load sample trades</strong> to see how the journal works.</div></td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="sd-panel-pad" style="border-top:1.5px solid var(--edge);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div class="card-actions">
              <button type="button" class="press btn-sm" id="sdJPrintBtn">Print / Save Tear Sheet</button>
              <button type="button" class="press btn-sm" id="sdJournalCsvBtn">Download backup (CSV)</button>
              <button type="button" class="press btn-sm" id="sdJournalExportBtn">Export JSON</button>
              <label class="press btn-sm" style="cursor:pointer;">Import backup<input type="file" id="sdJournalImportInp" accept=".json,application/json" style="display:none;"/></label>
              <button type="button" class="press btn-sm" id="sdJournalClearBtn">Delete all trades</button>
            </div>
            <span class="hint">Clearing browser data erases local trades unless exported.</span>
          </div>
        </div>
      </section>
    `;

    function updateFormGuardrail() {
      const box = host.querySelector("#sdJFormGuardrail");
      if (!box) return;
      const status = String(host.querySelector("#sdJStatus")?.value || "Open");
      if (status === "Closed") {
        box.innerHTML = "";
        return;
      }
      const sym = String(host.querySelector("#sdJSym")?.value || "").trim().toUpperCase();
      const side = String(host.querySelector("#sdJSide")?.value || "Long");
      const entry = Number(host.querySelector("#sdJEntry")?.value || 0);
      const stop = Number(host.querySelector("#sdJStop")?.value || 0);
      const qty = Number(host.querySelector("#sdJQty")?.value || 0);
      const addRisk = (entry > 0 && stop > 0 && qty > 0)
        ? (side === "Short" ? Math.max(0, stop - entry) : Math.max(0, entry - stop)) * qty
        : 0;
      const baseRisk = open
        .filter((x) => !editing || x.id !== editing.id)
        .reduce((acc, t) => {
          const e = Number(t.entry || 0), sl = Number(t.stop || 0), q = Number(t.qty || 0);
          if (!(e > 0 && sl > 0 && q > 0)) return acc;
          return acc + (String(t.side || "Long") === "Short" ? Math.max(0, sl - e) : Math.max(0, e - sl)) * q;
        }, 0);
      const curPct = acctSize > 0 ? (baseRisk / acctSize) * 100 : 0;
      const nextPct = acctSize > 0 ? ((baseRisk + addRisk) / acctSize) * 100 : 0;
      const symMeta = (sectorMap && sectorMap.symbols) || {};
      const secName = sym && symMeta[sym] ? symMeta[sym].sector : "";
      const secCount = secName
        ? open.filter((x) => (!editing || x.id !== editing.id) && symMeta[String(x.symbol || "").toUpperCase()]?.sector === secName).length
        : 0;
      const warn = nextPct > 6 || secCount >= 2;
      box.innerHTML = `<div class="sd-guard-bar ${warn ? "is-warn" : ""}" style="padding:7px 10px;border-radius:8px;border:1px solid ${warn ? "var(--neg, #ef4444)" : "var(--border)"};background:var(--surface-2, var(--surface));font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span><strong>Portfolio Guardrail:</strong> Open Risk <strong>${curPct.toFixed(2)}% &rarr; ${nextPct.toFixed(2)}%</strong>${secName ? ` &middot; ${esc(secName)}: ${secCount} open` : ""}</span>
        ${warn ? `<span class="tag tag-wide">${nextPct > 6 ? "High Open Risk (>6%)" : "Sector Concentration"}</span>` : `<span class="tag tag-tight">OK</span>`}
      </div>`;
    }
    ["#sdJSym", "#sdJSide", "#sdJEntry", "#sdJStop", "#sdJQty", "#sdJStatus"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", updateFormGuardrail);
      host.querySelector(sel)?.addEventListener("change", updateFormGuardrail);
    });
    updateFormGuardrail();

    host.querySelector("#sdJNextQuote")?.addEventListener("click", () => {
      ls.journalQuoteIdx = (Number(ls.journalQuoteIdx || 0) + 1) % JOURNAL_QUOTES.length;
      renderJournalView(host);
    });
    host.querySelector("#sdJJumpFormBtn")?.addEventListener("click", () => {
      host.querySelector("#sdJournalForm")?.scrollIntoView({ behavior: "smooth", block: "start" });
      host.querySelector("#sdJSym")?.focus();
    });
    host.querySelector("#sdJJumpReportBtn")?.addEventListener("click", () => {
      host.querySelector("#sdJReport")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    host.querySelector("#sdJCopyReviewBtn")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const pfStr = profitFactor != null ? (profitFactor >= 99 ? "∞" : profitFactor.toFixed(2)) : "-";
      const wrStr = winRate != null ? `${winRate.toFixed(1)}%` : "-";
      const rStr = avgR != null ? `${avgR >= 0 ? "+" : ""}${avgR.toFixed(2)}R` : "-";
      const curStr = curStreak > 0 ? `${curStreak}W` : curStreak < 0 ? `${Math.abs(curStreak)}L` : "0";
      const lines = [
        `TradeMatrix Journal Review (${todayYmd})`,
        `Closed: ${closed.length} trades | Win Rate: ${wrStr} | Profit Factor: ${pfStr}`,
        `Net P&L: ${netPnl >= 0 ? "+" : ""}₹${Math.round(netPnl).toLocaleString("en-IN")} | Avg R: ${rStr} | Streak: ${maxWinStreak}W/${maxLossStreak}L (Cur: ${curStr})`,
        `Open Risk: ₹${portRisk.totalRiskRs.toLocaleString("en-IN")} (${portRisk.totalRiskPct}% of ₹${Math.round(acctSize).toLocaleString("en-IN")}) across ${open.length} open`,
        bestSetup ? `Top Setup: ${bestSetup.name} (${bestSetup.pnl >= 0 ? "+" : ""}₹${Math.round(bestSetup.pnl).toLocaleString("en-IN")} across ${bestSetup.count})` : "Top Setup: -",
      ];
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        btn.textContent = "Copied!";
        setTimeout(() => { btn.textContent = "Copy Review"; }, 1400);
        app()?.announce?.("Copied Journal review summary");
      } catch (err) {
        app()?.announce?.("Clipboard copy failed");
      }
    });
    host.querySelector("#sdJLoadSamplesBtn")?.addEventListener("click", () => {
      const cur = loadJournal();
      const ids = new Set(cur.map((x) => x.id));
      let added = 0;
      for (const s of SAMPLE_TRADES) {
        if (!ids.has(s.id)) { cur.push({ ...s }); added += 1; }
      }
      saveJournal(cur);
      renderJournalView(host);
      app()?.announce?.(added ? `Loaded ${added} sample trades` : "Sample trades already loaded");
    });
    host.querySelector("#sdJZerodhaInp")?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const imported = parseZerodhaCsv(reader.result);
        if (!imported.length) {
          alert("Could not recognize Zerodha/broker CSV columns (needs symbol, trade_type, quantity, price).");
          return;
        }
        const cur = loadJournal();
        const ids = new Set(cur.map((x) => x.id));
        let added = 0;
        for (const r of imported) {
          if (!ids.has(r.id)) { cur.unshift(r); ids.add(r.id); added += 1; }
        }
        saveJournal(cur);
        renderJournalView(host);
        app()?.announce?.(`Imported ${added} trade(s) from CSV`);
      };
      reader.readAsText(file);
    });
    host.querySelector("#sdJBrokInp")?.addEventListener("change", (e) => {
      const v = Math.max(0, Number(e.target.value || 0));
      saveJournalCfg({ ...loadJournalCfg(), brokerage: v });
      renderJournalView(host);
    });
    host.querySelector("#sdJChargesChk")?.addEventListener("change", (e) => {
      saveJournalCfg({ ...loadJournalCfg(), countCharges: !!e.target.checked });
      renderJournalView(host);
    });
    host.querySelectorAll("[data-j-split]").forEach((b) => {
      b.addEventListener("click", () => {
        ls.journalSplitTab = b.getAttribute("data-j-split") || "setup";
        renderJournalView(host);
      });
    });
    host.querySelector("#sdJournalCsvBtn")?.addEventListener("click", () => {
      const rows = loadJournal();
      const hdr = ["id", "symbol", "side", "entryDate", "entryTime", "entry", "stop", "target", "qty", "status", "exit", "exitDate", "setup", "mistakes", "notes"];
      const csvLines = [hdr.join(","), ...rows.map((r) => hdr.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","))];
      const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tradematrix_journal_${todayYmd}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
    host.querySelector("#sdJournalClearBtn")?.addEventListener("click", () => {
      if (!window.confirm("Delete all trades from this browser's Trade Journal?")) return;
      saveJournal([]);
      ls.journalEditingId = null;
      renderJournalView(host);
    });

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
        entryTime: host.querySelector("#sdJEntryTime").value || "",
        entry: Number(host.querySelector("#sdJEntry").value),
        stop: Number(host.querySelector("#sdJStop").value),
        target: Number(host.querySelector("#sdJTarget").value) || null,
        qty: Number(host.querySelector("#sdJQty").value),
        status: host.querySelector("#sdJStatus").value || "Open",
        exit: Number(host.querySelector("#sdJExit").value) || null,
        exitDate: host.querySelector("#sdJExitDate").value || "",
        setup: String(host.querySelector("#sdJSetup").value || "").trim(),
        mistakes: String(host.querySelector("#sdJMistake").value || "").trim(),
        notes: String(host.querySelector("#sdJNotes").value || "").trim(),
        mmAtEntry: editing && editing.mmAtEntry != null ? editing.mmAtEntry : currentMm,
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

    host.querySelectorAll("[data-j-move-be]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = b.getAttribute("data-j-move-be");
        const list = loadJournal();
        const idx = list.findIndex((x) => x.id === id);
        if (idx < 0 || !(Number(list[idx].entry) > 0)) return;
        list[idx] = { ...list[idx], stop: Number(list[idx].entry) };
        saveJournal(list);
        renderJournalView(host);
        app()?.announce?.(`Moved SL to break-even for ${list[idx].symbol}`);
      });
    });

    host.querySelectorAll("[data-j-trail-ema]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = b.getAttribute("data-j-trail-ema");
        const ema10 = Number(b.getAttribute("data-ema10") || 0);
        const list = loadJournal();
        const idx = list.findIndex((x) => x.id === id);
        if (idx < 0 || !(ema10 > 0)) return;
        list[idx] = { ...list[idx], stop: ema10 };
        saveJournal(list);
        renderJournalView(host);
        app()?.announce?.(`Trailed SL to 10 EMA (${ema10}) for ${list[idx].symbol}`);
      });
    });

    const shiftCalMonth = (curYm, delta) => {
      const [y, m] = String(curYm || "").split("-").map(Number);
      if (!y || !m) return;
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      getLocalState().journalCalMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      renderJournalView(host);
    };
    host.querySelector("#sdJCalPrevBtn")?.addEventListener("click", (e) => shiftCalMonth(e.currentTarget.getAttribute("data-cal-ym"), -1));
    host.querySelector("#sdJCalNextBtn")?.addEventListener("click", (e) => shiftCalMonth(e.currentTarget.getAttribute("data-cal-ym"), 1));

    host.querySelectorAll("[data-j-scale]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = b.getAttribute("data-j-scale");
        getLocalState().journalScalingId = getLocalState().journalScalingId === id ? null : id;
        renderJournalView(host);
      });
    });

    host.querySelector("#sdJScaleCancel")?.addEventListener("click", () => {
      getLocalState().journalScalingId = null;
      renderJournalView(host);
    });

    host.querySelector("#sdJScaleConfirm")?.addEventListener("click", () => {
      const id = getLocalState().journalScalingId;
      const list = loadJournal();
      const idx = list.findIndex((x) => x.id === id);
      if (idx < 0) return;
      const orig = list[idx];
      const sellQty = Math.floor(Number(host.querySelector("#sdJScaleQty")?.value || 0));
      const exitPx = Number(host.querySelector("#sdJScaleExit")?.value || 0);
      const newStop = Number(host.querySelector("#sdJScaleStop")?.value || 0);
      if (!(sellQty >= 1 && sellQty < Number(orig.qty) && exitPx > 0)) {
        app()?.announce?.("Enter valid partial exit qty (< open qty) and exit price");
        return;
      }
      const closedPart = {
        ...orig,
        id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        qty: sellQty,
        status: "Closed",
        exit: exitPx,
        exitDate: todayYmd,
        notes: orig.notes ? `${orig.notes} · Partial exit` : "Partial exit",
      };
      list[idx] = {
        ...orig,
        qty: Number(orig.qty) - sellQty,
        stop: newStop > 0 ? newStop : orig.stop,
      };
      list.unshift(closedPart);
      saveJournal(list);
      getLocalState().journalScalingId = null;
      renderJournalView(host);
      app()?.announce?.(`Scaled out ${sellQty} ${orig.symbol} @ ${exitPx}`);
    });

    host.querySelector("#sdJPrintBtn")?.addEventListener("click", () => {
      if (typeof window !== "undefined" && typeof window.print === "function") window.print();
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
