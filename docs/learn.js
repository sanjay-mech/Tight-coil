(function (root) {
  "use strict";

  const READ_KEY = "tightcoil-learn-read";

  function loadReadSet() {
    try {
      const raw = JSON.parse(root.localStorage.getItem(READ_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw : []);
    } catch (e) {
      return new Set();
    }
  }

  function saveReadSet(set) {
    try {
      root.localStorage.setItem(READ_KEY, JSON.stringify(Array.from(set)));
    } catch (e) {}
  }

  function computeProgress(chapters, readSet) {
    const list = Array.isArray(chapters) ? chapters : [];
    const readCount = list.filter((c) => readSet && readSet.has(c.id)).length;
    return { readCount, total: list.length, pct: list.length ? Math.round((readCount / list.length) * 100) : 0 };
  }

  function filterChapters(chapters, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return chapters || [];
    return (chapters || []).filter((c) => {
      const secMatch = (c.sections || []).some((s) =>
        String(s.heading || "").toLowerCase().includes(q)
        || String(s.text || "").toLowerCase().includes(q)
        || (s.bullets || []).some((b) => String(b).toLowerCase().includes(q))
      );
      return String(c.title || "").toLowerCase().includes(q)
        || String(c.body || "").toLowerCase().includes(q)
        || (c.takeaways || []).some((t) => String(t).toLowerCase().includes(q))
        || secMatch;
    });
  }

  function figWrap(svgHtml, caption, wide) {
    return `<figure class="lr-fig${wide ? " wide" : ""} anim">${svgHtml}<figcaption>${caption}</figcaption></figure>`;
  }

  function renderChapterVisuals(ch) {
    const id = ch && ch.id;
    switch (id) {
      case "ch01-focus":
        return figWrap(`
          <svg viewBox="0 0 600 180" role="img" aria-label="Four-step focus funnel: liquid universe, rising trend, tight contraction, and 1R risk plan">
            <rect class="lr-box" x="16" y="34" width="122" height="92" rx="10"/>
            <rect class="lr-box" x="164" y="34" width="122" height="92" rx="10"/>
            <rect class="lr-box" x="312" y="34" width="122" height="92" rx="10"/>
            <rect class="lr-box hi" x="460" y="34" width="122" height="92" rx="10"/>
            <polyline class="lr-pr" pathLength="1" points="138,80 164,80"/>
            <polyline class="lr-pr" pathLength="1" points="286,80 312,80"/>
            <polyline class="lr-bo" pathLength="1" points="434,80 460,80"/>
            <g class="lr-cap">
              <text x="77" y="64" text-anchor="middle" class="b">1. LIQUIDITY</text>
              <text x="77" y="88" text-anchor="middle">MCap &gt; 300Cr</text>
              <text x="77" y="108" text-anchor="middle">&gt;= 1Cr / day</text>
              <text x="225" y="64" text-anchor="middle" class="b">2. TREND</text>
              <text x="225" y="88" text-anchor="middle">Above 50 &amp; 200</text>
              <text x="225" y="108" text-anchor="middle">Rising EMAs</text>
              <text x="373" y="64" text-anchor="middle" class="b">3. COIL</text>
              <text x="373" y="88" text-anchor="middle">Shrinking range</text>
              <text x="373" y="108" text-anchor="middle">Quiet DryVol</text>
              <text x="521" y="64" text-anchor="middle" class="b dark">4. 1R PLAN</text>
              <text x="521" y="88" text-anchor="middle" class="dark">Defined stop</text>
              <text x="521" y="108" text-anchor="middle" class="dark">Fixed rupee risk</text>
            </g>
          </svg>`, "Focus on four repeatable filters instead of tracking dozens of lagging indicators.", true);

      case "ch02-charts":
        return figWrap(`
          <svg viewBox="0 0 600 220" role="img" aria-label="Candlestick anatomy alongside rising 50-EMA and 200-EMA uptrend support">
            <line class="lr-wk" x1="64" y1="30" x2="64" y2="178"/>
            <rect class="lr-cu" x="48" y="66" width="32" height="72" rx="4"/>
            <line class="lr-wk" x1="146" y1="38" x2="146" y2="184"/>
            <rect class="lr-cd" x="130" y="66" width="32" height="74" rx="4"/>
            <polyline class="lr-ma2" points="230,192 350,174 470,154 575,134"/>
            <polyline class="lr-ma" points="230,168 330,136 430,114 575,78"/>
            <polyline class="lr-pr" pathLength="1" points="230,162 270,126 300,142 350,96 385,116 440,74 480,92 530,52 575,38"/>
            <g class="lr-cap sm">
              <text x="64" y="202" text-anchor="middle" class="up b">Bull candle</text>
              <text x="146" y="202" text-anchor="middle" class="dn b">Bear candle</text>
              <text x="86" y="74">Close</text><text x="86" y="138">Open</text>
              <text x="242" y="42" class="b">Higher highs &amp; higher lows</text>
              <text x="480" y="122" class="up">50-EMA</text>
              <text x="480" y="172" class="dn">200-EMA</text>
            </g>
          </svg>`, "Bullish vs bearish candle anatomy and orderly pullbacks above rising moving averages.", true);

      case "ch03-volume-rs":
        return figWrap(`
          <svg viewBox="0 0 600 220" role="img" aria-label="Quiet dry-up volume during contraction followed by high relative volume on breakout and RS 1 to 99 rank bar">
            <line class="lr-pv" x1="30" y1="62" x2="380" y2="62"/>
            <polyline class="lr-pr" pathLength="1" points="30,114 70,74 110,98 150,70 190,82 230,66 270,72 300,62"/>
            <polyline class="lr-bo" pathLength="1" points="300,62 336,34 378,22"/>
            <g class="lr-vb">
              <rect x="34" y="152" width="14" height="38"/><rect x="64" y="156" width="14" height="34"/>
              <rect x="94" y="160" width="14" height="30"/><rect x="124" y="166" width="14" height="24"/>
              <rect x="154" y="170" width="14" height="20"/><rect x="184" y="175" width="14" height="15"/>
              <rect x="214" y="178" width="14" height="12"/><rect x="244" y="180" width="14" height="10"/>
              <rect x="274" y="181" width="14" height="9"/>
            </g>
            <g class="lr-vbo">
              <rect x="304" y="126" width="14" height="64"/><rect x="334" y="142" width="14" height="48"/>
            </g>
            <line class="lr-ax" x1="24" y1="190" x2="384" y2="190"/>
            <rect class="lr-box" x="410" y="34" width="170" height="150" rx="10"/>
            <rect x="426" y="98" width="138" height="16" rx="8" fill="none" stroke="currentColor" stroke-width="1.5"/>
            <rect x="426" y="98" width="124" height="16" rx="8" class="lr-fill"/>
            <g class="lr-cap sm">
              <text x="150" y="210" text-anchor="middle">Volume dries up (DryVol)</text>
              <text x="322" y="116" class="up b">RVol 2.1x</text>
              <text x="495" y="64" text-anchor="middle" class="b">RS RATING</text>
              <text x="495" y="86" text-anchor="middle">Weighted 3M-12M</text>
              <text x="495" y="140" text-anchor="middle" class="up b">90 / 99 Leader</text>
              <text x="495" y="164" text-anchor="middle">Liquid peers only</text>
            </g>
          </svg>`, "Volume contraction during the pause paired with high Relative Strength (RS) marks institutional accumulation.", true);

      case "ch04-coils":
        return figWrap(`
          <svg viewBox="0 0 600 220" role="img" aria-label="Tight-Coil breakout: contraction ratio at or below 0.80, narrow coil box, and close above ceiling">
            <rect class="lr-zone-ok" x="260" y="66" width="150" height="34" rx="6"/>
            <line class="lr-pv" x1="160" y1="66" x2="560" y2="66"/>
            <polyline class="lr-pr" pathLength="1" points="30,174 80,126 125,84 160,68 195,128 230,78 260,96 290,72 320,90 350,74 380,86 410,66"/>
            <polyline class="lr-bo" pathLength="1" points="410,66 450,42 505,28 555,18"/>
            <circle class="lr-dot" cx="410" cy="66" r="6"/>
            <g class="lr-cap sm">
              <text x="335" y="54" text-anchor="middle" class="b">Coil ceiling (Trigger)</text>
              <text x="335" y="122" text-anchor="middle">Tight coil box (CR &lt;= 0.80)</text>
              <text x="468" y="88" class="up b">Breakout close</text>
              <text x="80" y="196">Rising EMA 21 / 50 / 200</text>
            </g>
          </svg>`, "TradeMatrix triggers only when a completed candle closes above the narrow coil ceiling.", true);

      case "ch05-entries-stops":
        return figWrap(`
          <svg viewBox="0 0 600 210" role="img" aria-label="Reference entry at coil ceiling and structural stop at coil low showing risk percent">
            <rect class="lr-risk" x="220" y="88" width="230" height="58"/>
            <line class="lr-en" x1="120" y1="88" x2="520" y2="88"/>
            <line class="lr-sl" x1="120" y1="146" x2="520" y2="146"/>
            <polyline class="lr-pr" pathLength="1" points="40,172 100,130 140,94 175,142 210,98 245,126 275,92 300,88"/>
            <polyline class="lr-bo" pathLength="1" points="300,88 345,56 405,36"/>
            <circle class="lr-dot" cx="300" cy="88" r="6"/>
            <g class="lr-cap sm">
              <text x="466" y="80" class="b">Entry (Trigger)</text>
              <text x="466" y="164" class="dn b">Stop (Coil low)</text>
              <text x="335" y="122" text-anchor="middle" class="dn">Risk% = (Entry - Stop) / Entry</text>
            </g>
          </svg>`, "Define the structural invalidation stop before entry so Risk% is known in advance.", true);

      case "ch06-sizing":
        return figWrap(`
          <svg viewBox="0 0 600 200" role="img" aria-label="1R risk unit and 1R to 5R reward ladder">
            <rect class="lr-risk" x="30" y="132" width="120" height="32" rx="6"/>
            <rect class="lr-rew" x="170" y="132" width="76" height="32" rx="6"/>
            <rect class="lr-rew" x="256" y="132" width="76" height="32" rx="6"/>
            <rect class="lr-rew" x="342" y="132" width="76" height="32" rx="6"/>
            <rect class="lr-rew" x="428" y="132" width="76" height="32" rx="6"/>
            <rect class="lr-rew" x="514" y="132" width="66" height="32" rx="6"/>
            <polyline class="lr-pr" pathLength="1" points="30,110 150,110 190,94 280,76 370,58 460,40 550,24"/>
            <g class="lr-cap sm">
              <text x="90" y="153" text-anchor="middle" class="dn b">-1R Risk</text>
              <text x="208" y="153" text-anchor="middle" class="up b">+1R</text>
              <text x="294" y="153" text-anchor="middle" class="up b">+2R</text>
              <text x="380" y="153" text-anchor="middle" class="up b">+3R</text>
              <text x="466" y="153" text-anchor="middle" class="up b">+4R</text>
              <text x="547" y="153" text-anchor="middle" class="up b">+5R</text>
              <text x="30" y="38" class="b">Shares = floor(1R Budget / (Entry - Stop))</text>
            </g>
          </svg>`, "Every trade risks the same 1R rupee amount regardless of stock price.", true);

      case "ch07-portfolio-risk":
        return figWrap(`
          <svg viewBox="0 0 600 190" role="img" aria-label="Open portfolio risk grouped by sector showing concentration warning when multiple positions share one industry">
            <rect class="lr-box" x="24" y="28" width="552" height="134" rx="12"/>
            <rect class="lr-risk" x="44" y="70" width="320" height="24" rx="6"/>
            <rect class="lr-rew" x="44" y="106" width="110" height="24" rx="6"/>
            <rect class="lr-zone-ok" x="44" y="136" width="90" height="16" rx="6"/>
            <g class="lr-cap sm">
              <text x="44" y="54" class="b">OPEN RISK BY SECTOR</text>
              <text x="376" y="87" class="dn b">Industrials: 3 trades (3.0% risk — concentrated)</text>
              <text x="168" y="123" class="up">Pharma: 1 trade (1.0% risk)</text>
              <text x="148" y="149">Consumer: 1 trade (0.8% risk)</text>
            </g>
          </svg>`, "Multiple positions in the same industry often move together on sector news.", true);

      case "ch08-exits":
        return figWrap(`
          <svg viewBox="0 0 600 200" role="img" aria-label="Asymmetric payoff: cutting losses at -1R while trailing winners to +2R and +3R">
            <line class="lr-ax" x1="30" y1="120" x2="570" y2="120"/>
            <polyline class="lr-bad" pathLength="1" points="40,120 110,162 180,120"/>
            <polyline class="lr-bo" pathLength="1" points="210,120 270,96 330,72 410,44 510,24 560,36"/>
            <circle class="lr-x" cx="110" cy="162" r="6"/>
            <circle class="lr-sell" cx="410" cy="44" r="6"/>
            <g class="lr-cap sm">
              <text x="110" y="186" text-anchor="middle" class="dn b">Loss capped at -1R</text>
              <text x="390" y="30" class="up b">Partial +2R / Trail 10-EMA</text>
              <text x="530" y="60" class="b">Exit on close</text>
            </g>
          </svg>`, "Positive expectancy requires keeping losers near -1R while letting winners reach 2R+.", true);

      case "ch09-environment":
        return figWrap(`
          <svg viewBox="0 0 600 180" role="img" aria-label="Market environment breadth regimes: weak, mixed, and supportive above 50-DMA">
            <rect class="lr-risk" x="24" y="54" width="180" height="44" rx="8"/>
            <rect class="lr-zone-ok" x="210" y="54" width="180" height="44" rx="8"/>
            <rect class="lr-rew" x="396" y="54" width="180" height="44" rx="8"/>
            <g class="lr-cap sm">
              <text x="114" y="81" text-anchor="middle" class="dn b">WEAK (&lt;35% &gt;50DMA)</text>
              <text x="300" y="81" text-anchor="middle" class="b">MIXED (35-60%)</text>
              <text x="486" y="81" text-anchor="middle" class="up b">STRONG (&gt;60%)</text>
              <text x="114" y="124" text-anchor="middle">Extra selectivity</text>
              <text x="300" y="124" text-anchor="middle">Top leaders only</text>
              <text x="486" y="124" text-anchor="middle">Breakouts follow through</text>
            </g>
          </svg>`, "Check >50-DMA breadth and net 1M highs-lows before sizing up breakouts.", true);

      case "ch10-routine":
        return figWrap(`
          <svg viewBox="0 0 600 160" role="img" aria-label="15-minute post-close routine: Market Read, Top Sectors, Tight Coils, Journal Backup">
            <rect class="lr-box" x="18" y="36" width="124" height="76" rx="10"/>
            <rect class="lr-box" x="164" y="36" width="124" height="76" rx="10"/>
            <rect class="lr-box" x="310" y="36" width="124" height="76" rx="10"/>
            <rect class="lr-box hi" x="456" y="36" width="124" height="76" rx="10"/>
            <polyline class="lr-pr" pathLength="1" points="142,74 164,74"/>
            <polyline class="lr-pr" pathLength="1" points="288,74 310,74"/>
            <polyline class="lr-bo" pathLength="1" points="434,74 456,74"/>
            <g class="lr-cap sm">
              <text x="80" y="68" text-anchor="middle" class="b">1. Market Read</text><text x="80" y="90" text-anchor="middle">3 min</text>
              <text x="226" y="68" text-anchor="middle" class="b">2. Top Sectors</text><text x="226" y="90" text-anchor="middle">4 min</text>
              <text x="372" y="68" text-anchor="middle" class="b">3. Tight Coils</text><text x="372" y="90" text-anchor="middle">5 min</text>
              <text x="518" y="68" text-anchor="middle" class="b dark">4. Journal</text><text x="518" y="90" text-anchor="middle" class="dark">3 min + Export</text>
            </g>
          </svg>`, "A structured 15-minute post-close routine replaces impulsive intraday clicking.", true);

      case "ch11-vcp":
        return [
          figWrap(`
            <svg viewBox="0 0 640 312" role="img" aria-label="VCP in four phases: strong uptrend, shrinking contractions above rising 50-day and 200-day averages, breakout above pivot, and run">
              <rect class="lr-ph" x="20" y="20" width="170" height="232"/>
              <rect class="lr-ph" x="440" y="20" width="100" height="232"/>
              <polyline class="lr-ma2" points="20,248 190,222 440,160 620,112"/>
              <polyline class="lr-ma" points="20,238 100,212 190,160 260,126 340,106 440,96 540,66 620,44"/>
              <line class="lr-pv" x1="190" y1="84" x2="620" y2="84"/>
              <polyline class="lr-pr" pathLength="1" points="20,226 60,204 100,182 140,150 175,112 192,92 215,150 240,102 262,120 280,90 300,104 318,88 334,94 350,86 380,88 410,85 440,84"/>
              <polyline class="lr-bo" pathLength="1" points="440,84 470,62 500,46 540,38 560,56 585,44 620,28"/>
              <g class="lr-cap sm">
                <text x="26" y="274">1 Strong uptrend</text><text x="200" y="274">2 Base: swings shrink</text><text x="446" y="274">3 Breakout</text><text x="548" y="274">4 Run</text>
                <text x="588" y="104">Pivot</text>
              </g>
              <g class="lr-cap sm">
                <line class="lr-pr" x1="20" y1="298" x2="44" y2="298"/><text x="50" y="303">Price</text>
                <line class="lr-ma" x1="110" y1="298" x2="134" y2="298"/><text x="140" y="303">50-day avg</text>
                <line class="lr-ma2" x1="260" y1="298" x2="284" y2="298"/><text x="290" y="303">200-day avg</text>
              </g>
            </svg>`, "The four phases of a VCP: you evaluate entry at the start of phase 3 (pivot breakout). Everything before that is preparation.", true),

          figWrap(`
            <svg viewBox="0 0 640 324" role="img" aria-label="Measuring a 3T VCP base: pullbacks of 25%, 12%, and 6% with rising lows, tight final 5 to 10 days, and drying volume">
              <line class="lr-pv" x1="270" y1="85" x2="620" y2="85"/>
              <polyline class="lr-hl" points="120,150 305,102"/>
              <polyline class="lr-pr" pathLength="1" points="20,170 40,110 60,50 90,100 120,150 150,100 175,66 200,90 225,114 248,92 270,78 288,92 305,102 320,92 335,86 350,94 368,88 386,93 404,89 422,91"/>
              <polyline class="lr-bo" pathLength="1" points="422,91 445,76 480,56 520,44 560,36"/>
              <path class="lr-br" d="M320,70 V65 H422 V70"/>
              <g class="lr-cap sm">
                <text x="96" y="174" class="dn">-25%</text><text x="200" y="146" class="dn">-12%</text><text x="282" y="124" class="dn">-6%</text>
                <text x="190" y="170" class="up">Higher lows</text><text x="200" y="22" class="b">3T = three contractions</text><text x="200" y="40">Each roughly half the last</text>
                <text x="326" y="58">Tight: last 5-10 days</text><text x="584" y="104">Pivot</text>
                <text x="24" y="316">Volume fades as swings shrink</text><text x="430" y="228" class="up b">Breakout volume</text>
              </g>
              <g class="lr-vb">
                <rect x="22" y="252" width="12" height="40"/><rect x="42" y="248" width="12" height="44"/><rect x="62" y="254" width="12" height="38"/><rect x="82" y="250" width="12" height="42"/>
                <rect x="102" y="258" width="12" height="34"/><rect x="122" y="262" width="12" height="30"/><rect x="142" y="260" width="12" height="32"/><rect x="162" y="266" width="12" height="26"/>
                <rect x="182" y="270" width="12" height="22"/><rect x="202" y="268" width="12" height="24"/><rect x="222" y="274" width="12" height="18"/><rect x="242" y="276" width="12" height="16"/>
                <rect x="262" y="278" width="12" height="14"/><rect x="282" y="280" width="12" height="12"/><rect x="302" y="282" width="12" height="10"/><rect x="322" y="282" width="12" height="10"/>
                <rect x="342" y="284" width="12" height="8"/><rect x="362" y="283" width="12" height="9"/><rect x="382" y="284" width="12" height="8"/><rect x="402" y="285" width="12" height="7"/>
              </g>
              <g class="lr-vbo">
                <rect x="432" y="240" width="12" height="52"/><rect x="451" y="252" width="12" height="40"/><rect x="470" y="258" width="12" height="34"/><rect x="489" y="264" width="12" height="28"/>
              </g>
              <line class="lr-ax" x1="16" y1="292" x2="624" y2="292"/>
            </svg>`, "How to measure a VCP base: record each pullback %, connect rising lows, and verify a quiet right edge.", true),

          figWrap(`
            <svg viewBox="0 0 640 262" role="img" aria-label="Comparison: good tight contracting VCP base vs sloppy wide random base">
              <rect class="lr-card" x="8" y="8" width="304" height="246" rx="10"/>
              <rect class="lr-card" x="328" y="8" width="304" height="246" rx="10"/>
              <polyline class="lr-pv" points="30,64 292,64"/>
              <polyline class="lr-pr" pathLength="1" points="30,64 60,176 90,76 118,152 142,92 164,134 182,102 198,124 212,108 224,116 238,110"/>
              <polyline class="lr-bo" pathLength="1" points="238,110 262,70 296,46"/>
              <polyline class="lr-bad" pathLength="1" points="350,72 380,182 410,62 445,196 475,92 510,168 540,56 575,188 614,104"/>
              <g class="lr-cap sm">
                <text x="24" y="32" class="up b">Good: swings shrink</text><text x="24" y="232">Lows rise, closes tighten</text>
                <text x="344" y="32" class="dn b">Sloppy: not a VCP</text><text x="344" y="232">Wide, random swings</text>
              </g>
            </svg>`, "Left: tightening coil absorbs supply. Right: wide, loose swings fail to dry up sellers.", true),

          figWrap(`
            <svg viewBox="0 0 640 312" role="img" aria-label="Three entry zones on a VCP: 1 early tight-area entry, 2 pivot breakout on volume, 3 retest of pivot">
              <line class="lr-pv" x1="200" y1="68" x2="610" y2="68"/>
              <polyline class="lr-pr" pathLength="1" points="20,210 60,150 100,120 125,60 150,120 175,80 200,100 225,76 250,90 275,72 300,80 325,70"/>
              <polyline class="lr-bo" pathLength="1" points="325,70 350,40 380,22 410,48 430,68 470,40 520,20 580,12"/>
              <circle class="lr-n" cx="300" cy="80" r="11"/><circle class="lr-n" cx="338" cy="54" r="11"/><circle class="lr-n" cx="430" cy="68" r="11"/>
              <g class="lr-cap sm" style="text-anchor:middle"><text x="300" y="85">1</text><text x="338" y="59">2</text><text x="430" y="73">3</text></g>
              <g class="lr-cap sm">
                <text x="24" y="230" class="b">1 Early entry:</text><text x="150" y="230">inside tightest range (smaller stop, less confirmation).</text>
                <text x="24" y="256" class="b">2 Breakout:</text><text x="150" y="256">confirmed close above pivot on rising RVol.</text>
                <text x="24" y="282" class="b">3 Retest:</text><text x="150" y="282">pullback to pivot if support holds.</text>
                <text x="560" y="88">Pivot</text>
              </g>
            </svg>`, "Three entry styles on the same structure; beginners usually start with #2 (confirmed breakout).", true),

          figWrap(`
            <svg viewBox="0 0 640 322" role="img" aria-label="Hypothetical VCP trade plan: Entry 413, Stop 392, Risk 21 per share, 238 shares for 1% risk on 5 lakh capital, 2R at 455, 3R at 476">
              <rect class="lr-risk" x="300" y="197" width="170" height="55"/>
              <rect class="lr-rew" x="300" y="88" width="170" height="109"/>
              <rect class="lr-rew" x="300" y="33" width="170" height="55" style="opacity:.07"/>
              <line class="lr-tp" x1="20" y1="33" x2="470" y2="33"/>
              <line class="lr-tp" x1="20" y1="88" x2="470" y2="88"/>
              <line class="lr-en" x1="20" y1="197" x2="470" y2="197"/>
              <line class="lr-sl" x1="20" y1="252" x2="470" y2="252"/>
              <polyline class="lr-pr" pathLength="1" points="20,245 60,225 100,232 140,215 180,222 215,208 245,214 275,203 300,199"/>
              <polyline class="lr-bo" pathLength="1" points="300,199 330,170 355,150 380,120 410,92 440,70"/>
              <circle class="lr-dot" cx="300" cy="197" r="7"/>
              <g class="lr-cap sm">
                <text x="480" y="38" class="up">3R Rs 476</text><text x="480" y="93" class="up">2R Rs 455</text>
                <text x="480" y="188" class="b">Buy stop Rs 413</text><text x="480" y="208">Pivot Rs 412</text>
                <text x="480" y="257" class="dn">Stop Rs 392</text>
                <text x="310" y="232" class="dn">Risk Rs 21 / sh</text><text x="30" y="150">Tight base</text>
                <text x="20" y="288" class="b">Hypothetical: 1% of Rs 5,00,000 = Rs 5,000 risk</text>
                <text x="20" y="308">Rs 5,000 / Rs 21 = 238 shares (before brokerage/taxes)</text>
              </g>
            </svg>`, "Hypothetical worked plan showing entry, structural stop, 1R sizing, and 2R/3R reference targets.", true),

          figWrap(`
            <svg viewBox="0 0 640 312" role="img" aria-label="Trade management: initial stop below base, partial profit day 3-5, move stop to breakeven, trail 10-day average">
              <line class="lr-sl" x1="40" y1="228" x2="190" y2="228"/>
              <line class="lr-en" x1="115" y1="200" x2="320" y2="200" style="stroke-dasharray:6 5"/>
              <polyline class="lr-ma" points="60,205 110,190 160,168 210,152 260,128 310,104 360,88 410,72 450,72 480,90 520,104"/>
              <polyline class="lr-pr" pathLength="1" points="60,200 90,185 115,170 135,176 160,150 185,140 205,150 230,120 255,108 280,114 305,90 330,78 355,86 385,60 410,52 430,62 455,75 478,102 505,126 540,150"/>
              <circle class="lr-dot" cx="60" cy="200" r="7"/><circle class="lr-sell" cx="115" cy="170" r="7"/><circle class="lr-x" cx="470" cy="92" r="7"/>
              <g class="lr-cap sm">
                <text x="40" y="248" class="dn">Initial stop</text><text x="28" y="188">Entry</text>
                <text x="40" y="136">Book 1/3 to 1/2</text><text x="40" y="154">(day 3 to 5)</text>
                <text x="190" y="218">Stop moved to breakeven</text><text x="272" y="150" class="up">Trail 10-day average</text>
                <text x="486" y="172" class="dn b">Exit</text><text x="486" y="190">on close below</text><text x="486" y="208">10-day line</text>
              </g>
            </svg>`, "Trade management lifecycle: stop only moves up, locking in gains as trend extends.", true),
        ].join("");

      case "ch12-oi":
        return [
          figWrap(`
            <svg viewBox="0 0 640 210" role="img" aria-label="How Open Interest changes: new buyer and new seller increases OI by 1, transfer keeps OI unchanged, and both closing decreases OI by 1">
              <rect class="lr-box hi" x="18" y="28" width="176" height="118" rx="10"/>
              <rect class="lr-box" x="232" y="28" width="176" height="118" rx="10"/>
              <rect class="lr-box" x="446" y="28" width="176" height="118" rx="10"/>
              <polyline class="lr-bo" pathLength="1" points="196,87 228,87"/>
              <polyline class="lr-ma" pathLength="1" points="410,87 442,87"/>
              <circle class="lr-dot lr-pulse" cx="170" cy="48" r="6"/>
              <circle class="lr-sell" cx="384" cy="48" r="6"/>
              <circle class="lr-x" cx="598" cy="48" r="6"/>
              <g class="lr-cap sm">
                <text x="32" y="54" class="b up">1. Creation</text>
                <text x="32" y="78">New Buyer +</text>
                <text x="32" y="96">New Seller</text>
                <text x="32" y="126" class="b up">Vol +1 · OI +1</text>

                <text x="246" y="54" class="b">2. Transfer</text>
                <text x="246" y="78">Existing Long -></text>
                <text x="246" y="96">New Buyer</text>
                <text x="246" y="126" class="b">Vol +1 · OI 0</text>

                <text x="460" y="54" class="b dn">3. Closing</text>
                <text x="460" y="78">Existing Long +</text>
                <text x="460" y="96">Existing Short</text>
                <text x="460" y="126" class="b dn">Vol +1 · OI -1</text>

                <text x="18" y="182" class="b">Key rule:</text>
                <text x="92" y="182">Volume counts every trade; Open Interest counts active unsettled contracts.</text>
              </g>
            </svg>`, "Contract lifecycle: only a new buyer paired with a new seller expands Open Interest.", true),

          figWrap(`
            <svg viewBox="0 0 640 280" role="img" aria-label="Four Futures Buildup Quadrants: Long Buildup, Short Buildup, Short Covering, and Long Unwinding">
              <rect class="lr-box hi" x="18" y="18" width="292" height="114" rx="10"/>
              <rect class="lr-box" x="330" y="18" width="292" height="114" rx="10"/>
              <rect class="lr-box" x="18" y="148" width="292" height="114" rx="10"/>
              <rect class="lr-box" x="330" y="148" width="292" height="114" rx="10"/>
              <!-- Q1 Long Buildup: Price up + OI up -->
              <polyline class="lr-bo" pathLength="1" points="168,112 205,98 242,76 286,52"/>
              <polyline class="lr-ma" pathLength="1" points="168,118 205,108 242,92 286,74"/>
              <!-- Q2 Short Buildup: Price down + OI up -->
              <polyline class="lr-bad" pathLength="1" points="480,52 518,74 556,94 598,114"/>
              <polyline class="lr-ma" pathLength="1" points="480,114 518,98 556,82 598,62"/>
              <!-- Q3 Short Covering: Price up + OI down -->
              <polyline class="lr-bo" pathLength="1" points="168,242 205,228 242,208 286,184"/>
              <polyline class="lr-ma2" pathLength="1" points="168,184 205,204 242,224 286,244"/>
              <!-- Q4 Long Unwinding: Price down + OI down -->
              <polyline class="lr-bad" pathLength="1" points="480,184 518,204 556,226 598,244"/>
              <polyline class="lr-ma2" pathLength="1" points="480,192 518,210 556,230 598,246"/>
              <g class="lr-cap sm">
                <text x="32" y="42" class="b up">Long Buildup</text>
                <text x="32" y="64">Price ↑ · OI ↑</text>
                <text x="32" y="88">Fresh longs</text>
                <text x="32" y="106">entering</text>

                <text x="344" y="42" class="b dn">Short Buildup</text>
                <text x="344" y="64">Price ↓ · OI ↑</text>
                <text x="344" y="88">Fresh shorts</text>
                <text x="344" y="106">entering</text>

                <text x="32" y="172" class="b">Short Covering</text>
                <text x="32" y="194">Price ↑ · OI ↓</text>
                <text x="32" y="218">Shorts exiting</text>
                <text x="32" y="236">into rally</text>

                <text x="344" y="172" class="b">Long Unwinding</text>
                <text x="344" y="194">Price ↓ · OI ↓</text>
                <text x="344" y="218">Longs exiting</text>
                <text x="344" y="236">into dip</text>
              </g>
            </svg>`, "The 4 futures buildup quadrants: solid green/red = Price, cyan/dashed = Open Interest.", true),

          figWrap(`
            <svg viewBox="0 0 640 230" role="img" aria-label="Option Chain OI Walls: Put OI support bars on left, Call OI resistance bars on right, Spot and Max Pain markers near center">
              <line class="lr-ax" x1="40" y1="176" x2="600" y2="176"/>
              <!-- Put OI bars (green) -->
              <rect class="lr-cu lr-bar-grow" x="72" y="132" width="22" height="44" rx="2"/>
              <rect class="lr-cu lr-bar-grow" x="152" y="94" width="22" height="82" rx="2"/>
              <rect class="lr-cu lr-bar-grow" x="232" y="52" width="22" height="124" rx="2"/>
              <rect class="lr-cu lr-bar-grow" x="312" y="114" width="22" height="62" rx="2"/>
              <rect class="lr-cu lr-bar-grow" x="392" y="144" width="22" height="32" rx="2"/>
              <!-- Call OI bars (red) -->
              <rect class="lr-cd lr-bar-grow" x="98" y="150" width="22" height="26" rx="2"/>
              <rect class="lr-cd lr-bar-grow" x="178" y="136" width="22" height="40" rx="2"/>
              <rect class="lr-cd lr-bar-grow" x="258" y="118" width="22" height="58" rx="2"/>
              <rect class="lr-cd lr-bar-grow" x="338" y="88" width="22" height="88" rx="2"/>
              <rect class="lr-cd lr-bar-grow" x="418" y="48" width="22" height="128" rx="2"/>
              <rect class="lr-cd lr-bar-grow" x="498" y="96" width="22" height="80" rx="2"/>
              <!-- Spot & Max Pain markers -->
              <line class="lr-ma" x1="324" y1="30" x2="324" y2="176"/>
              <line class="lr-pv" x1="350" y1="30" x2="350" y2="176"/>
              <circle class="lr-dot lr-pulse" cx="324" cy="30" r="5"/>
              <g class="lr-cap sm">
                <text x="198" y="42" class="b up">Put Wall (Support)</text>
                <text x="382" y="38" class="b dn">Call Wall (Resistance)</text>
                <text x="308" y="22" class="b">Spot</text>
                <text x="356" y="64">Max Pain</text>
                <text x="72" y="198">23800</text>
                <text x="152" y="198">23900</text>
                <text x="232" y="198">24000</text>
                <text x="312" y="198">24100</text>
                <text x="392" y="198">24200</text>
                <text x="478" y="198">24300</text>
              </g>
            </svg>`, "Option Chain OI profile: Green = Put OI (support zones), Red = Call OI (supply/resistance zones).", true),

          figWrap(`
            <svg viewBox="0 0 640 200" role="img" aria-label="Expiry Rollover shift from Near Month Futures OI to Next Month Futures OI as Days to Expiry approaches zero">
              <line class="lr-ax" x1="44" y1="150" x2="596" y2="150"/>
              <polyline class="lr-bad" pathLength="1" points="64,46 170,58 290,82 420,114 556,138"/>
              <polyline class="lr-bo" pathLength="1" points="64,136 170,124 290,98 420,66 556,42"/>
              <circle class="lr-dot lr-pulse" cx="556" cy="42" r="6"/>
              <g class="lr-cap sm">
                <text x="64" y="34" class="dn">Near-Month OI (decays toward expiry)</text>
                <text x="316" y="34" class="up b">Next-Month OI (rollover rises)</text>
                <text x="58" y="172">15 DTE</text>
                <text x="275" y="172">5 DTE</text>
                <text x="530" y="172">Expiry</text>
                <text x="176" y="190" class="b">Rollover% = Next OI / (Near + Next OI) * 100</text>
              </g>
            </svg>`, "Expiry rollover: combining Near + Next month OI prevents expiry-week drops from looking like unwinding.", true),
        ].join("");

      case "ch13-participant-flows":
        return [
          figWrap(`
            <svg viewBox="0 0 640 215" role="img" aria-label="Zero-sum futures reconciliation: sum of Long Chg across FII, DII, Client, and Pro equals sum of Short Chg">
              <rect class="lr-box hi" x="20" y="24" width="260" height="128" rx="10"/>
              <rect class="lr-box" x="360" y="24" width="260" height="128" rx="10"/>
              <line class="lr-ma" pathLength="1" x1="286" y1="78" x2="354" y2="78"/>
              <line class="lr-ma" pathLength="1" x1="286" y1="98" x2="354" y2="98"/>
              <circle class="lr-dot lr-pulse" cx="320" cy="88" r="6"/>
              <g class="lr-cap sm">
                <text x="38" y="52" class="b up">Sum of LONG CHG</text>
                <text x="38" y="76">FII + DII + Client + Pro</text>
                <text x="38" y="102">+ Added Longs</text>
                <text x="38" y="124">- Closed Longs</text>

                <text x="378" y="52" class="b dn">Sum of SHORT CHG</text>
                <text x="378" y="76">FII + DII + Client + Pro</text>
                <text x="378" y="102">+ Added Shorts</text>
                <text x="378" y="124">- Covered Shorts</text>

                <text x="160" y="182" class="b">Every futures trade has 1 buyer &amp; 1 seller → Diff must equal 0</text>
                <text x="180" y="202">If Diff ≠ 0, TradeMatrix marks the session "unreconciled".</text>
              </g>
            </svg>`, "Zero-sum reconciliation check across all four participant categories.", true),

          figWrap(`
            <svg viewBox="0 0 640 205" role="img" aria-label="Comparison of three PCR scopes: Nearest Expiry Nifty PCR, All Expiries Nifty PCR, and All-Index Participant CSV PCR">
              <line class="lr-ax" x1="48" y1="150" x2="592" y2="150"/>
              <rect class="lr-cu lr-bar-grow" x="96" y="74" width="90" height="76" rx="4"/>
              <rect class="lr-vbo lr-bar-grow" x="276" y="56" width="90" height="94" rx="4"/>
              <rect class="lr-cd lr-bar-grow" x="456" y="62" width="90" height="88" rx="4"/>
              <g class="lr-cap sm">
                <text x="114" y="64" class="b">~0.92</text>
                <text x="294" y="46" class="b">~0.99</text>
                <text x="474" y="52" class="b">All-Idx</text>
                <text x="86" y="172" class="b">Nearest Nifty</text>
                <text x="94" y="190">(OI Default)</text>
                <text x="272" y="172" class="b">All Expiries</text>
                <text x="284" y="190">(18 exps)</text>
                <text x="454" y="172" class="b">Participant</text>
                <text x="458" y="190">CSV (All Idx)</text>
              </g>
            </svg>`, "Why PCR values differ: expiry window and index scope change the Put/Call OI denominator.", true),

          figWrap(`
            <svg viewBox="0 0 640 200" role="img" aria-label="Nifty next-session reference range comparing IV-based, VIX-based, and ATM Straddle x0.85 bands around closing spot">
              <line class="lr-ax" x1="52" y1="148" x2="588" y2="148"/>
              <line class="lr-pv" x1="320" y1="24" x2="320" y2="148"/>
              <rect class="lr-box hi" x="210" y="38" width="220" height="24" rx="6"/>
              <rect class="lr-box" x="180" y="76" width="280" height="24" rx="6"/>
              <rect class="lr-box" x="160" y="114" width="320" height="24" rx="6"/>
              <circle class="lr-dot lr-pulse" cx="320" cy="24" r="5"/>
              <g class="lr-cap sm">
                <text x="296" y="16" class="b">Spot</text>
                <text x="64" y="55" class="b">IV (Black-76)</text>
                <text x="64" y="93" class="b">India VIX</text>
                <text x="64" y="131" class="b">Straddle ×0.85</text>
                <text x="150" y="174">Daily move = Spot × Vol × √(1/252)</text>
                <text x="172" y="192">Statistical reference only — not a forecast.</text>
              </g>
            </svg>`, "Three option-implied next-session reference ranges centered on Nifty closing spot.", true),
        ].join("");

      default:
        return "";
    }
  }

  function observeAnimations(rootEl) {
    if (!rootEl || typeof rootEl.querySelectorAll !== "function") return;
    const figs = rootEl.querySelectorAll(".lr-fig.anim");
    if (!figs.length) return;
    const reduced = typeof root.matchMedia === "function" && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof IntersectionObserver !== "function") {
      figs.forEach((f) => f.classList.remove("anim"));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.2 });
    figs.forEach((f) => io.observe(f));
  }

  const API = {
    loadReadSet,
    saveReadSet,
    computeProgress,
    filterChapters,
    renderChapterVisuals,
    observeAnimations,
  };

  root.TightCoilLearn = API;
  if (typeof module === "object" && module.exports) {
    module.exports = API;
  }
})(typeof window !== "undefined" ? window : globalThis);
