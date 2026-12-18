(function (root) {
  "use strict";

  const st = {
    group: "industries", // industries | sub_industries | indices
    dir: "leading", // leading | lagging
    flagFilter: "all", // all | green4 | red4
    minStocks: 3,
    sortKey: "ret_1d_pct",
    sortAsc: false,
    mode: "table", // table | heatmap
    heatPeriod: "1d", // 1d | 1w | 1m | 3m
    drawerIndustry: null,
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

  function fmtPct(v) {
    if (root.TightCoilFormatters) return root.TightCoilFormatters.fmtPct(v, 2);
    if (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) return "\u2014";
    const n = Number(v);
    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  }

  function fmtNum(v, d = 2) {
    if (root.TightCoilFormatters) return root.TightCoilFormatters.fmtNum(v, d);
    if (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) return "\u2014";
    return Number(v).toFixed(d);
  }

  function retToneClass(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "muted";
    const n = Number(v);
    if (n > 0) return n >= 5 ? "pos sd-ret-strong" : "pos";
    if (n < 0) return n <= -5 ? "neg sd-ret-strong" : "neg";
    return "muted";
  }

  function getGroupRows(leadersData) {
    const groups = (leadersData && leadersData.groups) || {};
    const raw = Array.isArray(groups[st.group]) ? groups[st.group] : [];
    const minN = Number(st.minStocks) || 1;
    let rows = raw.filter((r) => {
      if (st.group !== "indices" && Number(r.count || 0) < minN) return false;
      if (st.flagFilter === "green4" && !r.all_green) return false;
      if (st.flagFilter === "red4" && !r.all_red) return false;
      return true;
    });

    const key = st.sortKey;
    const asc = st.sortAsc;
    rows = rows.slice().sort((a, b) => {
      if (key === "name") {
        const cmp = String(a.name || "").localeCompare(String(b.name || ""));
        return asc ? cmp : -cmp;
      }
      if (key === "up_ratio") {
        const ra = a.count ? a.up_count / a.count : -1;
        const rb = b.count ? b.up_count / b.count : -1;
        return asc ? ra - rb : rb - ra;
      }
      const va = a[key] === null || a[key] === undefined ? (asc ? 1e9 : -1e9) : Number(a[key]);
      const vb = b[key] === null || b[key] === undefined ? (asc ? 1e9 : -1e9) : Number(b[key]);
      if (va !== vb) return asc ? va - vb : vb - va;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
    return rows;
  }

  function buildTreemapRects(items, x, y, w, h) {
    if (!items.length || w <= 0 || h <= 0) return [];
    const totalVal = items.reduce((s, it) => s + Math.max(1, it.weight), 0);
    if (totalVal <= 0) return [];

    // Binary split squarified approximation for clean non-overlapping SVG tiles
    function split(list, rx, ry, rw, rh) {
      if (!list.length) return [];
      if (list.length === 1) {
        return [{ ...list[0], x: rx, y: ry, w: rw, h: rh }];
      }
      const sum = list.reduce((s, it) => s + it.weight, 0);
      let acc = 0;
      let idx = 0;
      const half = sum / 2;
      while (idx < list.length - 1 && acc + list[idx].weight < half) {
        acc += list[idx].weight;
        idx += 1;
      }
      const left = list.slice(0, idx + 1);
      const right = list.slice(idx + 1);
      const leftSum = left.reduce((s, it) => s + it.weight, 0);
      const ratio = sum > 0 ? leftSum / sum : 0.5;
      if (rw >= rh) {
        const lw = rw * ratio;
        return [...split(left, rx, ry, lw, rh), ...split(right, rx + lw, ry, rw - lw, rh)];
      }
      const lh = rh * ratio;
      return [...split(left, rx, ry, rw, lh), ...split(right, rx, ry + lh, rw, rh - lh)];
    }

    const weighted = items
      .map((it) => ({ ...it, weight: Math.max(1, Number(it.count) || 1) }))
      .sort((a, b) => b.weight - a.weight);
    return split(weighted, x, y, w, h);
  }

  function heatTileColor(ret) {
    if (ret === null || ret === undefined || Number.isNaN(Number(ret))) return "var(--surface-2)";
    const n = Number(ret);
    if (n >= 5) return "rgba(16, 185, 129, 0.85)";
    if (n >= 1.5) return "rgba(16, 185, 129, 0.55)";
    if (n > 0) return "rgba(16, 185, 129, 0.28)";
    if (n <= -5) return "rgba(239, 68, 68, 0.85)";
    if (n <= -1.5) return "rgba(239, 68, 68, 0.55)";
    if (n < 0) return "rgba(239, 68, 68, 0.28)";
    return "var(--surface-2)";
  }

  function renderTreemapSvg(rows) {
    const periodKey = `ret_${st.heatPeriod}_pct`;
    const tiles = buildTreemapRects(rows, 0, 0, 960, 440);
    if (!tiles.length) {
      return '<div class="empty-box">No groups match the current filters for heat map display.</div>';
    }
    return `
      <div class="tc-treemap-wrap">
        <div class="tc-treemap-bar">
          <span class="hint">Tile size = tracked stock count &middot; Colour = ${esc(st.heatPeriod.toUpperCase())} equal-weight return</span>
          <div class="seg-group" role="group" aria-label="Heat map return period">
            ${["1d", "1w", "1m", "3m"].map((p) => `
              <button type="button" class="press seg-btn ${st.heatPeriod === p ? "active" : ""}" data-heat-p="${p}">${p.toUpperCase()}</button>
            `).join("")}
          </div>
        </div>
        <svg viewBox="0 0 960 440" class="tc-treemap-svg" role="img" aria-label="Sector Leaders heat map">
          ${tiles.map((t) => {
            const ret = t[periodKey];
            const fill = heatTileColor(ret);
            const showLabel = t.w > 78 && t.h > 36;
            const showSub = t.w > 96 && t.h > 54;
            return `
              <g class="tc-tm-tile" data-leader-open="${esc(t.name)}" tabindex="0" role="button" aria-label="${esc(t.name)} (${t.count} stocks, ${fmtPct(ret)})">
                <rect x="${t.x.toFixed(1)}" y="${t.y.toFixed(1)}" width="${Math.max(1, t.w - 2).toFixed(1)}" height="${Math.max(1, t.h - 2).toFixed(1)}" rx="5" fill="${fill}" stroke="var(--edge)" stroke-width="1.2" />
                ${showLabel ? `<text x="${(t.x + 8).toFixed(1)}" y="${(t.y + 18).toFixed(1)}" class="tc-tm-name">${esc(t.name.slice(0, Math.max(6, Math.floor((t.w - 14) / 7))))}</text>` : ""}
                ${showSub ? `<text x="${(t.x + 8).toFixed(1)}" y="${(t.y + 34).toFixed(1)}" class="tc-tm-val">${fmtPct(ret)} (${t.count})</text>` : ""}
                <title>${esc(t.name)}: ${fmtPct(ret)} | Up ${t.up_count}/${t.count}</title>
              </g>`;
          }).join("")}
        </svg>
      </div>`;
  }

  function renderDrawerHtml(row, rsStocks) {
    if (!row) return "";
    const stocks = (row.stocks || []).map((sym) => {
      const info = (rsStocks && rsStocks[sym]) || {};
      return {
        sym,
        close: info.close ?? null,
        chg: info.chg_pct ?? null,
        rs: info.rs ?? null,
        from52: info.from_52w_pct ?? null,
      };
    }).sort((a, b) => (Number(b.rs ?? -1) - Number(a.rs ?? -1)) || a.sym.localeCompare(b.sym));

    return `
      <div class="sec-block tc-subdrawer" id="tcLeaderDrawer">
        <div class="sec-head">
          <div>
            <h3>${esc(row.name)} <span class="hint">(${row.count} stocks &middot; Up ${row.up_count}/${row.count})</span></h3>
            <p class="hint">1D ${fmtPct(row.ret_1d_pct)} &middot; 1W ${fmtPct(row.ret_1w_pct)} &middot; 1M ${fmtPct(row.ret_1m_pct)} &middot; 3M ${fmtPct(row.ret_3m_pct)}</p>
          </div>
          <div class="tc-subdrawer-actions">
            ${st.group === "industries" && row.name !== "Unclassified"
              ? `<button type="button" class="press btn-sm" id="tcLeaderScanFilter" data-ind="${esc(row.name)}">Show breakouts in this industry</button>`
              : ""}
            <button type="button" class="press btn-sm" id="tcLeaderDrawerClose">Close &times;</button>
          </div>
        </div>
        <div class="table-scroll" style="max-height:340px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th class="num">Close</th>
                <th class="num">1D%</th>
                <th class="num">RS</th>
                <th class="num">52W High%</th>
              </tr>
            </thead>
            <tbody>
              ${stocks.map((s) => `
                <tr class="clickable-row" tabindex="0" data-sd-sym="${esc(s.sym)}">
                  <td><strong>${esc(s.sym)}</strong></td>
                  <td class="num">${fmtNum(s.close, 2)}</td>
                  <td class="num ${retToneClass(s.chg)}">${fmtPct(s.chg)}</td>
                  <td class="num">${fmtNum(s.rs, 0)}</td>
                  <td class="num">${root.TightCoilFormatters ? root.TightCoilFormatters.fmtPct(s.from52, 1, { plus: false }) : (s.from52 !== null && Number.isFinite(Number(s.from52)) ? `${Number(s.from52).toFixed(1)}%` : "\u2014")}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  async function renderLeadersView(host) {
    if (!host) return;
    const A = app();
    host.innerHTML = `<div class="sec-block"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;

    let leadersData = null;
    let rsData = null;
    let oiSummary = null;
    let ownerOi = false;
    try { ownerOi = localStorage.getItem("tightcoil-owner-oi") === "1"; } catch (e) {}
    const oiEnabled = ownerOi || window.TIGHTCOIL_CONFIG?.PUBLIC_OI_ENABLED === true;
    try {
      [leadersData, rsData, oiSummary] = await Promise.all([
        A.fetchSectorJson("leaders"),
        A.fetchSectorJson("rs").catch(() => ({ stocks: {} })),
        oiEnabled ? fetch("data/oi/summary.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null),
      ]);
    } catch (err) {
      host.innerHTML = `
        <div class="inline-error-card">
          <span>Couldn't load Sector Leaders &mdash; ${esc(err.message || "Network error")}</span>
          <button type="button" class="press btn-sm" id="tcLeadersRetry">Retry</button>
        </div>`;
      host.querySelector("#tcLeadersRetry")?.addEventListener("click", () => renderLeadersView(host));
      return;
    }

    const rows = getGroupRows(leadersData);
    const rsStocks = (rsData && rsData.stocks) || {};
    const oiBySym = new Map();
    if (oiSummary && Array.isArray(oiSummary.rows)) {
      oiSummary.rows.forEach((o) => {
        if (o && o.symbol) oiBySym.set(String(o.symbol).toUpperCase(), o.buildup_code || "no_signal");
      });
    }
    const oiBreadthForRow = (r) => {
      if (!oiBySym.size) return "";
      const syms = Array.isArray(r.stocks) ? r.stocks : [];
      let lb = 0, sb = 0, sc = 0, lu = 0;
      for (const s of syms) {
        const sym = typeof s === "string" ? s : (s && s.symbol);
        const code = sym ? oiBySym.get(String(sym).toUpperCase()) : "";
        if (code === "long_buildup") lb++;
        else if (code === "short_buildup") sb++;
        else if (code === "short_covering") sc++;
        else if (code === "long_unwinding") lu++;
      }
      if (!(lb + sb + sc + lu)) return '<span class="muted-dash">&mdash;</span>';
      const parts = [];
      if (lb) parts.push(`<span class="pos" title="Long Buildup">${lb}LB</span>`);
      if (sc) parts.push(`<span style="color:#0284c7" title="Short Covering">${sc}SC</span>`);
      if (sb) parts.push(`<span class="neg" title="Short Buildup">${sb}SB</span>`);
      if (lu) parts.push(`<span class="hint" title="Long Unwinding">${lu}LU</span>`);
      return parts.join(" ");
    };
    const drawerRow = st.drawerIndustry ? rows.find((r) => r.name === st.drawerIndustry) || null : null;
    const sortArrow = (k) => (st.sortKey === k ? (st.sortAsc ? " &#9650;" : " &#9660;") : "");
    const ariaSort = (k) => (st.sortKey === k ? (st.sortAsc ? "ascending" : "descending") : "none");

    const staleLd = window.TightCoilAlerts?.countTradingDaysSince ? window.TightCoilAlerts.countTradingDaysSince(leadersData.asof) > 1 : false;
    const basisLabel = window.TightCoilStatusBadge?.formatBreadthBasisTag
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: leadersData.asof || "-", basis: leadersData.basis || "close", state: leadersData.state, isStale: staleLd })
      : `Close-basis · FINAL as of ${leadersData.asof || "-"}`;

    host.innerHTML = `
      <div class="sec-block">
        <div class="sec-head">
          <div>
            <h2>Sector Leaders</h2>
            <p class="hint">Each row averages daily, weekly, monthly, and 3-month returns equally across its tracked stocks; &ldquo;Up N of M&rdquo; shows how many finished positive today. (${esc(basisLabel)}, ${leadersData.tracked_count || 0} tracked, EOD IST)</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="press btn-sm" id="leadersXSnapshotBtn" style="background:var(--ink);color:var(--paper);">X / Twitter Snapshot</button>
            <div id="tcLeadersExportSlot"></div>
          </div>
        </div>

        <div class="tc-controls-row">
          <div class="seg-group" role="group" aria-label="Leader grouping">
            <button type="button" class="press seg-btn ${st.group === "industries" ? "active" : ""}" data-ld-grp="industries">Industries</button>
            <button type="button" class="press seg-btn ${st.group === "sub_industries" ? "active" : ""}" data-ld-grp="sub_industries">Sub-industries</button>
            <button type="button" class="press seg-btn ${st.group === "indices" ? "active" : ""}" data-ld-grp="indices">Sector indices</button>
          </div>

          <div class="seg-group" role="group" aria-label="Sort direction">
            <button type="button" class="press seg-btn ${st.dir === "leading" ? "active" : ""}" data-ld-dir="leading">Leading</button>
            <button type="button" class="press seg-btn ${st.dir === "lagging" ? "active" : ""}" data-ld-dir="lagging">Lagging</button>
          </div>

          <div class="seg-group" role="group" aria-label="Period alignment filter">
            <button type="button" class="press seg-btn ${st.flagFilter === "all" ? "active" : ""}" data-ld-flt="all">All</button>
            <button type="button" class="press seg-btn ${st.flagFilter === "green4" ? "active" : ""}" data-ld-flt="green4">Green in all 4</button>
            <button type="button" class="press seg-btn ${st.flagFilter === "red4" ? "active" : ""}" data-ld-flt="red4">Red in all 4</button>
          </div>

          <label class="tc-inline-select">
            <span>Min stocks</span>
            <select id="tcLdMinStocks">
              ${[1, 3, 5, 10, 20].map((n) => `<option value="${n}" ${Number(st.minStocks) === n ? "selected" : ""}>${n}+</option>`).join("")}
            </select>
          </label>

          <div class="seg-group" role="group" aria-label="Display mode">
            <button type="button" class="press seg-btn ${st.mode === "table" ? "active" : ""}" data-ld-mode="table">Table</button>
            <button type="button" class="press seg-btn ${st.mode === "heatmap" ? "active" : ""}" data-ld-mode="heatmap">Heat map</button>
          </div>
        </div>

        ${st.group === "sub_industries" && !rows.length
          ? `<div class="empty-box">Sub-industry classification is not included in the current <code>sector_map.json</code>. Switch to <strong>Industries</strong> or <strong>Sector indices</strong>.</div>`
          : st.mode === "heatmap"
          ? renderTreemapSvg(rows)
          : rows.length
          ? `<div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th class="sortable" tabindex="0" data-ld-sort="name" aria-sort="${ariaSort("name")}">Name${sortArrow("name")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="rs_avg" aria-sort="${ariaSort("rs_avg")}">RS${sortArrow("rs_avg")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="up_ratio" aria-sort="${ariaSort("up_ratio")}">Up N of M${sortArrow("up_ratio")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="ret_1d_pct" aria-sort="${ariaSort("ret_1d_pct")}">1D${sortArrow("ret_1d_pct")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="ret_1w_pct" aria-sort="${ariaSort("ret_1w_pct")}">1W${sortArrow("ret_1w_pct")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="ret_1m_pct" aria-sort="${ariaSort("ret_1m_pct")}">1M${sortArrow("ret_1m_pct")}</th>
                    <th class="num sortable" tabindex="0" data-ld-sort="ret_3m_pct" aria-sort="${ariaSort("ret_3m_pct")}">3M${sortArrow("ret_3m_pct")}</th>
                    ${oiBySym.size ? `<th class="num" title="F&amp;O EOD OI buildup breadth (Long Buildup / Short Covering / Short Buildup / Long Unwinding)">OI Breadth</th>` : ""}
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((r) => `
                    <tr class="clickable-row ${st.drawerIndustry === r.name ? "selected-row" : ""}" tabindex="0" data-leader-open="${esc(r.name)}">
                      <td>
                        <strong>${esc(r.name)}</strong>
                        ${r.parent_sector ? `<span class="hint" style="margin-left:6px;">${esc(r.parent_sector)}</span>` : ""}
                      </td>
                      <td class="num">${fmtNum(r.rs_avg, 1)}</td>
                      <td class="num">up ${r.up_count} of ${r.count}</td>
                      <td class="num ${retToneClass(r.ret_1d_pct)}">${fmtPct(r.ret_1d_pct)}</td>
                      <td class="num ${retToneClass(r.ret_1w_pct)}">${fmtPct(r.ret_1w_pct)}</td>
                      <td class="num ${retToneClass(r.ret_1m_pct)}">${fmtPct(r.ret_1m_pct)}</td>
                      <td class="num ${retToneClass(r.ret_3m_pct)}">${fmtPct(r.ret_3m_pct)}</td>
                      ${oiBySym.size ? `<td class="num">${oiBreadthForRow(r)}</td>` : ""}
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>`
          : `<div class="empty-box">No groups match the current filter criteria.</div>`}
      </div>
      ${renderDrawerHtml(drawerRow, rsStocks)}
    `;

    // Wire shared export buttons
    const expSlot = host.querySelector("#tcLeadersExportSlot");
    if (expSlot && root.TightCoilExports) {
      expSlot.innerHTML = root.TightCoilExports.renderToolbarHtml("leaders");
      root.TightCoilExports.bindToolbar(expSlot, () => {
        const allSyms = [];
        const tvGroups = [];
        rows.forEach((r) => {
          if (r.stocks && r.stocks.length) {
            tvGroups.push({ industry: r.name, symbols: r.stocks });
            r.stocks.forEach((s) => allSyms.push(s));
          }
        });
        return {
          symbols: allSyms,
          tvGroups,
          baseName: "tightcoil-sector-leaders",
          cols: ["name", "parent_sector", "count", "up_count", "rs_avg", "ret_1d_pct", "ret_1w_pct", "ret_1m_pct", "ret_3m_pct"],
          rows,
        };
      });
    }

    host.querySelectorAll("[data-ld-grp]").forEach((b) => {
      b.addEventListener("click", () => {
        st.group = b.getAttribute("data-ld-grp");
        st.drawerIndustry = null;
        renderLeadersView(host);
      });
    });
    host.querySelectorAll("[data-ld-dir]").forEach((b) => {
      b.addEventListener("click", () => {
        st.dir = b.getAttribute("data-ld-dir");
        st.sortAsc = st.dir === "lagging";
        renderLeadersView(host);
      });
    });
    host.querySelectorAll("[data-ld-flt]").forEach((b) => {
      b.addEventListener("click", () => {
        st.flagFilter = b.getAttribute("data-ld-flt");
        renderLeadersView(host);
      });
    });
    host.querySelector("#tcLdMinStocks")?.addEventListener("change", (e) => {
      st.minStocks = Number(e.target.value) || 3;
      renderLeadersView(host);
    });
    host.querySelectorAll("[data-ld-mode]").forEach((b) => {
      b.addEventListener("click", () => {
        st.mode = b.getAttribute("data-ld-mode");
        renderLeadersView(host);
      });
    });
    host.querySelectorAll("[data-heat-p]").forEach((b) => {
      b.addEventListener("click", () => {
        st.heatPeriod = b.getAttribute("data-heat-p");
        renderLeadersView(host);
      });
    });
    host.querySelectorAll("[data-ld-sort]").forEach((th) => {
      const toggle = () => {
        const k = th.getAttribute("data-ld-sort");
        if (st.sortKey === k) st.sortAsc = !st.sortAsc;
        else {
          st.sortKey = k;
          st.sortAsc = k === "name" ? true : st.dir === "lagging";
        }
        renderLeadersView(host);
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      });
    });
    host.querySelectorAll("[data-leader-open]").forEach((el) => {
      const open = () => {
        const name = el.getAttribute("data-leader-open");
        st.drawerIndustry = st.drawerIndustry === name ? null : name;
        renderLeadersView(host);
      };
      el.addEventListener("click", open);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      });
    });
    host.querySelector("#tcLeaderDrawerClose")?.addEventListener("click", () => {
      st.drawerIndustry = null;
      renderLeadersView(host);
    });
    host.querySelector("#tcLeaderScanFilter")?.addEventListener("click", (e) => {
      const ind = e.currentTarget.getAttribute("data-ind");
      if (ind && A.jumpToScannerIndustry) A.jumpToScannerIndustry(ind);
    });
    host.querySelector("#leadersXSnapshotBtn")?.addEventListener("click", () => openLeadersXSnapshotModal(leadersData, st));
    host.querySelectorAll("[data-sd-sym]").forEach((el) => {
      const openSym = () => {
        const sym = el.getAttribute("data-sd-sym");
        if (sym && A.selectSymbol) A.selectSymbol(sym);
      };
      el.addEventListener("click", openSym);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSym(); }
      });
    });
  }

  function openLeadersXSnapshotModal(doc, st) {
    document.getElementById("leadersXModal")?.remove();
    const raw = (doc.groups && doc.groups[st.group]) || (doc.groups && doc.groups.industries) || [];
    const pool = raw.filter((r) => Number(r.count || 0) >= Number(st.minStocks || 3));
    const leaders = pool.slice().sort((a, b) => (Number(b.rs_avg) || 0) - (Number(a.rs_avg) || 0)).slice(0, 6);
    const laggards = pool.slice().sort((a, b) => (Number(a.rs_avg) || 0) - (Number(b.rs_avg) || 0)).slice(0, 6);
    const green4 = pool.filter((r) => r.all_green).slice(0, 6).map((r) => r.name);
    const asof = doc.asof || doc.latest_date || doc.generated_at_ist || "-";

    const W = 1200, H = 675;
    const canvas = document.createElement("canvas");
    canvas.width = W * 2;
    canvas.height = H * 2;
    const c = canvas.getContext("2d");
    c.scale(2, 2);

    const INK = "#141414", PAPER = "#FAF6EE", CARD = "#FFFFFF", GREEN = "#0F8A5F", RED = "#D13B2B", MUTED = "#5C5850";
    const rr = (x, y, w, h, r, fill, sh) => {
      if (sh) {
        c.fillStyle = INK;
        c.beginPath();
        c.roundRect(x + sh, y + sh, w, h, r);
        c.fill();
      }
      c.fillStyle = fill;
      c.strokeStyle = INK;
      c.lineWidth = 2.5;
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
      c.stroke();
    };

    c.fillStyle = PAPER;
    c.fillRect(0, 0, W, H);
    c.fillStyle = INK;
    c.font = "800 13px ui-monospace, monospace";
    c.fillText(`NSE SECTOR ROTATION  ·  AS OF ${asof}`, 36, 42);
    c.font = "900 32px system-ui, sans-serif";
    c.fillText("Sector Leaders & Laggards", 36, 80);

    rr(W - 280, 26, 244, 52, 12, "#D1FAE5", 4);
    c.fillStyle = INK;
    c.font = "800 11px ui-monospace, monospace";
    c.fillText("ALL-4-GREEN SECTORS", W - 262, 46);
    c.font = "900 18px system-ui, sans-serif";
    c.fillText(`${pool.filter((r) => r.all_green).length} Strong Groups`, W - 262, 68);

    const pY = 104, pH = 420, pW = (W - 72 - 18) / 2;
    rr(36, pY, pW, pH, 14, CARD, 5);
    rr(36 + pW + 18, pY, pW, pH, 14, CARD, 5);

    const drawList = (title, items, x0, accent) => {
      c.fillStyle = INK;
      c.font = "900 18px system-ui, sans-serif";
      c.fillText(title, x0 + 20, pY + 34);
      c.fillStyle = MUTED;
      c.font = "700 11px ui-monospace, monospace";
      c.fillText("INDUSTRY / GROUP", x0 + 20, pY + 62);
      c.textAlign = "right";
      c.fillText("RS", x0 + pW - 150, pY + 62);
      c.fillText("1W%", x0 + pW - 85, pY + 62);
      c.fillText("1M%", x0 + pW - 20, pY + 62);
      c.textAlign = "left";
      items.forEach((r, idx) => {
        const y = pY + 102 + idx * 50;
        c.fillStyle = INK;
        c.font = "700 14px system-ui, sans-serif";
        c.fillText(String(r.name || "").slice(0, 28), x0 + 20, y);
        c.fillStyle = accent;
        c.font = "800 14px ui-monospace, monospace";
        c.textAlign = "right";
        c.fillText(`${Math.round(Number(r.rs_avg || 0))}`, x0 + pW - 150, y);
        const w1 = Number(r.ret_1w_pct || 0);
        const m1 = Number(r.ret_1m_pct || 0);
        c.fillStyle = w1 >= 0 ? GREEN : RED;
        c.fillText(`${w1 >= 0 ? "+" : ""}${w1.toFixed(1)}%`, x0 + pW - 85, y);
        c.fillStyle = m1 >= 0 ? GREEN : RED;
        c.fillText(`${m1 >= 0 ? "+" : ""}${m1.toFixed(1)}%`, x0 + pW - 20, y);
        c.textAlign = "left";
      });
    };

    drawList("Top Leading Sectors (Highest RS)", leaders, 36, GREEN);
    drawList("Lagging Sectors (Weakest RS)", laggards, 36 + pW + 18, RED);

    rr(36, 542, W - 72, 56, 12, "#FEF9C3", 4);
    c.fillStyle = INK;
    c.font = "700 14px system-ui, sans-serif";
    c.fillText(
      green4.length ? `All-4-Green Leaders: ${green4.join("  ·  ")}` : `Top RS Leader: ${leaders[0] ? leaders[0].name : "-"}`,
      56, 576, W - 112
    );

    c.fillStyle = MUTED;
    c.font = "800 13px ui-monospace, monospace";
    c.fillText("TradeMatrix · Sector Rotation Desk", 36, 642);
    c.textAlign = "right";
    c.fillText("https://trade-matrix.pages.dev/?view=leaders  ·  @tradematricx", W - 36, 642);
    c.textAlign = "left";

    const dataUrl = canvas.toDataURL("image/png");
    const caption = [
      `📊 NSE Sector Leaders & Laggards (${asof})`,
      `━━━━━━━━━━━━━━━━━━━━`,
      `🟢 Top Leaders (RS):`,
      ...leaders.slice(0, 5).map((r) => `• ${r.name}: RS ${Math.round(Number(r.rs_avg || 0))} | 1W ${Number(r.ret_1w_pct || 0) >= 0 ? "+" : ""}${Number(r.ret_1w_pct || 0).toFixed(1)}%`),
      ``,
      `🔴 Laggards:`,
      ...laggards.slice(0, 3).map((r) => `• ${r.name}: RS ${Math.round(Number(r.rs_avg || 0))} | 1W ${Number(r.ret_1w_pct || 0) >= 0 ? "+" : ""}${Number(r.ret_1w_pct || 0).toFixed(1)}%`),
      ...(green4.length ? [``, `⚡ All-4-Green: ${green4.join(", ")}`] : []),
      ``,
      `🔎 Sector Desk: https://trade-matrix.pages.dev/?view=leaders`,
      `📲 Telegram: https://t.me/tradematricx`,
    ].join("\n");

    const copyImg = () => new Promise((resolve) => {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined" || !canvas.toBlob) return resolve(false);
      canvas.toBlob((blob) => {
        if (!blob) return resolve(false);
        navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(() => resolve(true)).catch(() => resolve(false));
      }, "image/png");
    });

    const modal = document.createElement("div");
    modal.id = "leadersXModal";
    modal.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML = `
      <div class="card-frame sd-panel-pad" style="max-width:760px;width:100%;max-height:92vh;overflow:auto;background:var(--paper, #faf6ee);color:var(--ink, #141414);">
        <div class="sd-sub-head" style="margin-bottom:10px;">
          <strong>Sector Leaders X / Twitter Snapshot (1200×675)</strong>
          <button type="button" class="press btn-sm" id="ldXCloseBtn">Close</button>
        </div>
        <img src="${dataUrl}" alt="Sector Leaders X Snapshot" style="width:100%;height:auto;border:1.5px solid var(--edge);border-radius:10px;display:block;margin-bottom:12px;" />
        <label class="hint" style="display:block;margin-bottom:4px;">Ready-to-post X caption. Click <strong>Copy Image</strong> or <strong>Post on X</strong>, then press <strong>Ctrl+V</strong> in X to attach the PNG:</label>
        <textarea id="ldXCaptionBox" rows="9" style="width:100%;font-family:var(--mono);font-size:12px;padding:8px;border:1.5px solid var(--edge);border-radius:8px;background:var(--paper, #faf6ee);color:var(--ink);margin-bottom:10px;">${esc(caption)}</textarea>
        <div class="card-actions" style="justify-content:flex-end;">
          <button type="button" class="press btn-sm" id="ldXCopyImgBtn">Copy Image (PNG)</button>
          <button type="button" class="press btn-sm" id="ldXCopyBtn">Copy Caption</button>
          <a class="press btn-sm" id="ldXDownloadBtn" href="${dataUrl}" download="tradematrix-leaders-x.png" style="text-decoration:none;">Download PNG</a>
          <a class="press btn-sm" id="ldXPostBtn" target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(caption)}" style="text-decoration:none;background:var(--ink);color:var(--paper);">Post on X &rarr;</a>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.remove(); });
    modal.querySelector("#ldXCloseBtn")?.addEventListener("click", () => modal.remove());
    modal.querySelector("#ldXCopyImgBtn")?.addEventListener("click", async () => {
      const ok = await copyImg();
      A.announce?.(ok ? "Copied PNG image — press Ctrl+V in X to attach" : "Clipboard image copy blocked; use Download PNG");
    });
    modal.querySelector("#ldXPostBtn")?.addEventListener("click", () => { copyImg(); });
    modal.querySelector("#ldXCopyBtn")?.addEventListener("click", () => {
      const txt = modal.querySelector("#ldXCaptionBox")?.value || caption;
      navigator.clipboard?.writeText(txt).then(() => A.announce?.("Copied X/Twitter caption to clipboard")).catch(() => {});
    });
  }

  root.TightCoilLeaders = {
    renderLeadersView,
  };
})(window);
