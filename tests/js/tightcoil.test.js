"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..", "..");
const formatters = require(path.join(rootDir, "docs", "formatters.js"));
const alerts = require(path.join(rootDir, "docs", "alerts.js"));
const exportsMod = require(path.join(rootDir, "docs", "exports.js"));
const sectorUtils = require(path.join(rootDir, "docs", "sector-utils.js"));
const { computeBreadthScan } = require(path.join(rootDir, "docs", "breadth-worker.js"));
const adminMod = require(path.join(rootDir, "docs", "admin.js"));

test("A4 formatters: null, undefined, NaN, empty -> em-dash, finite -> formatted", () => {
  assert.equal(formatters.fmtNum(null), "\u2014");
  assert.equal(formatters.fmtNum(undefined), "\u2014");
  assert.equal(formatters.fmtNum(NaN), "\u2014");
  assert.equal(formatters.fmtNum(""), "\u2014");
  assert.equal(formatters.fmtNum(123.456, 2), "123.46");

  assert.equal(formatters.fmtPct(null), "\u2014");
  assert.equal(formatters.fmtPct(undefined), "\u2014");
  assert.equal(formatters.fmtPct(NaN), "\u2014");
  assert.equal(formatters.fmtPct(2.5), "+2.50%");
  assert.equal(formatters.fmtPct(-1.25, 1, { plus: false }), "-1.3%");

  assert.equal(formatters.fmtScore(null), "\u2014");
  assert.equal(formatters.fmtScore(87.4, 0, "/100"), "87/100");
});

test("Symbol-to-sector/industry join and Unclassified fallback", () => {
  const sectorMap = {
    symbols: {
      INFY: { sector: "IT", industry: "IT Services" },
    },
  };
  const sectorsData = {
    top_sectors: [{ sector: "IT Services", parent_sector: "IT", rank: 2, score: 88 }],
    lookup_by_symbol: {},
  };

  const hit = sectorUtils.resolveSymbolSector("infy", sectorMap, sectorsData);
  assert.equal(hit.sector, "IT");
  assert.equal(hit.industry, "IT Services");
  assert.equal(hit.rank, 2);
  assert.equal(hit.in_top7, true);

  const missing = sectorUtils.resolveSymbolSector("UNKNOWNCO", sectorMap, sectorsData);
  assert.equal(missing.sector, "Unclassified");
  assert.equal(missing.industry, "Unclassified");
  assert.equal(missing.in_top7, false);
});

test("Leading-sectors filter matches Top 7 industries only", () => {
  const sectorMap = {
    symbols: {
      A: { sector: "Industrials", industry: "Defence" },
      B: { sector: "Materials", industry: "Cement" },
    },
  };
  const sectorsData = {
    top_sectors: [{ sector: "Defence", parent_sector: "Industrials", rank: 1, score: 92 }],
  };
  assert.equal(sectorUtils.isRowInLeadingTop7({ symbol: "A" }, sectorMap, sectorsData), true);
  assert.equal(sectorUtils.isRowInLeadingTop7({ symbol: "B" }, sectorMap, sectorsData), false);
  assert.equal(sectorUtils.isRowInLeadingTop7({ symbol: "MISSING" }, sectorMap, sectorsData), false);
});

test("Deep-link parsing and building (?view, ?tf, ?univ, ?lead, ?sector, ?industry, ?bx_*)", () => {
  const parsed = alerts.parseDeepLinkParams(
    "?view=sectors&tf=1h&univ=F%26O&lead=1&sector=IT&industry=Software&sym=tcs"
  );
  assert.equal(parsed.view, "sectors");
  assert.equal(parsed.tf, "1h");
  assert.equal(parsed.univ, "F&O");
  assert.equal(parsed.lead, true);
  assert.equal(parsed.sector, "IT");
  assert.equal(parsed.industry, "Software");
  assert.equal(parsed.sym, "TCS");

  // Unknown values are ignored safely
  const unknown = alerts.parseDeepLinkParams("?view=bogus&tf=99m&univ=CRYPTO");
  assert.equal(unknown.view, undefined);
  assert.equal(unknown.tf, undefined);
  assert.equal(unknown.univ, undefined);

  const built = alerts.buildDeepLinkSearch({
    activeView: parsed.view,
    tf: parsed.tf,
    univ: parsed.univ,
    leadingOnly: parsed.lead,
    sectorFilter: parsed.sector,
    industryFilter: parsed.industry,
    selectedSymbol: parsed.sym,
  });
  assert.ok(built.includes("view=sectors"));
  assert.ok(built.includes("tf=1h"));
  assert.ok(built.includes("lead=1"));
  assert.ok(built.includes("sym=TCS"));

  const bx = sectorUtils.parseBxParams(
    "?bx_ind=Defence&bx_gain=25&bx_days=60",
    new Set(["Defence", "IT"]),
    [10, 20, 25, 50],
    [20, 60, 125]
  );
  assert.deepEqual(bx, { industry: "Defence", gain: 25, days: 60 });

  const bxBad = sectorUtils.parseBxParams(
    "?bx_ind=Fake&bx_gain=999&bx_days=7",
    new Set(["Defence"]),
    [10, 25],
    [20, 60]
  );
  assert.deepEqual(bxBad, {});
});

