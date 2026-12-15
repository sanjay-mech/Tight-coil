(function () {
  "use strict";

  const PALETTE = [
    "#b8f34a",
    "#38bdf8",
    "#ffd84d",
    "#ff6b5e",
    "#c084fc",
    "#2dd4bf",
    "#fb923c",
    "#f472b6",
    "#60a5fa",
    "#34d399",
    "#facc15",
    "#f87171",
    "#a78bfa",
    "#4ade80",
  ];

  const PALETTE_LIGHT = [
    "#15803d",
    "#0369a1",
    "#b45309",
    "#b91c1c",
    "#7e22ce",
    "#0f766e",
    "#c2410c",
    "#be185d",
    "#1d4ed8",
    "#047857",
    "#a16207",
    "#dc2626",
    "#6d28d9",
    "#166534",
  ];

  function getColors() {
    const isLight = (window.TightCoilApp?.getTheme?.() || document.documentElement.getAttribute("data-theme")) === "light";
    if (isLight) {
      return {
        bg: "#ffffff",
        surface: "#f6f3ec",
        grid: "rgba(17, 17, 17, 0.08)",
        axis: "rgba(17, 17, 17, 0.35)",
        text: "#111111",
        muted: "#5f5b52",
        quadLeading: "rgba(21, 128, 61, 0.07)",
        quadImproving: "rgba(3, 105, 161, 0.07)",
        quadWeakening: "rgba(180, 83, 9, 0.07)",
        quadLagging: "rgba(185, 28, 28, 0.06)",
        series: PALETTE_LIGHT,
      };
    }
    return {
      bg: "#171716",
      surface: "#1f1e1b",
      grid: "rgba(244, 240, 232, 0.08)",
      axis: "rgba(244, 240, 232, 0.35)",
      text: "#f2efe6",
      muted: "#9a968a",
      quadLeading: "rgba(184, 243, 74, 0.07)",
      quadImproving: "rgba(56, 189, 248, 0.07)",
      quadWeakening: "rgba(255, 216, 77, 0.07)",
      quadLagging: "rgba(255, 107, 94, 0.07)",
      series: PALETTE,
    };
  }

  function classifyQuadrant(x, y) {
    if (x >= 100 && y >= 100) return { name: "Leading", cls: "bg-mint" };
    if (x < 100 && y >= 100) return { name: "Improving", cls: "bg-cyan" };
    if (x >= 100 && y < 100) return { name: "Weakening", cls: "bg-yellow" };
    return { name: "Lagging", cls: "bg-coral" };
  }

  function mountRRG(hostEl, data, opts) {
    if (!hostEl) return null;
    const esc = window.TightCoilApp ? window.TightCoilApp.esc : (v) => String(v ?? "");
    const onSelectSector = opts && opts.onSelectSector;

    const state = {
      mode: (opts && opts.initialMode === "daily") ? "daily" : "weekly",
      scope: "sectors", // sectors (all broad) | industries (all industries)
      hoveredName: null,
      hiddenSet: new Set(),
      hitPoints: [],
      ro: null,
    };

    const hasIndustries = Boolean(data && (data.industries_weekly || data.industries_daily));

    hostEl.innerHTML = `
      <div class="sec-head sd-rrg-head">
        <div>
          <div class="eyebrow">SECTOR ROTATION</div>
          <h2 class="sec-title">Relative Rotation Graph (RRG)</h2>
          <p class="hint" id="sdRrgScopeHint">Using <strong>All Broad Sectors</strong> (from <code>sector_map.json</code>) vs <strong>${esc(data.benchmark || "Tracked Market (Eq-Wt)")}</strong> &middot; Switch to All Industries for fine groups. Click any item to inspect swing setups.</p>
        </div>
        <div class="sd-rrg-ctrls">
          ${hasIndustries ? `
            <div class="seg-group" id="sdRrgScopeTabs" role="group" aria-label="RRG scope">
              <button type="button" class="press seg-btn active" data-rrg-scope="sectors">All Sectors</button>
              <button type="button" class="press seg-btn" data-rrg-scope="industries">All Industries</button>
            </div>` : ""}
          <div class="seg-group" id="sdRrgModeTabs" role="group" aria-label="RRG timeframe">
            <button type="button" class="press seg-btn${state.mode === "weekly" ? " active" : ""}" data-rrg-mode="weekly">Weekly</button>
            <button type="button" class="press seg-btn${state.mode === "daily" ? " active" : ""}" data-rrg-mode="daily">Daily</button>
          </div>
          <button type="button" class="press btn-sm" id="sdRrgToggleAllBtn">Hide all</button>
        </div>
      </div>

      <div class="sd-rrg-layout">
        <div class="card-frame sd-rrg-canvas-card">
          <div class="sd-rrg-canvas-wrap">
            <canvas id="sdRrgCanvas" aria-label="Relative Rotation Graph canvas"></canvas>
            <div id="sdRrgTooltip" class="sd-rrg-tooltip hidden" role="status"></div>
          </div>
          <div class="sd-rrg-legend" id="sdRrgLegend"></div>
        </div>

        <div class="card-frame sd-rrg-side">
          <div class="sd-sub-head">
            <strong>Quadrant Snapshot</strong>
            <span class="pill pill-muted" id="sdRrgDateStamp"></span>
          </div>
          <div class="table-scroll">
            <table class="data-table sd-rrg-table" id="sdRrgTable"></table>
          </div>
        </div>
      </div>
    `;

    const canvas = hostEl.querySelector("#sdRrgCanvas");
    const tooltip = hostEl.querySelector("#sdRrgTooltip");
    const legendEl = hostEl.querySelector("#sdRrgLegend");
    const tableEl = hostEl.querySelector("#sdRrgTable");
    const dateStamp = hostEl.querySelector("#sdRrgDateStamp");

    function getActiveBlock() {
      const key = state.scope === "industries" ? `industries_${state.mode}` : state.mode;
      return (data && data[key]) || (data && data[state.mode]) || (data && data.weekly) || { dates: [], sectors: {} };
    }

    function normalizePts(rawPts) {
      if (!Array.isArray(rawPts)) return [];
      const out = [];
      for (const p of rawPts) {
        if (!p) continue;
        const x = Array.isArray(p) ? Number(p[0]) : Number(p.x);
        const y = Array.isArray(p) ? Number(p[1]) : Number(p.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          out.push({ x, y });
        }
      }
      return out;
    }

    function computeBounds(block) {
      let minX = 96;
      let maxX = 104;
      let minY = 96;
      let maxY = 104;
      const entries = Object.entries(block.sectors || {});
      for (const [name, rawPts] of entries) {
        if (state.hiddenSet.has(name)) continue;
        for (const p of normalizePts(rawPts)) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
      const spanX = Math.max(4, maxX - 100, 100 - minX) * 1.18;
      const spanY = Math.max(4, maxY - 100, 100 - minY) * 1.18;
      return {
        minX: 100 - spanX,
        maxX: 100 + spanX,
        minY: 100 - spanY,
        maxY: 100 + spanY,
      };
    }

    function draw() {
      if (!canvas) return;
      const wrap = canvas.parentElement;
      const cssW = Math.max(280, Math.floor((wrap && wrap.clientWidth) || 640));
      const cssH = cssW < 520 ? 340 : 440;
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const pal = getColors();
      const block = getActiveBlock();
      const dates = block.dates || [];
      if (dateStamp) {
        const basisTxt = window.TightCoilStatusBadge?.formatBreadthBasisTag
          ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: data.asof || "-", basis: data.basis || "close", state: data.state })
          : `Close-basis · FINAL as of ${data.asof || "-"}`;
        dateStamp.textContent = dates.length ? `${dates[0]} -> ${dates[dates.length - 1]} (${basisTxt})` : basisTxt;
      }

      const pad = { l: 42, r: 18, t: 22, b: 34 };
      const plotW = cssW - pad.l - pad.r;
      const plotH = cssH - pad.t - pad.b;
      const bounds = computeBounds(block);
      const toPxX = (x) => pad.l + ((x - bounds.minX) / (bounds.maxX - bounds.minX)) * plotW;
      const toPxY = (y) => pad.t + ((bounds.maxY - y) / (bounds.maxY - bounds.minY)) * plotH;

      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, cssW, cssH);

      const cx = toPxX(100);
      const cy = toPxY(100);

      // Quadrant background fills
      ctx.fillStyle = pal.quadImproving;
      ctx.fillRect(pad.l, pad.t, cx - pad.l, cy - pad.t);
      ctx.fillStyle = pal.quadLeading;
      ctx.fillRect(cx, pad.t, pad.l + plotW - cx, cy - pad.t);
      ctx.fillStyle = pal.quadLagging;
      ctx.fillRect(pad.l, cy, cx - pad.l, pad.t + plotH - cy);
      ctx.fillStyle = pal.quadWeakening;
      ctx.fillRect(cx, cy, pad.l + plotW - cx, pad.t + plotH - cy);

      // Subtle grid lines
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i += 1) {
        const gx = pad.l + (plotW * i) / 4;
        const gy = pad.t + (plotH * i) / 4;
        ctx.beginPath(); ctx.moveTo(gx, pad.t); ctx.lineTo(gx, pad.t + plotH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(pad.l + plotW, gy); ctx.stroke();
      }

      // Main 100/100 crosshair
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(cx, pad.t); ctx.lineTo(cx, pad.t + plotH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad.l, cy); ctx.lineTo(pad.l + plotW, cy); ctx.stroke();
      ctx.setLineDash([]);

      // Quadrant corner labels
      ctx.font = "700 11px 'JetBrains Mono', monospace";
      ctx.fillStyle = pal.muted;
      ctx.textAlign = "left";
      ctx.fillText("IMPROVING", pad.l + 8, pad.t + 16);
      ctx.fillText("LAGGING", pad.l + 8, pad.t + plotH - 8);
      ctx.textAlign = "right";
      ctx.fillText("LEADING", pad.l + plotW - 8, pad.t + 16);
      ctx.fillText("WEAKENING", pad.l + plotW - 8, pad.t + plotH - 8);

      // Axis labels
      ctx.font = "600 10px 'JetBrains Mono', monospace";
      ctx.textAlign = "center";
      ctx.fillText("JdK RS-Ratio (100)", pad.l + plotW / 2, cssH - 10);
      ctx.save();
      ctx.translate(14, pad.t + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText("JdK RS-Momentum (100)", 0, 0);
      ctx.restore();

      const names = Object.keys(block.sectors || {});
      state.hitPoints = [];

      names.forEach((name, idx) => {
        if (state.hiddenSet.has(name)) return;
        const pts = normalizePts(block.sectors[name]);
        if (!pts.length) return;
        const col = pal.series[idx % pal.series.length];
        const isHot = !state.hoveredName || state.hoveredName === name;
        ctx.save();
        ctx.globalAlpha = isHot ? 1 : 0.25;

        // Tail path
        if (pts.length > 1) {
          ctx.strokeStyle = col;
          ctx.lineWidth = state.hoveredName === name ? 3 : 2;
          ctx.beginPath();
          pts.forEach((p, i) => {
            const px = toPxX(Number(p.x));
            const py = toPxY(Number(p.y));
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();

          // Intermediate tail dots
          for (let i = 0; i < pts.length - 1; i += 1) {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(toPxX(Number(pts[i].x)), toPxY(Number(pts[i].y)), 2.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Head point
        const head = pts[pts.length - 1];
        const hx = toPxX(Number(head.x));
        const hy = toPxY(Number(head.y));
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(hx, hy, state.hoveredName === name ? 7 : 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = pal.bg;
        ctx.stroke();

        // Short sector label next to head
        const shortName = name.replace(/^Nifty\s+/i, "");
        ctx.font = "700 11px 'Plus Jakarta Sans', sans-serif";
        ctx.fillStyle = pal.text;
        ctx.textAlign = hx > pad.l + plotW * 0.72 ? "right" : "left";
        const lx = hx > pad.l + plotW * 0.72 ? hx - 9 : hx + 9;
        ctx.fillText(shortName, lx, hy + 4);
        ctx.restore();

        state.hitPoints.push({ name, x: hx, y: hy, latest: head, first: pts[0], color: col });
      });
    }

    function renderLegendAndTable() {
      const pal = getColors();
      const block = getActiveBlock();
      const names = Object.keys(block.sectors || {});
      if (legendEl) {
        legendEl.innerHTML = names.map((name, idx) => {
          const col = pal.series[idx % pal.series.length];
          const hidden = state.hiddenSet.has(name);
          const shortName = name.replace(/^Nifty\s+/i, "");
          return `<button type="button" class="press sd-rrg-pill${hidden ? " muted" : ""}" data-rrg-toggle="${esc(name)}" title="Toggle ${esc(name)}"><span class="sd-rrg-dot" style="background:${esc(col)}"></span>${esc(shortName)}</button>`;
        }).join("");
        legendEl.querySelectorAll("[data-rrg-toggle]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const nm = btn.getAttribute("data-rrg-toggle");
            if (state.hiddenSet.has(nm)) state.hiddenSet.delete(nm);
            else state.hiddenSet.add(nm);
            renderLegendAndTable();
            draw();
          });
          btn.addEventListener("mouseenter", () => { state.hoveredName = btn.getAttribute("data-rrg-toggle"); draw(); });
          btn.addEventListener("mouseleave", () => { state.hoveredName = null; draw(); });
        });
      }

      if (tableEl) {
        const rows = names.map((name, idx) => {
          const pts = normalizePts(block.sectors[name]);
          const head = pts[pts.length - 1] || { x: 100, y: 100 };
          const prev = pts.length >= 2 ? pts[pts.length - 2] : head;
          const q = classifyQuadrant(head.x, head.y);
          const dx = head.x - prev.x;
          const dy = head.y - prev.y;
          return { name, idx, col: pal.series[idx % pal.series.length], head, dx, dy, q };
        });
        tableEl.innerHTML = `
          <thead><tr><th>Sector</th><th>Quadrant</th><th>RS-Ratio</th><th>RS-Mom</th><th>Action</th></tr></thead>
          <tbody>
            ${rows.map((r) => `
              <tr data-rrg-row="${esc(r.name)}" tabindex="0">
                <td><span class="sd-rrg-dot" style="background:${esc(r.col)}"></span> <strong>${esc(r.name)}</strong></td>
                <td><span class="idx-chip ${r.q.cls}">${esc(r.q.name)}</span></td>
                <td class="num">${window.TightCoilFormatters ? window.TightCoilFormatters.fmtNum(r.head.x, 2) : Number(r.head.x).toFixed(2)} <span class="${r.dx >= 0 ? "pos" : "neg"}">(${r.dx >= 0 ? "+" : ""}${window.TightCoilFormatters ? window.TightCoilFormatters.fmtNum(r.dx, 2) : r.dx.toFixed(2)})</span></td>
                <td class="num">${window.TightCoilFormatters ? window.TightCoilFormatters.fmtNum(r.head.y, 2) : Number(r.head.y).toFixed(2)} <span class="${r.dy >= 0 ? "pos" : "neg"}">(${r.dy >= 0 ? "+" : ""}${window.TightCoilFormatters ? window.TightCoilFormatters.fmtNum(r.dy, 2) : r.dy.toFixed(2)})</span></td>
                <td><button type="button" class="press btn-sm" data-rrg-jump="${esc(r.name)}">Setups &rarr;</button></td>
              </tr>`).join("")}
          </tbody>`;
        tableEl.querySelectorAll("tbody tr[data-rrg-row]").forEach((tr) => {
          const nm = tr.getAttribute("data-rrg-row");
          tr.addEventListener("mouseenter", () => { state.hoveredName = nm; draw(); });
          tr.addEventListener("mouseleave", () => { state.hoveredName = null; draw(); });
          tr.addEventListener("click", () => {
            if (typeof onSelectSector === "function") onSelectSector(nm);
          });
        });
        tableEl.querySelectorAll("[data-rrg-jump]").forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (typeof onSelectSector === "function") onSelectSector(btn.getAttribute("data-rrg-jump"));
          });
        });
      }
    }

    function handlePointerMove(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      let best = null;
      let bestDist = 26;
      for (const hp of state.hitPoints) {
        const d = Math.hypot(px - hp.x, py - hp.y);
        if (d < bestDist) { bestDist = d; best = hp; }
      }
      if (best !== null && state.hoveredName !== best.name) {
        state.hoveredName = best.name;
        draw();
      } else if (best === null && state.hoveredName !== null) {
        state.hoveredName = null;
        draw();
      }
      if (best && tooltip) {
        const q = classifyQuadrant(Number(best.latest.x), Number(best.latest.y));
        tooltip.classList.remove("hidden");
        tooltip.innerHTML = `<strong>${esc(best.name)}</strong> (${esc(q.name)})<br/>RS-Ratio: ${Number(best.latest.x).toFixed(2)} &middot; RS-Mom: ${Number(best.latest.y).toFixed(2)}<div class="hint">Click to filter Swing Setups</div>`;
        tooltip.style.left = `${Math.min(rect.width - 190, Math.max(8, best.x + 12))}px`;
        tooltip.style.top = `${Math.max(8, best.y - 44)}px`;
        canvas.style.cursor = "pointer";
      } else if (tooltip) {
        tooltip.classList.add("hidden");
        canvas.style.cursor = "default";
      }
    }

    canvas?.addEventListener("mousemove", (e) => handlePointerMove(e.clientX, e.clientY));
    canvas?.addEventListener("mouseleave", () => {
      state.hoveredName = null;
      tooltip?.classList.add("hidden");
      draw();
    });
    canvas?.addEventListener("click", (e) => {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      let best = null;
      let bestDist = 28;
      for (const hp of state.hitPoints) {
        const d = Math.hypot(px - hp.x, py - hp.y);
        if (d < bestDist) { bestDist = d; best = hp; }
      }
      if (best && typeof onSelectSector === "function") {
        onSelectSector(best.name);
      }
    });

    hostEl.querySelectorAll("#sdRrgModeTabs [data-rrg-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.getAttribute("data-rrg-mode") === "daily" ? "daily" : "weekly";
        hostEl.querySelectorAll("#sdRrgModeTabs [data-rrg-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        state.hoveredName = null;
        renderLegendAndTable();
        draw();
      });
    });

    hostEl.querySelectorAll("#sdRrgScopeTabs [data-rrg-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.scope = btn.getAttribute("data-rrg-scope") === "industries" ? "industries" : "sectors";
        state.hiddenSet.clear();
        state.hoveredName = null;
        hostEl.querySelectorAll("#sdRrgScopeTabs [data-rrg-scope]").forEach((b) => b.classList.toggle("active", b === btn));
        const togBtn = hostEl.querySelector("#sdRrgToggleAllBtn");
        if (togBtn) togBtn.textContent = "Hide all";
        renderLegendAndTable();
        draw();
      });
    });

    hostEl.querySelector("#sdRrgToggleAllBtn")?.addEventListener("click", (e) => {
      const names = Object.keys((getActiveBlock() && getActiveBlock().sectors) || {});
      if (state.hiddenSet.size >= names.length) {
        state.hiddenSet.clear();
        e.currentTarget.textContent = "Hide all";
      } else {
        names.forEach((n) => state.hiddenSet.add(n));
        e.currentTarget.textContent = "Show all";
      }
      renderLegendAndTable();
      draw();
    });

    if (typeof ResizeObserver === "function" && canvas && canvas.parentElement) {
      let rafId = 0;
      state.ro = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => draw());
      });
      state.ro.observe(canvas.parentElement);
    }

    renderLegendAndTable();
    draw();

    return {
      redraw: draw,
      destroy: () => { if (state.ro) state.ro.disconnect(); },
    };
  }

  window.TightCoilRRG = { mountRRG };
})();
