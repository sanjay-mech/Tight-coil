(function () {
  "use strict";

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function minutesBetween(laterIso, earlierIso) {
    if (!laterIso || !earlierIso) return null;
    const a = Date.parse(laterIso);
    const b = Date.parse(earlierIso);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.round(((a - b) / 60000) * 100) / 100;
  }

  function evaluateTrust(summary) {
    if (!summary || typeof summary !== "object") {
      return {
        band: "unknown",
        label: "Data Trust: Unknown",
        reason: "Unable to read summary.json",
        coveragePct: null,
        lagMin: null,
        delayMin: null,
        source: "unknown",
        asof: "—",
        counts: { expected: 0, valid: 0, missing: 0, invalid: 0, stale: 0 },
      };
    }
    const valid = Math.max(0, Number(summary.evaluated_count) || 0);
    const missing = Math.max(0, Number(summary.skipped_count) || 0);
    const expected = valid + missing;
    const status = String(summary.scan_status || "unknown").toLowerCase();
    const asof = String(summary.data_asof || summary.generated_at_ist || "—");
    const source = String(summary.provider || "yahoo");
    const nowIso = new Date().toISOString();
    const lagMin = minutesBetween(nowIso, summary.data_as_of_utc || summary.generated_at_utc);
    const delayMin = minutesBetween(summary.generated_at_utc, summary.data_as_of_utc);
    const futureTs = (lagMin !== null && lagMin < -1) || (delayMin !== null && delayMin < -1);

    let band = "unknown";
    let coveragePct = null;
    let reason = "No eligible symbols expected.";
    if (expected > 0) {
      coveragePct = Math.round((valid / expected) * 10000) / 100;
      if (status === "failed" || futureTs || coveragePct < 90) {
        band = "red";
        reason = status === "failed"
          ? "Last scan reported failed status."
          : futureTs
          ? "Future-dated timestamp detected."
          : `Coverage below 90% (${coveragePct.toFixed(1)}%).`;
      } else if (coveragePct < 98) {
        band = "amber";
        reason = `Partial coverage (${coveragePct.toFixed(1)}%).`;
      } else {
        band = "green";
        reason = "Coverage ≥ 98% with valid timestamps.";
      }
    }
    const tag = band === "green" ? "OK" : band === "amber" ? "PARTIAL" : band === "red" ? "CHECK" : "UNKNOWN";
    return {
      band,
      label: coveragePct === null ? `Data Trust: ${tag}` : `Data Trust: ${tag} · ${coveragePct.toFixed(1)}%`,
      reason,
      coveragePct,
      lagMin,
      delayMin,
      source,
      asof,
      counts: { expected, valid, missing, invalid: 0, stale: 0 },
    };
  }

  function renderWidget(trust) {
    const existing = document.getElementById("dataTrustBar");
    if (existing) existing.remove();

    const wrap = el("div", "data-trust-bar");
    wrap.id = "dataTrustBar";
    wrap.setAttribute("data-band", trust.band);
    wrap.style.cssText =
      "position:fixed;right:12px;bottom:12px;z-index:1100;font-family:inherit;font-size:11px;max-width:300px;";

    const btn = el("button", "data-trust-pill", trust.label);
    btn.type = "button";
    btn.setAttribute("aria-expanded", "false");
    const bg =
      trust.band === "green"
        ? "#e7f7ee;color:#0f6b3a;border-color:#8ad4ac"
        : trust.band === "amber"
        ? "#fff7e0;color:#8a5a00;border-color:#f0c665"
        : trust.band === "red"
        ? "#fdecec;color:#991b1b;border-color:#f09c9c"
        : "#f1f5f9;color:#334155;border-color:#cbd5e1";
    btn.style.cssText =
      `cursor:pointer;border:1px solid;border-radius:999px;padding:4px 10px;font-weight:600;box-shadow:0 2px 8px rgba(0,0,0,.08);background:${bg};`;

    const panel = el("div", "data-trust-panel");
    panel.hidden = true;
    panel.style.cssText =
      "margin-top:6px;padding:10px 12px;border-radius:10px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;box-shadow:0 6px 20px rgba(0,0,0,.12);line-height:1.45;";

    panel.appendChild(el("div", "", trust.reason));
    panel.appendChild(el("div", "", `Source: ${trust.source} · As of: ${trust.asof}`));
    panel.appendChild(
      el(
        "div",
        "",
        `Counts: valid ${trust.counts.valid} / ${trust.counts.expected} · missing ${trust.counts.missing}`
      )
    );
    if (trust.lagMin !== null) {
      panel.appendChild(el("div", "", `Age: ${Math.max(0, Math.round(trust.lagMin))} min`));
    }

    btn.addEventListener("click", function () {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });

    wrap.appendChild(btn);
    wrap.appendChild(panel);
    document.body.appendChild(wrap);
  }

  async function initDataTrust() {
    if (window.location && /hashvika\.html/i.test(window.location.pathname)) return;
    try {
      const r = await fetch("data/summary.json", { cache: "no-store" });
      if (!r.ok) {
        renderWidget(evaluateTrust(null));
        return;
      }
      const summary = await r.json();
      renderWidget(evaluateTrust(summary));
    } catch (e) {
      renderWidget(evaluateTrust(null));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDataTrust);
  } else {
    initDataTrust();
  }
})();
