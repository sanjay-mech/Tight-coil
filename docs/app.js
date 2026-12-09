(function () {
  "use strict";

  const THEME_STORAGE_KEY = "tightcoil-theme";

  const state = {
    summary: null,
    tf: "1d",
    univ: "ALL",
    tightOnly: false,
    dryVolOnly: false,
    search: "",
    selectedSymbol: null,
    chartTf: "1d",
    chartDataCache: new Map(),
    tvChart: null,
    theme: "dark",
    sort: {},
  };

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeFilename(sym) {
    return String(sym || "").replace(/[^A-Za-z0-9._-]+/g, "_");
  }

  // ---- display helpers ----
  function humanRule(name) {
    const s = String(name || "").replace(/_/g, " ").trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  function fmtSignalTime(ts) {
    const m = String(ts || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) return String(ts || "");
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const day = `${Number(m[3])} ${months[Number(m[2]) - 1]}`;
    const hhmm = `${m[4]}:${m[5]}`;
    return hhmm === "00:00" ? day : `${day}, ${hhmm}`;
  }

  function readSavedTheme() {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (e) {}
    return "dark";
  }

  function saveTheme(theme) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch (e) {}
  }

  function applyTheme(theme, rerenderChart) {
    state.theme = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    saveTheme(state.theme);

    const icon = document.getElementById("themeIcon");
    const label = document.getElementById("themeLabel");
    if (icon) icon.innerHTML = state.theme === "dark" ? "&#9788;" : "&#9790;";
    if (label) label.textContent = state.theme === "dark" ? "Light" : "Dark";

    if (rerenderChart && state.selectedSymbol) {
      const payload = state.chartDataCache.get(state.selectedSymbol);
      if (payload) renderChart(payload);
    }
  }

  function getChartPalette() {
    if (state.theme === "light") {
      return {
        bg: "#ffffff",
        text: "#5a564c",
        grid: "rgba(27, 26, 22, 0.08)",
        border: "#dcd7c9",
        up: "#15803d",
        down: "#b91c1c",
        upVol: "rgba(21, 128, 61, 0.28)",
        downVol: "rgba(185, 28, 28, 0.28)",
        trigger: "#c98a00",
        stop: "#b91c1c",
        coil: "#8a5d00",
        ema9: "#15803d",
        ema21: "#c98a00",
        ema50: "#0369a1",
        ema200: "#7e22ce",
        pivotR2: "#b91c1c",
        pivotR1: "#dc2626",
        pivotP: "#6b675b",
        pivotS1: "#16a34a",
        pivotS2: "#15803d",
      };
    }
    return {
      bg: "#161615",
      text: "#b8b3a6",
      grid: "rgba(242, 239, 230, 0.06)",
      border: "#2c2b27",
      up: "#34d399",
      down: "#f87171",
      upVol: "rgba(52, 211, 153, 0.30)",
      downVol: "rgba(248, 113, 113, 0.30)",
      trigger: "#e5bf5b",
      stop: "#f87171",
      coil: "#e5bf5b",
      ema9: "#34d399",
      ema21: "#e5bf5b",
      ema50: "#60a5fa",
      ema200: "#c084fc",
      pivotR2: "#f87171",
      pivotR1: "#fca5a5",
      pivotP: "#9a968a",
      pivotS1: "#6ee7b7",
      pivotS2: "#34d399",
    };
  }

  function universeMatch(rowUniv, filter) {
    if (filter === "ALL") return true;
    if (filter === "F&O") return rowUniv === "F&O" || rowUniv === "F&O+IPO";
    if (filter === "YoungIPO") return rowUniv === "YoungIPO" || rowUniv === "F&O+IPO";
    return rowUniv === filter;
  }

  function filterRows(rows) {
    const q = state.search.trim().toUpperCase();
    return (rows || []).filter((r) => {
      if (!universeMatch(r.universe, state.univ)) return false;
      if (state.tightOnly && !r.is_tight_coil) return false;
      if (state.dryVolOnly && !r.coil_dry_vol) return false;
      if (q && !String(r.symbol).toUpperCase().includes(q)) return false;
      return true;
    });
  }

  function univBadge(u) {
    if (u === "YoungIPO") return '<span class="tag tag-ipo">YoungIPO</span>';
    if (u === "F&O+IPO") return '<span class="tag tag-fno">F&amp;O</span> <span class="tag tag-ipo">IPO</span>';
    return `<span class="tag tag-fno">${esc(u || "NSE")}</span>`;
  }

  function coilBadge(r) {
    return r.is_tight_coil
      ? '<span class="tag tag-tight">TIGHT</span>'
      : '<span class="tag tag-wide">WIDE</span>';
  }

  function statusBadge(r) {
    return r.is_forming
      ? '<span class="tag tag-forming">Forming</span>'
      : '<span class="tag tag-confirmed">Confirmed</span>';
  }

  function fmtPct(v) {
    const n = Number(v);
    if (Number.isNaN(n)) return "-";
    const cls = n >= 0 ? "pos" : "neg";
    const sign = n > 0 ? "+" : "";
    return `<span class="${cls}">${sign}${n.toFixed(2)}%</span>`;
  }

  function renderTopPills() {
    const el = document.getElementById("statusPills");
    const s = state.summary;
    if (!s) return;
    const marketPill = s.is_holiday
      ? '<span class="pill pill-closed">NSE Holiday</span>'
      : s.market_open
      ? '<span class="pill pill-live">Market Open</span>'
      : '<span class="pill pill-closed">Market Closed</span>';
    const counts = s.universe_counts || {};
    el.innerHTML = [
      marketPill,
      `<span class="pill pill-muted">Updated: ${esc(s.generated_at_ist)}</span>`,
      `<span class="pill pill-muted">F&amp;O: ${esc(counts["F&O"] ?? 0)} | Young IPO: ${esc(counts.YoungIPO ?? 0)}</span>`,
    ].join("");
  }

  function renderKpis(breakouts, watchlist, nearMisses, evaluated) {
    const tightWatch = watchlist.filter((r) => r.is_tight_coil).length;
    const ready4 = watchlist.filter((r) => Number(r.readiness_score) >= 4).length;

    const hb = document.getElementById("heroBreakouts");
    const hw = document.getElementById("heroWatchlist");
    const hn = document.getElementById("heroNearMisses");
    if (hb) hb.textContent = String(breakouts.length);
    if (hw) hw.textContent = String(watchlist.length);
    if (hn) hn.textContent = String(nearMisses.length);

    const crumbTf = document.getElementById("breadcrumbTf");
    if (crumbTf) crumbTf.textContent = state.tf.toUpperCase();

    const cards = [
      { label: `Breakouts (${state.tf.toUpperCase()})`, val: breakouts.length, cls: "pos" },
      { label: "Coiling Watchlist", val: watchlist.length, cls: "" },
      { label: "TIGHT Coils", val: tightWatch, cls: "pos" },
      { label: "Ready 4/4", val: ready4, cls: "" },
      { label: "Evaluated Symbols", val: evaluated, cls: "" },
    ];
    document.getElementById("kpiGrid").innerHTML = cards
      .map(
        (c) => `
      <div class="kpi-card">
        <div class="kpi-label">${esc(c.label)}</div>
        <div class="kpi-val ${c.cls}">${esc(c.val)}</div>
      </div>`
      )
      .join("");
  }

  function sortRows(tableId, rows, cols) {
    const s = state.sort[tableId];
    if (!s || !cols[s.idx] || !cols[s.idx].sort) return rows;
    const get = cols[s.idx].sort;
    const dir = s.dir === "desc" ? -1 : 1;
    const isNil = (v) => v == null || (typeof v === "number" && Number.isNaN(v));
    return rows.slice().sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (isNil(x) && isNil(y)) return 0;
      if (isNil(x)) return 1;
      if (isNil(y)) return -1;
      if (typeof x === "string" || typeof y === "string") {
        return String(x).localeCompare(String(y)) * dir;
      }
      return (x - y) * dir;
    });
  }

  function wireSort(table, tableId) {
    table.querySelectorAll("th.sortable").forEach((th) => {
      const toggle = () => {
        const idx = Number(th.getAttribute("data-idx"));
        const cur = state.sort[tableId];
        if (cur && cur.idx === idx) {
          if (cur.dir === "asc") state.sort[tableId] = { idx, dir: "desc" };
          else delete state.sort[tableId]; // third click restores the scanner's default order
        } else {
          state.sort[tableId] = { idx, dir: "asc" };
        }
        renderTables();
        const again = document.querySelector(`#${tableId} th[data-idx="${idx}"]`);
        if (again) again.focus();
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });
  }

  function renderTable(tableId, rows, cols, emptyTitle, emptyHint) {
    const table = document.getElementById(tableId);
    const s = state.sort[tableId];
    const thead = `<thead><tr>${cols
      .map((c, i) => {
        if (!c.sort) return `<th>${esc(c.label)}</th>`;
        const active = s && s.idx === i;
        const aria = active ? (s.dir === "desc" ? "descending" : "ascending") : "none";
        const arrow = active ? (s.dir === "desc" ? "&#9660;" : "&#9650;") : "";
        return `<th class="sortable" data-idx="${i}" tabindex="0" aria-sort="${aria}" title="Sort by ${esc(c.label)}">${esc(c.label)}<span class="sort-ind" aria-hidden="true">${arrow}</span></th>`;
      })
      .join("")}</tr></thead>`;
    if (!rows.length) {
      table.innerHTML = `${thead}<tbody><tr><td class="empty-row" colspan="${cols.length}"><div class="empty-state-box"><strong>${esc(emptyTitle)}</strong><div>${esc(emptyHint)}</div></div></td></tr></tbody>`;
      wireSort(table, tableId);
      return;
    }
    const tbody = sortRows(tableId, rows, cols)
      .map((r) => {
        const sel = state.selectedSymbol === r.symbol;
        const tds = cols.map((c) => `<td>${c.render(r)}</td>`).join("");
        return `<tr class="${sel ? "selected" : ""}" data-symbol="${esc(r.symbol)}" tabindex="0"${sel ? ' aria-current="true"' : ""}>${tds}</tr>`;
      })
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
    wireSort(table, tableId);

    table.querySelectorAll("tbody tr[data-symbol]").forEach((tr) => {
      const open = () => selectSymbol(tr.getAttribute("data-symbol"), state.tf);
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
  }

  function renderTables() {
    if (!state.summary) return;
    const tfData = (state.summary.results || {})[state.tf] || {};
    const breakouts = filterRows(tfData.breakouts);
    const watchlist = filterRows(tfData.watchlist);
    const nearMisses = filterRows(tfData.near_misses);

    document.getElementById("breakoutCount").textContent = String(breakouts.length);
    document.getElementById("watchlistCount").textContent = String(watchlist.length);
    document.getElementById("nearMissCount").textContent = String(nearMisses.length);
    renderKpis(breakouts, watchlist, nearMisses, tfData.evaluated ?? 0);

    const n = (k) => (r) => (r[k] == null || r[k] === "" ? null : Number(r[k]));
    const flag = (k) => (r) => (r[k] ? 1 : 0);
    const str = (k) => (r) => String(r[k] ?? "");
    const symCol = { label: "Symbol", render: (r) => `<strong>${esc(r.symbol)}</strong>`, sort: str("symbol") };
    const univCol = { label: "Univ", render: (r) => univBadge(r.universe), sort: str("universe") };
    const coilCol = { label: "Coil", render: coilBadge, sort: flag("is_tight_coil") };
    const statusCol = { label: "Status", render: statusBadge, sort: flag("is_forming") };
    const closeCol = { label: "Close", render: (r) => Number(r.close).toFixed(2), sort: n("close") };
    const stopCol = { label: "Stop", render: (r) => Number(r.stop).toFixed(2), sort: n("stop") };
    const riskCol = { label: "Risk%", render: (r) => `${Number(r.risk_pct).toFixed(2)}%`, sort: n("risk_pct") };
    const coilWCol = { label: "CoilW%", render: (r) => `${Number(r.coil_width_pct).toFixed(2)}%`, sort: n("coil_width_pct") };
    const dryCol = { label: "DryVol", render: (r) => (r.coil_dry_vol ? "Yes" : "No"), sort: flag("coil_dry_vol") };
    const confCol = { label: "Conf", render: (r) => esc(r.confluence), sort: str("confluence") };

    renderTable(
      "breakoutTable",
      breakouts,
      [
        symCol,
        univCol,
        coilCol,
        statusCol,
        closeCol,
        { label: "Chg%", render: (r) => fmtPct(r.pct_change), sort: n("pct_change") },
        { label: "Breakout", render: (r) => Number(r.breakout_level).toFixed(2), sort: n("breakout_level") },
        stopCol,
        riskCol,
        coilWCol,
        dryCol,
        { label: "RVol", render: (r) => (r.rvol_ratio != null ? `${Number(r.rvol_ratio).toFixed(2)}x` : "-"), sort: n("rvol_ratio") },
        confCol,
        { label: "Setup", render: (r) => esc(r.setup), sort: str("setup") },
      ],
      "No active breakouts match your filters",
      "Switch timeframe (1D / 1H / 15M), clear search, or turn off TIGHT/DryVol toggles."
    );

    renderTable(
      "watchlistTable",
      watchlist,
      [
        symCol,
        univCol,
        coilCol,
        { label: "Ready", render: (r) => `<strong>${esc(r.readiness_score)}/4</strong>`, sort: n("readiness_score") },
        closeCol,
        { label: "Trigger", render: (r) => Number(r.breakout_level).toFixed(2), sort: n("breakout_level") },
        { label: "Dist%", render: (r) => `${Number(r.dist_to_breakout_pct).toFixed(2)}%`, sort: n("dist_to_breakout_pct") },
        stopCol,
        riskCol,
        coilWCol,
        dryCol,
        confCol,
        statusCol,
      ],
      "No coiling setups match your filters",
      "Try viewing All Equities or switching to another timeframe."
    );

    renderTable(
      "nearMissTable",
      nearMisses,
      [
        symCol,
        univCol,
        closeCol,
        coilWCol,
        { label: "Dist%", render: (r) => `${Number(r.dist_to_breakout_pct).toFixed(2)}%`, sort: n("dist_to_breakout_pct") },
        {
          label: "Failed Rules",
          render: (r) => {
            const f = r.failed_rules || [];
            return f.length ? f.map((x) => `<span class="rule-chip">${esc(humanRule(x))}</span>`).join(" ") : "-";
          },
          sort: (r) => (r.failed_rules || []).length,
        },
      ],
      "No near misses for this filter",
      "Clear symbol search or relax coil/volume filters to inspect near misses."
    );

    if (!state.selectedSymbol) {
      const firstRow = breakouts[0] || watchlist[0] || nearMisses[0];
      if (firstRow) selectSymbol(firstRow.symbol, state.tf);
    }
  }

  const SIGNAL_LABELS = { timestamp: "Time", timeframe: "TF", symbol: "Symbol", close: "Close", confirmed: "Status" };

  function dedupeSignals(rows) {
    const seen = new Map();
    for (const r of rows) {
      const key = r.timestamp && r.symbol ? [r.timestamp, r.timeframe, r.symbol].join("|") : JSON.stringify(r);
      const prev = seen.get(key);
      if (!prev || (String(r.confirmed) === "True" && String(prev.confirmed) !== "True")) seen.set(key, r);
    }
    return Array.from(seen.values()).sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
  }

  function fmtSignalCell(key, val) {
    if (key === "timestamp") return esc(fmtSignalTime(val));
    if (key === "timeframe") return esc(String(val || "").toUpperCase());
    if (key === "symbol") return `<strong>${esc(val)}</strong>`;
    if (key === "close") {
      const num = Number(val);
      return val === "" || val == null || Number.isNaN(num) ? esc(val) : num.toFixed(2);
    }
    if (key === "confirmed") {
      const v = String(val ?? "").toLowerCase();
      if (v === "true") return '<span class="tag tag-confirmed">Confirmed</span>';
      if (v === "false") return '<span class="tag tag-forming">Unconfirmed</span>';
      return '<span class="muted-dash">&ndash;</span>';
    }
    return esc(val);
  }

  function renderSignalsLog() {
    const raw = (state.summary && state.summary.recent_signals) || [];
    const rows = dedupeSignals(raw);
    const countEl = document.getElementById("signalsCount");
    countEl.textContent = String(rows.length);
    const removed = raw.length - rows.length;
    countEl.title = removed > 0 ? `${removed} duplicate rows hidden` : "";
    const table = document.getElementById("signalsTable");
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="empty-row"><div class="empty-state-box"><strong>No historical triggered signals recorded yet</strong><div>Confirmed breakout logs from signals_log.csv appear here automatically.</div></div></td></tr></tbody>';
      return;
    }
    const headers = Object.keys(rows[0]).slice(0, 8);
    const thead = `<thead><tr>${headers.map((h) => `<th>${esc(SIGNAL_LABELS[h] || h)}</th>`).join("")}</tr></thead>`;
    const tbody = rows
      .map((r) => `<tr>${headers.map((h) => `<td>${fmtSignalCell(h, r[h])}</td>`).join("")}</tr>`)
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
  }

  async function selectSymbol(symbol, preferredTf) {
    state.selectedSymbol = symbol;
    if (preferredTf) state.chartTf = preferredTf;
    renderTablesHighlight();

    let payload = state.chartDataCache.get(symbol);
    if (!payload) {
      document.getElementById("chartTitle").textContent = symbol;
      document.getElementById("chartSubtitle").textContent = "Fetching chart bars and overlays...";
      const chartBox = document.getElementById("tvChart");
      if (chartBox && !state.tvChart) {
        chartBox.innerHTML = '<div class="skeleton skeleton-chart"></div>';
      }
      try {
        const resp = await fetch(`data/charts/${safeFilename(symbol)}.json`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        payload = await resp.json();
        state.chartDataCache.set(symbol, payload);
      } catch (err) {
        document.getElementById("chartTitle").textContent = symbol;
        document.getElementById("chartSubtitle").textContent = `Chart data unavailable (${err.message})`;
        if (chartBox) {
          chartBox.innerHTML = `<div class="empty-state-box" style="margin:24px;">Chart payload unavailable (${esc(err.message)})</div>`;
        }
        return;
      }
    }

    if (!payload.timeframes[state.chartTf]) {
      const available = Object.keys(payload.timeframes || {});
      if (available.length) state.chartTf = available[0];
    }

    updateChartTfButtons(payload);
    renderChart(payload);
  }

  function renderTablesHighlight() {
    document.querySelectorAll(".data-table tbody tr[data-symbol]").forEach((tr) => {
      const on = tr.getAttribute("data-symbol") === state.selectedSymbol;
      tr.classList.toggle("selected", on);
      if (on) tr.setAttribute("aria-current", "true");
      else tr.removeAttribute("aria-current");
    });
  }

  function updateChartTfButtons(payload) {
    document.querySelectorAll("#chartTfTabs .seg-btn").forEach((btn) => {
      const ctf = btn.getAttribute("data-ctf");
      btn.classList.toggle("active", ctf === state.chartTf);
      btn.disabled = !(payload.timeframes && payload.timeframes[ctf]);
    });
  }

  function renderChart(payload) {
    const tfData = (payload.timeframes || {})[state.chartTf];
    if (!tfData || !tfData.candles || !tfData.candles.length) return;

    const pal = getChartPalette();
    const ev = tfData.eval;
    document.getElementById("chartTitle").innerHTML = `${esc(payload.symbol)} &middot; ${esc(state.chartTf.toUpperCase())} ${univBadge(payload.universe)}`;
    document.getElementById("chartSubtitle").textContent = ev
      ? `${ev.passed_required ? "BREAKOUT" : ev.is_coiling_watchlist ? "WATCHLIST" : "NEAR MISS"} | ${ev.status} | Ready ${ev.readiness_score}/4 | Coil ${ev.coil_tag}`
      : `Updated ${payload.generated_at_ist}`;

    const container = document.getElementById("tvChart");
    container.innerHTML = "";
    if (state.tvChart) {
      state.tvChart.remove();
      state.tvChart = null;
    }

    const chart = LightweightCharts.createChart(container, {
      width: container.clientWidth || 640,
      height: container.clientHeight || 430,
      layout: {
        background: { color: pal.bg },
        textColor: pal.text,
      },
      grid: {
        vertLines: { color: pal.grid },
        horzLines: { color: pal.grid },
      },
      timeScale: {
        borderColor: pal.border,
        timeVisible: state.chartTf !== "1d",
        secondsVisible: false,
      },
      rightPriceScale: { borderColor: pal.border },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
    state.tvChart = chart;

    const candleSeries = chart.addCandlestickSeries({
      upColor: pal.up,
      downColor: pal.down,
      borderVisible: false,
      wickUpColor: pal.up,
      wickDownColor: pal.down,
    });
    candleSeries.setData(
      tfData.candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
      scaleMargins: { top: 0.8, bottom: 0 },
    });
    volSeries.setData(
      tfData.candles.map((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? pal.upVol : pal.downVol,
      }))
    );

    if (document.getElementById("showEmas").checked) {
      const emaSpecs = [
        ["ema9", pal.ema9, "EMA 9"],
        ["ema21", pal.ema21, "EMA 21"],
        ["ema50", pal.ema50, "EMA 50"],
        ["ema200", pal.ema200, "EMA 200"],
      ];
      for (const [key, color, title] of emaSpecs) {
        if (tfData[key] && tfData[key].length) {
          const line = chart.addLineSeries({
            color,
            lineWidth: 1.5,
            priceLineVisible: false,
            lastValueVisible: false,
            title,
          });
          line.setData(tfData[key]);
        }
      }
    }

    if (document.getElementById("showLevels").checked && ev) {
      candleSeries.createPriceLine({
        price: ev.breakout_level,
        color: pal.trigger,
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Dashed,
        axisLabelVisible: true,
        title: "Breakout",
      });
      candleSeries.createPriceLine({
        price: ev.stop,
        color: pal.stop,
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: "Stop",
      });
    }

    if (document.getElementById("showCoil").checked) {
      if (tfData.wedge && tfData.wedge.upper && tfData.wedge.lower) {
        const uLine = chart.addLineSeries({ color: pal.coil, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        const lLine = chart.addLineSeries({ color: pal.coil, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        uLine.setData(tfData.wedge.upper);
        lLine.setData(tfData.wedge.lower);
      } else if (tfData.coil_box) {
        const b = tfData.coil_box;
        if (b.start_time !== b.end_time) {
          const topLine = chart.addLineSeries({
            color: pal.coil,
            lineWidth: 1.5,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          const botLine = chart.addLineSeries({
            color: pal.coil,
            lineWidth: 1.5,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          topLine.setData([{ time: b.start_time, value: b.high }, { time: b.end_time, value: b.high }]);
          botLine.setData([{ time: b.start_time, value: b.low }, { time: b.end_time, value: b.low }]);
        }
      }
    }

    if (document.getElementById("showPivots").checked && tfData.pivots) {
      const piv = tfData.pivots;
      const pSpecs = [
        ["R2", pal.pivotR2],
        ["R1", pal.pivotR1],
        ["P", pal.pivotP],
        ["S1", pal.pivotS1],
        ["S2", pal.pivotS2],
      ];
      for (const [k, color] of pSpecs) {
        if (piv[k] != null) {
          candleSeries.createPriceLine({
            price: piv[k],
            color,
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: `${piv.mode[0]} ${k}`,
          });
        }
      }
    }

    chart.timeScale().fitContent();
    renderMetricsAndChecklist(ev, tfData.candles[tfData.candles.length - 1]);
  }

  function renderMetricsAndChecklist(ev, lastBar) {
    const metricsEl = document.getElementById("chartMetrics");
    const listEl = document.getElementById("ruleChecklist");
    if (!ev) {
      metricsEl.innerHTML = lastBar
        ? `<div class="metric-box">Last Close<strong>${Number(lastBar.close).toFixed(2)}</strong></div>`
        : "";
      listEl.innerHTML = '<div class="empty-state-box">No rule checklist attached for this bar.</div>';
      return;
    }
    const boxes = [
      ["Close", Number(ev.close).toFixed(2)],
      ["Breakout", Number(ev.breakout_level).toFixed(2)],
      ["Stop", Number(ev.stop).toFixed(2)],
      ["Risk%", `${Number(ev.risk_pct).toFixed(2)}%`],
      ["CoilW%", `${Number(ev.coil_width_pct).toFixed(2)}% (${ev.coil_bars}b)`],
      ["Ready", `${ev.readiness_score}/4`],
      ["DryVol", ev.coil_dry_vol ? "Yes" : "No"],
      ["Confluence", ev.confluence],
    ];
    metricsEl.innerHTML = boxes
      .map(([k, v]) => `<div class="metric-box">${esc(k)}<strong>${esc(v)}</strong></div>`)
      .join("");

    const failed = new Set(ev.failed_rules || []);
    const entries = Object.entries(ev.rule_details || {});
    if (!entries.length) {
      listEl.innerHTML = '<div class="empty-state-box">No individual rules recorded.</div>';
      return;
    }
    listEl.innerHTML = entries
      .map(([name, detail]) => {
        const text = String(detail ?? "");
        const m = text.match(/^\s*(PASS|FAIL)\b\s*/i);
        const detailSaysFail = !!m && m[1].toUpperCase() === "FAIL";
        const body = m ? text.slice(m[0].length) : text;
        // The scanner's detail text and failed_rules can disagree (e.g. volume reads FAIL
        // but is not in failed_rules). Show that as a warning instead of a false PASS.
        let cls = "rule-pass";
        let label = "PASS";
        if (failed.has(name)) {
          cls = "rule-fail";
          label = "FAIL";
        } else if (detailSaysFail) {
          cls = "rule-warn";
          label = "WARN";
        }
        return `<div class="rule-item ${cls}"><strong>${label} &middot; ${esc(humanRule(name))}:</strong> ${esc(body)}</div>`;
      })
      .join("");
  }

  function setUniverse(univVal) {
    state.univ = univVal;
    document.querySelectorAll("#univTabs .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-univ") === univVal);
    });
    document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-muniv") === univVal);
    });
    renderTables();
  }

  function setSearchQuery(val) {
    state.search = val || "";
    const desk = document.getElementById("searchInput");
    const mob = document.getElementById("mobileSearchInput");
    if (desk && desk.value !== state.search) desk.value = state.search;
    if (mob && mob.value !== state.search) mob.value = state.search;
    renderTables();
  }

  function switchView(viewName, scrollTargetId) {
    const view = viewName === "signals" ? "signals" : "scanner";
    document.querySelectorAll("#viewTabs .view-tab").forEach((b) => {
      const active = b.getAttribute("data-view") === view;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.getElementById("scannerView").classList.toggle("hidden", view !== "scanner");
    document.getElementById("signalsView").classList.toggle("hidden", view !== "signals");

    const crumbSection = document.getElementById("breadcrumbSection");
    if (crumbSection) {
      const labelMap = {
        scanner: "Scanner",
        signals: "Signals Log",
        watchlist: "Watchlist",
        nearmisses: "Near Misses",
      };
      crumbSection.textContent = labelMap[scrollTargetId || view] || "Scanner";
    }

    if (scrollTargetId) {
      const map = { watchlist: "watchlistCard", nearmisses: "nearMissCard" };
      const el = document.getElementById(map[scrollTargetId]);
      if (el) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      }
    }
  }

  function setNavActive(nav) {
    document.querySelectorAll("#sidebarNav .nav-link, #mobileNav .seg-btn").forEach((n) => {
      n.classList.toggle("active", n.getAttribute("data-nav") === nav);
    });
  }

  function goTo(nav) {
    setNavActive(nav);
    if (nav === "signals") switchView("signals", "signals");
    else switchView("scanner", nav === "scanner" ? null : nav);
  }

  // Section navigation for screens where the sidebar is hidden (<= 960px).
  function buildMobileNav() {
    const host = document.querySelector(".mobile-filters");
    if (!host || document.getElementById("mobileNav")) return;
    const items = [
      ["scanner", "Scanner"],
      ["watchlist", "Watchlist"],
      ["nearmisses", "Near Misses"],
      ["signals", "Signals"],
    ];
    const nav = document.createElement("div");
    nav.className = "segmented mobile-nav";
    nav.id = "mobileNav";
    nav.setAttribute("role", "group");
    nav.setAttribute("aria-label", "Dashboard sections");
    nav.innerHTML = items
      .map(([k, l], i) => `<button type="button" class="seg-btn${i === 0 ? " active" : ""}" data-nav="${k}">${l}</button>`)
      .join("");
    host.insertBefore(nav, host.firstChild);
  }

  function enhanceTabs() {
    const panels = { scanner: "scannerView", signals: "signalsView" };
    document.querySelectorAll("#viewTabs .view-tab").forEach((b) => {
      const v = b.getAttribute("data-view");
      const panel = document.getElementById(panels[v]);
      b.id = `tab-${v}`;
      b.setAttribute("aria-controls", panels[v]);
      if (panel) {
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", b.id);
      }
    });
  }

  function wireControls() {
    const themeBtn = document.getElementById("themeToggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        applyTheme(state.theme === "dark" ? "light" : "dark", true);
      });
    }

    document.querySelectorAll("#tfTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tf = btn.getAttribute("data-tf");
        document.querySelectorAll("#tfTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        state.selectedSymbol = null;
        renderTables();
      });
    });

    document.querySelectorAll("#univTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setUniverse(btn.getAttribute("data-univ"));
      });
    });

    document.querySelectorAll("#mobileUnivTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setUniverse(btn.getAttribute("data-muniv"));
      });
    });

    document.getElementById("tightOnlyToggle").addEventListener("change", (e) => {
      state.tightOnly = e.target.checked;
      renderTables();
    });

    document.getElementById("dryVolOnlyToggle").addEventListener("change", (e) => {
      state.dryVolOnly = e.target.checked;
      renderTables();
    });

    document.getElementById("searchInput").addEventListener("input", (e) => {
      setSearchQuery(e.target.value);
    });

    const mobSearch = document.getElementById("mobileSearchInput");
    if (mobSearch) {
      mobSearch.addEventListener("input", (e) => {
        setSearchQuery(e.target.value);
      });
    }

    document.querySelectorAll("#viewTabs .view-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.getAttribute("data-view");
        setNavActive(v);
        switchView(v);
      });
    });

    buildMobileNav();
    document.querySelectorAll("#sidebarNav .nav-link, #mobileNav .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => goTo(btn.getAttribute("data-nav")));
    });

    document.querySelectorAll("#chartTfTabs .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.selectedSymbol) return;
        const ctf = btn.getAttribute("data-ctf");
        const payload = state.chartDataCache.get(state.selectedSymbol);
        if (payload && payload.timeframes[ctf]) {
          state.chartTf = ctf;
          updateChartTfButtons(payload);
          renderChart(payload);
        }
      });
    });

    ["showEmas", "showLevels", "showCoil", "showPivots"].forEach((id) => {
      document.getElementById(id).addEventListener("change", () => {
        if (!state.selectedSymbol) return;
        const payload = state.chartDataCache.get(state.selectedSymbol);
        if (payload) renderChart(payload);
      });
    });

    document.getElementById("shotBtn").addEventListener("click", () => {
      if (!state.tvChart) return;
      const canvas = state.tvChart.takeScreenshot();
      const link = document.createElement("a");
      link.download = `${state.selectedSymbol || "chart"}_${state.chartTf}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
    });

    window.addEventListener("resize", () => {
      if (!state.tvChart) return;
      const container = document.getElementById("tvChart");
      state.tvChart.applyOptions({ width: container.clientWidth || 640 });
    });
  }

  async function init() {
    applyTheme(readSavedTheme(), false);
    wireControls();
    enhanceTabs();
    try {
      const resp = await fetch("data/summary.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.summary = await resp.json();
      renderTopPills();
      renderTables();
      renderSignalsLog();
    } catch (err) {
      document.getElementById("statusPills").innerHTML = `<span class="pill pill-closed">Failed to load data/summary.json (${esc(err.message)})</span>`;
      const kpi = document.getElementById("kpiGrid");
      if (kpi) kpi.innerHTML = "";
    }
  }

  init();
})();
