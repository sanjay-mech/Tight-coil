(function () {
  "use strict";

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  async function fetchJsonSafe(url) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) {
      return null;
    }
  }

  function injectStyles() {
    if (document.getElementById("ttPlusStyle")) return;
    const st = document.createElement("style");
    st.id = "ttPlusStyle";
    st.textContent = `
      .ttp-fab {
        position: fixed;
        right: 12px;
        bottom: 12px;
        z-index: 100;
        cursor: pointer;
        border: 1px solid #0f172a;
        border-radius: 999px;
        padding: 6px 12px;
        font-size: 11px;
        font-weight: 700;
        background: #0f172a;
        color: #ffd43b;
        box-shadow: 0 3px 10px rgba(0,0,0,.18);
      }
      @media (max-width: 1024px) {
        .ttp-fab { bottom: calc(74px + env(safe-area-inset-bottom, 0px)); right: 10px; }
      }
      .ttp-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2200;
        background: rgba(15,23,42,.58);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 12px;
      }
      .ttp-modal {
        width: min(820px, 100%);
        max-height: 88vh;
        display: flex;
        flex-direction: column;
        background: #fff;
        color: #0f172a;
        border: 2px solid #0f172a;
        border-radius: 14px;
        box-shadow: 0 20px 50px rgba(0,0,0,.28);
        overflow: hidden;
        font-family: inherit;
      }
      [data-theme="dark"] .ttp-modal {
        background: #14161a;
        color: #e5e7eb;
        border-color: #374151;
      }
      .ttp-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        border-bottom: 1px solid rgba(100,116,139,.25);
        font-weight: 700;
        font-size: 14px;
      }
      .ttp-close {
        cursor: pointer;
        border: 1px solid rgba(100,116,139,.35);
        border-radius: 8px;
        padding: 2px 9px;
        background: transparent;
        color: inherit;
        font-size: 16px;
        font-weight: 700;
      }
      .ttp-tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 8px 12px;
        border-bottom: 1px solid rgba(100,116,139,.22);
      }
      .ttp-tab {
        cursor: pointer;
        white-space: nowrap;
        border: 1px solid rgba(100,116,139,.35);
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 600;
        background: transparent;
        color: inherit;
      }
      .ttp-tab.active {
        background: #ffd43b;
        color: #0f172a;
        border-color: #0f172a;
      }
      .ttp-body {
        padding: 12px 14px;
        overflow-y: auto;
        font-size: 12px;
        line-height: 1.45;
      }
      .ttp-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 10px;
        align-items: center;
      }
      .ttp-btn {
        cursor: pointer;
        border: 1px solid #0f172a;
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 700;
        background: #ffd43b;
        color: #0f172a;
      }
      .ttp-btn-sec {
        background: transparent;
        color: inherit;
        border-color: rgba(100,116,139,.45);
      }
      .ttp-badge {
        display: inline-flex;
        align-items: center;
        white-space: nowrap;
        padding: 2px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.2;
      }
      .ttp-ok { background: #e7f7ee; color: #0f6b3a; }
      .ttp-warn { background: #fff7e0; color: #8a5a00; }
      .ttp-table { width: 100%; border-collapse: collapse; font-size: 11px; table-layout: auto; }
      .ttp-table th, .ttp-table td {
        text-align: left;
        padding: 6px 4px;
        border-bottom: 1px solid rgba(100,116,139,.2);
        white-space: nowrap;
      }
      @media (max-width: 480px) {
        .ttp-body { padding: 10px 8px; }
        .ttp-table { font-size: 10.5px; }
        .ttp-table th, .ttp-table td { padding: 5px 3px; }
        .ttp-badge { padding: 2px 5px; font-size: 9.5px; }
      }
    `;
    document.head.appendChild(st);
  }

  async function renderMtfTab(body) {
    body.appendChild(el("div", "", "Loading Multi-Timeframe matrix..."));
    const sum = await fetchJsonSafe("data/summary.json");
    body.textContent = "";
    const results = (sum && sum.results) || {};
    const tfs = ["1w", "1d", "1h", "15m"];
    const map = {};
    tfs.forEach((tf) => {
      const obj = results[tf] || {};
      (obj.breakouts || []).forEach((r) => {
        const s = String(r.symbol || "").toUpperCase();
        if (!s) return;
        map[s] = map[s] || { sym: s, tfs: {}, count: 0 };
        if (!map[s].tfs[tf]) map[s].count += 1;
        map[s].tfs[tf] = "BK";
      });
      (obj.watchlist || []).forEach((r) => {
        const s = String(r.symbol || "").toUpperCase();
        if (!s) return;
        map[s] = map[s] || { sym: s, tfs: {}, count: 0 };
        if (!map[s].tfs[tf]) { map[s].count += 1; map[s].tfs[tf] = "COIL"; }
      });
    });
    const rows = Object.values(map).sort((a, b) => b.count - a.count || a.sym.localeCompare(b.sym)).slice(0, 35);
    if (!rows.length) {
      body.appendChild(el("div", "", "No multi-timeframe alignments found."));
      return;
    }
    const tbl = el("table", "ttp-table");
    const thead = el("thead");
    const hr = el("tr");
    ["Symbol", "Align", "1W", "1D", "1H", "15M"].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tbody = el("tbody");
    rows.forEach((r) => {
      const tr = el("tr");
      tr.appendChild(el("td", "", r.sym));
      const cTd = el("td");
      cTd.appendChild(el("span", `ttp-badge ${r.count >= 3 ? "ttp-ok" : r.count === 2 ? "ttp-warn" : ""}`, `${r.count} TF`));
      tr.appendChild(cTd);
      tfs.forEach((tf) => {
        const td = el("td");
        const v = r.tfs[tf];
        if (v) td.appendChild(el("span", `ttp-badge ${v === "BK" ? "ttp-ok" : "ttp-warn"}`, v));
        else td.textContent = "—";
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    body.appendChild(tbl);
  }

  async function renderShareTab(body, mode, theme) {
    const curMode = mode || "1d";
    const curTheme = theme || "dark";
    const toggleRow = el("div", "ttp-row");
    [
      ["1d", "1D Tight-Coil"],
      ["1w", "Weekly (1W)"],
      ["fno", "F&O Coils"],
      ["ipo", "IPO Base"],
    ].forEach(([m, lbl]) => {
      const b = el("button", `ttp-tab${curMode === m ? " active" : ""}`, lbl);
      b.type = "button";
      b.addEventListener("click", () => { body.textContent = ""; renderShareTab(body, m, curTheme); });
      toggleRow.appendChild(b);
    });
    const themeBtn = el("button", "ttp-btn ttp-btn-sec", curTheme === "dark" ? "Light Card" : "Dark Card");
    themeBtn.type = "button";
    themeBtn.addEventListener("click", () => { body.textContent = ""; renderShareTab(body, curMode, curTheme === "dark" ? "light" : "dark"); });
    toggleRow.appendChild(themeBtn);
    body.appendChild(toggleRow);

    const pal = curTheme === "light"
      ? { bg: "#f8fafc", row: "#e2e8f0", title: "#0f172a", sub: "#475569", text: "#0f172a", green: "#15803d", amber: "#b45309", accent: "#0284c7" }
      : { bg: "#101216", row: "#1e232a", title: "#ffd43b", sub: "#94a3b8", text: "#ffffff", green: "#4ade80", amber: "#ffd43b", accent: "#38bdf8" };

    const canvas = document.createElement("canvas");
    canvas.width = 760;
    canvas.height = 420;
    canvas.style.cssText = "width:100%;max-width:760px;border-radius:12px;border:1px solid #cbd5e1;display:block;margin-bottom:10px;";
    const ctx = canvas.getContext("2d");

    let asof = "Latest";
    let filePrefix = "tradematrix_top_setups";
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, 760, 420);

    if (curMode === "ipo") {
      filePrefix = "tradematrix_ipo_bases";
      const ipoData = await fetchJsonSafe("data/ipo_base_summary.json");
      asof = String((ipoData && ipoData.generated_at_ist) || "Latest");
      const allRows = (ipoData && Array.isArray(ipoData.rows)) ? ipoData.rows : [];
      const priority = { Triggered: 0, Ready: 1, Watching: 2 };
      const top = allRows
        .filter((r) => r && r.symbol)
        .sort((a, b) => (priority[a.status] ?? 9) - (priority[b.status] ?? 9) || (Number(a.trading_day_num) || 999) - (Number(b.trading_day_num) || 999))
        .slice(0, 6);

      ctx.fillStyle = pal.accent;
      ctx.font = "bold 28px sans-serif";
      ctx.fillText("TradeMatrix · Top IPO Base Setups", 30, 52);
      ctx.fillStyle = pal.sub;
      ctx.font = "16px sans-serif";
      ctx.fillText(`As of ${asof} · Educational only, not SEBI advice`, 30, 82);

      if (!top.length) {
        ctx.fillStyle = pal.text;
        ctx.font = "18px sans-serif";
        ctx.fillText("No IPO Base rows available in data/ipo_base_summary.json", 30, 150);
      } else {
        ctx.font = "bold 17px sans-serif";
        top.forEach((r, idx) => {
          const y = 132 + idx * 42;
          ctx.fillStyle = pal.row;
          ctx.fillRect(30, y - 24, 700, 34);
          ctx.fillStyle = pal.text;
          ctx.fillText(`${idx + 1}. ${r.symbol}`, 44, y);
          const st = String(r.status || "Watch").toUpperCase();
          ctx.fillStyle = st === "TRIGGERED" ? pal.green : st === "READY" ? pal.amber : pal.sub;
          ctx.fillText(st, 245, y);
          ctx.fillStyle = pal.accent;
          const dayTxt = r.day_badge || (r.trading_day_num ? `Day ${r.trading_day_num}` : "—");
          ctx.fillText(String(dayTxt), 390, y);
          ctx.fillStyle = pal.text;
          ctx.fillText(`₹${Number(r.close || 0).toFixed(2)}`, 495, y);
          const rngTxt = Number.isFinite(Number(r.range_pct)) ? `${Number(r.range_pct).toFixed(1)}%` : "—";
          ctx.fillText(`Rng ${rngTxt}`, 620, y);
        });
      }
    } else {
      const sum = await fetchJsonSafe("data/summary.json");
      const tfKey = curMode === "1w" ? "1w" : "1d";
      const bucket = (sum && sum.results && sum.results[tfKey]) || {};
      let top = [...(bucket.breakouts || []), ...(bucket.watchlist || [])];
      if (curMode === "fno") {
        filePrefix = "tradematrix_fno_coils";
        top = top.filter((r) => String(r.universe || "").toUpperCase().includes("F&O") || String(r.universe || "").toUpperCase().includes("FNO"));
      } else if (curMode === "1w") {
        filePrefix = "tradematrix_weekly_setups";
      }
      top = top.slice(0, 6);
      asof = String((sum && (sum.data_asof || sum.generated_at_ist)) || "Latest");

      const heading = curMode === "1w" ? "TradeMatrix · Weekly (1W) Setups" : curMode === "fno" ? "TradeMatrix · F&O Coils" : "TradeMatrix · Top 1D Setups";
      ctx.fillStyle = pal.title;
      ctx.font = "bold 28px sans-serif";
      ctx.fillText(heading, 30, 52);
      ctx.fillStyle = pal.sub;
      ctx.font = "16px sans-serif";
      ctx.fillText(`As of ${asof} · Educational only, not SEBI advice`, 30, 82);

      if (!top.length) {
        ctx.fillStyle = pal.text;
        ctx.font = "18px sans-serif";
        ctx.fillText("No setups in this bucket right now.", 30, 150);
      } else {
        ctx.font = "bold 18px sans-serif";
        top.forEach((r, idx) => {
          const y = 132 + idx * 42;
          ctx.fillStyle = pal.row;
          ctx.fillRect(30, y - 24, 700, 34);
          ctx.fillStyle = pal.text;
          ctx.fillText(`${idx + 1}. ${r.symbol}`, 44, y);
          ctx.fillStyle = r.passed_required ? pal.green : pal.amber;
          ctx.fillText(r.passed_required ? "BREAKOUT" : "COIL", 260, y);
          ctx.fillStyle = pal.text;
          ctx.fillText(`₹${Number(r.close || 0).toFixed(2)}`, 420, y);
          const rv = Number.isFinite(Number(r.rvol_ratio)) ? `${Number(r.rvol_ratio).toFixed(2)}x` : "—";
          ctx.fillText(`RVOL ${rv}`, 575, y);
        });
      }
    }
    ctx.fillStyle = pal.sub;
    ctx.font = "14px sans-serif";
    ctx.fillText("trade-matrix.pages.dev", 30, 396);

    body.appendChild(canvas);
    const btnRow = el("div", "ttp-row");
    const dl = el("button", "ttp-btn", "Download PNG");
    dl.type = "button";
    dl.addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `${filePrefix}_${asof.replace(/[^0-9-]/g, "") || "latest"}.png`;
      a.click();
    });
    const cp = el("button", "ttp-btn ttp-btn-sec", "Copy Image");
    cp.type = "button";
    cp.addEventListener("click", () => {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
        cp.textContent = "Use Download PNG";
        return;
      }
      canvas.toBlob(async (blob) => {
        if (!blob) return;
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          cp.textContent = "Copied!";
        } catch (e) {
          cp.textContent = "Use Download PNG";
        }
      });
    });
    btnRow.appendChild(dl);
    btnRow.appendChild(cp);
    body.appendChild(btnRow);
  }

  function openModal() {
    if (document.getElementById("ttpBackdrop")) return;
    const backdrop = el("div", "ttp-backdrop");
    backdrop.id = "ttpBackdrop";
    const modal = el("div", "ttp-modal");
    const head = el("div", "ttp-head", "MTF Matrix & Share Card");
    const closeBtn = el("button", "ttp-close", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => backdrop.remove());
    head.appendChild(closeBtn);

    const tabs = el("div", "ttp-tabs");
    const body = el("div", "ttp-body");

    const defs = [
      ["mtf", "MTF Matrix", renderMtfTab],
      ["share", "Share Card", renderShareTab],
    ];
    const tabBtns = [];
    defs.forEach(([id, label, fn], i) => {
      const b = el("button", `ttp-tab${i === 0 ? " active" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => {
        tabBtns.forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        body.textContent = "";
        fn(body);
      });
      tabBtns.push(b);
      tabs.appendChild(b);
    });

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.remove();
    });
    modal.appendChild(head);
    modal.appendChild(tabs);
    modal.appendChild(body);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    renderMtfTab(body);
  }

  function init() {
    if (window.location && /hashvika\.html/i.test(window.location.pathname)) return;
    injectStyles();
    if (document.getElementById("ttpFab")) return;
    const fab = el("button", "ttp-fab", "MTF & Share");
    fab.id = "ttpFab";
    fab.type = "button";
    fab.addEventListener("click", openModal);
    document.body.appendChild(fab);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