test("Watchlist migration merges legacy Sector Desk stars and holdings with backup", () => {
  const store = {
    "tightcoil-starred": JSON.stringify(["TCS"]),
    "sd-stars": JSON.stringify(["infy", "TCS"]),
    "sd-hold": JSON.stringify([{ symbol: "bel", qty: 10, avg: 250 }]),
  };
  const mockStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const res = alerts.migrateSectorDeskStorage(mockStorage);
  assert.equal(res.migrated, true);
  assert.deepEqual(JSON.parse(store["tightcoil-starred"]), ["TCS", "INFY", "BEL"]);
  assert.equal(JSON.parse(store["tightcoil-holdings"])[0].symbol, "BEL");
  assert.ok(store["tightcoil-backup-sd-stars"]);
  assert.ok(store["tightcoil-backup-sd-hold"]);

  // Second run is idempotent
  const res2 = alerts.migrateSectorDeskStorage(mockStorage);
  assert.equal(res2.migrated, false);
});

test("Data-age stamp logic skips weekends/holidays and flags stale scans", () => {
  // 2026-12-25 is an NSE holiday in NSE_HOLIDAYS
  assert.equal(alerts.isNseHolidayYmd("2026-12-25"), true);
  // Fri 2026-12-11 -> Mon 2026-12-14 is 1 trading day (Sat/Sun skipped)
  const monUtc = new Date(Date.UTC(2026, 11, 14, 10, 0, 0));
  assert.equal(alerts.countTradingDaysSince("2026-12-11", monUtc), 1);

  const nowMs = Date.UTC(2026, 11, 14, 6, 0, 0);
  const summary = {
    generated_at_ist: "11:00 IST",
    generated_at_utc: new Date(nowMs - 40 * 60000).toISOString(),
  };
  const stamps = alerts.getFreshnessStamps(summary, { sectors: { asof: "2026-12-11" } }, { marketOpen: true }, nowMs);
  assert.equal(stamps.scanStale, true);
  assert.equal(stamps.scanCls, "pill-stale-warn");
  assert.equal(stamps.sectorsStale, false);

  const failedStamps = alerts.getFreshnessStamps(
    { ...summary, scan_status: "failed", last_ok: "2026-12-14T05:00:00Z" },
    null,
    { marketOpen: false },
    nowMs
  );
  assert.equal(failedStamps.scanCls, "pill-stale-danger");
  assert.ok(failedStamps.scanText.startsWith("STALE since"));
});

test("Export helpers: TradingView text has no disclaimer, CSV includes disclaimer & escaping", () => {
  assert.equal(
    exportsMod.sanitizeFilename("Tight-Coil Leaders! 2026/12/12", "csv"),
    "tight-coil-leaders-2026-12-12.csv"
  );

  const tvTxt = exportsMod.buildTradingViewTxt([{ industry: "Defence", symbols: ["bel", "hal"] }]);
  assert.ok(tvTxt.includes("### Defence\nNSE:BEL\nNSE:HAL"));
  assert.equal(tvTxt.includes(exportsMod.getDisclaimer()), false);

  const csv = exportsMod.buildCsvContent(
    ["symbol", "note"],
    [{ symbol: "BEL", note: 'hello, "world"' }]
  );
  assert.ok(csv.includes('"hello, ""world"""'));
  assert.ok(csv.trimEnd().endsWith(`# ${exportsMod.getDisclaimer()}`));
});

