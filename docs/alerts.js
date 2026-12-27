(function (root) {
  "use strict";

  // NSE 2026-2027 Market Holidays (synced with nse_holidays.json)
  const NSE_HOLIDAYS = new Set([
    "2026-01-15", "2026-01-26", "2026-02-15", "2026-03-03", "2026-03-21",
    "2026-03-26", "2026-03-31", "2026-04-03", "2026-04-14", "2026-05-01",
    "2026-05-28", "2026-06-26", "2026-08-15", "2026-09-14", "2026-10-02",
    "2026-10-20", "2026-11-08", "2026-11-10", "2026-11-24", "2026-12-25",
    "2027-01-26", "2027-03-10", "2027-03-22", "2027-03-26", "2027-04-14",
    "2027-04-15", "2027-05-01", "2027-08-15", "2027-10-02", "2027-10-29",
    "2027-11-15", "2027-12-25",
  ]);

  const ALERTS_STORAGE_KEY = "tightcoil-stock-alerts";
  const FIRED_ALERTS_KEY = "tightcoil-fired-stock-alerts";
  const STARRED_KEY = "tightcoil-starred";
  const HOLDINGS_KEY = "tightcoil-holdings";
  const MIGRATION_FLAG_KEY = "tightcoil-migration-sd-v1";
  const BACKUP_SD_STARS_KEY = "tightcoil-backup-sd-stars";
  const BACKUP_SD_HOLD_KEY = "tightcoil-backup-sd-hold";

  const EXPECTED_SCAN_CYCLE_MIN = 35; // 30m Apps Script trigger + CI runner buffer
  const EXPORT_DISCLAIMER = "Educational only. Not financial advice. Not SEBI-registered.";

  function getStorage(opt) {
    if (opt) return opt;
    try { return root.localStorage; } catch (e) { return null; }
  }

  function escHtml(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatIstYmd(nowDate) {
    const d = nowDate || new Date();
    const ist = new Date(d.getTime() + 330 * 60 * 1000);
    const y = ist.getUTCFullYear();
    const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
    const day = String(ist.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function isNseHolidayYmd(ymd) {
    return NSE_HOLIDAYS.has(String(ymd || "").slice(0, 10));
  }

  function countTradingDaysSince(asofYmd, nowDate) {
    if (!asofYmd || !/^\d{4}-\d{2}-\d{2}$/.test(asofYmd)) return 0;
    const [y, m, d] = asofYmd.split("-").map(Number);
    const startUtc = Date.UTC(y, m - 1, d);
    const dNow = nowDate || new Date();
    const ist = new Date(dNow.getTime() + 330 * 60 * 1000);
    const endUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    if (endUtc <= startUtc) return 0;
    let count = 0;
    for (let t = startUtc + 86400000; t <= endUtc; t += 86400000) {
      const dt = new Date(t);
      const dow = dt.getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const iso = dt.toISOString().slice(0, 10);
      if (NSE_HOLIDAYS.has(iso)) continue;
      count += 1;
    }
    return count;
  }

  function formatIstHhmm(rawVal) {
    const str = String(rawVal || "").trim();
    if (!str) return "";
    // Already formatted IST string like "2026-12-11 19:56 IST" or "14:05 IST"
    const istMatch = str.match(/\b(\d{2}:\d{2})\s*IST\b/i);
    if (istMatch) return `${istMatch[1]} IST`;
    // ISO / UTC timestamp -> convert to IST HH:MM
    const ms = Date.parse(str);
    if (Number.isFinite(ms)) {
      const ist = new Date(ms + 330 * 60000);
      const hh = String(ist.getUTCHours()).padStart(2, "0");
      const mm = String(ist.getUTCMinutes()).padStart(2, "0");
      return `${hh}:${mm} IST`;
    }
    const hm = str.match(/\b(\d{2}:\d{2})\b/);
    return hm ? `${hm[1]} IST` : "";
  }

  function formatLastAlertLabel(newestSignal, nowMsOpt) {
    if (!newestSignal || !newestSignal.timestamp) return "";
    const raw = String(newestSignal.timestamp).trim();
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/);
    if (!m) return "";
    const sigYmd = `${m[1]}-${m[2]}-${m[3]}`;
    const rawHm = m[4] || "00:00";
    const hhmm = rawHm === "00:00" ? "15:30" : rawHm;

    const nowMs = nowMsOpt != null ? nowMsOpt : Date.now();
    const istNow = new Date(nowMs + 330 * 60000);
    const todayYmd = istNow.toISOString().slice(0, 10);
    if (sigYmd === todayYmd) {
      return `Last alert ${hhmm} IST`;
    }
    const [y, mo, d] = sigYmd.split("-").map(Number);
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    return `Last alert ${dayNames[dow]} ${hhmm} IST`;
  }

  function getFreshnessStamps(summary, sectorMeta, clk, nowMsOpt) {
    const nowMs = nowMsOpt != null ? nowMsOpt : Date.now();
    const s = summary || null;
    const rawIso = s && (s.generated_at_utc || s.generated_iso);
    let ageMin = null;
    if (rawIso) {
      const parsed = Date.parse(rawIso);
      if (Number.isFinite(parsed)) {
        ageMin = Math.max(0, Math.round((nowMs - parsed) / 60000));
      }
    }
    const marketOpen = Boolean(clk && clk.marketOpen);
    const asOfIstTime = formatIstHhmm((s && (s.data_as_of_ist || s.generated_at_ist || s.last_ok || s.generated_at_utc)) || "");
    const staleSinceTime = formatIstHhmm((s && (s.last_ok || s.data_as_of_ist || s.generated_at_ist || s.generated_at_utc)) || "");

    let scanCls = "pill-muted";
    let scanStale = false;
    let isSlow = false;
    let scanText = s && s.generated_at_ist ? `STATIC as of ${s.generated_at_ist}` : "STATIC";
    let scanTip = s && s.generated_at_ist
      ? `Intraday scanner updated at ${s.generated_at_ist}`
      : "Intraday scanner timestamp";

    if (!s) {
      scanTip = "Waiting for summary.json scan data";
    } else if (s.scan_status === "failed") {
      scanCls = "pill-stale-danger";
      scanStale = true;
      scanText = staleSinceTime ? `STALE since ${staleSinceTime}` : "STALE";
      scanTip = `Warning: Last scheduled scan failed — serving last good data${staleSinceTime ? ` (${staleSinceTime})` : ""}.`;
    } else if (ageMin != null && marketOpen && ageMin > EXPECTED_SCAN_CYCLE_MIN) {
      scanCls = ageMin > 120 ? "pill-stale-danger" : "pill-stale-warn";
      scanStale = true;
      scanText = staleSinceTime ? `STALE since ${staleSinceTime}` : "STALE";
      scanTip = ageMin > 120
        ? `Warning: Scan is ${Math.floor(ageMin / 60)}h ${ageMin % 60}m old during NSE market hours (expected every 30 min).`
        : `Warning: Scan is ${ageMin}m old during NSE market hours — older than the expected 30-min update cycle.`;
    } else if (s.scan_status === "slow") {
      scanCls = "pill-muted";
      scanStale = false;
      isSlow = true;
      scanText = "SLOW SCAN";
      const totalSec = s.stage_timings && Number(s.stage_timings.total_s);
      const mins = Number.isFinite(totalSec) && totalSec > 0 ? Math.max(1, Math.round(totalSec / 60)) : 12;
      scanTip = `Last scan took ${mins}m. Data is current as of ${asOfIstTime || "-"}.`;
    } else if (ageMin != null && marketOpen) {
      scanTip = `Up to date (${ageMin}m ago during NSE market hours).`;
    } else if (ageMin != null && !marketOpen) {
      scanTip = `Market closed (${s.is_holiday ? "NSE Holiday" : "outside 09:15–15:30 IST"}). Showing latest scan: ${s.generated_at_ist || "-"}.`;
    }

    const secAsof = (sectorMeta && sectorMeta.sectors && sectorMeta.sectors.asof)
      || (sectorMeta && sectorMeta.read && sectorMeta.read.asof)
      || "";
    const tradingDays = secAsof ? countTradingDaysSince(secAsof, new Date(nowMs)) : 0;
    const secStale = tradingDays > 3;
    const sectorsCls = secStale ? "pill-stale-warn" : "pill-muted";
    const sectorsText = secAsof ? `Sectors: ${secAsof}${secStale ? " (!)" : ""}` : "";
    const sectorsTip = secAsof
      ? (secStale
        ? `Warning: Sectors data (${secAsof}) is ${tradingDays} NSE trading days old (>3 trading days, excluding weekends & NSE holidays).`
        : `Daily Sectors rotation & breadth dataset as of ${secAsof} (${tradingDays} trading day(s) ago).`)
      : "";

    return {
      scanText,
      scanCls,
      scanTip,
      scanStale,
      isSlow,
      staleSinceTime,
      asOfIstTime,
      sectorsText,
      sectorsCls,
      sectorsTip,
      sectorsStale: secStale,
      staleTradingDays: tradingDays,
    };
  }

  // ---- Shareable Deep-Link Parser & Builder (#16) ----
  const VALID_TFS = new Set(["1w", "1d", "1h", "15m"]);
  const VALID_UNIVS = new Set(["ALL", "NSE", "F&O", "YoungIPO"]);
  const DEFAULT_VIEWS = new Set(["scanner", "signals", "outcomes", "sectors", "rotation", "swing", "journal", "tools", "leaders", "clusters", "explorer", "watchlist", "nearmisses"]);

  function sanitizeTextParam(v, maxLen) {
    const s = String(v ?? "").trim();
    if (!s || s.length > (maxLen || 60) || /[<>]/.test(s)) return null;
    return s;
  }

  function parseDeepLinkParams(searchStr, opts) {
    const validViews = (opts && opts.validViews) || DEFAULT_VIEWS;
    const p = new URLSearchParams(String(searchStr || ""));
    const out = {};

    const view = p.get("view");
    if (view && validViews.has(view)) out.view = view;

    const tf = p.get("tf");
    if (tf && VALID_TFS.has(tf.toLowerCase())) out.tf = tf.toLowerCase();

    const ctf = p.get("ctf");
    if (ctf && VALID_TFS.has(ctf.toLowerCase())) out.ctf = ctf.toLowerCase();

    const univ = p.get("univ");
    if (univ && VALID_UNIVS.has(univ)) out.univ = univ;

    if (p.has("lead")) {
      const lv = p.get("lead");
      if (lv === "1") out.lead = true;
      else if (lv === "0") out.lead = false;
    }

    const sec = sanitizeTextParam(p.get("sector") ?? p.get("sec"), 60);
    if (sec && sec.toUpperCase() !== "ALL") out.sector = sec;

    const ind = sanitizeTextParam(p.get("industry") ?? p.get("ind"), 80);
    if (ind && ind.toUpperCase() !== "ALL") out.industry = ind;

    const symRaw = String(p.get("sym") || "").trim().toUpperCase();
    if (symRaw && /^[A-Z0-9._&-]{1,24}$/.test(symRaw)) out.sym = symRaw;

    if (p.get("tight") === "1") out.tight = true;
    else if (p.get("tight") === "0") out.tight = false;

    if (p.get("dry") === "1") out.dry = true;
    else if (p.get("dry") === "0") out.dry = false;

    if (p.get("star") === "1") out.star = true;
    else if (p.get("star") === "0") out.star = false;

    if (p.get("best") === "1") out.best = true;
    else if (p.get("best") === "0") out.best = false;

    const bxInd = sanitizeTextParam(p.get("bx_ind"), 80);
    if (bxInd) out.bx_ind = bxInd;
    const bxGain = Number(p.get("bx_gain"));
    if (Number.isFinite(bxGain) && bxGain > 0 && bxGain <= 500) out.bx_gain = bxGain;
    const bxDays = Number(p.get("bx_days"));
    if (Number.isFinite(bxDays) && bxDays > 0 && bxDays <= 500) out.bx_days = bxDays;

    return out;
  }

  function buildDeepLinkSearch(st) {
    const p = new URLSearchParams();
    if (st.activeView && st.activeView !== "scanner") p.set("view", st.activeView);
    else if (st.activeNav === "watchlist" || st.activeNav === "nearmisses") p.set("view", st.activeNav);
    if (st.tf && st.tf !== "1d") p.set("tf", st.tf);
    if (st.univ && st.univ !== "ALL") p.set("univ", st.univ);
    if (st.sectorFilter && st.sectorFilter !== "ALL") p.set("sector", st.sectorFilter);
    if (st.industryFilter && st.industryFilter !== "ALL") p.set("industry", st.industryFilter);
    if (st.tightOnly) p.set("tight", "1");
    if (st.dryVolOnly) p.set("dry", "1");
    if (st.starredOnly) p.set("star", "1");
    if (st.leadingOnly) p.set("lead", "1");
    if (st.bestSetups) p.set("best", "1");
    if (st.selectedSymbol) p.set("sym", st.selectedSymbol);
    if (st.chartTf && st.chartTf !== st.tf) p.set("ctf", st.chartTf);
    if (st.activeView === "explorer") {
      try {
        const cur = new URLSearchParams((root.location && root.location.search) || "");
        for (const k of ["bx_ind", "bx_gain", "bx_days"]) {
          if (cur.has(k) && cur.get(k)) p.set(k, cur.get(k));
        }
      } catch (e) {}
    }
    return p.toString();
  }

  // ---- Single Watchlist Migration (#19) ----
  function safeJsonParse(raw, fallback) {
    try {
      const v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function migrateSectorDeskStorage(storageOpt) {
    const store = getStorage(storageOpt);
    if (!store) return { migrated: false };
    try {
      if (store.getItem(MIGRATION_FLAG_KEY)) return { migrated: false, alreadyDone: true };

      const rawSdStars = store.getItem("sd-stars");
      const rawSdHold = store.getItem("sd-hold");
      if (rawSdStars == null && rawSdHold == null) {
        return { migrated: false, nothingToMigrate: true };
      }

      // Preserve raw backups before touching anything (zero data loss)
      if (rawSdStars != null && !store.getItem(BACKUP_SD_STARS_KEY)) {
        store.setItem(BACKUP_SD_STARS_KEY, rawSdStars);
      }
      if (rawSdHold != null && !store.getItem(BACKUP_SD_HOLD_KEY)) {
        store.setItem(BACKUP_SD_HOLD_KEY, rawSdHold);
      }

      const existingStars = safeJsonParse(store.getItem(STARRED_KEY) || "[]", []);
      const starSet = new Set(
        (Array.isArray(existingStars) ? existingStars : [])
          .map((s) => String(s || "").trim().toUpperCase())
          .filter(Boolean)
      );
      const prevStarCount = starSet.size;

      const sdStars = safeJsonParse(rawSdStars || "[]", []);
      if (Array.isArray(sdStars)) {
        for (const s of sdStars) {
          const sym = String(s || "").trim().toUpperCase();
          if (sym) starSet.add(sym);
        }
      }

      const existingHold = safeJsonParse(store.getItem(HOLDINGS_KEY) || "[]", []);
      const holdMap = new Map();
      if (Array.isArray(existingHold)) {
        for (const h of existingHold) {
          if (h && typeof h === "object" && h.symbol) {
            holdMap.set(String(h.symbol).trim().toUpperCase(), {
              symbol: String(h.symbol).trim().toUpperCase(),
              qty: Number(h.qty || 0),
              avgPrice: Number(h.avgPrice || 0),
            });
          }
        }
      }
      const prevHoldCount = holdMap.size;

      const sdHold = safeJsonParse(rawSdHold || "[]", []);
      if (Array.isArray(sdHold)) {
        for (const item of sdHold) {
          if (typeof item === "string") {
            const sym = item.trim().toUpperCase();
            if (sym) starSet.add(sym);
          } else if (item && typeof item === "object" && item.symbol) {
            const sym = String(item.symbol).trim().toUpperCase();
            if (sym) {
              starSet.add(sym);
              if (!holdMap.has(sym)) {
                holdMap.set(sym, {
                  symbol: sym,
                  qty: Number(item.qty || 0),
                  avgPrice: Number(item.avgPrice || item.avg || 0),
                });
              }
            }
          }
        }
      }

      store.setItem(STARRED_KEY, JSON.stringify(Array.from(starSet)));
      if (holdMap.size > prevHoldCount) {
        store.setItem(HOLDINGS_KEY, JSON.stringify(Array.from(holdMap.values())));
      }

      const receipt = {
        migratedAt: new Date().toISOString(),
        starsAdded: Math.max(0, starSet.size - prevStarCount),
        holdingsAdded: Math.max(0, holdMap.size - prevHoldCount),
        backupKeys: [
          rawSdStars != null ? BACKUP_SD_STARS_KEY : null,
          rawSdHold != null ? BACKUP_SD_HOLD_KEY : null,
        ].filter(Boolean),
      };
      store.setItem(MIGRATION_FLAG_KEY, JSON.stringify(receipt));
      if (rawSdStars != null) store.removeItem("sd-stars");
      if (rawSdHold != null) store.removeItem("sd-hold");
      return { migrated: true, ...receipt };
    } catch (e) {
      return { migrated: false, error: e.message };
    }
  }

  // ---- Per-Stock Alerts (#18) ----
  function loadAlerts(storageOpt) {
    const store = getStorage(storageOpt);
    if (!store) return [];
    const arr = safeJsonParse(store.getItem(ALERTS_STORAGE_KEY) || "[]", []);
    return Array.isArray(arr) ? arr.filter((x) => x && x.symbol) : [];
  }

  function saveAlerts(arr, storageOpt) {
    const store = getStorage(storageOpt);
    if (!store) return;
    try { store.setItem(ALERTS_STORAGE_KEY, JSON.stringify(arr || [])); } catch (e) {}
  }

  function hasAlert(symbol, storageOpt) {
    const sym = String(symbol || "").trim().toUpperCase();
    return Boolean(sym && loadAlerts(storageOpt).some((a) => String(a.symbol).toUpperCase() === sym));
  }

  function toggleAlert(symbol, tf, storageOpt) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym) return false;
    const list = loadAlerts(storageOpt);
    const idx = list.findIndex((a) => String(a.symbol).toUpperCase() === sym);
    let enabled = false;
    if (idx >= 0) {
      list.splice(idx, 1);
      enabled = false;
    } else {
      list.unshift({ symbol: sym, tf: String(tf || "1d").toLowerCase(), createdAt: new Date().toISOString() });
      enabled = true;
    }
    saveAlerts(list, storageOpt);
    return enabled;
  }

  function removeAlert(symbol, storageOpt) {
    const sym = String(symbol || "").trim().toUpperCase();
    saveAlerts(loadAlerts(storageOpt).filter((a) => String(a.symbol).toUpperCase() !== sym), storageOpt);
  }

  function findMatchingBreakoutHits(summary, storageOpt) {
    const alerts = loadAlerts(storageOpt);
    if (!alerts.length || !summary || !summary.results) return [];
    const alertSyms = new Set(alerts.map((a) => String(a.symbol).toUpperCase()));
    const store = getStorage(storageOpt);
    const firedRaw = store ? safeJsonParse(store.getItem(FIRED_ALERTS_KEY) || "[]", []) : [];
    const firedSet = new Set(Array.isArray(firedRaw) ? firedRaw : []);

    const hits = [];
    for (const [tf, tfObj] of Object.entries(summary.results || {})) {
      for (const r of (tfObj && tfObj.breakouts) || []) {
        const sym = String(r.symbol || "").toUpperCase();
        if (!alertSyms.has(sym)) continue;
        const key = `${sym}|${tf}|${r.timestamp || ""}`;
        if (firedSet.has(key)) continue;
        hits.push({ key, symbol: sym, tf, close: r.close, status_label: r.status_label || "Breakout", timestamp: r.timestamp });
        firedSet.add(key);
      }
    }
    if (hits.length && store) {
      try { store.setItem(FIRED_ALERTS_KEY, JSON.stringify(Array.from(firedSet).slice(-300))); } catch (e) {}
    }
    return hits;
  }

  function showToast(title, body, onClick) {
    if (typeof document === "undefined") return;
    let host = document.getElementById("tcToastContainer");
    if (!host) {
      host = document.createElement("div");
      host.id = "tcToastContainer";
      host.className = "tc-toast-stack";
      host.setAttribute("aria-live", "polite");
      document.body.appendChild(host);
    }
    const toast = document.createElement("div");
    toast.className = "tc-toast";
    toast.setAttribute("role", "status");
    toast.innerHTML = `
      <div class="tc-toast-copy">
        <strong>${escHtml(title)}</strong>
        <div>${escHtml(body)}</div>
      </div>
      <div class="tc-toast-actions">
        ${onClick ? '<button type="button" class="press btn-sm tc-toast-open">Inspect</button>' : ""}
        <button type="button" class="btn-icon tc-toast-close" aria-label="Dismiss toast">&times;</button>
      </div>`;
    host.appendChild(toast);
    const close = () => toast.remove();
    toast.querySelector(".tc-toast-close")?.addEventListener("click", close);
    if (onClick) {
      toast.querySelector(".tc-toast-open")?.addEventListener("click", () => { onClick(); close(); });
    }
    setTimeout(close, 8000);
  }

  function evaluateAlerts(summary, opts) {
    const hits = findMatchingBreakoutHits(summary, opts && opts.storage);
    if (!hits.length) return [];
    const onInspect = opts && opts.onInspect;
    const notifyEnabled = Boolean(opts && opts.notifyEnabled);
    for (const h of hits.slice(0, 5)) {
      const msg = `${h.symbol} (${h.tf.toUpperCase()}) entered Breakouts @ ${h.close != null ? Number(h.close).toFixed(2) : "-"} (${h.status_label})`;
      showToast("Stock Alert Triggered", msg, onInspect ? () => onInspect(h.symbol, h.tf) : null);
      if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try { new Notification(`Tight-Coil Alert: ${h.symbol}`, { body: msg }); } catch (e) {}
      }
    }
    return hits;
  }

  function renderWatchlistAlertsPanel(hostEl, summary, appApi) {
    if (!hostEl) return;
    const alerts = loadAlerts();
    const activeBreakouts = new Map();
    for (const [tf, tfObj] of Object.entries((summary && summary.results) || {})) {
      for (const r of (tfObj && tfObj.breakouts) || []) {
        const s = String(r.symbol || "").toUpperCase();
        if (!activeBreakouts.has(s)) activeBreakouts.set(s, []);
        activeBreakouts.get(s).push(tf.toUpperCase());
      }
    }

    hostEl.innerHTML = `
      <div class="sd-hold-box tc-alerts-box">
        <div class="sd-sub-head">
          <div>
            <strong>Per-Stock Breakout Alerts (${alerts.length})</strong>
            <span class="hint">Stored locally in your browser. Triggers a toast + browser alert when a symbol enters the Breakouts table.</span>
          </div>
          ${alerts.length ? '<button type="button" class="press btn-sm" id="tcClearAlertsBtn">Clear all</button>' : ""}
        </div>
        ${alerts.length ? `
          <div class="tc-alert-list">
            ${alerts.map((a) => {
              const sym = String(a.symbol).toUpperCase();
              const hitTfs = activeBreakouts.get(sym);
              const badge = hitTfs
                ? `<span class="tag tag-confirmed">IN BREAKOUTS (${escHtml(hitTfs.join("+"))})</span>`
                : `<span class="tag tag-wide">Watching</span>`;
              return `
                <div class="tc-alert-item">
                  <button type="button" class="press btn-sm tc-alert-sym" data-alert-open="${esc(sym)}" data-alert-tf="${esc(a.tf || "1d")}">&#128276; ${escHtml(sym)}</button>
                  ${badge}
                  <button type="button" class="btn-icon tc-alert-del" data-alert-remove="${esc(sym)}" aria-label="Remove alert for ${escHtml(sym)}">&times;</button>
                </div>`;
            }).join("")}
          </div>` : '<div class="hint">No per-stock alerts set yet. Click the bell button on any Watchlist row or inside the Chart Inspector.</div>'}
      </div>`;

    function esc(v) { return escHtml(v); }
    hostEl.querySelector("#tcClearAlertsBtn")?.addEventListener("click", () => {
      saveAlerts([]);
      renderWatchlistAlertsPanel(hostEl, summary, appApi);
      appApi?.onAlertsChanged?.();
    });
    hostEl.querySelectorAll("[data-alert-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        appApi?.selectSymbol?.(btn.getAttribute("data-alert-open"), btn.getAttribute("data-alert-tf") || "1d");
      });
    });
    hostEl.querySelectorAll("[data-alert-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        removeAlert(btn.getAttribute("data-alert-remove"));
        renderWatchlistAlertsPanel(hostEl, summary, appApi);
        appApi?.onAlertsChanged?.();
      });
    });
  }

  function universeDisplayName(univ) {
    const u = String(univ || "ALL").trim();
    if (u === "F&O") return "NSE F&O";
    if (u === "YoungIPO") return "Young IPOs";
    return "Liquid >300Cr";
  }

  function formatUniverseCountsLine(summary, univ) {
    const s = summary || {};
    const counts = s.universe_counts || {};
    const fnoN = Number(counts["F&O"] ?? 0);
    const ipoN = Number(counts.YoungIPO ?? 0);
    const totalN = Number(counts.TotalUnique ?? counts.ALL ?? counts.AllNSE ?? (fnoN + ipoN));
    const u = String(univ || "ALL").trim();
    const label = universeDisplayName(u);

    if (u === "F&O") {
      return `${label}: ${fnoN.toLocaleString("en-IN")} stocks`;
    }
    if (u === "YoungIPO") {
      return `${label}: ${ipoN.toLocaleString("en-IN")} stocks`;
    }
    const evalN = Number(s.evaluated_count ?? 0);
    const skipN = Number(s.skipped_count ?? 0);
    return `${label}: ${totalN.toLocaleString("en-IN")} stocks \u00b7 ${evalN.toLocaleString("en-IN")} scanned \u00b7 ${skipN.toLocaleString("en-IN")} skipped`;
  }

  function resolveFaqItems(faqData, summary) {
    const items = (faqData && Array.isArray(faqData.items)) ? faqData.items : [];
    const counts = (summary && summary.universe_counts) || {};
    const fnoN = Number(counts["F&O"] ?? 0);
    const ipoN = Number(counts.YoungIPO ?? 0);
    const totalN = Number(counts.TotalUnique ?? counts.ALL ?? counts.AllNSE ?? counts.LiquidMCap300 ?? 0);

    return items.map((item) => {
      if (!item || item.id !== "which-stocks") return item;
      const ans = totalN > 0
        ? `The default Liquid >300Cr universe tracks ${totalN.toLocaleString("en-IN")} liquid NSE equities (active EQ/BE stocks with market cap above Rs 300 Cr and 30-day average daily turnover of at least Rs 1 Cr). You can switch the Universe filter to NSE F&O (${fnoN.toLocaleString("en-IN")} stocks) or Young IPOs listed under one year (${ipoN.toLocaleString("en-IN")} stocks).`
        : "The default Liquid >300Cr universe tracks liquid NSE equities (active EQ/BE stocks with market cap above Rs 300 Cr and 30-day average daily turnover of at least Rs 1 Cr). You can switch the Universe filter to NSE F&O or Young IPOs listed under one year.";
      return Object.assign({}, item, { answer: ans });
    });
  }

  function formatDataHealthSummary(summary, sectorMeta) {
    const sum = summary && typeof summary === "object" ? summary : null;
    const meta = sectorMeta && typeof sectorMeta === "object" ? sectorMeta : {};
    const evaluated = Number(sum && sum.evaluated_count != null ? sum.evaluated_count : 0);
    const skipped = Number(sum && sum.skipped_count != null ? sum.skipped_count : 0);
    const total = Number(
      (sum && sum.universe_counts && (sum.universe_counts.TotalUnique ?? sum.universe_counts.ALL ?? sum.universe_counts.AllNSE))
      ?? (evaluated + skipped)
    );
    const scanFailed = Boolean(sum && String(sum.scan_status || "").toLowerCase() === "failed");
    const stamp = sum ? getFreshnessStamps(sum) : { isStale: false, scanStale: false, reason: "" };
    const hhmm = sum ? formatIstHhmm(sum.generated_at_utc || sum.generated_at_ist) : "";
    const timeTxt = hhmm ? (/\bIST\b/i.test(hhmm) ? hhmm : `${hhmm} IST`) : (sum && sum.generated_at_ist ? String(sum.generated_at_ist) : "—");
    const lastOkRaw = sum && sum.last_ok ? String(sum.last_ok) : "";
    const lastOkDate = lastOkRaw ? lastOkRaw.slice(0, 10) : "";
    const lastOkHhmm = lastOkRaw ? formatIstHhmm(lastOkRaw) : "";
    const lastOkIst = lastOkRaw
      ? `${lastOkDate} ${lastOkHhmm ? (/\bIST\b/i.test(lastOkHhmm) ? lastOkHhmm : `${lastOkHhmm} IST`) : ""}`.trim()
      : "";
    const scanYmd = sum ? String(sum.daily_summary_date || (sum.generated_at_utc || "").slice(0, 10) || "") : "";
    const tradingDaysOld = scanYmd ? countTradingDaysSince(scanYmd, new Date()) : 0;
    const isStale = Boolean(stamp.isStale || stamp.scanStale || tradingDaysOld > 2);
    const failTag = scanFailed ? " · LAST RUN FAILED" : "";
    const staleTag = isStale ? ` · STALE (${tradingDaysOld} trading day${tradingDaysOld === 1 ? "" : "s"} old, weekends/holidays excluded)` : "";
    const okPart = lastOkIst && scanFailed ? ` · Last OK ${lastOkIst}` : "";
    const line = sum
      ? `Last refresh ${timeTxt}${okPart} · ${evaluated.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")} symbols evaluated · ${skipped.toLocaleString("en-IN")} skipped${failTag}${staleTag}`
      : "Data status unavailable (summary.json not loaded)";

    const rows = [
      {
        file: "summary.json",
        status: !sum ? "MISSING" : (scanFailed ? "FAILED" : (isStale ? "STALE" : "OK")),
        asOf: (sum && (sum.generated_at_ist || sum.generated_at_utc)) || "—",
        details: sum
          ? `${evaluated} scanned, ${skipped} failed/skipped${lastOkIst ? ` · last OK: ${lastOkIst}` : ""} · source: ${sum.provider || "yfinance"}`
          : "Not loaded",
      },
      {
        file: "sector/read.json",
        status: meta.read ? "OK" : "not loaded yet",
        asOf: (meta.read && meta.read.asof) || "—",
        details: meta.read ? `${meta.read.total_stocks || 0} stocks in breadth (close-basis)` : "Open Sectors or expand to load",
      },
      {
        file: "sector/rs.json",
        status: meta.rs ? "OK" : "not loaded yet",
        asOf: (meta.rs && meta.rs.asof) || "—",
        details: meta.rs ? `${Object.keys(meta.rs.stocks || {}).length} RS entries` : "Open Sectors or expand to load",
      },
      {
        file: "sector/sectors.json",
        status: meta.sectors ? "OK" : "not loaded yet",
        asOf: (meta.sectors && meta.sectors.asof) || "—",
        details: meta.sectors ? `${(meta.sectors.top_sectors || []).length} top industries` : "Open Sectors or expand to load",
      },
    ];
    if ("ipoLists" in meta) {
      rows.push({
        file: "ipo_lists.json",
        status: meta.ipoLists ? "OK" : "not loaded yet",
        asOf: (meta.ipoLists && (meta.ipoLists.snapshot_date || meta.ipoLists.asof)) || "—",
        details: meta.ipoLists ? `${meta.ipoLists.universe_evaluated || 0} young IPOs evaluated` : "Open IPO Base to load",
      });
    }
    if ("newsFilings" in meta) {
      rows.push({
        file: "news_filings.json",
        status: meta.newsFilings ? "OK" : "not loaded yet",
        asOf: (meta.newsFilings && (meta.newsFilings.updated_at_ist || meta.newsFilings.asof)) || "—",
        details: meta.newsFilings ? `NSE corporate filings (${meta.newsFilings.lookback_days || 10}d)` : "Loaded automatically",
      });
    }
    if ("events" in meta) {
      rows.push({
        file: "events.json",
        status: meta.events ? "OK" : "not loaded yet",
        asOf: (meta.events && (meta.events.updated_at_ist || meta.events.asof)) || "—",
        details: meta.events ? `${meta.events.total_events || 0} upcoming events (${meta.events.horizon_days || 30}d)` : "Loaded automatically",
      });
    }
    return { line, rows, isStale, scanFailed, lastOkIst, tradingDaysOld };
  }

  function buildSignalExplanation(ev) {
    const e = ev && typeof ev === "object" ? ev : {};
    const cw = Number.isFinite(Number(e.coil_width_pct)) ? `${Number(e.coil_width_pct).toFixed(2)}%` : "narrow";
    const bars = Number.isFinite(Number(e.coil_bars)) ? `${Number(e.coil_bars)} bars` : "multi-bar";
    const vol = Number.isFinite(Number(e.rvol_ratio))
      ? `${Number(e.rvol_ratio).toFixed(2)}x RVol`
      : (Number.isFinite(Number(e.vol_ratio)) ? `${Number(e.vol_ratio).toFixed(2)}x vol` : "");
    const dryTxt = e.coil_dry_vol ? " with dry volume inside the coil" : "";
    const bo = Number.isFinite(Number(e.breakout_level)) ? Number(e.breakout_level).toFixed(2) : "trigger";
    const stopRaw = Number.isFinite(Number(e.coil_low))
      ? Number(e.coil_low)
      : (Number.isFinite(Number(e.stop)) ? Number(e.stop) : null);
    const stopTxt = stopRaw !== null ? stopRaw.toFixed(2) : null;

    let why;
    if (e.passed_required === false && !e.is_coiling_watchlist) {
      const cTxt = Number.isFinite(Number(e.close)) ? Number(e.close).toFixed(2) : "latest close";
      why = `Not confirmed on latest bar (close ${cTxt} vs ${bo} trigger). Check the F9 failed rules below.`;
    } else if (e.is_coiling_watchlist) {
      why = `Price is coiling in a ${cw} (${bars}) range${dryTxt}, ${Number.isFinite(Number(e.dist_to_breakout_pct)) ? `${Number(e.dist_to_breakout_pct).toFixed(2)}%` : "just"} below the ${bo} trigger level.`;
    } else {
      why = `Price closed above the ${bo} trigger after a ${cw} (${bars}) contraction${dryTxt}${vol ? ` on ${vol}` : ""}.`;
    }
    const invalidate = stopTxt
      ? `A close below ${stopTxt} invalidates this setup structure. Educational only, not investment advice.`
      : "A close below the coil low invalidates this setup structure. Educational only, not investment advice.";
    return { why, invalidate };
  }

  function computeMultiTimeframeAlignment(symbol, summary) {
    const sym = String(symbol || "").trim().toUpperCase();
    const results = (summary && summary.results) || {};
    const order = ["1w", "1d", "1h", "15m"];
    const active = [];
    for (const tf of order) {
      const bucket = results[tf] || {};
      const inBk = Array.isArray(bucket.breakouts) && bucket.breakouts.some((r) => String(r.symbol || "").toUpperCase() === sym);
      const inWl = Array.isArray(bucket.watchlist) && bucket.watchlist.some((r) => String(r.symbol || "").toUpperCase() === sym);
      if (inBk || inWl) {
        active.push({ tf: tf.toUpperCase(), kind: inBk ? "Breakout" : "Coil" });
      }
    }
    return {
      activeTfs: active.map((a) => a.tf),
      details: active,
      count: active.length,
      label: active.length ? active.map((a) => `${a.tf} (${a.kind})`).join(" · ") : "None",
    };
  }

  root.TightCoilAlerts = {
    NSE_HOLIDAYS,
    EXPORT_DISCLAIMER,
    formatIstYmd,
    isNseHolidayYmd,
    countTradingDaysSince,
    formatIstHhmm,
    formatLastAlertLabel,
    universeDisplayName,
    formatUniverseCountsLine,
    resolveFaqItems,
    formatDataHealthSummary,
    buildSignalExplanation,
    computeMultiTimeframeAlignment,
    getFreshnessStamps,
    parseDeepLinkParams,
    buildDeepLinkSearch,
    migrateSectorDeskStorage,
    loadAlerts,
    saveAlerts,
    hasAlert,
    toggleAlert,
    removeAlert,
    findMatchingBreakoutHits,
    evaluateAlerts,
    showToast,
    renderWatchlistAlertsPanel,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = root.TightCoilAlerts;
  }
})(typeof window !== "undefined" ? window : globalThis);
