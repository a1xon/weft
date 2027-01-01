/* ------------------------------------------------------------ deleting with undo */
function snapshotNodes(ids) {
  const set = new Set(ids);
  return {
    nodes: ids.map(i => S.nodes.get(i)).filter(Boolean).map(n => JSON.parse(JSON.stringify(n))),
    edges: [...S.edges.values()].filter(e => set.has(e.from) || set.has(e.to)).map(e => ({ ...e })),
  };
}
async function restore(snap) {
  const map = new Map(), held = [];
  for (const n of snap.nodes) {
    const c = { ...n }; const old = c.id; delete c.id;
    if (!c.draft && holdsLinks(c, snap.edges.filter(e => e.to === old).length)) { c.draft = true; held.push(old); }
    const r = await req('node_add', { node: c });
    if (r.id) map.set(old, r.id);
  }
  for (const e of snap.edges) {
    const f = map.get(e.from) || (S.nodes.has(e.from) ? e.from : null), t = map.get(e.to) || (S.nodes.has(e.to) ? e.to : null);
    if (f && t) send('edge_add', { from: f, to: t, on: e.on, each: !!e.each });
  }
  for (const old of held) if (map.has(old)) send('arm', { id: map.get(old) });
  await Promise.all([...map.values()].map(whenNode));
  select([...map.values()]);
}
function deleteNodes(ids) {
  if (!ids.length) return;
  const snap = snapshotNodes(ids);
  if (!snap.nodes.length) return;
  for (const id of ids) send('node_del', { id });
  S.undo.push(() => restore(snap));
  toast('info', ids.length > 1 ? `deleted ${ids.length} agents` : `deleted "${snap.nodes[0].name}"`, { ms: 8000, action: { label: 'undo', run: undo } });
}
function delEdge(id) {
  const e = S.edges.get(id); if (!e) return;
  const snap = { ...e };
  send('edge_del', { id });
  S.undo.push(async () => { send('edge_add', { from: snap.from, to: snap.to, on: snap.on, each: !!snap.each }); });
  toast('info', 'link removed', { ms: 6000, action: { label: 'undo', run: undo } });
}
function undo() { const f = S.undo.pop(); if (f) f(); else toast('info', 'nothing to undo'); }

