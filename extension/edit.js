// weft edit: change the text of a page right where it is shown. Alt+Shift+E (or "Edit text here"
// in the right-click menu) turns it on: click a text and type, select and type over it, delete;
// ⏎ (or a click elsewhere) keeps the change, esc drops it, ctrl+z takes the last one back.
//
// Text of an HTML file is written into that file at once (`edit` in src/pageedit.rs, through the
// native host): weft finds the text run in the HTML files of the folder the page's server runs in,
// the page's own file first, and a server that reloads shows it. Text found in several places asks
// which. Text a framework renders (Vue, React, Svelte, Astro: a template, translated strings, data),
// text in no HTML file and any text of a live website is not written by weft: it stays as typed and
// goes onto a card of the board, one for the site, that collects the changes (src/engine/collect.rs)
// until done (ctrl+⏎): then the card starts, its agent changes the texts where they come from and
// has Gemini write the other languages in one go. The board is the page server's; for a site with
// none on this machine the bar asks once which board collects for it.
//
// On dev hosts (localhost, 127.0.0.1, *.localhost) and local files this script is there from the
// start, asleep: a page that reloads while editing (a server that reloads after each save) comes
// back editing, with what can still be taken back.
(() => {
  if (globalThis.__weftEdit) return;

  const ACCENT = '#5cc8ff';
  const ask = msg => new Promise(res => {
    try { chrome.runtime.sendMessage(msg, r => res(r || { error: chrome.runtime.lastError && chrome.runtime.lastError.message })); }
    catch (e) { res({ error: String(e && e.message || e) }); }
  });
  const weft = msg => ask({ t: 'weft', msg });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  // text as a browser shows it (white space and no-break spaces as one space)
  const squash = s => String(s || '').replace(/[\s ]+/g, ' ').trim();
  const nbsp = s => String(s).replace(/ /g, ' ');
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  // ------------------------------------------------------------------ the bar and the outlines
  const host = document.createElement('weft-edit');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;display:block';
  const root = host.attachShadow({ mode: 'closed' });
  const chamfer = c => `polygon(0 0,calc(100% - ${c}) 0,100% ${c},100% 100%,${c} 100%,0 calc(100% - ${c}))`;
  root.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ui { font: 12px/1.5 weft-mono, "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: #c6d2e4;
      -webkit-font-smoothing: antialiased; font-variant-ligatures: none; }
    .hov { position: fixed; pointer-events: none; display: none; outline: 1px dashed ${ACCENT}; outline-offset: 2px; border-radius: 2px; }
    .cur { position: fixed; pointer-events: none; display: none; outline: 2px solid ${ACCENT}; outline-offset: 3px; border-radius: 2px;
      box-shadow: 0 0 0 4px rgba(4,6,10,.55), 0 0 18px rgba(92,200,255,.35); }
    .bar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); pointer-events: auto; max-width: calc(100vw - 20px);
      filter: drop-shadow(0 8px 18px rgba(0,0,0,.4)) drop-shadow(0 0 1px rgba(0,0,0,.7)); }
    .bar.up { bottom: auto; top: 10px; }
    .in { position: relative; background: #2a3a50; clip-path: ${chamfer('10px')}; }
    .in::before { content: ""; position: absolute; inset: 1px; background: #0a0e15; clip-path: ${chamfer('9.6px')}; }
    .row { position: relative; display: flex; align-items: center; gap: 10px; padding: 6px 8px 6px 12px; min-width: 0; }
    .logo { font: 600 13px/1 weft-display, "Chakra Petch", ui-sans-serif, system-ui, sans-serif; color: ${ACCENT}; letter-spacing: .06em; flex: none; white-space: nowrap; }
    .msg { flex: 1 1 auto; min-width: 0; color: #8496b0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .msg b { color: #c6d2e4; font-weight: 600; }
    .msg.ok { color: #3ddc97; } .msg.err { color: #ff5c7a; } .msg.warn { color: #ffb454; }
    .msg code { color: #eaf2ff; background: #04060a; padding: 0 4px; border-radius: 2px; }
    .msg select { font: inherit; background: #04060a; color: #c6d2e4; border: 1px solid #2a3a50; border-radius: 2px; margin-left: 6px; max-width: 280px; }
    button { font: inherit; background: #0e141d; border: 1px solid #2a3a50; border-radius: 2px; padding: 2px 9px; cursor: pointer; color: #c6d2e4; flex: none; white-space: nowrap; }
    button:hover { border-color: ${ACCENT}; color: #eaf2ff; }
    button:focus-visible { outline: 1px solid ${ACCENT}; outline-offset: 1px; }
    .msg button { margin-left: 6px; padding: 0 7px; }
    .go { background: ${ACCENT}; color: #04121c; border-color: ${ACCENT}; font-weight: 700; }
    .go:hover { background: #8fdbff; color: #04121c; }
    .ib { border: none; background: none; color: #8496b0; padding: 2px 5px; }
    .ib:hover { color: #eaf2ff; }
    .ib:disabled { opacity: .35; cursor: default; }
    kbd { font: inherit; opacity: .7; font-size: 10px; margin-left: 3px; }
    [hidden] { display: none !important; }
  </style>
  <div class="ui">
    <div class="hov"></div><div class="cur"></div>
    <div class="bar"><div class="in"><div class="row">
      <span class="logo">◇ weft edit</span><span class="msg"></span>
      <button class="ib undo" title="take the last change back (ctrl+z)">↶</button>
      <button class="go done" hidden title="the text changes on the card go: its agent changes them in the code, Gemini writes the other languages (ctrl+enter)"></button>
      <button class="ib x" title="stop editing (esc)">✕</button>
    </div></div></div>
  </div>`;
  const $ = s => root.querySelector(s);
  const hovEl = $('.hov'), curEl = $('.cur'), bar = $('.bar'), msg = $('.msg'), undoBtn = $('.undo'), doneBtn = $('.done');

  // ------------------------------------------------------------------ state
  let on = false;
  // the element being edited: { el, nodes: [{ n, v, nth, count }], before, comp, attrs }
  let cur = null;
  let hover = null, raf = 0, idle = 0, dropAt = 0;
  // what can be taken back, last last: { kind: 'file', undo, nodes } | { kind: 'card', board, card,
  // item, was, nodes } (a change on the card that collects)
  let undos = [];
  // the card that collects this site's changes: { board, cwd, newBoard, card, name, count, url }
  let coll = null;
  // changes waiting for the person to pick the board that collects them: [{ item, why }]
  let waiting = [];
  // a change waiting for the person to pick its file: { item, changes, places }
  let limbo = null;
  // (saves one after the other: two at once would read the same file)
  let queue = Promise.resolve();
  let lastMenu = null;

  // ------------------------------------------------------------------ what is text, and whose
  // (no text of the page, as src/pageedit.rs reads a file; and what cannot be typed into)
  const NOT_TEXT = /^(script|style|noscript|textarea|title|xmp|iframe)$/;
  const NOT_EDITED = 'select, option, svg, math, input, button[disabled]';
  const ours = n => !!(n && (n === host || (n.closest && n.closest('weft-edit, weft-mark'))));
  const marking = () => !!(globalThis.__weftMark && globalThis.__weftMark.active && globalThis.__weftMark.active());
  function textNodes(el) {
    const out = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: t => {
        for (let p = t.parentElement; p && p !== el.parentElement; p = p.parentElement) {
          if (NOT_TEXT.test(p.localName) || p === host) return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let t = w.nextNode(); t; t = w.nextNode()) out.push(t);
    return out;
  }
  // the element to edit a text in: the text's own element, or the block it runs in (a word in
  // bold is edited with its sentence)
  function blockOf(el) {
    let b = el;
    while (b.parentElement && b.parentElement !== document.body && /^(inline|contents)$/.test(getComputedStyle(b).display)) b = b.parentElement;
    return b;
  }
  // the text under a point, when there is one
  function textAt(x, y) {
    const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const n = r && r.startContainer;
    if (!n || n.nodeType !== 3 || !n.data.trim()) return null;
    const el = n.parentElement;
    if (!el || ours(el) || NOT_TEXT.test(el.localName) || el.closest(NOT_EDITED) || el === document.body || el === document.documentElement) return null;
    // (the caret goes to the nearest text: only text whose element is under the pointer counts)
    const box = el.getBoundingClientRect();
    if (x < box.left - 2 || x > box.right + 2 || y < box.top - 2 || y > box.bottom + 2) return null;
    if (el.isContentEditable && !(cur && cur.el.contains(el))) return null;
    const block = blockOf(el);
    if (block === document.body || block === document.documentElement) return null;
    return { node: n, range: r, block };
  }

  // which component rendered an element (probe.js, in the page's own world): text a framework
  // renders is the agent's
  const probe = el => {
    let got = null;
    const h = e => { got = e.detail; };
    document.addEventListener('weft:probed', h, { once: true });
    try { el.dispatchEvent(new CustomEvent('weft:probe')); } catch {}
    document.removeEventListener('weft:probed', h);
    try { return got ? JSON.parse(got) : {}; } catch { return {}; }
  };
  // what an element is, for an agent, when the page has reloaded and it is gone (the marks box
  // describes it in full while it is there)
  function brief(el, comp) {
    const id = el.id && !/\d{4,}/.test(el.id) ? '#' + el.id : '';
    const label = el.localName + id + [...el.classList].slice(0, 2).map(c => '.' + c).join('');
    const path = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n.id) { path.unshift('#' + CSS.escape(n.id)); break; }
      const same = n.parentElement ? [...n.parentElement.children].filter(c => c.localName === n.localName) : [];
      path.unshift(n.localName + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''));
    }
    const r = el.getBoundingClientRect();
    return { label, selector: path.join(' > '), text: cut(squash(el.innerText || el.textContent), 200), html: '', styles: '', attrs: {},
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, area: false, comp: comp || null, hints: {} };
  }

  // ------------------------------------------------------------------ what changed
  // the edits that make `a` into `b` (Myers), as [op, text] with op '=', '-' or '+'
  function diff(a, b) {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0;
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const ops = [];
    if (p) ops.push(['=', a.slice(0, p)]);
    ops.push(...middle(a.slice(p, a.length - s), b.slice(p, b.length - s)));
    if (s) ops.push(['=', a.slice(a.length - s)]);
    return ops;
  }
  function middle(a, b) {
    const n = a.length, m = b.length;
    if (!n) return m ? [['+', b]] : [];
    if (!m) return [['-', a]];
    // (a text rewritten through and through: replaced whole)
    const MAXD = 400;
    if (n + m > 40000) return [['-', a], ['+', b]];
    const off = n + m + 1, v = new Int32Array(2 * off + 1), trace = [];
    for (let d = 0; d <= Math.min(n + m, MAXD); d++) {
      trace.push(v.slice(off - d - 1, off + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) return back(trace, a, b);
      }
    }
    return [['-', a], ['+', b]];
  }
  function back(trace, a, b) {
    let x = a.length, y = b.length;
    const out = [];
    for (let d = trace.length - 1; d > 0; d--) {
      const t = trace[d], at = k => t[k + d + 1];
      const k = x - y;
      const pk = (k === -d || (k !== d && at(k - 1) < at(k + 1))) ? k + 1 : k - 1;
      const px = at(pk), py = px - pk;
      while (x > px && y > py) { out.push(['=', a[x - 1]]); x--; y--; }
      if (x === px) out.push(['+', b[py]]); else out.push(['-', a[px]]);
      x = px; y = py;
    }
    while (x > 0 && y > 0) { out.push(['=', a[x - 1]]); x--; y--; }
    out.reverse();
    const merged = [];
    for (const [op, c] of out) {
      const last = merged[merged.length - 1];
      if (last && last[0] === op) last[1] += c; else merged.push([op, c]);
    }
    return merged;
  }
  // each text node of the element that changed: its text before and after (what was typed goes into
  // the node of the text before it, so a word in bold stays in bold)
  function changesOf(c) {
    const olds = c.nodes.map(o => nbsp(o.v));
    const oldText = olds.join('');
    const newText = nbsp(textNodes(c.el).map(t => t.data).join(''));
    if (oldText === newText) return [];
    const owner = new Int32Array(oldText.length);
    let i = 0;
    olds.forEach((v, k) => { for (let j = 0; j < v.length; j++) owner[i++] = k; });
    const outs = olds.map(() => '');
    let at = 0;
    for (const [op, s] of diff(oldText, newText)) {
      if (op === '=') { for (let j = 0; j < s.length; j++) outs[owner[at + j]] += s[j]; at += s.length; }
      else if (op === '-') at += s.length;
      else {
        let k = at > 0 ? owner[at - 1] : 0;
        if (at < oldText.length && !olds[k].trim()) k = owner[at];
        outs[k] += s;
      }
    }
    return c.nodes.map((o, k) => ({ node: o.n, text: o.v, put: outs[k], nth: o.nth, count: o.count }))
      .filter((x, k) => x.put !== olds[k]);
  }
  // where each node is among the page's text nodes with the same text (the same text twice in a
  // file is told apart by it)
  function order(nodes) {
    const keys = new Map(nodes.map(o => [squash(o.v), []]));
    for (const t of textNodes(document.body)) {
      const list = keys.get(squash(t.data));
      if (list) list.push(t);
    }
    for (const o of nodes) {
      const list = keys.get(squash(o.v)) || [];
      o.nth = Math.max(0, list.indexOf(o.n));
      o.count = list.length;
    }
  }

  // ------------------------------------------------------------------ editing one element
  function begin(hit) {
    const el = hit.block;
    const nodes = textNodes(el).map(n => ({ n, v: n.data, nth: 0, count: 1 }));
    if (!nodes.some(o => o.v.trim())) return;
    order(nodes);
    cur = { el, nodes, before: squash(nodes.map(o => o.v).join('')), comp: (probe(el).comp) || null,
      attrs: ['contenteditable', 'spellcheck'].map(a => [a, el.getAttribute(a)]) };
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('spellcheck', 'false');
    el.setAttribute('data-weft-editing', '');
    el.focus({ preventScroll: true });
    const sel = getSelection();
    sel.removeAllRanges();
    if (hit.range) sel.addRange(hit.range);
    hover = null;
    say('', cur.comp
      ? `<b>⏎</b> puts it on the card (${esc(cur.comp.fw)} renders this) · <b>esc</b> drops it`
      : '<b>⏎</b> saves it · <b>esc</b> drops it', true);
    paint();
    redraw();
  }
  // the element as it was before editing (its attributes; the text stays as typed)
  function leave(c) {
    for (const [a, v] of c.attrs) { if (v == null) c.el.removeAttribute(a); else c.el.setAttribute(a, v); }
    c.el.removeAttribute('data-weft-editing');
    if (document.activeElement === c.el) c.el.blur();
    paint();
    redraw();
  }
  // esc: what was typed into this element is dropped
  function revert() {
    const c = cur;
    if (!c) return;
    cur = null;
    leave(c);
    const now = textNodes(c.el);
    // (nodes the browser added while typing go; the old ones get their text back)
    for (const t of now) if (!c.nodes.some(o => o.n === t)) t.remove();
    for (const o of c.nodes) o.n.data = o.v;
    say('', 'dropped');
  }
  // ⏎ or a click elsewhere: the change is saved into the file, or kept for an agent
  function commit() {
    const c = cur;
    if (!c) return queue;
    cur = null;
    leave(c);
    const ch = changesOf(c);
    if (!ch.length) { say('', ''); return queue; }
    const item = { el: c.el, before: c.before, after: squash(c.el.innerText || c.el.textContent), lang: document.documentElement.lang || '',
      info: brief(c.el, c.comp), nodes: ch.map(x => ({ n: x.node, was: x.text, now: x.node.data })) };
    if (c.comp) { queue = queue.then(() => collect(item, `${c.comp.fw} renders this text`)); return queue; }
    queue = queue.then(() => save(item, ch, '', null));
    return queue;
  }
  async function save(item, ch, file, at) {
    // (an earlier change still waiting for a pick goes on the card: nothing is lost)
    if (limbo && limbo.item !== item) { const l = limbo; limbo = null; await collect(l.item, 'no file picked'); }
    say('', 'saving…', true);
    const r = await weft({ op: 'edit', url: location.href, file, at, changes: ch.map(x => ({ text: x.text, put: x.put, nth: x.nth, count: x.count })) });
    if (r && r.ok) {
      limbo = null;
      if (!r.saved || !r.saved.length) { say('', ''); return; }
      undos.push({ kind: 'file', undo: r.undo || [], nodes: item.nodes });
      const where = r.saved.map(s => `${s.shown}:${s.line}`).join(', ');
      say('ok', `✓ saved in <code>${esc(where)}</code> · <b>ctrl+z</b> takes it back`);
      keep();
      return;
    }
    if (r && r.why === 'places') {
      limbo = { item, changes: ch, places: r.places || [] };
      say('warn', `in ${r.total || limbo.places.length} places, which? `
        + limbo.places.map((p, i) => `<button data-p="${i}">${esc(p.shown)}:${p.line}</button>`).join('')
        + '<button data-p="agent">the card</button>', true);
      return;
    }
    if (r && (r.why === 'none' || r.why === 'dynamic' || r.why === 'nowhere')) {
      await collect(item, r.why === 'nowhere' ? 'no HTML file of this page here' : r.why === 'dynamic' ? 'made from a template' : 'in no HTML file');
      return;
    }
    // weft not reached, or the file kept changing: the page goes back to what the file says
    limbo = null;
    for (const o of item.nodes) if (o.n.isConnected) o.n.data = o.was;
    say('err', r && r.offline ? 'weft is not connected: run <code>weft extension</code> once' : esc((r && r.error) || 'weft did not answer') + ': not saved');
  }
  const goBack = item => { for (const o of item.nodes) if (o.n && o.n.isConnected) o.n.data = o.was; };
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

  // ------------------------------------------------------------------ the card that collects
  const store = {
    get: k => new Promise(r => { try { chrome.storage.local.get(k, v => r(v && v[k])); } catch { r(undefined); } }),
    set: (k, v) => { try { chrome.storage.local.set({ [k]: v }); } catch {} },
  };
  // the site the changes are for (a file: its folder)
  const site = location.protocol === 'file:' ? location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '') : location.origin;
  const host_ = site.replace(/^[a-z]+:\/\//, '');
  // which board collects: the one of the page's server, else the one picked for this site before;
  // `ask`: else the person is asked (the answer is { boards })
  async function whose(asking) {
    if (coll && coll.board) return coll;
    const r = await weft({ op: 'boards', url: location.href });
    if (!r || !r.ok) return { error: r && r.offline ? 'weft is not connected: run <code>weft extension</code> once' : esc((r && r.error) || 'weft did not answer') };
    const g = r.guess;
    if (g && g.dir) { coll = { board: g.dir, cwd: g.cwd || '', newBoard: !!g.new }; return coll; }
    const mem = (await store.get('e:' + site)) || {};
    const marked = (await store.get('o:' + site)) || {};
    const pick = [mem.board, marked.board].find(d => d && r.boards.some(b => b.dir === d));
    if (pick) { coll = { board: pick, cwd: '', newBoard: false }; return coll; }
    return asking ? { boards: r.boards } : null;
  }
  function askBoard(boards) {
    if (!boards.length) { say('err', 'weft has no boards yet: run <code>weft</code> in the project folder first', true); return; }
    say('warn', `which board collects the text changes of <b>${esc(host_)}</b>?<select class="bd">`
      + boards.map(b => `<option value="${esc(b.dir)}">${esc(b.name)}${b.up ? '' : ' · asleep'}</option>`).join('')
      + '</select><button data-b>collect there</button>', true);
  }
  // a change onto the card (made on the board with the first one)
  async function collect(item, why) {
    const w = await whose(true);
    if (!w || w.error) { goBack(item); say('err', `${(w && w.error) || 'no board'}: not kept`); return; }
    if (w.boards) { waiting.push({ item, why }); if (waiting.length === 1) askBoard(w.boards); return; }
    say('', 'on the card…', true);
    const c = item.info.comp;
    const comp = c ? [c.chain && c.chain[0] ? `<${c.chain[0].name}>${c.chain[0].src ? ' ' + c.chain[0].src : ''}` : '', c.at].filter(Boolean).join(', ') : '';
    const r = await weft({ op: 'collect', board: w.board, new_board: !!w.newBoard, cwd: w.cwd || '', site,
      add: { url: location.href, lang: item.lang, label: item.info.label, selector: item.info.selector, comp, before: item.before, after: item.after } });
    if (!r || !r.ok) { goBack(item); say('err', `${r && r.offline ? 'weft is not connected' : esc((r && r.error) || 'weft did not answer')}: not kept`); return; }
    Object.assign(w, { newBoard: false, card: r.card, name: r.name, count: r.count, url: r.url });
    undos.push({ kind: 'card', board: w.board, card: r.card, item: r.item, was: r.was || null, nodes: item.nodes });
    say('ok', `${esc(why)}: on <b>${esc(r.card)}</b> ${esc(r.name || '')} (${plural(r.count, 'change')}) · <b>done</b> when all are in`, true);
    keep();
  }
  // the board picked: it collects for this site from now on, and takes what waited
  async function picked(dir) {
    coll = { board: dir, cwd: '', newBoard: false };
    store.set('e:' + site, { board: dir });
    const list = waiting;
    waiting = [];
    for (const w of list) await collect(w.item, w.why);
  }
  // done: the card starts with all of them
  async function done() {
    await commit();
    await queue;
    if (limbo) { const l = limbo; limbo = null; await collect(l.item, 'no file picked'); }
    if (waiting.length) { say('warn', 'pick the board first', true); return; }
    if (!coll || !coll.card || !coll.count) { say('', 'no text changes wait on a card'); return; }
    say('', 'starting…', true);
    const r = await weft({ op: 'collect', board: coll.board, site, done: true });
    if (!r || !r.ok) { say('err', esc((r && r.error) || 'weft did not answer')); return; }
    undos = undos.filter(u => u.kind !== 'card');
    const url = r.url || coll.url;
    Object.assign(coll, { card: null, name: '', count: 0 });
    say('ok', `→ <b>${esc(r.card)}</b> is on it: ${plural(r.count, 'text')} changed in the code, Gemini writes the other languages`
      + (url ? '<button data-open>open board</button>' : ''), true);
    msg.dataset.url = url || '';
    keep();
  }

  // ------------------------------------------------------------------ taking back, handing over
  async function undo() {
    await commit();
    await queue;
    const u = undos.pop();
    if (!u) { say('', 'nothing to take back'); return; }
    if (u.kind === 'card') {
      const r = await weft({ op: 'collect', board: u.board, site, undo: { card: u.card, item: u.item, was: u.was } });
      if (!r || !r.ok) { say('err', esc((r && r.error) || 'weft did not answer')); keep(); return; }
      for (const o of u.nodes || []) if (o.n && o.n.isConnected) o.n.data = o.was;
      if (coll && coll.card === r.card) coll.count = r.count;
      say('ok', `↶ taken back from <b>${esc(r.card)}</b> (${plural(r.count, 'change')} left)`);
      keep();
      return;
    }
    const r = await weft({ op: 'unedit', url: location.href, undo: u.undo });
    if (r && r.ok) {
      for (const o of u.nodes || []) if (o.n && o.n.isConnected) o.n.data = o.was;
      say('ok', `↶ taken back in <code>${esc((r.files || []).join(', '))}</code>`);
    } else {
      say('err', esc((r && r.error) || 'weft did not answer'));
    }
    keep();
  }
  // ------------------------------------------------------------------ drawing
  const place = (el, r) => { el.style.left = r.left + 'px'; el.style.top = r.top + 'px'; el.style.width = r.width + 'px'; el.style.height = r.height + 'px'; };
  function draw() {
    raf = 0;
    if (!on) return;
    if (hover && hover.isConnected) { place(hovEl, hover.getBoundingClientRect()); hovEl.style.display = 'block'; }
    else hovEl.style.display = 'none';
    if (cur && cur.el.isConnected) {
      const r = cur.el.getBoundingClientRect();
      place(curEl, r);
      curEl.style.display = 'block';
      // (the bar out of the way of what is edited)
      bar.classList.toggle('up', r.bottom > innerHeight - 70 && r.top > 70);
    } else curEl.style.display = 'none';
    const n = coll && coll.card ? coll.count : 0;
    doneBtn.hidden = !n;
    doneBtn.innerHTML = `done · ${n}<kbd>ctrl ⏎</kbd>`;
    undoBtn.disabled = !undos.length;
    if (cur || hover) raf = requestAnimationFrame(draw);
  }
  const redraw = () => { if (!raf) raf = requestAnimationFrame(draw); };
  // the page's own styles while editing: a text cursor over text, and text that may be selected
  function paint() {
    const want = !on ? '' : '[data-weft-editing],[data-weft-editing] *{-webkit-user-select:text!important;user-select:text!important;cursor:text!important;outline:none!important}'
      + (hover ? '*{cursor:text!important}' : '');
    let s = document.getElementById('weft-edit-style');
    if (!want) { if (s) s.remove(); return; }
    if (!s) { s = document.createElement('style'); s.id = 'weft-edit-style'; (document.head || document.documentElement).appendChild(s); }
    if (s.textContent !== want) s.textContent = want;
  }
  const HELP = 'click a text to change it · <b>ctrl+z</b> takes back · <b>esc</b> stops';
  function say(kind, html, stay) {
    clearTimeout(idle);
    msg.className = 'msg' + (kind ? ' ' + kind : '');
    msg.innerHTML = html || HELP;
    msg.title = msg.textContent;
    if (html && !stay) idle = setTimeout(() => { if (!cur && !limbo && !waiting.length) say('', ''); }, 7000);
    redraw();
  }
  msg.addEventListener('click', e => {
    if (e.target.closest('button[data-open]')) { if (msg.dataset.url) ask({ t: 'open', url: msg.dataset.url }); return; }
    if (e.target.closest('button[data-b]')) { const sel = msg.querySelector('select.bd'); if (sel && sel.value) queue = queue.then(() => picked(sel.value)); return; }
    const b = e.target.closest('button[data-p]');
    if (!b || !limbo) return;
    const l = limbo;
    if (b.dataset.p === 'agent') { limbo = null; queue = queue.then(() => collect(l.item, 'picked the card')); return; }
    const p = l.places[+b.dataset.p];
    if (p) queue = queue.then(() => save(l.item, l.changes, String(p.file), p.at));
  });
  undoBtn.addEventListener('click', () => undo());
  doneBtn.addEventListener('click', () => done());
  $('.x').addEventListener('click', () => stop());

  // ------------------------------------------------------------------ the page's events
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  const inCur = t => !!(cur && t && t.nodeType && cur.el.contains(t));
  function onDown(e) {
    if (!on || ours(e.target) || marking()) return;
    if (inCur(e.target)) { e.stopPropagation(); return; }
    if (e.button !== 0) { if (cur) commit(); return; }
    const hit = textAt(e.clientX, e.clientY);
    swallow(e);
    if (cur) commit();
    if (hit) begin(hit);
  }
  // nothing of the page reacts while editing: no link opens, no button presses
  function block(e) {
    if (!on || ours(e.target) || marking()) return;
    if (inCur(e.target)) {
      e.stopPropagation();
      if (e.type === 'click' || e.type === 'auxclick') e.preventDefault();
      return;
    }
    if (e.type === 'contextmenu') return;
    swallow(e);
  }
  function onMove(e) {
    if (!on || marking()) return;
    const was = hover;
    if (ours(e.target)) hover = null;
    else {
      const hit = textAt(e.clientX, e.clientY);
      hover = hit && !(cur && cur.el === hit.block) ? hit.block : null;
    }
    if (hover !== was) { paint(); redraw(); }
  }
  function onKey(e) {
    if (!on || e.isComposing || (e.target && e.target.localName === 'weft-mark') || marking()) return;
    if (inCur(e.target)) {
      // typing is for the text, not for the page's shortcuts
      e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(); }
      else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); commit(); }
      else if (e.key === 'Enter') e.preventDefault();
      else if (e.key === 'Escape') { e.preventDefault(); revert(); }
      else if (e.key === 'Tab') { e.preventDefault(); commit(); }
      // (a space in a button presses it, and is not typed: typed here)
      else if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && e.target.closest('button, summary, [role=button]')) {
        e.preventDefault();
        document.execCommand('insertText', false, ' ');
      }
      return;
    }
    const field = e.target && (e.target.isContentEditable || /^(input|textarea|select)$/.test(e.target.localName || ''));
    if (e.key === 'Escape') { swallow(e); stop(); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !field) { swallow(e); undo(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { swallow(e); done(); }
  }
  // no line breaks, nothing dropped in: text only
  function onInput(e) {
    if (!inCur(e.target)) return;
    e.stopPropagation();
    if (e.type === 'beforeinput' && /^(insertParagraph|insertLineBreak|insertFromDrop|format)/.test(e.inputType)) e.preventDefault();
  }
  function onFocusOut(e) {
    if (cur && e.target === cur.el && !ours(e.relatedTarget)) commit();
  }
  const listeners = [
    ['pointerdown', onDown], ['pointermove', onMove], ['keydown', onKey], ['beforeinput', onInput], ['input', onInput], ['focusout', onFocusOut],
    ['mousedown', block], ['mouseup', block], ['click', block], ['dblclick', block], ['auxclick', block], ['submit', block],
  ];
  // (where the right-click menu was opened: "Edit text here" starts there)
  addEventListener('contextmenu', e => { lastMenu = { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);
  addEventListener('scroll', () => redraw(), true);

  // ------------------------------------------------------------------ on and off
  // what may be taken back and the card that collects, kept by the extension for this tab: the
  // page may reload after a save
  function keep() {
    ask({ t: 'edit-state', set: { on, undo: undos.slice(-30).map(({ nodes, ...u }) => u), coll } });
    redraw();
  }
  async function fonts() {
    try {
      if ([...document.fonts].some(f => f.family.replace(/["']/g, '') === 'weft-mono')) return;
      const r = await ask({ t: 'fonts' });
      for (const f of (r && r.fonts) || []) document.fonts.add(new FontFace(f.family, Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), { weight: f.weight }));
    } catch {}
  }
  function start(at, kept) {
    if (on) return;
    on = true;
    document.documentElement.appendChild(host);
    for (const [k, f] of listeners) addEventListener(k, f, true);
    fonts();
    if (kept) {
      undos = (kept.undo || []).map(u => ({ ...u, nodes: [] }));
      coll = kept.coll || null;
    }
    say('', kept ? 'still editing after the page reloaded' : '');
    keep();
    // (changes on the card from before: done is offered)
    if (!kept) queue = queue.then(peek);
    // (from the right-click menu: the text that was clicked)
    const m = at && at.menu && lastMenu && Date.now() - lastMenu.t < 20000 ? lastMenu : null;
    const hit = m && textAt(m.x, m.y);
    if (hit) begin(hit);
  }
  async function peek() {
    const w = await whose(false);
    if (!w || w.error) return;
    const r = await weft({ op: 'collect', board: w.board, site });
    if (!r || !r.ok || !r.card) return;
    Object.assign(w, { card: r.card, name: r.name, count: r.count, url: r.url });
    if (r.count && !cur) say('', `${plural(r.count, 'text change')} ${r.count === 1 ? 'waits' : 'wait'} on <b>${esc(r.card)}</b> · <b>done</b> (ctrl+⏎) when all are in`, true);
    redraw();
  }
  async function stop() {
    if (!on) return;
    await commit();
    // (a change still waiting for its file or its board is dropped: the page shows the text again)
    if ((limbo || waiting.length) && Date.now() - dropAt > 2000) {
      dropAt = Date.now();
      say('warn', `${limbo ? 'a change waits for its file' : 'changes wait for a board'}: <b>esc</b> again drops ${limbo ? 'it' : 'them'}`, true);
      return;
    }
    await queue;
    on = false;
    if (limbo) { goBack(limbo.item); limbo = null; }
    for (const w of waiting) goBack(w.item);
    waiting = [];
    for (const [k, f] of listeners) removeEventListener(k, f, true);
    hover = null;
    host.remove();
    paint();
    // (what is on the card stays there: done, on this page or another of the site, or the card's run button)
    keep();
  }

  globalThis.__weftEdit = {
    // the shortcut again: off; the menu while on: the text it was opened on
    toggle(at) {
      if (!on) { start(at); return; }
      const hit = at && at.menu && lastMenu && Date.now() - lastMenu.t < 20000 && textAt(lastMenu.x, lastMenu.y);
      if (!hit) { stop(); return; }
      if (cur && cur.el === hit.block) return;
      commit();
      begin(hit);
    },
  };
  const go = globalThis.__weftEditGo;
  delete globalThis.__weftEditGo;
  if (go) start(go);
  else ask({ t: 'edit-state' }).then(s => { if (s && s.on && !on) start(null, s); });
})();