test("Equal-weight return and 3-month-high calculations", () => {
  assert.equal(sectorUtils.computeEqualWeightReturn([10, 20, null, -6]), 8);
  assert.equal(sectorUtils.computeEqualWeightReturn([]), null);

  assert.equal(sectorUtils.isAt3mHigh([100, 110, 120, 120], 63), true);
  assert.equal(sectorUtils.isAt3mHigh([100, 150, 120, 110], 63), false);
});

test("Breadth Explorer filter computes gainers, excludes short IPOs, and ranks industries", () => {
  const symbols = ["A1", "A2", "A3", "B1", "SHORTIPO"];
  const closes = [
    [10000, 11000, 13000], // +30% over 2d
    [10000, 10500, 12500], // +25% over 2d
    [10000, 10100, 10200], // +2% over 2d
    [10000, 10200, 10500], // +5% over 2d
    [null, 10000, 13000],  // only 2 valid bars -> excluded for days=2 (needs lastIdx >= 2)
  ];
  const symMeta = {
    A1: { sector: "Industrials", industry: "Defence" },
    A2: { sector: "Industrials", industry: "Defence" },
    A3: { sector: "Industrials", industry: "Defence" },
    B1: { sector: "Materials", industry: "Cement" },
    SHORTIPO: { sector: "Industrials", industry: "Defence" },
  };
  const res = computeBreadthScan({
    id: 1,
    symbols,
    closes,
    symMeta,
    rsStocks: {},
    minGain: 20,
    days: 2,
    industry: "ALL",
  });
  assert.equal(res.evaluatedAll, 4);
  assert.equal(res.excludedAll, 1);
  assert.deepEqual(res.matches.map((m) => m.symbol), ["A1", "A2"]);
  assert.equal(res.ranking.length, 1); // Defence has 3 evaluated stocks; Cement has 1 (<3)
  assert.equal(res.ranking[0].name, "Defence");
  assert.equal(res.ranking[0].pct, 66.7);
});

const snapshotPoller = require(path.join(rootDir, "docs", "snapshot-poller.js"));

test("Snapshot poller: PUBLIC_DELAYED_ENABLED OFF equals current static behavior (no-op)", async () => {
  let fetchCalled = false;
  const poller = snapshotPoller.createSnapshotPoller({
    config: { PUBLIC_DELAYED_ENABLED: false, snapshot_base_url: "https://example.r2.dev/public" },
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("should not fetch when disabled");
    },
  });
  assert.equal(poller.isEnabled(), false);
  const r = await poller.pollOnce();
  assert.deepEqual(r, { skipped: true, reason: "disabled" });
  assert.equal(poller.start(), false);
  assert.equal(fetchCalled, false);
});

