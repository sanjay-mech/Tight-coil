/* Web Worker for Breadth Explorer multi-thousand-stock gain scans over closes.json */
function computeBreadthScan(payload) {
  const { id, symbols = [], closes = [], symMeta = {}, rsStocks = {}, minGain, days, industry = "ALL" } = payload || {};
  const t0 = Date.now();
  const minRatio = 1 + (Number(minGain) || 10) / 100;
  const winDays = Math.max(1, Number(days) || 20);

  const matches = [];
  const indBuckets = Object.create(null);
  let evaluatedAll = 0;
  let excludedAll = 0;
  let evaluatedSelected = 0;
  let excludedSelected = 0;

  for (let i = 0; i < symbols.length; i += 1) {
    const sym = symbols[i];
    const series = closes[i];
    if (!Array.isArray(series) || !series.length) continue;

    // Count valid trailing prices
    let lastIdx = series.length - 1;
    while (lastIdx >= 0 && (series[lastIdx] === null || series[lastIdx] <= 0)) lastIdx -= 1;
    if (lastIdx < winDays) {
      excludedAll += 1;
      const meta = symMeta[sym] || {};
      const ind = (!meta.industry || meta.industry === "Other") ? "Unclassified" : meta.industry;
      if (industry === "ALL" || ind === industry) excludedSelected += 1;
      continue;
    }

    const cur = series[lastIdx];
    const base = series[lastIdx - winDays];
    if (base === null || base <= 0) {
      excludedAll += 1;
      const meta = symMeta[sym] || {};
      const ind = (!meta.industry || meta.industry === "Other") ? "Unclassified" : meta.industry;
      if (industry === "ALL" || ind === industry) excludedSelected += 1;
      continue;
    }

    evaluatedAll += 1;
    const retPct = (cur / base - 1) * 100;
    const pass = (cur / base) >= minRatio - 1e-9;

    const meta = symMeta[sym] || {};
    const sector = (!meta.sector || meta.sector === "Other") ? "Unclassified" : meta.sector;
    const ind = (!meta.industry || meta.industry === "Other") ? "Unclassified" : meta.industry;

    if (!indBuckets[ind]) indBuckets[ind] = { name: ind, sector, pass: 0, total: 0 };
    indBuckets[ind].total += 1;
    if (pass) indBuckets[ind].pass += 1;

    if (industry === "ALL" || ind === industry) {
      evaluatedSelected += 1;
      if (pass) {
        const rsInfo = rsStocks[sym] || {};
        let from52 = rsInfo.from_52w_pct;
        if (from52 === undefined || from52 === null) {
          let hi = cur;
          for (let k = Math.max(0, lastIdx - 251); k <= lastIdx; k += 1) {
            if (series[k] !== null && series[k] > hi) hi = series[k];
          }
          from52 = hi > 0 ? ((cur - hi) / hi) * 100 : null;
        }
        matches.push({
          symbol: sym,
          ret_pct: Math.round(retPct * 100) / 100,
          sector,
          industry: ind,
          from_52w_pct: from52 !== null && from52 !== undefined ? Math.round(Number(from52) * 10) / 10 : null,
          close: Math.round(cur) / 100,
        });
      }
    }
  }

  matches.sort((a, b) => b.ret_pct - a.ret_pct || a.symbol.localeCompare(b.symbol));
  const ranking = Object.keys(indBuckets)
    .map((k) => {
      const b = indBuckets[k];
      return {
        name: b.name,
        sector: b.sector,
        pass: b.pass,
        total: b.total,
        pct: b.total > 0 ? Math.round((b.pass / b.total) * 1000) / 10 : 0,
      };
    })
    .filter((r) => r.total >= 3 && r.name !== "Unclassified")
    .sort((a, b) => b.pct - a.pct || b.pass - a.pass || a.name.localeCompare(b.name));

  return {
    id,
    elapsedMs: Date.now() - t0,
    evaluatedSelected,
    excludedSelected,
    evaluatedAll,
    excludedAll,
    matches,
    ranking,
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = function (ev) {
    self.postMessage(computeBreadthScan(ev.data));
  };
}

if (typeof module === "object" && module.exports) {
  module.exports = { computeBreadthScan };
}
