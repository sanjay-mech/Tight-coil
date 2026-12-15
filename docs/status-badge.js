(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TightCoilStatusBadge = factory();
  }
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ALLOWED_STATES = new Set([
    "DELAYED",
    "STATIC",
    "STALE",
    "HISTORICAL",
    "REAL-TIME (ADMIN)",
  ]);

  function formatStatusLabel(opts) {
    const o = opts || {};
    const rawState = String(o.state || "STATIC").toUpperCase();
    const asOf = String(o.asOf || "").trim();
    const delayMin = Number.isFinite(Number(o.delayMinutes)) ? Math.max(1, Math.round(Number(o.delayMinutes))) : 6;

    if (rawState === "REAL-TIME (ADMIN)" && o.isAdmin === true) {
      return asOf ? `REAL-TIME (ADMIN) as of ${asOf}` : "REAL-TIME (ADMIN)";
    }
    if (rawState === "HISTORICAL") {
      return asOf ? `HISTORICAL (${asOf})` : "HISTORICAL";
    }
    if (rawState === "STALE") {
      return asOf ? `STALE since ${asOf}` : "STALE";
    }
    if (rawState === "DELAYED") {
      return asOf
        ? `DELAYED (about ${delayMin} min) as of ${asOf}`
        : `DELAYED (about ${delayMin} min)`;
    }
    return asOf ? `STATIC as of ${asOf}` : "STATIC";
  }

  function statusCssClass(state) {
    const s = String(state || "STATIC").toUpperCase();
    if (s === "STALE") return "pill-stale-danger";
    if (s === "DELAYED") return "pill-delayed";
    if (s === "HISTORICAL") return "pill-historical";
    if (s === "REAL-TIME (ADMIN)") return "pill-admin-rt";
    return "pill-muted";
  }

  function buildStatusText(opts) {
    const o = opts || {};
    const provider = String(o.provider || "").trim();
    const label = formatStatusLabel(o);
    return provider ? `${provider} · ${label}` : label;
  }

  function renderStatusElement(el, opts) {
    if (!el) return;
    const o = opts || {};
    el.textContent = buildStatusText(o);
    el.classList.remove("pill-muted", "pill-stale-warn", "pill-stale-danger", "pill-delayed", "pill-historical", "pill-admin-rt");
    el.classList.add(statusCssClass(o.state));
    if (o.title) el.setAttribute("title", String(o.title));
  }

  function formatBreadthBasisTag(opts) {
    const o = opts || {};
    const basisRaw = String(o.basis || "close").toLowerCase();
    const basisLabel = basisRaw === "intraday" ? "Intraday-basis" : "Close-basis";
    const asOf = String(o.asOf || o.asof || "").trim();
    const rawState = String(o.state || (o.isStale ? "STALE" : (basisRaw === "intraday" ? "DELAYED" : "FINAL"))).toUpperCase();
    const stateLabel = rawState === "STALE"
      ? (asOf ? `STALE since ${asOf}` : "STALE")
      : (rawState === "DELAYED"
        ? (asOf ? `DELAYED as of ${asOf}` : "DELAYED")
        : (asOf ? `FINAL as of ${asOf}` : "FINAL"));
    return `${basisLabel} \u00b7 ${stateLabel}`;
  }

  return {
    ALLOWED_STATES,
    formatStatusLabel,
    statusCssClass,
    buildStatusText,
    renderStatusElement,
    formatBreadthBasisTag,
  };
}));
