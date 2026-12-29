(function () {
  "use strict";

  function exportShareCardPng(opts) {
    const { tvChart, selectedSymbol, payload, chartTf, theme, summary, fmtNum, announce } = opts || {};
    if (!tvChart || typeof tvChart.takeScreenshot !== "function" || !selectedSymbol) return;
    const chartCanvas = tvChart.takeScreenshot();
    const ev = payload?.timeframes?.[chartTf]?.eval || null;
    const isLight = theme === "light";

    const cw = Math.max(chartCanvas.width || 960, 1080);
    const ch = chartCanvas.height ? Math.round((chartCanvas.height * cw) / Math.max(chartCanvas.width || cw, 1)) : 520;
    const pad = 28;
    const headH = 82;
    const metricsH = 74;
    const footH = 44;
    const outW = cw + pad * 2;
    const outH = headH + ch + metricsH + footH + pad * 2;

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    const bg = isLight ? "#f4f0e8" : "#101010";
    const card = isLight ? "#ffffff" : "#1d1d1b";
    const ink = isLight ? "#111111" : "#f4f0e8";
    const muted = isLight ? "#5f5b52" : "#9f9a8e";
    const edge = isLight ? "#111111" : "#3e3d37";

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, outW, outH);

    ctx.fillStyle = card;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 3;
    ctx.fillRect(pad, pad, cw, headH);
    ctx.strokeRect(pad, pad, cw, headH);

    ctx.fillStyle = "#ffd84d";
    ctx.fillRect(pad + 14, pad + 16, 10, headH - 32);

    ctx.fillStyle = ink;
    ctx.font = "800 28px 'Plus Jakarta Sans', sans-serif";
    const tagTxt = ev ? (ev.is_tight_coil ? "TIGHT COIL" : "WIDE COIL") : "CHART";
    const statusTxt = ev ? (ev.status_label || (ev.passed_required ? "BREAKOUT" : "WATCHLIST")).toUpperCase() : "";
    ctx.fillText(`${selectedSymbol}  \u00b7  ${chartTf.toUpperCase()}  \u00b7  ${tagTxt}`, pad + 36, pad + 42);

    ctx.fillStyle = muted;
    ctx.font = "600 14px 'JetBrains Mono', monospace";
    const sub = ev
      ? `${payload.universe || "NSE"}  |  ${ev.sector || "NSE"}  |  ${statusTxt}  |  ${summary?.generated_at_ist || ""}`
      : (summary?.generated_at_ist || "");
    ctx.fillText(sub, pad + 36, pad + 66);

    const chartY = pad + headH + 10;
    ctx.drawImage(chartCanvas, pad, chartY, cw, ch);
    ctx.strokeStyle = edge;
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, chartY, cw, ch);

    const metY = chartY + ch + 10;
    ctx.fillStyle = card;
    ctx.fillRect(pad, metY, cw, metricsH);
    ctx.strokeRect(pad, metY, cw, metricsH);

    const dash = "\u2014";
    const cells = ev
      ? [
          ["CLOSE", fmtNum(ev.close)],
          ["TRIGGER / STOP", `${fmtNum(ev.breakout_level)} / ${fmtNum(ev.stop)}`],
          ["2R / 3R", `${fmtNum(ev.target_2r)} / ${fmtNum(ev.target_3r)}`],
          ["RISK%", `${fmtNum(ev.risk_pct)}%`],
          ["RSI(14)", fmtNum(ev.rsi14, 1)],
          ["RS NIFTY / 52W", `${ev.rs_nifty_pct != null ? `${fmtNum(ev.rs_nifty_pct)}%` : dash} / ${ev.pct_from_52w_high != null ? `${fmtNum(ev.pct_from_52w_high)}%` : dash}`],
        ]
      : [["SYMBOL", selectedSymbol]];
    const cellW = cw / cells.length;
    const fitText = (text, maxW, weight, startPx, minPx, family) => {
      let px = startPx;
      while (px > minPx) {
        ctx.font = `${weight} ${px}px ${family}`;
        if (ctx.measureText(text).width <= maxW) break;
        px -= 0.5;
      }
      ctx.font = `${weight} ${px}px ${family}`;
      return text;
    };
    cells.forEach(([k, v], i) => {
      const cx = pad + i * cellW + 14;
      const maxW = cellW - 22;
      if (i > 0) {
        ctx.strokeStyle = isLight ? "rgba(17,17,17,0.12)" : "rgba(255,255,255,0.10)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pad + i * cellW, metY + 14);
        ctx.lineTo(pad + i * cellW, metY + metricsH - 14);
        ctx.stroke();
      }
      ctx.fillStyle = muted;
      fitText(k, maxW, "700", 11, 9, "'JetBrains Mono', monospace");
      ctx.fillText(k, cx, metY + 26);
      ctx.fillStyle = ink;
      fitText(String(v), maxW, "800", 14.5, 10, "'JetBrains Mono', monospace");
      ctx.fillText(String(v), cx, metY + 52);
    });

    const footY = metY + metricsH + 12;
    ctx.fillStyle = "#ffd84d";
    ctx.fillRect(pad, footY, cw, footH - 8);
    ctx.strokeStyle = "#111111";
    ctx.strokeRect(pad, footY, cw, footH - 8);
    ctx.fillStyle = "#111111";
    const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
    const footText = `TIGHT-COIL NSE SCREENER  \u00b7  t.me/tradematricx  \u00b7  ${disclaimer}`;
    fitText(footText, cw - 32, "800", 12.5, 9.5, "'JetBrains Mono', monospace");
    ctx.fillText(footText, pad + 16, footY + 23);

    const filename = `${selectedSymbol}_${chartTf}_tradematricx_card.png`;
    const triggerDownload = (href, revoke) => {
      const link = document.createElement("a");
      link.download = filename;
      link.href = href;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        link.remove();
        if (revoke) URL.revokeObjectURL(href);
      }, 1500);
    };
    if (typeof c.toBlob === "function") {
      c.toBlob((blob) => {
        if (blob) triggerDownload(URL.createObjectURL(blob), true);
        else triggerDownload(c.toDataURL("image/png"), false);
        if (typeof announce === "function") announce(`Downloaded ${selectedSymbol} share card PNG`);
      }, "image/png");
    } else {
      triggerDownload(c.toDataURL("image/png"), false);
      if (typeof announce === "function") announce(`Downloaded ${selectedSymbol} share card PNG`);
    }
  }

  window.TightCoilShareCard = { exportShareCardPng };
})();
