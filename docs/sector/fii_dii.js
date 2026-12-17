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

    host.innerHTML = `
      <section class="sec-block">
        <div class="sec-head">
          <div>
            <div class="eyebrow">NSE INSTITUTIONAL TAPE &middot; AS OF ${esc(data.asof || "-")} &middot; FINAL</div>
            <h2 class="sec-title">FII / DII Institutional Flow</h2>
            <p class="hint">Daily NSE cash market net buy/sell (&#8377; Cr) paired with ${oiHist.length}-session Participant-wise F&amp;O positioning.</p>
          </div>
          <div class="card-actions">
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
          <span class="hint">Cash: <strong class="${combNet >= 0 ? "pos" : "neg"}">${combNet >= 0 ? "Bullish" : "Bearish"}</strong> &middot; FII F&amp;O: <strong class="${fiiOiStance.label === "Bullish" ? "pos" : fiiOiStance.label === "Bearish" ? "neg" : ""}">${esc(fiiOiStance.label)}</strong>${vixTxt ? ` &middot; ${vixTxt}` : ""}</span>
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
            <div class="sd-sub-head"><strong>FII Index Futures Long% Trend</strong><span class="hint">Last ${oiHist.length} sessions</span></div>
            <div style="margin-top:8px;">${renderFiiTrendSvg(oiHist)}</div>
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
      </section>
    `;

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
  }

  if (typeof window !== "undefined") {
    window.TightCoilSector = window.TightCoilSector || {};
    window.TightCoilSector._renderFiiDiiView = renderFiiDiiView;
  }
})();