test("Snapshot poller: ETag / If-None-Match 304, row-level diffing, and stale fallback", async () => {
  const initialSummary = {
    scan_status: "ok",
    data_as_of_utc: "2026-12-14T04:30:00Z",
    results: {
      "1d": {
        breakouts: [{ symbol: "RELIANCE", timestamp: "2026-12-14 10:00", close: 1300 }],
        watchlist: [{ symbol: "TCS", timestamp: "2026-12-14 10:00", close: 4100 }],
        near_misses: [],
      },
    },
  };

  let callNum = 0;
  const seenHeaders = [];
  const updates = [];
  const errors = [];
  let fakeNowMs = Date.parse("2026-12-14T04:40:00Z");

  const poller = snapshotPoller.createSnapshotPoller({
    config: {
      PUBLIC_DELAYED_ENABLED: true,
      snapshot_base_url: "https://example.r2.dev/public",
      stale_after_seconds: 2700,
    },
    initialSummary,
    nowFn: () => fakeNowMs,
    fetchImpl: async (_url, opts) => {
      callNum += 1;
      seenHeaders.push(opts.headers || {});
      if (callNum === 1) {
        return {
          ok: true,
          status: 200,
          headers: { get: (h) => (h.toLowerCase() === "etag" ? '"v1"' : null) },
          json: async () => ({
            scan_status: "ok",
            data_as_of_utc: "2026-12-14T04:34:00Z",
            results: {
              "1d": {
                breakouts: [{ symbol: "RELIANCE", timestamp: "2026-12-14 10:00", close: 1305 }],
                watchlist: [{ symbol: "TCS", timestamp: "2026-12-14 10:00", close: 4100 }],
                near_misses: [],
              },
            },
          }),
        };
      }
      if (callNum === 2) {
        return { ok: false, status: 304, headers: { get: () => '"v1"' } };
      }
      throw new Error("network down");
    },
    onUpdate: (merged, meta) => updates.push({ merged, meta }),
    onError: (err, meta) => errors.push({ err, meta }),
  });

  // Poll 1: 200 OK -> only RELIANCE changed (changedCount === 1), status DELAYED (never LIVE)
  const r1 = await poller.pollOnce();
  assert.equal(r1.status, 200);
  assert.equal(r1.changedCount, 1);
  assert.equal(r1.etag, '"v1"');
  assert.equal(r1.snapshotStatus, "DELAYED");
  assert.deepEqual(updates[0].meta.changedSymbols, ["RELIANCE"]);

  // Poll 2: sends If-None-Match: "v1" and receives 304 -> no update emitted
  const r2 = await poller.pollOnce();
  assert.equal(seenHeaders[1]["If-None-Match"], '"v1"');
  assert.equal(r2.status, 304);
  assert.equal(r2.changed, false);
  assert.equal(updates.length, 1);

  // Poll 3: failure after stale_after_seconds -> keeps lastGood and marks STALE
  fakeNowMs = Date.parse("2026-12-14T06:00:00Z");
  const r3 = await poller.pollOnce();
  assert.equal(r3.fallbackKept, true);
  assert.equal(r3.snapshotStatus, "STALE");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].meta.snapshotStatus, "STALE");
  assert.equal(poller.getLastGood().results["1d"].breakouts[0].close, 1305);
});

const fs = require("node:fs");
const statusBadge = require(path.join(rootDir, "docs", "status-badge.js"));

test("Status badge formats only allowed states and never emits LIVE for public data", () => {
  assert.equal(
    statusBadge.formatStatusLabel({ state: "DELAYED", delayMinutes: 6, asOf: "10:15 IST" }),
    "DELAYED (about 6 min) as of 10:15 IST"
  );
  assert.equal(
    statusBadge.formatStatusLabel({ state: "STATIC", asOf: "2026-12-11 19:56 IST" }),
    "STATIC as of 2026-12-11 19:56 IST"
  );
  assert.equal(
    statusBadge.formatStatusLabel({ state: "STALE", asOf: "2026-12-11 19:56 IST" }),
    "STALE since 2026-12-11 19:56 IST"
  );
  assert.equal(statusBadge.formatStatusLabel({ state: "HISTORICAL" }), "HISTORICAL");
  assert.equal(
    statusBadge.formatStatusLabel({ state: "REAL-TIME (ADMIN)", isAdmin: false }),
    "STATIC"
  );
  assert.equal(
    statusBadge.formatStatusLabel({ state: "REAL-TIME (ADMIN)", isAdmin: true }),
    "REAL-TIME (ADMIN)"
  );
});

test("Public pages and data labels never contain LIVE or pill-live or live-chip", () => {
  const publicFiles = [
    path.join(rootDir, "docs", "index.html"),
    path.join(rootDir, "docs", "data", "promotions.json"),
    path.join(rootDir, "docs", "status-badge.js"),
    path.join(rootDir, "docs", "snapshot-poller.js"),
    path.join(rootDir, "docs", "alerts.js"),
    path.join(rootDir, "docs", "app.js"),
    path.join(rootDir, "docs", "sector.js"),
  ];
  for (const fp of publicFiles) {
    const content = fs.readFileSync(fp, "utf8");
    const badLive = content.match(/\bLIVE\b/g);
    assert.equal(badLive, null, `Found forbidden LIVE label in ${path.basename(fp)}: ${badLive}`);
    assert.equal(content.includes("live-chip"), false, `Found .live-chip in ${path.basename(fp)}`);
    assert.equal(content.includes("pill-live"), false, `Found .pill-live in ${path.basename(fp)}`);
  }
});

