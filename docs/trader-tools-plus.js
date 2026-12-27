(function () {
  "use strict";

  const JOURNAL_KEY = "tradematrix_journal_plus_v1";
  const ALERTS_KEY = "tradematrix_custom_alerts_v1";

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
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
        bottom: 76px;
        z-index: 1098;
        cursor: pointer;
        border: 1px solid #0f172a;
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 11px;
        font-weight: 700;
        background: #0f172a;
        color: #ffd43b;
        box-shadow: 0 3px 10px rgba(0,0,0,.18);
      }
      @media (max-width: 1024px) {
        .ttp-fab { bottom: calc(146px + env(safe-area-inset-bottom, 0px)); right: 10px; }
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
        width: min(860px, 100%);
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
        gap: 6px;
        padding: 8px 12px;
        overflow-x: auto;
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
      .ttp-input {
        border: 1px solid rgba(100,116,139,.4);
        border-radius: 8px;
        padding: 5px 8px;
        font-size: 12px;
        background: transparent;
        color: inherit;
        width: 96px;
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
      .ttp-kpis {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
        gap: 8px;
        margin-bottom: 10px;
      }
      .ttp-kpi {
        border: 1px solid rgba(100,116,139,.28);
        border-radius: 10px;
        padding: 8px;
      }
      .ttp-kpi strong { display: block; font-size: 15px; margin-top: 2px; }
      .ttp-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 8px;
      }
      .ttp-tile {
        border: 1px solid rgba(100,116,139,.25);
        border-radius: 10px;
        padding: 8px 10px;
      }
      .ttp-badge {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 700;
      }
      .ttp-ok { background: #e7f7ee; color: #0f6b3a; }
      .ttp-warn { background: #fff7e0; color: #8a5a00; }
      .ttp-bad { background: #fdecec; color: #991b1b; }
      .ttp-table { width: 100%; border-collapse: collapse; font-size: 11px; }
      .ttp-table th, .ttp-table td {
        text-align: left;
        padding: 6px;
        border-bottom: 1px solid rgba(100,116,139,.2);
      }
    `;
    document.head.appendChild(st);
  }

  function renderJournalTab(body) {
    const items = readJson(JOURNAL_KEY, []);

    const completed = items.filter((x) => x.exitPx !== null && x.exitPx !== "" && Number(x.exitPx) > 0);
    const pending = items.length - completed.length;
    let totalPnl = 0, wins = 0, sumR = 0, rCount = 0, grossWin = 0, grossLoss = 0;
    for (const t of completed) {
      const gross = (Number(t.exitPx) - Number(t.entryPx)) * Number(t.shares);
      const net = gross - (Number(t.fees) || 0);
      totalPnl += net;
      if (net > 0) { wins += 1; grossWin += net; }
      else { grossLoss += Math.abs(net); }
      const risk = (Number(t.entryPx) - Number(t.stopPx)) * Number(t.shares);
      if (risk > 0) { sumR += net / risk; rCount += 1; }
    }
    const winRate = completed.length ? `${((wins / completed.length) * 100).toFixed(1)}%` : "—";
    const avgR = rCount ? `${(sumR / rCount).toFixed(2)}R` : "—";
    const pf = grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? "∞" : "—");

    const kpis = el("div", "ttp-kpis");
    [
      ["Net P/L", `₹${totalPnl.toFixed(0)}`],
      ["Win Rate", winRate],
      ["Avg R", avgR],
      ["Profit Factor", pf],
      ["Done / Pending", `${completed.length} / ${pending}`],
    ].forEach(([k, v]) => {
      const box = el("div", "ttp-kpi", k);
      box.appendChild(el("strong", "", v));
      kpis.appendChild(box);
    });
    body.appendChild(kpis);

    const form = el("div", "ttp-row");
    const symI = el("input", "ttp-input"); symI.placeholder = "Symbol";
    const entI = el("input", "ttp-input"); entI.placeholder = "Entry"; entI.type = "number"; entI.step = "0.05";
    const slI = el("input", "ttp-input"); slI.placeholder = "Stop"; slI.type = "number"; slI.step = "0.05";
    const exI = el("input", "ttp-input"); exI.placeholder = "Exit (opt)"; exI.type = "number"; exI.step = "0.05";
    const qtyI = el("input", "ttp-input"); qtyI.placeholder = "Qty"; qtyI.type = "number"; qtyI.value = "10";
    const feeI = el("input", "ttp-input"); feeI.placeholder = "Fees ₹"; feeI.type = "number"; feeI.value = "40";
    const addBtn = el("button", "ttp-btn", "+ Add Trade"); addBtn.type = "button";
    const expBtn = el("button", "ttp-btn ttp-btn-sec", "CSV"); expBtn.type = "button";

    addBtn.addEventListener("click", () => {
      const sym = symI.value.trim().toUpperCase();
      const entryPx = Number(entI.value);
      const stopPx = Number(slI.value);
      const shares = Math.floor(Number(qtyI.value));
      const fees = Math.max(0, Number(feeI.value) || 0);
      const exitPx = exI.value.trim() ? Number(exI.value) : null;
      if (!sym || !(entryPx > 0) || !(stopPx > 0) || stopPx >= entryPx || !(shares > 0)) return;
      items.unshift({
        id: Date.now(),
        date: new Date().toISOString().slice(0, 10),
        symbol: sym,
        entryPx,
        stopPx,
        exitPx,
        shares,
        fees,
      });
      writeJson(JOURNAL_KEY, items);
      body.textContent = "";
      renderJournalTab(body);
    });

    expBtn.addEventListener("click", () => {
      const hdr = "date,symbol,entry,stop,exit,shares,fees";
      const rows = items.map((t) => [t.date, t.symbol, t.entryPx, t.stopPx, t.exitPx ?? "", t.shares, t.fees].join(","));
      const blob = new Blob([[hdr, ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "tradematrix_journal.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

    [symI, entI, slI, exI, qtyI, feeI, addBtn, expBtn].forEach((n) => form.appendChild(n));
    body.appendChild(form);

    if (!items.length) {
      body.appendChild(el("div", "", "No trades logged yet. Add a trade above (pending trades never inflate win rate)."));
      return;
    }
    const tbl = el("table", "ttp-table");
    const thead = el("thead");
    const hr = el("tr");
    ["Date", "Symbol", "Entry", "Stop", "Exit", "Qty", "Net P/L", ""].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tbody = el("tbody");
    items.forEach((t) => {
      const tr = el("tr");
      const net = t.exitPx !== null && Number(t.exitPx) > 0
        ? `₹${(((Number(t.exitPx) - Number(t.entryPx)) * Number(t.shares)) - (Number(t.fees) || 0)).toFixed(0)}`
        : "PENDING";
      [t.date, t.symbol, t.entryPx, t.stopPx, t.exitPx ?? "—", t.shares, net].forEach((v) => tr.appendChild(el("td", "", String(v))));
      const delTd = el("td");
      const del = el("button", "ttp-btn ttp-btn-sec", "×");
      del.type = "button";
      del.addEventListener("click", () => {
        const next = items.filter((x) => x.id !== t.id);
        writeJson(JOURNAL_KEY, next);
        body.textContent = "";
        renderJournalTab(body);
      });
      delTd.appendChild(del);
      tr.appendChild(delTd);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    body.appendChild(tbl);
  }

  async function renderEventsTab(body) {
    body.appendChild(el("div", "", "Loading upcoming F&O results & events..."));
    const evData = await fetchJsonSafe("data/events.json");
    body.textContent = "";
    const raw = (evData && (evData.items || evData.events)) || [];
    const today = new Date().toISOString().slice(0, 10);
    const rows = raw
      .filter((r) => r && r.date && String(r.date).slice(0, 10) >= today)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(0, 40);
    if (!rows.length) {
      body.appendChild(el("div", "", "No upcoming dated events found in data/events.json."));
      return;
    }
    const tbl = el("table", "ttp-table");
    const thead = el("thead");
    const hr = el("tr");
    ["Date", "Symbol", "Countdown", "Event / Note"].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tbody = el("tbody");
    const tMs = Date.parse(today);
    rows.forEach((r) => {
      const tr = el("tr");
      const dStr = String(r.date).slice(0, 10);
      const days = Math.round((Date.parse(dStr) - tMs) / 86400000);
      const cd = days === 0 ? "TODAY · GAP RISK" : `in ${days}d`;
      tr.appendChild(el("td", "", dStr));
      tr.appendChild(el("td", "", String(r.symbol || "—")));
      const cdTd = el("td");
      cdTd.appendChild(el("span", `ttp-badge ${days <= 3 ? "ttp-bad" : "ttp-warn"}`, cd));
      tr.appendChild(cdTd);
      tr.appendChild(el("td", "", String(r.title || r.purpose || r.category || "Corporate event")));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    body.appendChild(tbl);
  }

  async function renderHeatmapTab(body) {
    body.appendChild(el("div", "", "Loading sector strength heatmap..."));
    const data = await fetchJsonSafe("data/sector/leaders.json");
    body.textContent = "";
    const rows = (data && (data.industries || data.sectors || data.rows)) || [];
    if (!rows.length) {
      body.appendChild(el("div", "", "No sector leaders data found."));
      return;
    }
    const grid = el("div", "ttp-grid");
    rows.slice(0, 24).forEach((r) => {
      const name = String(r.industry || r.sector || r.name || "—");
      const w1 = Number(r.ret_1w_pct ?? r.r1w ?? r.chg_1w);
      const m1 = Number(r.ret_1m_pct ?? r.r1m ?? r.chg_1m);
      const cls = Number.isFinite(w1) ? (w1 >= 2 ? "ttp-ok" : (w1 <= -2 ? "ttp-bad" : "ttp-warn")) : "ttp-warn";
      const tile = el("div", "ttp-tile");
      tile.appendChild(el("div", "", name)).style.fontWeight = "700";
      const b = el("span", `ttp-badge ${cls}`, `1W: ${Number.isFinite(w1) ? `${w1 >= 0 ? "+" : ""}${w1.toFixed(1)}%` : "—"}`);
      tile.appendChild(b);
      if (Number.isFinite(m1)) {
        tile.appendChild(el("div", "", `1M: ${m1 >= 0 ? "+" : ""}${m1.toFixed(1)}%`));
      }
      grid.appendChild(tile);
    });
    body.appendChild(grid);
  }

  async function renderRvolTab(body) {
    body.appendChild(el("div", "", "Loading breakout & watchlist RVOL..."));
    const sum = await fetchJsonSafe("data/summary.json");
    body.textContent = "";
    const d1 = (sum && sum.results && sum.results["1d"]) || {};
    const list = [...(d1.breakouts || []), ...(d1.watchlist || [])]
      .filter((r) => Number.isFinite(Number(r.rvol_ratio)))
      .sort((a, b) => Number(b.rvol_ratio) - Number(a.rvol_ratio))
      .slice(0, 25);
    if (!list.length) {
      body.appendChild(el("div", "", "No RVOL rows in latest 1D summary."));
      return;
    }
    const tbl = el("table", "ttp-table");
    const thead = el("thead");
    const hr = el("tr");
    ["Symbol", "Setup", "RVOL", "Tag", "Close"].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tbody = el("tbody");
    list.forEach((r) => {
      const rv = Number(r.rvol_ratio);
      const tag = rv >= 2 ? "HIGH" : rv >= 1.5 ? "ELEVATED" : rv <= 0.5 ? "QUIET" : "NORMAL";
      const bCls = rv >= 2 ? "ttp-ok" : rv >= 1.5 ? "ttp-warn" : rv <= 0.5 ? "ttp-bad" : "";
      const tr = el("tr");
      tr.appendChild(el("td", "", String(r.symbol)));
      tr.appendChild(el("td", "", r.passed_required ? "Breakout" : "Coil"));
      tr.appendChild(el("td", "", `${rv.toFixed(2)}x`));
      const tdT = el("td");
      tdT.appendChild(el("span", `ttp-badge ${bCls}`, tag));
      tr.appendChild(tdT);
      tr.appendChild(el("td", "", `₹${Number(r.close || 0).toFixed(2)}`));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    body.appendChild(tbl);
  }

  async function renderAlertsTab(body) {
    const alerts = readJson(ALERTS_KEY, []);
    const sum = await fetchJsonSafe("data/summary.json");
    const priceMap = {};
    if (sum && sum.results) {
      Object.values(sum.results).forEach((tfObj) => {
        [...(tfObj.breakouts || []), ...(tfObj.watchlist || []), ...(tfObj.near_misses || [])].forEach((r) => {
          if (r && r.symbol && Number.isFinite(Number(r.close))) {
            priceMap[String(r.symbol).toUpperCase()] = Number(r.close);
          }
        });
      });
    }

    const row = el("div", "ttp-row");
    const symI = el("input", "ttp-input"); symI.placeholder = "Symbol";
    const dirS = document.createElement("select"); dirS.className = "ttp-input";
    ["above", "below"].forEach((d) => {
      const o = document.createElement("option"); o.value = d; o.textContent = d.toUpperCase(); dirS.appendChild(o);
    });
    const pxI = el("input", "ttp-input"); pxI.placeholder = "Price ₹"; pxI.type = "number"; pxI.step = "0.05";
    const addBtn = el("button", "ttp-btn", "+ Add Alert"); addBtn.type = "button";
    const notifBtn = el("button", "ttp-btn ttp-btn-sec", "Enable Push"); notifBtn.type = "button";
    notifBtn.addEventListener("click", () => {
      if ("Notification" in window) Notification.requestPermission();
    });
    addBtn.addEventListener("click", () => {
      const s = symI.value.trim().toUpperCase();
      const p = Number(pxI.value);
      if (!s || !(p > 0)) return;
      alerts.unshift({ id: Date.now(), symbol: s, dir: dirS.value, price: p });
      writeJson(ALERTS_KEY, alerts);
      body.textContent = "";
      renderAlertsTab(body);
    });
    [symI, dirS, pxI, addBtn, notifBtn].forEach((n) => row.appendChild(n));
    body.appendChild(row);

    if (!alerts.length) {
      body.appendChild(el("div", "", "No custom price alerts yet. Alerts are checked against the latest summary.json close."));
      return;
    }
    const tbl = el("table", "ttp-table");
    const thead = el("thead");
    const hr = el("tr");
    ["Symbol", "Rule", "Latest Close", "Status", ""].forEach((h) => hr.appendChild(el("th", "", h)));
    thead.appendChild(hr); tbl.appendChild(thead);
    const tbody = el("tbody");
    alerts.forEach((a) => {
      const cur = priceMap[a.symbol];
      const hit = cur !== undefined && (a.dir === "above" ? cur >= a.price : cur <= a.price);
      const tr = el("tr");
      tr.appendChild(el("td", "", a.symbol));
      tr.appendChild(el("td", "", `${a.dir.toUpperCase()} ₹${a.price}`));
      tr.appendChild(el("td", "", cur !== undefined ? `₹${cur.toFixed(2)}` : "—"));
      const stTd = el("td");
      stTd.appendChild(el("span", `ttp-badge ${hit ? "ttp-ok" : "ttp-warn"}`, hit ? "TRIGGERED" : "WATCHING"));
      tr.appendChild(stTd);
      const dTd = el("td");
      const dBtn = el("button", "ttp-btn ttp-btn-sec", "×"); dBtn.type = "button";
      dBtn.addEventListener("click", () => {
        writeJson(ALERTS_KEY, alerts.filter((x) => x.id !== a.id));
        body.textContent = "";
        renderAlertsTab(body);
      });
      dTd.appendChild(dBtn); tr.appendChild(dTd);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    body.appendChild(tbl);
  }

  async function renderShareTab(body, mode) {
    const curMode = mode || "1d";
    const toggleRow = el("div", "ttp-row");
    const btn1d = el("button", `ttp-tab${curMode === "1d" ? " active" : ""}`, "1D Tight-Coil");
    const btnIpo = el("button", `ttp-tab${curMode === "ipo" ? " active" : ""}`, "IPO Base Setups");
    btn1d.type = "button";
    btnIpo.type = "button";
    btn1d.addEventListener("click", () => { body.textContent = ""; renderShareTab(body, "1d"); });
    btnIpo.addEventListener("click", () => { body.textContent = ""; renderShareTab(body, "ipo"); });
    toggleRow.appendChild(btn1d);
    toggleRow.appendChild(btnIpo);
    body.appendChild(toggleRow);

    const canvas = document.createElement("canvas");
    canvas.width = 760;
    canvas.height = 420;
    canvas.style.cssText = "width:100%;max-width:760px;border-radius:12px;border:1px solid #cbd5e1;display:block;margin-bottom:10px;";
    const ctx = canvas.getContext("2d");

    let asof = "Latest";
    let filePrefix = "tradematrix_top_setups";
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

      ctx.fillStyle = "#101216";
      ctx.fillRect(0, 0, 760, 420);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "bold 28px sans-serif";
      ctx.fillText("TradeMatrix · Top IPO Base Setups", 30, 52);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "16px sans-serif";
      ctx.fillText(`As of ${asof} · Educational only, not SEBI advice`, 30, 82);

      if (!top.length) {
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "18px sans-serif";
        ctx.fillText("No IPO Base rows available in data/ipo_base_summary.json", 30, 150);
      } else {
        ctx.font = "bold 17px sans-serif";
        top.forEach((r, idx) => {
          const y = 132 + idx * 42;
          ctx.fillStyle = "#1e232a";
          ctx.fillRect(30, y - 24, 700, 34);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(`${idx + 1}. ${r.symbol}`, 44, y);
          const st = String(r.status || "Watch").toUpperCase();
          ctx.fillStyle = st === "TRIGGERED" ? "#4ade80" : st === "READY" ? "#ffd43b" : "#94a3b8";
          ctx.fillText(st, 245, y);
          ctx.fillStyle = "#38bdf8";
          const dayTxt = r.day_badge || (r.trading_day_num ? `Day ${r.trading_day_num}` : "—");
          ctx.fillText(String(dayTxt), 390, y);
          ctx.fillStyle = "#e2e8f0";
          ctx.fillText(`₹${Number(r.close || 0).toFixed(2)}`, 495, y);
          const rngTxt = Number.isFinite(Number(r.range_pct)) ? `${Number(r.range_pct).toFixed(1)}%` : "—";
          ctx.fillText(`Rng ${rngTxt}`, 620, y);
        });
      }
    } else {
      const sum = await fetchJsonSafe("data/summary.json");
      const d1 = (sum && sum.results && sum.results["1d"]) || {};
      const top = [...(d1.breakouts || []), ...(d1.watchlist || [])].slice(0, 6);
      asof = String((sum && (sum.data_asof || sum.generated_at_ist)) || "Latest");

      ctx.fillStyle = "#101216";
      ctx.fillRect(0, 0, 760, 420);
      ctx.fillStyle = "#ffd43b";
      ctx.font = "bold 28px sans-serif";
      ctx.fillText("TradeMatrix · Top 1D Setups", 30, 52);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "16px sans-serif";
      ctx.fillText(`As of ${asof} · Educational only, not SEBI advice`, 30, 82);

      ctx.font = "bold 18px sans-serif";
      top.forEach((r, idx) => {
        const y = 132 + idx * 42;
        ctx.fillStyle = "#1e232a";
        ctx.fillRect(30, y - 24, 700, 34);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(`${idx + 1}. ${r.symbol}`, 44, y);
        ctx.fillStyle = r.passed_required ? "#4ade80" : "#ffd43b";
        ctx.fillText(r.passed_required ? "BREAKOUT" : "COIL", 260, y);
        ctx.fillStyle = "#e2e8f0";
        ctx.fillText(`₹${Number(r.close || 0).toFixed(2)}`, 420, y);
        const rv = Number.isFinite(Number(r.rvol_ratio)) ? `${Number(r.rvol_ratio).toFixed(2)}x` : "—";
        ctx.fillText(`RVOL ${rv}`, 575, y);
      });
    }
    ctx.fillStyle = "#64748b";
    ctx.font = "14px sans-serif";
    ctx.fillText("trade-matrix.pages.dev", 30, 396);

    body.appendChild(canvas);
    const dl = el("button", "ttp-btn", "Download Share Card PNG");
    dl.type = "button";
    dl.addEventListener("click", () => {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `${filePrefix}_${asof.replace(/[^0-9-]/g, "") || "latest"}.png`;
      a.click();
    });
    body.appendChild(dl);
  }

  function openModal() {
    if (document.getElementById("ttpBackdrop")) return;
    const backdrop = el("div", "ttp-backdrop");
    backdrop.id = "ttpBackdrop";
    const modal = el("div", "ttp-modal");
    const head = el("div", "ttp-head", "Trader Tools+");
    const closeBtn = el("button", "ttp-close", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => backdrop.remove());
    head.appendChild(closeBtn);

    const tabs = el("div", "ttp-tabs");
    const body = el("div", "ttp-body");

    const defs = [
      ["journal", "Journal & P/L", renderJournalTab],
      ["events", "F&O Events", renderEventsTab],
      ["heatmap", "Sector Heatmap", renderHeatmapTab],
      ["rvol", "RVOL Check", renderRvolTab],
      ["alerts", "Price Alerts", renderAlertsTab],
      ["share", "Share Card", renderShareTab],
    ];
    let tabBtns = [];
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
    renderJournalTab(body);
  }

  function init() {
    if (window.location && /hashvika\.html/i.test(window.location.pathname)) return;
    injectStyles();
    if (document.getElementById("ttpFab")) return;
    const fab = el("button", "ttp-fab", "⚡ Tools+");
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
