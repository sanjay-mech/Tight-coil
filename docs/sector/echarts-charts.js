/* TradeMatrix Apache ECharts v6.1.0 adapter (lazy-loaded on Sectors, Rotation & FII/DII only) */
(function () {
  "use strict";

  const ECHARTS_VERSION = "6.1.0";
  const ECHARTS_SRC = "vendor/echarts-6.1.0.min.js";

  const PALETTE_DARK = [
    "#b8f34a", "#38bdf8", "#ffd84d", "#ff6b5e", "#c084fc",
    "#2dd4bf", "#fb923c", "#f472b6", "#60a5fa", "#34d399",
    "#facc15", "#f87171", "#a78bfa", "#4ade80",
  ];
  const PALETTE_LIGHT = [
    "#15803d", "#0369a1", "#b45309", "#b91c1c", "#7e22ce",
    "#0f766e", "#c2410c", "#be185d", "#1d4ed8", "#047857",
    "#a16207", "#dc2626", "#6d28d9", "#166534",
  ];

  let echartsLoadPromise = null;
  const instances = new Map(); // viewKey -> { chart, ro, rerender, cleanup }

  function getTheme() {
    const t = (window.TightCoilApp && window.TightCoilApp.getTheme && window.TightCoilApp.getTheme())
      || document.documentElement.getAttribute("data-theme")
      || "dark";
    return t === "light" ? "light" : "dark";
  }

  function getColors(theme) {
    const isLight = (theme || getTheme()) === "light";
    if (isLight) {
      return {
        isLight: true,
        bg: "transparent",
        text: "#181715",
        muted: "#5f5b52",
        grid: "rgba(17, 17, 17, 0.08)",
        axis: "rgba(17, 17, 17, 0.35)",
        tooltipBg: "#fffdf7",
        tooltipBorder: "#111111",
        nullCell: "#ebe6da",
        quadLeading: "rgba(21, 128, 61, 0.08)",
        quadImproving: "rgba(3, 105, 161, 0.08)",
        quadWeakening: "rgba(180, 83, 9, 0.08)",
        quadLagging: "rgba(185, 28, 28, 0.07)",
        series: PALETTE_LIGHT,
        sliderBg: "rgba(17,17,17,0.06)",
        sliderFill: "rgba(29,78,216,0.18)",
        sliderBorder: "rgba(17,17,17,0.22)",
        cumLine: "#b45309",
        borderCell: "#ffffff",
      };
    }
    return {
      isLight: false,
      bg: "transparent",
      text: "#f2efe6",
      muted: "#9a968a",
      grid: "rgba(244, 240, 232, 0.08)",
      axis: "rgba(244, 240, 232, 0.32)",
      tooltipBg: "#1f1e1b",
      tooltipBorder: "#3e3d37",
      nullCell: "#24231f",
      quadLeading: "rgba(184, 243, 74, 0.07)",
      quadImproving: "rgba(56, 189, 248, 0.07)",
      quadWeakening: "rgba(255, 216, 77, 0.07)",
      quadLagging: "rgba(255, 107, 94, 0.07)",
      series: PALETTE_DARK,
      sliderBg: "rgba(244,240,232,0.05)",
      sliderFill: "rgba(255,216,77,0.20)",
      sliderBorder: "rgba(244,240,232,0.18)",
      cumLine: "#eab308",
      borderCell: "#171716",
    };
  }

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureECharts() {
    if (window.echarts && typeof window.echarts.init === "function") {
      return Promise.resolve(window.echarts);
    }
    if (!echartsLoadPromise) {
      const loader = window.TightCoilApp && window.TightCoilApp.loadScriptOnce;
      const p = loader
        ? loader(ECHARTS_SRC)
        : new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = ECHARTS_SRC;
          s.async = false;
          s.onload = () => resolve();
          s.onerror = () => reject(new Error(`Failed to load ${ECHARTS_SRC}`));
          document.body.appendChild(s);
        });
      echartsLoadPromise = p
        .then(() => {
          if (!window.echarts) throw new Error("ECharts global missing after script load");
          return window.echarts;
        })
        .catch((err) => {
          echartsLoadPromise = null;
          throw err;
        });
    }
    return echartsLoadPromise;
  }

  function disposeView(viewKey) {
    const entry = instances.get(viewKey);
    if (!entry) return;
    if (typeof entry.cleanup === "function") {
      try { entry.cleanup(); } catch (_) {}
    }
    if (entry.ro) {
      try { entry.ro.disconnect(); } catch (_) {}
    }
    if (entry.chart && !entry.chart.isDisposed()) {
      try { entry.chart.dispose(); } catch (_) {}
    }
    instances.delete(viewKey);
  }

  function disposeAll() {
    Array.from(instances.keys()).forEach((k) => disposeView(k));
  }

  function isViewActive(viewKey) {
    const entry = instances.get(viewKey);
    return Boolean(entry && entry.chart && !entry.chart.isDisposed());
  }

  function attachChart(viewKey, el, rerenderFn, cleanupFn) {
    disposeView(viewKey);
    const chart = window.echarts.init(el, null, { renderer: "canvas" });
    let ro = null;
    if (typeof ResizeObserver === "function") {
      let rafId = 0;
      ro = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (!chart.isDisposed()) {
            try { chart.resize(); } catch (_) {}
          }
        });
      });
      ro.observe(el);
    }
    instances.set(viewKey, { chart, ro, rerender: rerenderFn, cleanup: cleanupFn });
    return chart;
  }

  function onThemeChange() {
    Array.from(instances.entries()).forEach(([key, entry]) => {
      if (entry && typeof entry.rerender === "function") {
        try { entry.rerender(); } catch (_) {}
      } else {
        disposeView(key);
      }
    });
  }

  function showLoading(el, label) {
    if (!el) return;
    el.innerHTML = `<div class="ec-state-box"><span class="ec-spinner" aria-hidden="true"></span><span>${esc(label || "Loading chart…")}</span></div>`;
  }

  function showEmpty(el, title, msg) {
    if (!el) return;
    el.innerHTML = `<div class="empty-state-box ec-empty-box"><strong>${esc(title)}</strong><div>${esc(msg)}</div></div>`;
  }

  function showError(el, title, msg, onRetry, onLegacy) {
    if (!el) return;
    el.innerHTML = `<div class="empty-state-box ec-empty-box"><strong>${esc(title)}</strong><div>${esc(msg)}</div><div class="ec-state-actions">${onRetry ? `<button type="button" class="press btn-sm" data-ec-retry="1">Retry</button>` : ""}${onLegacy ? `<button type="button" class="press btn-sm" data-ec-legacy="1">Use Legacy Chart</button>` : ""}</div></div>`;
    if (onRetry) el.querySelector("[data-ec-retry]")?.addEventListener("click", onRetry);
    if (onLegacy) el.querySelector("[data-ec-legacy]")?.addEventListener("click", onLegacy);
  }

  function labelColorForVal(v, isLight) {
    if (!isLight && v >= 7.5) return "#111111";
    if (isLight && (v >= 10 || v <= -9)) return "#ffffff";
    return isLight ? "#181715" : "#f6f3ec";
  }

  // =========================================================================
  // 1. SECTORS WORKBENCH (Indices Matrix / Industries 3M / Breadth Calendar / Treemap)
  // =========================================================================
  async function mountSectorsHeatmap(el, indices, opts) {
    if (!el) return;
    const rawIndices = Array.isArray(indices) ? indices.slice() : [];
    const rawSessions = (opts && Array.isArray(opts.sessions)) ? opts.sessions.slice() : [];
    const rawIndustries = (opts && Array.isArray(opts.industries)) ? opts.industries.slice() : [];
    const onSelectSector = opts && opts.onSelectSector;
    const onFilterScanner = opts && opts.onFilterScanner;

    const st = {
      mode: (opts && opts.mode) || "indices", // indices | industries | calendar | treemap
      sortBy: (opts && opts.sortBy) || "score",
      parentFilter: (opts && opts.parentFilter) || "ALL",
      near52wOnly: Boolean(opts && opts.near52wOnly),
      clickAction: (opts && opts.clickAction) || "swing", // swing | scanner
      treemapMetric: (opts && opts.treemapMetric) || "ret_1m_pct",
    };

    const handleClick = (name) => {
      if (!name) return;
      if (st.clickAction === "scanner" && typeof onFilterScanner === "function") onFilterScanner(name);
      else if (typeof onSelectSector === "function") onSelectSector(name);
    };

    showLoading(el, `Loading Apache ECharts v${ECHARTS_VERSION}…`);
    try {
      await ensureECharts();
    } catch (err) {
      showError(el, "Couldn't load ECharts", err.message || "Script load failed", () => mountSectorsHeatmap(el, indices, opts));
      return;
    }
    if (!document.body.contains(el)) return;

    function renderIndices(c, isNarrow) {
      let rows = rawIndices.slice();
      if (st.parentFilter !== "ALL") {
        rows = rows.filter((r) => String(r.parent_sector || "Other") === st.parentFilter);
      }
      if (st.near52wOnly) {
        rows = rows.filter((r) => {
          const nw = String(r.near_52w || "").toLowerCase();
          return nw.includes("at high") || nw.includes("near") || (r.under_high_pct != null && Number(r.under_high_pct) >= -5);
        });
      }
      if (!rows.length) {
        disposeView("sectors");
        showEmpty(el, "No matching indices", "Clear the parent sector or 52W filter to see all 43 indices.");
        return;
      }

      const sortKey = st.sortBy;
      rows.sort((a, b) => {
        const av = a[sortKey];
        const bv = b[sortKey];
        const an = av != null && Number.isFinite(Number(av)) ? Number(av) : -1e9;
        const bn = bv != null && Number.isFinite(Number(bv)) ? Number(bv) : -1e9;
        if (bn !== an) return bn - an;
        return String(a.sector || "").localeCompare(String(b.sector || ""));
      });

      const chart = attachChart("sectors", el, renderCurrent);
      const metricDefs = isNarrow
        ? [
          { key: "ret_1d_pct", label: "1D", type: "pct" },
          { key: "ret_1w_pct", label: "1W", type: "pct" },
          { key: "ret_1m_pct", label: "1M", type: "pct" },
          { key: "ret_1y_pct", label: "1Y", type: "pct" },
          { key: "under_high_pct", label: "52W", type: "pct" },
          { key: "score", label: "Scr", type: "score" },
        ]
        : [
          { key: "ret_1d_pct", label: "1D %", type: "pct" },
          { key: "ret_1w_pct", label: "1W %", type: "pct" },
          { key: "ret_1m_pct", label: "1M %", type: "pct" },
          { key: "ret_1y_pct", label: "1Y %", type: "pct" },
          { key: "under_high_pct", label: "vs 52W", type: "pct" },
          { key: "score", label: "Score", type: "score" },
          { key: "up_down", label: "U/D", type: "ud" },
        ];

      const ordered = rows.slice().reverse();
      const yLabels = ordered.map((r) => {
        const raw = String(r.sector || "").replace(/^NIFTY\s+/i, "");
        const maxLen = isNarrow ? 13 : 24;
        return raw.length > maxLen ? `${raw.slice(0, maxLen - 1)}…` : raw;
      });
      const xLabels = metricDefs.map((m) => m.label);

      const data = [];
      const textPts = [];
      ordered.forEach((r, yi) => {
        metricDefs.forEach((m, xi) => {
          if (m.type === "pct") {
            const v = r[m.key];
            if (v != null && Number.isFinite(Number(v))) {
              const num = Math.round(Number(v) * 100) / 100;
              data.push({ value: [xi, yi, num], raw: r, metric: m.label, label: { color: labelColorForVal(num, c.isLight) } });
            } else {
              textPts.push({ value: [xi, yi], text: "—", raw: r, metric: m.label, missing: true, color: c.muted });
            }
          } else if (m.type === "score") {
            const sc = Number(r.score);
            if (Number.isFinite(sc)) {
              const delta = Number(r.delta || 0);
              const dTag = delta > 0 ? ` ▲${delta}` : delta < 0 ? ` ▼${Math.abs(delta)}` : "";
              textPts.push({ value: [xi, yi], text: `${sc.toFixed(0)}${isNarrow ? "" : dTag}`, raw: r, metric: m.label, color: sc >= 70 ? (c.isLight ? "#15803d" : "#b8f34a") : sc <= 35 ? (c.isLight ? "#b91c1c" : "#ff6b5e") : c.text });
            } else {
              textPts.push({ value: [xi, yi], text: "—", raw: r, metric: m.label, missing: true, color: c.muted });
            }
          } else if (m.type === "ud") {
            const ud = r.up_down || "";
            textPts.push({ value: [xi, yi], text: ud || "—", raw: r, metric: "Adv / Dec", missing: !ud, color: ud ? c.text : c.muted });
          }
        });
      });

      const visibleCount = Math.min(ordered.length, isNarrow ? 14 : 20);
      const startIdx = Math.max(0, ordered.length - visibleCount);
      const endIdx = Math.max(0, ordered.length - 1);

      chart.setOption({
        backgroundColor: c.bg,
        animationDuration: 220,
        tooltip: {
          trigger: "item",
          confine: true,
          backgroundColor: c.tooltipBg,
          borderColor: c.tooltipBorder,
          borderWidth: 1,
          textStyle: { color: c.text, fontSize: 12 },
          formatter: (p) => {
            const d = p.data || {};
            const r = d.raw || {};
            const val = d.missing ? "N/A (not in dataset)" : (d.text != null ? d.text : `${Number(d.value[2]) > 0 ? "+" : ""}${Number(d.value[2]).toFixed(2)}%`);
            return [
              `<strong>#${esc(r.rank)} ${esc(r.sector)}</strong>`,
              `<div>${esc(d.metric)}: <strong>${esc(val)}</strong></div>`,
              `<div style="opacity:.8">Score: ${esc(r.score ?? "-")} · U/D: ${esc(r.up_down || "-")} · 52W: ${esc(r.near_52w || "-")}</div>`,
              `<div style="opacity:.65;font-size:11px">Click &rarr; ${st.clickAction === "scanner" ? "Filter Scanner" : "Swing Setups"}</div>`,
            ].join("");
          },
        },
        grid: { left: isNarrow ? 98 : 178, right: isNarrow ? 30 : 48, top: 32, bottom: 42 },
        xAxis: {
          type: "category",
          position: "top",
          data: xLabels,
          axisLine: { lineStyle: { color: c.axis } },
          axisTick: { show: false },
          axisLabel: { interval: 0, color: c.text, fontSize: isNarrow ? 9.5 : 11, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" },
        },
        yAxis: {
          type: "category",
          data: yLabels,
          axisLine: { lineStyle: { color: c.axis } },
          axisTick: { show: false },
          axisLabel: { color: c.text, fontSize: isNarrow ? 9.5 : 11, fontWeight: 600 },
        },
        visualMap: {
          type: "continuous",
          seriesIndex: 0,
          min: -15,
          max: 15,
          calculable: false,
          orient: "horizontal",
          left: "center",
          bottom: 2,
          itemHeight: isNarrow ? 130 : 200,
          itemWidth: 10,
          text: ["Strong +%", "Weak -%"],
          textStyle: { color: c.muted, fontSize: 10 },
          inRange: {
            color: c.isLight
              ? ["#b91c1c", "#fca5a5", "#f4efe4", "#86efac", "#15803d"]
              : ["#7f1d1d", "#dc2626", "#2a2824", "#22c55e", "#b8f34a"],
          },
        },
        dataZoom: ordered.length > visibleCount ? [
          { type: "inside", yAxisIndex: 0, startValue: startIdx, endValue: endIdx, moveOnTouch: true },
          {
            type: "slider", yAxisIndex: 0, right: 6, width: isNarrow ? 14 : 18,
            startValue: startIdx, endValue: endIdx,
            borderColor: c.sliderBorder, backgroundColor: c.sliderBg, fillerColor: c.sliderFill,
            showDetail: false, handleSize: "90%",
          },
        ] : [],
        series: [
          {
            name: "Returns",
            type: "heatmap",
            data,
            itemStyle: { borderColor: c.borderCell, borderWidth: 2, borderRadius: 3 },
            label: {
              show: true,
              fontSize: isNarrow ? 9 : 10.5,
              fontWeight: 700,
              fontFamily: "'JetBrains Mono', monospace",
              formatter: (p) => { const v = Number(p.data.value[2]); return `${v > 0 ? "+" : ""}${v.toFixed(1)}`; },
            },
            emphasis: { itemStyle: { borderColor: c.isLight ? "#111111" : "#ffd84d", borderWidth: 2 } },
          },
          {
            name: "Info",
            type: "scatter",
            symbol: "circle",
            symbolSize: 0.1,
            data: textPts.map((pt) => ({
              value: pt.value, text: pt.text, raw: pt.raw, metric: pt.metric, missing: pt.missing,
              label: { show: true, position: "inside", formatter: pt.text, color: pt.color, fontSize: isNarrow ? 9 : 10, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" },
            })),
            itemStyle: { color: "transparent" },
          },
        ],
      });
      chart.off("click");
      chart.on("click", (params) => {
        const r = params && params.data && params.data.raw;
        if (r) handleClick(r.sector || r.parent_sector || "");
      });
    }

    function renderIndustries(c, isNarrow) {
      let rows = rawIndustries.filter((g) => g && g.name && g.name !== "Unclassified");
      if (st.parentFilter !== "ALL") rows = rows.filter((g) => String(g.parent_sector || "Other") === st.parentFilter);
      if (!rows.length) {
        disposeView("sectors");
        showEmpty(el, "No industry data", "No matching industries in leaders.json.");
        return;
      }
      const sortField = (st.sortBy === "score" ? "rs_avg" : st.sortBy === "under_high_pct" ? "ret_3m_pct" : st.sortBy);
      rows.sort((a, b) => (Number(b[sortField]) || -1e9) - (Number(a[sortField]) || -1e9));

      const chart = attachChart("sectors", el, renderCurrent);
      const metricDefs = isNarrow
        ? [{ key: "ret_1d_pct", label: "1D" }, { key: "ret_1w_pct", label: "1W" }, { key: "ret_1m_pct", label: "1M" }, { key: "ret_3m_pct", label: "3M" }, { key: "rs_avg", label: "RS" }]
        : [{ key: "ret_1d_pct", label: "1D %" }, { key: "ret_1w_pct", label: "1W %" }, { key: "ret_1m_pct", label: "1M %" }, { key: "ret_3m_pct", label: "3M %" }, { key: "rs_avg", label: "Avg RS" }];

      const ordered = rows.slice().reverse();
      const yLabels = ordered.map((g) => {
        const maxLen = isNarrow ? 14 : 26;
        return g.name.length > maxLen ? `${g.name.slice(0, maxLen - 1)}…` : g.name;
      });
      const data = [];
      const textPts = [];
      ordered.forEach((g, yi) => {
        metricDefs.forEach((m, xi) => {
          if (m.key === "rs_avg") {
            const rs = Number(g.rs_avg);
            textPts.push({ value: [xi, yi], text: Number.isFinite(rs) ? `${rs.toFixed(0)} (${g.count || 0})` : "—", raw: g, metric: "Avg RS (Stocks)", color: rs >= 70 ? (c.isLight ? "#15803d" : "#b8f34a") : c.text });
          } else {
            const v = g[m.key];
            if (v != null && Number.isFinite(Number(v))) {
              const num = Math.round(Number(v) * 100) / 100;
              data.push({ value: [xi, yi, num], raw: g, metric: m.label, label: { color: labelColorForVal(num, c.isLight) } });
            } else {
              textPts.push({ value: [xi, yi], text: "—", raw: g, metric: m.label, missing: true, color: c.muted });
            }
          }
        });
      });

      const visibleCount = Math.min(ordered.length, isNarrow ? 14 : 20);
      const startIdx = Math.max(0, ordered.length - visibleCount);
      const endIdx = Math.max(0, ordered.length - 1);

      chart.setOption({
        backgroundColor: c.bg,
        animationDuration: 220,
        tooltip: {
          trigger: "item", confine: true, backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
          formatter: (p) => {
            const d = p.data || {}; const g = d.raw || {};
            const val = d.missing ? "N/A" : (d.text != null ? d.text : `${Number(d.value[2]) > 0 ? "+" : ""}${Number(d.value[2]).toFixed(2)}%`);
            return `<strong>${esc(g.name)}</strong><div>${esc(d.metric)}: <strong>${esc(val)}</strong></div><div style="opacity:.8">Stocks: ${esc(g.count ?? 0)} · Up: ${esc(g.up_count ?? 0)} · RS: ${esc(g.rs_avg ?? "-")}</div><div style="opacity:.65;font-size:11px">Click &rarr; ${st.clickAction === "scanner" ? "Filter Scanner" : "Swing Setups"}</div>`;
          },
        },
        grid: { left: isNarrow ? 104 : 196, right: isNarrow ? 30 : 48, top: 32, bottom: 42 },
        xAxis: { type: "category", position: "top", data: metricDefs.map((m) => m.label), axisLine: { lineStyle: { color: c.axis } }, axisTick: { show: false }, axisLabel: { interval: 0, color: c.text, fontSize: isNarrow ? 9.5 : 11, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" } },
        yAxis: { type: "category", data: yLabels, axisLine: { lineStyle: { color: c.axis } }, axisTick: { show: false }, axisLabel: { color: c.text, fontSize: isNarrow ? 9.5 : 11, fontWeight: 600 } },
        visualMap: {
          type: "continuous", seriesIndex: 0, min: -15, max: 15, calculable: false, orient: "horizontal", left: "center", bottom: 2, itemHeight: isNarrow ? 130 : 200, itemWidth: 10,
          text: ["Strong +%", "Weak -%"], textStyle: { color: c.muted, fontSize: 10 },
          inRange: { color: c.isLight ? ["#b91c1c", "#fca5a5", "#f4efe4", "#86efac", "#15803d"] : ["#7f1d1d", "#dc2626", "#2a2824", "#22c55e", "#b8f34a"] },
        },
        dataZoom: ordered.length > visibleCount ? [
          { type: "inside", yAxisIndex: 0, startValue: startIdx, endValue: endIdx, moveOnTouch: true },
          { type: "slider", yAxisIndex: 0, right: 6, width: isNarrow ? 14 : 18, startValue: startIdx, endValue: endIdx, borderColor: c.sliderBorder, backgroundColor: c.sliderBg, fillerColor: c.sliderFill, showDetail: false },
        ] : [],
        series: [
          {
            name: "Industry Returns", type: "heatmap", data,
            itemStyle: { borderColor: c.borderCell, borderWidth: 2, borderRadius: 3 },
            label: { show: true, fontSize: isNarrow ? 9 : 10.5, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace", formatter: (p) => { const v = Number(p.data.value[2]); return `${v > 0 ? "+" : ""}${v.toFixed(1)}`; } },
            emphasis: { itemStyle: { borderColor: c.isLight ? "#111111" : "#ffd84d", borderWidth: 2 } },
          },
          {
            name: "RS", type: "scatter", symbol: "circle", symbolSize: 0.1,
            data: textPts.map((pt) => ({ value: pt.value, text: pt.text, raw: pt.raw, metric: pt.metric, missing: pt.missing, label: { show: true, position: "inside", formatter: pt.text, color: pt.color, fontSize: isNarrow ? 8.5 : 10, fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" } })),
            itemStyle: { color: "transparent" },
          },
        ],
      });
      chart.off("click");
      chart.on("click", (params) => { const g = params && params.data && params.data.raw; if (g) handleClick(g.name); });
    }

    function renderCalendar(c, isNarrow) {
      if (!rawSessions.length) {
        disposeView("sectors");
        showEmpty(el, "No breadth sessions", "sessions.json returned no daily breadth data.");
        return;
      }
      const chart = attachChart("sectors", el, renderCurrent);
      const sorted = rawSessions.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
      const minD = sorted[0].date;
      const maxD = sorted[sorted.length - 1].date;
      const mapReadVal = (s) => {
        const rd = String(s.read || "").toLowerCase();
        if (rd === "strength" || rd === "healthy" || rd === "bullish") return 2;
        if (rd === "mixed") return 1;
        if (rd === "weak" || rd === "soft" || rd === "bearish") return 0;
        // Fallback: thrust sign when read label is absent
        return Number(s.thrust || 0) >= 0 ? 1 : 0;
      };
      const calData = sorted.map((s) => ({
        value: [s.date, mapReadVal(s)],
        raw: s,
      }));
      chart.setOption({
        backgroundColor: c.bg,
        tooltip: {
          confine: true, backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
          formatter: (p) => {
            const s = (p.data && p.data.raw) || {};
            return `<strong>${esc(s.date)}</strong><div>Read: <strong>${esc(s.read || "thrust only")}</strong></div><div>Thrust: <strong>${esc(s.thrust ?? "-")}</strong> · &gt;50DMA: <strong>${s.p50 != null ? `${Number(s.p50).toFixed(1)}%` : "-"}</strong></div>`;
          },
        },
        visualMap: {
          type: "piecewise", orient: "horizontal", left: "center", bottom: 6,
          pieces: [
            { value: 0, label: "Weak / Neg Thrust", color: c.isLight ? "#dc2626" : "#ff6b5e" },
            { value: 1, label: "Mixed / Neutral", color: c.isLight ? "#eab308" : "#ffd84d" },
            { value: 2, label: "Strength / Healthy", color: c.isLight ? "#15803d" : "#b8f34a" },
          ],
          textStyle: { color: c.muted, fontSize: 10 },
        },
        calendar: {
          top: 38, bottom: 52, left: isNarrow ? 28 : 42, right: 16,
          range: [minD, maxD],
          cellSize: isNarrow ? [10, 16] : ["auto", 22],
          splitLine: { show: true, lineStyle: { color: c.axis, width: 1 } },
          itemStyle: { borderWidth: 2, borderColor: c.borderCell, color: c.nullCell },
          dayLabel: { firstDay: 1, color: c.muted, fontSize: 9.5 },
          monthLabel: { color: c.text, fontSize: 10.5, fontWeight: 700 },
          yearLabel: { show: false },
        },
        series: [{ type: "heatmap", coordinateSystem: "calendar", data: calData }],
      });
    }

    function renderTreemap(c) {
      let rows = rawIndustries.filter((g) => g && g.name && g.name !== "Unclassified" && Number(g.count || 0) > 0);
      if (st.parentFilter !== "ALL") rows = rows.filter((g) => String(g.parent_sector || "Other") === st.parentFilter);
      if (!rows.length) {
        disposeView("sectors");
        showEmpty(el, "No treemap data", "No industries with stock counts found.");
        return;
      }
      const mKey = st.treemapMetric;
      const chart = attachChart("sectors", el, renderCurrent);
      const treeData = rows.map((g) => {
        const ret = Number(g[mKey] ?? 0);
        const col = ret >= 6 ? (c.isLight ? "#15803d" : "#22c55e")
          : ret >= 1.5 ? (c.isLight ? "#22c55e" : "#15803d")
            : ret <= -6 ? (c.isLight ? "#991b1b" : "#dc2626")
              : ret <= -1.5 ? (c.isLight ? "#dc2626" : "#7f1d1d")
                : (c.isLight ? "#94a3b8" : "#3f3d36");
        return {
          name: g.name,
          value: [Number(g.count || 1), ret],
          raw: g,
          itemStyle: { color: col, borderColor: c.borderCell, borderWidth: 2, gapWidth: 2 },
        };
      });
      chart.setOption({
        backgroundColor: c.bg,
        tooltip: {
          confine: true, backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
          formatter: (p) => {
            const g = p.data && p.data.raw;
            if (!g) return "";
            return `<strong>${esc(g.name)}</strong><div>Stocks: <strong>${esc(g.count)}</strong> · Avg RS: <strong>${esc(g.rs_avg ?? "-")}</strong></div><div>1W: ${esc(g.ret_1w_pct ?? "-")}% · 1M: ${esc(g.ret_1m_pct ?? "-")}% · 3M: ${esc(g.ret_3m_pct ?? "-")}%</div><div style="opacity:.65;font-size:11px">Click &rarr; ${st.clickAction === "scanner" ? "Filter Scanner" : "Swing Setups"}</div>`;
          },
        },
        series: [{
          type: "treemap",
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 0, right: 0, top: 4, bottom: 4,
          data: treeData,
          label: {
            show: true,
            color: "#ffffff",
            fontSize: 11,
            fontWeight: 700,
            formatter: (p) => {
              const g = p.data && p.data.raw;
              if (!g) return p.name;
              const ret = Number(g[mKey] ?? 0);
              return `${g.name.length > 18 ? `${g.name.slice(0, 17)}…` : g.name}\n${ret >= 0 ? "+" : ""}${ret.toFixed(1)}% · ${g.count}`;
            },
          },
        }],
      });
      chart.off("click");
      chart.on("click", (params) => { const g = params && params.data && params.data.raw; if (g) handleClick(g.name); });
    }

    function renderCurrent() {
      const c = getColors();
      const isNarrow = (el.clientWidth || window.innerWidth) < 640;
      if (st.mode === "industries") renderIndustries(c, isNarrow);
      else if (st.mode === "calendar") renderCalendar(c, isNarrow);
      else if (st.mode === "treemap") renderTreemap(c, isNarrow);
      else renderIndices(c, isNarrow);
    }

    renderCurrent();
    return {
      update: (patch) => {
        Object.assign(st, patch || {});
        renderCurrent();
      },
      destroy: () => disposeView("sectors"),
    };
  }

  // =========================================================================
  // 2. ROTATION (RRG) — Quadrant Count Pills + Trail Playback + Zoom
  // =========================================================================
  function classifyQuadrant(x, y) {
    if (x >= 100 && y >= 100) return { name: "Leading", cls: "bg-mint" };
    if (x < 100 && y >= 100) return { name: "Improving", cls: "bg-cyan" };
    if (x >= 100 && y < 100) return { name: "Weakening", cls: "bg-yellow" };
    return { name: "Lagging", cls: "bg-coral" };
  }

  async function mountRotationRRG(hostEl, data, opts) {
    if (!hostEl) return null;
    const onSelectSector = opts && opts.onSelectSector;
    const onSwitchLegacy = opts && opts.onSwitchLegacy;
    const hasIndustries = Boolean(data && (data.industries_weekly || data.industries_daily));

    const st = {
      mode: (opts && opts.initialMode === "daily") ? "daily" : "weekly",
      scope: "sectors",
      hiddenSet: new Set(),
      hoveredName: null,
      quadFilter: "ALL",
      stepIdx: null, // null = latest date
      playTimer: null,
    };

    const stopPlayback = () => {
      if (st.playTimer) {
        clearInterval(st.playTimer);
        st.playTimer = null;
      }
      const pb = hostEl.querySelector("#ecRrgPlayBtn");
      if (pb) pb.textContent = "▶ Play";
    };

    hostEl.innerHTML = `
      <div class="sec-head sd-rrg-head">
        <div>
          <div class="eyebrow">SECTOR ROTATION &middot; APACHE ECHARTS v${ECHARTS_VERSION}</div>
          <h2 class="sec-title">Relative Rotation Graph (RRG)</h2>
          <p class="hint" id="ecRrgHint">Using <strong>All Broad Sectors</strong> vs <strong>${esc((data && data.benchmark) || "Tracked Market (Eq-Wt)")}</strong> &middot; Pinch or scroll to zoom, press Play to animate rotation.</p>
        </div>
        <div class="sd-rrg-ctrls">
          ${hasIndustries ? `
            <div class="seg-group" id="ecRrgScopeTabs" role="group" aria-label="RRG scope">
              <button type="button" class="press seg-btn active" data-rrg-scope="sectors">All Sectors</button>
              <button type="button" class="press seg-btn" data-rrg-scope="industries">All Industries</button>
            </div>` : ""}
          <div class="seg-group" id="ecRrgModeTabs" role="group" aria-label="RRG timeframe">
            <button type="button" class="press seg-btn${st.mode === "weekly" ? " active" : ""}" data-rrg-mode="weekly">Weekly</button>
            <button type="button" class="press seg-btn${st.mode === "daily" ? " active" : ""}" data-rrg-mode="daily">Daily</button>
          </div>
          <div class="seg-group" role="group" aria-label="RRG renderer">
            <button type="button" class="press seg-btn active" data-rrg-eng="echarts">ECharts</button>
            <button type="button" class="press seg-btn" data-rrg-eng="legacy">Legacy</button>
          </div>
          <button type="button" class="press btn-sm" id="ecRrgToggleAllBtn">Hide all</button>
        </div>
      </div>

      <div class="ec-rrg-toolbar">
        <div class="ec-quad-pills" id="ecRrgQuadPills" role="group" aria-label="Filter by quadrant"></div>
        <div class="ec-playback">
          <button type="button" class="press btn-sm" id="ecRrgPlayBtn" title="Animate trails across dates">&#9654; Play</button>
          <input type="range" id="ecRrgStepRange" min="0" max="4" value="4" aria-label="Rotation date step" />
          <span class="num ec-step-date" id="ecRrgStepDate">-</span>
        </div>
      </div>

      <div class="sd-rrg-layout">
        <div class="card-frame sd-rrg-canvas-card">
          <div id="ecRrgChart" class="ec-chart-box ec-rrg-box" aria-label="Relative Rotation Graph chart"></div>
          <div class="sd-rrg-legend" id="ecRrgLegend"></div>
        </div>
        <div class="card-frame sd-rrg-side">
          <div class="sd-sub-head">
            <strong>Quadrant Snapshot</strong>
            <span class="pill pill-muted" id="ecRrgDateStamp"></span>
          </div>
          <div class="table-scroll">
            <table class="data-table sd-rrg-table" id="ecRrgTable"></table>
          </div>
        </div>
      </div>
    `;

    const chartEl = hostEl.querySelector("#ecRrgChart");
    const legendEl = hostEl.querySelector("#ecRrgLegend");
    const tableEl = hostEl.querySelector("#ecRrgTable");
    const dateStamp = hostEl.querySelector("#ecRrgDateStamp");
    const quadPillsEl = hostEl.querySelector("#ecRrgQuadPills");
    const stepRange = hostEl.querySelector("#ecRrgStepRange");
    const stepDate = hostEl.querySelector("#ecRrgStepDate");

    function getActiveBlock() {
      const key = st.scope === "industries" ? `industries_${st.mode}` : st.mode;
      return (data && data[key]) || (data && data[st.mode]) || (data && data.weekly) || { dates: [], sectors: {} };
    }

    function normalizePts(rawPts) {
      if (!Array.isArray(rawPts)) return [];
      const out = [];
      for (const p of rawPts) {
        if (!p) continue;
        const x = Array.isArray(p) ? Number(p[0]) : Number(p.x);
        const y = Array.isArray(p) ? Number(p[1]) : Number(p.y);
        if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y]);
      }
      return out;
    }

    showLoading(chartEl, `Loading Apache ECharts v${ECHARTS_VERSION}…`);
    try {
      await ensureECharts();
    } catch (err) {
      showError(chartEl, "Couldn't load ECharts", err.message || "Script load failed", () => mountRotationRRG(hostEl, data, opts), onSwitchLegacy);
      return { destroy: () => { stopPlayback(); disposeView("rotation"); }, redraw: () => {} };
    }
    if (!document.body.contains(chartEl)) return { destroy: () => { stopPlayback(); disposeView("rotation"); }, redraw: () => {} };

    function renderOption() {
      const c = getColors();
      const block = getActiveBlock();
      const dates = Array.isArray(block.dates) ? block.dates : [];
      const maxIdx = Math.max(0, dates.length - 1);
      const curIdx = (st.stepIdx != null && st.stepIdx >= 0 && st.stepIdx <= maxIdx) ? st.stepIdx : maxIdx;
      const curDate = dates[curIdx] || "-";
      if (dateStamp) dateStamp.textContent = curDate;
      if (stepDate) stepDate.textContent = curDate;
      if (stepRange) {
        stepRange.max = String(maxIdx);
        stepRange.value = String(curIdx);
      }

      const sectors = block.sectors || {};
      const names = Object.keys(sectors).sort((a, b) => a.localeCompare(b));
      if (!names.length) {
        disposeView("rotation");
        showEmpty(chartEl, "No RRG trail data", "No sectors found in rrg.json for this scope/timeframe.");
        return;
      }

      let maxDevX = 3.5;
      let maxDevY = 3.5;
      const allRows = [];
      const qCounts = { Leading: 0, Improving: 0, Weakening: 0, Lagging: 0 };
      names.forEach((nm, idx) => {
        const fullPts = normalizePts(sectors[nm]);
        if (!fullPts.length) return;
        // Scale bounds across FULL history so axes don't jitter during playback
        fullPts.forEach(([x, y]) => {
          maxDevX = Math.max(maxDevX, Math.abs(x - 100));
          maxDevY = Math.max(maxDevY, Math.abs(y - 100));
        });
        const pts = fullPts.slice(0, curIdx + 1);
        const head = pts[pts.length - 1];
        const q = classifyQuadrant(head[0], head[1]);
        qCounts[q.name] += 1;
        allRows.push({ name: nm, pts, head, q, col: c.series[idx % c.series.length] });
      });

      if (quadPillsEl) {
        quadPillsEl.innerHTML = ["Leading", "Improving", "Weakening", "Lagging"].map((qn) => {
          const cls = qn === "Leading" ? "bg-mint" : qn === "Improving" ? "bg-cyan" : qn === "Weakening" ? "bg-yellow" : "bg-coral";
          const active = st.quadFilter === qn;
          return `<button type="button" class="press ec-quad-pill${active ? ` active ${cls}` : ""}" data-qfilter="${qn}">${qn} <span class="num">${qCounts[qn]}</span></button>`;
        }).join("");
        quadPillsEl.querySelectorAll("[data-qfilter]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const qn = btn.getAttribute("data-qfilter");
            st.quadFilter = st.quadFilter === qn ? "ALL" : qn;
            renderOption();
          });
        });
      }

      const padX = Math.ceil((maxDevX * 1.18) * 2) / 2;
      const padY = Math.ceil((maxDevY * 1.18) * 2) / 2;
      const xMin = Number((100 - padX).toFixed(1));
      const xMax = Number((100 + padX).toFixed(1));
      const yMin = Number((100 - padY).toFixed(1));
      const yMax = Number((100 + padY).toFixed(1));

      const chart = attachChart("rotation", chartEl, renderOption, stopPlayback);
      const isNarrow = (chartEl.clientWidth || window.innerWidth) < 640;

      const series = [
        {
          name: "__quads__", type: "scatter", silent: true, symbolSize: 0, data: [],
          markArea: {
            silent: true, itemStyle: { borderWidth: 0 },
            data: [
              [{ xAxis: 100, yAxis: 100, itemStyle: { color: c.quadLeading } }, { xAxis: xMax, yAxis: yMax }],
              [{ xAxis: xMin, yAxis: 100, itemStyle: { color: c.quadImproving } }, { xAxis: 100, yAxis: yMax }],
              [{ xAxis: 100, yAxis: yMin, itemStyle: { color: c.quadWeakening } }, { xAxis: xMax, yAxis: 100 }],
              [{ xAxis: xMin, yAxis: yMin, itemStyle: { color: c.quadLagging } }, { xAxis: 100, yAxis: 100 }],
            ],
          },
          markLine: {
            silent: true, symbol: "none", lineStyle: { color: c.axis, type: "dashed", width: 1.2 }, label: { show: false },
            data: [{ xAxis: 100 }, { yAxis: 100 }],
          },
        },
      ];

      allRows.forEach((r) => {
        if (st.hiddenSet.has(r.name)) return;
        const qDimmed = st.quadFilter !== "ALL" && r.q.name !== st.quadFilter;
        const faded = qDimmed || (st.hoveredName && st.hoveredName !== r.name);
        const op = faded ? 0.14 : 1;
        series.push({
          name: r.name,
          type: "line",
          showSymbol: true,
          symbol: "circle",
          symbolSize: (_val, params) => (params.dataIndex === r.pts.length - 1 ? 11 : 4.5),
          smooth: 0.2,
          data: r.pts.map(([x, y], pi) => ({
            value: [x, y], sectorName: r.name, date: dates[pi] || `#${pi + 1}`, isHead: pi === r.pts.length - 1, quad: classifyQuadrant(x, y).name,
            itemStyle: {
              color: r.col,
              opacity: pi === r.pts.length - 1 ? op : op * (0.35 + (pi / Math.max(1, r.pts.length)) * 0.5),
              borderColor: pi === r.pts.length - 1 ? (c.isLight ? "#ffffff" : "#111111") : "transparent",
              borderWidth: pi === r.pts.length - 1 ? 1.5 : 0,
            },
          })),
          lineStyle: { color: r.col, width: faded ? 1 : 2.2, opacity: op * 0.85 },
          label: {
            show: true, position: "top", distance: 5, fontSize: isNarrow ? 9 : 10, fontWeight: 700, color: c.text, opacity: faded ? 0.1 : 1,
            formatter: (p) => {
              if (!p.data || !p.data.isHead) return "";
              const nm = r.name.replace(/^NIFTY\s+/i, "");
              return nm.length > (isNarrow ? 12 : 18) ? `${nm.slice(0, isNarrow ? 11 : 17)}…` : nm;
            },
          },
          emphasis: { focus: "series", lineStyle: { width: 3.2 } },
        });
      });

      chart.setOption({
        backgroundColor: c.bg,
        animationDuration: 180,
        tooltip: {
          trigger: "item", confine: true, backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
          formatter: (p) => {
            const d = p.data; if (!d || !d.sectorName) return "";
            return `<strong>${esc(d.sectorName)}</strong><div>${esc(d.date)}${d.isHead ? " (Current)" : ""}</div><div>RS-Ratio: <strong>${d.value[0].toFixed(2)}</strong></div><div>RS-Momentum: <strong>${d.value[1].toFixed(2)}</strong></div><div>Quadrant: <strong>${esc(d.quad)}</strong></div>`;
          },
        },
        grid: { left: 48, right: 20, top: 28, bottom: 44 },
        xAxis: { type: "value", name: "RS-Ratio →", nameLocation: "middle", nameGap: 26, nameTextStyle: { color: c.muted, fontSize: 11, fontWeight: 700 }, min: xMin, max: xMax, splitLine: { lineStyle: { color: c.grid } }, axisLine: { lineStyle: { color: c.axis } }, axisLabel: { color: c.muted, fontSize: 10, fontFamily: "'JetBrains Mono', monospace" } },
        yAxis: { type: "value", name: "RS-Momentum ↑", nameLocation: "middle", nameGap: 34, nameTextStyle: { color: c.muted, fontSize: 11, fontWeight: 700 }, min: yMin, max: yMax, splitLine: { lineStyle: { color: c.grid } }, axisLine: { lineStyle: { color: c.axis } }, axisLabel: { color: c.muted, fontSize: 10, fontFamily: "'JetBrains Mono', monospace" } },
        graphic: [
          { type: "text", right: 26, top: 34, style: { text: "LEADING", fill: c.isLight ? "#15803d" : "#b8f34a", font: "700 10px 'JetBrains Mono', monospace", opacity: 0.78 } },
          { type: "text", left: isNarrow ? 60 : 62, top: 34, style: { text: "IMPROVING", fill: c.isLight ? "#0369a1" : "#38bdf8", font: "700 10px 'JetBrains Mono', monospace", opacity: 0.78 } },
          { type: "text", right: 26, bottom: 52, style: { text: "WEAKENING", fill: c.isLight ? "#b45309" : "#ffd84d", font: "700 10px 'JetBrains Mono', monospace", opacity: 0.78 } },
          { type: "text", left: isNarrow ? 60 : 62, bottom: 52, style: { text: "LAGGING", fill: c.isLight ? "#b91c1c" : "#ff6b5e", font: "700 10px 'JetBrains Mono', monospace", opacity: 0.78 } },
        ],
        dataZoom: [
          { type: "inside", xAxisIndex: 0, filterMode: "none" },
          { type: "inside", yAxisIndex: 0, filterMode: "none" },
        ],
        series,
      });

      chart.off("click");
      chart.on("click", (params) => { const nm = params && params.data && params.data.sectorName; if (nm && typeof onSelectSector === "function") onSelectSector(nm); });

      if (legendEl) {
        legendEl.innerHTML = allRows.map((r) => {
          const hidden = st.hiddenSet.has(r.name);
          const shortName = r.name.replace(/^NIFTY\s+/i, "");
          return `<button type="button" class="press sd-rrg-pill${hidden ? " muted" : ""}" data-rrg-toggle="${esc(r.name)}" title="Toggle ${esc(r.name)}"><span class="sd-rrg-dot" style="background:${esc(r.col)}"></span>${esc(shortName)}</button>`;
        }).join("");
        legendEl.querySelectorAll("[data-rrg-toggle]").forEach((btn) => {
          const nm = btn.getAttribute("data-rrg-toggle");
          btn.addEventListener("click", () => { if (st.hiddenSet.has(nm)) st.hiddenSet.delete(nm); else st.hiddenSet.add(nm); renderOption(); });
          btn.addEventListener("mouseenter", () => { st.hoveredName = nm; renderOption(); });
          btn.addEventListener("mouseleave", () => { st.hoveredName = null; renderOption(); });
        });
      }

      if (tableEl) {
        const qOrder = { Leading: 0, Improving: 1, Weakening: 2, Lagging: 3 };
        const visibleRows = st.quadFilter === "ALL" ? allRows : allRows.filter((r) => r.q.name === st.quadFilter);
        const sorted = visibleRows.slice().sort((a, b) => (qOrder[a.q.name] - qOrder[b.q.name]) || (b.head[0] - a.head[0]));
        tableEl.innerHTML = `<thead><tr><th>Group</th><th>Quad</th><th class="r">Ratio</th><th class="r">Mom</th><th></th></tr></thead><tbody>${sorted.map((r) => `<tr data-rrg-row="${esc(r.name)}" tabindex="0"><td><span class="sd-rrg-dot" style="background:${esc(r.col)}"></span> <strong>${esc(r.name)}</strong></td><td><span class="idx-chip ${r.q.cls}">${esc(r.q.name)}</span></td><td class="r num">${r.head[0].toFixed(2)}</td><td class="r num">${r.head[1].toFixed(2)}</td><td><button type="button" class="press btn-sm" data-rrg-jump="${esc(r.name)}">Setups &rarr;</button></td></tr>`).join("")}</tbody>`;
        tableEl.querySelectorAll("[data-rrg-jump]").forEach((btn) => {
          btn.addEventListener("click", (e) => { e.stopPropagation(); if (typeof onSelectSector === "function") onSelectSector(btn.getAttribute("data-rrg-jump")); });
        });
      }

      const toggleAllBtn = hostEl.querySelector("#ecRrgToggleAllBtn");
      if (toggleAllBtn) toggleAllBtn.textContent = allRows.every((r) => st.hiddenSet.has(r.name)) ? "Show all" : "Hide all";
    }

    hostEl.querySelector("#ecRrgPlayBtn")?.addEventListener("click", () => {
      if (st.playTimer) { stopPlayback(); return; }
      const dates = getActiveBlock().dates || [];
      if (dates.length < 2) return;
      if (st.stepIdx == null || st.stepIdx >= dates.length - 1) st.stepIdx = 0;
      const pb = hostEl.querySelector("#ecRrgPlayBtn");
      if (pb) pb.textContent = "❚❚ Pause";
      renderOption();
      st.playTimer = setInterval(() => {
        if (!document.body.contains(chartEl)) { stopPlayback(); return; }
        if (st.stepIdx >= dates.length - 1) { stopPlayback(); return; }
        st.stepIdx += 1;
        renderOption();
      }, 950);
    });
    stepRange?.addEventListener("input", () => {
      stopPlayback();
      st.stepIdx = Number(stepRange.value);
      renderOption();
    });
    hostEl.querySelectorAll("#ecRrgModeTabs [data-rrg-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopPlayback();
        st.mode = btn.getAttribute("data-rrg-mode") === "daily" ? "daily" : "weekly";
        st.stepIdx = null;
        hostEl.querySelectorAll("#ecRrgModeTabs [data-rrg-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderOption();
      });
    });
    hostEl.querySelectorAll("#ecRrgScopeTabs [data-rrg-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopPlayback();
        st.scope = btn.getAttribute("data-rrg-scope") === "industries" ? "industries" : "sectors";
        st.hiddenSet.clear();
        st.quadFilter = "ALL";
        st.stepIdx = null;
        hostEl.querySelectorAll("#ecRrgScopeTabs [data-rrg-scope]").forEach((b) => b.classList.toggle("active", b === btn));
        const hint = hostEl.querySelector("#ecRrgHint");
        if (hint) hint.innerHTML = `Using <strong>${st.scope === "industries" ? "All Industries" : "All Broad Sectors"}</strong> vs <strong>${esc((data && data.benchmark) || "Tracked Market (Eq-Wt)")}</strong> &middot; Pinch or scroll to zoom, press Play to animate rotation.`;
        renderOption();
      });
    });
    hostEl.querySelector("#ecRrgToggleAllBtn")?.addEventListener("click", () => {
      const names = Object.keys(getActiveBlock().sectors || {});
      const allHidden = names.every((n) => st.hiddenSet.has(n));
      if (allHidden) st.hiddenSet.clear();
      else names.forEach((n) => st.hiddenSet.add(n));
      renderOption();
    });
    hostEl.querySelector('[data-rrg-eng="legacy"]')?.addEventListener("click", () => {
      stopPlayback();
      disposeView("rotation");
      if (typeof onSwitchLegacy === "function") onSwitchLegacy();
    });

    renderOption();
    return { redraw: renderOption, destroy: () => { stopPlayback(); disposeView("rotation"); } };
  }

  // =========================================================================
  // 3. FII / DII DAILY & MONTHLY NET FLOW BARS + PARTICIPANT OI MULTI-LINE
  // =========================================================================
  async function mountFiiDiiFlow(el, cashHist, opts) {
    if (!el) return;
    const freq = (opts && opts.freq === "monthly") ? "monthly" : "daily";
    const monthlyRows = (opts && Array.isArray(opts.monthly)) ? opts.monthly.slice().sort((a, b) => String(a.month || "").localeCompare(String(b.month || ""))) : [];
    const dailyRows = (Array.isArray(cashHist) ? cashHist : []).slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const rows = freq === "monthly" ? monthlyRows : dailyRows;

    if (rows.length < 2) {
      disposeView("fii_dii");
      showEmpty(el, "Not enough cash sessions", `Need at least 2 ${freq} records to plot flow bars.`);
      return;
    }

    const windowDays = (opts && opts.windowDays != null && Number.isFinite(Number(opts.windowDays))) ? Number(opts.windowDays) : 30;
    const onLegacy = opts && opts.onSwitchLegacy;
    showLoading(el, `Loading Apache ECharts v${ECHARTS_VERSION}…`);
    try {
      await ensureECharts();
    } catch (err) {
      showError(el, "Couldn't load ECharts", err.message || "Script load failed", () => mountFiiDiiFlow(el, cashHist, opts), onLegacy);
      return;
    }
    if (!document.body.contains(el)) return;

    const renderOption = () => {
      const c = getColors();
      const isNarrow = (el.clientWidth || window.innerWidth) < 640;
      const chart = attachChart("fii_dii", el, renderOption);

      const labels = freq === "monthly" ? rows.map((r) => String(r.month || "")) : rows.map((r) => String(r.date || ""));
      const fiiVals = rows.map((r) => Math.round(Number(freq === "monthly" ? r.fii_net : r?.fii?.net) || 0));
      const diiVals = rows.map((r) => Math.round(Number(freq === "monthly" ? r.dii_net : r?.dii?.net) || 0));
      let acc = 0;
      const cumVals = rows.map((r, i) => {
        const cn = Number(r?.combined_net ?? (fiiVals[i] + diiVals[i]));
        acc += cn;
        return Math.round(acc);
      });

      const showAll = freq === "monthly" || windowDays <= 0 || windowDays >= rows.length;
      const startIdx = showAll ? 0 : Math.max(0, rows.length - windowDays);
      const endIdx = rows.length - 1;

      chart.setOption({
        backgroundColor: c.bg,
        animationDuration: 240,
        tooltip: {
          trigger: "axis", axisPointer: { type: "shadow" }, confine: true,
          backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
          formatter: (items) => {
            if (!items || !items.length) return "";
            const idx = items[0].dataIndex;
            const d = labels[idx]; const fn = fiiVals[idx]; const dn = diiVals[idx]; const cn = fn + dn; const cm = cumVals[idx];
            const fmt = (v) => `${v >= 0 ? "+" : ""}₹${Math.round(v).toLocaleString("en-IN")} Cr`;
            return [`<strong>${esc(d)}</strong>`, `<div><span style="color:${fn >= 0 ? "#16a34a" : "#dc2626"}">●</span> FII Net: <strong>${fmt(fn)}</strong></div>`, `<div><span style="color:${dn >= 0 ? "#2563eb" : "#f97316"}">●</span> DII Net: <strong>${fmt(dn)}</strong></div>`, `<div>Combined: <strong>${fmt(cn)}</strong></div>`, `<div style="opacity:.8">Cumulative: ${fmt(cm)}</div>`].join("");
          },
        },
        legend: { top: 0, left: "center", textStyle: { color: c.muted, fontSize: 11 }, itemWidth: 12, itemHeight: 8, data: ["FII Net", "DII Net", "Cumulative Net"] },
        grid: { left: isNarrow ? 48 : 62, right: isNarrow ? 48 : 64, top: 46, bottom: freq === "monthly" ? 32 : 58 },
        xAxis: {
          type: "category", data: labels, axisLine: { lineStyle: { color: c.axis } },
          axisLabel: { color: c.muted, fontSize: 10, fontFamily: "'JetBrains Mono', monospace", formatter: (v) => (freq === "monthly" ? String(v || "").slice(2) : String(v || "").slice(5)) },
        },
        yAxis: [
          { type: "value", name: "₹ Cr", nameGap: 10, nameTextStyle: { color: c.muted, fontSize: 10 }, splitLine: { lineStyle: { color: c.grid } }, axisLabel: { color: c.muted, fontSize: 10, fontFamily: "'JetBrains Mono', monospace", formatter: (v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)) } },
          { type: "value", name: "Cum", nameGap: 10, nameTextStyle: { color: c.cumLine, fontSize: 10 }, splitLine: { show: false }, axisLabel: { color: c.cumLine, fontSize: 10, fontFamily: "'JetBrains Mono', monospace", formatter: (v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)) } },
        ],
        dataZoom: freq === "monthly" ? [] : [
          { type: "inside", xAxisIndex: 0, startValue: startIdx, endValue: endIdx },
          { type: "slider", xAxisIndex: 0, bottom: 8, height: 22, startValue: startIdx, endValue: endIdx, borderColor: c.sliderBorder, backgroundColor: c.sliderBg, fillerColor: c.sliderFill, textStyle: { color: c.muted, fontSize: 10 } },
        ],
        series: [
          { name: "FII Net", type: "bar", color: "#16a34a", barMaxWidth: freq === "monthly" ? 24 : 18, data: fiiVals.map((v) => ({ value: v, itemStyle: { color: v >= 0 ? "#16a34a" : "#dc2626", borderRadius: v >= 0 ? [2, 2, 0, 0] : [0, 0, 2, 2] } })) },
          { name: "DII Net", type: "bar", color: "#2563eb", barMaxWidth: freq === "monthly" ? 24 : 18, data: diiVals.map((v) => ({ value: v, itemStyle: { color: v >= 0 ? "#2563eb" : "#f97316", borderRadius: v >= 0 ? [2, 2, 0, 0] : [0, 0, 2, 2] } })) },
          { name: "Cumulative Net", type: "line", yAxisIndex: 1, symbol: freq === "monthly" ? "circle" : "none", symbolSize: 5, smooth: 0.15, lineStyle: { color: c.cumLine, width: 2, type: "dashed" }, itemStyle: { color: c.cumLine }, data: cumVals },
        ],
      });
    };

    renderOption();
  }

  async function mountFiiDiiOi(el, oiHistory, opts) {
    if (!el) return;
    const rows = (Array.isArray(oiHistory) ? oiHistory : []).slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    if (rows.length < 2) {
      disposeView("fii_dii_oi");
      showEmpty(el, "Not enough OI sessions", "Need at least 2 sessions of Participant OI history.");
      return;
    }
    const onLegacy = opts && opts.onSwitchLegacy;
    showLoading(el, `Loading Apache ECharts v${ECHARTS_VERSION}…`);
    try {
      await ensureECharts();
    } catch (err) {
      showError(el, "Couldn't load ECharts", err.message || "Script load failed", () => mountFiiDiiOi(el, oiHistory, opts), onLegacy);
      return;
    }
    if (!document.body.contains(el)) return;

    const renderOption = () => {
      const c = getColors();
      const chart = attachChart("fii_dii_oi", el, renderOption);
      const dates = rows.map((r) => String(r.date || ""));
      const seriesOf = (who, col) => ({
        name: `${who} Long%`,
        type: "line",
        symbol: "circle",
        symbolSize: 4,
        smooth: 0.18,
        lineStyle: { color: col, width: who === "FII" ? 2.4 : 1.5 },
        itemStyle: { color: col },
        data: rows.map((r) => {
          const v = r?.participants?.[who]?.fut_idx_long_pct;
          return v != null && Number.isFinite(Number(v)) ? Number(v) : null;
        }),
      });
      const pcrVals = rows.map((r) => (r?.pcr != null && Number.isFinite(Number(r.pcr)) ? Number(r.pcr) : null));
      const hasPcr = pcrVals.some((v) => v != null);

      chart.setOption({
        backgroundColor: c.bg,
        animationDuration: 220,
        tooltip: {
          trigger: "axis", confine: true, backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, textStyle: { color: c.text, fontSize: 12 },
        },
        legend: { top: 0, left: "center", textStyle: { color: c.muted, fontSize: 10 }, itemWidth: 12, itemHeight: 6 },
        grid: { left: 42, right: hasPcr ? 40 : 14, top: 42, bottom: 26 },
        xAxis: { type: "category", data: dates, axisLine: { lineStyle: { color: c.axis } }, axisLabel: { color: c.muted, fontSize: 9.5, fontFamily: "'JetBrains Mono', monospace", formatter: (v) => String(v || "").slice(5) } },
        yAxis: [
          { type: "value", min: 0, max: 100, splitLine: { lineStyle: { color: c.grid } }, axisLabel: { color: c.muted, fontSize: 9.5, formatter: "{value}%" } },
          ...(hasPcr ? [{ type: "value", name: "PCR", nameGap: 8, nameTextStyle: { color: c.cumLine, fontSize: 9.5 }, splitLine: { show: false }, axisLabel: { color: c.cumLine, fontSize: 9.5 } }] : []),
        ],
        series: [
          { ...seriesOf("FII", c.isLight ? "#b45309" : "#ffd84d"), markLine: { silent: true, symbol: "none", lineStyle: { color: c.axis, type: "dashed", width: 1 }, label: { show: false }, data: [{ yAxis: 50 }] } },
          seriesOf("CLIENT", c.isLight ? "#0369a1" : "#38bdf8"),
          seriesOf("PRO", c.isLight ? "#7e22ce" : "#c084fc"),
          seriesOf("DII", c.isLight ? "#15803d" : "#b8f34a"),
          ...(hasPcr ? [{
            name: "PCR", type: "line", yAxisIndex: 1, connectNulls: false, symbol: "diamond", symbolSize: 6,
            lineStyle: { color: c.cumLine, width: 1.8, type: "dotted" }, itemStyle: { color: c.cumLine }, data: pcrVals,
          }] : []),
        ],
      });
    };

    renderOption();
  }

  window.TightCoilECharts = {
    version: ECHARTS_VERSION,
    ensureECharts,
    mountSectorsHeatmap,
    mountRotationRRG,
    mountFiiDiiFlow,
    mountFiiDiiOi,
    disposeView,
    disposeAll,
    isViewActive,
    onThemeChange,
  };
})();
