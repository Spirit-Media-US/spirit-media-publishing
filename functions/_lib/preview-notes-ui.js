// Preview Comment button — the browser script, served by /api/preview-notes?asset=js on preview hosts only
// (pmbuilder 2026-12-31; gate in ./preview-notes.js).
// BUILD-CHECK: tool-inventory.py "comment preview pin annotate" (2026-12-31): no page-comment script exists.
// NEAREST: none (projects/fhb-youtube/pin_comments.py pins YouTube comments, unrelated).
// NOT-REUSED-BECAUSE: nothing on Bethel lets a reader leave a note on a web page; this is the browser half of
//   functions/api/preview-notes.js.
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
// It holds no secret, and only a browser that opened the private link is ever sent it (cookie, ./preview-notes.js); the
// API answers 404 to everyone else. Plain JS in a string so it never enters the Astro build
// (production dist stays free of it).
export const PREVIEW_NOTES_UI = String.raw`(function () {
  if (window.__smpPN) return; window.__smpPN = 1;
  if (window.top !== window) return; // a page shown inside another page: one button is enough
  var API = '/api/preview-notes';
  var PATH = location.pathname, notes = [], mode = false, Z = 2147483000;
  var css = '.smp-pn,.smp-pn *{box-sizing:border-box;font:15px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;letter-spacing:0;text-transform:none}' +
    '.smp-pn-btn{position:fixed;right:16px;bottom:16px;z-index:' + Z + ';background:#1f3a5f;color:#fff;border:0;border-radius:999px;padding:12px 18px;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer;font-weight:600}' +
    '.smp-pn-btn.on{background:#c92a2a}' +
    '.smp-pn-bar{position:fixed;left:0;right:0;top:0;z-index:' + Z + ';background:#1f3a5f;color:#fff;text-align:center;padding:10px 12px}' +
    '.smp-pn-layer{position:absolute;left:0;top:0;width:0;height:0;z-index:' + (Z - 1) + '}' +
    '.smp-pn-pin{position:absolute;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid #fff;color:#fff;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);padding:0}' +
    '.smp-pn-pin.open{background:#d9480f}.smp-pn-pin.done{background:#2b8a3e}' +
    '.smp-pn-pop{position:fixed;z-index:' + Z + ';background:#fff;color:#222;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.35);padding:14px;width:min(360px,calc(100vw - 24px));left:50%;bottom:76px;transform:translateX(-50%)}' +
    '.smp-pn-pop textarea{width:100%;min-height:110px;border:1px solid #bbb;border-radius:6px;padding:8px;color:#222;background:#fff;resize:vertical}' +
    '.smp-pn-pop .row{display:flex;gap:8px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap}' +
    '.smp-pn-pop button{border:0;border-radius:6px;padding:9px 14px;cursor:pointer;font-weight:600}' +
    '.smp-pn-pop .go{background:#1f3a5f;color:#fff}.smp-pn-pop .ok{background:#2b8a3e;color:#fff}.smp-pn-pop .no{background:#e9ecef;color:#222}' +
    '.smp-pn-pop .meta{color:#666;font-size:12px;margin:6px 0 0}.smp-pn-pop .txt{white-space:pre-wrap;margin:4px 0 0}' +
    '.smp-pn-pop .ctx{color:#555;font-size:12px;margin-bottom:6px}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var layer = el('div', 'smp-pn smp-pn-layer'); document.body.appendChild(layer);
  var btn = el('button', 'smp-pn smp-pn-btn'); btn.type = 'button'; btn.setAttribute('data-smp-pn', 'button');
  document.body.appendChild(btn);
  var bar = null, pop = null;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function ours(n) { while (n) { if (n.className && String(n.className).indexOf('smp-pn') >= 0) return true; n = n.parentNode; } return false; }
  function label() { var o = notes.filter(function (n) { return n.state === 'open'; }).length;
    btn.textContent = mode ? 'Cancel' : ('Comment' + (notes.length ? ' (' + o + ' open)' : '')); btn.className = 'smp-pn smp-pn-btn' + (mode ? ' on' : ''); }
  function api(method, body, q) {
    return fetch(API + (q || ''), { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { if (r.status === 404) throw new Error('Not signed in for comments. Open the private link again.');
        return r.json().then(function (j) { if (!j.ok) throw new Error(j.error || 'Failed'); return j; }); });
  }
  function sel(n) { var p = []; while (n && n.nodeType === 1 && n !== document.body) {
      if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) { p.unshift('#' + n.id); break; }
      var i = 1, s = n; while ((s = s.previousElementSibling)) if (s.tagName === n.tagName) i++;
      p.unshift(n.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); n = n.parentElement; }
    return (p[0] && p[0].charAt(0) === '#' ? '' : 'body > ') + p.join(' > '); }
  function heading(n) { var hs = document.querySelectorAll('h1,h2,h3,h4'), best = null;
    for (var i = 0; i < hs.length; i++) { var h = hs[i]; if (ours(h)) continue;
      if (h === n || h.contains(n) || (h.compareDocumentPosition(n) & 4)) best = h; else break; }
    return best ? best.textContent.replace(/\s+/g, ' ').trim().slice(0, 200) : ''; }
  function docW() { return Math.max(document.documentElement.scrollWidth, document.body.scrollWidth); }
  function place(n, pin) { var x, y, t = null;
    if (n.selector) { try { t = document.querySelector(n.selector); } catch (e) {} }
    if (t && t.getClientRects().length) { var r = t.getBoundingClientRect(); x = r.left + scrollX + (n.ox || 0) * r.width; y = r.top + scrollY + (n.oy || 0) * r.height; }
    else { x = (n.xpct || 0) * docW(); y = n.ypx || 0; }
    pin.style.left = x + 'px'; pin.style.top = y + 'px'; }
  // A finished note leaves no pin behind (Kevin 2026-12-31).
  function draw() { notes = notes.filter(function (n) { return n.state === 'open'; }); layer.innerHTML = ''; notes.forEach(function (n, i) {
      var p = el('button', 'smp-pn-pin ' + (n.state === 'done' ? 'done' : 'open'), String(i + 1)); p.type = 'button';
      p.setAttribute('data-smp-pn', 'pin'); p.setAttribute('data-state', n.state); p.title = 'Note ' + (i + 1);
      p.onclick = function (e) { e.preventDefault(); e.stopPropagation(); show(n, i); }; place(n, p); layer.appendChild(p); }); label(); }
  // The page's own fixed controls (the reader's Listen and Next, a chat bubble) stay usable: sit above them.
  function covers() { var r = btn.getBoundingClientRect(), all = document.querySelectorAll('a,button,input,select,audio,iframe'), i, c, q;
    for (i = 0; i < all.length; i++) { c = all[i].getBoundingClientRect();
      if (!c.width || c.right < r.left - 4 || c.left > r.right + 4 || c.bottom < r.top - 4 || c.top > r.bottom + 4) continue;
      if (ours(all[i]) || getComputedStyle(all[i]).visibility === 'hidden') continue;
      for (q = all[i]; q && q !== document.body; q = q.parentElement) if (getComputedStyle(q).position === 'fixed') return true; }
    return false; }
  function lift() { var y = 16; btn.style.bottom = y + 'px'; while (y < innerHeight / 2 && covers()) { y += 12; btn.style.bottom = y + 'px'; }
    if (covers()) btn.style.bottom = '16px'; }
  function reflow() { lift(); var ps = layer.children; for (var i = 0; i < ps.length && i < notes.length; i++) place(notes[i], ps[i]); }
  function close() { if (pop) { pop.remove(); pop = null; } }
  function show(n, i) { close(); pop = el('div', 'smp-pn smp-pn-pop'); pop.setAttribute('data-smp-pn', 'view');
    if (n.heading) pop.appendChild(el('div', 'ctx', 'Near: ' + n.heading));
    pop.appendChild(el('div', 'txt', (i + 1) + '. ' + n.note));
    pop.appendChild(el('div', 'meta', (n.state === 'done' ? 'Done' : 'Open') + ' · ' + new Date(n.created).toLocaleString()));
    var row = el('div', 'row'), t = el('button', n.state === 'done' ? 'no' : 'ok', n.state === 'done' ? 'Reopen' : 'Mark done'), c = el('button', 'no', 'Close');
    t.type = c.type = 'button'; t.setAttribute('data-smp-pn', 'toggle');
    t.onclick = function () { t.disabled = true; api('POST', { action: n.state === 'done' ? 'reopen' : 'done', id: n.id })
      .then(function (j) { notes[i] = j.note; draw(); close(); }).catch(function (e) { alert(e.message); t.disabled = false; }); };
    c.onclick = close; row.appendChild(c); row.appendChild(t); pop.appendChild(row); document.body.appendChild(pop); }
  function setMode(on) { mode = on; close(); if (bar) { bar.remove(); bar = null; }
    if (on) { bar = el('div', 'smp-pn smp-pn-bar', 'Tap the spot you want to comment on'); document.body.appendChild(bar); document.documentElement.style.cursor = 'crosshair'; }
    else document.documentElement.style.cursor = ''; label(); }
  btn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); setMode(!mode); };
  document.addEventListener('click', function (e) { if (!mode || ours(e.target)) return;
    e.preventDefault(); e.stopPropagation(); var t = e.target, r = t.getBoundingClientRect();
    var d = { action: 'add', path: PATH, selector: sel(t), heading: heading(t),
      clicked: ((t.innerText || t.alt || t.getAttribute('aria-label') || '') + '').replace(/\s+/g, ' ').trim().slice(0, 200),
      ox: r.width ? (e.clientX - r.left) / r.width : 0, oy: r.height ? (e.clientY - r.top) / r.height : 0,
      xpct: (e.clientX + scrollX) / docW(), ypx: e.clientY + scrollY, vw: innerWidth, vh: innerHeight };
    setMode(false); compose(d); }, true);
  function compose(d) { close(); pop = el('div', 'smp-pn smp-pn-pop'); pop.setAttribute('data-smp-pn', 'compose');
    pop.appendChild(el('div', 'ctx', d.heading ? 'Near: ' + d.heading : 'Your note'));
    var ta = el('textarea'); ta.placeholder = 'Type your comment'; ta.setAttribute('data-smp-pn', 'text'); pop.appendChild(ta);
    var row = el('div', 'row'), c = el('button', 'no', 'Cancel'), s = el('button', 'go', 'Save'); c.type = s.type = 'button';
    s.setAttribute('data-smp-pn', 'save'); c.onclick = close;
    s.onclick = function () { d.note = ta.value; if (!d.note.trim()) { ta.focus(); return; } s.disabled = true; s.textContent = 'Saving…';
      api('POST', d).then(function (j) { notes.push(j.note); draw(); close(); })
        .catch(function (e) { alert(e.message); s.disabled = false; s.textContent = 'Save'; }); };
    row.appendChild(c); row.appendChild(s); pop.appendChild(row); document.body.appendChild(pop); ta.focus(); }
  label(); lift();
  function load() { var p = PATH; api('GET', null, '?path=' + encodeURIComponent(p)).then(function (j) { if (p !== PATH) return; notes = j.notes || []; draw(); })
    .catch(function (e) { btn.textContent = 'Comment (link not accepted)'; btn.disabled = true; }); }
  load();
  // Astro page changes (FHB, the reader, The Believer's Library) swap <head> and <body> without a reload: put ours back.
  document.addEventListener('astro:after-swap', function () { setMode(false); PATH = location.pathname; notes = [];
    document.head.appendChild(st); document.body.appendChild(layer); document.body.appendChild(btn); draw(); lift(); load(); });
  addEventListener('resize', reflow); addEventListener('load', reflow); setInterval(reflow, 2000);
})();`;