test("Slow scan shows muted SLOW SCAN pill while stale uses IST (never raw ISO/UTC)", () => {
  const nowMs = Date.parse("2026-12-14T09:30:00Z"); // 15:00 IST
  const slowSummary = {
    scan_status: "slow",
    generated_at_ist: "2026-12-14 14:50 IST",
    generated_at_utc: "2026-12-14T09:20:00Z", // 10m ago (fresh)
    stage_timings: { total_s: 840 }, // 14m
  };
  const slowStamps = alerts.getFreshnessStamps(slowSummary, null, { marketOpen: true }, nowMs);
  assert.equal(slowStamps.scanStale, false);
  assert.equal(slowStamps.isSlow, true);
  assert.equal(slowStamps.scanCls, "pill-muted");
  assert.equal(slowStamps.scanText, "SLOW SCAN");
  assert.equal(slowStamps.scanTip, "Last scan took 14m. Data is current as of 14:50 IST.");

  // Stale during NSE hours formats in IST (e.g., 08:35 UTC -> 14:05 IST), never raw UTC/ISO
  const staleSummary = {
    scan_status: "ok",
    generated_at_ist: "2026-12-14 14:05 IST",
    generated_at_utc: "2026-12-14T08:35:00Z",
    last_ok: "2026-12-14T08:35:00Z",
  };
  const staleStamps = alerts.getFreshnessStamps(staleSummary, null, { marketOpen: true }, nowMs);
  assert.equal(staleStamps.scanStale, true);
  assert.equal(staleStamps.scanText, "STALE since 14:05 IST");
  assert.equal(staleStamps.scanText.includes("T08:35"), false);
  assert.equal(staleStamps.scanText.includes("Z"), false);
});

test("Telegram Last alert label includes day for earlier alerts and hides when empty", () => {
  const nowMonMs = Date.parse("2026-12-14T10:00:00Z"); // 2026-12-14 15:30 IST (Mon)
  assert.equal(alerts.formatLastAlertLabel(null, nowMonMs), "");
  assert.equal(
    alerts.formatLastAlertLabel({ timestamp: "2026-12-14 15:15:00+0530" }, nowMonMs),
    "Last alert 15:15 IST"
  );
  assert.equal(
    alerts.formatLastAlertLabel({ timestamp: "2026-12-11 15:15:00+0530" }, nowMonMs),
    "Last alert Fri 15:15 IST"
  );
  assert.equal(
    alerts.formatLastAlertLabel({ timestamp: "2026-12-11 00:00:00+0530" }, nowMonMs),
    "Last alert Fri 15:30 IST"
  );
});

test("Universe-aware counts line shows full scanned/skipped for All and universe count for F&O / YoungIPO", () => {
  const sum = {
    universe_counts: { "F&O": 218, YoungIPO: 395, TotalUnique: 2615 },
    evaluated_count: 2593,
    skipped_count: 22,
  };
  assert.equal(
    alerts.formatUniverseCountsLine(sum, "ALL"),
    "Liquid >300Cr: 2,615 stocks \u00b7 2,593 scanned \u00b7 22 skipped"
  );
  assert.equal(alerts.formatUniverseCountsLine(sum, "F&O"), "NSE F&O: 218 stocks");
  assert.equal(alerts.formatUniverseCountsLine(sum, "YoungIPO"), "Young IPOs: 395 stocks");
  assert.equal(alerts.universeDisplayName("F&O"), "NSE F&O");
  assert.equal(alerts.universeDisplayName("YoungIPO"), "Young IPOs");
});

test("FAQ accuracy: live universe_counts, Target formula from latest close, no public Telegram FAQ", () => {
  const faqRaw = JSON.parse(fs.readFileSync(path.join(rootDir, "docs", "data", "faq.json"), "utf8"));
  assert.equal(faqRaw.items.some((i) => i.id === "how-to-get-alerts"), false);

  const targetItem = faqRaw.items.find((i) => i.id === "entry-stop-target-rs");
  assert.ok(targetItem.answer.includes("close + 2 x (close - stop)"));
  assert.ok(targetItem.answer.includes("measured from the latest close"));

  const resolved = alerts.resolveFaqItems(faqRaw, {
    universe_counts: { "F&O": 218, YoungIPO: 395, TotalUnique: 2615 },
  });
  const whichStocks = resolved.find((i) => i.id === "which-stocks");
  assert.ok(whichStocks.answer.includes("2,615"));
  assert.ok(whichStocks.answer.includes("218"));
  assert.ok(whichStocks.answer.includes("395"));
  assert.ok(whichStocks.answer.includes("30-day average daily turnover"));
});

