(function () {
  "use strict";

  const STARRED_KEY = "tightcoil-starred";
  const PEER_PIE_COLORS = ["#0F6E78", "#2563EB", "#D97706", "#16A34A", "#DC2626", "#64748B", "#0891B2"];

  const state = {
    index: null,
    indexError: null,
    query: "",
    selected: null,
    detail: null,
    loading: false,
    error: null,
    hideSearch: false,
    hideWatch: false,
    hideReady: false,
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pill(text, tone) {
    const cls = tone === "g" ? " g" : tone === "r" ? " r" : tone === "y" ? " y" : "";
    return `<span class="fd-pl${cls}">${esc(text)}</span>`;
  }

  function fmtPctText(v) {
    if (v == null || Number.isNaN(Number(v))) return null;
    const n = Number(v);
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
  }

  function fmtPctPill(v, note) {
    const t = fmtPctText(v);
    if (t == null) return pill("–", "");
    const n = Number(v);
    const tone = n > 0 ? "g" : n < 0 ? "r" : "";
    const tag = note ? ` <small class="fd-note-tag">${esc(note)}</small>` : "";
    return `${pill(t, tone)}${tag}`;
  }

  function fmtCrPlain(v) {
    if (v == null || Number.isNaN(Number(v))) return "–";
    const n = Number(v);
    return Math.round(n).toLocaleString("en-IN");
  }

  function fmtCrShort(v) {
    if (v == null || Number.isNaN(Number(v))) return "N/A";
    const n = Number(v);
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)}L Cr`;
    return `${sign}₹${abs.toLocaleString("en-IN", { maximumFractionDigits: abs >= 100 ? 0 : 1 })} Cr`;
  }

  function getStarred() {
    try {
      const arr = JSON.parse(localStorage.getItem(STARRED_KEY) || "[]");
      return new Set(Array.isArray(arr) ? arr.map((s) => String(s).toUpperCase()) : []);
    } catch (e) {
      return new Set();
    }
  }

  function toggleStar(sym) {
    const up = String(sym || "").toUpperCase();
    const s = getStarred();
    const on = !s.has(up);
    if (on) s.add(up);
    else s.delete(up);
    try { localStorage.setItem(STARRED_KEY, JSON.stringify(Array.from(s))); } catch (e) {}
    const b = document.getElementById("starredCountBadge");
    if (b) b.textContent = String(s.size);
    return on;
  }

  function indexedMap() {
    const map = new Map();
    const list = (state.index && state.index.symbols) || [];
    for (const s of list) map.set(String(s.symbol || "").toUpperCase(), s);
    return map;
  }

  async function ensureIndex() {
    if (state.index) return;
    try {
      const r = await fetch("data/fundamentals/index.json", { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state.index = await r.json();
      state.indexError = null;
    } catch (err) {
      state.indexError = err.message || "Could not load fundamentals index.";
    }
  }

  async function loadSymbol(container, sym, opts) {
    const up = String(sym || "").trim().toUpperCase();
    if (!up) return;
    state.selected = up;
    state.loading = true;
    state.error = null;
    renderAll(container);
    try {
      const r = await fetch(`data/fundamentals/${encodeURIComponent(up)}.json`, { cache: "no-store" });
      if (!r.ok) throw new Error(`No pre-computed fundamentals for ${up} yet (HTTP ${r.status}).`);
      state.detail = await r.json();
      if (opts && opts.scroll) {
        setTimeout(() => {
          container.querySelector("#fd_out")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 40);
      }
    } catch (err) {
      state.detail = null;
      state.error = err.message || `Could not load ${up}.`;
    } finally {
      state.loading = false;
      renderAll(container);
    }
  }

  function renderSortedBars(title, peers, field) {
    const items = (peers || [])
      .map((p) => ({
        symbol: p.symbol,
        val: p[field] != null && Number.isFinite(Number(p[field])) ? Number(p[field]) : null,
        isTarget: Boolean(p.is_target),
      }))
      .sort((a, b) => (b.val != null ? b.val : -1e12) - (a.val != null ? a.val : -1e12));

    const maxAbs = Math.max(10, ...items.map((i) => (i.val != null ? Math.abs(i.val) : 0)));
    return `
      <div class="fd-viz-col">
        <h4>${esc(title)}</h4>
        ${items.map((it) => {
          if (it.val == null) {
            return `
              <div class="fd-bar${it.isTarget ? " is-me" : ""}" data-fn-pick="${esc(it.symbol)}" title="Open ${esc(it.symbol)}">
                <span>${esc(it.symbol)}</span>
                <span class="fd-bar-na">N/A</span>
                <em>–</em>
              </div>`;
          }
          const w = Math.max(4, Math.min(100, (Math.abs(it.val) / maxAbs) * 100));
          const cls = it.isTarget ? "me" : it.val < 0 ? "neg" : "";
          const txt = `${it.val > 0 ? "+" : ""}${it.val.toFixed(1)}%`;
          return `
            <div class="fd-bar${it.isTarget ? " is-me" : ""}" data-fn-pick="${esc(it.symbol)}" title="Open ${esc(it.symbol)}">
              <span>${esc(it.symbol)}</span>
              <span><i class="${cls}" style="width:${w.toFixed(1)}%"></i></span>
              <em class="${it.val < 0 ? "is-neg" : ""}">${txt}</em>
            </div>`;
        }).join("")}
      </div>`;
  }

  function renderMcapPie(peers) {
    const items = (peers || [])
      .filter((p) => p.market_cap_cr != null && Number(p.market_cap_cr) > 0)
      .sort((a, b) => (b.is_target ? 1 : 0) - (a.is_target ? 1 : 0) || Number(b.market_cap_cr) - Number(a.market_cap_cr));
    const total = items.reduce((a, p) => a + Number(p.market_cap_cr), 0);
    if (!items.length || total <= 0) {
      return `
        <div class="fd-viz-col">
          <h4>Market cap share of the group</h4>
          <p class="fd-sub">Market cap data not available.</p>
        </div>`;
    }

    const r = 46;
    const cx = 60;
    const cy = 60;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    let peerColorIdx = 0;
    const slices = items.map((p) => {
      const share = Number(p.market_cap_cr) / total;
      const dash = share * circ;
      const col = p.is_target ? "#6D28D9" : PEER_PIE_COLORS[peerColorIdx++ % PEER_PIE_COLORS.length];
      const svgEl = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent" stroke="${col}" stroke-width="22" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
      offset += dash;
      return { svgEl, col, sharePct: share * 100, symbol: p.symbol, isTarget: p.is_target };
    });

    return `
      <div class="fd-viz-col">
        <h4>Market cap share of the group</h4>
        <div class="fd-pie">
          <svg viewBox="0 0 120 120" width="120" height="120" aria-label="Market cap share of the group">
            ${slices.map((s) => s.svgEl).join("")}
            <circle cx="${cx}" cy="${cy}" r="31" class="fd-pie-hole" />
            <text x="${cx}" y="${cy - 2}" text-anchor="middle" class="fd-pie-lbl">TOTAL</text>
            <text x="${cx}" y="${cy + 10}" text-anchor="middle" class="fd-pie-val">${esc(fmtCrShort(total).replace("₹", ""))}</text>
          </svg>
          <div class="fd-leg">
            ${slices.map((s) => `
              <div class="${s.isTarget ? "is-me" : ""}">
                <i style="background:${s.col}"></i>
                <b>${esc(s.symbol)}</b> <span>${s.sharePct.toFixed(1)}%</span>
              </div>`).join("")}
          </div>
        </div>
      </div>`;
  }

  function renderQuarterlyTable(d) {
    const target = (d.peers || []).find((p) => p.is_target);
    const quarters = (target && target.quarters) || [];
    if (!quarters.length) return "";
    return `
      <div class="fd-cc">
        <h4>Quarterly sales &amp; profit (${esc(d.symbol)})</h4>
        <p class="fd-sub">Reported quarterly figures in ₹ Cr from cached Yahoo Finance statements.</p>
        <div class="fd-tw">
          <table class="fd-tb fd-tb-q">
            <thead>
              <tr>
                <th>Quarter</th>
                <th class="r">Sales (₹ Cr)</th>
                <th class="r">PAT (₹ Cr)</th>
                <th class="r">Net margin</th>
              </tr>
            </thead>
            <tbody>
              ${quarters.map((q) => {
                const hasMargin = q.sales_cr && q.sales_cr > 0 && q.pat_cr != null;
                const margin = hasMargin ? ((q.pat_cr / q.sales_cr) * 100).toFixed(1) + "%" : "–";
                return `
                  <tr>
                    <td><b>${esc(q.label || q.date)}</b></td>
                    <td class="r fd-mono">${q.sales_cr != null ? q.sales_cr.toLocaleString("en-IN", { maximumFractionDigits: 1 }) : "–"}</td>
                    <td class="r fd-mono">${q.pat_cr != null ? (q.pat_cr < 0 ? pill(q.pat_cr.toLocaleString("en-IN", { maximumFractionDigits: 1 }), "r") : q.pat_cr.toLocaleString("en-IN", { maximumFractionDigits: 1 })) : "–"}</td>
                    <td class="r fd-mono">${margin}</td>
                  </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderTiles(d) {
    const m = d.metrics || {};
    const salesTxt = fmtPctText(m.sales_yoy_pct);
    const salesTone = m.sales_yoy_pct == null ? "" : m.sales_yoy_pct > 0 ? "g" : m.sales_yoy_pct < 0 ? "r" : "";
    const peerAvg = fmtPctText(d.peer_median_sales_yoy_pct);
    const fySales = fmtPctText(m.fy_sales_yoy_pct);
    const salesSub = [
      peerAvg ? `peers med ${peerAvg}` : null,
      fySales ? `FY ${fySales}` : null,
    ].filter(Boolean).join(" · ") || (m.sales_yoy_note || "YoY comparison N/A");

    const accelLabel = m.growth_accel_label ? m.growth_accel_label.toUpperCase() : "–";
    const accelTone = accelLabel.includes("ACCEL") ? "g" : accelLabel.includes("SLOW") ? "r" : "";
    const accelSub = m.growth_accel_pp != null
      ? `${m.growth_accel_pp > 0 ? "+" : ""}${m.growth_accel_pp.toFixed(1)} pts vs prior qtr`
      : "prior qtr YoY N/A";

    const opLabel = m.operating_leverage_label ? m.operating_leverage_label.toUpperCase() : "–";
    const opTone = opLabel === "YES" ? "g" : opLabel === "NO" ? "r" : "";
    const patTxt = fmtPctText(m.pat_yoy_pct);
    const opSub = (patTxt && salesTxt)
      ? `profit ${patTxt} vs sales ${salesTxt}`
      : (m.pat_yoy_note || m.operating_leverage_label ? "YoY margin spread N/A" : "");

    const paceVal = m.sales_pace_vs_fy_pct;
    const paceLabel = paceVal == null ? "–" : paceVal > 2 ? "INCREASING" : paceVal < -2 ? "SLOWING" : "STEADY";
    const paceTone = paceLabel === "INCREASING" ? "g" : paceLabel === "SLOWING" ? "r" : paceLabel === "STEADY" ? "y" : "";
    const paceSub = paceVal != null
      ? `${paceVal > 0 ? "+" : ""}${paceVal.toFixed(1)}% annualized vs FY`
      : "annualized pace N/A";

    const roeLabel = m.roe_trend_label ? m.roe_trend_label.toUpperCase() : "–";
    const roeTone = roeLabel === "UP" ? "g" : roeLabel === "DOWN" ? "r" : "";
    const roeSub = m.roe_pct != null
      ? `${m.roe_pct.toFixed(1)}%${m.roe_diff_pp != null ? ` (${m.roe_diff_pp > 0 ? "+" : ""}${m.roe_diff_pp.toFixed(1)} pts)` : ""}`
      : "ROE N/A";

    const gLabel = String(m.guidance_label || "Not clear").toUpperCase();
    const gTone = gLabel.includes("YES") || gLabel.includes("RAISED") ? "g" : gLabel.includes("NO") || gLabel.includes("CUT") || gLabel.includes("LOWER") ? "r" : "";
    const gSub = m.guidance_reason || "keyword scan (no AI)";

    return `
      <div class="fd-tiles">
        <div class="fd-t">
          <p>Sales growth (quarter)</p>
          ${pill(salesTxt || "–", salesTone)}
          <small>${esc(salesSub)}</small>
        </div>
        <div class="fd-t">
          <p>Sales growth change</p>
          ${pill(accelLabel, accelTone)}
          <small>${esc(accelSub)}</small>
        </div>
        <div class="fd-t">
          <p>Operating leverage</p>
          ${pill(opLabel, opTone)}
          <small>${esc(opSub)}</small>
        </div>
        <div class="fd-t">
          <p>Sales pace (vs full year)</p>
          ${pill(paceLabel, paceTone)}
          <small>${esc(paceSub)}</small>
        </div>
        <div class="fd-t">
          <p>Return on equity</p>
          ${pill(roeLabel, roeTone)}
          <small>${esc(roeSub)}</small>
        </div>
        <div class="fd-t">
          <p>Guidance raised?</p>
          ${pill(gLabel, gTone)}
          <small>${esc(gSub)}</small>
        </div>
      </div>`;
  }

  function renderDetail(d) {
    if (!d) return "";
    const si = d.score_info || {};
    const ri = d.results_info || {};
    const starred = getStarred().has(String(d.symbol || "").toUpperCase());
    const peersCount = Math.max(0, (d.group_size || 1) - 1);

    const resultsLine = ri.is_announced
      ? `Next results: <b>${esc(ri.label)}</b> <span class="fd-tag red">Announced</span> ${ri.days_left != null ? `${ri.days_left} day${ri.days_left === 1 ? "" : "s"} left` : ""}`
      : `Next results: <b>by ${esc(ri.label || "N/A")}</b> <span class="fd-tag">SEBI deadline</span> date not announced${ri.days_left != null ? `, ${ri.days_left} days left` : ""}`;

    const breakdownHtml = (si.breakdown || []).map((b) =>
      `<span><b>${esc(b.metric)}:</b> ${b.points != null ? `${b.points}/${b.max_points}` : "excluded"} (${esc(b.detail || "")})</span>`
    ).join(" · ");

    const m = d.metrics || {};
    const hasTranscript = m.guidance_reason && !/no transcript/i.test(m.guidance_reason);

    return `
      <div class="fd-card">
        <div class="fd-hd">
          <div>
            <h3>${esc(d.name || d.symbol)}</h3>
            <p class="fd-sub">
              <b>${esc(d.symbol)}</b> compared with ${peersCount} listed peer${peersCount === 1 ? "" : "s"} (biggest by market cap) in ${esc(d.peer_group_label || d.industry || "Other")}.
              ${d.latest_quarter ? `Latest quarter ${esc(d.latest_quarter)}.` : ""}
              ${d.market_cap_cr != null ? `Market cap ${esc(fmtCrShort(d.market_cap_cr))}.` : ""}
            </p>
            <p class="fd-nr">${resultsLine}</p>
          </div>
          <div class="fd-rk">
            <b>#${esc(d.rank || "–")}</b>
            <span>of ${esc(d.group_size || "–")} &middot; score ${d.score != null ? `${d.score}/100` : "N/A"}</span>
          </div>
        </div>

        <div class="fd-acts">
          <button type="button" class="press fd-watch-btn${starred ? " starred" : ""}" id="fnWatchBtn" data-fn-star="${esc(d.symbol)}" aria-pressed="${starred ? "true" : "false"}">
            <span class="fd-star-ico" aria-hidden="true">${starred ? "&#9733;" : "&#9734;"}</span>
            <span>${starred ? "Watching" : "Watch"}</span>
          </button>
          <a href="https://www.screener.in/company/${encodeURIComponent(d.symbol)}/consolidated/" target="_blank" rel="noopener noreferrer">Screener &nearr;</a>
          <button type="button" class="press" id="fnChartBtn">Chart</button>
          <a href="https://www.tradingview.com/chart/?symbol=NSE%3A${encodeURIComponent(d.symbol)}" target="_blank" rel="noopener noreferrer">TradingView &nearr;</a>
        </div>

        ${renderTiles(d)}

        <div class="fd-viz">
          ${renderSortedBars("Sales growth, YoY", d.peers, "sales_yoy_pct")}
          ${renderSortedBars("Profit (PAT) growth, YoY", d.peers, "pat_yoy_pct")}
          ${renderMcapPie(d.peers)}
        </div>

        <div class="fd-tw fd-tw-peers">
          <table class="fd-tb fd-tb-peers">
            <thead>
              <tr class="fd-grp-row">
                <th colspan="4" class="fd-grp fd-grp-peer">Peer</th>
                <th colspan="5" class="fd-grp fd-grp-qtr">Quarterly Momentum</th>
                <th colspan="2" class="fd-grp fd-grp-fy">Full Year</th>
                <th colspan="3" class="fd-grp fd-grp-qual">Quality &amp; Scale</th>
              </tr>
              <tr>
                <th class="c col-rank">Rank</th>
                <th class="col-co">Company</th>
                <th class="r col-score" title="Weighted peer-relative score (0–100)">Score</th>
                <th class="c col-qtr">Quarter</th>
                <th class="r fd-bdr-l" title="Quarterly Sales YoY growth (%)">Sales YoY</th>
                <th class="r" title="Acceleration in quarterly sales growth (percentage points)">Growth chg</th>
                <th class="r" title="Quarterly PAT YoY growth (%)">PAT YoY</th>
                <th class="r" title="Operating leverage (PAT YoY minus Sales YoY in percentage points)">Op. lev</th>
                <th class="c" title="Operating margin expansion vs year-ago quarter">Margin</th>
                <th class="r fd-bdr-l" title="Full-year Sales YoY growth (%)">Sales FY</th>
                <th class="r" title="Full-year PAT YoY growth (%)">PAT FY</th>
                <th class="c fd-bdr-l" title="Return on equity trend &amp; latest level">ROE</th>
                <th class="c" title="Management guidance raised in latest transcript">Guide</th>
                <th class="r">Mcap (&#8377; Cr)</th>
              </tr>
            </thead>
            <tbody>
              ${(d.peers || []).map((p) => {
                const rankNum = Number(p.rank);
                const rankCls = rankNum === 1 ? "r1" : rankNum === 2 ? "r2" : rankNum === 3 ? "r3" : "";
                const scoreVal = p.score != null && !Number.isNaN(Number(p.score)) ? Number(p.score) : null;
                const scorePct = scoreVal != null ? Math.max(4, Math.min(100, scoreVal)) : 0;
                const scoreTone = scoreVal == null ? "m" : scoreVal >= 50 ? "g" : scoreVal >= 30 ? "y" : "r";

                const valChip = (txt, tone, sub) => {
                  if (txt == null) return `<span class="fd-v m">–</span>`;
                  const cls = tone === "g" ? "g" : tone === "r" ? "r" : tone === "y" ? "y" : "m";
                  return `<span class="fd-v ${cls}">${esc(txt)}</span>${sub ? `<small class="fd-v-sub">${esc(sub)}</small>` : ""}`;
                };
                const pctCell = (v, note) => {
                  const t = fmtPctText(v);
                  if (t == null) return valChip(null, "m");
                  const n = Number(v);
                  return valChip(t, n > 0 ? "g" : n < 0 ? "r" : "m", note);
                };

                const chgTxt = p.growth_accel_pp != null ? `${p.growth_accel_pp > 0 ? "+" : ""}${p.growth_accel_pp.toFixed(1)} pts` : null;
                const chgTone = p.growth_accel_pp == null ? "m" : p.growth_accel_pp > 0 ? "g" : p.growth_accel_pp < 0 ? "r" : "m";

                const levLbl = p.operating_leverage_label === "Turnaround" ? "TURNAROUND" : null;
                const levTxt = levLbl || (p.operating_leverage_pp != null ? `${p.operating_leverage_pp > 0 ? "+" : ""}${p.operating_leverage_pp.toFixed(1)} pts` : null);
                const levTone = levLbl ? "g" : p.operating_leverage_pp == null ? "m" : p.operating_leverage_pp > 0 ? "g" : p.operating_leverage_pp < 0 ? "r" : "m";

                const meLbl = p.margin_expanding_label ? String(p.margin_expanding_label).toUpperCase() : null;
                const meTone = meLbl === "YES" ? "g" : meLbl === "NO" ? "r" : "m";
                const meDiff = p.margin_diff_pp != null ? `${p.margin_diff_pp > 0 ? "+" : ""}${p.margin_diff_pp.toFixed(1)} pts` : null;
                const meHtml = meLbl
                  ? `<span class="fd-dual ${meTone}"><b>${meLbl === "YES" ? "▲" : meLbl === "NO" ? "▼" : ""} ${esc(meLbl)}</b>${meDiff ? `<em>${esc(meDiff)}</em>` : ""}</span>`
                  : `<span class="fd-v m">–</span>`;

                const patIsTurnaround = p.pat_yoy_note && /loss.*profit/i.test(p.pat_yoy_note);
                const patHtml = patIsTurnaround ? `<span class="fd-badge g">TURNAROUND</span>` : pctCell(p.pat_yoy_pct, p.pat_yoy_note);

                const roeT = p.roe_trend_label ? String(p.roe_trend_label).toUpperCase() : null;
                const roeTone = roeT === "UP" ? "g" : roeT === "DOWN" ? "r" : "m";
                const roeHtml = roeT || p.roe_pct != null
                  ? `<span class="fd-dual ${roeTone}">${roeT ? `<b>${roeT === "UP" ? "▲" : roeT === "DOWN" ? "▼" : ""} ${esc(roeT)}</b>` : ""}${p.roe_pct != null ? `<em>${esc(p.roe_pct.toFixed(1))}%</em>` : ""}</span>`
                  : `<span class="fd-v m">–</span>`;

                const gT = p.guidance_label && p.guidance_label !== "Not clear" ? String(p.guidance_label).toUpperCase() : null;
                const gTone = gT === "YES" ? "g" : gT === "NO" ? "r" : "m";
                const gHtml = gT ? `<span class="fd-badge ${gTone}">${esc(gT)}</span>` : `<span class="fd-v m">–</span>`;

                return `
                  <tr class="${p.is_target ? "me" : ""}" data-fn-pick="${esc(p.symbol)}" title="Open ${esc(p.symbol)} — ${esc(p.name || p.symbol)}">
                    <td class="c col-rank"><span class="fd-rk-b ${rankCls}">#${esc(p.rank)}</span></td>
                    <td class="co col-co"><b>${esc(p.symbol)}${p.is_target ? ` <i class="fd-me-dot" title="Selected stock">VIEWING</i>` : ""}</b><span title="${esc(p.name || p.symbol)}">${esc(p.name || p.symbol)}</span></td>
                    <td class="r col-score">
                      <div class="fd-sc-cell ${scoreTone}">
                        <b>${scoreVal != null ? esc(scoreVal) : "–"}</b>
                        ${scoreVal != null ? `<span class="fd-sc-track"><i style="width:${scorePct}%"></i></span>` : ""}
                      </div>
                    </td>
                    <td class="c col-qtr"><span class="fd-qtr">${esc(p.latest_quarter || "–")}</span></td>
                    <td class="r fd-bdr-l">${pctCell(p.sales_yoy_pct, p.sales_yoy_note)}</td>
                    <td class="r">${valChip(chgTxt, chgTone)}</td>
                    <td class="r">${patHtml}</td>
                    <td class="r">${valChip(levTxt, levTone)}</td>
                    <td class="c">${meHtml}</td>
                    <td class="r fd-bdr-l">${pctCell(p.fy_sales_yoy_pct)}</td>
                    <td class="r">${pctCell(p.fy_pat_yoy_pct, p.fy_pat_yoy_note)}</td>
                    <td class="c fd-bdr-l">${roeHtml}</td>
                    <td class="c">${gHtml}</td>
                    <td class="r fd-mono fd-mcap">${esc(fmtCrPlain(p.market_cap_cr))}</td>
                  </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>

        <p class="fd-how">
          <b>How the score is made (out of 100):</b> ${si.method === "weighted_peer_relative"
            ? "Weighted peer-relative score (Sales growth 25 + Sales growth chg 20 + Operating leverage 20 + ROE direction 20 + Guidance 15)."
            : "Equal weight across available metrics only."}
          Missing numbers are excluded, never treated as zero.
          Formula: <code class="fd-mono">${esc(si.formula || "N/A")}</code>.
          ${breakdownHtml ? `<span class="fd-how-bd">${breakdownHtml}</span>` : ""}
        </p>

        ${renderQuarterlyTable(d)}

        <div class="fd-cc">
          <h4>Concall key points</h4>
          <p class="fd-sub">From each company's latest official NSE transcript or presentation PDF (keyword-picked, no AI). Read the document before you act.</p>
          ${(d.peers || []).filter((p) => (p.concall_key_lines || []).length > 0).map((p) => `
            <div class="fd-ci${p.is_target ? " me" : ""}">
              <h5>
                <span><b>${esc(p.name || p.symbol)}</b> <span class="fd-tag">#${esc(p.rank)}</span></span>
                ${p.concall_url ? `<a href="${esc(p.concall_url)}" target="_blank" rel="noopener noreferrer">${esc(p.concall_label || "Transcript")} &nearr;</a>` : ""}
              </h5>
              <p class="gn">Key lines from the transcript, picked automatically:</p>
              <ul>${(p.concall_key_lines || []).map((ln) => `<li>&ldquo;${esc(ln)}&rdquo;</li>`).join("")}</ul>
            </div>`).join("")}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
            ${(d.peers || []).filter((p) => !(p.concall_key_lines || []).length).map((p) => {
              const url = p.concall_url || `https://www.screener.in/company/${encodeURIComponent(p.symbol)}/consolidated/#documents`;
              const lbl = p.concall_label ? `${p.concall_label} ↗` : "Documents ↗";
              return `<a class="fd-tag" href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;padding:4px 9px;"><b>${esc(p.symbol)}</b> #${esc(p.rank)} &middot; ${esc(lbl)}</a>`;
            }).join("")}
          </div>
          ${hasTranscript ? `
            <div class="fd-ci me" style="margin-top:10px;">
              <h5><span>${esc(d.name || d.symbol)} <span class="fd-tag">#${esc(d.rank)}</span></span></h5>
              <p class="gn"><b>${esc(m.guidance_label || "Not clear")}:</b> ${esc(m.guidance_reason)}</p>
            </div>` : ""}
        </div>

        <p class="fd-ft">
          Last updated: ${esc(d.updated_at_ist || "N/A")}.
          Quarterly numbers from ${d.quarters_source === "screener" ? "Screener.in (consolidated fallback where Yahoo Finance omitted a prior-year quarter)" : "Yahoo Finance (yfinance, consolidated where available)"}, cached at build time; no AI is used for guidance tags.
          Ranks compare numbers only and are not buy or sell calls. Education only, not investment advice, not SEBI-registered.
        </p>
      </div>`;
  }

  function renderWatchlistSection() {
    const starred = Array.from(getStarred()).sort();
    const map = indexedMap();
    return `
      <section class="fd-sec" id="fwatch">
        <div class="fd-sh">
          <h2>My watchlist <span class="fd-cnt">${starred.length || ""}</span></h2>
          <button type="button" class="fd-hide" data-fd-toggle="watch">${state.hideWatch ? "Show" : "Hide"}</button>
        </div>
        ${state.hideWatch ? "" : `
          <p class="fd-desc">The same list as the stars across TradeMatrix. Open a ready report right away.</p>
          <ul class="fd-wl">
            ${starred.length ? starred.map((sym) => {
              const info = map.get(sym);
              return `
                <li>
                  <b>${esc(sym)}</b>
                  <span>${info ? `${esc(info.industry || "Other")} · #${esc(info.rank)}/${esc(info.group_size)} · score ${info.score != null ? info.score : "N/A"}` : "Fundamental report not indexed yet"}</span>
                  ${info ? `<button type="button" class="go" data-fn-pick="${esc(sym)}" data-fn-scroll="1">Open</button>` : `<button type="button" data-fn-chart="${esc(sym)}">Chart</button>`}
                </li>`;
            }).join("") : `<li><span class="e">Tap Watch on a report (or the star next to a stock in the scans). Your list stays in this browser.</span></li>`}
          </ul>`}
      </section>`;
  }

  function renderReadySection() {
    const allSyms = (state.index && state.index.symbols) || [];
    return `
      <section class="fd-sec" id="fready">
        <div class="fd-sh">
          <h2>Reports ready <span class="fd-cnt">${allSyms.length}</span></h2>
          <button type="button" class="fd-hide" data-fd-toggle="ready">${state.hideReady ? "Show" : "Hide"}</button>
        </div>
        ${state.hideReady ? "" : `
          <p class="fd-desc">Pre-computed stocks you can open immediately. Every build updates cached figures without live browser scraping.</p>
          <div class="fd-chips">
            ${allSyms.map((s) => `<button type="button" class="${state.selected === s.symbol ? "active" : ""}" data-fn-pick="${esc(s.symbol)}" data-fn-scroll="1">${esc(s.symbol)}</button>`).join("")}
          </div>`}
      </section>`;
  }

  function renderAll(container) {
    const idx = state.index;
    const allSyms = (idx && idx.symbols) || [];
    const q = state.query.trim().toUpperCase();
    const matches = q
      ? allSyms.filter((s) =>
          s.symbol.includes(q) ||
          String(s.name || "").toUpperCase().includes(q) ||
          String(s.industry || "").toUpperCase().includes(q)
        )
      : [];

    container.innerHTML = `
      <div class="fd-wrap">
        <section class="fd-sec" id="fsearch">
          <div class="fd-sh">
            <h2>Find fundamentals</h2>
            <button type="button" class="fd-hide" data-fd-toggle="search">${state.hideSearch ? "Show" : "Hide"}</button>
          </div>
          ${state.hideSearch ? "" : `
            <p class="fd-disc">
              <b>How to read the rank:</b> each stock is compared with the 6 biggest listed companies in its industry (by market cap).
              <b>Ranks compare numbers only and are not buy or sell calls.</b> Education only, not investment advice, not SEBI-registered.
            </p>
            <form class="fd-sf" id="fnSearchForm">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.4" y2="16.4"></line></svg>
              <input type="search" id="fnSearchInput" placeholder="Search symbol, company or industry (e.g. PGIL, DIVISLAB, HAL)..." value="${esc(state.query)}" autocomplete="off" />
              <button type="submit">Search</button>
            </form>
            ${state.indexError ? `<p class="fd-msg fd-err">Could not load fundamentals index (${esc(state.indexError)}).</p>` : ""}
            ${q ? `
              <div class="fd-pick">
                ${matches.length ? matches.slice(0, 12).map((s) => `
                  <button type="button" data-fn-pick="${esc(s.symbol)}">
                    <b>${esc(s.symbol)}</b>
                    <span>${esc(s.industry || "")}</span>
                    <i>${s.score != null ? `score ${s.score}` : ""}</i>
                  </button>`).join("") : `<span class="fd-msg">No matching indexed symbols for "${esc(state.query)}".</span>`}
              </div>` : ""}
          `}
          <div id="fd_out">
            ${state.loading ? `<div class="fd-card"><p class="fd-sub">Loading fundamentals for <b>${esc(state.selected)}</b>…</p></div>` : ""}
            ${state.error ? `<div class="fd-none"><h3>Report not ready</h3><p class="fd-msg fd-err">${esc(state.error)}</p></div>` : ""}
            ${!state.loading && !state.error && state.detail ? renderDetail(state.detail) : ""}
            ${!state.loading && !state.error && !state.detail ? `<div class="fd-none"><h3>Pick a stock</h3><p class="fd-sub">Search above or tap any stock under Reports ready to view peer rankings, charts, and quarterly numbers.</p></div>` : ""}
          </div>
        </section>

        ${renderWatchlistSection()}
        ${renderReadySection()}

        <p class="fd-ft">
          Source: Yahoo Finance (yfinance) cached at build time · Last updated: ${esc((idx && idx.updated_at_ist) || "N/A")}.
          Education only, not investment advice, not SEBI-registered.
        </p>
      </div>
    `;

    container.querySelector("#fnSearchInput")?.addEventListener("input", (e) => {
      state.query = e.target.value;
      const pos = e.target.selectionStart;
      renderAll(container);
      const next = container.querySelector("#fnSearchInput");
      if (next) {
        next.focus();
        try { next.setSelectionRange(pos, pos); } catch (_) {}
      }
    });

    container.querySelector("#fnSearchForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = state.query.trim().toUpperCase();
      if (!raw) return;
      const exact = allSyms.find((s) => s.symbol === raw);
      const target = exact ? exact.symbol : (matches[0] ? matches[0].symbol : raw);
      loadSymbol(container, target);
    });

    container.querySelectorAll("[data-fn-pick]").forEach((el) => {
      el.addEventListener("click", () => {
        const sym = el.getAttribute("data-fn-pick");
        const shouldScroll = el.getAttribute("data-fn-scroll") === "1";
        if (sym) loadSymbol(container, sym, { scroll: shouldScroll });
      });
    });

    container.querySelectorAll("[data-fn-chart]").forEach((el) => {
      el.addEventListener("click", () => {
        const sym = el.getAttribute("data-fn-chart");
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });

    container.querySelectorAll("[data-fd-toggle]").forEach((el) => {
      el.addEventListener("click", () => {
        const which = el.getAttribute("data-fd-toggle");
        if (which === "search") state.hideSearch = !state.hideSearch;
        else if (which === "watch") state.hideWatch = !state.hideWatch;
        else if (which === "ready") state.hideReady = !state.hideReady;
        renderAll(container);
      });
    });

    container.querySelector("#fnWatchBtn")?.addEventListener("click", (e) => {
      const sym = e.currentTarget.getAttribute("data-fn-star");
      toggleStar(sym);
      renderAll(container);
    });

    container.querySelector("#fnChartBtn")?.addEventListener("click", () => {
      if (state.detail && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
        window.TightCoilApp.selectSymbol(state.detail.symbol, "1d");
      }
    });
  }

  window.TightCoilFundamentals = {
    async render(container, opts) {
      if (!container) return;
      await ensureIndex();
      const wanted = opts && opts.symbol ? String(opts.symbol).toUpperCase() : null;
      if (wanted && wanted !== state.selected) {
        await loadSymbol(container, wanted);
        return;
      }
      if (!state.selected && state.index && state.index.symbols && state.index.symbols.length) {
        const syms = state.index.symbols;
        const def = syms.find((s) => s.symbol === "PGIL") || syms.find((s) => s.symbol === "DIVISLAB") || syms[0];
        await loadSymbol(container, def.symbol);
        return;
      }
      renderAll(container);
    },
    loadSymbol(container, sym) {
      return loadSymbol(container, sym);
    },
  };
})();
