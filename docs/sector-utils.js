(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.TightCoilSectorUtils = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function resolveSymbolSector(symbol, sectorMap, sectorsData, fallbackSector) {
    const sym = String(symbol || "").trim().toUpperCase();
    const hit = sectorsData && sectorsData.lookup_by_symbol && sectorsData.lookup_by_symbol[sym];
    const mapped = sectorMap && sectorMap.symbols && sectorMap.symbols[sym];
    const top = (sectorsData && sectorsData.top_sectors) || [];

    const indName = (hit && hit.sector) || (mapped && mapped.industry) || "";
    const broadSec =
      (mapped && mapped.sector) ||
      (hit && hit.parent_sector) ||
      (fallbackSector && fallbackSector !== "-" ? fallbackSector : "");

    if (hit) {
      return {
        ...hit,
        industry: indName || hit.sector || "Unclassified",
        sector: broadSec || hit.parent_sector || hit.sector || "Unclassified",
      };
    }
    if (indName) {
      const norm = indName.trim().toLowerCase();
      const match = top.find((t) => String(t.sector || "").trim().toLowerCase() === norm);
      return {
        sector: broadSec || (match && match.parent_sector) || "Unclassified",
        industry: indName,
        parent_sector: broadSec || (match && match.parent_sector) || "Unclassified",
        rank: match ? match.rank : null,
        score: match ? match.score : null,
        in_top7: Boolean(match),
      };
    }
    return {
      sector: broadSec || "Unclassified",
      industry: "Unclassified",
      parent_sector: broadSec || "Unclassified",
      rank: null,
      score: null,
      in_top7: false,
    };
  }

  function isRowInLeadingTop7(row, sectorMap, sectorsData) {
    const sym = String((row && row.symbol) || "").trim().toUpperCase();
    const info = resolveSymbolSector(sym, sectorMap, sectorsData, row && row.sector);
    if (info && info.in_top7) return true;
    const top = (sectorsData && sectorsData.top_sectors) || [];
    const topNames = new Set(top.map((t) => String(t.sector || "").trim().toLowerCase()).filter(Boolean));
    return Boolean(info && info.industry && topNames.has(String(info.industry).trim().toLowerCase()));
  }

  function computeEqualWeightReturn(returns) {
    const vals = (returns || [])
      .filter((v) => v !== null && v !== undefined && v !== "" && typeof v !== "boolean")
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (!vals.length) return null;
    const sum = vals.reduce((a, b) => a + b, 0);
    return Math.round((sum / vals.length) * 100) / 100;
  }

  function isAt3mHigh(series, windowDays = 63) {
    const vals = (series || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (vals.length < 2) return false;
    const win = vals.slice(-Math.max(2, windowDays));
    const cur = win[win.length - 1];
    const hi = Math.max(...win);
    return cur >= hi * 0.999;
  }

  function parseBxParams(searchStr, validIndustries, gainOptions, dayOptions) {
    const sp = new URLSearchParams(String(searchStr || "").replace(/^\?/, ""));
    const ind = sp.get("bx_ind");
    const gain = Number(sp.get("bx_gain"));
    const days = Number(sp.get("bx_days"));
    const out = {};
    if (ind && (!validIndustries || ind === "ALL" || validIndustries.has(ind))) {
      out.industry = ind;
    }
    if (Number.isFinite(gain) && (!gainOptions || gainOptions.includes(gain))) {
      out.gain = gain;
    }
    if (Number.isFinite(days) && (!dayOptions || dayOptions.includes(days))) {
      out.days = days;
    }
    return out;
  }

  return {
    resolveSymbolSector,
    isRowInLeadingTop7,
    computeEqualWeightReturn,
    isAt3mHigh,
    parseBxParams,
  };
});
