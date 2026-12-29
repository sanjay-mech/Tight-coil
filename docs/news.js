(function () {
  "use strict";

  const STARRED_KEY = "tightcoil-starred";

  const state = {
    data: null,
    mediaItems: [],
    loading: false,
    error: null,
    activeTab: "ipos",
    sentimentFilter: "All",
    search: "",
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeHttpsUrl(raw) {
    try {
      const s = String(raw || "").trim();
      if (!s) return "";
      const u = new URL(s);
      if (u.protocol !== "https:") return "";
      return u.href;
    } catch (_) {
      return "";
    }
  }

  function safeInt(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : (fallback || 0);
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

  const NEWS_CACHE_TTL_MS = 5 * 60 * 1000;

  async function ensureLoaded(container) {
    // M-68: Refresh in-memory news after TTL instead of caching forever
    const isFresh = state.data && state.loadedAt && (Date.now() - state.loadedAt) < NEWS_CACHE_TTL_MS;
    if (isFresh || state.loading) return;
    state.loading = true;
    state.error = null;
    renderAll(container);
    try {
      const [r, mr] = await Promise.all([
        fetch("data/news_filings.json", { cache: "no-store" }),
        fetch("data/sector/news.json", { cache: "no-store" }).catch(() => null),
      ]);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state.data = await r.json();
      if (mr && mr.ok) {
        const md = await mr.json();
        const rawMap = (md && md.items) || {};
        const flat = [];
        Object.entries(rawMap).forEach(([sym, arr]) => {
          if (!Array.isArray(arr)) return;
          arr.slice(0, 2).forEach((entry) => {
            if (!Array.isArray(entry) || entry.length < 4) return;
            const title = String(entry[1] || "").trim();
            const url = String(entry[3] || "").trim();
            if (!title || !url || /^sensex\s*>>/i.test(title)) return;
            flat.push({
              symbol: String(sym).toUpperCase(),
              an_dt: String(entry[0] || ""),
              time_ist: String(entry[0] || ""),
              subject: title,
              description: "Unverified media headline (Google News RSS).",
              url,
              sentiment: "Neutral",
              matched_keyword: null,
              industry: null,
              is_media: true,
            });
          });
        });
        flat.sort((a, b) => String(b.an_dt).localeCompare(String(a.an_dt)));
        state.mediaItems = flat.slice(0, 120);
      }
    } catch (err) {
      state.error = err.message || "Failed to load NSE filings.";
    } finally {
      state.loadedAt = Date.now();
      state.loading = false;
      renderAll(container);
    }
  }

  function renderBadges(c) {
    const out = [];
    if (c.rs != null && Number.isFinite(Number(c.rs))) {
      const rv = Number(c.rs);
      const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
      out.push(`<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`);
    }
    if (c.circuit_band != null && Number.isFinite(Number(c.circuit_band))) {
      const b = Number(c.circuit_band);
      out.push(b === 0
        ? `<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`
        : `<span class="tc-ckt-badge">Ckt ${b}%</span>`);
    }
    if (c.momentum_group) {
      out.push(`<span class="nw-badge-mom">&#9733; momentum group</span>`);
    }
    return out.join("");
  }

  function renderAll(container) {
    if (state.loading && !state.data) {
      container.innerHTML = `<div class="nw-wrap"><div class="nw-card">Loading NSE filings from the last 10 days...</div></div>`;
      return;
    }
    if (state.error && !state.data) {
      container.innerHTML = `<div class="nw-wrap"><div class="nw-card nw-error">Could not load NSE filings: ${esc(state.error)}</div></div>`;
      return;
    }
    const d = state.data;
    if (!d || !d.tabs) {
      container.innerHTML = `<div class="nw-wrap"><div class="nw-card">No filings data available yet.</div></div>`;
      return;
    }

    const counts = d.counts || {};
    const isMediaTab = state.activeTab === "media";
    const tabItems = isMediaTab ? state.mediaItems : (d.tabs[state.activeTab] || []);
    const tabCnt = isMediaTab
      ? { all: tabItems.length, positive: 0, negative: 0, neutral: tabItems.length }
      : (counts[state.activeTab] || { all: tabItems.length, positive: 0, negative: 0, neutral: 0 });
    const q = state.search.trim().toUpperCase();
    const filtered = tabItems.filter((c) => {
      if (state.sentimentFilter !== "All" && c.sentiment !== state.sentimentFilter) return false;
      if (q && !String(c.symbol || "").toUpperCase().includes(q) && !String(c.subject || "").toUpperCase().includes(q) && !String(c.description || "").toUpperCase().includes(q)) return false;
      return true;
    });
    const starred = getStarred();

    container.innerHTML = `
      <div class="nw-wrap">
        <div class="nw-card nw-header">
          <div>
            <h2 class="nw-title">NSE Filings News</h2>
            <p class="nw-sub">Last ${safeInt(d.lookback_days, 10)} days of official NSE corporate announcements, newest first, duplicates removed.</p>
          </div>
          <div class="nw-meta">
            <div>Source: ${esc(d.source || "NSE")}</div>
            <div>Last updated: ${esc(d.updated_at_ist || d.asof || "N/A")}</div>
          </div>
        </div>

        <div class="nw-disclaimer">
          <strong>Tags are automatic — please read the original filing first.</strong> Education only, not investment advice, not SEBI-registered.
        </div>

        <div class="nw-tabs" role="tablist">
          ${[
            ["ipos", "IPOs", safeInt(counts.ipos && counts.ipos.all, 0)],
            ["swing", "Swing setups", safeInt(counts.swing && counts.swing.all, 0)],
            ["weekly", "Weekly setups", safeInt(counts.weekly && counts.weekly.all, 0)],
            ["media", "Media (Google News)", safeInt(state.mediaItems.length, 0)],
          ].map(([k, lbl, n]) => `
            <button type="button" class="press nw-tab${state.activeTab === k ? " active" : ""}" data-nw-tab="${k}" role="tab" aria-selected="${state.activeTab === k}">
              ${esc(lbl)} <span class="nw-tab-cnt">${n}</span>
            </button>`).join("")}
        </div>

        ${(() => {
          if (state.sentimentFilter !== "All" || q) return "";
          const hiNeg = tabItems.filter((c) => c.sentiment === "Negative");
          const hiPos = tabItems.filter((c) => c.sentiment === "Positive");
          if (!hiNeg.length && !hiPos.length) return "";
          const renderMini = (c) => {
            const cls = c.sentiment === "Positive" ? "is-pos" : "is-neg";
            return `
              <div class="nw-hi-card ${cls}">
                <div class="nw-hi-top">
                  <button type="button" class="nw-sym-btn" data-nw-sym="${esc(c.symbol)}">${esc(c.symbol)}</button>
                  <span class="nw-sent-tag ${cls}">${esc(c.sentiment)}</span>
                  ${c.ai_category ? `<span class="nw-cat-pill">${esc(c.ai_category)}</span>` : ""}
                  <span class="nw-time">${esc(c.time_ist || "")}</span>
                </div>
                <div class="nw-hi-subj">${esc(c.subject)}${c.matched_keyword ? ` <span class="nw-kw">&ldquo;${esc(c.matched_keyword)}&rdquo;</span>` : ""}</div>
                ${c.ai_summary
                  ? `<div class="nw-ai-summary"><span class="nw-ai-tag">AI</span>${esc(c.ai_summary)}</div>`
                  : (c.description ? `<div class="nw-hi-desc">${esc(c.description.slice(0, 140))}${c.description.length > 140 ? "…" : ""}</div>` : "")}
                ${safeHttpsUrl(c.url) ? `<a href="${esc(safeHttpsUrl(c.url))}" target="_blank" rel="noopener noreferrer" class="nw-link" style="margin-left:0;">Original filing &nearr;</a>` : ""}
              </div>`;
          };
          return `
            <section class="nw-card nw-hi-box" aria-label="Highlighted positive and negative filings">
              <div class="nw-hi-head">
                <strong>Highlighted Signals</strong>
                <span class="nw-hi-counts">
                  ${hiNeg.length ? `<span class="nw-neg">${hiNeg.length} Negative</span>` : ""}
                  ${hiPos.length ? `<span class="nw-pos">${hiPos.length} Positive</span>` : ""}
                </span>
              </div>
              <div class="nw-hi-grid">
                ${[...hiNeg, ...hiPos].slice(0, 12).map(renderMini).join("")}
              </div>
            </section>`;
        })()}

        <div class="nw-card nw-controls">
          <div class="nw-filters">
            ${["All", "Positive", "Negative"].map((f) => {
              const n = f === "All" ? tabCnt.all : f === "Positive" ? tabCnt.positive : tabCnt.negative;
              return `<button type="button" class="nw-filt${state.sentimentFilter === f ? " active" : ""}" data-nw-filt="${f}">${f} (${n})</button>`;
            }).join("")}
          </div>
          <input type="search" id="nwSearch" class="nw-input" placeholder="Search symbol or keyword..." value="${esc(state.search)}" />
          <div class="nw-summary">
            Showing <strong>${filtered.length}</strong> of ${tabCnt.all} &middot;
            <span class="nw-pos">${tabCnt.positive} Positive</span> &middot;
            <span class="nw-neg">${tabCnt.negative} Negative</span> &middot;
            <span class="nw-neu">${tabCnt.neutral} Neutral</span>
          </div>
        </div>

        <div class="nw-list">
          ${filtered.length ? filtered.map((c) => {
            const sCls = c.sentiment === "Positive" ? "is-pos" : c.sentiment === "Negative" ? "is-neg" : "is-neu";
            const isStar = starred.has(String(c.symbol || "").toUpperCase());
            return `
              <article class="nw-card nw-item ${sCls}">
                <div class="nw-item-head">
                  <div class="nw-item-left">
                    <button type="button" class="star-btn${isStar ? " starred" : ""}" data-nw-star="${esc(c.symbol)}" aria-pressed="${isStar}" aria-label="Star ${esc(c.symbol)}">${isStar ? "&#9733;" : "&#9734;"}</button>
                    <button type="button" class="nw-sym-btn" data-nw-sym="${esc(c.symbol)}">${esc(c.symbol)}</button>
                    <span class="nw-sent-tag ${sCls}">${esc(c.sentiment)}</span>
                    ${c.ai_category ? `<span class="nw-cat-pill">${esc(c.ai_category)}</span>` : ""}
                    ${renderBadges(c)}
                  </div>
                  <span class="nw-time">${esc(c.time_ist || c.an_dt || "")}</span>
                </div>
                <div class="nw-subj">${esc(c.subject)}</div>
                ${c.ai_summary ? `<div class="nw-ai-summary"><span class="nw-ai-tag">AI</span>${esc(c.ai_summary)}</div>` : ""}
                ${c.description ? `<p class="nw-desc">${esc(c.description)}</p>` : ""}
                <div class="nw-item-foot">
                  ${c.industry ? `<span class="nw-ind">${esc(c.industry)}</span>` : ""}
                  ${c.matched_keyword ? `<span class="nw-kw">Auto-tag keyword: &ldquo;${esc(c.matched_keyword)}&rdquo;</span>` : ""}
                  ${safeHttpsUrl(c.url) ? `<a href="${esc(safeHttpsUrl(c.url))}" target="_blank" rel="noopener noreferrer" class="nw-link">${c.is_media ? "Read article" : "Read the filing"} &nearr;</a>` : ""}
                </div>
              </article>`;
          }).join("") : `<div class="nw-card nw-empty">No filings match your selected filter.</div>`}
        </div>
      </div>
    `;

    container.querySelectorAll("[data-nw-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.getAttribute("data-nw-tab");
        renderAll(container);
      });
    });

    container.querySelectorAll("[data-nw-filt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.sentimentFilter = btn.getAttribute("data-nw-filt");
        renderAll(container);
      });
    });

    const inp = container.querySelector("#nwSearch");
    if (inp) {
      inp.addEventListener("input", (e) => {
        state.search = e.target.value;
        const pos = e.target.selectionStart;
        renderAll(container);
        const nxt = container.querySelector("#nwSearch");
        if (nxt) { nxt.focus(); try { nxt.setSelectionRange(pos, pos); } catch (_) {} }
      });
    }

    container.querySelectorAll("[data-nw-star]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-nw-star");
        const on = toggleStar(sym);
        btn.classList.toggle("starred", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.innerHTML = on ? "&#9733;" : "&#9734;";
      });
    });

    container.querySelectorAll("[data-nw-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-nw-sym");
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });
  }

  function selectBestTabForSymbol(sym) {
    const up = String(sym || "").trim().toUpperCase();
    if (!up || !state.data || !state.data.tabs) return;
    const order = ["ipos", "swing", "weekly"];
    for (const k of order) {
      const arr = state.data.tabs[k] || [];
      if (arr.some((c) => String(c.symbol || "").toUpperCase() === up)) {
        state.activeTab = k;
        return;
      }
    }
    if ((state.mediaItems || []).some((c) => String(c.symbol || "").toUpperCase() === up)) {
      state.activeTab = "media";
    }
  }

  window.TightCoilNews = {
    async render(container) {
      if (!container) return;
      let sym = "";
      try {
        sym = (new URLSearchParams(window.location.search).get("sym") || "").trim().toUpperCase();
        if (sym) {
          state.search = sym;
          state.sentimentFilter = "All";
        }
      } catch (_) {}
      await ensureLoaded(container);
      if (sym) selectBestTabForSymbol(sym);
      renderAll(container);
    },
  };
})();
