(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.TightCoilFormatters = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DASH = "\u2014";

  function toFinite(v) {
    if (v === null || v === undefined || typeof v === "boolean") return null;
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function fmtNum(v, digits = 2, fallback = DASH) {
    const n = toFinite(v);
    return n === null ? fallback : n.toFixed(digits);
  }

  function fmtPct(v, digits = 2, opts = {}) {
    const n = toFinite(v);
    if (n === null) return opts.fallback != null ? opts.fallback : DASH;
    const plus = opts.plus !== false && n > 0 ? "+" : "";
    return `${plus}${n.toFixed(digits)}%`;
  }

  function fmtScore(v, digits = 0, suffix = "") {
    const n = toFinite(v);
    if (n === null) return DASH;
    return `${n.toFixed(digits)}${suffix}`;
  }

  return { DASH, toFinite, fmtNum, fmtPct, fmtScore };
});
