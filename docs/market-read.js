/* Market read + "How the read has changed". Renders both cards into <div id="market-read">.
   Data comes from window.MARKET_READ, or from a JSON file: <div id="market-read" data-src="read.json">

   {
     "read":    { "tone": "mixed", "label": "Mixed", "text": "49% of stocks sit above..." },
     "history": { "days": [ { "d": "2026-12-14", "t": "mixed", "a50": 49, "nh": -12 }, ... ] }   // oldest first
   }
   tone / t is one of: strength, healthy, mixed, soft, weak.  a50 (% above 50-day avg) and nh (net 1M highs) are optional.
   Optional: history.ranges = [{ "n": 63, "l": "3 months" }, ...]  and  history.start = 126 (default range) */
(function () {
  var TONES = { strength: 'Broad strength', healthy: 'Healthy, improving', mixed: 'Mixed', soft: 'Soft', weak: 'Broad weakness' };
  var RM = window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches;

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function safeTone(t) { return Object.prototype.hasOwnProperty.call(TONES, t) ? t : 'mixed'; }
  function safeRangeN(n) { var v = Math.floor(Number(n)); return Number.isFinite(v) && v >= 1 && v <= 250 ? v : null; }
  function fd(s) { var p = String(s || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0].slice(2) : ''; }
  function node(cls, html) { var e = document.createElement('section'); e.className = cls; e.innerHTML = html; return e; }

  function collapse(card) {
    card.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.mr-hide') : null;
      if (!b) return;
      var hid = card.classList.toggle('hid');
      b.textContent = hid ? 'Show' : 'Hide';
      b.setAttribute('aria-expanded', !hid);
    });
  }

  function mount(root, data) {
    root.classList.add('mr'); root.innerHTML = '';
    var i = 0;

    if (data.read) {
      var r = data.read, rt = safeTone(r.tone), card = node('mr-card mr-read t-' + rt,
        '<div class="mr-top"><span class="mr-pill"><i></i>' + esc(r.label || TONES[rt] || 'Mixed') + '</span>' +
        '<button type="button" class="mr-hide" aria-expanded="true">Hide</button></div>' +
        '<div class="mr-body"><div class="mr-in"><p class="mr-lede">' + esc(r.text || '') + '</p></div></div>');
      card.style.setProperty('--i', i++); collapse(card); root.appendChild(card);
    }

    var H = data.history, days = H && Array.isArray(H.days) ? H.days : null;
    if (!days || !days.length) return;
    var rawRanges = Array.isArray(H.ranges) && H.ranges.length ? H.ranges : [{ n: 63, l: '3 months' }, { n: 126, l: '6 months' }, { n: 250, l: '1 year' }];
    var ranges = rawRanges.map(function (x) { var vn = safeRangeN(x && x.n); return vn ? { n: vn, l: String(x.l || (vn + 'd')) } : null; }).filter(Boolean);
    if (!ranges.length) ranges = [{ n: 63, l: '3 months' }, { n: 126, l: '6 months' }, { n: 250, l: '1 year' }];
    var cur = ranges.filter(function (x) { return x.n === safeRangeN(H.start || 126); })[0] || ranges[Math.min(1, ranges.length - 1)];

    var hc = node('mr-card',
      '<div class="mr-top"><div class="mr-hd"><span class="mr-ic" aria-hidden="true">\u224B</span><h3 class="mr-h">How the read has changed</h3></div>' +
      '<button type="button" class="mr-hide" aria-expanded="true">Hide</button></div>' +
      '<div class="mr-body"><div class="mr-in">' +
      '<div class="mr-rng" role="group" aria-label="Time range"><span class="mr-thumb"></span>' +
      ranges.map(function (x) { return '<button type="button" data-n="' + x.n + '">' + esc(x.l) + '</button>'; }).join('') + '</div>' +
      '<div class="mr-bar" tabindex="0" role="img" aria-label="Market read for each day. Use left and right arrow keys to move through days."></div>' +
      '<div class="mr-ax"><span class="mr-d0"></span><span class="mr-day"></span><span class="mr-d1"></span></div>' +
      '<div class="mr-leg"></div><p class="mr-fine">One bar per day, oldest on the left.</p></div></div>');
    hc.style.setProperty('--i', i++); collapse(hc); root.appendChild(hc);

    var bar = hc.querySelector('.mr-bar'), dayEl = hc.querySelector('.mr-day'), leg = hc.querySelector('.mr-leg'),
        thumb = hc.querySelector('.mr-thumb'), rng = hc.querySelector('.mr-rng'), view = [], sel = -1, prev = {};

    function text(k) {
      var x = view[k]; if (!x) return '';
      var xt = safeTone(x.t), s = fd(x.d) + ': ' + TONES[xt];
      if (x.a50 != null && Number.isFinite(Number(x.a50))) s += ' \u00B7 ' + Number(x.a50) + '% above 50-day avg';
      if (x.nh != null && Number.isFinite(Number(x.nh))) s += ' \u00B7 net 1M highs ' + (Number(x.nh) > 0 ? '+' : '') + Number(x.nh);
      return s;
    }
    function select(k) {
      var els = bar.children;
      if (sel > -1 && els[sel]) els[sel].classList.remove('sel');
      sel = k < 0 ? view.length - 1 : Math.max(0, Math.min(view.length - 1, k));
      if (k >= 0) els[sel].classList.add('sel');
      dayEl.textContent = text(sel);
    }
    function moveThumb() {
      var b = rng.querySelector('[data-n="' + cur.n + '"]'); if (!b || !b.offsetWidth) return;
      thumb.style.left = b.offsetLeft + 'px'; thumb.style.width = b.offsetWidth + 'px';
    }
    function count(el, to, from) {
      if (RM || from === to) { el.textContent = to; return; }
      var t0 = performance.now();
      (function f(t) { var k = Math.min(1, (t - t0) / 600); el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(f); })(t0);
    }
    function render() {
      view = days.slice(-cur.n);
      if (!view.length) return;
      bar.innerHTML = view.map(function (x) { return '<i class="t-' + safeTone(x && x.t) + '"></i>'; }).join('');
      bar.classList.remove('run'); void bar.offsetWidth; bar.classList.add('run');
      hc.querySelector('.mr-d0').textContent = fd(view[0].d);
      hc.querySelector('.mr-d1').textContent = fd(view[view.length - 1].d) + ' (latest)';
      var c = {}; Object.keys(TONES).forEach(function (k) { c[k] = 0; }); view.forEach(function (x) { c[safeTone(x && x.t)]++; });
      leg.innerHTML = Object.keys(TONES).map(function (k) { return '<span><i class="t-' + k + '"></i>' + TONES[k] + ' <b data-k="' + k + '">0</b></span>'; }).join('');
      Object.keys(TONES).forEach(function (k) { count(leg.querySelector('[data-k="' + k + '"]'), c[k], prev[k] || 0); prev[k] = c[k]; });
      rng.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', +b.getAttribute('data-n') === cur.n); });
      sel = -1; select(-1); moveThumb();
    }

    rng.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null; if (!b) return;
      cur = ranges.filter(function (x) { return x.n === +b.getAttribute('data-n'); })[0]; render();
    });
    function at(e) { var r = bar.getBoundingClientRect(); return Math.floor((e.clientX - r.left) / r.width * view.length); }
    bar.addEventListener('pointermove', function (e) { select(at(e)); });
    bar.addEventListener('pointerdown', function (e) { select(at(e)); });
    bar.addEventListener('pointerleave', function () { select(-1); });
    bar.addEventListener('blur', function () { select(-1); });
    bar.addEventListener('keydown', function (e) {
      var k = e.key, s = sel < 0 || !bar.children[sel].classList.contains('sel') ? view.length : sel;
      if (k === 'ArrowLeft') select(s - 1); else if (k === 'ArrowRight') select(s + 1);
      else if (k === 'Home') select(0); else if (k === 'End') select(view.length - 1); else return;
      e.preventDefault();
    });
    addEventListener('resize', moveThumb);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveThumb);
    render();
  }

  function start() {
    var root = document.getElementById('market-read'); if (!root) return;
    var src = root.getAttribute('data-src');
    if (src) {
      fetch(src)
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (d) { if (d && typeof d === 'object') mount(root, d); })
        .catch(function () { root.textContent = 'Market read unavailable.'; });
    } else if (window.MARKET_READ) mount(root, window.MARKET_READ);
  }
  window.MarketRead = { mount: mount };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
