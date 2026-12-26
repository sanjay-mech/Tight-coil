(function () {
  "use strict";

  const STORE_KEY = "tightcoil-dashboards-v1";
  const STARRED_KEY = "tightcoil-starred";
  const JOURNAL_KEY = "tightcoil-journal";
  const HOLDINGS_KEY = "tightcoil-holdings";
  const LINKED_TYPES = new Set(["chart", "fundamentals", "results"]);
  const DEFAULT_SYMBOL = "PGIL";

  const WIDGET_DEFS = [
    { type: "breakout_signal", title: "Breakout Signal", group: "Market Timing", nav: "swing", desc: "Traffic light: % above 50 EMA & historical stats", defaultSize: "L" },
    { type: "final_call", title: "Final Call", group: "Market Timing", nav: "swing", desc: "Daily action guidance from signal & breadth", defaultSize: "S" },
    { type: "profit_booking", title: "Profit Booking", group: "Market Timing", nav: "swing", desc: "Trim/hold guidance based on market breadth", defaultSize: "S" },

    { type: "breakouts", title: "Scanner Breakouts", group: "Scanner", nav: "scanner", desc: "Triggered 1D & 1W coil breakouts", defaultSize: "M" },
    { type: "coiling", title: "Coiling Watchlist", group: "Scanner", nav: "watchlist", desc: "Tight stocks nearing breakout", defaultSize: "M" },
    { type: "near_misses", title: "Near Misses", group: "Scanner", nav: "nearmisses", desc: "Closest contenders failing 1 rule", defaultSize: "M" },
    { type: "signals_log", title: "Signals Log", group: "Scanner", nav: "signals", desc: "Most recent triggered signals", defaultSize: "M" },
    { type: "track_record", title: "Track Record", group: "Scanner", nav: "outcomes", desc: "Historical signal stats & IPO perf", defaultSize: "M" },

    { type: "top_sectors", title: "Top Sectors", group: "Sectors", nav: "sectors", desc: "Strongest 7 sectors ranked", defaultSize: "M" },
    { type: "leaders", title: "Leaders & Laggards", group: "Sectors", nav: "leaders", desc: "Fastest & weakest industries", defaultSize: "M" },
    { type: "clusters", title: "High Clusters", group: "Sectors", nav: "clusters", desc: "Groups near 3M highs", defaultSize: "S" },
    { type: "breadth", title: "Breadth", group: "Sectors", nav: "explorer", desc: "Market momentum & 52W highs/lows", defaultSize: "S" },
    { type: "rotation", title: "Rotation", group: "Sectors", nav: "rotation", desc: "Weekly sector RRG quadrants", defaultSize: "M" },
    { type: "fii_dii", title: "FII / DII Flow", group: "Sectors", nav: "fii_dii", desc: "Latest cash net flows & VIX", defaultSize: "S" },

    { type: "watchlist", title: "My Watchlist", group: "Trading", nav: "watchlist", desc: "Starred stocks & saved holdings", defaultSize: "S" },
    { type: "swing_setups", title: "Swing Setups", group: "Trading", nav: "swing", desc: "Daily swing setup groups", defaultSize: "M" },
    { type: "position_size", title: "Position Size", group: "Trading", nav: "tools", desc: "Quick risk-based share calculator", defaultSize: "S" },
    { type: "journal", title: "Journal", group: "Trading", nav: "journal", desc: "Recent logged trades", defaultSize: "S" },

    { type: "young_ipos", title: "Young IPOs (Base)", group: "IPOs & Research", nav: "ipo_base", desc: "2M IPO base setups summary", defaultSize: "M" },
    { type: "ipo_ready", title: "IPO Ready", group: "IPOs & Research", nav: "ipo_base", desc: "Above listing, tight 10D range", defaultSize: "M" },
    { type: "ipo_watch", title: "IPO Watch", group: "IPOs & Research", nav: "ipo_base", desc: "Pulled back >=10% from high", defaultSize: "S" },
    { type: "ipo_avoid", title: "IPO Avoid", group: "IPOs & Research", nav: "ipo_base", desc: "Below listing-day close", defaultSize: "S" },

    { type: "chart", title: "Chart", group: "Linked Symbol", nav: "fundamentals", desc: "Mini quarterly trend & chart link", defaultSize: "M", linked: true },
    { type: "fundamentals", title: "Fundamentals", group: "Linked Symbol", nav: "fundamentals", desc: "Rank, score, Sales/PAT YoY & ROE", defaultSize: "M", linked: true },
    { type: "results", title: "Results", group: "Linked Symbol", nav: "events", desc: "Next results or SEBI deadline", defaultSize: "S", linked: true },

    { type: "news", title: "News (NSE Filings)", group: "News & Events", nav: "news", desc: "Positive & Negative filing highlights", defaultSize: "M" },
    { type: "events", title: "Events Calendar", group: "News & Events", nav: "events", desc: "Upcoming results & lock-ins (30d)", defaultSize: "S" },
  ];

  const DEF_MAP = new Map(WIDGET_DEFS.map((w) => [w.type, w]));

  const QUICK_LINKS = [
    { label: "Scanner", nav: "scanner" },
    { label: "Sectors", nav: "sectors" },
    { label: "Swing", nav: "swing" },
    { label: "IPO Base", nav: "ipo_base" },
    { label: "Fundamentals", nav: "fundamentals" },
    { label: "News", nav: "news" },
    { label: "Events", nav: "events" },
  ];

  const cache = new Map();
  let observer = null;
  let undoStack = [];
  let dragId = null;
  let modalOpen = false;
  let importPreview = null;
  let state = loadState();

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function defaultState() {
    const id = "tab_main";
    return {
      activeTabId: id,
      locked: false,
      linkedSymbol: DEFAULT_SYMBOL,
      tabs: [
        {
          id,
          name: "My Dashboard",
          widgets: [
            { id: "w_breakout_signal", type: "breakout_signal", size: "L" },
            { id: "w_final_call", type: "final_call", size: "S" },
            { id: "w_profit_booking", type: "profit_booking", size: "S" },
            { id: "w_top_sectors", type: "top_sectors", size: "M" },
            { id: "w_breakouts", type: "breakouts", size: "M" },
            { id: "w_watchlist", type: "watchlist", size: "S" },
            { id: "w_swing_setups", type: "swing_setups", size: "S" },
            { id: "w_ipo_ready", type: "ipo_ready", size: "S" },
          ],
        },
      ],
    };
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (raw && Array.isArray(raw.tabs) && raw.tabs.length) {
        if (!raw.tabs.some((t) => t.id === raw.activeTabId)) raw.activeTabId = raw.tabs[0].id;
        raw.linkedSymbol = String(raw.linkedSymbol || DEFAULT_SYMBOL).toUpperCase();
        raw.locked = Boolean(raw.locked);
        return raw;
      }
    } catch (e) {}
    return defaultState();
  }

  function saveState() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function pushUndo() {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > 25) undoStack.shift();
  }

  function activeTab() {
    return state.tabs.find((t) => t.id === state.activeTabId) || state.tabs[0];
  }

  function hasLinkedWidget(tab) {
    return Boolean(tab && tab.widgets.some((w) => LINKED_TYPES.has(w.type)));
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPct(v) {
    if (v == null || Number.isNaN(Number(v))) return "N/A";
    const n = Number(v);
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
  }

  function fmtCr(v) {
    if (v == null || Number.isNaN(Number(v))) return "N/A";
    const n = Number(v);
    const sign = n < 0 ? "-" : "";
    return `${sign}₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
  }

  function getStarred() {
    try {
      const a = JSON.parse(localStorage.getItem(STARRED_KEY) || "[]");
      return Array.isArray(a) ? a.map((s) => String(s).toUpperCase()) : [];
    } catch (e) { return []; }
  }

  function getHoldings() {
    try {
      const a = JSON.parse(localStorage.getItem(HOLDINGS_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }

  function getJournal() {
    try {
      const a = JSON.parse(localStorage.getItem(JOURNAL_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }

  async function fetchCached(url) {
    if (cache.has(url)) return cache.get(url);
    const p = fetch(url, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .catch((err) => {
        cache.delete(url);
        throw err;
      });
    cache.set(url, p);
    return p;
  }

  function symBtn(sym) {
    const up = String(sym || "").toUpperCase();
    return `<button type="button" class="db-sym" data-db-sym="${esc(up)}">${esc(up)}</button>`;
  }

  function miniSparkline(quarters) {
    const pts = (quarters || []).slice().reverse().filter((q) => q.sales_cr != null);
    if (pts.length < 2) return `<div class="db-empty">Quarterly chart data N/A.</div>`;
    const vals = pts.map((q) => Number(q.sales_cr));
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(1, max - min);
    const w = 240;
    const h = 64;
    const coords = pts.map((q, i) => {
      const x = Math.round((i / (pts.length - 1)) * (w - 16) + 8);
      const y = Math.round(h - 10 - ((Number(q.sales_cr) - min) / span) * (h - 20));
      return `${x},${y}`;
    }).join(" ");
    const latest = pts[pts.length - 1];
    return `
      <svg viewBox="0 0 ${w} ${h}" class="db-spark" aria-label="Quarterly sales trend">
        <polyline fill="none" stroke="#6D28D9" stroke-width="2.5" stroke-linejoin="round" points="${coords}" />
        ${pts.map((q, i) => {
          const x = Math.round((i / (pts.length - 1)) * (w - 16) + 8);
          const y = Math.round(h - 10 - ((Number(q.sales_cr) - min) / span) * (h - 20));
          return `<circle cx="${x}" cy="${y}" r="3" fill="#6D28D9" />`;
        }).join("")}
      </svg>
      <div class="db-meta">Latest sales: <b>${esc(latest.label)}</b> · ₹${Number(latest.sales_cr).toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr</div>`;
  }

  async function renderWidgetBody(type) {
    const linked = state.linkedSymbol || DEFAULT_SYMBOL;
    try {
      switch (type) {
        case "breakouts": {
          const s = await fetchCached("data/summary.json");
          const d1 = (s.results && s.results["1d"] && s.results["1d"].breakouts) || [];
          const w1 = (s.results && s.results["1w"] && s.results["1w"].breakouts) || [];
          const rows = [...d1.slice(0, 6), ...w1.slice(0, 4)].slice(0, 9);
          return rows.length
            ? `<div class="db-kpi-row">
                 <span class="db-kpi-pill"><b>${d1.length}</b> 1D</span>
                 <span class="db-kpi-pill"><b>${w1.length}</b> 1W</span>
               </div>
               <div class="db-chip-row">${rows.map((r) => `<span class="db-sym-pair">${symBtn(r.symbol)}<span class="db-tiny ${Number(r.pct_change) >= 0 ? "pos" : "neg"}">${fmtPct(r.pct_change)}</span></span>`).join("")}</div>
               <div class="db-meta">Updated: ${esc(s.generated_at_ist || "N/A")}</div>`
            : `<div class="db-empty">No active breakouts in latest scan.</div>`;
        }
        case "coiling": {
          const s = await fetchCached("data/summary.json");
          const wl = (s.results && s.results["1d"] && s.results["1d"].watchlist) || [];
          return wl.length
            ? `<div class="db-kpi"><b>${wl.length}</b> coiling (1D)</div>
               <div class="db-chip-row">${wl.slice(0, 8).map((r) => symBtn(r.symbol)).join("")}</div>`
            : `<div class="db-empty">No coiling stocks on 1D right now.</div>`;
        }
        case "near_misses": {
          const s = await fetchCached("data/summary.json");
          const nm = (s.results && s.results["1d"] && s.results["1d"].near_misses) || [];
          return nm.length
            ? `<div class="db-kpi"><b>${nm.length}</b> near misses (1D)</div>
               <div class="db-chip-row">${nm.slice(0, 8).map((r) => symBtn(r.symbol)).join("")}</div>`
            : `<div class="db-empty">No near misses available.</div>`;
        }
        case "signals_log": {
          const s = await fetchCached("data/summary.json");
          const sigs = s.recent_signals || [];
          return sigs.length
            ? `<div class="db-list">${sigs.slice(0, 5).map((r) => `
                <div class="db-row"><span>${symBtn(r.symbol)} <span class="db-tiny">${esc(String(r.timeframe || "").toUpperCase())}</span></span><span class="db-tiny">${esc(r.date || r.timestamp || "")}</span></div>`).join("")}</div>`
            : `<div class="db-empty">No logged signals yet.</div>`;
        }
        case "track_record": {
          const [s, perf] = await Promise.all([
            fetchCached("data/summary.json"),
            fetchCached("data/ipo_lists_perf.json").catch(() => null),
          ]);
          const ov = (s.signal_outcomes && s.signal_outcomes.overall) || {};
          const ipoReady = perf && perf.lists && perf.lists.ready && perf.lists.ready["5d"];
          return `<div class="db-kpi"><b>${ov.count ?? "N/A"}</b> signals · 5b win <b>${ov.win_rate_5b_pct != null ? ov.win_rate_5b_pct + "%" : "N/A"}</b></div>
                  <div class="db-meta">Avg 5b ret: ${ov.avg_ret_5b_pct != null ? fmtPct(ov.avg_ret_5b_pct) : "N/A"} · Target hits: ${ov.target_hits ?? 0} · SL hits: ${ov.sl_hits ?? 0}</div>
                  ${ipoReady ? `<div class="db-meta">IPO Ready 5d: ${ipoReady.completed}/${ipoReady.total} completed (${ipoReady.pending} pending)</div>` : ""}`;
        }
        case "top_sectors": {
          const d = await fetchCached("data/sector/sectors.json");
          const top = (d.top_sectors || []).slice(0, 7);
          return top.length
            ? `<div class="db-list">${top.map((t) => {
                const wPct = Math.max(8, Math.min(100, Number(t.score || 0)));
                return `
                <div class="db-row">
                  <span style="display:inline-flex;align-items:center;min-width:0;"><span class="db-rank-num">${t.rank}</span><b>${esc(t.sector)}</b></span>
                  <span class="db-sec-bar-wrap">
                    <span class="db-sec-bar" title="Score ${t.score}/100"><i style="width:${wPct}%"></i></span>
                    <span class="db-tiny ${Number(t.ret_1m_pct) >= 0 ? "pos" : "neg"}">${t.score} · ${fmtPct(t.ret_1m_pct)}</span>
                  </span>
                </div>`;
              }).join("")}</div>
               <div class="db-meta">Score &amp; 1M return &middot; As of ${esc(d.asof || "N/A")}</div>`
            : `<div class="db-empty">No sector ranking data.</div>`;
        }
        case "leaders": {
          const d = await fetchCached("data/sector/leaders.json");
          const ind = ((d.groups && d.groups.industries) || []).slice();
          if (!ind.length) return `<div class="db-empty">No leaders/laggards data.</div>`;
          const sorted = ind.sort((a, b) => Number(b.ret_1m_pct || -999) - Number(a.ret_1m_pct || -999));
          const lead = sorted.slice(0, 3);
          const lag = sorted.slice(-2).reverse();
          return `<div class="db-list">
            ${lead.map((x) => `<div class="db-row"><span>▲ ${esc(x.name)}</span><span class="db-tiny pos">${fmtPct(x.ret_1m_pct)}</span></div>`).join("")}
            ${lag.map((x) => `<div class="db-row"><span>▼ ${esc(x.name)}</span><span class="db-tiny neg">${fmtPct(x.ret_1m_pct)}</span></div>`).join("")}
          </div>`;
        }
        case "clusters": {
          const d = await fetchCached("data/sector/clusters.json");
          const rows = (d.industries || []).slice(0, 5);
          return rows.length
            ? `<div class="db-list">${rows.map((r) => `<div class="db-row"><span>${esc(r.name)}</span><span class="db-tiny">${r.h3m_count}/${r.total} (${r.h3m_pct}%)</span></div>`).join("")}</div>`
            : `<div class="db-empty">No cluster data.</div>`;
        }
        case "breakout_signal": {
          const [mb, sum] = await Promise.all([
            fetchCached("data/market_banner.json").catch(() => ({})),
            fetchCached("data/summary.json").catch(() => ({})),
          ]);
          const e50 = mb.pct_above_ema50 != null ? Number(mb.pct_above_ema50) : null;
          const zone = e50 == null ? "YELLOW" : e50 >= 50 ? "GREEN" : e50 >= 40 ? "YELLOW" : "RED";
          const headTxt = zone === "GREEN"
            ? "GREEN: breakouts working"
            : zone === "YELLOW"
              ? "YELLOW: mixed conditions"
              : "RED: breakouts are failing";
          const headCls = zone === "GREEN" ? "is-g" : zone === "YELLOW" ? "is-y" : "is-r";
          const ov = (sum.signal_outcomes && sum.signal_outcomes.overall) || {};
          const winTxt = ov.win_rate_5b_pct != null ? `${ov.win_rate_5b_pct}%` : "N/A";
          const avgTxt = ov.avg_ret_5b_pct != null ? `${ov.avg_ret_5b_pct > 0 ? "+" : ""}${ov.avg_ret_5b_pct}%` : "N/A";
          const cntTxt = ov.count != null ? `${ov.count}` : "N/A";
          return `
            <div class="db-tl-top">
              <div class="db-tl-lamp" aria-label="Breakout signal light: ${zone}">
                <span class="lamp-dot is-r${zone === "RED" ? " on" : ""}"></span>
                <span class="lamp-dot is-y${zone === "YELLOW" ? " on" : ""}"></span>
                <span class="lamp-dot is-g${zone === "GREEN" ? " on" : ""}"></span>
              </div>
              <div class="db-tl-copy">
                <div class="db-tl-title ${headCls}">${esc(headTxt)}</div>
                <div class="db-meta"><b>${e50 != null ? `${e50.toFixed(1)}%` : "N/A"}</b> of NSE stocks above 50 EMA${mb.total_ema50 ? ` (${mb.above_ema50_count}/${mb.total_ema50})` : ""} &middot; As of ${esc(mb.asof || "N/A")}</div>
              </div>
            </div>
            <div class="db-tl-zones">
              <div class="db-tl-z${zone === "GREEN" ? " active" : ""}"><span class="z-dot is-g"></span><b>GREEN</b>${zone === "GREEN" ? ' <span class="db-tag">Today</span>' : ""}<span>50%+ above 50 EMA. Breakouts work best.</span></div>
              <div class="db-tl-z${zone === "YELLOW" ? " active" : ""}"><span class="z-dot is-y"></span><b>YELLOW</b>${zone === "YELLOW" ? ' <span class="db-tag">Today</span>' : ""}<span>40%–50% above 50 EMA. Mixed; breakouts often fail.</span></div>
              <div class="db-tl-z${zone === "RED" ? " active" : ""}"><span class="z-dot is-r"></span><b>RED</b>${zone === "RED" ? ' <span class="db-tag">Today</span>' : ""}<span>Under 40% above 50 EMA. Breakouts fail most.</span></div>
            </div>
            <div class="db-tl-stats">
              <span><b>5B Win Rate:</b> ${esc(winTxt)}</span>
              <span><b>Avg 5B Ret:</b> ${esc(avgTxt)}</span>
              <span><b>Evaluated:</b> ${esc(cntTxt)} signals</span>
            </div>`;
        }
        case "final_call": {
          const [mb, mm] = await Promise.all([
            fetchCached("data/market_banner.json").catch(() => ({})),
            fetchCached("data/sector/market_momentum.json").catch(() => ({})),
          ]);
          const e50 = mb.pct_above_ema50 != null ? Number(mb.pct_above_ema50) : null;
          const zone = e50 == null ? "YELLOW" : e50 >= 50 ? "GREEN" : e50 >= 40 ? "YELLOW" : "RED";
          const call = zone === "GREEN"
            ? { cls: "is-g", head: "Take A+ setups", sub: "Broad participation. Focus on leaders.", remTitle: "Trend is supportive", remBody: "Stick to tight setups with volume confirmation and defined stops.", quote: "Let winners breathe." }
            : zone === "YELLOW"
              ? { cls: "is-y", head: "Half size only", sub: "Selective breakouts working.", remTitle: "Mixed market regime", remBody: "Keep risk small, avoid chasing extended stocks.", quote: "Patience preserves edge." }
              : { cls: "is-r", head: "No new trades*", sub: "Only manage your open positions.", remTitle: "Breakouts are failing", remBody: "Protect your capital. Be patient. Study the stocks that hold up.", quote: "Sitting out is also a decision." };
          const mmTxt = mm.active_metric === "mm_up_pct" && mm.mm_up_pct != null ? `MM% ${mm.mm_up_pct}%` : (mm.mm_today != null ? `MM ${mm.mm_today}` : "MM N/A");
          return `
            <div class="db-call-box ${call.cls}">
              <div class="db-call-head">${esc(call.head)}</div>
              <div class="db-call-sub">${esc(call.sub)}</div>
            </div>
            <div class="db-meta">Signal: <b>${zone}</b> (${e50 != null ? `${e50.toFixed(1)}%` : "N/A"} &gt; 50 EMA) &middot; ${esc(mmTxt)}</div>
            <div class="db-rem-box">
              <div class="db-rem-lbl">Reminder for today</div>
              <b>${esc(call.remTitle)}</b>
              <p>${esc(call.remBody)}</p>
              <em>${esc(call.quote)}</em>
            </div>`;
        }
        case "profit_booking": {
          const mm = await fetchCached("data/sector/market_momentum.json").catch(() => ({}));
          const br = mm.breadth != null && Number.isFinite(Number(mm.breadth)) ? Number(mm.breadth) : null;
          const info = br == null
            ? { pill: "Breadth N/A", cls: "", bullets: ["Check Swing setups page for updated breadth data."] }
            : br < 0.40
              ? { pill: `Breadth ${br.toFixed(2)} · Extreme weakness`, cls: "is-r", bullets: ["Book open trades at 2R to 5R, the same day.", "Look for reversal setups. Bottoms form quietly."] }
              : br < 0.60
                ? { pill: `Breadth ${br.toFixed(2)} · Mixed breadth`, cls: "is-y", bullets: ["Sell 50% at 2R–3R into strength.", "Trail the remainder on EMA 21 or prior day's low."] }
                : { pill: `Breadth ${br.toFixed(2)} · Strong breadth`, cls: "is-g", bullets: ["Hold leading winners longer (trail EMA 21 / 50).", "Avoid selling strong breakouts too early."] };
          return `
            <div class="db-meta">Follows breadth: stocks above vs below their 20-day average.</div>
            <div class="db-pb-pill ${info.cls}">${esc(info.pill)}</div>
            <ul class="db-pb-list">${info.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`;
        }
        case "breadth": {
          const d = await fetchCached("data/sector/market_momentum.json");
          const usePct = d.active_metric === "mm_up_pct" && d.mm_up_pct != null;
          const mmTxt = usePct ? `MM% <b>${d.mm_up_pct}%</b>` : `MM <b>${d.mm_today ?? "N/A"}</b>`;
          return `<div class="db-kpi">${mmTxt} · ${esc(d.zone || "—")}</div>
                  <div class="db-meta">${esc(d.zone_note || "")}</div>
                  <div class="db-meta">52W High: ${d.pct_52wh ?? "N/A"}% · 52W Low: ${d.pct_52wl ?? "N/A"}% · Breadth: ${d.breadth ?? "N/A"}</div>`;
        }
        case "rotation": {
          const d = await fetchCached("data/sector/rrg.json");
          const secs = (d.weekly && d.weekly.sectors) || {};
          const entries = Object.entries(secs).slice(0, 6);
          if (!entries.length) return `<div class="db-empty">No rotation data.</div>`;
          return `<div class="db-list">${entries.map(([name, pts]) => {
            const last = Array.isArray(pts) && pts.length ? pts[pts.length - 1] : [100, 100];
            const quad = last[0] >= 100 && last[1] >= 100 ? "Leading" : last[0] >= 100 ? "Weakening" : last[1] >= 100 ? "Improving" : "Lagging";
            const cls = quad === "Leading" ? "pos" : quad === "Lagging" ? "neg" : "";
            return `<div class="db-row"><span>${esc(name)}</span><span class="db-tiny ${cls}">${quad} (${last[0].toFixed(1)}, ${last[1].toFixed(1)})</span></div>`;
          }).join("")}</div>`;
        }
        case "fii_dii": {
          const d = await fetchCached("data/fii_dii.json");
          const lc = d.latest_cash || {};
          const fiiNet = lc.fii ? lc.fii.net : null;
          const diiNet = lc.dii ? lc.dii.net : null;
          const vix = d.india_vix ? d.india_vix.last : null;
          return `<div class="db-list">
            <div class="db-row"><span>FII Cash</span><span class="db-tiny ${Number(fiiNet) >= 0 ? "pos" : "neg"}">${fmtCr(fiiNet)}</span></div>
            <div class="db-row"><span>DII Cash</span><span class="db-tiny ${Number(diiNet) >= 0 ? "pos" : "neg"}">${fmtCr(diiNet)}</span></div>
            <div class="db-row"><span>India VIX</span><span class="db-tiny">${vix ?? "N/A"} ${d.india_vix && d.india_vix.regime ? `(${esc(d.india_vix.regime)})` : ""}</span></div>
          </div>
          <div class="db-meta">As of ${esc(d.asof || "N/A")}</div>`;
        }
        case "watchlist": {
          const stars = getStarred();
          const holdings = getHoldings();
          return `<div class="db-kpi-row">
                    <span class="db-kpi-pill"><b>${stars.length}</b> starred</span>
                    <span class="db-kpi-pill"><b>${holdings.length}</b> holdings</span>
                  </div>
                  ${stars.length
                    ? `<div class="db-chip-row">${stars.slice(0, 12).map(symBtn).join("")}</div>`
                    : `<div class="db-empty">Star stocks anywhere in TradeMatrix to pin them here.</div>`}`;
        }
        case "swing_setups": {
          const d = await fetchCached("data/sector/setups-daily.json");
          const grps = (d.groups || []).slice(0, 4);
          return grps.length
            ? `<div class="db-kpi-row"><span class="db-kpi-pill"><b>${d.count ?? 0}</b> daily setups</span></div>
               <div class="db-list">${grps.map((g) => `<div class="db-row"><span>${esc(g.sector)}${g.in_top7 ? ' <span class="db-tag">TOP 7</span>' : ""}</span><span class="db-count-pill">${g.count}</span></div>`).join("")}</div>
               <div class="db-chip-row">${(grps[0].symbols || []).slice(0, 5).map(symBtn).join("")}</div>`
            : `<div class="db-empty">No daily swing setups loaded.</div>`;
        }
        case "young_ipos": {
          const d = await fetchCached("data/ipo_base_summary.json");
          const c = d.counts || {};
          const rows = (d.rows || []).slice(0, 6);
          return `<div class="db-kpi"><b>${c.Triggered || 0}</b> Triggered · <b>${c.Ready || 0}</b> Ready · <b>${c.Forming || 0}</b> Forming</div>
                  <div class="db-chip-row">${rows.map((r) => symBtn(r.symbol)).join("")}</div>
                  <div class="db-meta">${d.universe_count || 0} young IPOs (≤2M) · ${esc(d.generated_at_ist || "")}</div>`;
        }
        case "ipo_ready":
        case "ipo_watch":
        case "ipo_avoid": {
          const key = type === "ipo_ready" ? "ready" : type === "ipo_watch" ? "watch" : "avoid";
          const d = await fetchCached("data/ipo_lists.json");
          const list = (d.lists && d.lists[key]) || [];
          const label = key === "ready" ? "● Ready" : key === "watch" ? "◆ Watch" : "▼ Avoid";
          return list.length
            ? `<div class="db-kpi"><b>${list.length}</b> ${label}</div>
               <div class="db-chip-row">${list.slice(0, 10).map((r) => symBtn(r.symbol)).join("")}</div>
               <div class="db-meta">Snapshot: ${esc(d.snapshot_date || d.asof || "N/A")}</div>`
            : `<div class="db-empty">No stocks in ${label} right now.</div>`;
        }
        case "chart": {
          const d = await fetchCached(`data/fundamentals/${encodeURIComponent(linked)}.json`);
          const target = (d.peers || []).find((p) => p.is_target);
          return `<div class="db-row"><span><b>${esc(linked)}</b> · ${esc(d.industry || "")}</span><button type="button" class="db-link-btn" data-db-drawer="${esc(linked)}">Full chart &rarr;</button></div>
                  ${miniSparkline(target && target.quarters)}`;
        }
        case "fundamentals": {
          const d = await fetchCached(`data/fundamentals/${encodeURIComponent(linked)}.json`);
          const m = d.metrics || {};
          return `<div class="db-kpi"><b>${esc(linked)}</b> · Rank <b>#${esc(d.rank)}/${esc(d.group_size)}</b> · Score <b>${d.score ?? "N/A"}</b></div>
                  <div class="db-list">
                    <div class="db-row"><span>Sales YoY</span><span class="db-tiny">${fmtPct(m.sales_yoy_pct)}</span></div>
                    <div class="db-row"><span>PAT YoY</span><span class="db-tiny">${fmtPct(m.pat_yoy_pct)}</span></div>
                    <div class="db-row"><span>ROE</span><span class="db-tiny">${m.roe_pct != null ? m.roe_pct.toFixed(1) + "%" : "N/A"} (${esc(m.roe_trend_label || "—")})</span></div>
                  </div>
                  <div class="db-meta">${esc(d.latest_quarter || "")} · Ranks compare numbers only.</div>`;
        }
        case "results": {
          const d = await fetchCached(`data/fundamentals/${encodeURIComponent(linked)}.json`);
          const ri = d.results_info || {};
          const tag = ri.is_announced ? `<span class="db-tag neg">Announced</span>` : `<span class="db-tag">SEBI deadline</span>`;
          return `<div class="db-kpi"><b>${esc(linked)}</b> ${tag}</div>
                  <div class="db-meta">${esc(ri.label || "N/A")} ${ri.days_left != null ? `(${ri.days_left} days left)` : ""}</div>`;
        }
        case "news": {
          const d = await fetchCached("data/news_filings.json");
          const all = []
            .concat((d.tabs && d.tabs.ipos) || [], (d.tabs && d.tabs.swing) || [], (d.tabs && d.tabs.weekly) || [])
            .filter((x) => x.sentiment === "Negative" || x.sentiment === "Positive");
          const seen = new Set();
          const top = [];
          for (const it of all) {
            const k = `${it.symbol}|${it.subject}|${String(it.an_dt || "").slice(0, 10)}`;
            if (seen.has(k)) continue;
            seen.add(k);
            top.push(it);
            if (top.length >= 5) break;
          }
          return top.length
            ? `<div class="db-list">${top.map((n) => `
                <div class="db-row"><span>${symBtn(n.symbol)} <span class="db-tiny ${n.sentiment === "Negative" ? "neg" : "pos"}">${n.sentiment === "Negative" ? "▼" : "▲"} ${esc(n.subject)}</span></span></div>`).join("")}</div>
               <div class="db-meta">Automatic tags · read original filing first.</div>`
            : `<div class="db-empty">No highlighted filings.</div>`;
        }
        case "events": {
          const d = await fetchCached("data/events.json");
          const groups = d.groups || [];
          const fnoSum = d.fno_summary || {};
          const flat = [];
          for (const g of groups) {
            for (const ev of (g.events || [])) {
              flat.push({ date: g.label || g.date, ...ev });
            }
          }
          // Highlight F&O events first, then chronologically
          flat.sort((a, b) => ((b.is_fno ? 1 : 0) - (a.is_fno ? 1 : 0)) || ((a.days_away ?? 999) - (b.days_away ?? 999)));
          const top = flat.slice(0, 6);
          const fnoBar = `<div class="db-kpi-row" style="margin-bottom:6px;">
            <span class="db-kpi-pill"><b>${fnoSum.next_7d ?? 0}</b> F&amp;O (7d)</span>
            <span class="db-kpi-pill"><b>${fnoSum.total_30d ?? 0}</b> F&amp;O (30d)</span>
          </div>`;
          return fnoBar + (top.length
            ? `<div class="db-list">${top.map((ev) => `<div class="db-row"><span>${symBtn(ev.symbol)}${ev.is_fno ? ' <span class="db-tag">F&amp;O</span>' : ""} <span class="db-tiny">${esc(ev.type || "Results")}</span></span><span class="db-tiny">${esc(ev.date)}</span></div>`).join("")}</div>`
            : `<div class="db-empty">No upcoming events in next 30 days.</div>`);
        }
        case "position_size": {
          return `<form class="db-calc" data-db-calc="1">
            <label>Capital (₹) <input type="number" name="cap" value="100000" min="100" step="1000" /></label>
            <label>Risk (%) <input type="number" name="risk" value="1" min="0.1" max="10" step="0.1" /></label>
            <label>Entry (₹) <input type="number" name="entry" value="500" min="1" step="0.5" /></label>
            <label>Stop (₹) <input type="number" name="stop" value="475" min="0.1" step="0.5" /></label>
            <div class="db-calc-out" data-db-calc-out="1">Qty: <b>40</b> · Invest: ₹20,000 · Loss: ₹1,000</div>
          </form>`;
        }
        case "journal": {
          const items = getJournal();
          if (!items.length) return `<div class="db-empty">No journal entries yet. Open Journal to log your first trade.</div>`;
          const openItems = items.filter((t) => t && t.status !== "Closed");
          const acct = Math.max(1, Number(localStorage.getItem("tightcoil-account-size") || 100000));
          let riskRs = 0;
          const noStop = [];
          for (const t of openItems) {
            const e = Number(t.entry || 0);
            const sl = (t.stop === null || t.stop === undefined || t.stop === "") ? 0 : Number(t.stop);
            const q = Number(t.qty || 0);
            if (e <= 0 || q <= 0) continue;
            if (!Number.isFinite(sl) || sl <= 0) noStop.push(String(t.symbol || "?").toUpperCase());
            else riskRs += Math.max(0, String(t.side || "Long") === "Short" ? sl - e : e - sl) * q;
          }
          const riskPct = ((riskRs / acct) * 100).toFixed(2);
          return `<div class="db-kpi"><b>${openItems.length}</b> open / ${items.length} total &middot; Risk <b>₹${Math.round(riskRs).toLocaleString("en-IN")}</b> (${riskPct}%)</div>
                  ${noStop.length ? `<div class="db-meta" style="color:var(--down);font-weight:700;">&#9888; No stop set: ${esc(noStop.join(", "))}</div>` : ""}
                  <div class="db-list">${items.slice(-3).reverse().map((t) => `<div class="db-row"><span>${symBtn(t.symbol || "—")}</span><span class="db-tiny">${esc(t.status || t.date || "")}</span></div>`).join("")}</div>`;
        }
        default:
          return `<div class="db-empty">Widget ready.</div>`;
      }
    } catch (err) {
      if (LINKED_TYPES.has(type)) {
        return `<div class="db-empty">No pre-computed ${esc(type)} for <b>${esc(linked)}</b> yet. <button type="button" class="db-link-btn" data-db-drawer="${esc(linked)}">Open chart &rarr;</button></div>`;
      }
      return `<div class="db-empty">Could not load data (${esc(err.message || "error")}).</div>`;
    }
  }

  function sizeSpan(size) {
    if (size === "L") return "db-size-l";
    if (size === "S") return "db-size-s";
    return "db-size-m";
  }

  function bindWidgetCalc(card) {
    const form = card.querySelector("[data-db-calc]");
    if (!form) return;
    const out = form.querySelector("[data-db-calc-out]");
    const compute = () => {
      const cap = Math.max(0, Number(form.cap.value) || 0);
      const riskPct = Math.max(0, Number(form.risk.value) || 0);
      const entry = Math.max(0, Number(form.entry.value) || 0);
      const stop = Math.max(0, Number(form.stop.value) || 0);
      if (entry <= stop || entry <= 0) {
        out.textContent = "Stop must be below entry.";
        return;
      }
      const riskAmt = cap * (riskPct / 100);
      const qty = Math.floor(riskAmt / (entry - stop));
      const inv = qty * entry;
      const loss = qty * (entry - stop);
      out.innerHTML = `Qty: <b>${qty}</b> · Invest: ₹${Math.round(inv).toLocaleString("en-IN")} · Loss: ₹${Math.round(loss).toLocaleString("en-IN")}`;
    };
    form.addEventListener("input", compute);
    compute();
  }

  function hydrateWidget(container, widgetEl) {
    if (!widgetEl || widgetEl.getAttribute("data-loaded") === "1") return;
    const type = widgetEl.getAttribute("data-type");
    const body = widgetEl.querySelector(".db-w-body");
    if (!body) return;
    widgetEl.setAttribute("data-loaded", "1");
    body.innerHTML = `<div class="db-loading">Loading…</div>`;
    renderWidgetBody(type).then((html) => {
      body.innerHTML = html;
      bindWidgetCalc(body);
      bindBodyInteractions(container, body);
    });
  }

  function refreshLinkedWidgets(container) {
    container.querySelectorAll(".db-widget").forEach((el) => {
      const t = el.getAttribute("data-type");
      if (LINKED_TYPES.has(t)) {
        el.setAttribute("data-loaded", "0");
        const pill = el.querySelector(".db-linked-sym");
        if (pill) pill.textContent = state.linkedSymbol;
        hydrateWidget(container, el);
      }
    });
  }

  function bindBodyInteractions(container, scope) {
    scope.querySelectorAll("[data-db-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-db-sym");
        if (!sym) return;
        const tab = activeTab();
        if (hasLinkedWidget(tab)) {
          state.linkedSymbol = sym.toUpperCase();
          saveState();
          refreshLinkedWidgets(container);
        } else if (window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });
    scope.querySelectorAll("[data-db-drawer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-db-drawer");
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });
  }

  function setupLazyObserver(container) {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    const cards = container.querySelectorAll(".db-widget");
    if (typeof IntersectionObserver !== "function") {
      cards.forEach((c) => hydrateWidget(container, c));
      return;
    }
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          hydrateWidget(container, e.target);
          observer.unobserve(e.target);
        }
      }
    }, { rootMargin: "160px 0px" });
    cards.forEach((c) => observer.observe(c));
  }

  function buildFullBackup() {
    return {
      schema_version: 2,
      exported_at: new Date().toISOString(),
      note: "TradeMatrix browser backup (watchlist, holdings, journal, dashboard layout).",
      starred: getStarred(),
      holdings: getHoldings(),
      trades: getJournal(),
      dashboard_layout: state,
    };
  }

  function validateFullBackup(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Backup file must be a JSON object.");
    }
    const starred = Array.isArray(raw.starred)
      ? Array.from(new Set(raw.starred.map((s) => String(s || "").trim().toUpperCase()).filter((s) => /^[A-Z0-9._&-]{1,24}$/.test(s))))
      : null;
    const tradesIn = raw.trades ?? raw.journal;
    const trades = Array.isArray(tradesIn)
      ? tradesIn.filter((t) => t && typeof t === "object" && String(t.symbol || "").trim())
      : null;
    const holdings = Array.isArray(raw.holdings)
      ? raw.holdings.filter((h) => h && typeof h === "object" && String(h.symbol || "").trim())
      : null;
    let layout = null;
    if (raw.dashboard_layout && typeof raw.dashboard_layout === "object" && Array.isArray(raw.dashboard_layout.tabs)) {
      const cleanTabs = raw.dashboard_layout.tabs
        .filter((t) => t && typeof t === "object" && String(t.name || "").trim() && Array.isArray(t.widgets))
        .map((t) => ({
          id: String(t.id || uid("tab")),
          name: String(t.name).trim().slice(0, 24),
          widgets: t.widgets
            .filter((w) => w && typeof w === "object" && DEF_MAP.has(w.type))
            .map((w) => ({
              id: String(w.id || uid("w")),
              type: w.type,
              size: ["S", "M", "L"].includes(w.size) ? w.size : "M",
            })),
        }));
      if (cleanTabs.length) {
        layout = {
          activeTabId: cleanTabs.some((t) => t.id === raw.dashboard_layout.activeTabId) ? raw.dashboard_layout.activeTabId : cleanTabs[0].id,
          locked: Boolean(raw.dashboard_layout.locked),
          linkedSymbol: String(raw.dashboard_layout.linkedSymbol || DEFAULT_SYMBOL).toUpperCase().slice(0, 24),
          tabs: cleanTabs,
        };
      }
    }
    if (!starred && !trades && !holdings && !layout) {
      throw new Error("Backup JSON contains no valid watchlist, journal, holdings, or dashboard layout data.");
    }
    return { schema_version: Number(raw.schema_version || 1), starred, trades, holdings, dashboard_layout: layout };
  }

  function renderImportModal() {
    if (!importPreview) return "";
    const curStars = getStarred().length;
    const curTrades = getJournal().length;
    const curHold = getHoldings().length;
    const curTabs = state.tabs.length;
    const curWidgets = state.tabs.reduce((a, t) => a + t.widgets.length, 0);
    const p = importPreview;
    const newTabs = p.dashboard_layout ? p.dashboard_layout.tabs.length : 0;
    const newWidgets = p.dashboard_layout ? p.dashboard_layout.tabs.reduce((a, t) => a + t.widgets.length, 0) : 0;
    return `
      <div class="db-modal-backdrop" id="dbImportBackdrop">
        <div class="db-modal" role="dialog" aria-modal="true" aria-label="Preview backup import" style="max-width:480px;">
          <div class="db-modal-head">
            <strong>Preview Backup Import (v${esc(p.schema_version)})</strong>
            <button type="button" class="press btn-sm" id="dbImportCancel">Cancel</button>
          </div>
          <div class="db-modal-body">
            <div class="db-list">
              <div class="db-row"><span>Watchlist stars</span><span class="db-tiny">${curStars} &rarr; ${p.starred ? p.starred.length : "unchanged"}</span></div>
              <div class="db-row"><span>Journal trades</span><span class="db-tiny">${curTrades} &rarr; ${p.trades ? p.trades.length : "unchanged"}</span></div>
              <div class="db-row"><span>Holdings</span><span class="db-tiny">${curHold} &rarr; ${p.holdings ? p.holdings.length : "unchanged"}</span></div>
              <div class="db-row"><span>Dashboard tabs / widgets</span><span class="db-tiny">${curTabs}/${curWidgets} &rarr; ${p.dashboard_layout ? `${newTabs}/${newWidgets}` : "unchanged"}</span></div>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;">
              <input type="radio" name="dbImpMode" value="merge" checked /> Merge (keep existing + add new)
            </label>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;">
              <input type="radio" name="dbImpMode" value="replace" /> Replace existing data (overwrites)
            </label>
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:6px;">
              <button type="button" class="press btn-sm" id="dbImportCancel2">Cancel</button>
              <button type="button" class="press btn-sm db-add-btn" id="dbImportConfirm">Confirm Import</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderAddModal() {
    if (!modalOpen) return "";
    const groups = {};
    for (const def of WIDGET_DEFS) {
      (groups[def.group] = groups[def.group] || []).push(def);
    }
    return `
      <div class="db-modal-backdrop" id="dbModalBackdrop">
        <div class="db-modal" role="dialog" aria-modal="true" aria-label="Add widget">
          <div class="db-modal-head">
            <strong>Add Widget (${WIDGET_DEFS.length})</strong>
            <button type="button" class="press btn-sm" id="dbModalClose">Close &times;</button>
          </div>
          <div class="db-modal-body">
            ${Object.entries(groups).map(([grp, defs]) => `
              <div class="db-grp">
                <div class="db-grp-title">${esc(grp)}</div>
                <div class="db-grp-grid">
                  ${defs.map((d) => `
                    <button type="button" class="db-add-item" data-db-add="${esc(d.type)}">
                      <strong>${d.linked ? '<span class="db-link-dot" title="Linked to symbol taps"></span> ' : ""}${esc(d.title)}</strong>
                      <span>${esc(d.desc)}</span>
                    </button>`).join("")}
                </div>
              </div>`).join("")}
          </div>
        </div>
      </div>`;
  }

  function catClass(group) {
    const g = String(group || "").toLowerCase();
    if (g.includes("sector")) return "db-cat-sectors";
    if (g.includes("trading")) return "db-cat-trading";
    if (g.includes("ipo")) return "db-cat-ipos";
    if (g.includes("linked")) return "db-cat-linked";
    if (g.includes("news")) return "db-cat-news";
    return "db-cat-scanner";
  }

  function render(container) {
    if (!container) return;
    const tab = activeTab();
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const linkedPresent = hasLinkedWidget(tab);

    container.innerHTML = `
      <div class="db-wrap">
        <div class="db-head card-frame">
          <div class="db-head-left">
            <div class="db-title-row">
              <h2 class="db-title">My Dashboard</h2>
              ${linkedPresent ? `<span class="db-link-status"><span class="db-link-dot"></span> Linked: <span id="dbLinkedBadge">${esc(state.linkedSymbol)}</span></span>` : ""}
            </div>
            <p class="db-sub">
              ${linkedPresent
                ? `Tapping any symbol updates all blue-dot widgets in place.`
                : `Personal command center saved in this browser. Add Chart, Fundamentals, or Results to link symbols.`}
            </p>
          </div>
          <div class="db-head-actions">
            <div class="db-act-group">
              <button type="button" class="press btn-sm db-add-btn" id="dbOpenAddBtn" ${state.locked ? "disabled" : ""}>+ Widget</button>
              <button type="button" class="press btn-sm" id="dbThemeBtn" title="Toggle light/dark mode">${isDark ? "&#9728; Light" : "&#9790; Dark"}</button>
            </div>
            <div class="db-act-group">
              <button type="button" class="press btn-sm" id="dbUndoBtn" ${undoStack.length ? "" : "disabled"}>Undo</button>
              <button type="button" class="press btn-sm${state.locked ? " is-locked" : ""}" id="dbLockBtn">${state.locked ? "&#128274; Locked" : "&#128275; Lock"}</button>
              <button type="button" class="press btn-sm" id="dbResetBtn">Reset</button>
            </div>
            <div class="db-act-group">
              <button type="button" class="press btn-sm" id="dbExportBtn" title="Export watchlist, journal & dashboard JSON">Export</button>
              <button type="button" class="press btn-sm" id="dbImportBtn" title="Import backup JSON with preview">Import</button>
            </div>
            <input type="file" id="dbImportFile" accept=".json,application/json" hidden />
          </div>
        </div>

        <div class="db-quick-links">
          ${QUICK_LINKS.map((l) => `<button type="button" class="press db-ql-btn" data-db-go="${esc(l.nav)}">${esc(l.label)}</button>`).join("")}
        </div>

        <div class="db-tabs-bar" role="tablist" aria-label="Dashboard tabs">
          ${state.tabs.map((t) => `
            <button type="button" role="tab" aria-selected="${t.id === tab.id ? "true" : "false"}" class="db-tab${t.id === tab.id ? " active" : ""}" data-db-tab="${esc(t.id)}">${esc(t.name)}</button>
          `).join("")}
          <button type="button" class="db-tab-act" id="dbAddTabBtn" title="Add tab">+ Tab</button>
          <button type="button" class="db-tab-act" id="dbRenTabBtn" title="Rename active tab">Rename</button>
          ${state.tabs.length > 1 ? `<button type="button" class="db-tab-act db-tab-del" id="dbDelTabBtn" title="Delete active tab">Delete</button>` : ""}
        </div>

        <div class="db-grid${state.locked ? " is-locked" : ""}" id="dbGrid">
          ${tab.widgets.length ? tab.widgets.map((w, idx) => {
            const def = DEF_MAP.get(w.type) || { title: w.type, nav: "scanner", group: "Scanner" };
            return `
              <article class="db-widget card-frame ${sizeSpan(w.size)} ${catClass(def.group)}" data-id="${esc(w.id)}" data-type="${esc(w.type)}" draggable="${state.locked ? "false" : "true"}">
                <header class="db-w-head">
                  <div class="db-w-title-wrap">
                    <span class="db-w-cat">${esc(def.group || "Widget")}</span>
                    <div class="db-w-title">
                      ${def.linked ? `<span class="db-link-dot" title="Symbol-linked widget"></span>` : ""}
                      <strong>${esc(def.title)}</strong>
                      ${def.linked ? `<span class="db-linked-sym">${esc(state.linkedSymbol)}</span>` : ""}
                    </div>
                  </div>
                  <div class="db-w-ctrl">
                    ${state.locked ? "" : `
                      <button type="button" class="db-mini-btn db-mv-btn" data-db-move="-1" data-wid="${esc(w.id)}" title="Move up" ${idx === 0 ? "disabled" : ""}>&uarr;</button>
                      <button type="button" class="db-mini-btn db-mv-btn" data-db-move="1" data-wid="${esc(w.id)}" title="Move down" ${idx === tab.widgets.length - 1 ? "disabled" : ""}>&darr;</button>
                      ${["S", "M", "L"].map((sz) => `<button type="button" class="db-mini-btn${w.size === sz ? " active" : ""}" data-db-size="${sz}" data-wid="${esc(w.id)}" title="Resize ${sz}">${sz}</button>`).join("")}
                      <button type="button" class="db-mini-btn db-rm-btn" data-db-rm="${esc(w.id)}" title="Remove widget">&times;</button>
                    `}
                    <button type="button" class="db-mini-btn db-open-btn" data-db-go="${esc(def.nav)}" title="Open full view">Open &rarr;</button>
                  </div>
                </header>
                <div class="db-w-body"><div class="db-loading">Waiting to scroll into view…</div></div>
              </article>`;
          }).join("") : `<div class="card-frame db-empty-tab">No widgets in this tab. Click <b>+ Widget</b> to add one.</div>`}
        </div>

        <p class="db-disclaimer">Education only, not investment advice, not SEBI-registered.</p>
      </div>
      ${renderAddModal()}
      ${renderImportModal()}
    `;

    // Bind top actions
    container.querySelector("#dbThemeBtn")?.addEventListener("click", () => {
      document.getElementById("themeToggle")?.click();
      setTimeout(() => render(container), 20);
    });
    container.querySelector("#dbOpenAddBtn")?.addEventListener("click", () => {
      if (state.locked) return;
      modalOpen = true;
      render(container);
    });
    container.querySelector("#dbModalClose")?.addEventListener("click", () => {
      modalOpen = false;
      render(container);
    });
    container.querySelector("#dbModalBackdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "dbModalBackdrop") { modalOpen = false; render(container); }
    });
    container.querySelectorAll("[data-db-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.getAttribute("data-db-add");
        const def = DEF_MAP.get(type);
        if (!def) return;
        pushUndo();
        activeTab().widgets.push({ id: uid("w"), type, size: def.defaultSize || "M" });
        modalOpen = false;
        saveState();
        render(container);
      });
    });

    container.querySelector("#dbUndoBtn")?.addEventListener("click", () => {
      if (!undoStack.length) return;
      try { state = JSON.parse(undoStack.pop()); saveState(); } catch (e) {}
      render(container);
    });
    container.querySelector("#dbLockBtn")?.addEventListener("click", () => {
      state.locked = !state.locked;
      saveState();
      render(container);
    });
    container.querySelector("#dbResetBtn")?.addEventListener("click", () => {
      pushUndo();
      state = defaultState();
      saveState();
      render(container);
    });

    container.querySelector("#dbExportBtn")?.addEventListener("click", () => {
      const payload = buildFullBackup();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tradematrix-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    container.querySelector("#dbImportBtn")?.addEventListener("click", () => {
      container.querySelector("#dbImportFile")?.click();
    });

    container.querySelector("#dbImportFile")?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        window.alert("Backup file is too large (max 2 MB).");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = validateFullBackup(JSON.parse(String(reader.result || "{}")));
          importPreview = parsed;
          render(container);
        } catch (err) {
          window.alert(`Invalid backup JSON: ${err.message}`);
        }
      };
      reader.readAsText(file);
    });

    const closeImp = () => { importPreview = null; render(container); };
    container.querySelector("#dbImportCancel")?.addEventListener("click", closeImp);
    container.querySelector("#dbImportCancel2")?.addEventListener("click", closeImp);
    container.querySelector("#dbImportBackdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "dbImportBackdrop") closeImp();
    });
    container.querySelector("#dbImportConfirm")?.addEventListener("click", () => {
      if (!importPreview) return;
      const modeEl = container.querySelector('input[name="dbImpMode"]:checked');
      const isReplace = modeEl && modeEl.value === "replace";
      if (importPreview.starred) {
        const nextStars = isReplace ? importPreview.starred : Array.from(new Set([...getStarred(), ...importPreview.starred]));
        try { localStorage.setItem(STARRED_KEY, JSON.stringify(nextStars)); } catch (_) {}
      }
      if (importPreview.holdings) {
        const nextHold = isReplace ? importPreview.holdings : [...getHoldings(), ...importPreview.holdings];
        try { localStorage.setItem(HOLDINGS_KEY, JSON.stringify(nextHold)); } catch (_) {}
      }
      if (importPreview.trades) {
        const curT = isReplace ? [] : getJournal();
        const ids = new Set(curT.map((x) => x.id).filter(Boolean));
        const merged = [...curT];
        for (const t of importPreview.trades) {
          if (t.id && ids.has(t.id)) continue;
          merged.push(t);
        }
        try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(merged)); } catch (_) {}
      }
      if (importPreview.dashboard_layout) {
        pushUndo();
        state = isReplace
          ? importPreview.dashboard_layout
          : {
              ...state,
              tabs: [...state.tabs, ...importPreview.dashboard_layout.tabs.map((t) => ({ ...t, id: uid("tab") }))],
            };
        saveState();
      }
      importPreview = null;
      render(container);
    });

    // Tabs
    container.querySelectorAll("[data-db-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTabId = btn.getAttribute("data-db-tab");
        saveState();
        render(container);
      });
    });
    container.querySelector("#dbAddTabBtn")?.addEventListener("click", () => {
      const name = window.prompt("New dashboard tab name:", `Tab ${state.tabs.length + 1}`);
      if (!name || !name.trim()) return;
      pushUndo();
      const id = uid("tab");
      state.tabs.push({ id, name: name.trim().slice(0, 24), widgets: [] });
      state.activeTabId = id;
      saveState();
      render(container);
    });
    container.querySelector("#dbRenTabBtn")?.addEventListener("click", () => {
      const cur = activeTab();
      const name = window.prompt("Rename dashboard tab:", cur.name);
      if (!name || !name.trim()) return;
      pushUndo();
      cur.name = name.trim().slice(0, 24);
      saveState();
      render(container);
    });
    container.querySelector("#dbDelTabBtn")?.addEventListener("click", () => {
      if (state.tabs.length <= 1) return;
      pushUndo();
      const curId = state.activeTabId;
      state.tabs = state.tabs.filter((t) => t.id !== curId);
      state.activeTabId = state.tabs[0].id;
      saveState();
      render(container);
    });

    // Navigation buttons
    container.querySelectorAll("[data-db-go]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nav = btn.getAttribute("data-db-go");
        if (nav && window.TightCoilApp && typeof window.TightCoilApp.goTo === "function") {
          window.TightCoilApp.goTo(nav);
        }
      });
    });

    // Widget controls (resize / move / remove)
    container.querySelectorAll("[data-db-size]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-wid");
        const sz = btn.getAttribute("data-db-size");
        const w = activeTab().widgets.find((x) => x.id === id);
        if (!w || w.size === sz) return;
        pushUndo();
        w.size = sz;
        saveState();
        render(container);
      });
    });
    container.querySelectorAll("[data-db-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-wid");
        const delta = Number(btn.getAttribute("data-db-move"));
        const list = activeTab().widgets;
        const i = list.findIndex((x) => x.id === id);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= list.length) return;
        pushUndo();
        const tmp = list[i];
        list[i] = list[j];
        list[j] = tmp;
        saveState();
        render(container);
      });
    });
    container.querySelectorAll("[data-db-rm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-db-rm");
        pushUndo();
        activeTab().widgets = activeTab().widgets.filter((x) => x.id !== id);
        saveState();
        render(container);
      });
    });

    // Drag & drop (desktop, when unlocked)
    if (!state.locked) {
      container.querySelectorAll(".db-widget").forEach((card) => {
        card.addEventListener("dragstart", () => {
          dragId = card.getAttribute("data-id");
          card.classList.add("is-dragging");
        });
        card.addEventListener("dragend", () => {
          dragId = null;
          card.classList.remove("is-dragging");
          container.querySelectorAll(".db-widget.is-over").forEach((x) => x.classList.remove("is-over"));
        });
        card.addEventListener("dragover", (e) => {
          if (!dragId || dragId === card.getAttribute("data-id")) return;
          e.preventDefault();
          card.classList.add("is-over");
        });
        card.addEventListener("dragleave", () => card.classList.remove("is-over"));
        card.addEventListener("drop", (e) => {
          e.preventDefault();
          const targetId = card.getAttribute("data-id");
          if (!dragId || !targetId || dragId === targetId) return;
          const list = activeTab().widgets;
          const fromIdx = list.findIndex((x) => x.id === dragId);
          const toIdx = list.findIndex((x) => x.id === targetId);
          if (fromIdx < 0 || toIdx < 0) return;
          pushUndo();
          const [moved] = list.splice(fromIdx, 1);
          list.splice(toIdx, 0, moved);
          saveState();
          render(container);
        });
      });
    }

    setupLazyObserver(container);
  }

  window.TightCoilDashboard = {
    render,
    setLinkedSymbol(sym, container) {
      if (!sym) return;
      state.linkedSymbol = String(sym).toUpperCase();
      saveState();
      if (container) refreshLinkedWidgets(container);
    },
    getWidgetCount: () => WIDGET_DEFS.length,
  };
})();
