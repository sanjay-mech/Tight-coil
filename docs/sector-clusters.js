(function (root) {
  "use strict";

  const st = {
    expanded: new Set(),
    showAll: false,
  };

  function app() {
    return root.TightCoilApp || {};
  }

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function renderClustersView(host) {
    if (!host) return;
    const A = app();
    host.innerHTML = `<div class="sec-block"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;

    let data = null;
    try {
      data = await A.fetchSectorJson("clusters");
    } catch (err) {
      host.innerHTML = `
        <div class="inline-error-card">
          <span>Couldn't load High Clusters &mdash; ${esc(err.message || "Network error")}</span>
          <button type="button" class="press btn-sm" id="tcClustersRetry">Retry</button>
        </div>`;
      host.querySelector("#tcClustersRetry")?.addEventListener("click", () => renderClustersView(host));
      return;
    }

    const allRows = Array.isArray(data && data.industries) ? data.industries : [];
    const activeRows = st.showAll
      ? allRows
      : allRows.filter((r) => r.h3m_count > 0 || r.h1m_count > 0);
    const visibleRows = activeRows.length ? activeRows : allRows;

    const staleCl = window.TightCoilAlerts?.countTradingDaysSince ? window.TightCoilAlerts.countTradingDaysSince(data.asof) > 1 : false;
    const basisLabel = window.TightCoilStatusBadge?.formatBreadthBasisTag
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: data.asof || "-", basis: data.basis || "close", state: data.state, isStale: staleCl })
      : `Close-basis · FINAL as of ${data.asof || "-"}`;

    host.innerHTML = `
      <div class="sec-block">
        <div class="sec-head">
          <div>
            <h2>High Clusters</h2>
            <p class="hint">Industries (min ${data.min_stocks || 3} stocks) ranked by the share closing at a 3-month high today, paired with 1-month high breadth. (${esc(basisLabel)}, EOD IST)</p>
          </div>
          <div id="tcClustersExportSlot"></div>
        </div>

        <div class="tc-controls-row">
          <button type="button" class="press pill-btn ${st.showAll ? "active" : ""}" id="tcClToggleAll">
            ${st.showAll ? "Showing all industries" : "Show zero-high industries too"} (${allRows.length})
          </button>
          <span class="hint">Top 5 today: ${(data.top5_industries || []).map((n) => `<strong>${esc(n)}</strong>`).join(", ") || "-"}</span>
        </div>

        ${visibleRows.length
          ? `<div class="tc-cluster-list">
              ${visibleRows.map((r, idx) => {
                const isOpen = st.expanded.has(r.name);
                const w3 = Math.min(100, Math.max(0, Number(r.h3m_pct) || 0));
                const w1 = Math.min(100, Math.max(0, Number(r.h1m_pct) || 0));
                const top5Badge = idx < 5 && r.h3m_count > 0 ? `<span class="tag tag-tight">Top ${idx + 1}</span>` : "";
                const h3PctStr = root.TightCoilFormatters ? root.TightCoilFormatters.fmtPct(r.h3m_pct, 1, { plus: false }) : `${Number(r.h3m_pct || 0).toFixed(1)}%`;
                const h1PctStr = root.TightCoilFormatters ? root.TightCoilFormatters.fmtPct(r.h1m_pct, 1, { plus: false }) : `${Number(r.h1m_pct || 0).toFixed(1)}%`;
                const h3Text = r.h3m_count > 0
                  ? `<strong>${r.h3m_count} of ${r.total}</strong> (${h3PctStr}) at 3M high`
                  : `<span class="muted">none at 3M</span>`;
                const h1Text = `${r.h1m_count} of ${r.total} (${h1PctStr}) at 1M`;
                return `
                  <article class="tc-cluster-card">
                    <div class="tc-cluster-head">
                      <div>
                        <span class="tc-cluster-name">${esc(r.name)}</span>
                        <span class="hint">${esc(r.parent_sector || "")}</span>
                        ${top5Badge}
                      </div>
                      <div class="tc-cluster-actions">
                        <button type="button" class="press btn-sm" data-cl-scan="${esc(r.name)}">Show breakouts in this industry</button>
                        <button type="button" class="press btn-sm" data-cl-exp="${esc(r.name)}" aria-expanded="${isOpen ? "true" : "false"}">
                          ${isOpen ? "Hide tickers" : `Tickers (${(r.h1m_symbols || []).length})`}
                        </button>
                      </div>
                    </div>
                    <div class="tc-cluster-bars">
                      <div class="tc-bar-row">
                        <span class="tc-bar-lbl">3M High</span>
                        <div class="tc-bar-track"><div class="tc-bar-fill tc-bar-3m" style="width:${w3}%"></div></div>
                        <span class="tc-bar-val">${h3Text}</span>
                      </div>
                      <div class="tc-bar-row">
                        <span class="tc-bar-lbl">1M High</span>
                        <div class="tc-bar-track"><div class="tc-bar-fill tc-bar-1m" style="width:${w1}%"></div></div>
                        <span class="tc-bar-val">${h1Text}</span>
                      </div>
                    </div>
                    ${isOpen ? `
                      <div class="tc-cluster-tickers">
                        ${r.h3m_symbols && r.h3m_symbols.length
                          ? `<div class="tc-ticker-group"><span class="label-mono">3M High:</span> ${r.h3m_symbols.map((s) => `<button type="button" class="sd-sym-pill" data-sd-sym="${esc(s)}">${esc(s)}</button>`).join("")}</div>`
                          : ""}
                        ${r.h1m_symbols && r.h1m_symbols.length
                          ? `<div class="tc-ticker-group"><span class="label-mono">1M High:</span> ${r.h1m_symbols.map((s) => `<button type="button" class="sd-sym-pill" data-sd-sym="${esc(s)}">${esc(s)}</button>`).join("")}</div>`
                          : '<span class="hint">No tickers at 1M or 3M closing highs today.</span>'}
                      </div>` : ""}
                  </article>`;
              }).join("")}
            </div>`
          : `<div class="empty-box">No industries have 1M or 3M high clusters today.</div>`}
      </div>
    `;

    const expSlot = host.querySelector("#tcClustersExportSlot");
    if (expSlot && root.TightCoilExports) {
      expSlot.innerHTML = root.TightCoilExports.renderToolbarHtml("clusters");
      root.TightCoilExports.bindToolbar(expSlot, () => {
        const syms = [];
        const tvGroups = [];
        visibleRows.forEach((r) => {
          const groupSyms = r.h3m_symbols && r.h3m_symbols.length ? r.h3m_symbols : r.h1m_symbols || [];
          if (groupSyms.length) {
            tvGroups.push({ industry: r.name, symbols: groupSyms });
            groupSyms.forEach((s) => syms.push(s));
          }
        });
        return {
          symbols: syms,
          tvGroups,
          baseName: "tightcoil-high-clusters",
          cols: ["name", "parent_sector", "total", "h3m_count", "h3m_pct", "h1m_count", "h1m_pct", "h3m_symbols", "h1m_symbols"],
          rows: visibleRows,
        };
      });
    }

    host.querySelector("#tcClToggleAll")?.addEventListener("click", () => {
      st.showAll = !st.showAll;
      renderClustersView(host);
    });
    host.querySelectorAll("[data-cl-exp]").forEach((b) => {
      b.addEventListener("click", () => {
        const name = b.getAttribute("data-cl-exp");
        if (st.expanded.has(name)) st.expanded.delete(name);
        else st.expanded.add(name);
        renderClustersView(host);
      });
    });
    host.querySelectorAll("[data-cl-scan]").forEach((b) => {
      b.addEventListener("click", () => {
        const ind = b.getAttribute("data-cl-scan");
        if (ind && A.jumpToScannerIndustry) A.jumpToScannerIndustry(ind);
      });
    });
    host.querySelectorAll("[data-sd-sym]").forEach((b) => {
      b.addEventListener("click", () => {
        const sym = b.getAttribute("data-sd-sym");
        if (sym && A.selectSymbol) A.selectSymbol(sym);
      });
    });
  }

  root.TightCoilClusters = {
    renderClustersView,
  };
})(window);