/* ------------------------------------------------------------ focused terminal */
const focusEl = $('#focus');
let termEl = null, termIn = null, termInFrame = 0, rowEls = [], termCols = 0, termMouse = false, wheelUp = 0;
function openFocus(id) {
  const n = S.nodes.get(id); if (!n || kindOf(n) !== 'agent') return;
  S.focus = id; S.scroll = 0; termMouse = false; wheelUp = 0; closeMenu();
  const stx = h('span', { class: 'stx' }), st = h('span', { class: 'st' });
  termEl = h('div', { id: 'term' });
  /* What is typed goes into a field of its own, out of sight where the cursor stands: there the browser
     puts dead keys together (^ ´ ` on a German keyboard), the compose key, an input method, the emoji
     picker. Read from the keys alone, none of them reached the agent. */
  termIn = h('textarea', { id: 'termin', rows: '1', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    'aria-label': `Terminal of ${n.name}` });
  /* back down: weft's history, or Ctrl+End for an agent that scrolls itself (Claude Code) */
  const badge = h('button', { class: 'btn sm pri', id: 'scrollbadge', hidden: true, onclick: () => {
    if (S.scroll) send('scroll', { id, offset: 0 });
    else { send('key', { id, k: 'C-End' }); wheelUp = 0; badge.hidden = true; }
  } }, 'jump to latest');
  const ctx = h('button', { class: 'ctx', hidden: true, onclick: () => { closeFocus(); select([id]); openNext(id, 'hand'); } });
  const win = h('div', { class: 'win chamf' },
    h('div', { class: 'fh2' }, st, h('span', { class: 'nm' }, n.name), stx, ctx,
      h('button', { class: 'btn sm dim edbtn', 'aria-pressed': String(edOpen()), title: 'the scratchpad beside the terminal: what you select lands in it, and a ring on any part of it says what can be done with that part',
        onclick: () => edToggle(!(ED.el && !ED.el.hidden)) }, 'scratchpad'),
      h('button', { class: 'btn sm', title: 'Esc goes to the agent while this is open. Click outside or use this button to leave.', onclick: closeFocus }, 'back to canvas')),
    termEl, termIn, badge);
  focusEl.replaceChildren(win, edMount(id));
  focusEl.hidden = false; rowEls = []; termCols = 0;
  focusEl.classList.toggle('away', !document.hasFocus());
  focusEl._refs = { st, stx, badge, ctx };
  focusEl.onpointerdown = e => { if (e.target === focusEl) closeFocus(); };
  /* the keyboard stays with the agent: a press on the header or a button does not take it, and a click
     on the text (not a drag that selects some of it) gives it back */
  win.addEventListener('mousedown', e => { if (!termEl.contains(e.target)) e.preventDefault(); });
  // (pressed on what is still selected, the browser would take it for dragging that text away, and select nothing)
  termEl.addEventListener('mousedown', e => { if (e.button === 0 && e.detail === 1 && !e.shiftKey) getSelection().removeAllRanges(); });
  // (a selection lands in the scratchpad beside it, with a ring at the pointer: 96-editor.js)
  termEl.addEventListener('mouseup', e => { if (getSelection().isCollapsed) termFocus(); else if (e.button === 0) setTimeout(edTake, 0, e.clientX, e.clientY); });
  termIn.addEventListener('keydown', onTermKey);
  termIn.addEventListener('input', termTyped);
  termIn.addEventListener('compositionstart', () => termIn.classList.add('ime'));
  termIn.addEventListener('compositionupdate', e => { termIn.style.width = ([...(e.data || '')].length * 2 + 2) + 'ch'; });
  termIn.addEventListener('compositionend', () => { termIn.classList.remove('ime'); termIn.style.width = ''; setTimeout(termTyped); });
  termIn.addEventListener('paste', e => { e.preventDefault(); const t = e.clipboardData.getData('text'); if (t) send('text', { id: S.focus, text: t, paste: true }); });
  /* the wheel in notches of 40px (a trackpad's small steps add up); the daemon hands them to the
     agent when it reads the mouse (Claude Code scrolls its own transcript), else scrolls history */
  let wheelAcc = 0;
  termEl.addEventListener('wheel', e => {
    e.preventDefault();
    wheelAcc += e.deltaY * (e.deltaMode === 1 ? 40 / 3 : e.deltaMode === 2 ? 400 : 1);
    const n = Math.trunc(wheelAcc / 40); if (!n) return;
    wheelAcc -= n * 40;
    if (termMouse) { wheelUp = Math.min(0, wheelUp + n); badge.hidden = !wheelUp; }
    let row = rowEls.findIndex(r => r.getBoundingClientRect().bottom > e.clientY);
    if (row < 0) row = Math.max(0, rowEls.length - 1);
    const r0 = rowEls[0] && rowEls[0].getBoundingClientRect();
    const col = r0 && termCols ? Math.min(termCols - 1, Math.max(0, Math.floor((e.clientX - r0.left) / (r0.width / termCols)))) : 0;
    send('wheel', { id: S.focus, n, row, col });
  }, { passive: false });
  /* a link in the text: a click opens it (a drag over it still selects) */
  termEl.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('[data-href]');
    if (!a || !getSelection().isCollapsed) return;
    e.preventDefault();
    openTermLink(a.dataset.href);
  });
  tlinks = { id, map: new Map(), asked: 0, miss: false };
  askTermLinks();
  updateFocusHead();
  send('watch', { id });
  setTimeout(termFocus, 30);
}
/* ------------------------------------------------------------ links in the terminal
   Codex shows a markdown link by its label alone (underlined, no address, no OSC 8 in tmux): the
   daemon reads the labels and where they go from its session log (links.rs). Here an underlined
   run that is such a label, and any web address in the text, becomes clickable. */