test("Telegram bot status formatting handles missing, OK today, failed with date, and stale >24h", () => {
  const missing = adminMod.formatTelegramStatusView(null, Date.parse("2026-12-14T10:00:00Z"));
  assert.equal(missing.available, false);
  assert.equal(missing.unavailableText, "Status unavailable");

  const nowToday = Date.parse("2026-12-14T16:00:00+05:30");
  const okToday = adminMod.formatTelegramStatusView({
    public_channel_configured: true,
    private_chat_configured: false,
    last_send_at: "2026-12-14T15:15:00+05:30",
    last_send_kind: "breakout",
    last_send_ok: true,
    last_error_code: null,
    sent_today: 3,
    failed_today: 0,
    generated_at: "2026-12-14T15:30:00+05:30",
  }, nowToday);
  assert.equal(okToday.available, true);
  assert.equal(okToday.publicConfigured, true);
  assert.equal(okToday.privateConfigured, false);
  assert.equal(okToday.lastSendTone, "ok");
  assert.equal(okToday.lastSendText, "OK \u00b7 breakout \u00b7 15:15 IST");
  assert.equal(okToday.countsText, "Sent today 3 \u00b7 Failed today 0");
  assert.equal(okToday.isStale, false);

  const failedOld = adminMod.formatTelegramStatusView({
    public_channel_configured: true,
    private_chat_configured: true,
    last_send_at: "2026-12-11T09:15:00+05:30",
    last_send_kind: "test",
    last_send_ok: false,
    last_error_code: "401",
    sent_today: 0,
    failed_today: 2,
    generated_at: "2026-12-12T09:00:00+05:30",
  }, nowToday);
  assert.equal(failedOld.lastSendTone, "fail");
  assert.equal(failedOld.lastSendText, "Failed \u00b7 code 401 \u00b7 11 Dec 09:15 IST");
  assert.equal(failedOld.countsText, "Sent today 0 \u00b7 Failed today 2");
  assert.equal(failedOld.isStale, true);
});

test("Task A: formatBreadthBasisTag distinguishes close vs intraday and FINAL/DELAYED/STALE", () => {
  const statusBadge = require(path.join(rootDir, "docs", "status-badge.js"));
  assert.equal(
    statusBadge.formatBreadthBasisTag({ asOf: "2026-12-11", basis: "close" }),
    "Close-basis \u00b7 FINAL as of 2026-12-11"
  );
  assert.equal(
    statusBadge.formatBreadthBasisTag({ asOf: "14:15 IST", basis: "intraday" }),
    "Intraday-basis \u00b7 DELAYED as of 14:15 IST"
  );
  assert.equal(
    statusBadge.formatBreadthBasisTag({ asOf: "2026-12-11", basis: "close", isStale: true }),
    "Close-basis \u00b7 STALE since 2026-12-11"
  );
});

