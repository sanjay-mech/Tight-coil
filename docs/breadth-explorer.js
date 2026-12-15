(function (root) {
  "use strict";

  const GAIN_OPTIONS = [10, 15, 20, 25, 30, 40, 50, 75, 100];
  const DAY_OPTIONS = [5, 10, 20, 30, 60, 90, 125, 180, 250];
  const PRESETS = [
    { label: "Power Moves (+25% / 20d)", gain: 25, days: 20 },
    { label: "90d Leaders (+40% / 90d)", gain: 40, days: 90 },
    { label: "52W Momentum (+50% / 125d)", gain: 50, days: 125 },
    { label: "Doublers (+100% / 250d)", gain: 100, days: 250 },
  ];

  const st = {
    mode: "gainers", // "gainers" | "near52"
    nearKind: "within", // "within" | "h52" | "h6m" | "h1m"
    nearPct: 5,
    industry: "ALL",
    gain: 20,
    days: 60,
    starredOnly: false,
    worker: null,
    reqId: 0,
    sortKey: "ret_pct",
    sortAsc: false,
  };

  function filterNearHighStocks(closesData, sectorMap, rsStocks, opts) {
    const o = opts || {};
    const kind = String(o.nearKind || "within");
    const maxDistPct = Math.max(0, Math.min(25, Number.isFinite(Number(o.nearPct)) ? Number(o.nearPct) : 5));
    const industryFilter = String(o.industry || "ALL");
    const starredSet = o.starredSet || null;

    const symbols = (closesData && closesData.symbols) || [];
    const closes = (closesData && closesData.closes) || [];
    const symMeta = (sectorMap && sectorMap.symbols) || {};
    const matches = [];
    const indBuckets = Object.create(null);
    let evaluatedSelected = 0;

    for (let i = 0; i < symbols.length; i += 1) {
      const sym = symbols[i];
      if (starredSet && !starredSet.has(sym)) continue;
      const meta = symMeta[sym] || {};
      const ind = meta.industry && meta.industry !== "Other" ? meta.industry : "Unclassified";
      const sec = meta.sector && meta.sector !== "Other" ? meta.sector : "Unclassified";
      if (industryFilter !== "ALL" && ind !== industryFilter) continue;

      const arr = closes[i] || [];
      const vals = [];
      for (let j = 0; j < arr.length; j += 1) {
        const v = Number(arr[j]);
        if (Number.isFinite(v) && v > 0) vals.push(v);
      }
      if (vals.length < 21) continue;
      evaluatedSelected += 1;

      const cur = vals[vals.length - 1];
      const w52 = vals.slice(-252);
      const hi52 = Math.max(...w52);
      const hi6m = vals.length >= 63 ? Math.max(...vals.slice(-126)) : null;
      const hi1m = Math.max(...vals.slice(-21));
      const from52 = hi52 > 0 ? ((cur / hi52 - 1) * 100) : -100;
      const isNew52 = vals.length >= 126 && cur >= hi52 - 1e-9;
      const isNew6m = hi6m != null && cur >= hi6m - 1e-9;
      const isNew1m = cur >= hi1m - 1e-9;

      let hit = false;
      if (kind === "h52") hit = isNew52;
      else if (kind === "h6m") hit = isNew6m;
      else if (kind === "h1m") hit = isNew1m;
      else hit = from52 >= -maxDistPct - 1e-9;

      if (!indBuckets[ind]) indBuckets[ind] = { industry: ind, sector: sec, total: 0, hits: 0 };
      indBuckets[ind].total += 1;
      if (hit) {
        indBuckets[ind].hits += 1;
        const rsObj = (rsStocks && rsStocks[sym]) || {};
        matches.push({
          symbol: sym,
          close: cur,
          ret_pct: Number(from52.toFixed(2)),
          from_52w_pct: Number(from52.toFixed(1)),
          rs: rsObj.rs != null ? rsObj.rs : null,
          sector: sec,
          industry: ind,
          basis_tag: isNew52 ? "52W High" : (isNew6m ? "6M High" : (isNew1m ? "1M High" : `${Math.abs(from52).toFixed(1)}% off`)),
        });
      }
    }

    const industries = Object.values(indBuckets)
      .filter((b) => b.hits > 0)
      .sort((a, b) => (b.hits / Math.max(1, b.total)) - (a.hits / Math.max(1, a.total)) || b.hits - a.hits);

    return { evaluatedSelected, matches, industries };
  }

  function getSavedPortfolioSet() {
    const out = new Set();
    try {
      const stars = JSON.parse(root.localStorage.getItem("tightcoil-starred") || "[]");
      if (Array.isArray(stars)) stars.forEach((s) => out.add(String(s).trim().toUpperCase()));
      const holds = JSON.parse(root.localStorage.getItem("tightcoil-holdings") || "[]");
      if (Array.isArray(holds)) holds.forEach((h) => {
        const s = typeof h === "string" ? h : (h && h.symbol);
        if (s) out.add(String(s).trim().toUpperCase());
      });
    } catch (e) {}
    return out;
  }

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

  function readParamsFromUrl(validIndustries) {
    try {
      const sp = new URLSearchParams(root.location.search || "");
      const g = Number(sp.get("bx_gain"));
      const d = Number(sp.get("bx_days"));
      const ind = sp.get("bx_ind");
      if (GAIN_OPTIONS.includes(g)) st.gain = g;
      if (DAY_OPTIONS.includes(d)) st.days = d;
      if (ind && (ind === "ALL" || (validIndustries && validIndustries.has(ind)))) {
        st.industry = ind;
      }
    } catch (e) {}
  }

  function writeParamsToUrl() {
    try {
      const sp = new URLSearchParams(root.location.search || "");
      sp.set("view", "explorer");
      if (st.industry && st.industry !== "ALL") sp.set("bx_ind", st.industry);
      else sp.delete("bx_ind");
      sp.set("bx_gain", String(st.gain));
      sp.set("bx_days", String(st.days));
      const qs = sp.toString();
      const target = qs ? `?${qs}` : root.location.pathname;
      if (target !== root.location.search) {
        root.history.replaceState(null, "", target);
      }
    } catch (e) {}
  }

  function computeSync(closesData, sectorMap, rsStocks) {
    const t0 = performance.now();
    const symbols = closesData.symbols || [];
    const closes = closesData.closes || [];
    const symMeta = (sectorMap && sectorMap.symbols) || {};
    const minRatio = 1 + st.gain / 100;
    const winDays = st.days;

    const matches = [];
    const indBuckets = Object.create(null);
    let evaluatedSelected = 0;
    let excludedSelected = 0;

    for (let i = 0; i < symbols.length; i += 1) {
      const sym = symbols[i];
      const series = closes[i];
      if (!Array.isArray(series) || !series.length) continue;

      let lastIdx = series.length - 1;
      while (lastIdx >= 0 && (series[lastIdx] === null || series[lastIdx] <= 0)) lastIdx -= 1;

      const meta = symMeta[sym] || {};
      const sector = (!meta.sector || meta.sector === "Other") ? "Unclassified" : meta.sector;
      const ind = (!meta.industry || meta.industry === "Other") ? "Unclassified" : meta.industry;

      if (lastIdx < winDays || series[lastIdx - winDays] === null || series[lastIdx - winDays] <= 0) {
        if (st.industry === "ALL" || ind === st.industry) excludedSelected += 1;
        continue;
      }

      const cur = series[lastIdx];
      const base = series[lastIdx - winDays];
      const retPct = (cur / base - 1) * 100;
      const pass = (cur / base) >= minRatio - 1e-9;

      if (!indBuckets[ind]) indBuckets[ind] = { name: ind, sector, pass: 0, total: 0 };
      indBuckets[ind].total += 1;
      if (pass) indBuckets[ind].pass += 1;

      if (st.industry === "ALL" || ind === st.industry) {
        evaluatedSelected += 1;
        if (pass) {
          const rsInfo = rsStocks[sym] || {};
          let from52 = rsInfo.from_52w_pct;
          if (from52 === undefined || from52 === null) {
            let hi = cur;
            for (let k = Math.max(0, lastIdx - 251); k <= lastIdx; k += 1) {
              if (series[k] !== null && series[k] > hi) hi = series[k];
            }
            from52 = hi > 0 ? ((cur - hi) / hi) * 100 : null;
          }
          matches.push({
            symbol: sym,
            ret_pct: Math.round(retPct * 100) / 100,
            sector,
            industry: ind,
            from_52w_pct: from52 !== null && from52 !== undefined ? Math.round(Number(from52) * 10) / 10 : null,
            close: Math.round(cur) / 100,
          });
        }
      }
    }

    matches.sort((a, b) => b.ret_pct - a.ret_pct || a.symbol.localeCompare(b.symbol));
    const ranking = Object.keys(indBuckets)
      .map((k) => {
        const b = indBuckets[k];
        return {
          name: b.name,
          sector: b.sector,
          pass: b.pass,
          total: b.total,
          pct: b.total > 0 ? Math.round((b.pass / b.total) * 1000) / 10 : 0,
        };
      })
      .filter((r) => r.total >= 3 && r.name !== "Unclassified")
      .sort((a, b) => b.pct - a.pct || b.pass - a.pass || a.name.localeCompare(b.name));

    return {
      elapsedMs: Math.round(performance.now() - t0),
      evaluatedSelected,
      excludedSelected,
      matches,
      ranking,
    };
  }

  function runScanComputation(closesData, sectorMap, rsStocks) {
    if (st.mode === "near52") {
      const starredSet = st.starredOnly ? getSavedPortfolioSet() : null;
      const resNear = filterNearHighStocks(closesData, sectorMap, rsStocks, {
        nearKind: st.nearKind,
        nearPct: st.nearPct,
        industry: st.industry,
        starredSet,
      });
      const ranking = resNear.industries.map((b) => ({
        name: b.industry,
        sector: b.sector,
        pass: b.hits,
        total: b.total,
        pct: b.total > 0 ? Math.round((b.hits / b.total) * 1000) / 10 : 0,
      }));
      return Promise.resolve({
        elapsedMs: 1,
        evaluatedSelected: resNear.evaluatedSelected,
        excludedSelected: 0,
        matches: resNear.matches,
        ranking,
      });
    }
    const syms = closesData.symbols || [];
    if (typeof Worker === "function" && syms.length > 500) {
      return new Promise((resolve) => {
        try {
          if (!st.worker) st.worker = new Worker("breadth-worker.js?v=20261211j");
          const reqId = ++st.reqId;
          const timer = setTimeout(() => resolve(computeSync(closesData, sectorMap, rsStocks)), 2500);
          st.worker.onmessage = (ev) => {
            if (!ev.data || ev.data.id !== reqId) return;
            clearTimeout(timer);
            resolve(ev.data);
          };
          st.worker.onerror = () => {
            clearTimeout(timer);
            resolve(computeSync(closesData, sectorMap, rsStocks));
          };
          st.worker.postMessage({
            id: reqId,
            symbols: syms,
            closes: closesData.closes || [],
            symMeta: (sectorMap && sectorMap.symbols) || {},
            rsStocks: rsStocks || {},
            minGain: st.gain,
            days: st.days,
            industry: st.industry,
          });
        } catch (e) {
          resolve(computeSync(closesData, sectorMap, rsStocks));
        }
      });
    }
    return Promise.resolve(computeSync(closesData, sectorMap, rsStocks));
  }

  async function renderExplorerView(host) {
    if (!host) return;
    const A = app();
    host.innerHTML = `<div class="sec-block"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>`;

    let closesData = null;
    let sectorMap = null;
    let rsData = null;
    try {
      [closesData, sectorMap, rsData] = await Promise.all([
        A.fetchSectorJson("closes"),
        A.fetchSectorJson("sector_map"),
        A.fetchSectorJson("rs").catch(() => ({ stocks: {} })),
      ]);
    } catch (err) {
      host.innerHTML = `
        <div class="inline-error-card">
          <span>Couldn't load Breadth Explorer &mdash; ${esc(err.message || "Network error")}</span>
          <button type="button" class="press btn-sm" id="tcBxRetry">Retry</button>
        </div>`;
      host.querySelector("#tcBxRetry")?.addEventListener("click", () => renderExplorerView(host));
      return;
    }

    const industriesList = Object.keys((sectorMap && sectorMap.industries) || {}).sort((a, b) => a.localeCompare(b));
    const validSet = new Set([...industriesList, "Unclassified"]);
    readParamsFromUrl(validSet);
    writeParamsToUrl();

    const rsStocks = (rsData && rsData.stocks) || {};
    const res = await runScanComputation(closesData, sectorMap, rsStocks);
    const portfolioSet = st.starredOnly ? getSavedPortfolioSet() : null;

    let matches = (res.matches || []).slice();
    if (portfolioSet) {
      matches = matches.filter((m) => portfolioSet.has(String(m.symbol || "").toUpperCase()));
    }
    matches.sort((a, b) => {
      if (st.sortKey === "symbol" || st.sortKey === "sector" || st.sortKey === "industry") {
        const cmp = String(a[st.sortKey] || "").localeCompare(String(b[st.sortKey] || ""));
        return st.sortAsc ? cmp : -cmp;
      }
      const va = a[st.sortKey] === null || a[st.sortKey] === undefined ? (st.sortAsc ? 1e9 : -1e9) : Number(a[st.sortKey]);
      const vb = b[st.sortKey] === null || b[st.sortKey] === undefined ? (st.sortAsc ? 1e9 : -1e9) : Number(b[st.sortKey]);
      return st.sortAsc ? va - vb : vb - va;
    });

    const hitCount = matches.length;
    const evalCount = res.evaluatedSelected || 0;
    const pctShare = evalCount > 0 ? ((hitCount / evalCount) * 100).toFixed(1) : "0.0";
    const scopeLabel = st.industry === "ALL" ? "tracked stocks" : `${st.industry} stocks`;
    const sortArrow = (k) => (st.sortKey === k ? (st.sortAsc ? " &#9650;" : " &#9660;") : "");
    const ariaSort = (k) => (st.sortKey === k ? (st.sortAsc ? "ascending" : "descending") : "none");

    const staleBx = window.TightCoilAlerts?.countTradingDaysSince ? window.TightCoilAlerts.countTradingDaysSince(closesData.asof) > 1 : false;
    const basisLabel = window.TightCoilStatusBadge?.formatBreadthBasisTag
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ asOf: closesData.asof || "-", basis: closesData.basis || "close", state: closesData.state, isStale: staleBx })
      : `Close-basis · FINAL as of ${closesData.asof || "-"}`;

    host.innerHTML = `
      <div class="sec-block">
        <div class="sec-head">
          <div>
            <h2>Breadth Explorer</h2>
            <p class="hint">Scan ${esc((closesData.symbols || []).length)} tracked stocks across up to ${esc((closesData.dates || []).length)} trading days (${esc(basisLabel)}, EOD IST).</p>
          </div>
          <div id="tcBxExportSlot"></div>
        </div>

        <div class="tc-controls-row">
          <div class="seg-group" role="group" aria-label="Explorer mode">
            <button type="button" class="press seg-btn ${st.mode === "gainers" ? "active" : ""}" data-bx-mode="gainers">Gainers</button>
            <button type="button" class="press seg-btn ${st.mode === "near52" ? "active" : ""}" data-bx-mode="near52">Near 52W / New Highs</button>
          </div>
          <label class="tc-inline-select">
            <span>Industry</span>
            <select id="tcBxIndustry">
              <option value="ALL" ${st.industry === "ALL" ? "selected" : ""}>All tracked stocks</option>
              ${industriesList.map((ind) => `<option value="${esc(ind)}" ${st.industry === ind ? "selected" : ""}>${esc(ind)}</option>`).join("")}
              <option value="Unclassified" ${st.industry === "Unclassified" ? "selected" : ""}>Unclassified</option>
            </select>
          </label>

          ${st.mode === "near52" ? `
            <label class="tc-inline-select">
              <span>High filter</span>
              <select id="tcBxNearKind">
                <option value="within" ${st.nearKind === "within" ? "selected" : ""}>Within X% of 52W High</option>
                <option value="h52" ${st.nearKind === "h52" ? "selected" : ""}>New 52W High today</option>
                <option value="h6m" ${st.nearKind === "h6m" ? "selected" : ""}>New 6M High today</option>
                <option value="h1m" ${st.nearKind === "h1m" ? "selected" : ""}>New 1M High today</option>
              </select>
            </label>
            ${st.nearKind === "within" ? `
              <label class="tc-inline-select">
                <span>Within <strong id="tcBxNearPctVal">${st.nearPct}%</strong></span>
                <input type="range" id="tcBxNearPct" min="0" max="25" step="1" value="${st.nearPct}" />
              </label>
            ` : ""}
          ` : `
            <label class="tc-inline-select">
              <span>Min gain</span>
              <select id="tcBxGain">
                ${GAIN_OPTIONS.map((g) => `<option value="${g}" ${st.gain === g ? "selected" : ""}>+${g}%</option>`).join("")}
              </select>
            </label>

            <label class="tc-inline-select">
              <span>Window</span>
              <select id="tcBxDays">
                ${DAY_OPTIONS.map((d) => `<option value="${d}" ${st.days === d ? "selected" : ""}>${d} trading days</option>`).join("")}
              </select>
            </label>
          `}

          <button type="button" class="press pill-btn ${st.starredOnly ? "active" : ""}" id="tcBxStarredOnly">
            &#9733; Starred &amp; Holdings
          </button>
        </div>

        ${st.mode === "gainers" ? `
          <div class="tc-controls-row" style="margin-top:0;">
            <span class="hint">Presets:</span>
            ${PRESETS.map((p, idx) => `
              <button type="button" class="press btn-sm ${st.gain === p.gain && st.days === p.days ? "active" : ""}" data-bx-preset="${idx}">${esc(p.label)}</button>
            `).join("")}
          </div>
        ` : ""}

        <div class="tc-bx-headline">
          ${st.mode === "near52"
            ? `<strong>${hitCount} of ${evalCount} ${esc(scopeLabel)} (${pctShare}%)</strong> match <strong>${esc(st.nearKind === "h52" ? "New 52W High today" : (st.nearKind === "h6m" ? "New 6M High today" : (st.nearKind === "h1m" ? "New 1M High today" : `Within ${st.nearPct}% of 52W High`)))}</strong> <span class="hint">(Close-basis)</span>.`
            : `<strong>${hitCount} of ${evalCount} ${esc(scopeLabel)} (${pctShare}%)</strong> gained at least <strong>+${st.gain}%</strong> in <strong>${st.days} trading days</strong>.
               ${res.excludedSelected > 0 ? `<span class="hint"> (${res.excludedSelected} excluded with &lt; ${st.days} trading days of history)</span>` : ""}`
          }
        </div>

        ${matches.length
          ? `<div class="table-scroll" style="max-height:420px;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th class="sortable" tabindex="0" data-bx-sort="symbol" aria-sort="${ariaSort("symbol")}">Symbol${sortArrow("symbol")}</th>
                    <th class="num sortable" tabindex="0" data-bx-sort="ret_pct" aria-sort="${ariaSort("ret_pct")}">Return%${sortArrow("ret_pct")}</th>
                    <th class="sortable" tabindex="0" data-bx-sort="sector" aria-sort="${ariaSort("sector")}">Sector${sortArrow("sector")}</th>
                    <th class="sortable" tabindex="0" data-bx-sort="industry" aria-sort="${ariaSort("industry")}">Industry${sortArrow("industry")}</th>
                    <th class="num sortable" tabindex="0" data-bx-sort="from_52w_pct" aria-sort="${ariaSort("from_52w_pct")}">52W High%${sortArrow("from_52w_pct")}</th>
                  </tr>
                </thead>
                <tbody>
                  ${matches.slice(0, 400).map((m) => `
                    <tr class="clickable-row" tabindex="0" data-sd-sym="${esc(m.symbol)}">
                      <td><strong>${esc(m.symbol)}</strong></td>
                      <td class="num pos">${root.TightCoilFormatters ? root.TightCoilFormatters.fmtPct(m.ret_pct, 2) : `+${Number(m.ret_pct).toFixed(2)}%`}</td>
                      <td>${esc(m.sector)}</td>
                      <td>${esc(m.industry)}</td>
                      <td class="num">${root.TightCoilFormatters ? root.TightCoilFormatters.fmtPct(m.from_52w_pct, 1, { plus: false }) : (m.from_52w_pct !== null && Number.isFinite(Number(m.from_52w_pct)) ? `${Number(m.from_52w_pct).toFixed(1)}%` : "\u2014")}</td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>`
          : `<div class="empty-box">No stocks gained at least +${st.gain}% over ${st.days} trading days in this selection.</div>`}
      </div>

      <div class="sec-block">
        <div class="sec-head">
          <div>
            <h3>Share of Industry Ranking</h3>
            <p class="hint">Industries (min 3 evaluated stocks) ranked by % passing +${st.gain}% in ${st.days} days. Click any row to filter above.</p>
          </div>
        </div>
        ${(res.ranking || []).length
          ? `<div class="table-scroll" style="max-height:360px;">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Industry</th>
                    <th>Sector</th>
                    <th class="num">Passing</th>
                    <th class="num">Share%</th>
                  </tr>
                </thead>
                <tbody>
                  ${res.ranking.map((r) => `
                    <tr class="clickable-row ${st.industry === r.name ? "selected-row" : ""}" tabindex="0" data-bx-pick="${esc(r.name)}">
                      <td><strong>${esc(r.name)}</strong></td>
                      <td>${esc(r.sector)}</td>
                      <td class="num">${r.pass} of ${r.total}</td>
                      <td class="num"><strong>${Number(r.pct).toFixed(1)}%</strong></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>`
          : `<div class="empty-box">No industries have at least 3 stocks with ${st.days} trading days of history.</div>`}
      </div>
    `;

    const expSlot = host.querySelector("#tcBxExportSlot");
    if (expSlot && root.TightCoilExports) {
      expSlot.innerHTML = root.TightCoilExports.renderToolbarHtml("explorer");
      root.TightCoilExports.bindToolbar(expSlot, () => {
        const grpMap = new Map();
        matches.forEach((m) => {
          const k = m.industry || "Unclassified";
          if (!grpMap.has(k)) grpMap.set(k, []);
          grpMap.get(k).push(m.symbol);
        });
        const tvGroups = Array.from(grpMap.entries()).map(([industry, symbols]) => ({ industry, symbols }));
        return {
          symbols: matches.map((m) => m.symbol),
          tvGroups,
          baseName: `tightcoil-breadth-explorer-${st.gain}pct-${st.days}d`,
          cols: ["symbol", "ret_pct", "sector", "industry", "from_52w_pct", "close"],
          rows: matches,
        };
      });
    }

    host.querySelectorAll("[data-bx-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.mode = btn.getAttribute("data-bx-mode") === "near52" ? "near52" : "gainers";
        renderExplorerView(host);
      });
    });
    host.querySelector("#tcBxNearKind")?.addEventListener("change", (e) => {
      st.nearKind = e.target.value || "within";
      renderExplorerView(host);
    });
    host.querySelector("#tcBxNearPct")?.addEventListener("input", (e) => {
      st.nearPct = Number(e.target.value);
      const lbl = host.querySelector("#tcBxNearPctVal");
      if (lbl) lbl.textContent = `${st.nearPct}%`;
    });
    host.querySelector("#tcBxNearPct")?.addEventListener("change", (e) => {
      st.nearPct = Number(e.target.value);
      renderExplorerView(host);
    });
    host.querySelector("#tcBxIndustry")?.addEventListener("change", (e) => {
      st.industry = e.target.value || "ALL";
      writeParamsToUrl();
      renderExplorerView(host);
    });
    host.querySelector("#tcBxGain")?.addEventListener("change", (e) => {
      st.gain = Number(e.target.value) || 20;
      writeParamsToUrl();
      renderExplorerView(host);
    });
    host.querySelector("#tcBxDays")?.addEventListener("change", (e) => {
      st.days = Number(e.target.value) || 60;
      writeParamsToUrl();
      renderExplorerView(host);
    });
    host.querySelector("#tcBxStarredOnly")?.addEventListener("click", () => {
      st.starredOnly = !st.starredOnly;
      renderExplorerView(host);
    });
    host.querySelectorAll("[data-bx-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = PRESETS[Number(btn.getAttribute("data-bx-preset"))];
        if (!p) return;
        st.gain = p.gain;
        st.days = p.days;
        writeParamsToUrl();
        renderExplorerView(host);
      });
    });
    host.querySelectorAll("[data-bx-sort]").forEach((th) => {
      const toggle = () => {
        const k = th.getAttribute("data-bx-sort");
        if (st.sortKey === k) st.sortAsc = !st.sortAsc;
        else {
          st.sortKey = k;
          st.sortAsc = k === "symbol" || k === "sector" || k === "industry";
        }
        renderExplorerView(host);
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      });
    });
    host.querySelectorAll("[data-bx-pick]").forEach((tr) => {
      const pick = () => {
        const ind = tr.getAttribute("data-bx-pick");
        st.industry = st.industry === ind ? "ALL" : ind;
        writeParamsToUrl();
        renderExplorerView(host);
      };
      tr.addEventListener("click", pick);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); }
      });
    });
    host.querySelectorAll("[data-sd-sym]").forEach((tr) => {
      const openSym = () => {
        const sym = tr.getAttribute("data-sd-sym");
        if (sym && A.selectSymbol) A.selectSymbol(sym);
      };
      tr.addEventListener("click", openSym);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSym(); }
      });
    });
  }

  root.TightCoilExplorer = {
    renderExplorerView,
    filterNearHighStocks,
    GAIN_OPTIONS,
    DAY_OPTIONS,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = root.TightCoilExplorer;
  }
})(typeof window !== "undefined" ? window : globalThis);