let tlinks = null;
const TLINK_URL = /https?:\/\/[^\s<>()\[\]`"']+[^\s<>()\[\]`"'.,;:!?]/g;
async function askTermLinks() {
  const t = tlinks; if (!t) return;
  t.asked = Date.now(); t.miss = false;
  const r = await req('term_links', { id: t.id });
  if (tlinks !== t || !r || !r.ok) return;
  t.map = new Map((r.links || []).map(([l, href]) => [l, href]));
  markTermLinks();
}
function markTermLinks() {
  const t = tlinks; if (!t || !termEl) return;
  for (let i = 0; i < rowEls.length; i++) {
    const row = rowEls[i];
    /* underlined runs: a label, or the parts of one the terminal wrapped onto two rows */
    for (const u of row.querySelectorAll('i.U')) {
      if (u.dataset.href) continue;
      const tx = u.textContent.trim(); if (!tx) continue;
      let href = t.map.get(tx);
      if (!href) {
        const next = u === row.lastElementChild && rowEls[i + 1] && rowEls[i + 1].querySelector('i.U');
        const prev = !u.previousSibling && i > 0 && rowEls[i - 1].lastElementChild;
        if (next && !next.previousSibling) href = t.map.get(tx + ' ' + next.textContent.trim());
        if (!href && prev && prev.matches('i.U')) href = t.map.get(prev.textContent.trim() + ' ' + tx);
        if (!href && /^https?:\/\//.test(tx)) href = tx;
      }
      if (href) { u.dataset.href = href; u.classList.add('tl'); u.title = tlinkTitle(href); }
      else if (tx.length > 1 && !/^https?:/.test(tx)) t.miss = true;
    }
    /* web addresses in plain text */
    if (!row.textContent.includes('://')) continue;
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), found = [];
    for (let n; (n = walk.nextNode());) if (n.nodeValue.includes('://') && !n.parentNode.closest('[data-href]')) found.push(n);
    for (const n of found) {
      const v = n.nodeValue, parts = []; let at = 0, m;
      TLINK_URL.lastIndex = 0;
      while ((m = TLINK_URL.exec(v))) {
        if (m.index > at) parts.push(v.slice(at, m.index));
        parts.push(h('span', { class: 'tl', 'data-href': m[0], title: tlinkTitle(m[0]) }, m[0]));
        at = TLINK_URL.lastIndex;
      }
      if (!parts.length) continue;
      if (at < v.length) parts.push(v.slice(at));
      n.replaceWith(...parts);
    }
  }
  /* a label not known yet: the agent may have written it just now (asked again at most every 2 s) */
  if (t.miss && Date.now() - t.asked > (t.map.size ? 2000 : 10000)) askTermLinks();
}
function tlinkTitle(href) { return (/^(https?|mailto):/i.test(href) ? 'open ' : 'open with its program: ') + href; }
async function openTermLink(href) {
  if (/^(https?|mailto):/i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
  openFileLink(href);
}
/* a file on this machine, with its program; `id` = the card whose text names it, for a path from its folder */
async function openFileLink(href, id) {
  const r = await req('open_link', { path: href, id: id || null });
  if (!r || !r.ok) toast('err', (r && r.error) || 'could not open it');
  else toast('info', `opened ${(r.path || href).split('/').pop() || href}`, { ms: 2500 });
}
function closeFocus() {
  if (S.focus) send('watch', { id: null });
  edUnmount();
  S.focus = null; focusEl.hidden = true; focusEl.replaceChildren(); termEl = termIn = null; tlinks = null;
}
function termFocus() { if (termIn && document.activeElement !== termIn) termIn.focus({ preventScroll: true }); }
function updateFocusHead() {
  const r = focusEl._refs; if (!r || !S.focus) return;
  const n = S.nodes.get(S.focus), rt = S.rt.get(S.focus); if (!n) return;
  const st = rt ? rt.status : 'new';
  r.st.innerHTML = ICON[st] || ICON.new; r.st.style.color = 'var(--i2)';
  r.stx.textContent = statusText(n, rt);
  drawContext(r.ctx, rt, 0);
}
/* the terminal is as large as the window allows: by its width, by its height, up to 24px */
function fitTerm() {
  if (!termEl || !rowEls.length) return;
  const byW = (innerWidth - 80 - edRoom()) / (termCols * 0.605), byH = (innerHeight - 140) / (rowEls.length * 1.3);
  termEl.style.fontSize = termIn.style.fontSize = Math.max(10, Math.min(24, byW, byH)) + 'px';
  termEl.style.width = `calc(${termCols}ch + 22px)`;
  termEl.style.maxHeight = (innerHeight - 130) + 'px';
  // (the width above is reckoned from the font's letters: with the scratchpad beside it there is no room
  // to spare, so the window as drawn is measured, and made smaller if it does not fit)
  const win = termEl.closest('.win'), room = innerWidth - 44 - edRoom();
  if (win && win.offsetWidth > room) {
    const f = Math.max(10, parseFloat(termEl.style.fontSize) * (room - 24) / (win.offsetWidth - 24));
    termEl.style.fontSize = termIn.style.fontSize = f + 'px';
  }
  edSize();
}
addEventListener('resize', fitTerm);
function onScreen(m) {
  if (m.id !== S.focus || !termEl) return;
  if (rowEls.length !== m.rows || termCols !== m.cols) {
    termCols = m.cols; termEl.replaceChildren(); rowEls = [];
    for (let i = 0; i < m.rows; i++) { const d = h('div', { class: 'r' }, ' '); rowEls.push(d); termEl.append(d); }
    fitTerm();
  }
  for (const [i, html] of m.rowsd) if (rowEls[i]) rowEls[i].innerHTML = html || ' ';
  S.scroll = m.scroll; termMouse = !!m.mouse;
  if (!termMouse) wheelUp = 0;
  focusEl._refs.badge.hidden = !m.scroll && !wheelUp;
  if (m.rowsd.length && !termInFrame) termInFrame = requestAnimationFrame(placeTermIn);
  if (m.rowsd.length) markTermLinks();
}
/* the field stands on the cursor (once a frame at most): what an input method shows while it puts a
   letter together, and its list of candidates, belong there */
function placeTermIn() {
  termInFrame = 0;
  if (!termEl || !termIn) return;
  const c = termEl.querySelector('.cur') || termEl, a = c.getBoundingClientRect(), w = termIn.parentNode.getBoundingClientRect();
  termIn.style.transform = `translate(${Math.round(a.left - w.left)}px,${Math.round(a.top - w.top)}px)`;
}
/* letters come through the field, whole (see openFocus); keys with a name through onTermKey */
function termTyped(e) {
  if (!termIn || (e && e.isComposing)) return;
  const text = termIn.value; if (!text) return;
  termIn.value = '';
  if (S.focus) send('text', { id: S.focus, text, paste: false });
}
/* While the terminal is open the keyboard is the agent's, wherever the page thinks it is (a drag over
   the text, to select some, takes it off the field; a toast's button may hold it). Only copying what is
   selected stays the browser's (and a modifier alone moves nothing: the field taking the keyboard would
   drop the selection before ctrl+c). Before, such keys went nowhere: nothing was typed, nothing said why. */
addEventListener('keydown', e => {
  if (!termIn || focusEl.hidden || e.target === termIn) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable || !modal.hidden || menuEl || SB.id) return;   // (a field, or something over the terminal)
  if (termCopy(e) || ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph'].includes(e.key)) { e.stopPropagation(); return; }
  termFocus();
  onTermKey(e);
}, true);
addEventListener('blur', () => focusEl.classList.add('away'));
addEventListener('focus', () => focusEl.classList.remove('away'));
/* ctrl+c with something selected copies it (with nothing selected it is the agent's: interrupt), and
   ctrl+shift+c, a terminal's copy, never opens the browser's inspector over the agent. True: the key was that. */
function termCopy(e) {
  if (!((e.key === 'c' || e.key === 'C') && (e.ctrlKey || e.metaKey) && !e.altKey)) return false;
  const sel = String(getSelection());
  if (!sel && !e.shiftKey) return false;
  // (the browser copies by itself, except out of the field: that would be the field's own, empty, selection)
  if (e.shiftKey || document.activeElement === termIn) {
    e.preventDefault();
    if (sel && navigator.clipboard) navigator.clipboard.writeText(sel).catch(() => {});
  }
  return true;
}
function onTermKey(e) {
  /* nothing typed here is a shortcut of the canvas (ctrl+k cleared the agent's line and opened the
     commands of the bar under the terminal) */
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return;
  const k = e.key, mod = e.ctrlKey || e.metaKey, agent = S.nodes.get(S.focus)?.agent;
  // paste: ctrl+v, and ctrl+shift+v as in a terminal (the field's paste event sends it)
  if ((k === 'v' || k === 'V') && mod && !e.altKey) return;
  if (termCopy(e)) return;
  /* ctrl+z would "suspend" an agent's program for a shell that is not there: it stops answering and
     nothing brings it back. In Claude Code it takes back what was typed instead (its ctrl+_); a command
     card's shell still gets it */
  if ((k === 'z' || k === 'Z') && e.ctrlKey && !e.altKey && agent !== 'sh') {
    e.preventDefault();
    if (agent === 'claude') send('key', { id: S.focus, k: 'C-_' });
    return;
  }
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Dead', 'Compose', 'Process', 'Unidentified'].includes(k)) return;
  // shift+Enter is a new line, as in every box of weft. tmux sends it as a plain Enter, which Claude
  // Code takes as "send" (it sent "do that:" alone, before what was to be pasted under it); Esc+Enter
  // is its new line
  if (k === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && agent === 'claude') {
    e.preventDefault();
    send('key', { id: S.focus, k: 'M-Enter' });
    return;
  }
  const names = { Enter: 'Enter', Escape: 'Escape', Backspace: 'BSpace', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Delete: 'DC', Insert: 'IC', ' ': 'Space' };
  // (AltGr is ctrl+alt on some systems: what it types is a letter, not a chord)
  const altgr = e.getModifierState && e.getModifierState('AltGraph');
  let key = null;
  if (k === 'Tab') key = e.shiftKey ? 'BTab' : 'Tab';
  else if (names[k]) key = names[k];
  else if (/^F([1-9]|1[0-2])$/.test(k)) key = k;
  if (key) {
    if (key === 'Space' && !e.ctrlKey && !e.altKey) return;   // (a letter like any other)
    let p = '';
    if (e.ctrlKey && key !== 'BTab') p += 'C-';
    if (e.altKey) p += 'M-';
    if (e.shiftKey && key.length > 1 && !['BTab', 'Tab', 'Enter', 'Escape', 'BSpace'].includes(key)) p += 'S-';
    key = p + key;
  } else if ([...k].length === 1 && !altgr) {
    if (e.ctrlKey && /^[a-zA-Z]$/.test(k)) key = (e.altKey ? 'M-' : '') + 'C-' + k.toLowerCase();
    else if (mod) return;
    else if (e.altKey && /^[a-zA-Z0-9]$/.test(k)) key = 'M-' + k;
    else return;   // a letter: the field takes it, and termTyped sends it
  } else return;
  e.preventDefault();
  send('key', { id: S.focus, k: key });
}