test("Task J: SEO canonical, og:image, sitemap.xml, and robots.txt exclude admin page", () => {
  const html = fs.readFileSync(path.join(rootDir, "docs", "index.html"), "utf8");
  assert.ok(html.includes('<link rel="canonical" href="https://trade-matrix.pages.dev/" />'));
  assert.ok(html.includes('property="og:image" content="https://trade-matrix.pages.dev/og-card.png"'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(fs.existsSync(path.join(rootDir, "docs", "og-card.png")));

  const robots = fs.readFileSync(path.join(rootDir, "docs", "robots.txt"), "utf8");
  assert.ok(robots.includes("Disallow: /hashvika.html"));
  assert.ok(robots.includes("Sitemap: https://trade-matrix.pages.dev/sitemap.xml"));

  const sitemap = fs.readFileSync(path.join(rootDir, "docs", "sitemap.xml"), "utf8");
  assert.ok(sitemap.includes("https://trade-matrix.pages.dev/"));
  assert.equal(sitemap.includes("hashvika"), false);
});

test("Task I & V: formatDataHealthSummary builds health line and file status rows", () => {
  const sum = {
    generated_at_utc: new Date().toISOString(),
    generated_at_ist: "2026-12-15 11:30 IST",
    evaluated_count: 1790,
    skipped_count: 10,
    universe_counts: { TotalUnique: 1800 },
    provider: "yfinance",
  };
  const info = alerts.formatDataHealthSummary(sum, {
    read: { asof: "2026-12-14", total_stocks: 1815 },
    rs: null,
    sectors: null,
  });
  assert.ok(info.line.includes("1,790 of 1,800 symbols evaluated"));
  assert.ok(info.line.includes("10 skipped"));
  assert.equal(info.rows.length, 4);
  assert.equal(info.rows[0].status, "OK");
  assert.equal(info.rows[1].status, "OK");
  assert.equal(info.rows[2].status, "not loaded yet");
});

test("Task C: filterNearHighStocks computes close-basis 52W distance, new highs, and industry filter", () => {
  const explorer = require(path.join(rootDir, "docs", "breadth-explorer.js"));
  const closesAtHigh = Array.from({ length: 130 }, (_, i) => 100 + i);
  const closesWithin3 = Array.from({ length: 130 }, (_, i) => (i === 129 ? 196 : 100 + i * 0.8)); // max ~202.4
  const closesFar = Array.from({ length: 130 }, (_, i) => (i === 129 ? 120 : 100 + i));
  const closesData = {
    symbols: ["HI52", "NEAR3", "FAR"],
    closes: [closesAtHigh, closesWithin3, closesFar],
  };
  const sectorMap = {
    symbols: {
      HI52: { sector: "IT", industry: "IT Services" },
      NEAR3: { sector: "Finance", industry: "Banks" },
      FAR: { sector: "IT", industry: "IT Services" },
    },
  };

  const resWithin = explorer.filterNearHighStocks(closesData, sectorMap, {}, { nearKind: "within", nearPct: 5 });
  assert.deepEqual(resWithin.matches.map((m) => m.symbol), ["HI52", "NEAR3"]);

  const resNew52 = explorer.filterNearHighStocks(closesData, sectorMap, {}, { nearKind: "h52" });
  assert.deepEqual(resNew52.matches.map((m) => m.symbol), ["HI52"]);

  const resInd = explorer.filterNearHighStocks(closesData, sectorMap, {}, { nearKind: "within", nearPct: 5, industry: "Banks" });
  assert.deepEqual(resInd.matches.map((m) => m.symbol), ["NEAR3"]);
});

test("Tasks P & Q: computeOpenPortfolioRisk groups by sector/industry and validates v2 backup schema", () => {
  const journal = require(path.join(rootDir, "docs", "sector", "journal.js"));
  const risk = journal.computeOpenPortfolioRisk(
    [
      { symbol: "INFY", side: "Long", entry: 1500, stop: 1450, qty: 20, status: "Open" },
      { symbol: "TCS", side: "Long", entry: 4000, stop: 3900, qty: 10, status: "Open" },
      { symbol: "DONE", side: "Long", entry: 100, stop: 90, qty: 10, status: "Closed" },
    ],
    100000,
    {
      symbols: {
        INFY: { sector: "IT", industry: "IT Services" },
        TCS: { sector: "IT", industry: "IT Services" },
      },
    }
  );
  assert.equal(risk.openCount, 2);
  assert.equal(risk.totalRiskRs, 2000);
  assert.equal(risk.totalRiskPct, 2);
  assert.equal(risk.warnings.length, 1);

  const backup = journal.buildBackupPayload({ trades: [{ symbol: "INFY" }], starred: ["TCS"], holdings: [], settings: {} });
  assert.equal(backup.schema_version, 2);
  const validated = journal.validateBackupPayload(backup);
  assert.equal(validated.trades.length, 1);
  assert.deepEqual(validated.starred, ["TCS"]);
  assert.throws(() => journal.validateBackupPayload({ foo: "bar" }));
});

test("Tasks N & O: buildSignalExplanation and computeMultiTimeframeAlignment use scanner values", () => {
  const exp = alerts.buildSignalExplanation({
    coil_width_pct: 3.1,
    coil_bars: 11,
    coil_dry_vol: true,
    rvol_ratio: 2.1,
    breakout_level: 401.0,
    coil_low: 378.45,
    is_coiling_watchlist: false,
  });
  assert.ok(exp.why.includes("401.00"));
  assert.ok(exp.why.includes("3.10%"));
  assert.ok(exp.invalidate.includes("378.45"));
  assert.ok(exp.invalidate.includes("Educational only"));

  const mtf = alerts.computeMultiTimeframeAlignment("INFY", {
    results: {
      "1w": { breakouts: [{ symbol: "INFY" }], watchlist: [] },
      "1d": { breakouts: [], watchlist: [{ symbol: "INFY" }] },
      "1h": { breakouts: [], watchlist: [] },
      "15m": { breakouts: [], watchlist: [] },
    },
  });
  assert.equal(mtf.count, 2);
  assert.deepEqual(mtf.activeTfs, ["1W", "1D"]);
  assert.equal(mtf.label, "1W (Breakout) · 1D (Coil)");
});

test("Task AD: calcPositionHtml computes 1R-5R ladder and break-even price", () => {
  const tools = require(path.join(rootDir, "docs", "sector", "tools.js"));
  const res = tools.calcPositionHtml({
    capital: 100000,
    riskPct: 1,
    maxPosPct: 50,
    entry: 500,
    stop: 480,
    rMult: 2,
    brokerage: 40,
  });
  assert.equal(res.perShare, 20);
  assert.equal(res.qty, 48); // floor((1000 - 40) / 20)
  assert.ok(res.ladder.includes("4R"));
  assert.ok(res.ladder.includes("5R"));
  assert.ok(Math.abs(res.breakEven - (500 + 40 / 48)) < 1e-6);
});

test("Task AB: Learning Library chapters schema, progress tracking, and search", () => {
  const learn = require(path.join(rootDir, "docs", "learn.js"));
  const data = JSON.parse(fs.readFileSync(path.join(rootDir, "docs", "data", "learn", "chapters.json"), "utf8"));
  assert.equal(data.chapters.length, 13);
  assert.ok(data.disclaimer.toLowerCase().includes("educational only"));

  const prog = learn.computeProgress(data.chapters, new Set(["ch01-focus", "ch04-coils"]));
  assert.equal(prog.readCount, 2);
  assert.equal(prog.total, 13);
  assert.equal(prog.pct, 15);

  const hits = learn.filterChapters(data.chapters, "contraction ratio");
  assert.ok(hits.some((c) => c.id === "ch04-coils"));
  const vcpHits = learn.filterChapters(data.chapters, "VCP");
  assert.equal(vcpHits.length, 1);
  assert.equal(vcpHits[0].id, "ch11-vcp");
  const oiHits = learn.filterChapters(data.chapters, "Open Interest");
  assert.ok(oiHits.some((c) => c.id === "ch12-oi"));
  const oiVis = learn.renderChapterVisuals({ id: "ch12-oi" });
  assert.equal((oiVis.match(/<svg/g) || []).length, 4);
  const pfHits = learn.filterChapters(data.chapters, "TPBI");
  assert.ok(pfHits.some((c) => c.id === "ch13-participant-flows"));
  const pfVis = learn.renderChapterVisuals({ id: "ch13-participant-flows" });
  assert.equal((pfVis.match(/<svg/g) || []).length, 3);
});

test("Task AD (item 2): calcDeliveryCharges computes verified NSE equity delivery charges and all-in break-even", () => {
  const tools = require(path.join(rootDir, "docs", "sector", "tools.js"));
  const cfg = JSON.parse(fs.readFileSync(path.join(rootDir, "docs", "data", "charges_config.json"), "utf8"));
  const ch = tools.calcDeliveryCharges(100000, 100000, 40, cfg);
  assert.equal(ch.stt, 200);
  assert.equal(ch.stamp, 15);
  assert.ok(Math.abs(ch.exchange - 5.94) < 0.01);
  assert.ok(Math.abs(ch.sebi - 0.2) < 0.01);
  assert.ok(ch.totalCharges > 260 && ch.totalCharges < 275);
});

test("Slice 3: PUBLIC_OI_ENABLED is configured in docs/config.js", () => {
  const cfgSrc = fs.readFileSync(path.join(rootDir, "docs", "config.js"), "utf8");
  assert.match(cfgSrc, /PUBLIC_OI_ENABLED\s*:\s*true/);
  assert.match(cfgSrc, /PUBLIC_OI_CSV_ENABLED\s*:\s*false/);
});
