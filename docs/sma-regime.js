(function () {
  "use strict";

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function classifyRegime(b50, b200, covPct) {
    if (b50 === null || b200 === null || covPct === null || covPct < 90) return "Unknown";
    if (b50 >= 60 && b200 >= 60) return "Broad strength";
    if (b50 < 40 && b200 < 40) return "Broad weakness";
    return "Mixed";
  }

  function computeFromCloses(payload) {
    if (!payload || !Array.isArray(payload.dates) || !Array.isArray(payload.closes) || !payload.dates.length) {
      return null;
    }
    const nDays = payload.dates.length;
    const scale = Number(payload.scale) || 100;
    const asof = String(payload.dates[nDays - 1] || "—");
    const rows = payload.closes;
    const expected = rows.length;
    let validToday = 0;
    let adv = 0, dec = 0, flat = 0;
    let n50 = 0, above50 = 0;
    let n200 = 0, above200 = 0;

    for (let i = 0; i < rows.length; i++) {
      const arr = rows[i];
      if (!Array.isArray(arr) || arr.length !== nDays) continue;
      const curRaw = arr[nDays - 1];
      if (curRaw === null || curRaw === undefined || curRaw <= 0) continue;
      const cur = curRaw / scale;
      validToday += 1;

      if (nDays >= 2) {
        const prevRaw = arr[nDays - 2];
        if (prevRaw !== null && prevRaw !== undefined && prevRaw > 0) {
          if (curRaw > prevRaw) adv += 1;
          else if (curRaw < prevRaw) dec += 1;
          else flat += 1;
        }
      }

      if (nDays >= 50) {
        let sum50 = 0, ok50 = true;
        for (let k = nDays - 50; k < nDays; k++) {
          const v = arr[k];
          if (v === null || v === undefined || v <= 0) { ok50 = false; break; }
          sum50 += v / scale;
        }
        if (ok50) {
          n50 += 1;
          if (cur > sum50 / 50) above50 += 1;
        }
      }

      if (nDays >= 200) {
        let sum200 = 0, ok200 = true;
        for (let k = nDays - 200; k < nDays; k++) {
          const v = arr[k];
          if (v === null || v === undefined || v <= 0) { ok200 = false; break; }
          sum200 += v / scale;
        }
        if (ok200) {
          n200 += 1;
          if (cur > sum200 / 200) above200 += 1;
        }
      }
    }

    const covPct = expected > 0 ? Math.round((validToday / expected) * 10000) / 100 : null;
    const b50 = n50 > 0 ? Math.round((above50 / n50) * 10000) / 100 : null;
    const b200 = n200 > 0 ? Math.round((above200 / n200) * 10000) / 100 : null;
    const regime = classifyRegime(b50, b200, covPct);
    const adRatio = dec > 0 ? (adv / dec).toFixed(2) : "—";
    return { asof, expected, validToday, covPct, b50, b200, n50, n200, adv, dec, flat, adRatio, regime };
  }

  function renderWidget(res) {
    if (!res) return;
    const existing = document.getElementById("smaRegimeBar");
    if (existing) existing.remove();

    const wrap = el("div", "sma-regime-bar");
    wrap.id = "smaRegimeBar";
    wrap.style.cssText =
      "position:fixed;right:12px;bottom:44px;z-index:1099;font-family:inherit;font-size:11px;max-width:300px;text-align:right;";

    const btn = el("button", "sma-regime-pill", `Market Regime: ${res.regime}`);
    btn.type = "button";
    btn.setAttribute("aria-expanded", "false");
    const color =
      res.regime === "Broad strength"
        ? "#e7f7ee;color:#0f6b3a;border-color:#8ad4ac"
        : res.regime === "Broad weakness"
        ? "#fdecec;color:#991b1b;border-color:#f09c9c"
        : res.regime === "Mixed"
        ? "#fff7e0;color:#8a5a00;border-color:#f0c665"
        : "#f1f5f9;color:#334155;border-color:#cbd5e1";
    btn.style.cssText =
      `cursor:pointer;border:1px solid;border-radius:999px;padding:4px 10px;font-weight:600;box-shadow:0 2px 8px rgba(0,0,0,.08);background:${color};`;

    const panel = el("div", "sma-regime-panel");
    panel.hidden = true;
    panel.style.cssText =
      "margin-top:6px;padding:10px 12px;border-radius:10px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;box-shadow:0 6px 20px rgba(0,0,0,.12);line-height:1.45;text-align:left;";

    const fmtPct = (v) => (v === null ? "—" : `${v.toFixed(1)}%`);
    panel.appendChild(el("div", "", `SMA50 Breadth: ${fmtPct(res.b50)} (N=${res.n50})`));
    panel.appendChild(el("div", "", `SMA200 Breadth: ${fmtPct(res.b200)} (N=${res.n200})`));
    panel.appendChild(el("div", "", `Coverage: ${fmtPct(res.covPct)} (${res.validToday}/${res.expected})`));
    panel.appendChild(el("div", "", `A/D: ${res.adv}↑ / ${res.dec}↓ / ${res.flat}– (Ratio ${res.adRatio})`));
    panel.appendChild(el("div", "", `As of: ${res.asof} · Educational SMA regime only`));

    btn.addEventListener("click", function () {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });

    wrap.appendChild(btn);
    wrap.appendChild(panel);
    document.body.appendChild(wrap);
  }

  async function initSmaRegime() {
    if (window.location && /hashvika\.html/i.test(window.location.pathname)) return;
    try {
      const r = await fetch("data/sector/closes.json", { cache: "no-store" });
      if (!r.ok) return;
      const payload = await r.json();
      renderWidget(computeFromCloses(payload));
    } catch (e) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initSmaRegime);
  } else {
    initSmaRegime();
  }
})();
