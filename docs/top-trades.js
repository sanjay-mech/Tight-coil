(function () {
  "use strict";

  const BROKER_KEY = "tightcoil-broker-pref-v1";
  const BROKER_URLS = {
    tv: (s) => `https://in.tradingview.com/chart/?symbol=NSE%3A${encodeURIComponent(s)}`,
    dhan: (s) => `https://tv.dhan.co/?symbol=${encodeURIComponent(s)}`,
    zerodha: (s) => `https://kite.zerodha.com/chart/ext/ciq/NSE/${encodeURIComponent(s)}`,
  };
  const BROKER_LABELS = { tv: "TV", dhan: "Dhan", zerodha: "Kite" };

  function getBroker() {
    try {
      const b = localStorage.getItem(BROKER_KEY) || "tv";
      return BROKER_URLS[b] ? b : "tv";
    } catch (_) { return "tv"; }
  }

  function setBroker(b) {
    try { localStorage.setItem(BROKER_KEY, b); } catch (_) {}
  }

  function nextUpdateCountdown() {
    // Next Mon-Fri 19:00 IST update target
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const ist = new Date(utcMs + 5.5 * 3600000);
    const target = new Date(ist);
    target.setHours(19, 0, 0, 0);
    if (ist >= target || ist.getDay() === 0 || ist.getDay() === 6) {
      target.setDate(target.getDate() + (ist >= target ? 1 : 0));
      while (target.getDay() === 0 || target.getDay() === 6) {
        target.setDate(target.getDate() + 1);
      }
    }
    const diff = Math.max(0, Math.floor((target - ist) / 1000));
    const h = String(Math.floor(diff / 3600)).padStart(2, "0");
    const m = String(Math.floor((diff % 3600) / 60)).padStart(2, "0");
    const s = String(diff % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtNum(v, d = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  async function safeJson(url) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      return r.ok ? await r.json() : null;
    } catch (_) {
      return null;
    }
  }

  function pickTopTrades(ce, pe, ipo) {
    const picks = [];

    // Top CE Setups (non-ban, triggered preferred, highest score)
    const ceRows = ((ce && ce.rows) || [])
      .filter((r) => !r.in_fno_ban && (r.score || 0) >= 60)
      .sort((a, b) => (a.status === "Triggered" ? 0 : 1) - (b.status === "Triggered" ? 0 : 1) || (b.score || 0) - (a.score || 0));
    for (const r of ceRows.slice(0, 2)) {
      picks.push({
        kind: "CE",
        cls: "is-ce",
        symbol: r.symbol,
        label: r.gap_up_break ? "CE ⚡" : "CE",
        score: r.score || 0,
        status: r.status,
        entry: r.entry,
        stop: r.stop,
        target: r.target_r,
        plan: { side: "long", entry: Number(r.entry), stop: Number(r.stop), target: Number(r.target_r), entryLabel: "CE Entry", stopLabel: "Stop", targetLabel: "1.5R Tgt" },
        note: r.brk_50d_high ? "50D High Brk" : r.setup,
      });
    }

    // Top PE Setups (non-ban, sniper first, highest score)
    const peRows = ((pe && pe.rows) || [])
      .filter((r) => !r.in_fno_ban && !r.hammer_trap && (r.score || 0) >= 60)
      .sort((a, b) => (a.is_sniper ? 0 : 1) - (b.is_sniper ? 0 : 1) || (a.status === "Triggered" ? 0 : 1) - (b.status === "Triggered" ? 0 : 1) || (b.score || 0) - (a.score || 0));
    for (const r of peRows.slice(0, 2)) {
      picks.push({
        kind: "PE",
        cls: "is-pe",
        symbol: r.symbol,
        label: r.is_sniper ? "PE 🎯" : "PE",
        score: r.score || 0,
        status: r.status,
        entry: r.entry,
        stop: r.stop,
        target: r.target_2r,
        plan: { side: "short", entry: Number(r.entry), stop: Number(r.stop), target: Number(r.target_2r), entryLabel: "PE Entry", stopLabel: "Stop", targetLabel: "1.5R Tgt" },
        note: r.brk_50d_low ? "50D Low Brk" : r.setup,
      });
    }

    // Top Fresh IPO Base
    const ipoRows = ((ipo && ipo.rows) || [])
      .filter((r) => r.is_fresh_ipo && (r.status === "Triggered" || r.status === "Ready"))
      .sort((a, b) => (a.status === "Triggered" ? 0 : 1) - (b.status === "Triggered" ? 0 : 1) || (b.volume_confirmed ? 0 : 1) - (a.volume_confirmed ? 0 : 1) || (a.base_drop_pct ?? 99) - (b.base_drop_pct ?? 99));
    if (ipoRows.length) {
      const r = ipoRows[0];
      picks.push({
        kind: "IPO",
        cls: "is-ipo",
        symbol: r.symbol,
        label: r.confluence_1d_1h ? "IPO ★" : "IPO",
        score: null,
        status: r.status,
        entry: r.entry,
        stop: r.stop,
        target: r.target_2r,
        plan: r.entry != null ? { side: "long", entry: Number(r.entry), stop: Number(r.stop), target: Number(r.target_2r), entryLabel: "IPO Entry", stopLabel: "Stop", targetLabel: "2R Tgt" } : null,
        note: r.day_badge || "Fresh IPO",
      });
    }

    return picks.slice(0, 5);
  }

  async function initTopTrades() {
    const el = document.getElementById("topTradesStrip");
    if (!el) return;
    const [ce, pe, ipo, ban] = await Promise.all([
      safeJson("data/bullish_fno.json"),
      safeJson("data/bearish_fno.json"),
      safeJson("data/ipo_base_summary.json"),
      safeJson("data/fno_ban.json"),
    ]);
    const picks = pickTopTrades(ce, pe, ipo);
    if (!picks.length) {
      el.classList.add("hidden");
      return;
    }
    const banCount = (ban && Array.isArray(ban.symbols) && ban.symbols.length) || 0;
    const brk = getBroker();
    const renderStrip = () => {
      const curBrk = getBroker();
      el.innerHTML = `
        <div class="tt-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>&#127942; Today's Top Trades (${picks.length})</strong>
            <span class="tt-countdown" id="ttCountdown">Next update in ${nextUpdateCountdown()}</span>
          </div>
          <div class="tt-controls">
            ${banCount ? `<span class="tt-sub"><span class="tt-ban">F&amp;O Ban: ${banCount}</span></span>` : ""}
            <span class="tt-broker-grp" role="group" aria-label="External chart broker">
              ${[["tv", "TradingView"], ["dhan", "Dhan"], ["zerodha", "Zerodha"]].map(([k, lbl]) => `
                <button type="button" class="tt-brk-btn ${curBrk === k ? "active" : ""}" data-tt-brk="${k}">${lbl}</button>
              `).join("")}
            </span>
          </div>
        </div>
        <div class="tt-grid">
          ${picks.map((p, idx) => `
            <div class="tt-card ${p.cls}" role="button" tabindex="0" data-tt-idx="${idx}">
              <div class="tt-top">
                <strong>${esc(p.symbol)}</strong>
                <span class="tt-badge">${esc(p.label)}${p.score != null ? ` ${p.score}` : ""}</span>
              </div>
              <div class="tt-meta">
                <span>${esc(p.status)}</span>
                <span>${esc(p.note || "")}</span>
                <a class="tt-ext-link" href="${BROKER_URLS[curBrk](p.symbol)}" target="_blank" rel="noopener noreferrer" data-tt-ext="1" title="Open ${esc(p.symbol)} in ${BROKER_LABELS[curBrk]}">${BROKER_LABELS[curBrk]} &#8599;</a>
              </div>
              <div class="tt-meta">
                <span>E ${fmtNum(p.entry)}</span>
                <span>SL ${fmtNum(p.stop)}</span>
                <span>Tgt ${fmtNum(p.target)}</span>
              </div>
            </div>`).join("")}
        </div>
      `;
      el.querySelectorAll("[data-tt-brk]").forEach((btn) => {
        btn.addEventListener("click", () => {
          setBroker(btn.getAttribute("data-tt-brk"));
          renderStrip();
        });
      });
      el.querySelectorAll("[data-tt-ext]").forEach((a) => {
        a.addEventListener("click", (e) => e.stopPropagation());
      });
      el.querySelectorAll("[data-tt-idx]").forEach((card) => {
        card.addEventListener("click", () => {
          const p = picks[Number(card.getAttribute("data-tt-idx"))];
          if (!p) return;
          if (window.TightCoilApp && typeof window.TightCoilApp.selectSymbol === "function") {
            window.TightCoilApp.selectSymbol(p.symbol, "1d", p.plan || null);
          }
        });
      });
    };
    el.classList.remove("hidden");
    renderStrip();
    if (!window._tcNextUpdTimer) {
      window._tcNextUpdTimer = setInterval(() => {
        const cd = document.getElementById("ttCountdown");
        if (cd) cd.textContent = `Next update in ${nextUpdateCountdown()}`;
      }, 1000);
    }
    void brk;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initTopTrades);
  } else {
    initTopTrades();
  }
})();
