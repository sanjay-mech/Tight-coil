/* TradeMatrix Chart Inspector — KLineChart v10.1.2 adapter (lazy-loaded) */
(function () {
  "use strict";

  const KLINE_LIB_VERSION = "10.1.2";
  const VOL_PANE_ID = "tc_vol_pane";
  const RSI_PANE_ID = "tc_rsi_pane";
  const MACD_PANE_ID = "tc_macd_pane";
  const ATR_PANE_ID = "tc_atr_pane";
  const DRAWING_GROUP_ID = "tc_user_drawings";
  const LEVEL_GROUP_ID = "tc_levels";
  const DRAWINGS_STORAGE_KEY = "tightcoil-kline-drawings-v1";
  const USER_DRAW_NAMES = new Set(["segment", "horizontalStraightLine", "rayLine", "fibonacciLine", "simpleAnnotation", "tcMeasure"]);

  let registered = false;
  let activeChart = null;
  let activeContainer = null;
  let activeRo = null;
  let activeCrosshairCb = null;
  let activeKey = "";
  let activeDrawTool = null;
  let activePal = null;
  let activeCloseOnly = false;
  let activeChartType = "candle_solid";
  let activeBarsByTs = new Map();
  let activePvByTs = new Map();
  let activeLastBar = null;
  let activePrevBar = null;
  let activeHoverBar = null;
  let activePvEl = null;
  let activePvMeta = null;
  let activeOnHud = null;
  let activeOnPv = null;
  let activeOnDrawToolChange = null;
  let activeDataLen = 0;

  // Load persisted drawings from localStorage safely
  const savedDrawings = new Map();
  (function loadPersistedDrawings() {
    try {
      const raw = localStorage.getItem(DRAWINGS_STORAGE_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        Object.keys(obj).forEach((k) => {
          if (Array.isArray(obj[k]) && obj[k].length) {
            savedDrawings.set(k, obj[k]);
          }
        });
      }
    } catch (_) {}
  })();

  function persistDrawings() {
    try {
      const out = {};
      const keys = Array.from(savedDrawings.keys()).slice(-60);
      keys.forEach((k) => {
        const list = savedDrawings.get(k);
        if (Array.isArray(list) && list.length) out[k] = list.slice(-25);
      });
      localStorage.setItem(DRAWINGS_STORAGE_KEY, JSON.stringify(out));
    } catch (_) {}
  }

  function parseTsMs(raw) {
    if (raw == null) return NaN;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) return NaN;
      return raw < 1e12 ? raw * 1000 : raw;
    }
    const s = String(raw).trim();
    if (!s) return NaN;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      return Date.parse(`${s}T00:00:00Z`);
    }
    const num = Number(s);
    if (Number.isFinite(num)) return num < 1e12 ? num * 1000 : num;
    return Date.parse(s);
  }

  function fmtVolCompact(v) {
    const n = Number(v || 0);
    if (!Number.isFinite(n) || n <= 0) return "0";
    if (n >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
    if (n >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)} K`;
    return String(Math.round(n));
  }

  function fmtPrice(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function getPalette(theme) {
    const isLight = theme === "light";
    if (isLight) {
      return {
        isLight: true,
        bg: "#ffffff",
        text: "#333330",
        muted: "#6b675f",
        grid: "rgba(17, 17, 17, 0.08)",
        border: "#d4cfc4",
        sep: "rgba(17, 17, 17, 0.14)",
        crosshairBg: "#1a1917",
        crosshairText: "#f6f3ec",
        up: "#15803d",
        down: "#b91c1c",
        upVol: "rgba(21, 128, 61, 0.35)",
        downVol: "rgba(185, 28, 28, 0.35)",
        trigger: "#c98a00",
        stop: "#b91c1c",
        target2r: "#15803d",
        target3r: "#1d4ed8",
        riskFill: "rgba(185, 28, 28, 0.10)",
        rewardFill: "rgba(21, 128, 61, 0.10)",
        coil: "#9a6700",
        ema9: "#15803d",
        ema21: "#c98a00",
        ema50: "#1d4ed8",
        ema200: "#7e22ce",
        vwap: "#0891b2",
        atr: "#c2410c",
        rsi: "#7e22ce",
        rsiRef: "rgba(17, 17, 17, 0.25)",
        volSma: "rgba(180, 83, 9, 0.55)",
        mutedVol: "#525866",
        pivotR2: "#b91c1c",
        pivotR1: "#dc2626",
        pivotP: "#5f5b52",
        pivotS1: "#16a34a",
        pivotS2: "#15803d",
        drawLine: "#1d4ed8",
        eventPin: "#b45309",
        filingPin: "#0369a1",
      };
    }
    return {
      isLight: false,
      bg: "#171716",
      text: "#d8d3c8",
      muted: "#9a968a",
      grid: "rgba(244, 240, 232, 0.07)",
      border: "#3e3d37",
      sep: "rgba(244, 240, 232, 0.14)",
      crosshairBg: "#f2efe6",
      crosshairText: "#171716",
      up: "#b8f34a",
      down: "#ff6b5e",
      upVol: "rgba(184, 243, 74, 0.35)",
      downVol: "rgba(255, 107, 94, 0.35)",
      trigger: "#ffd84d",
      stop: "#ff6b5e",
      target2r: "#b8f34a",
      target3r: "#7fd8ff",
      riskFill: "rgba(255, 107, 94, 0.11)",
      rewardFill: "rgba(184, 243, 74, 0.09)",
      coil: "#ffd84d",
      ema9: "#b8f34a",
      ema21: "#ffd84d",
      ema50: "#7fd8ff",
      ema200: "#a78bfa",
      vwap: "#22d3ee",
      atr: "#fb923c",
      rsi: "#a78bfa",
      rsiRef: "rgba(244, 240, 232, 0.22)",
      volSma: "rgba(251, 191, 36, 0.75)",
      mutedVol: "#475569",
      pivotR2: "#ff6b5e",
      pivotR1: "#fca5a5",
      pivotP: "#9f9a8e",
      pivotS1: "#86efac",
      pivotS2: "#b8f34a",
      drawLine: "#38bdf8",
      eventPin: "#ffd84d",
      filingPin: "#38bdf8",
    };
  }

  function registerExtensions() {
    if (registered || typeof window.klinecharts === "undefined") return;
    const kc = window.klinecharts;

    // Logarithmic Y-axis transform for Log scale toggle
    if (typeof kc.registerYAxis === "function") {
      kc.registerYAxis({
        name: "tc_log",
        minSpan: function () { return 0.01; },
        valueToRealValue: function (value) {
          return Math.log10(Math.max(Number(value) || 1e-6, 1e-6));
        },
        realValueToValue: function (realValue) {
          return Math.pow(10, Number(realValue));
        },
        realValueToDisplayValue: function (realValue) {
          return Math.pow(10, Number(realValue));
        },
        displayValueToRealValue: function (displayValue) {
          return Math.log10(Math.max(Number(displayValue) || 1e-6, 1e-6));
        },
        displayValueToText: function (value, precision) {
          const p = Number.isFinite(precision) ? precision : 2;
          return Number(value).toFixed(p);
        },
        createRange: function (params) {
          const d = params.defaultRange;
          const from = Math.max(d.from, 1e-4);
          const to = Math.max(d.to, from * 1.001);
          const realFrom = Math.log10(from);
          const realTo = Math.log10(to);
          return {
            from,
            to,
            range: to - from,
            realFrom,
            realTo,
            realRange: Math.max(realTo - realFrom, 1e-6),
            displayFrom: from,
            displayTo: to,
            displayRange: to - from,
          };
        },
      });

      // Outlier-aware Y-axis for Simple Volume so one huge HVQ/HVY spike
      // doesn't flatten normal volume bars into invisible 2px slivers.
      kc.registerYAxis({
        name: "tc_vol_axis",
        minSpan: function () { return 1; },
        valueToRealValue: function (value) { return Number(value) || 0; },
        realValueToValue: function (realValue) { return Number(realValue) || 0; },
        realValueToDisplayValue: function (realValue) { return Number(realValue) || 0; },
        displayValueToRealValue: function (displayValue) { return Number(displayValue) || 0; },
        displayValueToText: function (value) { return fmtVolCompact(value); },
        createRange: function (params) {
          const d = (params && params.defaultRange) || { from: 0, to: 100 };
          const rawTo = Math.max(Number(d.to) || 1, 1);
          const ch = params && params.chart;
          let cappedTo = rawTo;
          try {
            if (ch && typeof ch.getDataList === "function" && typeof ch.getVisibleRange === "function") {
              const list = ch.getDataList() || [];
              const vr = ch.getVisibleRange() || { from: 0, to: list.length - 1 };
              const f = Math.max(0, Math.floor(vr.from || 0));
              const t = Math.min(list.length - 1, Math.ceil(vr.to != null ? vr.to : list.length - 1));
              const vols = [];
              for (let i = f; i <= t; i += 1) {
                const v = Number((list[i] && list[i].volume) || 0);
                if (v > 0) vols.push(v);
              }
              if (vols.length >= 12) {
                vols.sort(function (a, b) { return a - b; });
                const p92 = vols[Math.min(vols.length - 1, Math.floor(vols.length * 0.92))];
                const p50 = vols[Math.floor(vols.length * 0.5)];
                const smartCap = Math.max(p92 * 1.4, p50 * 2.8, 1);
                if (smartCap < rawTo * 0.85) {
                  cappedTo = smartCap;
                }
              }
            }
          } catch (_) {
            cappedTo = rawTo;
          }
          const from = 0;
          const to = Math.max(cappedTo, 1);
          return {
            from,
            to,
            range: to - from,
            realFrom: from,
            realTo: to,
            realRange: to - from,
            displayFrom: from,
            displayTo: to,
            displayRange: to - from,
          };
        },
      });
    }

    // Precomputed EMAs (9/21/50/200) directly from Tight-Coil c2 bars
    kc.registerIndicator({
      name: "TC_EMA",
      shortName: "EMA",
      series: "price",
      precision: 2,
      figures: [
        { key: "ema9", title: "9: ", type: "line" },
        { key: "ema21", title: "21: ", type: "line" },
        { key: "ema50", title: "50: ", type: "line" },
        { key: "ema200", title: "200: ", type: "line" },
      ],
      calc: function (dataList) {
        return dataList.map((k) => ({
          ema9: Number.isFinite(k._ema9) ? k._ema9 : undefined,
          ema21: Number.isFinite(k._ema21) ? k._ema21 : undefined,
          ema50: Number.isFinite(k._ema50) ? k._ema50 : undefined,
          ema200: Number.isFinite(k._ema200) ? k._ema200 : undefined,
        }));
      },
    });

    // Session-anchored VWAP (for 1H/15M intraday bars, or cumulative on 1D/1W)
    kc.registerIndicator({
      name: "TC_VWAP",
      shortName: "VWAP",
      series: "price",
      precision: 2,
      figures: [{ key: "vwap", title: "VWAP: ", type: "line" }],
      calc: function (dataList, indicator) {
        const isIntraday = Boolean(indicator && indicator.extendData && indicator.extendData.isIntraday);
        let cumPV = 0;
        let cumV = 0;
        let prevDay = "";
        return dataList.map((k) => {
          const v = Number(k.volume || 0);
          if (isIntraday && Number.isFinite(k.timestamp)) {
            const dStr = new Date(k.timestamp).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
            if (dStr !== prevDay) {
              cumPV = 0;
              cumV = 0;
              prevDay = dStr;
            }
          }
          if (v > 0) {
            const typ = (Number(k.high) + Number(k.low) + Number(k.close)) / 3;
            cumPV += typ * v;
            cumV += v;
          }
          return { vwap: cumV > 0 ? Math.round((cumPV / cumV) * 100) / 100 : undefined };
        });
      },
    });

    // ATR(14) Wilder smoothing computed from existing OHLC bars
    kc.registerIndicator({
      name: "TC_ATR",
      shortName: "ATR(14)",
      series: "normal",
      precision: 2,
      figures: [{ key: "atr", title: "ATR14: ", type: "line" }],
      calc: function (dataList) {
        const period = 14;
        const out = [];
        let trSum = 0;
        let prevAtr = null;
        for (let i = 0; i < dataList.length; i += 1) {
          const k = dataList[i];
          const prevC = i > 0 ? dataList[i - 1].close : k.close;
          const tr = Math.max(
            k.high - k.low,
            Math.abs(k.high - prevC),
            Math.abs(k.low - prevC)
          );
          if (i < period) {
            trSum += tr;
            if (i === period - 1) {
              prevAtr = trSum / period;
              out.push({ atr: Math.round(prevAtr * 100) / 100 });
            } else {
              out.push({});
            }
          } else {
            prevAtr = (prevAtr * (period - 1) + tr) / period;
            out.push({ atr: Math.round(prevAtr * 100) / 100 });
          }
        }
        return out;
      },
    });

    // Precomputed RSI(14) with crisp 70/50/30 reference lines
    kc.registerIndicator({
      name: "TC_RSI",
      shortName: "RSI(14)",
      series: "normal",
      precision: 1,
      minValue: 0,
      maxValue: 100,
      figures: [{ key: "rsi", title: "RSI14: ", type: "line" }],
      calc: function (dataList) {
        return dataList.map((k) => ({
          rsi: Number.isFinite(k._rsi14) ? k._rsi14 : undefined,
        }));
      },
      draw: function (params) {
        const ctx = params.ctx;
        const bounding = params.bounding;
        const yAxis = params.yAxis;
        const refColor = (params.indicator && params.indicator.extendData && params.indicator.extendData.refColor) || "rgba(148,163,184,0.35)";
        const textColor = (params.indicator && params.indicator.extendData && params.indicator.extendData.textColor) || "#94a3b8";
        if (!ctx || !bounding || !yAxis) return false;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = refColor;
        ctx.fillStyle = textColor;
        ctx.font = "10px 'JetBrains Mono', monospace";
        [70, 50, 30].forEach((lvl) => {
          const yRaw = yAxis.convertToPixel(lvl);
          if (!Number.isFinite(yRaw)) return;
          const y = Math.round(yRaw) + 0.5;
          if (y < 0 || y > bounding.height) return;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(bounding.width, y);
          ctx.stroke();
          ctx.fillText(String(lvl), 4, Math.max(9, y - 3));
        });
        ctx.restore();
        return false;
      },
    });

    // Original Simple Volume with Pocket Pivots + SMA50 + HVY/HVQ/Q markers (mobile-offset aware)
    kc.registerIndicator({
      name: "TC_VOL",
      shortName: "VOL",
      series: "volume",
      precision: 0,
      figures: [
        {
          key: "vol",
          title: "VOL: ",
          type: "bar",
          baseValue: 0,
          styles: function (params) {
            const cur = params && params.data && params.data.current;
            return { color: (cur && cur.color) || "#64748b" };
          },
        },
        { key: "sma50", title: "SMA50: ", type: "line" },
      ],
      calc: function (dataList, indicator) {
        const ext = (indicator && indicator.extendData) || {};
        const pocket = Boolean(ext.pocketVol);
        const showSma = ext.showSma !== false;
        const exclCurrent = Boolean(ext.exclCurrent);
        const upColor = ext.upColor || "rgba(184,243,74,0.45)";
        const downColor = ext.downColor || "rgba(255,107,94,0.45)";
        const muted = ext.mutedColor || "#475569";
        let rolling = 0;
        let maxVolQIdx = -1;
        let maxVolQVal = -1;
        let minVolQIdx = -1;
        let minVolQVal = Infinity;
        const qStart = Math.max(0, dataList.length - 63);
        let maxVolYIdx = -1;
        let maxVolYVal = -1;
        let minVolYIdx = -1;
        let minVolYVal = Infinity;
        const hasYear = dataList.length >= 252;
        const yStart = Math.max(0, dataList.length - 252);
        return dataList.map((k, i) => {
          const v = Number(k.volume || 0);
          let sma50 = 0;
          if (exclCurrent) {
            if (i > 0) {
              const prevCount = Math.min(i, 50);
              sma50 = prevCount > 0 ? rolling / prevCount : 0;
            }
          }
          rolling += v;
          if (i >= 50) rolling -= Number(dataList[i - 50].volume || 0);
          if (!exclCurrent) {
            sma50 = rolling / Math.min(i + 1, 50);
          }
          if (i >= qStart && v > maxVolQVal) { maxVolQVal = v; maxVolQIdx = i; }
          if (i >= qStart && v > 0 && v < minVolQVal) { minVolQVal = v; minVolQIdx = i; }
          if (hasYear && i >= yStart && v > maxVolYVal) { maxVolYVal = v; maxVolYIdx = i; }
          if (hasYear && i >= yStart && v > 0 && v < minVolYVal) { minVolYVal = v; minVolYIdx = i; }
          let color = k.close >= k.open ? upColor : downColor;
          if (pocket) color = k._pvColor || muted;
          return {
            vol: v,
            sma50: pocket && showSma && sma50 > 0 ? Math.round(sma50) : undefined,
            color,
            _pvMarker: null,
          };
        }).map((row, i) => {
          if (pocket) {
            if (hasYear && maxVolYIdx >= 0 && maxVolYIdx === maxVolQIdx && i === maxVolYIdx) {
              row._pvMarker = { text: "HVY", color: "#1e88e5" };
            } else if (maxVolQIdx >= 0 && i === maxVolQIdx) {
              row._pvMarker = { text: "HVQ", color: "#1e88e5" };
            } else if (hasYear && minVolYIdx >= 0 && minVolYIdx === minVolQIdx && minVolYIdx !== maxVolYIdx && i === minVolYIdx) {
              row._pvMarker = { text: "LVY", color: "#ff9800" };
            } else if (minVolQIdx >= 0 && minVolQIdx !== maxVolQIdx && i === minVolQIdx) {
              row._pvMarker = { text: "LVQ", color: "#ff9800" };
            }
          }
          return row;
        });
      },
      draw: function (params) {
        const { ctx, chart, indicator, bounding, xAxis, yAxis } = params;
        const ext = (indicator && indicator.extendData) || {};
        if (!ext.pocketVol || !ctx || !bounding || !xAxis || !yAxis || !indicator || !Array.isArray(indicator.result)) {
          return false;
        }
        const dataList = chart && typeof chart.getDataList === "function" ? chart.getDataList() : [];
        const vr = chart && typeof chart.getVisibleRange === "function" ? chart.getVisibleRange() : { from: 0, to: indicator.result.length };
        const from = Math.max(0, (vr && vr.from) || 0);
        const to = Math.min(indicator.result.length - 1, (vr && vr.to) || (indicator.result.length - 1));
        ctx.save();
        ctx.font = "700 9px 'JetBrains Mono', monospace";
        ctx.textBaseline = "bottom";
        for (let i = from; i <= to; i += 1) {
          const r = indicator.result[i];
          if (!r || !r._pvMarker) continue;
          const xRaw = typeof xAxis.convertToPixel === "function"
            ? xAxis.convertToPixel(i)
            : (dataList[i] && typeof xAxis.convertTimestampToPixel === "function" ? xAxis.convertTimestampToPixel(dataList[i].timestamp) : NaN);
          const yRaw = yAxis.convertToPixel(r.vol);
          if (!Number.isFinite(xRaw) || !Number.isFinite(yRaw)) continue;
          if (xRaw < 4 || xRaw > bounding.width - 4) continue;
          const clipped = yRaw < 0;
          const dotY = Math.max(14, Math.min(bounding.height - 6, yRaw - 5));
          const label = clipped ? `${r._pvMarker.text} ${fmtVolCompact(r.vol)}` : r._pvMarker.text;
          // Avoid colliding with top-left "VOL" legend text on narrow mobile screens
          const nearLegend = xRaw < 95 && dotY < 26;
          ctx.fillStyle = r._pvMarker.color;
          ctx.beginPath();
          ctx.arc(xRaw, dotY, 3, 0, Math.PI * 2);
          ctx.fill();
          if (nearLegend) {
            ctx.textAlign = "left";
            ctx.fillText(label, xRaw + 6, Math.min(bounding.height - 2, dotY + 4));
          } else {
            ctx.textAlign = "center";
            ctx.fillText(label, xRaw, Math.max(9, dotY - 4));
          }
        }
        ctx.restore();
        return false;
      },
    });

    // Non-editable horizontal level line overlay (Trigger, Stop, 2R, 3R, Pivots)
    kc.registerOverlay({
      name: "tcLevelLine",
      totalStep: 1,
      lock: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      zLevel: 4,
      createPointFigures: function (params) {
        const coordinates = params.coordinates;
        const bounding = params.bounding;
        const overlay = params.overlay;
        if (!coordinates || !coordinates.length || !bounding || !overlay) return [];
        const y = coordinates[0].y;
        if (!Number.isFinite(y) || y < bounding.top - 1 || y > bounding.top + bounding.height + 1) return [];
        const ext = overlay.extendData || {};
        const color = ext.color || "#ffd84d";
        const label = ext.label || "";
        const style = ext.dashed ? "dashed" : "solid";
        const dashedValue = ext.dashedValue || [5, 4];
        const size = ext.lineWidth || 1.5;
        const figures = [
          {
            type: "line",
            attrs: {
              coordinates: [
                { x: bounding.left, y },
                { x: bounding.left + bounding.width, y },
              ],
            },
            styles: { color, style, dashedValue, size },
          },
        ];
        if (label) {
          const textX = ext.align === "left" ? bounding.left + 8 : bounding.left + bounding.width - 8;
          const align = ext.align === "left" ? "left" : "right";
          figures.push({
            type: "text",
            attrs: { x: textX, y: y - 4, text: label, align, baseline: "bottom" },
            styles: {
              color: ext.textColor || "#171716",
              backgroundColor: color,
              borderRadius: 3,
              paddingLeft: 5,
              paddingRight: 5,
              paddingTop: 2,
              paddingBottom: 2,
              size: 10,
              weight: 700,
              family: "'JetBrains Mono', monospace",
            },
          });
        }
        return figures;
      },
    });

    // Non-editable Risk/Reward shaded zone overlay (Trigger -> Stop red, Trigger -> Target green)
    kc.registerOverlay({
      name: "tcRiskReward",
      totalStep: 2,
      lock: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      zLevel: 1,
      createPointFigures: function (params) {
        const coords = params.coordinates;
        const bounding = params.bounding;
        const overlay = params.overlay;
        if (!coords || coords.length < 2 || !bounding) return [];
        const ext = overlay.extendData || {};
        const x1 = Math.max(bounding.left, Math.min(coords[0].x, bounding.left + bounding.width - 24));
        const x2 = bounding.left + bounding.width;
        const y1 = Math.min(coords[0].y, coords[1].y);
        const y2 = Math.max(coords[0].y, coords[1].y);
        const h = Math.max(1, y2 - y1);
        return [
          {
            type: "rect",
            attrs: { x: x1, y: y1, width: Math.max(1, x2 - x1), height: h },
            styles: {
              style: "fill",
              color: ext.fill || "rgba(184, 243, 74, 0.08)",
            },
          },
        ];
      },
    });

    // Non-editable Coil / Wedge box overlay
    kc.registerOverlay({
      name: "tcCoilBox",
      totalStep: 2,
      lock: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      zLevel: 2,
      createPointFigures: function (params) {
        const coords = params.coordinates;
        const overlay = params.overlay;
        if (!coords || coords.length < 2) return [];
        const color = (overlay.extendData && overlay.extendData.color) || "#ffd84d";
        const x1 = Math.min(coords[0].x, coords[1].x);
        const x2 = Math.max(coords[0].x, coords[1].x);
        const y1 = Math.min(coords[0].y, coords[1].y);
        const y2 = Math.max(coords[0].y, coords[1].y);
        return [
          {
            type: "rect",
            attrs: { x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1) },
            styles: {
              style: "stroke_fill",
              color: "rgba(255, 216, 77, 0.06)",
              borderColor: color,
              borderSize: 1.2,
              borderStyle: "dashed",
              borderDashedValue: [4, 3],
            },
          },
        ];
      },
    });

    // Non-editable Event / Filing pin marker along the bottom of candle pane
    kc.registerOverlay({
      name: "tcEventPin",
      totalStep: 1,
      lock: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      zLevel: 5,
      createPointFigures: function (params) {
        const coords = params.coordinates;
        const bounding = params.bounding;
        const overlay = params.overlay;
        if (!coords || !coords.length || !bounding || !overlay) return [];
        const x = coords[0].x;
        if (!Number.isFinite(x) || x < bounding.left + 4 || x > bounding.left + bounding.width - 4) return [];
        const ext = overlay.extendData || {};
        const col = ext.color || "#ffd84d";
        const yBot = bounding.top + bounding.height - 14;
        return [
          {
            type: "line",
            attrs: { coordinates: [{ x, y: bounding.top + bounding.height - 32 }, { x, y: bounding.top + bounding.height }] },
            styles: { color: col, style: "dashed", dashedValue: [2, 2], size: 1 },
          },
          {
            type: "text",
            attrs: { x, y: yBot, text: ext.short || "E", align: "center", baseline: "middle" },
            styles: {
              color: "#111111",
              backgroundColor: col,
              borderRadius: 9,
              paddingLeft: 5,
              paddingRight: 5,
              paddingTop: 2,
              paddingBottom: 2,
              size: 9,
              weight: 800,
              family: "'JetBrains Mono', monospace",
            },
          },
        ];
      },
    });

    // Interactive Price Range / % Measure ruler drawing tool
    kc.registerOverlay({
      name: "tcMeasure",
      totalStep: 3,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      zLevel: 6,
      createPointFigures: function (params) {
        const coords = params.coordinates;
        const overlay = params.overlay;
        if (!coords || coords.length < 2 || !overlay || !overlay.points || overlay.points.length < 2) return [];
        const p1 = overlay.points[0];
        const p2 = overlay.points[1];
        const v1 = Number(p1.value);
        const v2 = Number(p2.value);
        const diff = Number.isFinite(v1) && Number.isFinite(v2) ? v2 - v1 : 0;
        const pct = Number.isFinite(v1) && v1 !== 0 ? (diff / v1) * 100 : 0;
        const bars = (Number.isFinite(p1.dataIndex) && Number.isFinite(p2.dataIndex)) ? Math.abs(p2.dataIndex - p1.dataIndex) : null;
        const isUp = diff >= 0;
        const col = isUp ? "#22c55e" : "#ef4444";
        const fill = isUp ? "rgba(34, 197, 94, 0.12)" : "rgba(239, 68, 68, 0.12)";
        const x1 = Math.min(coords[0].x, coords[1].x);
        const y1 = Math.min(coords[0].y, coords[1].y);
        const w = Math.max(1, Math.abs(coords[1].x - coords[0].x));
        const h = Math.max(1, Math.abs(coords[1].y - coords[0].y));
        const label = `${diff >= 0 ? "+" : ""}₹${diff.toFixed(2)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)${bars != null ? ` · ${bars}b` : ""}`;
        return [
          {
            type: "rect",
            attrs: { x: x1, y: y1, width: w, height: h },
            styles: { style: "stroke_fill", color: fill, borderColor: col, borderSize: 1.2, borderStyle: "dashed", borderDashedValue: [3, 3] },
          },
          {
            type: "text",
            attrs: { x: x1 + w / 2, y: isUp ? y1 - 6 : y1 + h + 6, text: label, align: "center", baseline: isUp ? "bottom" : "top" },
            styles: {
              color: "#ffffff",
              backgroundColor: col,
              borderRadius: 3,
              paddingLeft: 6,
              paddingRight: 6,
              paddingTop: 3,
              paddingBottom: 3,
              size: 10,
              weight: 700,
              family: "'JetBrains Mono', monospace",
            },
          },
        ];
      },
    });

    // User-drawable shaded Rectangle / Base / Supply-Demand Zone (2 points)
    kc.registerOverlay({
      name: "tcRectZone",
      totalStep: 3,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      zLevel: 4,
      createPointFigures: function (params) {
        const coords = params.coordinates;
        if (!coords || coords.length < 2) return [];
        const x1 = Math.min(coords[0].x, coords[1].x);
        const y1 = Math.min(coords[0].y, coords[1].y);
        const w = Math.max(2, Math.abs(coords[1].x - coords[0].x));
        const h = Math.max(2, Math.abs(coords[1].y - coords[0].y));
        const stroke = (params.overlay && params.overlay.styles && params.overlay.styles.line && params.overlay.styles.line.color) || "#38bdf8";
        return [
          {
            type: "rect",
            attrs: { x: x1, y: y1, width: w, height: h },
            styles: {
              style: "stroke_fill",
              color: "rgba(56, 189, 248, 0.14)",
              borderColor: stroke,
              borderSize: 1.6,
              borderStyle: "solid",
            },
          },
        ];
      },
    });

    registered = true;
  }

  function buildBars(tfData, pal, showPocketVol, pvOpts) {
    const pv = pvOpts || {};
    const ppLen = [5, 10, 20].includes(Number(pv.ppLen)) ? Number(pv.ppLen) : 10;
    const exclCurrent = pv.exclCurrent !== false;
    const paintCandles = pv.paintCandles !== false;
    const rawCandles = (tfData && Array.isArray(tfData.candles)) ? tfData.candles : [];
    const mapByTime = (arr) => {
      const m = new Map();
      if (!Array.isArray(arr)) return m;
      for (const p of arr) {
        if (!p || p.value == null) continue;
        const ts = parseTsMs(p.time);
        if (Number.isFinite(ts) && Number.isFinite(Number(p.value))) m.set(ts, Number(p.value));
      }
      return m;
    };
    const e9 = mapByTime(tfData.ema9);
    const e21 = mapByTime(tfData.ema21);
    const e50 = mapByTime(tfData.ema50);
    const e200 = mapByTime(tfData.ema200);
    const rsi = mapByTime(tfData.rsi14);

    const byTs = new Map();
    for (const c of rawCandles) {
      const ts = parseTsMs(c.time);
      const close = Number(c.close);
      if (!Number.isFinite(ts) || !Number.isFinite(close)) continue;
      const open = Number.isFinite(Number(c.open)) ? Number(c.open) : close;
      const high = Number.isFinite(Number(c.high)) ? Number(c.high) : Math.max(open, close);
      const low = Number.isFinite(Number(c.low)) ? Number(c.low) : Math.min(open, close);
      const volume = Number.isFinite(Number(c.volume)) ? Number(c.volume) : 0;
      byTs.set(ts, {
        timestamp: ts,
        open,
        high,
        low,
        close,
        volume,
        _rawTime: c.time,
        _ema9: e9.has(ts) ? e9.get(ts) : undefined,
        _ema21: e21.has(ts) ? e21.get(ts) : undefined,
        _ema50: e50.has(ts) ? e50.get(ts) : undefined,
        _ema200: e200.has(ts) ? e200.get(ts) : undefined,
        _rsi14: rsi.has(ts) ? rsi.get(ts) : undefined,
      });
    }

    const bars = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
    const pvMap = new Map();
    let rollingSum = 0;
    let rollingValSum = 0;
    let rollingUp = 0;
    let rollingDn = 0;
    const isUpArr = new Array(bars.length);
    for (let i = 0; i < bars.length; i += 1) {
      const b = bars[i];
      const v = b.volume;
      const prevClose = i > 0 ? bars[i - 1].close : b.open;
      const isUp = b.close >= prevClose;
      isUpArr[i] = isUp;

      let sma50 = 0;
      let avgValCr = null;
      if (exclCurrent) {
        if (i > 0) {
          const prevLen = Math.min(i, 50);
          sma50 = prevLen > 0 ? rollingSum / prevLen : 0;
          avgValCr = prevLen > 0 ? (rollingValSum / prevLen) / 1e7 : null;
        }
      }
      rollingSum += v;
      rollingValSum += v * b.close;
      if (isUp) rollingUp += v;
      else rollingDn += v;
      if (i >= 50) {
        const old = bars[i - 50];
        rollingSum -= old.volume;
        rollingValSum -= old.volume * old.close;
        if (isUpArr[i - 50]) rollingUp -= old.volume;
        else rollingDn -= old.volume;
      }
      if (!exclCurrent) {
        const winLen = Math.min(i + 1, 50);
        sma50 = winLen > 0 ? rollingSum / winLen : 0;
        avgValCr = winLen > 0 ? (rollingValSum / winLen) / 1e7 : null;
      }

      let maxDownN = 0;
      for (let j = Math.max(0, i - ppLen); j < i; j += 1) {
        if (!isUpArr[j] && bars[j].volume > maxDownN) maxDownN = bars[j].volume;
      }
      const isPP = isUp && maxDownN > 0 && v > maxDownN;
      let color = pal.mutedVol;
      let tag = "";
      if (isPP) { color = "#2196f3"; tag = "PP"; }
      else if (sma50 > 0 && v > sma50) { color = isUp ? "#26a69a" : "#ef5350"; tag = isUp ? "High Up" : "High Dn"; }
      else if (sma50 > 0 && v <= sma50 * 0.25) { color = "#ff9800"; tag = "DRY"; }
      if (showPocketVol) b._pvColor = color;
      const rvolPct = sma50 > 0 ? (v / sma50) * 100 : null;
      const buzzPct = sma50 > 0 ? ((v - sma50) / sma50) * 100 : null;
      const udRatio = rollingDn > 0 ? rollingUp / rollingDn : null;
      pvMap.set(b.timestamp, {
        vol: v,
        avgValCr,
        rvolPct,
        buzzPct,
        udRatio,
        ppLen,
        tag,
        _paintCandles: paintCandles,
      });
    }
    return { bars, pvMap };
  }

  function resolveCandleType(chartType, closeOnly) {
    if (closeOnly) return "area";
    if (chartType === "candle_stroke" || chartType === "ohlc" || chartType === "area" || chartType === "line") {
      return chartType === "line" ? "area" : chartType;
    }
    return "candle_solid";
  }

  function buildStyles(pal, closeOnly, showPocketVol, chartType) {
    const isLineOnly = chartType === "line" || false;
    const candleType = resolveCandleType(chartType, closeOnly);
    return {
      grid: {
        show: true,
        horizontal: { show: true, size: 1, color: pal.grid, style: "solid" },
        vertical: { show: true, size: 1, color: pal.grid, style: "solid" },
      },
      candle: {
        type: candleType,
        bar: (showPocketVol && !closeOnly && candleType !== "area")
          ? function (data) {
            const cur = data && data.current;
            const c = (cur && cur._pvColor) || pal.mutedVol;
            return { color: c, borderColor: c, wickColor: c };
          }
          : {
            upColor: pal.up,
            downColor: pal.down,
            noChangeColor: pal.muted,
            upBorderColor: pal.up,
            downBorderColor: pal.down,
            noChangeBorderColor: pal.muted,
            upWickColor: pal.up,
            downWickColor: pal.down,
            noChangeWickColor: pal.muted,
            compareRule: "current_open",
          },
        area: {
          lineSize: 2,
          lineColor: pal.up,
          value: "close",
          smooth: false,
          backgroundColor: isLineOnly
            ? [{ offset: 0, color: "rgba(0,0,0,0)" }, { offset: 1, color: "rgba(0,0,0,0)" }]
            : [
              { offset: 0, color: pal.isLight ? "rgba(21, 128, 61, 0.03)" : "rgba(184, 243, 74, 0.03)" },
              { offset: 1, color: pal.isLight ? "rgba(21, 128, 61, 0.24)" : "rgba(184, 243, 74, 0.22)" },
            ],
          point: { show: false },
        },
        priceMark: {
          show: true,
          high: { show: true, color: pal.muted, textOffset: 4, textSize: 10, textFamily: "'JetBrains Mono', monospace" },
          low: { show: true, color: pal.muted, textOffset: 4, textSize: 10, textFamily: "'JetBrains Mono', monospace" },
          last: {
            show: true,
            upColor: pal.up,
            downColor: pal.down,
            noChangeColor: pal.muted,
            line: { show: true, style: "dashed", dashedValue: [3, 3], size: 1 },
            text: {
              show: true,
              size: 10,
              paddingLeft: 4,
              paddingTop: 2,
              paddingRight: 4,
              paddingBottom: 2,
              color: pal.isLight ? "#ffffff" : "#171716",
              family: "'JetBrains Mono', monospace",
              weight: 700,
              borderRadius: 2,
            },
          },
        },
        tooltip: { showRule: "none" },
      },
      indicator: {
        tooltip: {
          showRule: "always",
          showType: "standard",
          text: { size: 10, family: "'JetBrains Mono', monospace", color: pal.muted, marginLeft: 8, marginTop: 4 },
        },
        lastValueMark: { show: false },
      },
      xAxis: {
        show: true,
        axisLine: { show: true, color: pal.border, size: 1 },
        tickLine: { show: true, size: 1, length: 4, color: pal.border },
        tickText: { show: true, color: pal.text, size: 10, family: "'JetBrains Mono', monospace", marginStart: 4, marginEnd: 4 },
      },
      yAxis: {
        show: true,
        axisLine: { show: true, color: pal.border, size: 1 },
        tickLine: { show: true, size: 1, length: 4, color: pal.border },
        tickText: { show: true, color: pal.text, size: 10, family: "'JetBrains Mono', monospace", marginStart: 4, marginEnd: 4 },
      },
      separator: { size: 1, color: pal.sep, fill: true, activeBackgroundColor: "rgba(255, 216, 77, 0.28)" },
      crosshair: {
        show: true,
        horizontal: {
          show: true,
          line: { show: true, style: "dashed", dashedValue: [4, 2], size: 1, color: pal.muted },
          text: {
            show: true,
            color: pal.crosshairText,
            size: 10,
            family: "'JetBrains Mono', monospace",
            backgroundColor: pal.crosshairBg,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 3,
            paddingBottom: 3,
            borderRadius: 2,
          },
        },
        vertical: {
          show: true,
          line: { show: true, style: "dashed", dashedValue: [4, 2], size: 1, color: pal.muted },
          text: {
            show: true,
            color: pal.crosshairText,
            size: 10,
            family: "'JetBrains Mono', monospace",
            backgroundColor: pal.crosshairBg,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 3,
            paddingBottom: 3,
            borderRadius: 2,
          },
        },
      },
      overlay: {
        line: { style: "solid", color: pal.drawLine, size: 1.8, smooth: false, dashedValue: [4, 3] },
        point: {
          color: pal.drawLine,
          borderColor: pal.bg,
          borderSize: 1.5,
          radius: 4,
          activeColor: pal.trigger,
          activeBorderColor: pal.bg,
          activeBorderSize: 1.5,
          activeRadius: 6,
        },
        text: {
          style: "fill",
          color: pal.bg,
          size: 10,
          family: "'JetBrains Mono', monospace",
          backgroundColor: pal.drawLine,
          borderRadius: 2,
          paddingLeft: 4,
          paddingRight: 4,
          paddingTop: 2,
          paddingBottom: 2,
        },
      },
    };
  }

  function tfToPeriod(tf) {
    const k = String(tf || "1d").toLowerCase();
    if (k === "1w") return { type: "week", span: 1 };
    if (k === "1h") return { type: "hour", span: 1 };
    if (k === "15m") return { type: "minute", span: 15 };
    return { type: "day", span: 1 };
  }

  function captureCurrentDrawings() {
    if (!activeChart || !activeKey) return;
    try {
      const list = activeChart.getOverlays({ groupId: DRAWING_GROUP_ID }) || [];
      const serial = list
        .filter((o) => o && USER_DRAW_NAMES.has(o.name) && Array.isArray(o.points) && o.points.length >= 1)
        .filter((o) => {
          if (o.name === "horizontalStraightLine" || o.name === "simpleAnnotation") return o.points[0]?.value != null;
          return o.points.length >= 2 && o.points[1]?.value != null;
        })
        .map((o) => ({
          name: o.name,
          extendData: o.extendData,
          points: o.points.map((p) => ({ timestamp: p.timestamp, value: p.value, dataIndex: p.dataIndex })),
        }));
      if (serial.length) savedDrawings.set(activeKey, serial);
      else savedDrawings.delete(activeKey);
      persistDrawings();
    } catch (_) {}
  }

  function restoreDrawings() {
    if (!activeChart || !activeKey) return;
    const saved = savedDrawings.get(activeKey);
    if (!saved || !saved.length) return;
    saved.forEach((d) => {
      try {
        activeChart.createOverlay({
          name: d.name,
          groupId: DRAWING_GROUP_ID,
          points: d.points,
          extendData: d.extendData,
          styles: { line: { color: activePal.drawLine, size: 1.8 } },
          onPressedMoveEnd: () => { captureCurrentDrawings(); return true; },
          onRemoved: () => { setTimeout(captureCurrentDrawings, 0); return true; },
        });
      } catch (_) {}
    });
  }

  function toolToOverlayName(tool) {
    if (tool === "trendline") return "segment";
    if (tool === "xline") return "straightLine";
    if (tool === "hline") return "horizontalStraightLine";
    if (tool === "hray") return "horizontalRayLine";
    if (tool === "vline") return "verticalStraightLine";
    if (tool === "ray") return "rayLine";
    if (tool === "channel") return "priceChannelLine";
    if (tool === "parallel") return "parallelStraightLine";
    if (tool === "box") return "tcRectZone";
    if (tool === "fib") return "fibonacciLine";
    if (tool === "measure") return "tcMeasure";
    if (tool === "brush") return "brush";
    if (tool === "pricetag") return "simpleTag";
    if (tool === "note") return "simpleAnnotation";
    return null;
  }

  function setDrawingTool(tool) {
    activeDrawTool = tool || null;
    if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(activeDrawTool);
    if (!activeChart || !activeDrawTool) return;
    const name = toolToOverlayName(activeDrawTool);
    if (!name) return;
    let noteText = "";
    if (name === "simpleAnnotation") {
      try { noteText = window.prompt("Annotation text:", "Note") || ""; } catch (_) { noteText = "Note"; }
      if (!noteText.trim()) {
        activeDrawTool = null;
        if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(null);
        return;
      }
    }
    try {
      activeChart.createOverlay({
        name,
        groupId: DRAWING_GROUP_ID,
        ...(name === "simpleAnnotation" ? { extendData: noteText.trim().slice(0, 32) } : {}),
        styles: { line: { color: activePal ? activePal.drawLine : "#38bdf8", size: 1.8 } },
        onDrawEnd: function () {
          captureCurrentDrawings();
          activeDrawTool = null;
          if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(null);
          return true;
        },
        onPressedMoveEnd: function () {
          captureCurrentDrawings();
          return true;
        },
        onRemoved: function () {
          setTimeout(captureCurrentDrawings, 0);
          return true;
        },
      });
    } catch (_) {
      activeDrawTool = null;
      if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(null);
    }
  }

  function clearDrawings() {
    if (activeKey) {
      savedDrawings.delete(activeKey);
      persistDrawings();
    }
    if (activeChart) {
      try { activeChart.removeOverlay({ groupId: DRAWING_GROUP_ID }); } catch (_) {}
    }
    activeDrawTool = null;
    if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(null);
  }

  function setChartType(nextType) {
    activeChartType = nextType || "candle_solid";
    if (!activeChart || !activePal) return;
    try {
      activeChart.setStyles(buildStyles(activePal, activeCloseOnly, activeChart._tcPocketVol, activeChartType));
    } catch (_) {}
  }

  function applyRange(rangeBars) {
    if (!activeChart || !activeDataLen) return;
    const size = activeChart.getSize("candle_pane", "main");
    const w = (size && size.width) || (activeContainer && activeContainer.clientWidth) || 640;
    const count = (rangeBars > 0 && activeDataLen > rangeBars) ? rangeBars : activeDataLen;
    const barSpace = Math.max(2, Math.min(28, (w - 40) / Math.max(count, 10)));
    try {
      activeChart.setBarSpace(barSpace);
      activeChart.scrollToRealTime(0);
    } catch (_) {}
  }

  function applyLogScale(enabled) {
    if (!activeChart) return;
    try {
      activeChart.overrideYAxis({ paneId: "candle_pane", name: enabled ? "tc_log" : "normal" });
    } catch (_) {}
  }

  function resize() {
    if (!activeChart) return;
    try { activeChart.resize(); } catch (_) {}
  }

  function destroy() {
    if (activeChart) {
      captureCurrentDrawings();
      if (activeCrosshairCb) {
        try { activeChart.unsubscribeAction("onCrosshairChange", activeCrosshairCb); } catch (_) {}
        activeCrosshairCb = null;
      }
    }
    if (activeRo) {
      try { activeRo.disconnect(); } catch (_) {}
      activeRo = null;
    }
    if (activeContainer && activeContainer.parentElement && activeContainer.parentElement.id === "tvChart") {
      activeContainer.parentElement.style.height = "";
    }
    if (activeContainer && typeof window.klinecharts !== "undefined") {
      try { window.klinecharts.dispose(activeContainer); } catch (_) {}
    }
    activeChart = null;
    activeContainer = null;
    activeDrawTool = null;
    activeBarsByTs = new Map();
    activePvByTs = new Map();
    activeLastBar = null;
    activePrevBar = null;
    activeHoverBar = null;
    activePvEl = null;
    activePvMeta = null;
    activeDataLen = 0;
    if (typeof activeOnDrawToolChange === "function") activeOnDrawToolChange(null);
  }

  function compositeContainerCanvases(bg) {
    if (!activeContainer) return null;
    const hostRect = activeContainer.getBoundingClientRect();
    if (!hostRect || hostRect.width < 10 || hostRect.height < 10) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const out = document.createElement("canvas");
    out.width = Math.round(hostRect.width * dpr);
    out.height = Math.round(hostRect.height * dpr);
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = bg || "#171716";
    ctx.fillRect(0, 0, hostRect.width, hostRect.height);
    const canvases = activeContainer.querySelectorAll("canvas");
    let drew = 0;
    canvases.forEach((cv) => {
      if (!cv || cv.width === 0 || cv.height === 0) return;
      const r = cv.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      try {
        ctx.drawImage(cv, r.left - hostRect.left, r.top - hostRect.top, r.width, r.height);
        drew += 1;
      } catch (_) {}
    });
    if (!drew) return null;
    return out;
  }

  function getPictureDataUrl() {
    const bg = (activePal && activePal.bg) || "#171716";
    if (activeChart && typeof activeChart.getConvertPictureUrl === "function") {
      try {
        const url = activeChart.getConvertPictureUrl(true, "png", bg);
        if (url && url.startsWith("data:image/")) return url;
      } catch (err) {
        try { console.warn("KLineChart getConvertPictureUrl failed, using canvas compositor:", err); } catch (_) {}
      }
    }
    try {
      const comp = compositeContainerCanvases(bg);
      return comp ? comp.toDataURL("image/png") : null;
    } catch (err) {
      try { console.warn("Canvas composite export failed:", err); } catch (_) {}
      return null;
    }
  }

  function takeScreenshotCanvas() {
    return new Promise((resolve) => {
      const bg = (activePal && activePal.bg) || "#171716";
      const url = getPictureDataUrl();
      if (!url) {
        resolve(compositeContainerCanvases(bg));
        return;
      }
      const img = new Image();
      img.onload = () => {
        const cv = document.createElement("canvas");
        cv.width = img.naturalWidth || img.width || 1200;
        cv.height = img.naturalHeight || img.height || 640;
        const c = cv.getContext("2d");
        c.fillStyle = bg;
        c.fillRect(0, 0, cv.width, cv.height);
        c.drawImage(img, 0, 0);
        resolve(cv);
      };
      img.onerror = () => resolve(compositeContainerCanvases(bg));
      img.src = url;
    });
  }

  function addLevelOverlays(tfData, ev, pal, bars, opts) {
    if (!activeChart) return;
    const mkLevel = (price, color, label, dashed, dashedValue, lineWidth, align, textColor) => {
      const val = Number(price);
      if (!Number.isFinite(val) || val <= 0) return;
      activeChart.createOverlay({
        name: "tcLevelLine",
        groupId: LEVEL_GROUP_ID,
        lock: true,
        points: [{ value: val }],
        extendData: {
          color,
          label: `${label} ₹${fmtPrice(val)}`,
          dashed,
          dashedValue,
          lineWidth,
          align: align || "right",
          textColor: textColor || (pal.isLight ? "#ffffff" : "#171716"),
        },
      });
    };

    // Custom trade plan override (e.g. Bearish F&O PE Entry / Stop / Target)
    const tp = opts.tradePlan;
    // Resolve frozen breakout plan when price already broke a prior base high and rolling eval.breakout_level drifted up
    const resolveFrozenPlan = (evObj, bArr) => {
      if (!evObj || evObj.passed_required || !Array.isArray(bArr) || bArr.length < 24) return null;
      const evEntry = Number(evObj.breakout_level);
      if (!Number.isFinite(evEntry) || evEntry <= 0) return null;
      const curClose = Number(bArr[bArr.length - 1].close);
      const startK = Math.max(20, bArr.length - 12);
      const endK = bArr.length - 2;
      for (let k = startK; k <= endK; k += 1) {
        let prevHi = -Infinity;
        for (let j = k - 20; j < k; j += 1) {
          const hj = Number(bArr[j].high);
          if (Number.isFinite(hj) && hj > prevHi) prevHi = hj;
        }
        if (!(prevHi > 0)) continue;
        const barClose = Number(bArr[k].close);
        const priorClose = Number(bArr[k - 1].close);
        // First close above flat 20-bar base high, held on current bar, while rolling breakout_level drifted >2% higher
        if (priorClose <= prevHi && barClose > prevHi && curClose >= prevHi * 0.99 && evEntry > prevHi * 1.02) {
          const evStop = Number(evObj.stop);
          let stopVal = Number.isFinite(evStop) && evStop > 0 && evStop < prevHi ? evStop : NaN;
          if (!Number.isFinite(stopVal)) {
            let minLo = Infinity;
            for (let j = Math.max(0, k - 5); j <= k; j += 1) {
              const lj = Number(bArr[j].low);
              if (Number.isFinite(lj) && lj < minLo) minLo = lj;
            }
            stopVal = Number.isFinite(minLo) && minLo < prevHi ? minLo : prevHi * 0.97;
          }
          const riskPs = Math.max(prevHi - stopVal, prevHi * 0.005);
          return {
            entry: prevHi,
            stop: stopVal,
            target2r: prevHi + 2 * riskPs,
            target3r: prevHi + 3 * riskPs,
            anchorIdx: k,
            label: "Breakout",
          };
        }
      }
      return null;
    };
    const frozen = (!tp && ev) ? resolveFrozenPlan(ev, bars) : null;
    if (tp && Number.isFinite(Number(tp.entry)) && Number(tp.entry) > 0 && bars && bars.length >= 2) {
      const entry = Number(tp.entry);
      const stop = Number(tp.stop);
      const target = Number(tp.target);
      const anchorIdx = Math.max(0, bars.length - 14);
      const anchorTs = bars[anchorIdx].timestamp;
      const endTs = bars[bars.length - 1].timestamp;
      if (Number.isFinite(stop) && stop > 0) {
        activeChart.createOverlay({
          name: "tcRiskReward",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: anchorTs, value: entry }, { timestamp: endTs, value: stop }],
          extendData: { fill: pal.riskFill },
        });
      }
      if (Number.isFinite(target) && target > 0) {
        activeChart.createOverlay({
          name: "tcRiskReward",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: anchorTs, value: entry }, { timestamp: endTs, value: target }],
          extendData: { fill: pal.rewardFill },
        });
      }
      mkLevel(entry, pal.trigger, tp.entryLabel || "Entry", true, [6, 4], 1.9, "right", "#171716");
      if (Number.isFinite(stop) && stop > 0) {
        mkLevel(stop, pal.stop, tp.stopLabel || "Stop", true, [3, 3], 1.5, "right", "#ffffff");
      }
      if (Number.isFinite(target) && target > 0) {
        mkLevel(target, pal.target2r, tp.targetLabel || "Target", true, [6, 4], 1.6, "right", pal.isLight ? "#ffffff" : "#171716");
      }
    } else if (ev && bars && bars.length >= 2) {
      // Shaded Risk/Reward zones (frozen to original breakout bar if price already moved past base)
      const entry = frozen ? frozen.entry : Number(ev.breakout_level);
      const stop = frozen ? frozen.stop : Number(ev.stop);
      const t2 = frozen ? frozen.target2r : Number(ev.target_2r);
      const t3 = frozen ? frozen.target3r : Number(ev.target_3r);
      const anchorIdx = frozen ? frozen.anchorIdx : Math.max(0, bars.length - 14);
      const anchorTs = bars[anchorIdx].timestamp;
      const endTs = bars[bars.length - 1].timestamp;
      if (opts.showLevels && Number.isFinite(entry) && Number.isFinite(stop) && entry > 0 && stop > 0) {
        activeChart.createOverlay({
          name: "tcRiskReward",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: anchorTs, value: entry }, { timestamp: endTs, value: stop }],
          extendData: { fill: pal.riskFill },
        });
      }
      const rewardTop = Number.isFinite(t3) && t3 > entry ? t3 : (Number.isFinite(t2) && t2 > entry ? t2 : NaN);
      if (opts.showTargets && Number.isFinite(entry) && Number.isFinite(rewardTop)) {
        activeChart.createOverlay({
          name: "tcRiskReward",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: anchorTs, value: entry }, { timestamp: endTs, value: rewardTop }],
          extendData: { fill: pal.rewardFill },
        });
      }
    }

    if (!tp && opts.showLevels && ev) {
      const lvlEntry = frozen ? frozen.entry : Number(ev.breakout_level);
      const lvlStop = frozen ? frozen.stop : Number(ev.stop);
      if (Number.isFinite(lvlEntry)) {
        mkLevel(lvlEntry, pal.trigger, frozen ? frozen.label : "Trigger", true, [6, 4], 1.8, "right", "#171716");
      }
      if (Number.isFinite(lvlStop)) {
        mkLevel(lvlStop, pal.stop, "Stop", true, [3, 3], 1.4, "right", "#ffffff");
      }
    }

    if (!tp && opts.showTargets && ev) {
      const lvlT2 = frozen ? frozen.target2r : Number(ev.target_2r);
      const lvlT3 = frozen ? frozen.target3r : Number(ev.target_3r);
      if (Number.isFinite(lvlT2)) {
        mkLevel(lvlT2, pal.target2r, "2R", true, [6, 4], 1.4, "right", pal.isLight ? "#ffffff" : "#171716");
      }
      if (Number.isFinite(lvlT3)) {
        mkLevel(lvlT3, pal.target3r, "3R", true, [3, 3], 1.3, "right", "#171716");
      }
    }

    if (opts.showPivots && tfData.pivots) {
      const piv = tfData.pivots;
      const modeChar = (piv.mode && String(piv.mode)[0]) || "P";
      const specs = [
        ["R2", pal.pivotR2], ["R1", pal.pivotR1], ["P", pal.pivotP], ["S1", pal.pivotS1], ["S2", pal.pivotS2],
      ];
      for (const [k, col] of specs) {
        if (piv[k] != null && Number.isFinite(Number(piv[k]))) {
          mkLevel(piv[k], col, `${modeChar} ${k}`, true, [2, 3], 1, "left", pal.isLight ? "#ffffff" : "#171716");
        }
      }
    }

    if (opts.showCoil && tfData.coil_box) {
      const b = tfData.coil_box;
      const ts1 = parseTsMs(b.start_time);
      const ts2 = parseTsMs(b.end_time);
      if (Number.isFinite(ts1) && Number.isFinite(ts2) && ts1 !== ts2 && Number.isFinite(Number(b.high)) && Number.isFinite(Number(b.low))) {
        activeChart.createOverlay({
          name: "tcCoilBox",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: ts1, value: Number(b.high) }, { timestamp: ts2, value: Number(b.low) }],
          extendData: { color: pal.coil },
        });
      }
    }

    // Event / filing pins matched to real candle dates
    if (Array.isArray(opts.events) && opts.events.length && bars && bars.length) {
      const barTimes = bars.map((b) => b.timestamp);
      const minTs = barTimes[0];
      const maxTs = barTimes[barTimes.length - 1];
      const seen = new Set();
      opts.events.slice(0, 12).forEach((evItem) => {
        const ts = parseTsMs(evItem.date);
        if (!Number.isFinite(ts) || ts < minTs - 86400000 * 3 || ts > maxTs + 86400000 * 3) return;
        // Snap to nearest bar
        let bestTs = barTimes[0];
        let bestDiff = Math.abs(barTimes[0] - ts);
        for (let i = 1; i < barTimes.length; i += 1) {
          const d = Math.abs(barTimes[i] - ts);
          if (d < bestDiff) { bestDiff = d; bestTs = barTimes[i]; }
        }
        const dedup = `${bestTs}:${evItem.kind || "E"}`;
        if (seen.has(dedup)) return;
        seen.add(dedup);
        activeChart.createOverlay({
          name: "tcEventPin",
          groupId: LEVEL_GROUP_ID,
          lock: true,
          points: [{ timestamp: bestTs, value: bars[bars.length - 1].close }],
          extendData: {
            short: evItem.kind === "filing" ? "F" : "E",
            color: evItem.kind === "filing" ? pal.filingPin : pal.eventPin,
          },
        });
      });
    }
  }

  function render(opts) {
    const container = opts.container;
    const payload = opts.payload;
    const tfData = opts.tfData;
    const tf = String(opts.tf || "1d").toLowerCase();
    const theme = opts.theme === "light" ? "light" : "dark";
    const pal = getPalette(theme);
    activePal = pal;
    activeCloseOnly = Boolean(tfData && tfData.close_only);
    activeChartType = opts.chartType || activeChartType || "candle_solid";
    activeOnHud = opts.onHud || null;
    activeOnPv = opts.onPv || null;
    activeOnDrawToolChange = opts.onDrawToolChange || null;

    if (!container || typeof window.klinecharts === "undefined") {
      return { ok: false, reason: "missing_lib" };
    }

    registerExtensions();
    destroy();

    const pvOpts = opts.pvOpts || {};
    const pvPaint = Boolean(opts.showPocketVol && !activeCloseOnly && pvOpts.paintCandles !== false);
    const { bars, pvMap } = buildBars(tfData, pal, opts.showPocketVol && !activeCloseOnly, pvOpts);
    if (!bars.length) return { ok: false, reason: "empty" };

    activeContainer = container;
    activeKey = `${String(payload.symbol || "").toUpperCase()}|${tf}`;
    activeDataLen = bars.length;
    activePvByTs = pvMap;
    activeBarsByTs = new Map();
    bars.forEach((b, idx) => {
      activeBarsByTs.set(b.timestamp, { b, prev: idx > 0 ? bars[idx - 1] : null });
    });
    activeLastBar = bars[bars.length - 1];
    activePrevBar = bars.length >= 2 ? bars[bars.length - 2] : null;

    const extraPanes = (opts.showMacd && bars.length >= 26 ? 1 : 0) + (opts.showAtr && !activeCloseOnly && bars.length >= 15 ? 1 : 0);
    if (extraPanes > 0) {
      container.style.height = `${Math.min(760, 530 + extraPanes * 95)}px`;
    } else {
      container.style.height = "";
    }

    container.innerHTML = "";
    container.style.position = "relative";
    const chartEl = document.createElement("div");
    chartEl.className = "kline-host";
    chartEl.style.width = "100%";
    chartEl.style.height = "100%";
    container.appendChild(chartEl);

    const chart = window.klinecharts.init(chartEl, {
      styles: buildStyles(pal, activeCloseOnly, pvPaint, activeChartType),
      zoomEnabled: true,
      scrollEnabled: true,
      timezone: "Asia/Kolkata",
      formatter: {
        formatDate: function (p) {
          const dt = new Date(p.timestamp);
          const isIntraday = tf === "1h" || tf === "15m";
          if (p.type === "xAxis") {
            return isIntraday
              ? dt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
              : dt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });
          }
          return isIntraday
            ? dt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
            : dt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "2-digit" });
        },
        formatBigNumber: fmtVolCompact,
      },
    });
    if (!chart) return { ok: false, reason: "init_failed" };
    chart._tcPocketVol = pvPaint;
    activeChart = chart;
    activeContainer = chartEl;

    chart.setDataLoader({
      getBars: function (params) {
        if (params.type === "init") params.callback(bars, { backward: false, forward: false });
        else params.callback([], { backward: false, forward: false });
      },
    });
    chart.setSymbol({ ticker: String(payload.symbol || ""), pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod(tfToPeriod(tf));
    if (opts.logScale) applyLogScale(true);

    const hasVol = !activeCloseOnly;
    const hasRsi = Boolean(opts.showRsi && bars.some((b) => Number.isFinite(b._rsi14)));

    if (opts.showEmas) {
      chart.createIndicator({
        name: "TC_EMA",
        paneId: "candle_pane",
        styles: {
          lines: [
            { color: pal.ema9, size: 1.5, style: "solid" },
            { color: pal.ema21, size: 1.5, style: "solid" },
            { color: pal.ema50, size: 1.5, style: "solid" },
            { color: pal.ema200, size: 1.5, style: "solid" },
          ],
        },
      }, true);
    }

    if (opts.showBoll) {
      chart.createIndicator({
        name: "BOLL",
        paneId: "candle_pane",
        calcParams: [20, 2],
      }, true);
    }

    if (opts.showVwap && hasVol) {
      chart.createIndicator({
        name: "TC_VWAP",
        paneId: "candle_pane",
        extendData: { isIntraday: tf === "1h" || tf === "15m" },
        styles: { lines: [{ color: pal.vwap, size: 1.5, style: "dashed", dashedValue: [5, 3] }] },
      }, true);
    }

    if (hasVol) {
      chart.createIndicator({
        name: "TC_VOL",
        paneId: VOL_PANE_ID,
        extendData: {
          pocketVol: Boolean(opts.showPocketVol),
          showSma: pvOpts.showSma !== false,
          exclCurrent: pvOpts.exclCurrent !== false,
          metric: pvOpts.metric === "buzz" ? "buzz" : "rvol",
          isLight: Boolean(pal.isLight),
          upColor: pal.upVol,
          downColor: pal.downVol,
          mutedColor: pal.mutedVol,
        },
        styles: { lines: [{ color: pal.volSma, size: 1.2, style: "dashed", dashedValue: [4, 3] }] },
      }, false);
      const isNarrow = (container.clientWidth > 0 && container.clientWidth <= 480) || window.innerWidth <= 760;
      try { chart.setPaneOptions({ id: VOL_PANE_ID, height: isNarrow ? 96 : 124, minHeight: isNarrow ? 60 : 72 }); } catch (_) {}
      try { chart.overrideYAxis({ paneId: VOL_PANE_ID, name: "tc_vol_axis" }); } catch (_) {}
    }

    if (hasRsi) {
      chart.createIndicator({
        name: "TC_RSI",
        paneId: RSI_PANE_ID,
        extendData: { refColor: pal.rsiRef, textColor: pal.muted },
        styles: { lines: [{ color: pal.rsi, size: 1.5, style: "solid" }] },
      }, false);
      const isNarrowRsi = (container.clientWidth > 0 && container.clientWidth <= 480) || window.innerWidth <= 760;
      try { chart.setPaneOptions({ id: RSI_PANE_ID, height: isNarrowRsi ? 64 : 80, minHeight: isNarrowRsi ? 46 : 52 }); } catch (_) {}
    }

    if (opts.showMacd && bars.length >= 26) {
      chart.createIndicator({ name: "MACD", paneId: MACD_PANE_ID }, false);
      try { chart.setPaneOptions({ id: MACD_PANE_ID, height: 80, minHeight: 52 }); } catch (_) {}
    }

    if (opts.showAtr && !activeCloseOnly && bars.length >= 15) {
      chart.createIndicator({
        name: "TC_ATR",
        paneId: ATR_PANE_ID,
        styles: { lines: [{ color: pal.atr, size: 1.5, style: "solid" }] },
      }, false);
      try { chart.setPaneOptions({ id: ATR_PANE_ID, height: 70, minHeight: 46 }); } catch (_) {}
    }

    addLevelOverlays(tfData, tfData.eval, pal, bars, opts);
    restoreDrawings();
    applyRange(opts.rangeBars || 0);

    // Live DOM in-pane pill strip aligned to the top-left of the Simple Volume pane
    // Updates instantaneously on every candle hover (zero canvas repaints)
    function fmtVolBadge(v) {
      if (!Number.isFinite(v) || v <= 0) return "0";
      if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
      if (v >= 1e5) return `${(v / 1e5).toFixed(2)} L`;
      if (v >= 1e3) return `${(v / 1e3).toFixed(1)} K`;
      return String(Math.round(v));
    }
    function positionPvInPills() {
      if (!activePvEl || !activeChart) return;
      try {
        const sz = activeChart.getSize(VOL_PANE_ID, "main");
        // Hide in-pane pills on narrow mobile plots where #pocketVolStrip / #ipobPvStrip already sits cleanly below
        if (!sz || !Number.isFinite(sz.top) || sz.width < 360) {
          activePvEl.style.display = "none";
          return;
        }
        activePvEl.style.display = "flex";
        activePvEl.style.top = `${Math.round(sz.top + 20)}px`;
        activePvEl.style.left = "8px";
        activePvEl.style.maxWidth = `${Math.max(120, Math.round(sz.width - 16))}px`;
      } catch (_) {
        activePvEl.style.display = "none";
      }
    }
    function renderPvInPills(bar) {
      if (!activePvEl || !activePvMeta || !activePvMeta.enabled) return;
      const target = bar || activeLastBar;
      const stat = target ? activePvByTs.get(target.timestamp) : null;
      if (!target || !stat) {
        activePvEl.innerHTML = "";
        return;
      }
      const isLight = activePvMeta.isLight;
      const greyBg = isLight ? "rgba(100,116,139,0.14)" : "rgba(34,37,43,0.92)";
      const greyFg = isLight ? "#334155" : "#e2e8f0";
      const greenBg = isLight ? "rgba(218,243,234,0.95)" : "rgba(20,56,50,0.92)";
      const greenFg = isLight ? "#0f766e" : "#5eead4";
      const redBg = isLight ? "rgba(254,226,226,0.95)" : "rgba(69,26,28,0.92)";
      const redFg = isLight ? "#991b1b" : "#fca5a5";
      const chip = (txt, bg, fg) => `<span style="padding:1px 6px;border-radius:4px;background:${bg};color:${fg};white-space:nowrap;">${txt}</span>`;
      const parts = [chip(`Vol ${fmtVolBadge(Number(target.volume || 0))}`, greyBg, greyFg)];
      if (stat.avgValCr != null && Number.isFinite(stat.avgValCr)) {
        const liq = stat.avgValCr >= 10;
        parts.push(chip(`Avg ₹Vol: ${stat.avgValCr.toFixed(2)} Cr`, liq ? greenBg : greyBg, liq ? greenFg : greyFg));
      }
      if (activePvMeta.metric === "buzz") {
        if (stat.buzzPct != null && Number.isFinite(stat.buzzPct)) {
          const ok = stat.buzzPct >= 0;
          parts.push(chip(`Buzz: ${stat.buzzPct > 0 ? "+" : ""}${Math.round(stat.buzzPct)}%`, ok ? greenBg : redBg, ok ? greenFg : redFg));
        }
      } else if (stat.rvolPct != null && Number.isFinite(stat.rvolPct)) {
        const ok = stat.rvolPct >= 100;
        parts.push(chip(`RVol: ${Math.round(stat.rvolPct)}%`, ok ? greenBg : redBg, ok ? greenFg : redFg));
      }
      activePvEl.innerHTML = parts.join("");
      positionPvInPills();
    }

    if (hasVol && opts.showPocketVol) {
      activePvMeta = {
        enabled: true,
        isLight: Boolean(pal.isLight),
        metric: pvOpts.metric === "buzz" ? "buzz" : "rvol",
      };
      const pvDiv = document.createElement("div");
      pvDiv.className = "tc-vol-inpills";
      pvDiv.style.cssText = "position:absolute;z-index:8;pointer-events:none;display:none;align-items:center;gap:5px;flex-wrap:nowrap;overflow:hidden;font:700 9.5px 'JetBrains Mono',monospace;line-height:1.35;";
      container.appendChild(pvDiv);
      activePvEl = pvDiv;
      renderPvInPills(activeLastBar);
    }

    if (typeof activeOnHud === "function") activeOnHud(activeLastBar, activePrevBar);
    if (typeof activeOnPv === "function") activeOnPv(opts.showPocketVol && !activeCloseOnly ? activePvByTs.get(activeLastBar.timestamp) : null);

    activeCrosshairCb = function (payloadEvt) {
      let k = (payloadEvt && payloadEvt.kLineData) || null;
      if (!k && payloadEvt && Number.isFinite(payloadEvt.x) && typeof chart.convertFromPixel === "function") {
        try {
          const pt = chart.convertFromPixel([{ x: payloadEvt.x }], { paneId: payloadEvt.paneId || "candle_pane", absolute: false });
          const info = Array.isArray(pt) ? pt[0] : pt;
          if (info && Number.isFinite(info.dataIndex)) {
            const idx = Math.max(0, Math.min(bars.length - 1, Math.round(info.dataIndex)));
            k = bars[idx] || null;
          } else if (info && Number.isFinite(info.timestamp)) {
            const hitTs = activeBarsByTs.get(info.timestamp);
            k = hitTs ? hitTs.b : null;
          }
        } catch (_) {}
      }
      if (!k || !Number.isFinite(k.timestamp)) {
        activeHoverBar = null;
        if (typeof activeOnHud === "function") activeOnHud(activeLastBar, activePrevBar);
        if (typeof activeOnPv === "function") activeOnPv(opts.showPocketVol && !activeCloseOnly ? activePvByTs.get(activeLastBar.timestamp) : null);
        renderPvInPills(activeLastBar);
        return;
      }
      const hit = activeBarsByTs.get(k.timestamp);
      const targetBar = hit ? hit.b : k;
      activeHoverBar = targetBar;
      if (hit && typeof activeOnHud === "function") activeOnHud(hit.b, hit.prev);
      if (typeof activeOnPv === "function") activeOnPv(opts.showPocketVol && !activeCloseOnly ? activePvByTs.get(targetBar.timestamp) : null);
      renderPvInPills(targetBar);
    };
    chart.subscribeAction("onCrosshairChange", activeCrosshairCb);

    if (typeof ResizeObserver === "function") {
      let rafId = 0;
      activeRo = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => { rafId = 0; resize(); positionPvInPills(); });
      });
      activeRo.observe(container);
    }

    return { ok: true, count: bars.length };
  }

  window.TightCoilKLine = {
    version: KLINE_LIB_VERSION,
    render,
    destroy,
    resize,
    setChartType,
    applyRange,
    applyLogScale,
    setDrawingTool,
    clearDrawings,
    getActiveTool: () => activeDrawTool,
    isActive: () => Boolean(activeChart),
    getPictureDataUrl,
    takeScreenshotCanvas,
  };
})();
