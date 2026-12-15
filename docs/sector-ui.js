/* Sector Desk -> TradeMatrix sector cards. Enhances the existing #top markup; no data is changed.
   Needs #top .tops (the Top 7 list) and, optionally, #strong .sb (strongest stocks per sector). */
(function () {
  function init() {
    var sec = document.getElementById('top');
    var list = sec && sec.querySelector('.tops');
    if (!list || list.getAttribute('data-sd')) return;
    list.setAttribute('data-sd', '1');

    var swing = sec.querySelector('.acts a.pill');
    var swingHref = swing ? swing.getAttribute('href') : 'swing.html';

    // strongest stocks, keyed by sector rank
    var leaders = {};
    [].forEach.call(document.querySelectorAll('#strong .sb'), function (sb) {
      var r = sb.querySelector('.rk'), t = sb.querySelector('table');
      if (r && t) leaders[r.textContent.trim()] = t;
    });

    [].forEach.call(list.children, function (li, i) {
      li.style.setProperty('--i', i);

      // shorter stat labels, as in the design
      [].forEach.call(li.querySelectorAll('.tm span'), function (s) {
        [].forEach.call(s.childNodes, function (n) {
          if (n.nodeType === 3) n.nodeValue = n.nodeValue.replace(/\s*\(tight or pullback\)/, '');
        });
      });

      // "Swing Setups ->" next to the score bar
      var ts = li.querySelector('.ts');
      if (ts) {
        var a = document.createElement('a');
        a.className = 'sd-swing'; a.href = swingHref; a.textContent = 'Swing Setups \u2192';
        ts.insertBefore(a, ts.firstChild);
      }

      // expandable "Strongest leaders (n)"
      var rank = li.querySelector('.rk'), tb = li.querySelector('.tb');
      var tbl = rank && leaders[rank.textContent.trim()];
      if (tbl && tb) {
        var n = tbl.querySelectorAll('tbody tr').length;
        var w = document.createElement('div');
        w.className = 'sd-lead';
        w.innerHTML = '<button type="button" class="sd-lead-t" aria-expanded="false"><i aria-hidden="true">+</i>' +
          '<span>Strongest leaders (' + n + ')</span></button><div class="sd-lead-p"><div class="sd-lead-in"></div></div>';
        w.querySelector('.sd-lead-in').appendChild(tbl.cloneNode(true));
        tb.appendChild(w);
      }
    });

    list.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.sd-lead-t') : null;
      if (!b) return;
      var box = b.parentNode, open = !box.classList.contains('open');
      box.classList.toggle('open', open);
      b.setAttribute('aria-expanded', open);
      b.firstChild.textContent = open ? '\u2212' : '+';
    });

    // the two copy buttons above the cards
    var acts = sec.querySelector('.acts');
    if (acts) {
      var names = acts.querySelector('[data-copy]');
      var syms = document.querySelector('#strong .pill[data-copy]');
      var ok = acts.querySelector('.cpok');
      acts.innerHTML = '';
      if (names) acts.appendChild(btn('Copy Top 7 Names', names.getAttribute('data-copy')));
      if (syms) acts.appendChild(btn('Copy Top 7 for TradingView', syms.getAttribute('data-copy')));
      if (ok) acts.appendChild(ok);
    }
  }

  function btn(label, text) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'sd-btn'; b.textContent = label;
    b.addEventListener('click', function () {
      var done = function () { b.textContent = 'Copied \u2713'; setTimeout(function () { b.textContent = label; }, 1400); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
      else { var t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } catch (x) {} document.body.removeChild(t); done(); }
    });
    return b;
  }

  function start() {
    init();
    // if your site renders or refreshes the list with JS, enhance the new list too
    var t; new MutationObserver(function () { clearTimeout(t); t = setTimeout(init, 50); })
      .observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
