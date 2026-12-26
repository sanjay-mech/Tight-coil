(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TightCoilSnapshotPoller = factory();
  }
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DEFAULT_CONFIG = {
    PUBLIC_DELAYED_ENABLED: false,
    delay_seconds: 360,
    stale_after_seconds: 2700,
    poll_interval_seconds: 60,
    snapshot_base_url: "",
  };

  function rowSignature(row) {
    if (!row || typeof row !== "object") return "";
    return [
      row.symbol || "",
      row.timestamp || "",
      row.close ?? "",
      row.pct_change ?? "",
      row.rsi_14 ?? row.rsi ?? "",
      row.breakout_level ?? "",
      row.stop_loss ?? "",
      row.readiness_score ?? "",
      row.passed_required ? "1" : "0",
      row.is_tight_coil ? "1" : "0",
    ].join("|");
  }

  function mergeSnapshotRows(existingSummary, incomingSnapshot) {
    const base = existingSummary && typeof existingSummary === "object" ? existingSummary : {};
    const inc = incomingSnapshot && typeof incomingSnapshot === "object" ? incomingSnapshot : {};
    const prevResults = base.results && typeof base.results === "object" ? base.results : {};
    const nextResults = inc.results && typeof inc.results === "object" ? inc.results : {};

    const mergedResults = Object.assign({}, prevResults);
    const changedSymbols = new Set();
    let changedCount = 0;

    for (const tf of Object.keys(nextResults)) {
      const prevTf = prevResults[tf] || {};
      const nextTf = nextResults[tf] || {};
      mergedResults[tf] = nextTf;

      for (const bucket of ["breakouts", "watchlist", "near_misses"]) {
        const prevMap = new Map();
        for (const r of prevTf[bucket] || []) {
          if (r && r.symbol) prevMap.set(r.symbol, rowSignature(r));
        }
        const nextMap = new Map();
        for (const r of nextTf[bucket] || []) {
          if (r && r.symbol) {
            const sig = rowSignature(r);
            nextMap.set(r.symbol, sig);
            if (prevMap.get(r.symbol) !== sig) {
              changedCount += 1;
              changedSymbols.add(r.symbol);
            }
          }
        }
        for (const sym of prevMap.keys()) {
          if (!nextMap.has(sym)) {
            changedCount += 1;
            changedSymbols.add(sym);
          }
        }
      }
    }

    const merged = Object.assign({}, base, inc, {
      results: mergedResults,
      sector_counts: (inc.sector_counts && inc.sector_counts.length) ? inc.sector_counts : (base.sector_counts || []),
      signal_outcomes: (inc.signal_outcomes && inc.signal_outcomes.summary && Object.keys(inc.signal_outcomes.summary).length)
        ? inc.signal_outcomes
        : (base.signal_outcomes || { summary: {}, forward_trades: [] }),
    });

    return {
      merged,
      changedCount,
      changedSymbols: Array.from(changedSymbols),
    };
  }

  function evaluateSnapshotStatus(snapshot, nowMs, staleAfterSeconds) {
    if (!snapshot || typeof snapshot !== "object") return "STALE";
    if (String(snapshot.scan_status || "ok") !== "ok") return "STALE";
    const asOfStr = snapshot.data_as_of_utc || snapshot.generated_at_utc || "";
    const asOfMs = Date.parse(asOfStr);
    if (!Number.isFinite(asOfMs)) return "STALE";
    const threshold = Number.isFinite(Number(staleAfterSeconds)) ? Number(staleAfterSeconds) : 2700;
    const ageSec = (nowMs - asOfMs) / 1000;
    if (ageSec < -5) return "STALE";
    return ageSec > threshold ? "STALE" : "DELAYED";
  }

  function createSnapshotPoller(opts) {
    const options = opts || {};
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const nowFn = options.nowFn || (() => Date.now());
    const config = Object.assign({}, DEFAULT_CONFIG, options.config || {});
    let lastEtag = "";
    let lastGood = options.initialSummary || null;
    let timerId = null;

    function isEnabled() {
      const flag = config.PUBLIC_DELAYED_ENABLED;
      const enabled = flag === true || flag === "true" || flag === "1";
      return Boolean(enabled && String(config.snapshot_base_url || "").trim());
    }

    async function pollOnce() {
      if (!isEnabled() || !fetchImpl) {
        return { skipped: true, reason: "disabled" };
      }
      const base = String(config.snapshot_base_url).replace(/\/+$/, "");
      const url = `${base}/snapshot_priority.json`;
      const headers = {};
      if (lastEtag) headers["If-None-Match"] = lastEtag;

      try {
        const resp = await fetchImpl(url, { headers, cache: "no-store" });
        if (resp.status === 304) {
          const statusLabel = evaluateSnapshotStatus(lastGood, nowFn(), config.stale_after_seconds);
          const prevStatus = lastGood && lastGood.status;
          if (lastGood && typeof lastGood === "object") {
            lastGood.status = statusLabel;
          }
          if (prevStatus !== statusLabel && typeof options.onUpdate === "function" && lastGood) {
            options.onUpdate(lastGood, {
              etag: lastEtag,
              changedCount: 0,
              changedSymbols: [],
              snapshotStatus: statusLabel,
            });
          }
          return { status: 304, changed: false, etag: lastEtag, snapshotStatus: statusLabel };
        }
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const incoming = await resp.json();
        const headerEtag = resp.headers && typeof resp.headers.get === "function" ? resp.headers.get("ETag") : "";
        const nextEtag = headerEtag || incoming.etag || "";
        if (nextEtag) lastEtag = nextEtag;

        const diff = mergeSnapshotRows(lastGood, incoming);
        lastGood = diff.merged;
        const statusLabel = evaluateSnapshotStatus(lastGood, nowFn(), config.stale_after_seconds);
        lastGood.status = statusLabel;
        if (typeof options.onUpdate === "function") {
          options.onUpdate(lastGood, {
            etag: lastEtag,
            changedCount: diff.changedCount,
            changedSymbols: diff.changedSymbols,
            snapshotStatus: statusLabel,
          });
        }
        return {
          status: 200,
          changed: diff.changedCount > 0,
          changedCount: diff.changedCount,
          etag: lastEtag,
          snapshotStatus: statusLabel,
        };
      } catch (err) {
        const statusLabel = evaluateSnapshotStatus(lastGood, nowFn(), config.stale_after_seconds);
        if (typeof options.onError === "function") {
          options.onError(err, { lastGood, snapshotStatus: statusLabel });
        }
        return {
          status: 0,
          error: err && err.message ? err.message : String(err),
          fallbackKept: Boolean(lastGood),
          snapshotStatus: statusLabel,
        };
      }
    }

    function start() {
      if (!isEnabled() || timerId !== null) return false;
      const ms = Math.max(15000, Number(config.poll_interval_seconds || 60) * 1000);
      timerId = setInterval(() => {
        pollOnce();
      }, ms);
      return true;
    }

    function stop() {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    return {
      isEnabled,
      pollOnce,
      start,
      stop,
      getLastEtag: () => lastEtag,
      getLastGood: () => lastGood,
    };
  }

  return {
    DEFAULT_CONFIG,
    rowSignature,
    mergeSnapshotRows,
    evaluateSnapshotStatus,
    createSnapshotPoller,
  };
}));
