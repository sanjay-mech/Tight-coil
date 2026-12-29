(function () {
  "use strict";
  const ctx = () => (window.TightCoilSector && window.TightCoilSector._ctx) || {};
  const app = () => (ctx().app ? ctx().app() : window.TightCoilApp);
  const esc = (v) => (ctx().esc ? ctx().esc(v) : String(v ?? ""));
  const fmtNum = (v, d) => (ctx().fmtNum ? ctx().fmtNum(v, d) : String(v ?? ""));
  const renderErrorCard = (...a) => ctx().renderErrorCard(...a);

  const CASH_LOCAL_KEY = "tightcoil-fii-dii-cash-v1";

  function loadLocalCashOverrides() {
    try {
      const arr = JSON.parse(localStorage.getItem(CASH_LOCAL_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function parseNseFiiDiiCsv(text) {
    const lines = String(text || "").replace(/\r/g, "").split("\n").filter((l) => l.trim());
    if (lines.length < 2) return [];
    const splitRow = (line) => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, "").trim());
    const hdr = splitRow(lines[0]).map((h) => h.toLowerCase());
    const iCat = hdr.findIndex((h) => h.includes("category"));
    const iDate = hdr.findIndex((h) => h.includes("date"));
    const iBuy = hdr.findIndex((h) => h.includes("buy"));
    const iSell = hdr.findIndex((h) => h.includes("sell"));
    const iNet = hdr.findIndex((h) => h.includes("net"));
    if (iCat < 0 || iDate < 0 || iNet < 0) return [];
    const monMap = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
    const normDate = (raw) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
      const m = raw.match(/^(\d{1,2})[-\/]([A-Za-z]{3})[-\/](\d{4})$/);
      if (m) {
        const mm = monMap[m[2].toLowerCase()];
        if (mm) return `${m[3]}-${mm}-${m[1].padStart(2, "0")}`;
      }
      return null;
    };
    const byDate = new Map();
    for (let i = 1; i < lines.length; i += 1) {
      const cols = splitRow(lines[i]);
      const d = normDate(cols[iDate] || "");
      if (!d) continue;
      const cat = String(cols[iCat] || "").toUpperCase();
      const rec = {
        buy: Number(String(cols[iBuy] || "0").replace(/,/g, "")) || 0,
        sell: Number(String(cols[iSell] || "0").replace(/,/g, "")) || 0,
        net: Number(String(cols[iNet] || "0").replace(/,/g, "")) || 0,
      };
      if (!byDate.has(d)) byDate.set(d, { date: d });
      const row = byDate.get(d);
      if (cat.includes("FII") || cat.includes("FPI")) row.fii = rec;
      else if (cat.includes("DII")) row.dii = rec;
    }
    return Array.from(byDate.values()).map((r) => ({
      ...r,
      combined_net: Number((((r.fii?.net || 0) + (r.dii?.net || 0))).toFixed(2)),
    }));
  }

  function fmtCr(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    const sign = n > 0 ? "+" : "";
    return `${sign}&#8377;${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;
  }

  function fmtInt(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "-";
    return `${n > 0 ? "+" : ""}${Math.round(n).toLocaleString("en-IN")}`;
  }

  function streakLabel(s) {
    const n = Number(s || 0);
    if (!n) return "Flat";
    return n > 0 ? `${n}d Buy streak` : `${Math.abs(n)}d Sell streak`;
  }

  function renderCashFlowBarSvg(cashHist) {
    const rows = (cashHist || []).slice(0, 30).reverse();
    if (rows.length < 2) {
      return '<div class="empty-state-box">Need at least 2 cash sessions to plot FII vs DII flow bars.</div>';
    }
    const W = 980, H = 185, padL = 54, padR = 16, padT = 16, padB = 26;
    const fiiVals = rows.map((r) => Number(r?.fii?.net ?? 0));
    const diiVals = rows.map((r) => Number(r?.dii?.net ?? 0));
    const cumVals = [];
    let acc = 0;
    rows.forEach((r) => {
      acc += Number(r?.combined_net ?? (Number(r?.fii?.net ?? 0) + Number(r?.dii?.net ?? 0)));
      cumVals.push(acc);
    });
    const maxAbs = Math.max(500, ...fiiVals.map(Math.abs), ...diiVals.map(Math.abs));
    const midY = padT + (H - padT - padB) / 2;
    const halfH = (H - padT - padB) / 2 - 4;
    const slotW = (W - padL - padR) / rows.length;
    const barW = Math.max(3, Math.min(12, slotW * 0.34));
    const yBar = (v) => midY - (v / maxAbs) * halfH;

    const cumMin = Math.min(...cumVals, 0), cumMax = Math.max(...cumVals, 1);
    const cumSpan = Math.max(100, cumMax - cumMin);
    const yCum = (v) => padT + ((cumMax - v) / cumSpan) * (H - padT - padB);
    const cumPts = cumVals.map((v, i) => `${(padL + (i + 0.5) * slotW).toFixed(1)},${yCum(v).toFixed(1)}`).join(" ");

    const bars = rows.map((r, i) => {
      const cx = padL + (i + 0.5) * slotW;
      const fn = fiiVals[i], dn = diiVals[i];
      const fY = fn >= 0 ? yBar(fn) : midY;
      const fH = Math.max(1.5, Math.abs(yBar(fn) - midY));
      const dY = dn >= 0 ? yBar(dn) : midY;
      const dH = Math.max(1.5, Math.abs(yBar(dn) - midY));
      const tip = `${esc(r.date)}: FII ${fn >= 0 ? "+" : ""}${fn.toFixed(0)} Cr | DII ${dn >= 0 ? "+" : ""}${dn.toFixed(0)} Cr`;
      return `
        <rect x="${(cx - barW - 1).toFixed(1)}" y="${fY.toFixed(1)}" width="${barW.toFixed(1)}" height="${fH.toFixed(1)}" rx="1.5" fill="${fn >= 0 ? "#16a34a" : "#dc2626"}" opacity="0.88"><title>${tip}</title></rect>
        <rect x="${(cx + 1).toFixed(1)}" y="${dY.toFixed(1)}" width="${barW.toFixed(1)}" height="${dH.toFixed(1)}" rx="1.5" fill="${dn >= 0 ? "#2563eb" : "#f97316"}" opacity="0.85"><title>${tip}</title></rect>
      `;
    }).join("");

    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="30-session FII vs DII daily net cash flow">
        <line x1="${padL}" y1="${midY.toFixed(1)}" x2="${W - padR}" y2="${midY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.28" stroke-dasharray="4 3"/>
        <text x="4" y="${(padT + 10).toFixed(1)}" fill="currentColor" font-size="10" opacity="0.6">+${Math.round(maxAbs).toLocaleString("en-IN")}</text>
        <text x="4" y="${(midY + 3).toFixed(1)}" fill="currentColor" font-size="10" opacity="0.6">0</text>
        <text x="4" y="${(H - padB).toFixed(1)}" fill="currentColor" font-size="10" opacity="0.6">-${Math.round(maxAbs).toLocaleString("en-IN")}</text>
        ${bars}
        <polyline fill="none" stroke="#eab308" stroke-width="2" stroke-dasharray="3 2" points="${cumPts}"/>
        <text x="${padL}" y="${H - 6}" fill="currentColor" font-size="10" opacity="0.65">${esc(rows[0].date)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.65">${esc(rows[rows.length - 1].date)} · 30d Cum: ${acc >= 0 ? "+" : ""}&#8377;${Math.round(acc).toLocaleString("en-IN")} Cr</text>
      </svg>`;
  }

  function renderFiiTrendSvg(oiHistory) {
    const rows = (oiHistory || []).filter((r) => r?.participants?.FII?.fut_idx_long_pct != null);
    if (rows.length < 2) {
      return '<div class="empty-state-box">Need at least 2 sessions of Participant OI to plot trend.</div>';
    }
    const W = 680, H = 150, padL = 38, padR = 14, padT = 14, padB = 24;
    const vals = rows.map((r) => Number(r.participants.FII.fut_idx_long_pct));
    const minV = Math.max(0, Math.floor(Math.min(...vals, 30) / 5) * 5);
    const maxV = Math.min(100, Math.ceil(Math.max(...vals, 70) / 5) * 5);
    const span = Math.max(10, maxV - minV);
    const xOf = (i) => padL + (i / Math.max(1, rows.length - 1)) * (W - padL - padR);
    const yOf = (v) => padT + ((maxV - v) / span) * (H - padT - padB);
    const pts = vals.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
    const y50 = yOf(50);
    const lastV = vals[vals.length - 1];
    return `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="FII Index Futures Long percentage trend">
        ${y50 >= padT && y50 <= H - padB ? `<line x1="${padL}" y1="${y50.toFixed(1)}" x2="${W - padR}" y2="${y50.toFixed(1)}" stroke="currentColor" stroke-opacity="0.28" stroke-dasharray="4 3"/>
        <text x="4" y="${(y50 + 3).toFixed(1)}" fill="currentColor" font-size="10" opacity="0.65">50%</text>` : ""}
        <polyline fill="none" stroke="var(--accent, #f59e0b)" stroke-width="2.2" points="${pts}"/>
        ${rows.map((r, i) => `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(vals[i]).toFixed(1)}" r="${i === rows.length - 1 ? 4 : 2.3}" fill="${vals[i] >= 50 ? "#22c55e" : "#ef4444"}"><title>${esc(r.date)}: FII Long ${vals[i].toFixed(1)}% (Net ${fmtInt(r.participants.FII.fut_idx_net)})</title></circle>`).join("")}
        <text x="${padL}" y="${H - 6}" fill="currentColor" font-size="10" opacity="0.65">${esc(rows[0].date)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.65">${esc(rows[rows.length - 1].date)} (${lastV.toFixed(1)}%)</text>
      </svg>`;
  }

  async function renderFiiDiiView(host) {
    if (!host.getAttribute("data-sd-mounted")) {
      host.setAttribute("data-sd-mounted", "1");
      host.innerHTML = `<div class="sec-block"><div class="empty-state-box">Loading NSE FII / DII Institutional Flow &amp; Participant OI...</div></div>`;
    }
    let data = null;
    let leadersDoc = null;
    try {
      const [resp, ldr] = await Promise.all([
        fetch(`data/fii_dii.json?t=${Date.now()}`, { cache: "no-store" }),
        app()?.fetchSectorJson?.("leaders").catch(() => null),
      ]);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      data = await resp.json();
      leadersDoc = ldr;
    } catch (err) {
      renderErrorCard(host, "Couldn't load FII / DII flow dataset", err.message, () => renderFiiDiiView(host));
      return;
    }
    const topLeaders = ((leadersDoc && leadersDoc.groups && leadersDoc.groups.industries) || [])
      .filter((g) => g && g.name && g.name !== "Unclassified" && Number(g.count || 0) >= 3)
      .slice()
      .sort((a, b) => (Number(b.rs_avg) || 0) - (Number(a.rs_avg) || 0))
      .slice(0, 5);

    const cash = data.latest_cash || {};
    const fii = cash.fii || {};
    const dii = cash.dii || {};
    const combNet = Number(cash.combined_net ?? ((fii.net || 0) + (dii.net || 0)));
    const fiiNet = Number(fii.net ?? 0);
    const diiNet = Number(dii.net ?? 0);
    const streaks = data.streaks || {};

    const latestOi = data.latest_oi || {};
    const parts = latestOi.participants || {};
    const fiiOi = parts.FII || {};
    const fiiLongPct = Number(fiiOi.fut_idx_long_pct);

    const stanceBias = (pct) => {
      if (!Number.isFinite(pct)) return { label: "Neutral", cls: "tag-fno", style: "" };
      if (pct >= 55) return { label: "Bullish", cls: "tag-confirmed", style: "" };
      if (pct <= 45) return { label: "Bearish", cls: "tag-hit-sl", style: "background:rgba(239,68,68,0.18);color:#dc2626;border-color:#ef4444;" };
      return { label: "Neutral", cls: "tag-forming", style: "" };
    };
    const fiiOiStance = stanceBias(fiiLongPct);
    const cashScore = (combNet >= 500 ? 1 : combNet <= -500 ? -1 : 0) + (fiiNet > 0 ? 1 : fiiNet < 0 ? -1 : 0);
    const oiScore = Number.isFinite(fiiLongPct) ? (fiiLongPct >= 55 ? 1 : fiiLongPct <= 40 ? -1 : 0) : 0;
    const totalBiasScore = cashScore + oiScore;
    const overallStance = totalBiasScore >= 2
      ? { label: "Bullish", badge: "bg-mint", note: "Cash inflows + constructive institutional positioning." }
      : totalBiasScore <= -2
        ? { label: "Bearish", badge: "bg-coral", note: "Institutional cash outflows and defensive F&O positioning." }
        : { label: "Mixed / Neutral", badge: "bg-yellow", note: `Cash is ${combNet >= 0 ? "net positive" : "net negative"} while FII Index Futures are ${fiiOiStance.label.toLowerCase()} (${Number.isFinite(fiiLongPct) ? `${fiiLongPct.toFixed(1)}%` : "-"} long).` };

    const moodTxt = (fiiNet > 0 && diiNet > 0)
      ? "Synchronized Buying"
      : (fiiNet < 0 && diiNet > 0)
        ? (combNet >= 0 ? "DII Absorbing FII Supply" : "FII Selling > DII Support")
        : (fiiNet > 0 && diiNet < 0)
          ? "FII Buying · DII Profit-Taking"
          : "Broad Institutional Outflow";

    const oiHist = Array.isArray(data.oi_history) ? data.oi_history : [];
    const mergedCashMap = new Map();
    loadLocalCashOverrides().forEach((r) => { if (r && r.date) mergedCashMap.set(r.date, r); });
    (Array.isArray(data.cash_history) ? data.cash_history : []).forEach((r) => { if (r && r.date) mergedCashMap.set(r.date, r); });
    const cashHist = Array.from(mergedCashMap.values()).sort((a, b) => b.date.localeCompare(a.date));
    const moMap = new Map();
    cashHist.forEach((r) => {
      const ym = String(r.date || "").slice(0, 7);
      if (!ym) return;
      if (!moMap.has(ym)) moMap.set(ym, { month: ym, fii_net: 0, dii_net: 0, combined_net: 0, sessions: 0 });
      const m = moMap.get(ym);
      m.fii_net = Number((m.fii_net + Number(r?.fii?.net || 0)).toFixed(2));
      m.dii_net = Number((m.dii_net + Number(r?.dii?.net || 0)).toFixed(2));
      m.combined_net = Number((m.fii_net + m.dii_net).toFixed(2));
      m.sessions += 1;
    });
    const monthly = Array.from(moMap.values()).sort((a, b) => b.month.localeCompare(a.month));
    const vix = data.india_vix || null;
    const vixTxt = vix && Number.isFinite(Number(vix.last))
      ? `India VIX: <strong>${Number(vix.last).toFixed(2)}</strong> (${Number(vix.pct_chg) >= 0 ? "+" : ""}${Number(vix.pct_chg).toFixed(2)}% &middot; ${esc(vix.regime || "Normal")})`
      : "";
    const pcrVal = Number(latestOi?.pcr);
    const pcrStance = pcrVal >= 1.30 ? { lbl: "Bullish", cls: "pos" } : pcrVal >= 0.90 ? { lbl: "Neutral", cls: "" } : { lbl: "Bearish", cls: "neg" };
    const pcrTxt = Number.isFinite(pcrVal) && pcrVal > 0
      ? `PCR: <strong class="${pcrStance.cls}">${pcrVal.toFixed(2)}</strong> (${pcrStance.lbl})`
      : "";

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">NSE INSTITUTIONAL TAPE &middot; AS OF ${esc(data.asof || "-")} &middot; FINAL</div>
            <h2 class="sec-title">FII / DII Institutional Flow</h2>
            <p class="hint">Daily NSE cash market net buy/sell (&#8377; Cr) paired with ${oiHist.length}-session Participant-wise F&amp;O positioning.</p>
          </div>
          <div class="card-actions">
            <button type="button" class="press btn-sm" id="fiiDiiXSnapshotBtn" style="background:var(--ink);color:var(--paper);">X / Twitter Snapshot</button>
            <label class="press btn-sm" style="cursor:pointer;">Import Cash CSV<input type="file" id="fiiDiiImportCsvInp" accept=".csv,text/csv" style="display:none;"/></label>
            <button type="button" class="press btn-sm" id="fiiDiiCsvBtn">Download CSV</button>
          </div>
        </div>

        <div id="fiiDiiStanceBanner" class="card-frame sd-panel-pad" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <strong>Institutional Stance:</strong>
            <span class="idx-chip ${overallStance.badge}">${esc(overallStance.label.toUpperCase())}</span>
            <span class="hint">${esc(overallStance.note)}</span>
          </div>
          <span class="hint">Cash: <strong class="${combNet >= 0 ? "pos" : "neg"}">${combNet >= 0 ? "Bullish" : "Bearish"}</strong> &middot; FII F&amp;O: <strong class="${fiiOiStance.label === "Bullish" ? "pos" : fiiOiStance.label === "Bearish" ? "neg" : ""}">${esc(fiiOiStance.label)}</strong>${vixTxt ? ` &middot; ${vixTxt}` : ""}${pcrTxt ? ` &middot; ${pcrTxt}` : ""}</span>
        </div>

        ${topLeaders.length ? `
          <div id="fiiDiiLeadersStrip" class="card-frame sd-panel-pad" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong>Top 5 Leading Sectors:</strong>
              ${topLeaders.map((g) => {
                const w1 = Number(g.ret_1w_pct);
                const wTxt = Number.isFinite(w1) ? `${w1 >= 0 ? "+" : ""}${w1.toFixed(1)}% 1W` : "";
                return `<button type="button" class="press btn-sm" data-fd-sec="${esc(g.name)}" title="RS ${fmtNum(g.rs_avg, 0)} · ${g.count} stocks · Click to view Leaders"><strong>${esc(g.name)}</strong> <span class="hint">&middot; RS ${fmtNum(g.rs_avg, 0)}${wTxt ? ` &middot; ${wTxt}` : ""}</span></button>`;
              }).join("")}
            </div>
            <button type="button" class="press btn-sm" id="fiiDiiOpenLeadersBtn">All Leaders &rarr;</button>
          </div>` : ""}

        <div class="bento-grid sd-bento-4" style="margin-bottom:16px;">
          <div class="bento-cell">
            <div class="bento-cell-top"><span class="bento-label">FII / FPI Cash Net</span><span class="bento-tag ${fiiNet >= 0 ? "bg-mint" : "bg-coral"}">${esc(streakLabel(streaks.fii))}</span></div>
            <div class="bento-val ${fiiNet >= 0 ? "pos" : "neg"}">${fii.net != null ? fmtCr(fiiNet) : "&ndash;"}</div>
            <div class="bento-sub">Buy ${fmtNum(fii.buy, 0)} &middot; Sell ${fmtNum(fii.sell, 0)} Cr (${esc(cash.date || "-")})</div>
          </div>
          <div class="bento-cell">
            <div class="bento-cell-top"><span class="bento-label">DII Cash Net</span><span class="bento-tag ${diiNet >= 0 ? "bg-mint" : "bg-coral"}">${esc(streakLabel(streaks.dii))}</span></div>
            <div class="bento-val ${diiNet >= 0 ? "pos" : "neg"}">${dii.net != null ? fmtCr(diiNet) : "&ndash;"}</div>
            <div class="bento-sub">Buy ${fmtNum(dii.buy, 0)} &middot; Sell ${fmtNum(dii.sell, 0)} Cr</div>
          </div>
          <div class="bento-cell">
            <div class="bento-cell-top"><span class="bento-label">Combined Institutional</span><span class="bento-tag ${combNet >= 0 ? "bg-mint" : "bg-yellow"}">FLOW</span></div>
            <div class="bento-val ${combNet >= 0 ? "pos" : "neg"}">${cash.date ? fmtCr(combNet) : "&ndash;"}</div>
            <div class="bento-sub">${esc(moodTxt)}</div>
          </div>
          <div class="bento-cell">
            <div class="bento-cell-top"><span class="bento-label">FII Index Fut Long%</span><span class="bento-tag ${fiiOiStance.label === "Bullish" ? "bg-mint" : fiiOiStance.label === "Bearish" ? "bg-coral" : "bg-yellow"}">${esc(fiiOiStance.label.toUpperCase())}</span></div>
            <div class="bento-val ${Number.isFinite(fiiLongPct) ? (fiiLongPct >= 50 ? "pos" : "neg") : ""}">${Number.isFinite(fiiLongPct) ? `${fiiLongPct.toFixed(1)}%` : "&ndash;"}</div>
            <div class="bento-sub">Net ${fmtInt(fiiOi.fut_idx_net)} contracts (${esc(latestOi.date || "-")})</div>
          </div>
        </div>

        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;">
          <div class="sd-sub-head">
            <div><strong>Participant-Wise F&amp;O Positioning</strong> <span class="hint">&middot; As of ${esc(latestOi.date || "-")} (contracts)</span></div>
          </div>
          <div class="table-scroll" style="margin-top:8px;">
            <table class="data-table">
              <thead><tr><th>Participant</th><th>Bias</th><th class="r">Idx Fut Long</th><th class="r">Idx Fut Short</th><th class="r">Idx Fut Net</th><th>Idx Long %</th><th class="r">Stk Fut Net</th><th class="r">Stk Long %</th><th class="r">Idx Call Net</th><th class="r">Idx Put Net</th></tr></thead>
              <tbody>
                ${["FII", "DII", "CLIENT", "PRO"].map((ct) => {
                  const p = parts[ct] || {};
                  const lp = Number(p.fut_idx_long_pct ?? 50);
                  const sb = stanceBias(lp);
                  return `<tr>
                    <td><strong>${esc(ct)}</strong></td>
                    <td><span class="tag ${sb.cls}"${sb.style ? ` style="${sb.style}"` : ""}>${esc(sb.label)}</span></td>
                    <td class="r num">${p.fut_idx_long != null ? Math.round(p.fut_idx_long).toLocaleString("en-IN") : "-"}</td>
                    <td class="r num">${p.fut_idx_short != null ? Math.round(p.fut_idx_short).toLocaleString("en-IN") : "-"}</td>
                    <td class="r num ${(p.fut_idx_net || 0) >= 0 ? "pos" : "neg"}"><strong>${fmtInt(p.fut_idx_net)}</strong></td>
                    <td>
                      <div style="display:flex;align-items:center;gap:6px;min-width:110px;">
                        <div style="flex:1;height:8px;border-radius:999px;background:rgba(239,68,68,0.35);overflow:hidden;">
                          <div style="width:${lp.toFixed(1)}%;height:100%;background:#22c55e;"></div>
                        </div>
                        <span class="num" style="font-size:11px;">${lp.toFixed(1)}%</span>
                      </div>
                    </td>
                    <td class="r num ${(p.fut_stk_net || 0) >= 0 ? "pos" : "neg"}">${fmtInt(p.fut_stk_net)}</td>
                    <td class="r num">${p.fut_stk_long_pct != null ? `${Number(p.fut_stk_long_pct).toFixed(1)}%` : "-"}</td>
                    <td class="r num ${(p.opt_call_net || 0) >= 0 ? "pos" : "neg"}">${fmtInt(p.opt_call_net)}</td>
                    <td class="r num ${(p.opt_put_net || 0) >= 0 ? "pos" : "neg"}">${fmtInt(p.opt_put_net)}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="sd-j-2col" style="margin-bottom:16px;">
          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head" style="gap:6px;flex-wrap:wrap;">
              <div><strong>Participant OI Long% &amp; PCR</strong><span class="hint"> Last ${oiHist.length} sessions</span></div>
              <div class="seg-group" id="fiiOiEngTabs" role="group" aria-label="OI trend renderer">
                <button type="button" class="press seg-btn active" data-oi-eng="echarts">ECharts</button>
                <button type="button" class="press seg-btn" data-oi-eng="legacy">Legacy</button>
              </div>
            </div>
            <div id="fiiDiiOiHost" class="ec-chart-box ec-oi-box" style="margin-top:8px;" aria-label="Participant OI Long% and PCR trend"></div>
          </div>
          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>${oiHist.length}-Session FII Positioning Heatmap</strong><span class="hint">Green &ge;55% · Amber 45–55% · Red &lt;45%</span></div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">
              ${oiHist.map((r) => {
                const lp = Number(r?.participants?.FII?.fut_idx_long_pct ?? 50);
                const net = r?.participants?.FII?.fut_idx_net;
                const bg = lp >= 55 ? "rgba(34,197,94,0.28)" : lp >= 45 ? "rgba(245,158,11,0.24)" : "rgba(239,68,68,0.28)";
                const bd = lp >= 55 ? "#22c55e" : lp >= 45 ? "#f59e0b" : "#ef4444";
                return `<div title="${esc(r.date)}: FII Long ${lp.toFixed(1)}% (${fmtInt(net)} contracts)" style="width:38px;padding:4px 2px;border-radius:6px;border:1px solid ${bd};background:${bg};text-align:center;font-size:10px;">
                  <div style="opacity:0.75;">${esc(String(r.date).slice(5))}</div>
                  <strong class="num">${lp.toFixed(0)}%</strong>
                </div>`;
              }).join("")}
            </div>
          </div>
        </div>

        <div class="card-frame sd-panel-pad" style="margin-bottom:16px;" id="fiiDiiFlowCard">
          <div class="sd-sub-head" style="gap:8px;flex-wrap:wrap;">
            <div>
              <strong>FII vs DII Daily Net Cash Flow (&#8377; Cr)</strong>
              <span class="hint" id="fiiDiiFlowSub">${cashHist.length} sessions &middot; Pinch or scroll to zoom</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <div class="seg-group" id="fiiDiiFreqTabs" role="group" aria-label="Cash flow frequency">
                <button type="button" class="press seg-btn active" data-fd-freq="daily">Daily</button>
                <button type="button" class="press seg-btn" data-fd-freq="monthly">Monthly</button>
              </div>
              <div class="seg-group" id="fiiDiiWinTabs" role="group" aria-label="Cash flow window">
                <button type="button" class="press seg-btn active" data-fd-win="30">30D</button>
                <button type="button" class="press seg-btn" data-fd-win="90">90D</button>
                <button type="button" class="press seg-btn" data-fd-win="0">All</button>
              </div>
              <div class="seg-group" id="fiiDiiEngTabs" role="group" aria-label="Cash flow renderer">
                <button type="button" class="press seg-btn active" data-fd-eng="echarts">ECharts</button>
                <button type="button" class="press seg-btn" data-fd-eng="legacy">Legacy</button>
              </div>
            </div>
          </div>
          <div id="fiiDiiFlowHost" class="ec-chart-box ec-fii-box" style="margin-top:8px;" aria-label="FII vs DII daily net cash flow chart"></div>
        </div>

        <div class="sd-j-2col">
          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>Daily Cash Flow Tape</strong><span class="hint">Builds history across NSE sessions</span></div>
            <div class="table-scroll" style="margin-top:8px;">
              <table class="data-table">
                <thead><tr><th>Date</th><th class="r">FII Net</th><th class="r">DII Net</th><th class="r">Combined</th></tr></thead>
                <tbody>
                  ${cashHist.length ? cashHist.slice(0, 30).map((r) => {
                    const fn = Number(r?.fii?.net ?? 0), dn = Number(r?.dii?.net ?? 0), cn = Number(r?.combined_net ?? (fn + dn));
                    return `<tr>
                      <td><strong>${esc(r.date)}</strong></td>
                      <td class="r num ${fn >= 0 ? "pos" : "neg"}">${fmtCr(fn)}</td>
                      <td class="r num ${dn >= 0 ? "pos" : "neg"}">${fmtCr(dn)}</td>
                      <td class="r num ${cn >= 0 ? "pos" : "neg"}"><strong>${fmtCr(cn)}</strong></td>
                    </tr>`;
                  }).join("") : `<tr><td colspan="4" class="empty-row"><div class="empty-state-box">No cash flow history recorded yet.</div></td></tr>`}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card-frame sd-panel-pad">
            <div class="sd-sub-head"><strong>Monthly Institutional Totals</strong><span class="hint">Aggregated from recorded sessions</span></div>
            <div class="table-scroll" style="margin-top:8px;">
              <table class="data-table fii-monthly-table">
                <thead><tr><th>Month</th><th class="r">Sess</th><th class="r">FII Net</th><th class="r">DII Net</th><th class="r">Combined</th></tr></thead>
                <tbody>
                  ${monthly.length ? monthly.map((m) => `<tr>
                    <td><strong>${esc(m.month)}</strong></td>
                    <td class="r num">${m.sessions}</td>
                    <td class="r num ${m.fii_net >= 0 ? "pos" : "neg"}">${fmtCr(m.fii_net)}</td>
                    <td class="r num ${m.dii_net >= 0 ? "pos" : "neg"}">${fmtCr(m.dii_net)}</td>
                    <td class="r num ${m.combined_net >= 0 ? "pos" : "neg"}"><strong>${fmtCr(m.combined_net)}</strong></td>
                  </tr>`).join("") : `<tr><td colspan="5" class="empty-row"><div class="empty-state-box">No monthly totals yet.</div></td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <div id="fiiDiiOutlookSlot" style="margin-top:16px;"></div>
      </section>
    `;

    // Mount FII/DII Daily & Monthly Net Flow Bars + Participant OI/PCR chart (Apache ECharts default, Legacy SVG preserved)
    (function wireFiiDiiFlowChart() {
      const flowHost = host.querySelector("#fiiDiiFlowHost");
      const freqTabs = host.querySelector("#fiiDiiFreqTabs");
      const winTabs = host.querySelector("#fiiDiiWinTabs");
      const engTabs = host.querySelector("#fiiDiiEngTabs");
      let activeFreq = "daily";
      let activeWin = 30;
      let activeEng = "echarts";

      const renderFlowChart = async () => {
        if (!flowHost) return;
        if (freqTabs) {
          freqTabs.classList.toggle("hidden", activeEng !== "echarts");
          freqTabs.querySelectorAll("[data-fd-freq]").forEach((b) => {
            b.classList.toggle("active", b.getAttribute("data-fd-freq") === activeFreq);
          });
        }
        if (winTabs) {
          winTabs.classList.toggle("hidden", activeEng !== "echarts" || activeFreq === "monthly");
          winTabs.querySelectorAll("[data-fd-win]").forEach((b) => {
            b.classList.toggle("active", Number(b.getAttribute("data-fd-win")) === activeWin);
          });
        }
        if (engTabs) {
          engTabs.querySelectorAll("[data-fd-eng]").forEach((b) => {
            b.classList.toggle("active", b.getAttribute("data-fd-eng") === activeEng);
          });
        }
        if (activeEng === "legacy") {
          window.TightCoilECharts?.disposeView?.("fii_dii");
          flowHost.classList.remove("ec-chart-box", "ec-fii-box");
          flowHost.innerHTML = renderCashFlowBarSvg(cashHist);
          return;
        }
        flowHost.classList.add("ec-chart-box", "ec-fii-box");
        try {
          await app()?.loadScriptOnce?.("sector/echarts-charts.js?v=20261229a");
          if (!document.body.contains(flowHost) || activeEng !== "echarts") return;
          await window.TightCoilECharts.mountFiiDiiFlow(flowHost, cashHist, {
            freq: activeFreq,
            monthly,
            windowDays: activeWin,
            onSwitchLegacy: () => {
              activeEng = "legacy";
              renderFlowChart();
            },
          });
        } catch (err) {
          flowHost.innerHTML = `<div class="empty-state-box"><strong>Couldn't load ECharts</strong><div>${esc(err && err.message || "Script load failed")}</div><button type="button" class="press btn-sm" id="fdFallbackSvgBtn" style="margin-top:8px;">Use Legacy SVG</button></div>`;
          flowHost.querySelector("#fdFallbackSvgBtn")?.addEventListener("click", () => {
            activeEng = "legacy";
            renderFlowChart();
          });
        }
      };

      freqTabs?.querySelectorAll("[data-fd-freq]").forEach((b) => {
        b.addEventListener("click", () => {
          activeFreq = b.getAttribute("data-fd-freq") === "monthly" ? "monthly" : "daily";
          renderFlowChart();
        });
      });
      winTabs?.querySelectorAll("[data-fd-win]").forEach((b) => {
        b.addEventListener("click", () => {
          activeWin = Number(b.getAttribute("data-fd-win") || 0);
          renderFlowChart();
        });
      });
      engTabs?.querySelectorAll("[data-fd-eng]").forEach((b) => {
        b.addEventListener("click", () => {
          activeEng = b.getAttribute("data-fd-eng") === "legacy" ? "legacy" : "echarts";
          renderFlowChart();
        });
      });
      renderFlowChart();

      // Participant OI Long% & PCR multi-line chart
      const oiHost = host.querySelector("#fiiDiiOiHost");
      const oiTabs = host.querySelector("#fiiOiEngTabs");
      let oiEng = "echarts";
      const renderOiChart = async () => {
        if (!oiHost) return;
        oiTabs?.querySelectorAll("[data-oi-eng]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-oi-eng") === oiEng));
        if (oiEng === "legacy") {
          window.TightCoilECharts?.disposeView?.("fii_dii_oi");
          oiHost.classList.remove("ec-chart-box", "ec-oi-box");
          oiHost.innerHTML = renderFiiTrendSvg(oiHist);
          return;
        }
        oiHost.classList.add("ec-chart-box", "ec-oi-box");
        try {
          await app()?.loadScriptOnce?.("sector/echarts-charts.js?v=20261229a");
          if (!document.body.contains(oiHost) || oiEng !== "echarts") return;
          await window.TightCoilECharts.mountFiiDiiOi(oiHost, oiHist, {
            onSwitchLegacy: () => { oiEng = "legacy"; renderOiChart(); },
          });
        } catch (err) {
          oiHost.innerHTML = renderFiiTrendSvg(oiHist);
        }
      };
      oiTabs?.querySelectorAll("[data-oi-eng]").forEach((b) => {
        b.addEventListener("click", () => {
          oiEng = b.getAttribute("data-oi-eng") === "legacy" ? "legacy" : "echarts";
          renderOiChart();
        });
      });
      renderOiChart();
    })();

    // Lazily load Slice 9 Participant Flows & Nifty Daily Outlook (never blocks main view)
    (async () => {
      const slot = host.querySelector("#fiiDiiOutlookSlot");
      if (!slot) return;
      try {
        const resp = await fetch(`data/participant_outlook.json?t=${Date.now()}`, { cache: "no-store" });
        if (!resp.ok) return;
        const ctype = String(resp.headers.get("content-type") || "").toLowerCase();
        if (ctype.includes("text/html")) return;
        const d = await resp.json();
        if (!d || typeof d !== "object") return;
        const flows = d.flows || null;
        const idxFut = flows && flows.groups && flows.groups.fut_idx ? flows.groups.fut_idx : null;
        const recon = flows && flows.reconciliation ? flows.reconciliation : null;
        const pcrR = d.pcr_reconciliation || {};
        const vix = d.india_vix || {};
        const out = d.nifty_outlook || {};
        const tpbi = d.tpbi || {};
        const fmtP = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "n/a");
        const fmtSigned = (v) => (v != null && Number.isFinite(Number(v)) ? `${Number(v) >= 0 ? "+" : ""}${Math.round(Number(v)).toLocaleString("en-IN")}` : "n/a");
        slot.innerHTML = `
          <details open class="card-frame sd-panel-pad" style="margin-bottom:14px;">
            <summary style="cursor:pointer;font-weight:800;">Participant Flows, PCR Reconciliation &amp; Nifty Daily Outlook (${esc(d.asof_date || "-")})</summary>
            <div class="sd-kpi-grid" style="margin-top:10px;">
              <div class="bento-cell">
                <span class="bento-label">TPBI Composite (Original)</span>
                <div class="bento-val">${tpbi.score != null ? `${Number(tpbi.score).toFixed(1)}/100` : "n/a"}</div>
                <div class="bento-sub">${esc(tpbi.zone || "")}</div>
              </div>
              <div class="bento-cell">
                <span class="bento-label">Nifty PCR (OI)</span>
                <div class="bento-val">${pcrR.nearest && pcrR.nearest.pcr_oi != null ? Number(pcrR.nearest.pcr_oi).toFixed(3) : "n/a"}</div>
                <div class="bento-sub">Nearest · All-exp: ${pcrR.all_expiries && pcrR.all_expiries.pcr_oi != null ? Number(pcrR.all_expiries.pcr_oi).toFixed(3) : "n/a"} · All-Idx CSV: ${d.all_index_pcr_from_participant_csv != null ? Number(d.all_index_pcr_from_participant_csv).toFixed(2) : "n/a"}</div>
              </div>
              <div class="bento-cell">
                <span class="bento-label">India VIX (Single Source)</span>
                <div class="bento-val">${vix.value != null ? Number(vix.value).toFixed(2) : "n/a"}</div>
                <div class="bento-sub">${vix.pct_chg != null ? `${Number(vix.pct_chg) >= 0 ? "+" : ""}${Number(vix.pct_chg).toFixed(2)}%` : "-"} · ${esc(vix.source || "")}</div>
              </div>
              <div class="bento-cell">
                <span class="bento-label">Reconciliation</span>
                <div class="bento-val" style="font-size:15px;">${esc(recon ? recon.status : "n/a")}</div>
                <div class="bento-sub">sum(long chg) == sum(short chg)</div>
              </div>
            </div>

            ${tpbi && tpbi.components ? `
              <div style="margin-top:10px;padding:10px 12px;border:1.5px solid var(--edge);border-radius:10px;background:var(--surface);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:6px;">
                  <strong style="font-size:12px;">TPBI Component Breakdown (0&ndash;100)</strong>
                  <span class="hint" style="font-size:11px;">Weighted original composite (not MMI)</span>
                </div>
                <div style="display:grid;gap:6px;">
                  ${Object.values(tpbi.components).map((c) => {
                    const sc = c.score != null ? Math.max(0, Math.min(100, Number(c.score))) : null;
                    const barCol = sc == null ? "var(--edge)" : (sc >= 65 ? "var(--up, #15803d)" : (sc >= 40 ? "#ca8a04" : "var(--down, #b91c1c)"));
                    return `
                      <div style="display:grid;grid-template-columns:145px 1fr 78px;align-items:center;gap:8px;font-size:12px;">
                        <span>${esc(c.label)} <span class="hint" style="font-size:10px;">(${Math.round((c.weight || 0) * 100)}%)</span></span>
                        <div style="height:8px;background:var(--hover, rgba(0,0,0,0.08));border-radius:99px;overflow:hidden;">
                          <div style="height:100%;width:${sc != null ? sc : 0}%;background:${barCol};border-radius:99px;"></div>
                        </div>
                        <span class="r num" style="text-align:right;">${sc != null ? `${sc.toFixed(0)} (${c.raw ?? "-"})` : "n/a"}</span>
                      </div>`;
                  }).join("")}
                </div>
              </div>
            ` : ""}

            ${out.spot ? `
              <div class="table-scroll" style="margin-top:10px;">
                <table class="data-table">
                  <caption class="sr-only">Nifty 50 option-implied next-session reference ranges</caption>
                  <thead><tr><th scope="col">Reference Range (N=${out.day_count_n || 252})</th><th scope="col" class="r">Move</th><th scope="col" class="r">Low</th><th scope="col" class="r">High</th></tr></thead>
                  <tbody>
                    ${[["IV-Based (Black-76)", out.iv_range], ["India VIX-Based", out.vix_range], [`ATM Straddle (&times;${out.straddle_scale || 0.85})`, out.straddle_range]].map(([lbl, rng]) => `
                      <tr>
                        <td><strong>${lbl}</strong></td>
                        <td class="r num">${rng ? `&plusmn;${fmtP(rng.move_pts)} (&plusmn;${rng.move_pct}%)` : "n/a"}</td>
                        <td class="r num">${rng ? fmtP(rng.low) : "n/a"}</td>
                        <td class="r num">${rng ? fmtP(rng.high) : "n/a"}</td>
                      </tr>`).join("")}
                  </tbody>
                </table>
              </div>
              <p class="hint" style="font-size:11px;margin:4px 0 0 0;">${esc(out.formula_notes || "")} ${d.range_hit_rate && d.range_hit_rate.sample_size > 0 ? `<strong>Inside IV range tally:</strong> ${d.range_hit_rate.hits} of ${d.range_hit_rate.sample_size} sessions (${d.range_hit_rate.hit_pct}%). ` : `<strong>Inside IV range tally:</strong> Building history (${d.range_hit_rate ? d.range_hit_rate.sample_size : 0} reconciled sessions). `}${esc(out.disclaimer || "")}</p>
            ` : ""}

            ${idxFut ? `
              <div class="table-scroll" style="margin-top:12px;">
                <table class="data-table">
                  <caption class="sr-only">Index Futures participant daily long and short OI flow</caption>
                  <thead><tr>
                    <th scope="col">Participant</th>
                    <th scope="col" class="r" title="Change in Long (Buy) contracts: + new longs added, - longs closed">Long Chg</th>
                    <th scope="col" class="r" title="Change in Short (Sell) contracts: + new shorts added (red), - shorts covered/closed (green)">Short Chg</th>
                    <th scope="col" class="r" title="Today's total net position (Total Long - Total Short)">Net (T)</th>
                    <th scope="col" class="r" title="Today's net shift = Long Chg - Short Chg">Net Chg</th>
                    <th scope="col" title="net bought if Net Chg > 0, net sold if Net Chg < 0">Direction</th>
                  </tr></thead>
                  <tbody>
                    ${idxFut.rows.map((r) => `
                      <tr>
                        <td><strong>${esc(r.participant)}</strong></td>
                        <td class="r num ${r.long_chg >= 0 ? "pos" : "neg"}" title="${r.long_chg >= 0 ? "New longs added" : "Longs closed"}">${fmtSigned(r.long_chg)}</td>
                        <td class="r num ${r.short_chg > 0 ? "neg" : (r.short_chg < 0 ? "pos" : "")}" title="${r.short_chg > 0 ? "New shorts added" : (r.short_chg < 0 ? "Shorts covered/closed" : "Unchanged")}">${fmtSigned(r.short_chg)}</td>
                        <td class="r num">${fmtSigned(r.net_t)}</td>
                        <td class="r num ${r.net_chg >= 0 ? "pos" : "neg"}">${fmtSigned(r.net_chg)}</td>
                        <td><span class="idx-chip">${esc(r.stance)}</span></td>
                      </tr>`).join("")}
                  </tbody>
                  ${idxFut.totals ? `<tfoot><tr style="border-top:2px solid var(--edge);font-weight:700;">
                    <td>Total (Check)</td>
                    <td class="r num">${fmtSigned(idxFut.totals.total_long_chg)}</td>
                    <td class="r num">${fmtSigned(idxFut.totals.total_short_chg)}</td>
                    <td class="r num">&mdash;</td>
                    <td class="r num">0</td>
                    <td class="hint" style="font-size:11px;">${recon ? esc(recon.status) : ""}</td>
                  </tr></tfoot>` : ""}
                </table>
              </div>
              <p class="hint" style="font-size:11px;margin:4px 0 0 0;"><strong>Plain read:</strong> ${esc(idxFut.plain_read || "")} (Short Chg: <span class="neg">+</span> shorts added, <span class="pos">-</span> shorts closed. Contracts; educational only.)</p>
            ` : ""}

            ${Array.isArray(d.history_30d) && d.history_30d.length ? `
              <details style="margin-top:12px;">
                <summary style="cursor:pointer;font-weight:700;font-size:13px;">30-Session Index Futures History (${d.history_30d.length} sessions)</summary>
                <div style="margin:6px 0;display:flex;gap:8px;flex-wrap:wrap;">
                  ${(() => {
                    let ownerOk = false;
                    try { ownerOk = localStorage.getItem("tightcoil-owner-oi") === "1"; } catch (e) {}
                    const allowCsv = ownerOk || window.TIGHTCOIL_CONFIG?.PUBLIC_OI_CSV_ENABLED === true;
                    return allowCsv ? `<button type="button" class="press btn-sm" id="pfHistCsvBtn">Download Derived CSV</button>` : `<span class="hint" style="font-size:11px;">CSV export: owner-only</span>`;
                  })()}
                </div>
                <div class="table-scroll">
                  <table class="data-table">
                    <caption class="sr-only">Last 30 sessions of participant index futures net positions and changes</caption>
                    <thead><tr>
                      <th scope="col">Date</th>
                      <th scope="col" class="r">FII Net (Chg)</th>
                      <th scope="col" class="r">FII Long%</th>
                      <th scope="col" class="r">DII Net (Chg)</th>
                      <th scope="col" class="r">Client Net (Chg)</th>
                      <th scope="col" class="r">Pro Net (Chg)</th>
                    </tr></thead>
                    <tbody>
                      ${d.history_30d.slice().reverse().map((r) => `
                        <tr>
                          <td><strong>${esc(r.date)}</strong></td>
                          <td class="r num">${fmtSigned(r.fii_net)} <span class="hint">(${fmtSigned(r.fii_net_chg)})</span></td>
                          <td class="r num">${r.fii_long_pct != null ? `${Number(r.fii_long_pct).toFixed(1)}%` : "-"}</td>
                          <td class="r num">${fmtSigned(r.dii_net)} <span class="hint">(${fmtSigned(r.dii_net_chg)})</span></td>
                          <td class="r num">${fmtSigned(r.client_net)} <span class="hint">(${fmtSigned(r.client_net_chg)})</span></td>
                          <td class="r num">${fmtSigned(r.pro_net)} <span class="hint">(${fmtSigned(r.pro_net_chg)})</span></td>
                        </tr>`).join("")}
                    </tbody>
                  </table>
                </div>
              </details>
            ` : ""}

            ${d.daily_note ? `
              <details style="margin-top:10px;">
                <summary style="cursor:pointer;font-weight:700;font-size:12px;">Daily Summary Note, TPBI Formula &amp; Share</summary>
                <pre style="white-space:pre-wrap;font-size:12px;margin:8px 0 0 0;padding:10px;border:1.5px solid var(--edge);border-radius:8px;background:var(--surface);">${esc(d.daily_note)}</pre>
                <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="press btn-sm" id="pfCopyNoteBtn">Copy Daily Note</button>
                  <button type="button" class="press btn-sm" id="pfDownloadCardBtn" style="background:var(--ink);color:var(--paper);">Download Outlook PNG</button>
                </div>
                <p class="hint" style="font-size:11px;margin:6px 0 0 0;"><strong>TPBI Formula:</strong> ${esc(tpbi.formula || "")} ${esc(tpbi.disclaimer || "")}</p>
              </details>
            ` : ""}
          </details>
        `;
        slot.querySelector("#pfCopyNoteBtn")?.addEventListener("click", () => {
          navigator.clipboard?.writeText(d.daily_note || "").then(() => app()?.announce?.("Copied daily outlook note")).catch(() => {});
        });
        slot.querySelector("#pfHistCsvBtn")?.addEventListener("click", () => {
          const lines = [
            `# Source: ${d.source || "NSE EOD"} | As-Of: ${d.asof_date || "-"} | Educational only`,
            "date,fii_net,fii_net_chg,fii_long_pct,dii_net,dii_net_chg,client_net,client_net_chg,pro_net,pro_net_chg",
            ...(d.history_30d || []).map((r) => [r.date, r.fii_net ?? "", r.fii_net_chg ?? "", r.fii_long_pct ?? "", r.dii_net ?? "", r.dii_net_chg ?? "", r.client_net ?? "", r.client_net_chg ?? "", r.pro_net ?? "", r.pro_net_chg ?? ""].join(",")),
          ];
          const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `tradematrix_participant_history_${d.asof_date || "eod"}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        });
        slot.querySelector("#pfDownloadCardBtn")?.addEventListener("click", () => {
          const cv = document.createElement("canvas");
          cv.width = 1200;
          cv.height = 675;
          const ctx = cv.getContext("2d");
          ctx.fillStyle = "#F7F4EC";
          ctx.fillRect(0, 0, 1200, 675);
          ctx.strokeStyle = "#15130F";
          ctx.lineWidth = 6;
          ctx.strokeRect(20, 20, 1160, 635);
          ctx.fillStyle = "#15130F";
          ctx.font = "900 34px system-ui, sans-serif";
          ctx.fillText(`TradeMatrix Daily Outlook · ${d.asof_date || "-"}`, 52, 82);
          ctx.font = "700 20px ui-monospace, monospace";
          ctx.fillStyle = "#4A463E";
          ctx.fillText(`TPBI: ${tpbi.score != null ? tpbi.score.toFixed(1) : "n/a"}/100 (${tpbi.zone || "-"})   |   Nifty PCR (OI): ${pcrR.nearest?.pcr_oi != null ? Number(pcrR.nearest.pcr_oi).toFixed(3) : "n/a"}   |   VIX: ${vix.value != null ? Number(vix.value).toFixed(2) : "n/a"}`, 52, 130);
          ctx.fillStyle = "#15130F";
          ctx.font = "600 21px ui-monospace, monospace";
          String(d.daily_note || "").split("\n").slice(0, 12).forEach((ln, i) => {
            ctx.fillText(ln.slice(0, 88), 52, 195 + i * 36);
          });
          ctx.fillStyle = "#6B6559";
          ctx.font = "600 16px system-ui, sans-serif";
          ctx.fillText("Educational only · Not investment advice · https://t.me/tradematricx", 52, 622);
          const a = document.createElement("a");
          a.href = cv.toDataURL("image/png");
          a.download = `tradematrix-daily-outlook-${d.asof_date || "eod"}.png`;
          a.click();
        });
      } catch (e) {}
    })();

    host.querySelector("#fiiDiiOpenLeadersBtn")?.addEventListener("click", () => app()?.goTo?.("leaders"));
    host.querySelectorAll("[data-fd-sec]").forEach((btn) => {
      btn.addEventListener("click", () => app()?.goTo?.("leaders"));
    });

    host.querySelector("#fiiDiiImportCsvInp")?.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const parsed = parseNseFiiDiiCsv(reader.result);
        if (!parsed.length) {
          app()?.announce?.("Could not parse FII/DII CSV (needs Date, Category, Buy, Sell, Net)");
          return;
        }
        const curMap = new Map();
        loadLocalCashOverrides().forEach((r) => { if (r && r.date) curMap.set(r.date, r); });
        parsed.forEach((r) => curMap.set(r.date, r));
        try { localStorage.setItem(CASH_LOCAL_KEY, JSON.stringify(Array.from(curMap.values()))); } catch (err) {}
        renderFiiDiiView(host);
        app()?.announce?.(`Imported ${parsed.length} FII/DII cash session(s)`);
      };
      reader.readAsText(file);
    });

    host.querySelector("#fiiDiiCsvBtn")?.addEventListener("click", () => {
      const hdr = ["date", "fii_buy", "fii_sell", "fii_net", "dii_buy", "dii_sell", "dii_net", "combined_net"];
      const lines = [
        hdr.join(","),
        ...cashHist.map((r) => [
          r.date,
          r?.fii?.buy ?? "",
          r?.fii?.sell ?? "",
          r?.fii?.net ?? "",
          r?.dii?.buy ?? "",
          r?.dii?.sell ?? "",
          r?.dii?.net ?? "",
          r?.combined_net ?? "",
        ].join(",")),
      ];
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tradematrix_fii_dii_${data.asof || "flow"}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });

    host.querySelector("#fiiDiiXSnapshotBtn")?.addEventListener("click", () => {
      openFiiDiiXSnapshotModal({
        data,
        lc: cash,
        lo: latestOi,
        parts,
        fii: fiiOi,
        dii: parts.DII || {},
        fiiNet,
        diiNet,
        combNet,
        fiiLongPct,
        overallStance,
        vix,
        topLeaders,
      });
    });
  }

  function fmtKL(v, unit) {
    const n = Number(v || 0);
    const div = unit === "L" ? 100000 : 1000;
    const val = n / div;
    return `${val >= 0 ? "+" : ""}${val.toFixed(1)}${unit}`;
  }

  function drawRoundedCard(c, x, y, w, h, r, fill, stroke, shadowOffset) {
    if (shadowOffset) {
      c.fillStyle = stroke;
      c.beginPath();
      c.roundRect(x + shadowOffset, y + shadowOffset, w, h, r);
      c.fill();
    }
    c.fillStyle = fill;
    c.strokeStyle = stroke;
    c.lineWidth = 2.5;
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
    c.stroke();
  }

  function renderFiiDiiXSnapshotCanvas(ctxData) {
    const { data, lc, lo, fii, dii, fiiNet, diiNet, combNet, fiiLongPct, overallStance, vix, topLeaders } = ctxData;
    const W = 1200, H = 675;
    const canvas = document.createElement("canvas");
    canvas.width = W * 2;
    canvas.height = H * 2;
    const c = canvas.getContext("2d");
    c.scale(2, 2);

    const INK = "#141414";
    const PAPER = "#FAF6EE";
    const CARD = "#FFFFFF";
    const GREEN = "#0F8A5F";
    const RED = "#D13B2B";
    const AMBER = "#D97706";
    const MUTED = "#5C5850";

    c.fillStyle = PAPER;
    c.fillRect(0, 0, W, H);

    // Header
    c.fillStyle = INK;
    c.font = "800 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    c.fillText(`NSE INSTITUTIONAL SNAPSHOT  ·  ${lo?.date || lc?.date || data.asof || "-"}`, 36, 42);

    c.font = "900 32px system-ui, -apple-system, Segoe UI, sans-serif";
    c.fillText("FII & DII Flow · F&O Positioning", 36, 80);

    // Stance pill
    const stanceCol = overallStance.label === "Bullish" ? "#D1FAE5" : overallStance.label === "Bearish" ? "#FEE2E2" : "#FEF3C7";
    drawRoundedCard(c, W - 260, 26, 224, 52, 12, stanceCol, INK, 4);
    c.fillStyle = INK;
    c.font = "800 11px ui-monospace, monospace";
    c.fillText("INSTITUTIONAL STANCE", W - 242, 46);
    c.font = "900 18px system-ui, sans-serif";
    c.fillText(overallStance.label.toUpperCase(), W - 242, 68);

    // Row 1: 4 summary KPI tiles
    const kpiY = 104, kpiH = 112, gap = 16;
    const kpiW = (W - 72 - gap * 3) / 4;
    const kpis = [
      { label: "FII CASH NET", val: `${fiiNet >= 0 ? "+" : ""}₹${fiiNet.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr`, sub: `Streak: ${data?.streaks?.fii || 0}d`, col: fiiNet >= 0 ? GREEN : RED },
      { label: "DII CASH NET", val: `${diiNet >= 0 ? "+" : ""}₹${diiNet.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr`, sub: `Streak: ${data?.streaks?.dii || 0}d`, col: diiNet >= 0 ? GREEN : RED },
      { label: "COMBINED NET", val: `${combNet >= 0 ? "+" : ""}₹${combNet.toLocaleString("en-IN", { maximumFractionDigits: 1 })} Cr`, sub: combNet >= 0 ? "Net Institutional Inflow" : "Net Institutional Outflow", col: combNet >= 0 ? GREEN : RED },
      { label: "FII IDX FUT LONG%", val: Number.isFinite(fiiLongPct) ? `${fiiLongPct.toFixed(1)}%` : "-", sub: `Net: ${fmtKL(fii.fut_idx_net, "K")}${lo?.pcr ? ` · PCR ${Number(lo.pcr).toFixed(2)}` : ""}`, col: fiiLongPct >= 55 ? GREEN : fiiLongPct < 45 ? RED : AMBER },
    ];
    kpis.forEach((k, i) => {
      const x = 36 + i * (kpiW + gap);
      drawRoundedCard(c, x, kpiY, kpiW, kpiH, 12, CARD, INK, 4);
      c.fillStyle = MUTED;
      c.font = "800 11px ui-monospace, monospace";
      c.fillText(k.label, x + 16, kpiY + 26);
      c.fillStyle = k.col;
      c.font = "900 24px ui-monospace, monospace";
      c.fillText(k.val, x + 16, kpiY + 64);
      c.fillStyle = MUTED;
      c.font = "600 12px system-ui, sans-serif";
      c.fillText(k.sub, x + 16, kpiY + 92);
    });

    // Row 2: 2 detailed positioning panels
    const pY = 236, pH = 290, pW = (W - 72 - 18) / 2;
    drawRoundedCard(c, 36, pY, pW, pH, 14, CARD, INK, 5);
    drawRoundedCard(c, 36 + pW + 18, pY, pW, pH, 14, CARD, INK, 5);

    // Left panel: FII F&O Breakdown
    c.fillStyle = INK;
    c.font = "900 18px system-ui, sans-serif";
    c.fillText("FII Derivatives Breakdown", 56, pY + 34);
    const leftRows = [
      ["Index Futures Long", `${fmtKL(fii.fut_idx_long, "K")} contracts`, INK],
      ["Index Futures Short", `${fmtKL(fii.fut_idx_short, "K")} contracts`, INK],
      ["Index Futures Net", `${fmtKL(fii.fut_idx_net, "K")} (${Number(fiiLongPct || 0).toFixed(1)}% Long)`, Number(fii.fut_idx_net || 0) >= 0 ? GREEN : RED],
      ["Index Call Net", `${fmtKL(fii.opt_call_net, "K")} (${Number(fii.opt_call_net || 0) >= 0 ? "Buying" : "Writing"})`, Number(fii.opt_call_net || 0) >= 0 ? GREEN : RED],
      ["Index Put Net", `${fmtKL(fii.opt_put_net, "K")} (${Number(fii.opt_put_net || 0) >= 0 ? "Hedging" : "Writing"})`, INK],
      ["Stock Futures Net", `${fmtKL(fii.fut_stk_net, "L")} (${Number(fii.fut_stk_long_pct || 50).toFixed(1)}% Long)`, Number(fii.fut_stk_net || 0) >= 0 ? GREEN : RED],
    ];
    leftRows.forEach((r, idx) => {
      const ry = pY + 72 + idx * 36;
      c.fillStyle = MUTED;
      c.font = "600 14px system-ui, sans-serif";
      c.fillText(r[0], 56, ry);
      c.fillStyle = r[2];
      c.font = "800 14px ui-monospace, monospace";
      c.textAlign = "right";
      c.fillText(r[1], 36 + pW - 20, ry);
      c.textAlign = "left";
    });

    // Right panel: DII, Context & Leading Sectors
    const rx = 36 + pW + 18;
    c.fillStyle = INK;
    c.font = "900 18px system-ui, sans-serif";
    c.fillText("DII Positioning & Market Context", rx + 20, pY + 34);
    const rightRows = [
      ["DII Index Fut Net", `${fmtKL(dii.fut_idx_net, "K")}`, Number(dii.fut_idx_net || 0) >= 0 ? GREEN : RED],
      ["DII Stock Fut Net", `${fmtKL(dii.fut_stk_net, "L")}`, Number(dii.fut_stk_net || 0) >= 0 ? GREEN : RED],
      ["India VIX", vix && Number.isFinite(Number(vix.last)) ? `${Number(vix.last).toFixed(2)} (${vix.regime || "Normal"})` : "-", INK],
      ["Index Options PCR", lo?.pcr ? Number(lo.pcr).toFixed(2) : "-", INK],
    ];
    rightRows.forEach((r, idx) => {
      const ry = pY + 72 + idx * 36;
      c.fillStyle = MUTED;
      c.font = "600 14px system-ui, sans-serif";
      c.fillText(r[0], rx + 20, ry);
      c.fillStyle = r[2];
      c.font = "800 14px ui-monospace, monospace";
      c.textAlign = "right";
      c.fillText(r[1], rx + pW - 20, ry);
      c.textAlign = "left";
    });

    if (topLeaders.length) {
      c.fillStyle = MUTED;
      c.font = "800 11px ui-monospace, monospace";
      c.fillText("TOP LEADING SECTORS", rx + 20, pY + 224);
      c.fillStyle = INK;
      c.font = "700 14px system-ui, sans-serif";
      c.fillText(topLeaders.slice(0, 4).map((g) => g.name).join("  ·  "), rx + 20, pY + 250, pW - 40);
    }

    // Bottom Line & Watermark footer
    drawRoundedCard(c, 36, 546, W - 72, 56, 12, "#FEF9C3", INK, 4);
    c.fillStyle = INK;
    c.font = "700 15px system-ui, sans-serif";
    c.fillText(`Bottom Line: ${overallStance.note}`, 56, 580, W - 112);

    c.fillStyle = MUTED;
    c.font = "800 13px ui-monospace, monospace";
    c.fillText("TradeMatrix · Tight-Coil NSE Screener", 36, 642);
    c.textAlign = "right";
    c.fillText("https://trade-matrix.pages.dev/  ·  @tradematricx", W - 36, 642);
    c.textAlign = "left";
    return canvas;
  }

  function buildFiiDiiXCaption(ctxData) {
    const { data, lc, lo, fii, dii, fiiNet, diiNet, combNet, fiiLongPct } = ctxData;
    const rawDate = String(lo?.date || lc?.date || data.asof || "");
    let dateStr = rawDate || "-";
    try {
      const m = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) {
        const mons = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        dateStr = `${m[3]}-${mons[Number(m[2]) - 1] || m[2]}-${m[1]}`;
      }
    } catch (e) {}

    const fiiIdxLp = Number.isFinite(fiiLongPct) ? fiiLongPct : 50.0;
    const fiiStkLp = Number(fii.fut_stk_long_pct ?? 50.0);
    const fiiCallNet = Number(fii.opt_call_net || 0);
    const fiiPutNet = Number(fii.opt_put_net || 0);
    const optScore = 50.0 + (fiiCallNet > 0 ? 15 : fiiCallNet < 0 ? -15 : 0) + (fiiPutNet > 0 ? -10 : fiiPutNet < 0 ? 10 : 0);
    const cashScore = Math.max(0, Math.min(100, 50 + (fiiNet / 5000) * 50));
    const score = Math.round(Math.max(0, Math.min(100, 0.40 * fiiIdxLp + 0.25 * fiiStkLp + 0.15 * optScore + 0.20 * cashScore)));
    const filled = Math.max(0, Math.min(10, Math.round(score / 10)));
    const bar = "▓".repeat(filled) + "░".repeat(10 - filled);
    const sentLbl = score >= 60 ? "🟢 Bullish" : score >= 45 ? "⚪ Neutral" : "🔴 Bearish";

    const pcr = Number(lo?.pcr || 0);
    const pcrLbl = pcr <= 0 ? "🔴 Extreme Fear" : pcr >= 1.30 ? "🟢 Bullish" : pcr >= 0.90 ? "⚪ Neutral" : "🔴 Bearish";

    const fiNet = Number(fii.fut_idx_net || 0);
    const fiDot = fiNet >= 0 ? "🟢" : "🔴";
    const fiBias = fiiIdxLp >= 55 ? "⬆️ LONG HEAVY" : fiiIdxLp <= 45 ? "⬇️ SHORT HEAVY" : "↔️ BALANCED";

    const callDesc = fiiCallNet >= 0 ? "Buying = Bullish" : "Writing = Bearish";
    const putDesc = fiiPutNet >= 0 ? "Buying = Hedging" : "Writing = Bullish";

    const fsNet = Number(fii.fut_stk_net || 0);
    const fsDot = fsNet >= 0 ? "🟢" : "🔴";

    const diiFiNet = Number(dii.fut_idx_net || 0);
    const diiFsNet = Number(dii.fut_stk_net || 0);
    const diiFiDot = diiFiNet >= 0 ? "🟢" : "🔴";
    const diiFsDot = diiFsNet >= 0 ? "🟢" : "🔴";

    const fSt = Number(data?.streaks?.fii || 0);
    const dSt = Number(data?.streaks?.dii || 0);
    const fStTxt = fSt ? `${Math.abs(fSt)}d ${fSt > 0 ? "Buy" : "Sell"}` : "Flat";
    const dStTxt = dSt ? `${Math.abs(dSt)}d ${dSt > 0 ? "Buy" : "Sell"}` : "Flat";

    const oiHist = Array.isArray(data?.oi_history) ? data.oi_history : [];
    let prevFiiLp = null;
    if (oiHist.length >= 2) {
      let prevOi = oiHist[oiHist.length - 2] || {};
      if (prevOi.date && lo?.date && prevOi.date === lo.date && oiHist.length >= 3) {
        prevOi = oiHist[oiHist.length - 3] || {};
      }
      const pv = prevOi?.participants?.FII?.fut_idx_long_pct;
      if (pv != null && Number.isFinite(Number(pv))) prevFiiLp = Number(pv);
    }
    let lpChgTxt = "";
    if (prevFiiLp != null) {
      const lpDiff = fiiIdxLp - prevFiiLp;
      if (Math.abs(lpDiff) >= 0.05) {
        const dir = lpDiff > 0 ? "added" : "reduced";
        lpChgTxt = `, ${dir} ${lpDiff > 0 ? "+" : ""}${lpDiff.toFixed(1)}% long vs yday`;
      } else {
        lpChgTxt = ", long% unchanged vs yday";
      }
    }

    const lpDiffVal = prevFiiLp != null ? (fiiIdxLp - prevFiiLp) : 0;
    const shortTone = lpDiffVal >= 0.05
      ? "Cautious bias, slightly improving."
      : lpDiffVal <= -0.05
        ? "Cautious bias, weakening further."
        : "Cautious bias.";
    const bottomLine = score >= 60
      ? `🟢 Institutional positioning leans bullish (${fiiIdxLp.toFixed(1)}% long${lpChgTxt}).`
      : score >= 45
        ? `⚪ Mixed signals (${fiiIdxLp.toFixed(1)}% long${lpChgTxt}). No clear directional bias.`
        : `🔴 FII index futures short-heavy (${fiiIdxLp.toFixed(1)}% long${lpChgTxt}). ${shortTone}`;

    return [
      `📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · F&O Positioning`,
      `📅 ${dateStr}`,
      `━━━━━━━━━━━━━━━━━━━━`,
      `📊 SENTIMENT OVERVIEW`,
      `Score: ${score}/100 ${sentLbl}`,
      `[${bar}]`,
      `PCR: ${pcr ? pcr.toFixed(2) : "0"} — ${pcrLbl}`,
      `🏦 FII INDEX FUTURES`,
      `├ Long: ${fmtKL(fii.fut_idx_long, "K")} contracts`,
      `├ Short: ${fmtKL(fii.fut_idx_short, "K")} contracts`,
      `└ ${fiDot} Net: ${fmtKL(fiNet, "K")} ${fiBias}`,
      `📋 FII INDEX OPTIONS`,
      `├ Call Net: ${fmtKL(fiiCallNet, "K")} (${callDesc})`,
      `└ Put Net: ${fmtKL(fiiPutNet, "K")} (${putDesc})`,
      `📦 FII STOCK FUTURES`,
      `├ Long: ${fmtKL(fii.fut_stk_long, "L")}`,
      `├ Short: ${fmtKL(fii.fut_stk_short, "L")}`,
      `└ ${fsDot} Net: ${fmtKL(fsNet, "L")}`,
      `🏛 DII POSITIONING`,
      `├ Index Fut Net: ${fmtKL(diiFiNet, "K")} ${diiFiDot}`,
      `└ Stock Fut Net: ${fmtKL(diiFsNet, "L")} ${diiFsDot}`,
      `💵 CASH FLOW (₹ Cr)`,
      `├ FII Cash: ${fiiNet >= 0 ? "+" : ""}${fiiNet.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr (${fStTxt})`,
      `├ DII Cash: ${diiNet >= 0 ? "+" : ""}${diiNet.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr (${dStTxt})`,
      `└ Combined: ${combNet >= 0 ? "+" : ""}${combNet.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`,
      `─ ─ ─ ─ ─ ─ ─ ─ ─ ─`,
      `⚡️ BOTTOM LINE: ${bottomLine}`,
      `─ ─ ─ ─ ─ ─ ─ ─ ─ ─`,
      `━━━━━━━━━━━━━━━━━━━━`,
      `📊 𝗙𝗜𝗜 & 𝗗𝗜𝗜 𝗗𝗮𝘁𝗮 · by TradeMatrix`,
      `📲 Telegram: https://t.me/tradematricx`,
    ].join("\n");
  }

  function openFiiDiiXSnapshotModal(ctxData) {
    document.getElementById("fiiDiiXModal")?.remove();
    const canvas = renderFiiDiiXSnapshotCanvas(ctxData);
    const dataUrl = canvas.toDataURL("image/png");
    const caption = buildFiiDiiXCaption(ctxData);
    const dStr = ctxData.lo?.date || ctxData.lc?.date || ctxData.data.asof || "snapshot";

    const copyImageToClipboard = () => new Promise((resolve) => {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined" || !canvas.toBlob) {
        resolve(false);
        return;
      }
      canvas.toBlob((blob) => {
        if (!blob) return resolve(false);
        navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(() => resolve(true)).catch(() => resolve(false));
      }, "image/png");
    });

    const modal = document.createElement("div");
    modal.id = "fiiDiiXModal";
    modal.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:16px;";
    modal.innerHTML = `
      <div class="card-frame sd-panel-pad" style="max-width:760px;width:100%;max-height:92vh;overflow:auto;background:var(--paper, #faf6ee);color:var(--ink, #141414);">
        <div class="sd-sub-head" style="margin-bottom:10px;">
          <strong>X / Twitter Snapshot Card (1200×675)</strong>
          <button type="button" class="press btn-sm" id="fiiDiiXCloseBtn">Close</button>
        </div>
        <img src="${dataUrl}" alt="FII DII X Snapshot" style="width:100%;height:auto;border:1.5px solid var(--edge);border-radius:10px;display:block;margin-bottom:12px;" />
        <label class="hint" style="display:block;margin-bottom:4px;">Ready-to-post X caption. Tip: click <strong>Copy Image</strong> or <strong>Post on X</strong>, then press <strong>Ctrl+V</strong> in X to attach the PNG:</label>
        <textarea id="fiiDiiXCaptionBox" rows="12" style="width:100%;font-family:var(--mono);font-size:12px;padding:8px;border:1.5px solid var(--edge);border-radius:8px;background:var(--paper, #faf6ee);color:var(--ink);margin-bottom:10px;">${esc(caption)}</textarea>
        <div class="card-actions" style="justify-content:flex-end;">
          <button type="button" class="press btn-sm" id="fiiDiiXCopyImgBtn">Copy Image (PNG)</button>
          <button type="button" class="press btn-sm" id="fiiDiiXCopyBtn">Copy Caption</button>
          <a class="press btn-sm" id="fiiDiiXDownloadBtn" href="${dataUrl}" download="tradematrix-fii-dii-${esc(dStr)}-x.png" style="text-decoration:none;">Download PNG</a>
          <a class="press btn-sm" id="fiiDiiXPostBtn" target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(caption)}" style="text-decoration:none;background:var(--ink);color:var(--paper);">Post on X &rarr;</a>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.remove(); });
    modal.querySelector("#fiiDiiXCloseBtn")?.addEventListener("click", () => modal.remove());
    modal.querySelector("#fiiDiiXCopyImgBtn")?.addEventListener("click", async () => {
      const ok = await copyImageToClipboard();
      app()?.announce?.(ok ? "Copied PNG image — press Ctrl+V in X to attach" : "Clipboard image copy blocked; use Download PNG");
    });
    modal.querySelector("#fiiDiiXPostBtn")?.addEventListener("click", () => {
      copyImageToClipboard();
    });
    modal.querySelector("#fiiDiiXCopyBtn")?.addEventListener("click", () => {
      const txt = modal.querySelector("#fiiDiiXCaptionBox")?.value || caption;
      navigator.clipboard?.writeText(txt).then(() => app()?.announce?.("Copied X/Twitter caption to clipboard")).catch(() => {});
    });
  }

  if (typeof window !== "undefined") {
    window.TightCoilSector = window.TightCoilSector || {};
    window.TightCoilSector._renderFiiDiiView = renderFiiDiiView;
  }
})();
