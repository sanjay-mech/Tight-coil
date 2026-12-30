(function () {
  "use strict";

  const JOURNAL_KEY = "tightcoil-journal";
  const HOLDINGS_KEY = "tightcoil-holdings";

  function app() {
    return window.TightCoilApp;
  }

  function esc(v) {
    return app() ? app().esc(v) : String(v ?? "");
  }

  function fmtNum(v, d = 2) {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtNum(v, d);
    return app() ? app().fmtNum(v, d) : (v == null || !Number.isFinite(Number(v)) ? "\u2014" : Number(v).toFixed(d));
  }

  function fmtPct(v) {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtPct(v, 2);
    if (app() && typeof app().fmtPct === "function") return app().fmtPct(v);
    const n = Number(v);
    if (!Number.isFinite(n)) return "\u2014";
    return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
  }

  function fmtScore(v, d = 0, suffix = "") {
    if (window.TightCoilFormatters) return window.TightCoilFormatters.fmtScore(v, d, suffix);
    const n = v == null || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? `${n.toFixed(d)}${suffix}` : "\u2014";
  }

  const localState = {
    activeView: "sectors",
    sectorFocus: "",
    sessionsWindow: 125,
    indicesPage: 1,
    indicesSort: { key: "rank", dir: "asc" },
    swingTab: "daily",
    swingSectorFilter: "",
    swingTop7Only: false,
    swingHighlightSymbol: "",
    journalFilter: "ALL",
    journalEditingId: null,
    finderPage: 1,
    finderRsMin: 0,
    finderNear52: 100,
    finderSector: "ALL",
    finderSetupOnly: false,
    finderSort: { key: "rs", dir: "desc" },
    rrgInstance: null,
  };

  function normSector(s) {
    return String(s || "").trim().toLowerCase().replace(/^nifty\s+/, "");
  }

  function sectorsMatch(a, b) {
    if (!a || !b) return false;
    const na = normSector(a);
    const nb = normSector(b);
    return na === nb || na.includes(nb) || nb.includes(na);
  }

  function renderErrorCard(host, title, message, onRetry) {
    if (!host) return;
    host.innerHTML = `
      <div class="sec-block">
        <div class="empty-state-box">
          <strong>${esc(title)}</strong>
          <div>${esc(message || "Network or file read error.")}</div>
          <div style="margin-top:10px;"><button type="button" class="press btn-sm" id="sdRetryBtn">Retry</button></div>
        </div>
      </div>`;
    host.querySelector("#sdRetryBtn")?.addEventListener("click", onRetry);
  }

  function starBtnHtml(sym) {
    const s = String(sym || "").toUpperCase();
    const on = app()?.isStarred?.(s);
    return `<button type="button" class="star-btn${on ? " starred" : ""}" data-sd-star="${esc(s)}" aria-pressed="${on ? "true" : "false"}" aria-label="Star ${esc(s)}">${on ? "&#9733;" : "&#9734;"}</button>`;
  }

  function wireSdInteractive(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll("[data-sd-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sym = btn.getAttribute("data-sd-star");
        app()?.toggleStar?.(sym);
      });
    });
    rootEl.querySelectorAll("[data-sd-sym]").forEach((el) => {
      const open = (e) => {
        if (e.target.closest("[data-sd-star]") || e.target.closest("a")) return;
        const sym = el.getAttribute("data-sd-sym");
        const tf = el.getAttribute("data-sd-tf") || "1d";
        if (sym) app()?.selectSymbol?.(sym, tf);
      };
      el.addEventListener("click", open);
      if (el.tagName === "TR" || el.getAttribute("tabindex") === "0") {
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); }
        });
      }
    });
  }

  // =========================================================================
  // 1. SECTORS VIEW (Market Read, Last Sessions, Top 7, High/Low, All Indices)
  // =========================================================================
  async function renderSectorsView(host, opts) {
    if (opts && typeof opts.sectorFocus === "string") {
      localState.sectorFocus = opts.sectorFocus;
    }
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading sectors, market breadth, and NSE index rankings...</div></div>`;
    }

    let readData, sessionsData, sectorsData, highsData, indicesData, flowData, rsData, bandsData, subsectorsData;
    try {
      [readData, sessionsData, sectorsData, highsData, indicesData, flowData, rsData, bandsData, subsectorsData] = await Promise.all([
        app().fetchSectorJson("read"),
        app().fetchSectorJson("sessions"),
        app().fetchSectorJson("sectors"),
        app().fetchSectorJson("highs-lows"),
        app().fetchSectorJson("indices"),
        app().fetchSectorJson("flow").catch(() => null),
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("price_bands").catch(() => null),
        app().fetchSectorJson("subsectors").catch(() => null),
      ]);
    } catch (err) {
      renderErrorCard(host, "Couldn't load Sector data", err.message, () => {
        ["read", "sessions", "sectors", "highs-lows", "indices"].forEach((k) => app().fetchSectorJson(k, true).catch(() => {}));
        renderSectorsView(host, opts);
      });
      return;
    }

    const norm = (s) => String(s || "").trim().toLowerCase();
    const sectorsMatch = (a, b) => {
      const na = norm(a).replace(/^nifty\s+/, "");
      const nb = norm(b).replace(/^nifty\s+/, "");
      return Boolean(na && nb && (na === nb || na.includes(nb) || nb.includes(na)));
    };

    function formatSupportSentence(rawText, rawLevel) {
      const txt = String(rawText || "").trim();
      const lvl = String(rawLevel || "").trim().toLowerCase();
      if (/some,\s*part of/i.test(txt)) return "some of the group is in an uptrend";
      if (/strong,\s*most of/i.test(txt)) return "strong \u2014 most of the group is in an uptrend";
      if (/weak/i.test(txt) || lvl === "weak") return txt ? txt.replace(/,\s*/g, " \u2014 ") : "weak \u2014 limited uptrend participation";
      if (txt) return txt.replace(/,\s*/g, " \u2014 ");
      if (lvl === "strong") return "strong \u2014 most of the group is in an uptrend";
      if (lvl === "some") return "some of the group is in an uptrend";
      return "neutral participation";
    }

    function sortRankedDeterministic(rows) {
      const sorted = (rows || []).slice().sort((a, b) => {
        const scA = a.score != null && Number.isFinite(Number(a.score)) ? Number(a.score) : -1e9;
        const scB = b.score != null && Number.isFinite(Number(b.score)) ? Number(b.score) : -1e9;
        if (scB !== scA) return scB - scA;
        const mA = a.ret_1m_pct != null && Number.isFinite(Number(a.ret_1m_pct)) ? Number(a.ret_1m_pct) : -1e9;
        const mB = b.ret_1m_pct != null && Number.isFinite(Number(b.ret_1m_pct)) ? Number(b.ret_1m_pct) : -1e9;
        if (mB !== mA) return mB - mA;
        const wA = a.ret_1w_pct != null && Number.isFinite(Number(a.ret_1w_pct)) ? Number(a.ret_1w_pct) : -1e9;
        const wB = b.ret_1w_pct != null && Number.isFinite(Number(b.ret_1w_pct)) ? Number(b.ret_1w_pct) : -1e9;
        if (wB !== wA) return wB - wA;
        return String(a.sector || "").toLowerCase().localeCompare(String(b.sector || "").toLowerCase());
      });
      return sorted.map((item, i) => ({ ...item, rank: i + 1 }));
    }

    const focus = localState.sectorFocus;
    const verdict = String(readData.verdict || "MIXED").toUpperCase();
    const verdictCls = (verdict === "BULLISH" || verdict === "BROAD STRENGTH" || verdict === "HEALTHY, IMPROVING")
      ? "bg-mint"
      : (verdict === "BEARISH" || verdict === "SOFT" || verdict === "BROAD WEAKNESS")
      ? "bg-coral"
      : "bg-yellow";
    const today = readData.today || {};
    const sectorMap = app()?.getSectorMap?.() || null;
    const indToSec = (sectorMap && sectorMap.industries) || {};
    const getParentSec = (indName, fallback) => {
      if (fallback && fallback !== "Other") return fallback;
      const key = Object.keys(indToSec).find((k) => k.toLowerCase() === String(indName || "").toLowerCase());
      return (key && indToSec[key]) || fallback || "Other";
    };

    const topList = sortRankedDeterministic(sectorsData.top_sectors || []);
    const filteredTop = focus ? topList.filter((s) => sectorsMatch(s.sector, focus)) : topList;
    const displayTop = filteredTop;
    const normIndices = sortRankedDeterministic(indicesData.indices || []);

    const horizons = highsData.horizons || [];
    const hlHtml = horizons.map((h) => {
      const hi = Number(h.highs || 0);
      const lo = Number(h.lows || 0);
      const tot = Math.max(1, hi + lo);
      const hiPct = Math.round((hi / tot) * 100);
      const loPct = 100 - hiPct;
      const net = Number(h.net || 0);
      return `
        <div class="sd-hl-row">
          <div class="sd-hl-meta">
            <strong>${esc(h.period)} Highs vs Lows</strong>
            <span><strong class="pos">${hi}</strong> Highs &middot; <strong class="neg">${lo}</strong> Lows &middot; Net <strong class="${net >= 0 ? "pos" : "neg"}">${net > 0 ? "+" : ""}${net}</strong> <small class="hint">(prev ${h.yday_net > 0 ? "+" : ""}${h.yday_net})</small></span>
          </div>
          <div class="sd-hl-bar" aria-label="${esc(h.period)} highs ${hi} vs lows ${lo}">
            <div class="sd-hl-hi" style="width:${hiPct}%"></div>
            <div class="sd-hl-lo" style="width:${loPct}%"></div>
          </div>
        </div>`;
    }).join("");

    // Last sessions squares (strictly chronological oldest -> newest ending at latest trading session)
    const allSessions = ((sessionsData && sessionsData.sessions) || [])
      .slice()
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const winN = localState.sessionsWindow === 250 ? 250 : 125;
    const sliceSess = allSessions.slice(-winN);
    const sessRangeText = sliceSess.length ? `${sliceSess[0].date} \u2192 ${sliceSess[sliceSess.length - 1].date}` : "";
    const latestSess = sliceSess.length ? sliceSess[sliceSess.length - 1] : null;
    const fmtSessTip = (s) => `${s.date}: ${s.read || "thrust only"}${s.p50 != null ? ` \u00b7 >50DMA ${Number(s.p50).toFixed(1)}%` : ""}${s.thrust != null ? ` \u00b7 Thrust ${s.thrust}` : ""}`;
    const sessHtml = sliceSess.map((s) => {
      const rd = String(s.read || "").trim().toLowerCase();
      let cls = "sd-sq-none";
      if (rd === "strength" || rd === "healthy" || rd === "bullish") cls = "sd-sq-bull";
      else if (rd === "weak" || rd === "soft" || rd === "bearish") cls = "sd-sq-bear";
      else if (rd === "mixed") cls = "sd-sq-mix";
      const tip = fmtSessTip(s);
      return `<button type="button" class="sd-sess-sq ${cls}" title="${esc(tip)}" aria-label="${esc(tip)}" data-sess-tip="${esc(tip)}"></button>`;
    }).join("");

    // Build Sector Plan (Ready / Watchlist / Avoid) matching market read + leader strength + rank delta
    const marketReadStr = String(readData?.label || readData?.read || readData?.status || "").trim().toLowerCase();
    const isCashMarket = /bear|weak|cash|soft|risk.?off|danger/.test(marketReadStr);
    const planReady = [];
    const planWatch = [];
    const planAvoid = [];
    const planSeen = new Set();

    (sectorsData.top_sectors || []).forEach((s) => {
      const name = String(s.sector || "").trim();
      if (!name || planSeen.has(name.toLowerCase())) return;
      planSeen.add(name.toLowerCase());
      const leaders = Number(s.leaders_passed || 0);
      const sup = String(s.support_level || "").toLowerCase();
      const delta = Number(s.rank_delta || 0);
      const rk = Number(s.rank || 0);
      const prevRk = Number(s.prev_rank || (rk && delta ? rk + delta : 0));

      if (delta <= -2 && prevRk > rk) {
        planAvoid.push({ name, reason: `money moving out (fell from No. ${prevRk} to No. ${rk})` });
      } else if (leaders >= 3 && sup !== "thin" && sup !== "weak") {
        if (isCashMarket) {
          planWatch.push({ name, reason: "set up, but the market says stay in cash" });
        } else {
          planReady.push({ name, reason: `${leaders} leaders & strong trend support` });
        }
      } else if (leaders >= 3 && (sup === "thin" || sup === "weak")) {
        planWatch.push({ name, reason: "only a few stocks are moving, the rest of the group is weak" });
      } else if (leaders === 2) {
        planWatch.push({ name, reason: "getting ready: one more leader and it turns hot" });
      } else if (leaders < 2 && Number(s.ret_1m_pct || 0) < 0) {
        planAvoid.push({ name, reason: "fading: its few leaders are losing ground" });
      } else {
        planWatch.push({ name, reason: "only a few stocks are moving, the rest of the group is weak" });
      }
    });

    // Add 1–2 fading/weak sectors from full index ranking if Avoid is sparse
    if (planAvoid.length < 2) {
      const weakIdx = (normIndices || [])
        .filter((x) => x.sector && !planSeen.has(String(x.sector).toLowerCase()))
        .filter((x) => Number(x.ret_1m_pct || 0) < -3 || Number(x.rank_delta || 0) <= -3)
        .sort((a, b) => Number(a.ret_1m_pct || 0) - Number(b.ret_1m_pct || 0));
      for (const w of weakIdx) {
        if (planAvoid.length >= 3) break;
        const nm = String(w.sector).trim();
        planSeen.add(nm.toLowerCase());
        const d = Number(w.rank_delta || 0);
        const reason = d <= -3
          ? `money moving out (dropped ${Math.abs(d)} places)`
          : "fading: its few leaders are losing ground";
        planAvoid.push({ name: nm, reason });
      }
    }

    const renderPlanItems = (items) => items.map((it) => `
      <button type="button" class="sd-plan-item" data-plan-sec="${esc(it.name)}">
        <strong>${esc(it.name)}</strong>
        <span>${esc(it.reason)}</span>
      </button>
    `).join("");

    const sectorPlanHtml = `
      <section class="sec-block" id="sdSectorPlanSection">
        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTOR PLAN</div>
            <h2 class="sec-title">Sector plan</h2>
          </div>
        </div>
        <div class="sd-plan-grid">
          <div class="sd-plan-col is-ready">
            <div class="sd-plan-col-head">&#10003; Ready</div>
            ${planReady.length
              ? renderPlanItems(planReady)
              : `<p class="sd-plan-empty">${isCashMarket ? "None today: the market says Stay in cash. Keep the watchlist ready." : "None fully ready today. Watch the list below."}</p>`}
          </div>
          <div class="sd-plan-col is-watch">
            <div class="sd-plan-col-head">&#9670; Watchlist</div>
            ${planWatch.length
              ? renderPlanItems(planWatch)
              : `<p class="sd-plan-empty">No sectors on watchlist right now.</p>`}
          </div>
          <div class="sd-plan-col is-avoid">
            <div class="sd-plan-col-head">&times; Avoid</div>
            ${planAvoid.length
              ? renderPlanItems(planAvoid)
              : `<p class="sd-plan-empty">No major fading sectors flagged today.</p>`}
          </div>
        </div>
      </section>
    `;

    // Top 7 Industry cards (rank badge + editorial body + score bar, click Industry to filter Scanner)
    const topCardsHtml = displayTop.map((sec) => {
      const delta = Number(sec.rank_delta || 0);
      const dStr = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : "=";
      const dSym = delta > 0 ? `▲${delta}` : delta < 0 ? `▼${Math.abs(delta)}` : "=";
      const dCls = delta > 0 ? "pos" : delta < 0 ? "neg" : "";
      const parentSec = getParentSec(sec.sector, sec.parent_sector);
      const scNum = Number(sec.score);
      const scClamped = Number.isFinite(scNum) ? Math.max(0, Math.min(100, scNum)) : 0;
      const scFmt = Number.isInteger(scNum) ? String(scNum) : fmtNum(scNum, 2);
      const rankNum = Number(sec.rank);
      const rkCls = rankNum === 1 ? "sd-rk sd-rk-1" : rankNum <= 3 ? "sd-rk sd-rk-top" : "sd-rk";
      const streakTxt = String(sec.streak || "").trim();
      const trendTxt = formatSupportSentence(sec.support_text, sec.support_level);

      const rsStocksMap = (rsData && rsData.stocks) || {};
      const bandsMap = (bandsData && bandsData.bands) || {};
      const fmtRsBadge = (sym) => {
        const up = String(sym || "").toUpperCase();
        const rv = rsStocksMap[up] && rsStocksMap[up].rs != null ? Number(rsStocksMap[up].rs) : null;
        if (rv == null || !Number.isFinite(rv)) return "";
        const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
        return `<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`;
      };
      const fmtCktBadge = (sym) => {
        const up = String(sym || "").toUpperCase();
        if (!(up in bandsMap)) return "";
        const b = Number(bandsMap[up]);
        if (b === 0) return `<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`;
        if (Number.isFinite(b) && b > 0) return `<span class="tc-ckt-badge">Ckt ${b}%</span>`;
        return "";
      };

      const stocksRows = (sec.stocks || []).map((st) => {
        const d1 = Number(st.ret_1d_pct);
        const w1 = Number(st.ret_1w_pct);
        const fh = Number(st.from_high_pct);
        const toCr = st.turnover_cr != null && Number.isFinite(Number(st.turnover_cr)) ? Math.round(Number(st.turnover_cr)).toLocaleString("en-IN") : "—";
        const tag = String(st.tag || "").trim();
        const tagHtml = tag ? ` <span class="sd-leader-tag sd-ltag-${esc(tag)}">${esc(tag)}</span>` : "";
        return `
        <tr class="sd-stock-tr" data-sd-sym="${esc(st.sym)}" tabindex="0" role="button" aria-label="Inspect ${esc(st.sym)}">
          <td class="sd-st-sym">${starBtnHtml(st.sym)}<strong>${esc(st.sym)}</strong> ${fmtRsBadge(st.sym)} ${fmtCktBadge(st.sym)}${tagHtml}</td>
          <td class="r num ${d1 >= 0 ? "pos" : "neg"}">${d1 >= 0 ? "+" : ""}${fmtNum(d1, 1)}%</td>
          <td class="r num ${w1 >= 0 ? "pos" : "neg"}">${w1 >= 0 ? "+" : ""}${fmtNum(w1, 1)}%</td>
          <td class="r num hint">${fmtNum(fh, 1)}%</td>
          <td class="r num hint">${esc(toCr)}</td>
        </tr>`;
      }).join("");
      const leaderPillsHtml = (sec.stocks || []).length ? `
        <div class="sd-leader-pills" aria-label="Leaders">
          <span class="hint" style="font-size:12px;">Leaders</span>
          ${(sec.stocks || []).map((st) => {
            const tag = String(st.tag || "").trim();
            return `<button type="button" class="press sd-leader-pill" data-sd-sym="${esc(st.sym)}"><strong>${esc(st.sym)}</strong>${st.is_new ? '<span class="tc-new-badge">NEW</span>' : ""}${fmtRsBadge(st.sym)}${fmtCktBadge(st.sym)}${tag ? ` <span class="hint">${esc(tag)}</span>` : ""}</button>`;
          }).join("")}
        </div>` : "";
      const stocksHtml = stocksRows ? `
        <div class="table-scroll">
          <table class="sd-leaders-tbl">
            <thead><tr><th>Stock</th><th class="r">1D</th><th class="r">1W</th><th class="r">From High</th><th class="r">&#8377; Cr</th></tr></thead>
            <tbody>${stocksRows}</tbody>
          </table>
        </div>` : '<div class="hint">No leader breakdown listed.</div>';

      return `
        <article class="card-frame sd-sector-card${focus && sectorsMatch(sec.sector, focus) ? " sd-card-focused" : ""}">
          <div class="sd-top-row">
            <div class="sd-rk-col">
              <div class="${rkCls}" aria-label="Rank ${esc(sec.rank)}">${esc(sec.rank)}</div>
              <div class="sd-rk-delta num ${dCls}" title="Rank change vs previous session (${esc(dStr)})">${esc(dSym)}</div>
            </div>
            <div class="sd-top-body">
              <div class="sd-top-head">
                <div class="sd-top-title-wrap">
                  <h3 class="sd-sc-title">
                    <button type="button" class="sd-ind-title-btn" data-filter-ind="${esc(sec.sector)}" title="Click to filter Tight-Coil Scanner to Industry: ${esc(sec.sector)}">${esc(sec.sector)}</button>
                  </h3>
                  <div class="sd-top-badges">
                    <span class="idx-chip bg-cyan" title="Broad parent Sector">Sector: ${esc(parentSec)}</span>
                    ${streakTxt ? `<span class="sd-streak-pill num">${esc(streakTxt)}</span>` : ""}
                  </div>
                </div>
                <button type="button" class="press btn-sm sd-swing-btn" data-sec-swing="${esc(sec.sector)}">Swing Setups &rarr;</button>
              </div>
              <div class="sd-top-stats num">
                <span><strong>${esc(sec.leaders_passed)}/${esc(sec.leaders_total)}</strong> momentum leaders</span>
                <span><strong>${esc(sec.near_52w_count)}/${esc(sec.near_52w_total)}</strong> near 52W high</span>
                <span><strong>${esc(sec.in_setup_count)}</strong> in a setup${sectorsData.score_version === "v2" ? " (tight or pullback)" : ""}</span>
                <span class="${Number(sec.ret_1d_pct) >= 0 ? "pos" : "neg"}">1D <strong>${Number(sec.ret_1d_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1d_pct, 1)}%</strong></span>
                <span class="${Number(sec.ret_1w_pct) >= 0 ? "pos" : "neg"}">1W <strong>${Number(sec.ret_1w_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1w_pct, 1)}%</strong></span>
                <span class="${Number(sec.ret_1m_pct) >= 0 ? "pos" : "neg"}">1M <strong>${Number(sec.ret_1m_pct) >= 0 ? "+" : ""}${fmtNum(sec.ret_1m_pct, 1)}%</strong></span>
              </div>
              <div class="sd-top-support hint">Support: <strong>${esc(trendTxt)}</strong></div>
              ${leaderPillsHtml}
              <details class="sd-top-leaders">
                <summary class="sd-top-leaders-sum label-mono">Strongest Leaders (${(sec.stocks || []).length})</summary>
                <div class="sd-sc-stocks">
                  ${stocksHtml}
                </div>
              </details>
            </div>
            <div class="sd-top-score">
              <div class="sd-score-track" role="progressbar" aria-label="Sector score ${esc(scFmt)} out of 100" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${esc(Math.round(scClamped))}">
                <div class="sd-score-fill${rankNum === 1 ? " is-lead" : ""}" style="width:${scClamped}%"></div>
              </div>
              <div class="sd-score-val num">${esc(scFmt)}</div>
            </div>
          </div>
        </article>`;
    }).join("");

    const subRsMap = (rsData && rsData.stocks) || {};
    const subBandsMap = (bandsData && bandsData.bands) || {};
    const subRsPill = (sym) => {
      const up = String(sym || "").toUpperCase();
      const rv = subRsMap[up] && subRsMap[up].rs != null ? Number(subRsMap[up].rs) : null;
      if (rv == null || !Number.isFinite(rv)) return "";
      const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
      return `<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`;
    };
    const subCktPill = (sym) => {
      const up = String(sym || "").toUpperCase();
      if (!(up in subBandsMap)) return "";
      const b = Number(subBandsMap[up]);
      if (b === 0) return `<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`;
      if (Number.isFinite(b) && b > 0) return `<span class="tc-ckt-badge">Ckt ${b}%</span>`;
      return "";
    };
    const subSectorsList = (subsectorsData && subsectorsData.sectors) || [];
    const subFiltered = focus ? subSectorsList.filter((s) => sectorsMatch(s.sector, focus)) : subSectorsList;
    const subGridHtml = subFiltered.length ? `
      <section class="sec-block" id="sdSubsectorsSection">
        <div class="sec-head">
          <div>
            <div class="eyebrow">SUB-SECTORS &middot; TOP 3 PARTS PER SECTOR</div>
            <h2 class="sec-title">Strongest sub-sectors inside the Top 7</h2>
            <p class="hint">Top 3 parts inside each leading sector ranked by RS strength, &gt;50-DMA breadth, and typical 1-month move (median).</p>
          </div>
        </div>
        <div class="sd-subsec-grid">
          ${subFiltered.map((sec) => `
            <article class="card-frame sd-subsec-card">
              <div class="sd-subsec-head">
                <span class="sd-subsec-rk">#${esc(sec.rank)}</span>
                <div>
                  <h3 class="sd-subsec-title">${esc(sec.sector)}</h3>
                  <div class="hint" style="font-size:12px;">Strongest parts of this sector</div>
                </div>
              </div>
              ${sec.single_part ? `<div class="hint" style="font-size:12px;margin:4px 0 8px;">All stocks in this sector do the same kind of business, so it is not split further.</div>` : ""}
              <div class="sd-subsec-parts">
                ${(sec.parts || []).map((p) => {
                  const sc = Math.max(0, Math.min(100, Number(p.score || 0)));
                  const barCls = sc >= 70 ? "is-hi" : sc >= 50 ? "is-mid" : "is-lo";
                  const m1 = Number(p.median_1m_pct || 0);
                  return `
                    <div class="sd-subsec-part">
                      <div class="sd-subsec-part-row">
                        <span class="sd-subsec-pnum">${esc(p.rank)}</span>
                        <strong class="sd-subsec-pname">${esc(p.name)}</strong>
                        <span class="sd-subsec-1m num ${m1 >= 0 ? "pos" : "neg"}">1M ${m1 >= 0 ? "+" : ""}${fmtNum(m1, 1)}%</span>
                      </div>
                      <div class="sd-subsec-bar-row">
                        <div class="sd-subsec-bar"><i class="${barCls}" style="width:${sc}%"></i></div>
                        <strong class="num" style="font-size:13px;">${esc(p.score)}</strong>
                      </div>
                      <div class="sd-subsec-pills">
                        ${(p.stocks || []).map((st) => `
                          <button type="button" class="press sd-leader-pill" data-sd-sym="${esc(st.sym)}"><strong>${esc(st.sym)}</strong>${st.is_new ? '<span class="tc-new-badge">NEW</span>' : ""}${subRsPill(st.sym)}${subCktPill(st.sym)}</button>
                        `).join("")}
                      </div>
                    </div>`;
                }).join("")}
              </div>
            </article>`).join("")}
        </div>
      </section>` : "";

    const hasNifty = readData.nifty_pct_from_high != null && Number.isFinite(Number(readData.nifty_pct_from_high));
    const trackedN = Number(readData.total_stocks || 0);
    const trackedFmt = trackedN ? `${trackedN.toLocaleString("en-IN")} tracked` : "Sectors";
    const isSecStale = (dStr) => {
      const fn = window.TightCoilAlerts && window.TightCoilAlerts.countTradingDaysSince;
      return typeof fn === "function" && dStr ? fn(dStr) > 1 : false;
    };
    const basisTag = (opts) => (window.TightCoilStatusBadge && typeof window.TightCoilStatusBadge.formatBreadthBasisTag === "function")
      ? window.TightCoilStatusBadge.formatBreadthBasisTag({ ...opts, isStale: opts && opts.isStale != null ? opts.isStale : isSecStale(opts && opts.asOf) })
      : `${(opts && opts.basis === "intraday") ? "Intraday-basis" : "Close-basis"} \u00b7 FINAL as of ${(opts && opts.asOf) || "-"}`;
    const readBasisLabel = basisTag({ asOf: readData.asof || "-", basis: readData.basis || "close", state: readData.state });
    const hlBasisLabel = basisTag({ asOf: highsData.asof || readData.asof || "-", basis: highsData.basis || "close", state: highsData.state });

    host.innerHTML = `
      ${focus ? `
        <div class="sd-filter-banner">
          <span>Focused on Industry: <strong>${esc(focus)}</strong></span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="press btn-sm" id="sdClearSecFocusBtn">Show All Industries</button>
            <button type="button" class="press btn-sm" id="sdFilterFocusScannerBtn">Filter Scanner to ${esc(focus)}</button>
            <button type="button" class="press btn-sm" id="sdJumpFocusSwingBtn">View Swing Setups for ${esc(focus)} &rarr;</button>
          </div>
        </div>` : ""}

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">SECTORS BREADTH &middot; ${esc(trackedFmt.toUpperCase())} &middot; ${esc(readBasisLabel.toUpperCase())}</div>
            <h2 class="sec-title">Market Read: <span class="idx-chip ${verdictCls}">${esc(verdict)}</span></h2>
            <p class="hint">${esc(readData.summary_text || `Evaluating ${trackedFmt} NSE stocks (separate from Tight-Coil scanner universe).`)} (EOD close-basis, refreshed after close in IST.)</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="sdGoRotationBtn">Rotation (RRG) &rarr;</button>
            <button type="button" class="press btn-sm" id="sdGoSwingBtn">Swing Setups &rarr;</button>
          </div>
        </div>

        <div id="market-read" data-src="market-read.json" style="margin-bottom:14px;"></div>

        <div class="bento-grid ${hasNifty ? "sd-bento-4" : "sd-bento-3"}">
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">&gt; 50-DMA Breadth</span><span class="bento-tag bg-mint">BREADTH</span></div><div class="bento-val">${fmtNum(today.p50, 1)}%</div><div class="bento-sub">${esc(trackedFmt)} (Sectors)</div></div>
          ${hasNifty ? `<div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Nifty vs 52W High</span><span class="bento-tag bg-cyan">INDEX</span></div><div class="bento-val">${fmtNum(readData.nifty_pct_from_high, 1)}%</div><div class="bento-sub">Distance from 52W peak</div></div>` : ""}
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Fresh 52W Highs</span><span class="bento-tag bg-mint">HIGHS</span></div><div class="bento-val pos">${esc(today.h52 ?? "-")}</div><div class="bento-sub">${esc(today.l52 ?? "-")} fresh 52W lows</div></div>
          <div class="bento-cell"><div class="bento-cell-top"><span class="bento-label">Fresh 1M Net</span><span class="bento-tag bg-yellow">NET</span></div><div class="bento-val ${(Number(today.h1) - Number(today.l1)) >= 0 ? "pos" : "neg"}">${Number(today.h1) - Number(today.l1) > 0 ? "+" : ""}${Number(today.h1 || 0) - Number(today.l1 || 0)}</div><div class="bento-sub">${esc(today.h1 ?? 0)} highs / ${esc(today.l1 ?? 0)} lows</div></div>
        </div>

        <div class="sd-split-2" style="margin-top:14px;">
          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>Fresh Highs vs Lows</strong><span class="hint">${esc(hlBasisLabel)}</span></div>
            <div class="sd-hl-list">${hlHtml || '<div class="hint">No horizon counts available.</div>'}</div>
          </div>

          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head">
              <div>
                <strong>Last Sessions</strong>
                <span class="hint" style="margin-left:6px;">${esc(sessRangeText)}</span>
              </div>
              <div class="seg-group" id="sdSessWinTabs">
                <button type="button" class="press seg-btn${winN === 125 ? " active" : ""}" data-sess-win="125">6M (125)</button>
                <button type="button" class="press seg-btn${winN === 250 ? " active" : ""}" data-sess-win="250">1Y (250)</button>
              </div>
            </div>
            <div class="sd-sess-grid" role="group" aria-label="Historical market breadth sessions (${esc(sessRangeText)})">${sessHtml}</div>
            <div class="sd-sess-legend hint">
              <span><i class="sd-sess-sq sd-sq-bull"></i> Strength / Healthy</span>
              <span><i class="sd-sess-sq sd-sq-mix"></i> Mixed</span>
              <span><i class="sd-sess-sq sd-sq-bear"></i> Soft / Weak</span>
              <span><i class="sd-sess-sq sd-sq-none"></i> Thrust only</span>
            </div>
            <div class="sd-sess-hover hint" id="sdSessHoverInfo">${latestSess ? `Latest (${esc(fmtSessTip(latestSess))}) \u2014 hover or tap squares to inspect past dates.` : "Hover or tap any session square to inspect breadth details."}</div>
          </div>
        </div>
        ${(flowData && Array.isArray(flowData.segments) && flowData.segments.length) ? `
          <div class="card-frame sd-panel-pad sd-flow-card" style="margin-top:14px;">
            <div class="sd-sub-head">
              <div>
                <strong>Cap-Size Rotation (Money Flow)</strong>
                <span class="hint" style="margin-left:6px;">Leading: <strong>${esc(flowData.leader || "-")}</strong> &middot; Close-basis as of ${esc(flowData.asof || "-")}</span>
              </div>
              <span class="pill pill-muted num">Max ${esc(flowData.max_points || 12)} pts</span>
            </div>
            <div class="table-scroll" style="margin-top:10px;">
              <table class="sd-flow-tbl">
                <thead>
                  <tr><th>Segment</th><th class="r">Points</th><th class="r">1M%</th><th class="r">1W%</th><th class="r">&gt;20-DMA</th><th class="r">Trend</th><th class="r">Stocks</th></tr>
                </thead>
                <tbody>
                  ${flowData.segments.map((sg) => {
                    const maxPts = Number(flowData.max_points || 12) || 12;
                    const pts = Number(sg.points || 0);
                    const pctW = Math.max(0, Math.min(100, (pts / maxPts) * 100));
                    const m1 = Math.abs(Number(sg.ret_1m_pct || 0)) < 0.05 ? 0 : Number(sg.ret_1m_pct || 0);
                    const w1 = Math.abs(Number(sg.ret_1w_pct || 0)) < 0.05 ? 0 : Number(sg.ret_1w_pct || 0);
                    const tr = String(sg.trend || "-");
                    const trCls = tr === "Up" ? "bg-mint" : tr === "Down" ? "bg-coral" : "bg-yellow";
                    return `
                    <tr class="${sg.leading ? "is-lead" : ""}">
                      <td><strong>${esc(sg.name)}</strong> <span class="hint">(${esc(sg.index)})</span>${sg.leading ? ' <span class="idx-chip bg-mint">LEADING</span>' : ""}</td>
                      <td class="r num"><span class="sd-flow-bar"><i style="width:${pctW.toFixed(0)}%"></i></span><strong>${esc(pts)}</strong>/${esc(maxPts)}</td>
                      <td class="r num ${m1 >= 0 ? "pos" : "neg"}">${m1 > 0 ? "+" : ""}${fmtNum(m1, 1)}%</td>
                      <td class="r num ${w1 >= 0 ? "pos" : "neg"}">${w1 > 0 ? "+" : ""}${fmtNum(w1, 1)}%</td>
                      <td class="r num">${fmtNum(sg.above_20dma_pct, 1)}%</td>
                      <td class="r"><span class="idx-chip ${trCls}">${esc(tr)}</span></td>
                      <td class="r num">${esc(sg.count)}</td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>
            </div>
          </div>` : ""}
      </section>

      ${sectorPlanHtml}

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">INDUSTRY LEADERS &middot; TOP 7${sectorsData.score_version ? ` &middot; ${esc(String(sectorsData.score_version).toUpperCase())}` : ""}</div>
            <h2 class="sec-title">Industries &mdash; ranked by Tight-Coil sector score <span class="th-help" tabindex="0" aria-label="Tight-Coil sector score method" data-tip="${esc(sectorsData.score_formula || "Ranks fine industries (sectors.json) 0-100 using 45% average RS, 30% >50-DMA breadth, and 25% near-52W-high share.")}">?</span></h2>
            <p class="hint">Showing the current Top 7 industries and their strongest stocks. Click an Industry name to filter the Tight-Coil Scanner, or click any stock to inspect its chart.</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="sdCopyTop7NamesBtn">Copy Top 7 Names</button>
            <button type="button" class="press btn-sm" id="sdCopyTop7TvBtn">Copy Top 7 for TradingView</button>
          </div>
        </div>
        ${displayTop.length ? `<div class="card-frame sd-top-ledger"><div class="sd-sectors-grid">${topCardsHtml}</div></div>` : `<div class="empty-state-box"><strong>${esc(focus)} is outside the current Top 7</strong><div>See full NSE sector &amp; industry ranking in the table below.</div></div>`}
      </section>

      ${subGridHtml}

      <section class="sec-block" id="sdHeatmapSection">
        <div class="sec-head">
          <div>
            <div class="eyebrow">APACHE ECHARTS &middot; SECTORS WORKBENCH</div>
            <h2 class="sec-title" id="sdHmTitle">NSE Sector Heatmap &amp; Breadth</h2>
            <p class="hint" id="sdHmHint">43 NSE indices (<code>3M</code> omitted — not in <code>indices.json</code>; switch to <strong>Industries</strong> for <code>3M %</code>). Tap any cell/tile to jump to Swing Setups or Scanner.</p>
          </div>
          <div class="seg-group" id="sdHmModeTabs" role="group" aria-label="Heatmap view mode">
            <button type="button" class="press seg-btn active" data-hm-mode="indices">Indices</button>
            <button type="button" class="press seg-btn" data-hm-mode="industries">Industries</button>
            <button type="button" class="press seg-btn" data-hm-mode="calendar">Calendar</button>
            <button type="button" class="press seg-btn" data-hm-mode="treemap">Treemap</button>
          </div>
        </div>
        <div class="card-frame sd-panel-pad">
          <div class="ec-controls-bar" id="sdHmControls">
            <label class="ec-ctrl-lbl">Sort
              <select id="sdHmSort" class="kline-type-select" aria-label="Sort heatmap rows">
                <option value="score">Score</option>
                <option value="ret_1d_pct">1D %</option>
                <option value="ret_1w_pct">1W %</option>
                <option value="ret_1m_pct">1M %</option>
                <option value="ret_1y_pct">1Y %</option>
                <option value="under_high_pct">vs 52W</option>
              </select>
            </label>
            <label class="ec-ctrl-lbl">Group
              <select id="sdHmParent" class="kline-type-select" aria-label="Filter by parent sector">
                <option value="ALL">All Sectors</option>
                ${Array.from(new Set(normIndices.map((r) => String(r.parent_sector || "Other")))).sort().map((ps) => `<option value="${esc(ps)}">${esc(ps)}</option>`).join("")}
              </select>
            </label>
            <label class="ec-ctrl-chk"><input type="checkbox" id="sdHmNear52" /> Near 52W</label>
            <label class="ec-ctrl-lbl" id="sdHmTreeMetricWrap" style="display:none;">Color
              <select id="sdHmTreeMetric" class="kline-type-select" aria-label="Treemap color metric">
                <option value="ret_1m_pct">1M %</option>
                <option value="ret_1w_pct">1W %</option>
                <option value="ret_3m_pct">3M %</option>
              </select>
            </label>
            <div class="seg-group" id="sdHmClickAction" role="group" aria-label="Click action">
              <button type="button" class="press seg-btn active" data-hm-action="swing">Click &rarr; Swing</button>
              <button type="button" class="press seg-btn" data-hm-action="scanner">Click &rarr; Scanner</button>
            </div>
          </div>
          <div id="sdEchartsHeatmap" class="ec-chart-box ec-heatmap-box" aria-label="NSE Sector Indices Returns Heatmap"></div>
        </div>
      </section>

      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">FULL NSE INDUSTRY &amp; INDEX UNIVERSE</div>
            <h2 class="sec-title">NSE sector indices &mdash; ranked by index score (${esc(normIndices.length)}) <span class="th-help" tabindex="0" aria-label="NSE index score method" data-tip="Ranks NSE sector indices and tracked groups 0-100 using percentile-weighted 1W (15%), 1M (30%), 3M (25%), and 1Y (15%) returns plus 52W-high proximity (15%).">?</span></h2>
            <p class="hint">Ranked uniquely by Score, then 1M return, 1W return, and name. Click any Industry name to filter the Scanner, or click a row for Swing Setups.</p>
          </div>
        </div>
        <div class="card-frame">
          <div class="table-scroll">
            <table class="data-table" id="sdAllIndicesTable"></table>
          </div>
          <div class="sd-pager" id="sdIndicesPager"></div>
        </div>
      </section>
    `;

    host.querySelector("#sdClearSecFocusBtn")?.addEventListener("click", () => {
      localState.sectorFocus = "";
      renderSectorsView(host, { sectorFocus: "" });
    });
    host.querySelector("#sdFilterFocusScannerBtn")?.addEventListener("click", () => {
      app()?.filterScannerByIndustry?.(focus);
    });
    host.querySelector("#sdJumpFocusSwingBtn")?.addEventListener("click", () => {
      localState.swingSectorFilter = focus;
      app().goTo("swing");
    });
    host.querySelector("#sdGoRotationBtn")?.addEventListener("click", () => app().goTo("rotation"));
    host.querySelector("#sdGoSwingBtn")?.addEventListener("click", () => app().goTo("swing"));
    const mrRoot = host.querySelector("#market-read");
    if (mrRoot && window.MarketRead && typeof window.MarketRead.mount === "function") {
      const mrSrc = mrRoot.getAttribute("data-src") || "market-read.json";
      fetch(mrSrc, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d && document.body.contains(mrRoot)) window.MarketRead.mount(mrRoot, d); })
        .catch(() => {});
    }
    const hmEl = host.querySelector("#sdEchartsHeatmap");
    if (hmEl) {
      Promise.all([
        app()?.loadScriptOnce?.("sector/echarts-charts.js?v=20261229c"),
        app()?.fetchSectorJson?.("leaders").catch(() => null),
      ])
        .then(([, leadersDoc]) => {
          if (localState.activeView !== "sectors" || !document.body.contains(hmEl)) return;
          const indRows = (leadersDoc && leadersDoc.groups && leadersDoc.groups.industries) || [];
          let hmCtrl = null;
          window.TightCoilECharts?.mountSectorsHeatmap(hmEl, normIndices, {
            sessions: allSessions,
            industries: indRows,
            onSelectSector: (secName) => {
              localState.swingSectorFilter = secName || "";
              app().goTo("swing");
            },
            onFilterScanner: (secName) => {
              app()?.filterScannerByIndustry?.(secName);
            },
          }).then((ctrl) => { hmCtrl = ctrl; });

          const syncHmVisibility = (mode) => {
            const sortSel = host.querySelector("#sdHmSort");
            const parentSel = host.querySelector("#sdHmParent");
            const n52 = host.querySelector("#sdHmNear52")?.parentElement;
            const tm = host.querySelector("#sdHmTreeMetricWrap");
            const ca = host.querySelector("#sdHmClickAction");
            if (sortSel?.parentElement) sortSel.parentElement.style.display = (mode === "indices" || mode === "industries") ? "" : "none";
            if (parentSel?.parentElement) parentSel.parentElement.style.display = mode === "calendar" ? "none" : "";
            if (n52) n52.style.display = mode === "indices" ? "" : "none";
            if (tm) tm.style.display = mode === "treemap" ? "" : "none";
            if (ca) ca.style.display = mode === "calendar" ? "none" : "";
          };

          host.querySelectorAll("#sdHmModeTabs [data-hm-mode]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const mode = btn.getAttribute("data-hm-mode");
              host.querySelectorAll("#sdHmModeTabs [data-hm-mode]").forEach((b) => b.classList.toggle("active", b === btn));
              syncHmVisibility(mode);
              hmCtrl?.update({ mode });
            });
          });
          host.querySelector("#sdHmSort")?.addEventListener("change", (e) => hmCtrl?.update({ sortBy: e.target.value }));
          host.querySelector("#sdHmParent")?.addEventListener("change", (e) => hmCtrl?.update({ parentFilter: e.target.value }));
          host.querySelector("#sdHmNear52")?.addEventListener("change", (e) => hmCtrl?.update({ near52wOnly: Boolean(e.target.checked) }));
          host.querySelector("#sdHmTreeMetric")?.addEventListener("change", (e) => hmCtrl?.update({ treemapMetric: e.target.value }));
          host.querySelectorAll("#sdHmClickAction [data-hm-action]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const act = btn.getAttribute("data-hm-action");
              host.querySelectorAll("#sdHmClickAction [data-hm-action]").forEach((b) => b.classList.toggle("active", b === btn));
              hmCtrl?.update({ clickAction: act });
            });
          });
        })
        .catch((err) => {
          hmEl.innerHTML = `<div class="empty-state-box"><strong>Couldn't load ECharts heatmap</strong><div>${esc(err && err.message || "Script load failed")}</div></div>`;
        });
    }
    host.querySelectorAll("[data-filter-ind]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.filterScannerByIndustry?.(b.getAttribute("data-filter-ind"));
      });
    });
    host.querySelectorAll("[data-sec-swing]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.swingSectorFilter = b.getAttribute("data-sec-swing") || "";
        app().goTo("swing");
      });
    });
    host.querySelectorAll("[data-sess-win]").forEach((b) => {
      b.addEventListener("click", () => {
        localState.sessionsWindow = Number(b.getAttribute("data-sess-win")) === 250 ? 250 : 125;
        renderSectorsView(host, opts);
      });
    });
    const hoverBox = host.querySelector("#sdSessHoverInfo");
    host.querySelectorAll("[data-sess-tip]").forEach((sq) => {
      const show = () => { if (hoverBox) hoverBox.textContent = sq.getAttribute("data-sess-tip"); };
      sq.addEventListener("mouseenter", show);
      sq.addEventListener("focus", show);
      sq.addEventListener("click", show);
    });

    host.querySelector("#sdCopyTop7NamesBtn")?.addEventListener("click", async () => {
      const names = (displayTop || []).map((s) => s.sector).filter(Boolean).join("\n");
      if (!names) return;
      try {
        await navigator.clipboard.writeText(names);
        app()?.announce?.(`Copied ${displayTop.length} top industry names`);
      } catch (e) {}
    });
    host.querySelector("#sdCopyTop7TvBtn")?.addEventListener("click", async () => {
      const tvText = (displayTop || []).map((s) => {
        const syms = (s.stocks || []).map((st) => `NSE:${String(st.sym || "").toUpperCase()}`).filter(Boolean);
        return syms.length ? `### ${s.sector}\n${syms.join(",")}` : "";
      }).filter(Boolean).join("\n");
      if (!tvText) return;
      try {
        await navigator.clipboard.writeText(tvText);
        app()?.announce?.("Copied Top 7 industry stocks for TradingView");
      } catch (e) {}
    });

    wireSdInteractive(host);
    host.querySelectorAll("[data-plan-sec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = btn.getAttribute("data-plan-sec");
        if (sec && app() && typeof app().filterScannerByIndustry === "function") {
          app().filterScannerByIndustry(sec);
        }
      });
    });
    renderIndicesTable(host, normIndices, getParentSec);
    wireCollapsibleSections(host);
  }

  function wireCollapsibleSections(host) {
    const HIDE_KEY = "tightcoil-sd-hidden-sec-v1";
    const loadHidden = () => {
      try { return new Set(JSON.parse(localStorage.getItem(HIDE_KEY) || "[]")); } catch (_) { return new Set(); }
    };
    const saveHidden = (s) => {
      try { localStorage.setItem(HIDE_KEY, JSON.stringify([...s])); } catch (_) {}
    };
    const hidden = loadHidden();
    const sections = Array.from(host.querySelectorAll("section.sec-block"));
    if (!sections.length) return;

    let bar = host.querySelector("#sdUnhideBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "sdUnhideBar";
      bar.className = "sd-unhide-bar hidden";
      bar.innerHTML = `<button type="button" class="press btn-sm" id="sdUnhideAllBtn">Unhide all sections</button>`;
      host.prepend(bar);
      bar.querySelector("#sdUnhideAllBtn")?.addEventListener("click", () => {
        hidden.clear();
        saveHidden(hidden);
        applyVisibility();
      });
    }

    const applyVisibility = () => {
      let hiddenCount = 0;
      sections.forEach((sec, idx) => {
        const key = sec.id || `sec-${idx}`;
        const isHid = hidden.has(key);
        sec.classList.toggle("hidden", isHid);
        if (isHid) hiddenCount += 1;
      });
      bar.classList.toggle("hidden", hiddenCount === 0);
      const btn = bar.querySelector("#sdUnhideAllBtn");
      if (btn) btn.textContent = `Unhide all sections (${hiddenCount})`;
    };

    sections.forEach((sec, idx) => {
      const key = sec.id || `sec-${idx}`;
      const head = sec.querySelector(".sec-head, .sd-sub-head, h2");
      if (!head || head.querySelector(".sd-sec-hide-btn")) return;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sd-sec-hide-btn";
      b.textContent = "Hide";
      b.title = "Hide this section (saved in browser)";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        hidden.add(key);
        saveHidden(hidden);
        applyVisibility();
      });
      head.appendChild(b);
    });
    applyVisibility();
  }

  function renderIndicesTable(host, allRows, getParentSec) {
    const tbl = host.querySelector("#sdAllIndicesTable");
    const pager = host.querySelector("#sdIndicesPager");
    if (!tbl) return;

    const q = (app()?.getSearch?.() || "").trim().toLowerCase();
    const focus = localState.sectorFocus;
    let rows = (allRows || []).map((r) => ({
      ...r,
      parent_sector: getParentSec ? getParentSec(r.sector, r.parent_sector) : (r.parent_sector || "Other"),
    })).filter((r) => {
      if (focus && !sectorsMatch(r.sector, focus)) return false;
      if (q && !String(r.sector || "").toLowerCase().includes(q) && !String(r.parent_sector || "").toLowerCase().includes(q) && !String(r.note || "").toLowerCase().includes(q)) return false;
      return true;
    });

    const sk = localState.indicesSort.key;
    const dir = localState.indicesSort.dir === "desc" ? -1 : 1;
    rows = rows.slice().sort((a, b) => {
      if (sk === "rank") return ((Number(a.rank) || 999) - (Number(b.rank) || 999)) * dir;
      const va = a[sk];
      const vb = b[sk];
      if (typeof va === "string" || typeof vb === "string") {
        return String(va || "").localeCompare(String(vb || "")) * dir;
      }
      const diff = ((Number(va) || 0) - (Number(vb) || 0)) * dir;
      if (diff !== 0) return diff;
      // Deterministic tie-break on score/numeric sort too: higher 1M, then 1W, then name
      const mDiff = (Number(b.ret_1m_pct) || -999) - (Number(a.ret_1m_pct) || -999);
      if (mDiff !== 0) return mDiff;
      const wDiff = (Number(b.ret_1w_pct) || -999) - (Number(a.ret_1w_pct) || -999);
      if (wDiff !== 0) return wDiff;
      return String(a.sector || "").localeCompare(String(b.sector || ""));
    });

    const perPage = 20;
    const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
    if (localState.indicesPage > totalPages) localState.indicesPage = totalPages;
    const start = (localState.indicesPage - 1) * perPage;
    const pageRows = rows.slice(start, start + perPage);

    const cols = [
      ["rank", "Rank"],
      ["sector", "Industry / Index"],
      ["parent_sector", "Sector"],
      ["score", "Score"],
      ["near_52w", "Near 52W"],
      ["ret_1d_pct", "1D%"],
      ["ret_1w_pct", "1W%"],
      ["ret_1m_pct", "1M%"],
      ["ret_1y_pct", "1Y%"],
      ["under_high_pct", "Off High%"],
      ["up_down", "Adv/Dec"],
    ];

    tbl.innerHTML = `
      <thead><tr>
        ${cols.map(([k, lbl]) => {
          const active = sk === k;
          const arrow = active ? (localState.indicesSort.dir === "desc" ? " &#9660;" : " &#9650;") : "";
          return `<th class="sortable" data-idx-sort="${esc(k)}" tabindex="0">${esc(lbl)}${arrow}</th>`;
        }).join("")}
      </tr></thead>
      <tbody>
        ${pageRows.length ? pageRows.map((r) => {
          const ownTag = r.note === "own group"
            ? `<button type="button" class="sd-own-tag" title="Equal-weight custom stock basket tracked by Sectors (no official NSE sector index)" aria-label="own group: equal-weight custom stock basket">own group &#9432;</button>`
            : (r.note ? `<span class="tag tag-wide">${esc(r.note)}</span>` : "");
          const dupTag = r.dup_of ? ` <span class="tag tag-wide" title="Same index family as higher-ranked ${esc(r.dup_of)}">like ${esc(r.dup_of)}</span>` : "";
          return `
          <tr data-idx-sec="${esc(r.sector)}" tabindex="0">
            <td class="num"><strong>#${esc(r.rank)}</strong></td>
            <td><button type="button" class="sd-ind-inline-btn" data-filter-ind="${esc(r.sector)}" title="Filter Tight-Coil Scanner to Industry: ${esc(r.sector)}">${esc(r.sector)}</button> ${ownTag}${dupTag}</td>
            <td><span class="tag tag-fno">${esc(r.parent_sector)}</span></td>
            <td class="num">${fmtScore(r.score, 2)}</td>
            <td>${esc(r.near_52w || "\u2014")}</td>
            <td class="num">${fmtPct(r.ret_1d_pct)}</td>
            <td class="num">${fmtPct(r.ret_1w_pct)}</td>
            <td class="num">${fmtPct(r.ret_1m_pct)}</td>
            <td class="num">${fmtPct(r.ret_1y_pct)}</td>
            <td class="num">${window.TightCoilFormatters ? window.TightCoilFormatters.fmtPct(r.under_high_pct, 1, { plus: false }) : (r.under_high_pct != null ? `${fmtNum(r.under_high_pct, 1)}%` : "\u2014")}</td>
            <td>${esc(r.up_down || "\u2014")}</td>
          </tr>`;
        }).join("") : `<tr><td colspan="11" class="empty-row"><div class="empty-state-box">No indices match your filter.</div></td></tr>`}
      </tbody>`;

    tbl.querySelectorAll("[data-idx-sort]").forEach((th) => {
      const toggle = () => {
        const k = th.getAttribute("data-idx-sort");
        if (localState.indicesSort.key === k) {
          localState.indicesSort.dir = localState.indicesSort.dir === "asc" ? "desc" : "asc";
        } else {
          localState.indicesSort = { key: k, dir: k === "rank" || k === "sector" || k === "parent_sector" ? "asc" : "desc" };
        }
        renderIndicesTable(host, allRows, getParentSec);
      };
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    });

    tbl.querySelectorAll("[data-filter-ind]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.filterScannerByIndustry?.(btn.getAttribute("data-filter-ind"));
      });
    });

    tbl.querySelectorAll(".sd-own-tag").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app()?.announce?.("own group: equal-weight custom stock basket tracked by Sectors (no official NSE sector index)");
      });
    });

    tbl.querySelectorAll("tbody tr[data-idx-sec]").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("[data-filter-ind]") || e.target.closest(".sd-own-tag")) return;
        localState.swingSectorFilter = tr.getAttribute("data-idx-sec") || "";
        app().goTo("swing");
      });
    });

    if (pager) {
      pager.innerHTML = rows.length > perPage
        ? `<span class="hint">Showing ${start + 1}-${Math.min(start + perPage, rows.length)} of ${rows.length}</span>
           <div class="sd-pager-btns">
             <button type="button" class="press btn-sm" id="sdIdxPrev" ${localState.indicesPage <= 1 ? "disabled" : ""}>Prev</button>
             <span>Page ${localState.indicesPage} / ${totalPages}</span>
             <button type="button" class="press btn-sm" id="sdIdxNext" ${localState.indicesPage >= totalPages ? "disabled" : ""}>Next</button>
           </div>`
        : `<span class="hint">${rows.length} index(es)</span>`;
      pager.querySelector("#sdIdxPrev")?.addEventListener("click", () => { localState.indicesPage -= 1; renderIndicesTable(host, allRows, getParentSec); });
      pager.querySelector("#sdIdxNext")?.addEventListener("click", () => { localState.indicesPage += 1; renderIndicesTable(host, allRows, getParentSec); });
    }
  }

  // =========================================================================
  // 2. ROTATION VIEW (RRG)
  // =========================================================================
  async function renderRotationView(host) {
    host.setAttribute("data-sd-mounted", "1");
    host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading Relative Rotation Graph...</div></div>`;
    const onSelectSector = (secName) => {
      localState.swingSectorFilter = secName || "";
      app().goTo("swing");
    };
    try {
      const rrgData = await app().fetchSectorJson("rrg");
      if (localState.rrgInstance && typeof localState.rrgInstance.destroy === "function") {
        localState.rrgInstance.destroy();
        localState.rrgInstance = null;
      }
      window.TightCoilECharts?.disposeView?.("rotation");
      host.innerHTML = `<section class="sec-block" id="sdRrgContainer"></section>`;
      const wrap = host.querySelector("#sdRrgContainer");
      await app()?.loadScriptOnce?.("sector/echarts-charts.js?v=20261229c");
      if (localState.activeView !== "rotation" || !document.body.contains(wrap)) return;
      localState.rrgInstance = await window.TightCoilECharts.mountRotationRRG(wrap, rrgData, { onSelectSector });
    } catch (err) {
      renderErrorCard(host, "Couldn't load RRG rotation data", err.message, () => {
        app().fetchSectorJson("rrg", true).catch(() => {});
        renderRotationView(host);
      });
    }
  }

  // =========================================================================

  async function renderSwingView(host, opts) {
    await app()?.loadScriptOnce?.("sector/swing.js?v=20261229a");
    if (typeof window.TightCoilSector?._renderSwingView === "function") {
      return window.TightCoilSector._renderSwingView(host, opts);
    }
  }

  async function renderJournalView(host, opts) {
    await app()?.loadScriptOnce?.("sector/journal.js?v=20261216h");
    if (typeof window.TightCoilSector?._renderJournalView === "function") {
      return window.TightCoilSector._renderJournalView(host, opts);
    }
  }

  async function renderToolsView(host, opts) {
    await app()?.loadScriptOnce?.("sector/tools.js?v=20261216c");
    if (typeof window.TightCoilSector?._renderToolsView === "function") {
      return window.TightCoilSector._renderToolsView(host, opts);
    }
  }

  async function renderFiiDiiView(host, opts) {
    await app()?.loadScriptOnce?.("sector/fii_dii.js?v=20261229c");
    if (typeof window.TightCoilSector?._renderFiiDiiView === "function") {
      return window.TightCoilSector._renderFiiDiiView(host, opts);
    }
  }
  // 4. HOLDINGS & NEWS PANEL INSIDE WATCHLIST
  // =========================================================================
  function loadHoldings() {
    try {
      const arr = JSON.parse(localStorage.getItem(HOLDINGS_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function saveHoldings(arr) {
    try { localStorage.setItem(HOLDINGS_KEY, JSON.stringify(arr || [])); } catch (e) {}
  }

  async function renderHoldingsPanel() {
    const panel = document.getElementById("holdingsPanel");
    if (!panel) return;
    const holdings = loadHoldings();
    const starred = app()?.getStarredList?.() || [];

    let rsData = null;
    let newsData = null;
    try {
      [rsData, newsData] = await Promise.all([
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("news").catch(() => null),
      ]);
    } catch (e) {}

    const stocksMap = (rsData && rsData.stocks) || {};
    const newsMap = (newsData && newsData.items) || {};
    const trackedSyms = Array.from(new Set([
      ...holdings.map((h) => String(h.symbol || "").toUpperCase()),
      ...starred.map((s) => String(s).toUpperCase()),
    ])).filter(Boolean);

    const rowsHtml = holdings.map((h, idx) => {
      const sym = String(h.symbol || "").toUpperCase();
      const info = stocksMap[sym];
      const ltp = info ? Number(info.close) : null;
      const avg = Number(h.avgPrice || 0);
      const qty = Number(h.qty || 0);
      const pnlPct = ltp && avg > 0 ? ((ltp - avg) / avg) * 100 : null;
      return `
        <tr data-sd-sym="${esc(sym)}" tabindex="0">
          <td><strong>${esc(sym)}</strong></td>
          <td class="num">${esc(qty || "-")}</td>
          <td class="num">${avg ? fmtNum(avg) : "-"}</td>
          <td class="num">${ltp ? fmtNum(ltp) : "-"}</td>
          <td class="num">${info && info.chg_pct != null ? fmtPct(info.chg_pct) : "-"}</td>
          <td class="num">${pnlPct != null ? fmtPct(pnlPct) : "-"}</td>
          <td class="num">${info && info.rs != null ? esc(info.rs) : "-"}</td>
          <td><button type="button" class="press btn-sm" data-hold-del="${idx}" aria-label="Remove ${esc(sym)}">&times;</button></td>
        </tr>`;
    }).join("");

    // Collect top news for holdings + starred
    const newsRows = [];
    for (const sym of trackedSyms) {
      const items = newsMap[sym] || [];
      for (const it of items.slice(0, 2)) {
        newsRows.push({ sym, dt: it[0] || "", title: it[1] || "", src: it[2] || "", url: it[3] || "" });
      }
    }
    newsRows.sort((a, b) => String(b.dt).localeCompare(String(a.dt)));

    panel.innerHTML = `
      <div class="sd-hold-box">
        <div class="sd-sub-head">
          <div>
            <strong>Portfolio Holdings &amp; Filings</strong>
            <span class="hint">Stored locally in your browser. Announcements cover both Holdings (${holdings.length}) and Starred Watchlist (${starred.length}).</span>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="tcHoldExportBtn">Export JSON</button>
            <button type="button" class="press btn-sm" id="tcHoldImportBtn">Import JSON</button>
            <input type="file" id="tcHoldImportFile" accept=".json,application/json" class="sr-only" />
          </div>
        </div>
        <div id="tcHoldStatusMsg" class="hint" style="margin-bottom:6px;display:none;"></div>

        <form class="sd-hold-form" id="sdHoldForm">
          <input type="text" class="search-input sd-inp-sm" id="sdHoldSym" placeholder="Symbol (e.g. RELIANCE)" required />
          <input type="number" class="num-input" id="sdHoldQty" placeholder="Qty" min="0" step="1" />
          <input type="number" class="num-input" id="sdHoldAvg" placeholder="Avg Price" min="0" step="0.05" />
          <button type="submit" class="press btn-sm">+ Add / Update</button>
        </form>

        ${holdings.length ? `
          <div class="table-scroll" style="margin-top:10px;">
            <table class="data-table">
              <thead><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>Close</th><th>Day Chg%</th><th>Unrealized%</th><th>RS</th><th></th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>` : '<div class="hint" style="margin-top:8px;">No holdings saved yet. Star any stock in the Scanner or add your holdings above to see corporate news here.</div>'}

        ${newsRows.length ? `
          <div class="sd-news-list" style="margin-top:12px;">
            <div class="label-mono" style="margin-bottom:6px;">Latest Announcements (Holdings &amp; Starred)</div>
            ${newsRows.slice(0, 10).map((n) => `
              <div class="sd-news-item">
                <span class="idx-chip bg-cyan" data-sd-sym="${esc(n.sym)}" style="cursor:pointer;">${esc(n.sym)}</span>
                <div class="sd-news-copy">
                  ${/^https?:\/\//i.test(n.url)
                    ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>`
                    : `<span>${esc(n.title)}</span>`}
                  <div class="hint">${esc(n.dt)} ${n.src ? `&middot; ${esc(n.src)}` : ""}</div>
                </div>
              </div>`).join("")}
          </div>` : ""}
      </div>
    `;

    panel.querySelector("#tcHoldExportBtn")?.addEventListener("click", () => {
      const disclaimer = (window.TightCoilAlerts && window.TightCoilAlerts.EXPORT_DISCLAIMER) || "Educational only. Not financial advice. Not SEBI-registered.";
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), disclaimer, holdings: loadHoldings() }, null, 2);
      const blob = new Blob([payload], { type: "application/json;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tightcoil_holdings.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const importFileEl = panel.querySelector("#tcHoldImportFile");
    panel.querySelector("#tcHoldImportBtn")?.addEventListener("click", () => importFileEl?.click());
    importFileEl?.addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      const msgEl = panel.querySelector("#tcHoldStatusMsg");
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.holdings) ? parsed.holdings : null);
        if (!arr) throw new Error("Expected a JSON array or { holdings: [...] }");
        const merged = new Map(loadHoldings().map((h) => [String(h.symbol || "").toUpperCase(), h]));
        let added = 0;
        for (const item of arr) {
          const sym = String((item && (item.symbol || item.sym)) || "").trim().toUpperCase();
          if (!sym || !/^[A-Z0-9._&-]{1,24}$/.test(sym)) continue;
          const qty = Math.max(0, Number(item.qty ?? item.quantity ?? 0) || 0);
          const avgPrice = Math.max(0, Number(item.avgPrice ?? item.avg ?? item.average_price ?? 0) || 0);
          merged.set(sym, { symbol: sym, qty, avgPrice });
          added += 1;
        }
        saveHoldings(Array.from(merged.values()));
        renderHoldingsPanel();
        app()?.announce?.(`Imported ${added} holding(s)`);
      } catch (err) {
        if (msgEl) {
          msgEl.textContent = `Couldn't import JSON: ${err.message}`;
          msgEl.style.display = "block";
        }
      }
      e.target.value = "";
    });

    panel.querySelector("#sdHoldForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const sym = String(panel.querySelector("#sdHoldSym")?.value || "").trim().toUpperCase();
      if (!sym) return;
      const qty = Number(panel.querySelector("#sdHoldQty")?.value || 0);
      const avgPrice = Number(panel.querySelector("#sdHoldAvg")?.value || 0);
      const cur = loadHoldings().filter((h) => String(h.symbol).toUpperCase() !== sym);
      cur.unshift({ symbol: sym, qty, avgPrice });
      saveHoldings(cur);
      renderHoldingsPanel();
    });

    panel.querySelectorAll("[data-hold-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-hold-del"));
        const cur = loadHoldings();
        cur.splice(idx, 1);
        saveHoldings(cur);
        renderHoldingsPanel();
      });
    });

    wireSdInteractive(panel);
  }

  // =========================================================================
  // SHARED SCANNER JOIN, BADGES, INSPECTOR & TRACK RECORD HELPERS
  // =========================================================================
  function sortRankedRows(rows) {
    return (rows || [])
      .slice()
      .sort((a, b) => {
        const scA = a.score != null && Number.isFinite(Number(a.score)) ? Number(a.score) : -1e9;
        const scB = b.score != null && Number.isFinite(Number(b.score)) ? Number(b.score) : -1e9;
        if (scB !== scA) return scB - scA;
        const mA = a.ret_1m_pct != null && Number.isFinite(Number(a.ret_1m_pct)) ? Number(a.ret_1m_pct) : -1e9;
        const mB = b.ret_1m_pct != null && Number.isFinite(Number(b.ret_1m_pct)) ? Number(b.ret_1m_pct) : -1e9;
        if (mB !== mA) return mB - mA;
        const wA = a.ret_1w_pct != null && Number.isFinite(Number(a.ret_1w_pct)) ? Number(a.ret_1w_pct) : -1e9;
        const wB = b.ret_1w_pct != null && Number.isFinite(Number(b.ret_1w_pct)) ? Number(b.ret_1w_pct) : -1e9;
        if (wB !== wA) return wB - wA;
        return String(a.sector || "").toLowerCase().localeCompare(String(b.sector || "").toLowerCase());
      })
      .map((item, i) => ({ ...item, rank: i + 1 }));
  }

  function buildIndustryIndex(meta) {
    const map = new Map();
    const sectorsData = meta && meta.sectors;
    const indicesData = meta && meta.indices;
    const addKey = (name, obj) => {
      const k = normSector(name);
      if (!k) return;
      const prev = map.get(k) || {};
      map.set(k, { ...prev, ...obj });
      const rawK = String(name || "").trim().toLowerCase();
      if (rawK && rawK !== k) map.set(rawK, { ...(map.get(rawK) || {}), ...obj });
    };
    const rankedIndices = sortRankedRows((indicesData && indicesData.indices) || []);
    for (const row of rankedIndices) {
      addKey(row.sector, {
        industry: row.sector,
        parent_sector: row.parent_sector || "",
        rank: row.rank,
        score: row.score != null ? Number(row.score) : null,
        ret_1m_pct: row.ret_1m_pct != null ? Number(row.ret_1m_pct) : null,
        ret_1w_pct: row.ret_1w_pct != null ? Number(row.ret_1w_pct) : null,
        in_top7: Number(row.rank) <= 7,
      });
    }
    const rankedTop = sortRankedRows((sectorsData && sectorsData.top_sectors) || []);
    for (const sec of rankedTop) {
      addKey(sec.sector, {
        industry: sec.sector,
        parent_sector: sec.parent_sector || "",
        rank: sec.rank,
        score: sec.score != null ? Number(sec.score) : null,
        ret_1m_pct: sec.ret_1m_pct != null ? Number(sec.ret_1m_pct) : null,
        ret_1w_pct: sec.ret_1w_pct != null ? Number(sec.ret_1w_pct) : null,
        support_level: String(sec.support_level || "").toLowerCase(),
        in_top7: true,
      });
    }
    return map;
  }

  function classifyTrendTone(info) {
    if (!info) return "neutral";
    const lvl = String(info.support_level || "").toLowerCase();
    const sc = info.score != null && Number.isFinite(Number(info.score)) ? Number(info.score) : null;
    const m1 = info.ret_1m_pct != null && Number.isFinite(Number(info.ret_1m_pct)) ? Number(info.ret_1m_pct) : null;
    const w1 = info.ret_1w_pct != null && Number.isFinite(Number(info.ret_1w_pct)) ? Number(info.ret_1w_pct) : null;
    if (lvl === "strong" || (info.in_top7 && sc != null && sc >= 85 && (m1 == null || m1 > 0)) || (sc != null && sc >= 70 && m1 != null && m1 > 0 && (w1 == null || w1 >= 0))) {
      return "strong";
    }
    if (lvl === "some" || info.in_top7 || (sc != null && sc >= 50 && (m1 == null || m1 >= 0))) {
      return "moderate";
    }
    if (lvl === "weak" || (sc != null && sc < 40 && (m1 == null || m1 < 0))) {
      return "weak";
    }
    return "neutral";
  }

  function resolveSymbolSector(symbol, meta) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym || !meta) return null;
    const hit = meta.sectors && meta.sectors.lookup_by_symbol && meta.sectors.lookup_by_symbol[sym];
    const mapped = (meta.sectorMap && meta.sectorMap.symbols && meta.sectorMap.symbols[sym]) || (meta.sectorMap && meta.sectorMap[sym]) || null;
    const indRaw = (hit && hit.sector) || (mapped && mapped.industry) || "";
    if (!hit && !indRaw) return null;

    const idxMap = buildIndustryIndex(meta);
    const stats = idxMap.get(normSector(indRaw)) || idxMap.get(String(indRaw).trim().toLowerCase()) || null;
    const broad = (mapped && mapped.sector) || (hit && hit.parent_sector) || (stats && stats.parent_sector) || "";
    const industry = (stats && stats.industry) || indRaw || "";
    if (!industry) return null;
    const rank = (hit && hit.rank != null ? Number(hit.rank) : null) ?? (stats && stats.rank != null ? Number(stats.rank) : null);
    const score = (hit && hit.score != null ? Number(hit.score) : null) ?? (stats && stats.score != null ? Number(stats.score) : null);
    const inTop7 = Boolean((hit && hit.in_top7) || (stats && stats.in_top7) || (rank != null && rank <= 7));
    const merged = {
      symbol: sym,
      sector: broad || "-",
      industry,
      rank,
      score,
      in_top7: inTop7,
      support_level: (stats && stats.support_level) || "",
      ret_1m_pct: stats ? stats.ret_1m_pct : null,
      ret_1w_pct: stats ? stats.ret_1w_pct : null,
    };
    merged.trendTone = classifyTrendTone(merged);
    return merged;
  }


  function renderIndustryBadge(symbol, meta) {
    const info = resolveSymbolSector(symbol, meta);
    if (!info || !info.industry) return "";
    const tagCls = info.trendTone === "strong"
      ? "tag-tight"
      : info.trendTone === "moderate"
      ? "tag-forming"
      : info.trendTone === "weak"
      ? "tag-hit-sl"
      : "tag-wide";
    const label = `${info.industry}${info.rank ? ` #${info.rank}` : ""}`;
    const tipParts = [`Industry: ${info.industry}`];
    if (info.sector && info.sector !== "-") tipParts.push(`Sector: ${info.sector}`);
    if (info.rank) tipParts.push(`Rank #${info.rank}`);
    if (info.score != null) tipParts.push(`Score ${info.score}`);
    tipParts.push("Click to open Sectors view");
    return `<button type="button" class="tag ${tagCls} sd-ind-badge" data-sector-jump="${esc(info.industry)}" title="${esc(tipParts.join(" · "))}">${esc(label)}</button>`;
  }

  function openSwingForSymbol(symbol, tabName) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym || !app()) return;
    localState.swingHighlightSymbol = sym;
    localState.swingTab = tabName === "weekly" ? "weekly" : "daily";
    localState.swingSectorFilter = "";
    localState.swingTop7Only = false;
    app().closeChartDrawer?.(false);
    app().goTo?.("swing", {
      swingTab: localState.swingTab,
      swingHighlightSymbol: sym,
      swingSectorFilter: "",
    });
  }

  async function renderInspectorSectorBlock(containerEl, symbol, ev, isFallback) {
    const host = containerEl || document.getElementById("inspectorSectorBlock");
    const sym = String(symbol || "").trim().toUpperCase();
    if (!host || !sym || !app()) return;

    const meta = app().getSectorMeta?.() || {};
    let info = resolveSymbolSector(sym, meta);
    let rsData = null;
    let dailyData = null;
    let weeklyData = null;
    let indicesData = meta.indices || null;

    try {
      [rsData, dailyData, weeklyData, indicesData] = await Promise.all([
        app().fetchSectorJson("rs").catch(() => null),
        app().fetchSectorJson("setups-daily").catch(() => null),
        app().fetchSectorJson("setups-weekly").catch(() => null),
        indicesData ? Promise.resolve(indicesData) : app().fetchSectorJson("indices").catch(() => null),
      ]);
    } catch (e) {}

    if (String(app().getSelectedSymbol?.() || "").toUpperCase() !== sym) return;
    if (indicesData && !info) {
      info = resolveSymbolSector(sym, { ...meta, indices: indicesData });
    } else if (indicesData && info && !info.rank) {
      info = resolveSymbolSector(sym, { ...meta, indices: indicesData }) || info;
    }

    const rsRow = rsData && rsData.stocks && rsData.stocks[sym];
    const dailyHit = dailyData && dailyData.by_symbol && dailyData.by_symbol[sym];
    const weeklyHit = weeklyData && weeklyData.by_symbol && weeklyData.by_symbol[sym];

    if (!info && !rsRow && !dailyHit && !weeklyHit) {
      host.classList.add("hidden");
      host.innerHTML = "";
      return;
    }

    const broadSec = (info && info.sector && info.sector !== "-")
      ? info.sector
      : (ev && ev.sector && ev.sector !== "-" ? ev.sector : "-");
    const indName = (info && info.industry) || "";
    const rankStr = info && info.rank ? `#${info.rank}` : "—";
    const scoreStr = info && info.score != null ? `${fmtNum(info.score, 0)}/100` : "—";
    const rsRating = rsRow && rsRow.rs != null
      ? `SD RS ${rsRow.rs}`
      : (ev && ev.rs_nifty_pct != null ? `Nifty ${ev.rs_nifty_pct > 0 ? "+" : ""}${fmtNum(ev.rs_nifty_pct)}%` : "—");
    const rsAsof = rsData && rsData.asof ? String(rsData.asof) : "—";
    const rsTooltip = `RS as of ${rsAsof}`;
    const dist52wRaw = (rsRow && rsRow.from_52w_pct != null)
      ? Number(rsRow.from_52w_pct)
      : (ev && ev.pct_from_52w_high != null ? Number(ev.pct_from_52w_high) : null);
    const dist52wStr = dist52wRaw != null && Number.isFinite(dist52wRaw) ? `${dist52wRaw.toFixed(1)}%` : "—";

    const badgeHtml = info
      ? renderIndustryBadge(sym, { ...meta, indices: indicesData })
      : "";
    const swingBtns = [
      dailyHit ? `<button type="button" class="press btn-sm sd-insp-jump" data-insp-swing="daily" data-insp-sym="${esc(sym)}">Daily Setup &rarr;</button>` : "",
      weeklyHit ? `<button type="button" class="press btn-sm sd-insp-jump" data-insp-swing="weekly" data-insp-sym="${esc(sym)}">Weekly Setup &rarr;</button>` : "",
    ].filter(Boolean).join(" ");

    host.classList.remove("hidden");
    host.innerHTML = `
      <div class="sd-insp-head">
        <span class="label-mono">Sectors Context</span>
        ${badgeHtml || (broadSec !== "-" ? `<span class="tag tag-fno">${esc(broadSec)}</span>` : "")}
      </div>
      <div class="sd-insp-grid">
        <div class="sd-insp-item">
          <span>Sector</span>
          <strong>${esc(broadSec)}</strong>
        </div>
        <div class="sd-insp-item">
          <span>Industry</span>
          <strong>${indName ? `<button type="button" class="sd-ind-inline-btn" data-sector-jump="${esc(indName)}">${esc(indName)}</button>` : "—"}</strong>
        </div>
        <div class="sd-insp-item">
          <span>Rank &amp; Score</span>
          <strong>${esc(rankStr)} &middot; ${esc(scoreStr)}</strong>
        </div>
        <div class="sd-insp-item" title="${esc(rsTooltip)}">
          <span>RS Rating <span class="th-help" tabindex="0" aria-label="${esc(rsTooltip)}" data-tip="${esc(rsTooltip)}">?</span></span>
          <strong title="${esc(rsTooltip)}">${esc(rsRating)}</strong>
        </div>
        <div class="sd-insp-item">
          <span>52W High Dist</span>
          <strong>${esc(dist52wStr)}</strong>
        </div>
        <div class="sd-insp-item sd-insp-swing-cell">
          <span>Swing Setups</span>
          <div class="sd-insp-swing-links">${swingBtns || '<span class="muted-dash">Not in Daily / Weekly list</span>'}</div>
        </div>
      </div>`;

    host.querySelectorAll("[data-sector-jump]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        app().openSectorFocus?.(btn.getAttribute("data-sector-jump"));
      });
    });
    host.querySelectorAll("[data-insp-swing]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSwingForSymbol(btn.getAttribute("data-insp-sym"), btn.getAttribute("data-insp-swing"));
      });
    });
  }

  function computeTradeR(t) {
    if (!t) return null;
    const out = String(t.outcome || "").toUpperCase();
    const px = Number(t.price);
    const sl = Number(t.sl);
    const tgt = Number(t.target);
    const risk = Number.isFinite(px) && Number.isFinite(sl) && px > sl ? (px - sl) : null;
    if (out === "TARGET HIT") {
      return risk && Number.isFinite(tgt) && tgt > px ? (tgt - px) / risk : 2.0;
    }
    if (out === "SL HIT") return -1.0;
    if (t.gain_7d_pct == null || t.gain_7d_pct === "") return null;
    const g = Number(t.gain_7d_pct);
    if (!Number.isFinite(g)) return null;
    const rskPct = Number(t.risk_pct);
    if (Number.isFinite(rskPct) && rskPct > 0) return g / rskPct;
    if (risk && px > 0) return ((px * g) / 100) / risk;
    return null;
  }

  function getRankAtSignal(trade, meta) {
    if (!trade) return { rank: null, inTop7: null, predates: true };
    if (trade.industry_rank_at_signal != null && Number.isFinite(Number(trade.industry_rank_at_signal))) {
      const rk = Number(trade.industry_rank_at_signal);
      return { rank: rk, inTop7: rk <= 7, predates: false };
    }
    const asof = (meta && meta.sectors && (meta.sectors.rank_since || meta.sectors.asof)) || (meta && meta.indices && meta.indices.asof) || "";
    const sigDate = String(trade.date || "").slice(0, 10);
    if (!asof || !sigDate || sigDate < asof) {
      return { rank: null, inTop7: null, predates: true };
    }
    const info = resolveSymbolSector(trade.symbol, meta);
    const rk = info && info.rank != null ? Number(info.rank) : null;
    return { rank: rk, inTop7: rk != null ? rk <= 7 : Boolean(info && info.in_top7), predates: false };
  }

  function computeTrackRecordSectorStats(trades, meta) {
    const mkBucket = () => ({ n: 0, wins: 0, rs: [] });
    const top7Pit = mkBucket();
    const otherPit = mkBucket();
    const top7Fallback = mkBucket();
    const otherFallback = mkBucket();

    for (const t of (trades || [])) {
      const rVal = computeTradeR(t);
      if (rVal == null || !Number.isFinite(rVal)) continue;
      const out = String(t.outcome || "").toUpperCase();
      const isWin = out === "TARGET HIT" || (out !== "SL HIT" && rVal > 0);
      const rkInfo = getRankAtSignal(t, meta);
      const curInfo = resolveSymbolSector(t.symbol, meta);

      if (!rkInfo.predates) {
        const b = rkInfo.inTop7 ? top7Pit : otherPit;
        b.n += 1;
        if (isWin) b.wins += 1;
        b.rs.push(rVal);
      }
      const fb = curInfo && curInfo.in_top7 ? top7Fallback : otherFallback;
      fb.n += 1;
      if (isWin) fb.wins += 1;
      fb.rs.push(rVal);
    }

    const usingPit = (top7Pit.n + otherPit.n) > 0;
    const top7 = usingPit ? top7Pit : top7Fallback;
    const other = usingPit ? otherPit : otherFallback;
    const summarize = (b) => ({
      n: b.n,
      winRatePct: b.n ? (b.wins / b.n) * 100 : null,
      avgR: b.rs.length ? b.rs.reduce((a, c) => a + c, 0) / b.rs.length : null,
    });
    return {
      usingPointInTime: usingPit,
      rankAsof: (meta && meta.sectors && (meta.sectors.rank_since || meta.sectors.asof)) || (meta && meta.indices && meta.indices.asof) || "",
      top7: summarize(top7),
      other: summarize(other),
    };
  }

  function renderTrackRecordSummary(hostEl, trades, meta) {
    if (!hostEl) return;
    if (!trades || !trades.length) {
      hostEl.classList.add("hidden");
      hostEl.innerHTML = "";
      return;
    }
    const stats = computeTrackRecordSectorStats(trades, meta);
    const fmtBucket = (b) => {
      if (!b.n) return `— (n=0)`;
      const wr = b.winRatePct != null ? `${b.winRatePct.toFixed(1)}%` : "—";
      const avg = b.avgR != null ? `${b.avgR >= 0 ? "+" : ""}${b.avgR.toFixed(2)}R` : "—";
      return `${wr} win · Avg ${avg} (n=${b.n})`;
    };
    const pitNote = !stats.usingPointInTime && stats.rankAsof
      ? ` · Grouping uses current industry map until signals on/after ${esc(stats.rankAsof)} close.`
      : "";
    hostEl.classList.remove("hidden");
    hostEl.innerHTML = `
      <div class="sd-tr-sum-stats">
        <span class="sd-tr-stat"><strong>Top-7 Industries:</strong> <span class="mono-num">${esc(fmtBucket(stats.top7))}</span></span>
        <span class="sd-tr-stat"><strong>All Other Signals:</strong> <span class="mono-num">${esc(fmtBucket(stats.other))}</span></span>
      </div>
      <div class="sd-tr-sum-note">Small samples (n &lt; 30) are unreliable — evaluate early industry differences cautiously.${pitNote}</div>
    `;
  }

  function computeTrackRecordOverview(out) {
    const trades = (out && out.forward_trades) || [];
    const byTf = (out && out.by_timeframe) || {};
    const overall = (out && out.overall) || {};
    const buckets = new Map();
    const total = { tf: "TOTAL", label: "All Timeframes", n: 0, wins: 0, rs: [] };

    for (const tf of ["1w", "1d", "1h", "15m"]) {
      buckets.set(tf, { tf: tf.toUpperCase(), label: tf.toUpperCase(), n: 0, wins: 0, rs: [] });
    }
    for (const t of trades) {
      const rVal = computeTradeR(t);
      if (rVal == null || !Number.isFinite(rVal)) continue;
      const outStr = String(t.outcome || "").toUpperCase();
      const isWin = outStr === "TARGET HIT" || (outStr !== "SL HIT" && rVal > 0);
      total.n += 1;
      if (isWin) total.wins += 1;
      total.rs.push(rVal);

      const tfKey = String(t.timeframe || "").toLowerCase();
      if (!buckets.has(tfKey)) buckets.set(tfKey, { tf: tfKey.toUpperCase(), label: tfKey.toUpperCase(), n: 0, wins: 0, rs: [] });
      const b = buckets.get(tfKey);
      b.n += 1;
      if (isWin) b.wins += 1;
      b.rs.push(rVal);
    }

    const fmtHorizonChips = (hzMap) => {
      if (!hzMap) return [];
      return ["1b", "3b", "5b", "10b"]
        .filter((k) => hzMap[k])
        .map((k) => `+${k}: ${Number(hzMap[k].win_rate_pct).toFixed(0)}% (${hzMap[k].avg_ret_pct > 0 ? "+" : ""}${Number(hzMap[k].avg_ret_pct).toFixed(2)}%)`);
    };

    const finalize = (b, hzList, fallbackWr, fallbackN) => {
      const effN = b.n > 0 ? b.n : (fallbackN || 0);
      const winRatePct = b.n > 0 ? (b.wins / b.n) * 100 : (fallbackWr != null ? Number(fallbackWr) : null);
      const avgR = b.rs.length ? b.rs.reduce((a, c) => a + c, 0) / b.rs.length : null;
      return {
        tf: b.tf,
        label: b.label,
        n: effN,
        winRatePct,
        avgR,
        smallSample: effN < 30,
        horizons: hzList,
      };
    };

    const rows = [
      finalize(total, [
        overall.win_rate_5b_pct != null ? `+5b: ${Number(overall.win_rate_5b_pct).toFixed(1)}% (${overall.avg_ret_5b_pct > 0 ? "+" : ""}${fmtNum(overall.avg_ret_5b_pct)}%)` : null,
        overall.avg_mdd_10b_pct != null ? `10b MaxDD: ${fmtNum(overall.avg_mdd_10b_pct)}%` : null,
      ].filter(Boolean), overall.win_rate_7d_pct, overall.count),
      ...Array.from(buckets.entries()).map(([k, b]) => {
        const tfStat = byTf[k] || {};
        const h = tfStat.horizons || {};
        return finalize(b, fmtHorizonChips(h), h["5b"]?.win_rate_pct, tfStat.count || 0);
      }),
    ];
    return { rows, hasSmallSample: rows.some((r) => r.smallSample) };
  }

  function renderTrackRecordOverview(hostEl, out) {
    if (!hostEl) return;
    if (!out || (!out.evaluated_signals && !(out.forward_trades || []).length)) {
      hostEl.classList.add("hidden");
      hostEl.innerHTML = "";
      return;
    }
    const ov = computeTrackRecordOverview(out);
    hostEl.classList.remove("hidden");
    hostEl.innerHTML = `
      <div class="sd-ov-grid">
        ${ov.rows.map((r) => `
          <div class="sd-ov-card${r.tf === "TOTAL" ? " sd-ov-total" : ""}">
            <div class="sd-ov-top">
              <strong>${esc(r.label)}</strong>
              <span class="pill ${r.smallSample ? "pill-stale-warn" : "pill-muted"}" title="${r.smallSample ? "Fewer than 30 evaluated signals — interpret cautiously" : "30+ evaluated signals"}">n=${esc(r.n)}${r.smallSample ? " (&lt;30)" : ""}</span>
            </div>
            <div class="sd-ov-metrics num">
              <span>Win: <strong>${r.winRatePct != null ? `${r.winRatePct.toFixed(1)}%` : "—"}</strong></span>
              <span>Avg R: <strong class="${r.avgR != null && r.avgR >= 0 ? "pos" : "neg"}">${r.avgR != null ? `${r.avgR >= 0 ? "+" : ""}${r.avgR.toFixed(2)}R` : "—"}</strong></span>
            </div>
            ${r.horizons.length ? `<div class="sd-ov-hz">${r.horizons.map((h) => `<span>${esc(h)}</span>`).join(" &middot; ")}</div>` : '<div class="sd-ov-hz">No completed horizon bars yet</div>'}
          </div>`).join("")}
      </div>
      ${ov.hasSmallSample ? '<div class="sd-tr-sum-note" style="margin-top:6px;">Caveat: Timeframes marked <strong>n &lt; 30</strong> have small sample sizes and wider variance until more closed sessions accumulate.</div>' : ""}
      <div class="sd-tr-sum-note" style="margin-top:4px;">Assumptions (n=${esc(out.evaluated_signals || (out.forward_trades || []).length)}): trigger close entry, coil-low stop, 2R target, 7-session window, <strong>0% gross</strong> (no brokerage, STT, or slippage deducted).</div>
    `;
  }

  // =========================================================================
  // PUBLIC CONTROLLER BRIDGE
  // =========================================================================
  function renderView(view, opts) {
    localState.activeView = view;
    const map = {
      sectors: ["sectorsView", renderSectorsView],
      rotation: ["rotationView", renderRotationView],
      swing: ["swingView", renderSwingView],
      journal: ["journalView", renderJournalView],
      tools: ["toolsView", renderToolsView],
      fii_dii: ["fiiDiiView", renderFiiDiiView],
    };
    const entry = map[view];
    if (!entry) return;
    const host = document.getElementById(entry[0]);
    if (host) entry[1](host, opts || {});
  }

  window.TightCoilSector = {
    _ctx: { app, esc, fmtNum, fmtPct, fmtScore, localState, renderErrorCard, starBtnHtml, wireSdInteractive },
    renderView,
    renderHoldingsPanel,
    resolveSymbolSector,
    renderIndustryBadge,
    renderInspectorSectorBlock,
    renderTrackRecordOverview,
    computeTrackRecordOverview,
    renderTrackRecordSummary,
    computeTrackRecordSectorStats,
    getRankAtSignal,
    openSwingForSymbol,
    sortRankedRows,
    onThemeChange: () => {
      if (window.TightCoilECharts && typeof window.TightCoilECharts.onThemeChange === "function") {
        try { window.TightCoilECharts.onThemeChange(); } catch (e) {}
      }
      if (localState.rrgInstance && localState.activeView === "rotation") {
        try { localState.rrgInstance.redraw(); } catch (e) {}
      }
    },
    onSearchChange: () => {
      const av = localState.activeView;
      const el = document.getElementById(`${av}View`);
      if (el && !el.classList.contains("hidden") && (av === "sectors" || av === "swing" || av === "journal" || av === "tools")) {
        renderView(av);
      }
    },
    onStarChange: () => {
      const av = localState.activeView;
      const el = document.getElementById(`${av}View`);
      if (el && !el.classList.contains("hidden") && (av === "sectors" || av === "swing" || av === "tools")) {
        renderView(av);
      }
      renderHoldingsPanel();
    },
    prefillCalculator: (vals) => {
      const host = document.getElementById("toolsView");
      if (!host || host.classList.contains("hidden")) return;
      if (vals && vals.entry) {
        const ent = host.querySelector("#tcEnt");
        if (ent) ent.value = vals.entry;
      }
      if (vals && vals.stop) {
        const sl = host.querySelector("#tcSl");
        if (sl) sl.value = vals.stop;
      }
      host.querySelector("#tcEnt")?.dispatchEvent(new Event("input"));
    },
    prefillJournal: (vals) => {
      const host = document.getElementById("journalView");
      if (!host) return;
      if (vals && vals.symbol) {
        const el = host.querySelector("#sdJSym");
        if (el) el.value = vals.symbol;
      }
      if (vals && vals.entry) {
        const el = host.querySelector("#sdJEntry");
        if (el) el.value = vals.entry;
      }
    },
    syncCalculatorFromDrawer: () => {
      const host = document.getElementById("toolsView");
      if (!host || host.classList.contains("hidden")) return;
      const cfg = app()?.getPosConfig?.() || {};
      const cap = host.querySelector("#tcCap");
      const rsk = host.querySelector("#tcRsk");
      const rm = host.querySelector("#tcRm");
      const brk = host.querySelector("#tcBrk");
      if (cap && cfg.capital != null) cap.value = cfg.capital;
      if (rsk && cfg.riskPct != null) rsk.value = cfg.riskPct;
      if (rm && cfg.rMult != null) rm.value = cfg.rMult;
      if (brk && cfg.brokerage != null) brk.value = cfg.brokerage;
    },
  };
})();
