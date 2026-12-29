(function () {
  "use strict";

  const STARRED_KEY = "tightcoil-starred";

  const state = {
    data: null,
    loading: false,
    error: null,
    watchlistOnly: false,
    fnoOnly: false,
    showResults: true,
    showLockin: true,
    symbolFilter: "",
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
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

  async function ensureLoaded(container) {
    if (state.data || state.loading) return;
    state.loading = true;
    state.error = null;
    renderAll(container);
    try {
      const r = await fetch("data/events.json", { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state.data = await r.json();
    } catch (err) {
      state.error = err.message || "Failed to load events calendar.";
    } finally {
      state.loading = false;
      renderAll(container);
    }
  }

  function renderBadges(ev) {
    const out = [];
    if (ev.is_fno) {
      out.push(`<span class="ev-fno-pill" title="F&amp;O stock — watch for IV crush / gap risk around event">F&amp;O</span>`);
    }
    if (ev.type === "results") {
      out.push(`<span class="ev-type-pill ev-results">&#9733; Results</span>`);
    } else {
      out.push(`<span class="ev-type-pill ev-lockin">Lock-in</span>`);
    }
    if (ev.rs != null && Number.isFinite(Number(ev.rs))) {
      const rv = Number(ev.rs);
      const cls = rv >= 80 ? "tc-rs-hi" : rv >= 60 ? "tc-rs-mid" : "tc-rs-lo";
      out.push(`<span class="tc-rs-badge ${cls}">RS ${Math.round(rv)}</span>`);
    }
    if (ev.circuit_band != null && Number.isFinite(Number(ev.circuit_band))) {
      const b = Number(ev.circuit_band);
      out.push(b === 0
        ? `<span class="tc-ckt-badge tc-ckt-none">No ckt</span>`
        : `<span class="tc-ckt-badge">Ckt ${b}%</span>`);
    }
    if (ev.momentum_group) {
      out.push(`<span class="ev-mom">&#9733; momentum group</span>`);
    }
    return out.join("");
  }

  function renderAll(container) {
    if (state.loading && !state.data) {
      container.innerHTML = `<div class="ev-wrap"><div class="ev-card">Loading events calendar for the next 30 days...</div></div>`;
      return;
    }
    if (state.error && !state.data) {
      container.innerHTML = `<div class="ev-wrap"><div class="ev-card ev-error">Could not load events calendar: ${esc(state.error)}</div></div>`;
      return;
    }
    const d = state.data;
    if (!d || !Array.isArray(d.groups)) {
      container.innerHTML = `<div class="ev-wrap"><div class="ev-card">No events calendar data available yet.</div></div>`;
      return;
    }

    const officialResultSyms = new Set();
    d.groups.forEach((g) => {
      (g.events || []).forEach((ev) => {
        if (ev.type === "results" && ev.source === "nse_event_calendar") {
          officialResultSyms.add(String(ev.symbol || "").toUpperCase());
        }
      });
    });

    const symQ = String(state.symbolFilter || "").trim().toUpperCase();
    const starred = getStarred();
    const filteredGroups = d.groups
      .map((g) => {
        const evs = (g.events || []).filter((ev) => {
          const evSym = String(ev.symbol || "").toUpperCase();
          if (ev.type === "results" && ev.source === "earnings_cache" && officialResultSyms.has(evSym)) {
            return false;
          }
          if (symQ) return evSym === symQ;
          if (ev.type === "results" && !state.showResults) return false;
          if (ev.type === "lockin" && !state.showLockin) return false;
          if (state.fnoOnly && !ev.is_fno) return false;
          if (state.watchlistOnly && !starred.has(evSym)) return false;
          return true;
        });
        return evs.length ? { ...g, events: evs } : null;
      })
      .filter(Boolean);

    const fnoSum = d.fno_summary || { today: 0, next_7d: 0, total_30d: 0 };
    const fno7d = [];
    d.groups.forEach((g) => {
      (g.events || []).forEach((ev) => {
        const da = ev.days_away != null ? Number(ev.days_away) : (ev.days_left != null ? Number(ev.days_left) : 999);
        if (ev.is_fno && da >= 0 && da <= 7) {
          fno7d.push({ ...ev, days_away: da, dateLabel: g.label || g.date });
        }
      });
    });

    const shownCount = filteredGroups.reduce((acc, g) => acc + g.events.length, 0);
    const counts = d.counts || { total: 0, results: 0, lockin: 0, fno: fnoSum.total_30d || 0 };

    container.innerHTML = `
      <div class="ev-wrap">
        <div class="ev-card ev-header">
          <div>
            <h2 class="ev-title">Events Calendar</h2>
            <p class="ev-sub">Announced results dates &amp; verified anchor lock-in expiries for the next ${d.window_days || 30} days, grouped by date.</p>
          </div>
          <div class="ev-meta">
            <div>${esc(d.asof || "")} &rarr; ${esc(d.end_date || "")}</div>
            <div>Last updated: ${esc(d.updated_at_ist || "N/A")}</div>
          </div>
        </div>

        <div class="ev-disclaimer">
          <strong>Education only, not investment advice, not SEBI-registered.</strong> Verify exact dates on NSE / company filings. Lock-in dates appear only when verified in RHP/NSE filings (never guessed).
        </div>

        <section class="ev-card ev-fno-watch" aria-label="F&O events next 7 days">
          <div class="ev-day-head">
            <strong>&#9889; F&amp;O Events &amp; Results Watch (Next 7 Days)</strong>
            <span class="ev-when">Today: <strong>${fnoSum.today || 0}</strong> &middot; 7D: <strong>${fnoSum.next_7d || 0}</strong> &middot; 30D: <strong>${fnoSum.total_30d || 0}</strong></span>
          </div>
          ${fno7d.length ? `
            <div class="ev-fno-grid">
              ${fno7d.map((ev) => {
                const up = String(ev.symbol || "").toUpperCase();
                const dayTxt = ev.days_away === 0 ? "TODAY" : ev.days_away === 1 ? "1d" : `${ev.days_away}d`;
                const dayCls = ev.days_away <= 1 ? "is-urgent" : "";
                return `
                  <button type="button" class="ev-fno-card" data-ev-sym="${esc(up)}">
                    <div class="ev-fno-top">
                      <strong>${esc(up)}</strong>
                      <span class="ev-days-pill ${dayCls}">${dayTxt}</span>
                    </div>
                    <div class="ev-fno-meta">${ev.type === "results" ? "&#9733; Results" : "Lock-in"} &middot; ${esc(ev.dateLabel)}</div>
                  </button>`;
              }).join("")}
            </div>` : `<div class="ev-fno-empty">No announced F&amp;O results or events in the next 7 days. Use the <strong>F&amp;O Only</strong> filter below to view the full 30-day calendar.</div>`}
        </section>

        <div class="ev-card ev-controls">
          <label class="ev-toggle${state.fnoOnly ? " active" : ""}">
            <input type="checkbox" id="evFnoOnly" ${state.fnoOnly ? "checked" : ""} />
            F&amp;O Only (${counts.fno || fnoSum.total_30d || 0})
          </label>
          <label class="ev-toggle${state.watchlistOnly ? " active" : ""}">
            <input type="checkbox" id="evWatchOnly" ${state.watchlistOnly ? "checked" : ""} />
            Watchlist only
          </label>
          <label class="ev-toggle${state.showResults ? " active" : ""}">
            <input type="checkbox" id="evShowRes" ${state.showResults ? "checked" : ""} />
            Results (${counts.results || 0})
          </label>
          <label class="ev-toggle${state.showLockin ? " active" : ""}">
            <input type="checkbox" id="evShowLock" ${state.showLockin ? "checked" : ""} />
            Lock-in (${counts.lockin || 0})
          </label>
          ${symQ ? `<button type="button" class="press ev-toggle active" id="evClearSym" style="cursor:pointer;" title="Show all stocks">Filtered: <strong>${esc(symQ)}</strong> &times;</button>` : ""}
          <span class="ev-summary">Showing <strong>${shownCount}</strong> event(s) across ${filteredGroups.length} day(s)</span>
        </div>

        ${filteredGroups.length ? filteredGroups.map((g) => `
          <section class="ev-card ev-day" aria-label="Events on ${esc(g.label)}">
            <div class="ev-day-head">
              <strong>${esc(g.label)}</strong>
              <span class="ev-when">${esc(g.when)} &middot; ${g.events.length}</span>
            </div>
            <div class="ev-rows">
              ${g.events.map((ev) => {
                const up = String(ev.symbol || "").toUpperCase();
                const isStar = starred.has(up);
                return `
                  <div class="ev-row">
                    <button type="button" class="star-btn${isStar ? " starred" : ""}" data-ev-star="${esc(up)}" aria-pressed="${isStar}" aria-label="Star ${esc(up)}">${isStar ? "&#9733;" : "&#9734;"}</button>
                    <button type="button" class="ev-sym-btn" data-ev-sym="${esc(up)}">${esc(up)}</button>
                    ${renderBadges(ev)}
                    ${ev.industry ? `<span class="ev-ind">${esc(ev.industry)}</span>` : ""}
                    ${ev.note ? `<span class="ev-note">${esc(ev.note)}</span>` : ""}
                  </div>`;
              }).join("")}
            </div>
          </section>`).join("") : `<div class="ev-card ev-empty">No upcoming events match your filters for the next ${d.window_days || 30} days.</div>`}
      </div>
    `;

    container.querySelector("#evFnoOnly")?.addEventListener("change", (e) => {
      state.fnoOnly = e.target.checked;
      renderAll(container);
    });
    container.querySelector("#evWatchOnly")?.addEventListener("change", (e) => {
      state.watchlistOnly = e.target.checked;
      renderAll(container);
    });
    container.querySelector("#evShowRes")?.addEventListener("change", (e) => {
      state.showResults = e.target.checked;
      renderAll(container);
    });
    container.querySelector("#evShowLock")?.addEventListener("change", (e) => {
      state.showLockin = e.target.checked;
      renderAll(container);
    });
    container.querySelector("#evClearSym")?.addEventListener("click", () => {
      state.symbolFilter = "";
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("sym");
        window.history.replaceState({}, "", url.pathname + (url.search || "") + (url.hash || ""));
      } catch (_) {}
      renderAll(container);
    });

    container.querySelectorAll("[data-ev-star]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-ev-star");
        const on = toggleStar(sym);
        btn.classList.toggle("starred", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.innerHTML = on ? "&#9733;" : "&#9734;";
        if (state.watchlistOnly && !on) renderAll(container);
      });
    });

    container.querySelectorAll("[data-ev-sym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-ev-sym");
        if (sym && window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
          window.TightCoilApp.selectSymbol(sym, "1d");
        }
      });
    });
  }

  window.TightCoilEvents = {
    async render(container) {
      if (!container) return;
      try {
        const sym = (new URLSearchParams(window.location.search).get("sym") || "").trim().toUpperCase();
        if (sym) {
          state.symbolFilter = sym;
          state.showResults = true;
          state.showLockin = true;
          state.fnoOnly = false;
          state.watchlistOnly = false;
        }
      } catch (_) {}
      await ensureLoaded(container);
      renderAll(container);
    },
  };
})();
