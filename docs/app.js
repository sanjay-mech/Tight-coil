(function () {
  "use strict";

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

  function renderKpis(breakouts, watchlist, evaluated) {
    const tightWatch = watchlist.filter((r) => r.is_tight_coil).length;
    const ready4 = watchlist.filter((r) => Number(r.readiness_score) >= 4).length;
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

  function renderTable(tableId, rows, cols, emptyMsg) {
    const table = document.getElementById(tableId);
    const thead = `<thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>`;
    if (!rows.length) {
      table.innerHTML = `${thead}<tbody><tr><td class="empty-row" colspan="${cols.length}">${esc(emptyMsg)}</td></tr></tbody>`;
      return;
    }
    const tbody = rows
      .map((r) => {
        const sel = state.selectedSymbol === r.symbol ? "selected" : "";
        const tds = cols.map((c) => `<td>${c.render(r)}</td>`).join("");
        return `<tr class="${sel}" data-symbol="${esc(r.symbol)}">${tds}</tr>`;
      })
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;

    table.querySelectorAll("tbody tr[data-symbol]").forEach((tr) => {
      tr.addEventListener("click", () => {
        selectSymbol(tr.getAttribute("data-symbol"), state.tf);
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
    renderKpis(breakouts, watchlist, tfData.evaluated ?? 0);

    renderTable(
      "breakoutTable",
      breakouts,
      [
        { label: "Symbol", render: (r) => `<strong>${esc(r.symbol)}</strong>` },
        { label: "Univ", render: (r) => univBadge(r.universe) },
        { label: "Coil", render: coilBadge },
        { label: "Status", render: statusBadge },
        { label: "Close", render: (r) => Number(r.close).toFixed(2) },
        { label: "Chg%", render: (r) => fmtPct(r.pct_change) },
        { label: "Breakout", render: (r) => Number(r.breakout_level).toFixed(2) },
        { label: "Stop", render: (r) => Number(r.stop).toFixed(2) },
        { label: "Risk%", render: (r) => `${Number(r.risk_pct).toFixed(2)}%` },
        { label: "CoilW%", render: (r) => `${Number(r.coil_width_pct).toFixed(2)}%` },
        { label: "DryVol", render: (r) => (r.coil_dry_vol ? "Yes" : "No") },
        { label: "RVol", render: (r) => (r.rvol_ratio != null ? `${Number(r.rvol_ratio).toFixed(2)}x` : "-") },
        { label: "Conf", render: (r) => esc(r.confluence) },
        { label: "Setup", render: (r) => esc(r.setup) },
      ],
      "No active breakouts match your current filters."
    );

    renderTable(
      "watchlistTable",
      watchlist,
      [
        { label: "Symbol", render: (r) => `<strong>${esc(r.symbol)}</strong>` },
        { label: "Univ", render: (r) => univBadge(r.universe) },
        { label: "Coil", render: coilBadge },
        { label: "Ready", render: (r) => `<strong>${esc(r.readiness_score)}/4</strong>` },
        { label: "Close", render: (r) => Number(r.close).toFixed(2) },
        { label: "Trigger", render: (r) => Number(r.breakout_level).toFixed(2) },
        { label: "Dist%", render: (r) => `${Number(r.dist_to_breakout_pct).toFixed(2)}%` },
        { label: "Stop", render: (r) => Number(r.stop).toFixed(2) },
        { label: "Risk%", render: (r) => `${Number(r.risk_pct).toFixed(2)}%` },
        { label: "CoilW%", render: (r) => `${Number(r.coil_width_pct).toFixed(2)}%` },
        { label: "DryVol", render: (r) => (r.coil_dry_vol ? "Yes" : "No") },
        { label: "Conf", render: (r) => esc(r.confluence) },
        { label: "Status", render: statusBadge },
      ],
      "No coiling setups match your current filters."
    );

    renderTable(
      "nearMissTable",
      nearMisses,
      [
        { label: "Symbol", render: (r) => `<strong>${esc(r.symbol)}</strong>` },
        { label: "Univ", render: (r) => univBadge(r.universe) },
        { label: "Close", render: (r) => Number(r.close).toFixed(2) },
        { label: "CoilW%", render: (r) => `${Number(r.coil_width_pct).toFixed(2)}%` },
        { label: "Dist%", render: (r) => `${Number(r.dist_to_breakout_pct).toFixed(2)}%` },
        { label: "Failed Rules", render: (r) => esc((r.failed_rules || []).join(", ") || "-") },
      ],
      "No near misses for this filter."
    );

    if (!state.selectedSymbol) {
      const firstRow = breakouts[0] || watchlist[0] || nearMisses[0];
      if (firstRow) selectSymbol(firstRow.symbol, state.tf);
    }
  }

  function renderSignalsLog() {
    const rows = (state.summary && state.summary.recent_signals) || [];
    document.getElementById("signalsCount").textContent = String(rows.length);
    const table = document.getElementById("signalsTable");
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="empty-row">No historical triggered signals recorded yet.</td></tr></tbody>';
      return;
    }
    const headers = Object.keys(rows[0]).slice(0, 8);
    const thead = `<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>`;
    const tbody = rows
      .map((r) => `<tr>${headers.map((h) => `<td>${esc(r[h])}</td>`).join("")}</tr>`)
      .join("");
    table.innerHTML = `${thead}<tbody>${tbody}</tbody>`;
  }

  async function selectSymbol(symbol, preferredTf) {
    state.selectedSymbol = symbol;
    if (preferredTf) state.chartTf = preferredTf;
    renderTablesHighlight();

    let payload = state.chartDataCache.get(symbol);
    if (!payload) {
      document.getElementById("chartTitle").textContent = `${symbol} (Loading...)`;
      try {
        const resp = await fetch(`data/charts/${safeFilename(symbol)}.json`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        payload = await resp.json();
        state.chartDataCache.set(symbol, payload);
      } catch (err) {
        document.getElementById("chartTitle").textContent = symbol;
        document.getElementById("chartSubtitle").textContent = `Chart data unavailable (${err.message})`;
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
      tr.classList.toggle("selected", tr.getAttribute("data-symbol") === state.selectedSymbol);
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
      height: container.clientHeight || 410,
      layout: {
        background: { color: "#0d131f" },
        textColor: "#b8c7dc",
      },
      grid: {
        vertLines: { color: "rgba(34, 48, 73, 0.45)" },
        horzLines: { color: "rgba(34, 48, 73, 0.45)" },
      },
      timeScale: {
        borderColor: "#223049",
        timeVisible: state.chartTf !== "1d",
        secondsVisible: false,
      },
      rightPriceScale: { borderColor: "#223049" },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    });
    state.tvChart = chart;

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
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
        color: c.close >= c.open ? "rgba(34, 197, 94, 0.32)" : "rgba(239, 68, 68, 0.32)",
      }))
    );

    if (document.getElementById("showEmas").checked) {
      const emaSpecs = [
        ["ema9", "#22c55e", "EMA 9"],
        ["ema21", "#f59e0b", "EMA 21"],
        ["ema50", "#38bdf8", "EMA 50"],
        ["ema200", "#a855f7", "EMA 200"],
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
        color: "#38bdf8",
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Dashed,
        axisLabelVisible: true,
        title: "Breakout",
      });
      candleSeries.createPriceLine({
        price: ev.stop,
        color: "#ef4444",
        lineWidth: 1,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: "Stop",
      });
    }

    if (document.getElementById("showCoil").checked) {
      if (tfData.wedge && tfData.wedge.upper && tfData.wedge.lower) {
        const uLine = chart.addLineSeries({ color: "#facc15", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        const lLine = chart.addLineSeries({ color: "#facc15", lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        uLine.setData(tfData.wedge.upper);
        lLine.setData(tfData.wedge.lower);
      } else if (tfData.coil_box) {
        const b = tfData.coil_box;
        if (b.start_time !== b.end_time) {
          const topLine = chart.addLineSeries({
            color: "#38bdf8",
            lineWidth: 1.5,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          const botLine = chart.addLineSeries({
            color: "#38bdf8",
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
        ["R2", "#fb7185"],
        ["R1", "#fda4af"],
        ["P", "#cbd5e1"],
        ["S1", "#6ee7b7"],
        ["S2", "#34d399"],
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
      listEl.innerHTML = "";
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
    listEl.innerHTML = entries
      .map(([name, detail]) => {
        const isFail = failed.has(name);
        return `<div class="rule-item ${isFail ? "rule-fail" : "rule-pass"}"><strong>${isFail ? "FAIL" : "PASS"} &middot; ${esc(name)}:</strong> ${esc(detail)}</div>`;
      })
      .join("");
  }

  function wireControls() {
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
        state.univ = btn.getAttribute("data-univ");
        document.querySelectorAll("#univTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderTables();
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
      state.search = e.target.value || "";
      renderTables();
    });

    document.querySelectorAll("#viewTabs .view-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const view = btn.getAttribute("data-view");
        document.querySelectorAll("#viewTabs .view-tab").forEach((b) => b.classList.toggle("active", b === btn));
        document.getElementById("scannerView").classList.toggle("hidden", view !== "scanner");
        document.getElementById("signalsView").classList.toggle("hidden", view !== "signals");
      });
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
    wireControls();
    try {
      const resp = await fetch("data/summary.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.summary = await resp.json();
      renderTopPills();
      renderTables();
      renderSignalsLog();
    } catch (err) {
      document.getElementById("statusPills").innerHTML = `<span class="pill pill-closed">Failed to load data/summary.json (${esc(err.message)})</span>`;
    }
  }

  init();
})();
