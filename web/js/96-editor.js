/* ------------------------------------------------------------ the scratchpad beside a terminal
   A dark notepad to the right of a card's terminal, opened large: loose pieces of text, not one prompt.
   Text selected in the terminal lands in it by itself, tidied (the terminal's line breaks, frames and
   markers taken out). Selecting a part, there or here, opens a ring at the pointer (openDial, `near`):
   what a model on this machine can do with that part (ollama: write.rs, engine/writing.rs), or send it
   to the card; a press beside the ring closes it. Each answer comes into the text, right under the part
   it is about, to replace it, to stay below it or to go to the card; several are asked for at once, and
   they go on while the terminal is closed.
   Each card has its own text, kept in this browser. (Loaded before 96-terminal.js, whose names it
   uses only once the page runs.) */
const ED_KEY = 'weft.editor.';
/* what a model can do with a part: [what the ring says, its hint, in: the answer's first button puts it
   in place of the part (else under it), ctx: the card's task is given along] */
const ED_DO = {
  rephrase: { label: 'rephrase', hint: 'say it clearly and naturally, every fact kept', in: true },
  shorter: { label: 'shorter', hint: 'every fact kept, the rest dropped', in: true },
  prompt: { label: 'prompt', hint: 'notes turned into a clear instruction for the agent', in: true, ctx: true },
  explain: { label: 'explain', hint: 'what it says, in plain words', ctx: true },
  answer: { label: 'answer', hint: 'your reply to the agent, each question answered', ctx: true },
  fix: { label: 'fix', hint: 'spelling, grammar and punctuation only', in: true },
  summary: { label: 'summary', hint: 'a few bullet points' },
  titles: { label: 'titles', hint: '5 title options' },
  seo: { label: 'seo', hint: 'search snippets: title (60) and description (155)' },
  pitch: { label: 'pitch', hint: '2 or 3 sentences: what, for whom, why' },
  custom: { label: 'your way', in: true },
};
/* the ring's slices, the first one to the right, the rest clockwise: always in the same place, and the
   card's terminal is on the left, so what goes there is the slice to the left */
const ED_RING = ['say', 'explain', 'answer', 'more', 'send', 'prompt', 'shorter', 'rephrase'];
const ED_MORE = ['fix', 'summary', 'titles', 'back', 'seo', 'pitch'];
const ED = { el: null, id: null, ta: null, text: '', part: null, ask: null, models: undefined, asking: null, runs: new Map(), seq: 0, lastIn: '', saveT: 0, ringT: 0 };
const edPref = (k, d) => { try { const v = localStorage.getItem(ED_KEY + k); return v == null ? d : v; } catch { return d; } };
const edSetPref = (k, v) => { try { if (v) localStorage.setItem(ED_KEY + k, v); else localStorage.removeItem(ED_KEY + k); } catch {} };
const edOpen = () => edPref('open', '1') === '1';
/* the room it takes beside the terminal (fitTerm) */
const edRoom = () => (ED.el && !ED.el.hidden ? ED.el.offsetWidth + 14 : 0);
const edTextKey = (id, what = 'text') => `${what}.${S.project.dir || location.port}.${id}`;

/* ---------------- what a terminal's rows say, as text
   `raw` is what the browser copied (one line a row), `widths` how far each of those rows reaches
   on the screen, `cols` the terminal's width, `firstRow` the whole first row when the selection
   began in its middle (its indentation is that row's). A row that reaches near the right edge was
   wrapped by the program: the next row, indented where its text starts, goes on with it. Lists,
   tables, headings and blank lines stand apart; a box's frame and the program's markers go. */
const ED_CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
const ED_LIST = /^(\s*)([-*+]|\d+[.)])\s+/;
/* a message's or a tool's marker becomes as many spaces (its next rows are indented to match), a bullet a dash */
const edUnmark = t => t.replace(/^(\s*)([⏺●⎿∴✻✽✶✳❯])( *)/, (_, a, m, b) => a + ' '.repeat(1 + b.length)).replace(/^(\s*)[•◦▪] /, '$1- ');
function cleanTerm(raw, cols, widths, firstRow) {
  const src = String(raw).replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n');
  const out = [];
  src.forEach((t0, i) => {
    const t = t0.replace(/\s+$/, ''), s = t.trim();
    const w = widths && widths.length === src.length ? widths[i] : t.length;
    // a box's top and bottom, and rules: frame, not text
    if (/^[┌└╭╰╔╚][─━═┬┴╦╩]*[┐┘╮╯╗╝]$/.test(s) || /^[─━═]{3,}$/.test(s)) return;
    // a table's rule row and cell rows: a Markdown table
    if (/^[├╠][─━═┼╬]*[┤╣]$/.test(s)) { out.push({ t: '|' + ' --- |'.repeat((s.match(/[┼╬]/g) || []).length + 1), w: 0, table: true }); return; }
    if (/^[│┃║].*[│┃║]$/.test(s) && s.length > 1) {
      const cells = s.slice(1, -1).split(/[│┃║]/).map(c => c.trim());
      if (cells.length > 1) { out.push({ t: '| ' + cells.join(' | ') + ' |', w: 0, table: true }); return; }
      out.push({ t: edUnmark(t.replace(/^(\s*)[│┃║] ?/, '$1').replace(/\s*[│┃║]$/, '')), w });
      return;
    }
    out.push({ t: edUnmark(t), w });
  });
  const lead = t => t.match(/^\s*/)[0].length;
  const startOf = t => { const m = t.match(ED_LIST); return m ? m[0].length : lead(t); };
  // the first line, selected from the middle of its row, stands where that row's text does
  if (firstRow != null && out.length && !out[0].table && src[0].trim()) {
    const fr = edUnmark(String(firstRow).replace(/\u00a0/g, ' ').replace(/\s+$/, ''));
    out[0].t = out[0].t.trim(); out[0].ind = lead(fr); out[0].start = startOf(fr);
  }
  const ind = l => (l.ind != null ? l.ind : lead(l.t));
  const start = l => (l.start != null ? l.start : startOf(l.t));
  // the indentation all rows share goes
  const cut = Math.min(...out.filter(l => l.t.trim() && !l.table).map(ind));
  if (cut > 0 && cut !== Infinity) for (const l of out) {
    l.t = l.t.slice(Math.min(cut, lead(l.t)));
    if (l.ind != null) { l.ind -= cut; l.start -= cut; }
  }
  const apart = l => !l.t.trim() || l.table || /^\s*(#|```|>|\|)/.test(l.t) || (l.start == null && ED_LIST.test(l.t));
  const wrapAt = cols ? Math.max(20, cols - 24) : 70;
  const lines = [];
  let col = 0, last = null;
  for (const l of out) {
    // a row filled to the last column: the terminal broke it there, maybe inside a word
    if (lines.length && last && cols && last.w >= cols && !last.table && !l.table && l.t) {
      lines[lines.length - 1] += l.t;
      last = l;
      continue;
    }
    if (lines.length && last && last.t.trim() && !last.table && !apart(l) && last.w >= wrapAt && ind(l) === col) {
      const a = lines[lines.length - 1], b = l.t.trim();
      lines[lines.length - 1] = a + (ED_CJK.test(a.slice(-1)) && ED_CJK.test(b[0]) ? '' : ' ') + b;
    } else {
      lines.push(l.ind != null ? ' '.repeat(Math.max(0, l.ind)) + l.t : l.t);
      col = start(l);
    }
    last = l;
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* what a model wrapped around its answer though told not to */
function cleanOut(s) {
  let t = String(s).trim();
  const f = t.match(/^```[\w-]*\n([\s\S]*?)\n?```$/);
  if (f) t = f[1].trim();
  for (const [a, b] of [['"', '"'], ['“', '”'], ['„', '“']]) {
    if (t.length > 1 && t.startsWith(a) && t.endsWith(b) && !t.slice(1, -1).includes(a) && !t.slice(1, -1).includes(b)) t = t.slice(1, -1).trim();
  }
  return t;
}

/* ---------------- the text
   An editable field with a `div` a line (the browser makes them, and its ctrl+z covers what weft puts
   in: everything goes in through `insertText`). Places in it are counted in characters of `edDoc().text`:
   a part, an answer's place. A `<br>` at the end of a line is only the browser's hold for an empty one. */
function edDoc(root = ED.ta) {
  const lines = []; let text = '';
  const open = el => { if (lines.length) text += '\n'; lines.push({ el, s: text.length, e: text.length, nodes: [] }); return lines[lines.length - 1]; };
  const walk = (at, line) => {
    for (const c of at.childNodes) {
      if (c.nodeType === 3) {
        if (!line) line = open(null);
        line.nodes.push({ n: c, s: text.length, e: text.length + c.data.length });
        text += c.data.replace(/\u00a0/g, ' ');
      } else if (c.nodeName === 'BR') {
        if (!line) line = open(null);
        if (c.nextSibling && !/^(DIV|P)$/.test(c.nextSibling.nodeName)) text += '\n';
      } else if (/^(DIV|P)$/.test(c.nodeName)) { walk(c, open(c)); line = null; }
      else { if (!line) line = open(null); walk(c, line); }
      if (line) line.e = text.length;
    }
    if (line) line.e = text.length;
  };
  walk(root, null);
  if (!lines.length) open(null);
  return { text, lines };
}
/* a place in the field as the browser says it (a node and an offset in it), and back */
function edPoint(d, at) {
  const l = d.lines.find(x => at <= x.e) || d.lines[d.lines.length - 1];
  const t = l.nodes.find(x => at <= x.e) || l.nodes[l.nodes.length - 1];
  return t ? [t.n, Math.max(0, Math.min(at - t.s, t.n.data.length))] : [l.el || ED.ta, 0];
}
function edOffset(d, node, off) {
  if (node.nodeType === 3) { for (const l of d.lines) { const t = l.nodes.find(x => x.n === node); if (t) return t.s + off; } return 0; }
  const child = node.childNodes[off];
  if (!child) { const l = node === ED.ta ? null : d.lines.find(x => x.el === node); return l ? l.e : d.text.length; }
  const l = d.lines.find(x => x.el && (x.el === child || x.el === node)) || d.lines.find(x => x.nodes.some(t => t.n === child));
  if (!l) return d.text.length;
  const t = l.nodes.find(x => x.n === child);
  return t ? t.s : l.el === node && off ? l.e : l.s;
}
function edRange(d, s, e) {
  const r = document.createRange();
  r.setStart(...edPoint(d, s)); r.setEnd(...edPoint(d, e));
  return r;
}
/* what is selected in it, null when that is nothing (or elsewhere) */
function edSel(d) {
  const sel = getSelection();
  if (!ED.ta || !sel.rangeCount || !ED.ta.contains(sel.anchorNode) || !ED.ta.contains(sel.focusNode)) return null;
  const r = sel.getRangeAt(0);
  return { s: edOffset(d, r.startContainer, r.startOffset), e: edOffset(d, r.endContainer, r.endOffset) };
}
/* without the blanks around it (a triple click takes the line's end along) */
function edTrim(text, p) {
  let { s, e } = p;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return { s, e };
}
/* the paragraph at a place; between two, the one before */
function edPara(text, at) {
  const lines = text.split('\n'), full = i => i >= 0 && i < lines.length && lines[i].trim();
  let a = text.slice(0, at).split('\n').length - 1;
  while (a > 0 && !full(a)) a--;
  let b = a;
  while (full(a - 1)) a--;
  while (full(b + 1)) b++;
  const s = lines.slice(0, a).reduce((n, l) => n + l.length + 1, 0);
  return edTrim(text, { s, e: s + lines.slice(a, b + 1).join('\n').length });
}
/* the part, or the paragraph the cursor is in */
function edPart() {
  const d = edDoc(), p = edSel(d);
  if (!p) return null;
  const t = p.s === p.e ? edPara(d.text, p.s) : edTrim(d.text, p);
  return t.s === t.e ? null : t;
}
/* where a place from before an edit is now: the edit is what differs between the two texts */
function edShift(a, b, p) {
  const max = Math.min(a.length, b.length);
  let i = 0, j = 0;
  while (i < max && a[i] === b[i]) i++;
  while (j < max - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const end = a.length - j, by = b.length - a.length;   // (a[i..end] became b[i..end + by])
  const s = p.s >= end ? p.s + by : p.s <= i ? p.s : end + by;
  const e = p.e <= i ? p.e : p.e >= end ? p.e + by : i;
  return s > e ? { s: e, e } : { s, e };
}
/* text into it at a place, so that ctrl+z there takes back exactly that */
function edInsert(s, e, text) {
  const d = edDoc(), sel = getSelection();
  ED.ta.focus({ preventScroll: true });
  sel.selectAllChildren(ED.ta); sel.collapseToStart();   // (ends what is being typed: it stays when this is taken back)
  const r = edRange(d, s, e);
  sel.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
  document.execCommand('insertText', false, text);
  edChanged();
}
/* after every change, whoever made it: the answers' places follow the text */
function edChanged() {
  if (!ED.ta) return;
  const text = edDoc().text;
  if (text === ED.text) return;
  for (const x of [...edRuns(), ED.ask, ED.part].filter(Boolean)) Object.assign(x, edShift(ED.text, text, x));
  ED.text = text;
  ED.ta.classList.toggle('empty', !text);
  edPlace();
  clearTimeout(ED.saveT); ED.saveT = setTimeout(edFlush, 400);
}
function edFlush() {
  clearTimeout(ED.saveT);
  if (ED.ta && ED.id) { edSetPref(edTextKey(ED.id), ED.text); edKeepRuns(ED.id); }
}

/* ---------------- the panel */
function edMount(id) {
  // (another card's terminal was open: its text is saved under its own card first)
  if (ED.el) edUnmount();
  const n = S.nodes.get(id);
  ED.id = id; ED.lastIn = ''; ED.text = edPref(edTextKey(id), '');
  const ta = h('div', { id: 'edta', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true', class: ED.text ? '' : 'empty',
    'aria-label': `Scratchpad beside ${n.name}`,
    'data-ph': `Loose notes beside ${n.name}.\n\nSelect text in the terminal: it lands here, tidied.\nSelect any part of it: a ring opens with what can be done with that part.` },
  ED.text.split('\n').map(l => h('div', {}, l || h('br'))));
  ta.addEventListener('input', edChanged);
  ta.addEventListener('keydown', edKey);
  // plain text only, whatever it is copied from or to
  ta.addEventListener('beforeinput', e => { if (/^format/.test(e.inputType)) e.preventDefault(); });
  ta.addEventListener('paste', e => { e.preventDefault(); const t = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'); if (t) document.execCommand('insertText', false, t); });
  for (const k of ['copy', 'cut']) ta.addEventListener(k, e => {
    const d = edDoc(), p = edSel(d); if (!p || p.s === p.e) return;
    e.preventDefault(); e.clipboardData.setData('text/plain', d.text.slice(p.s, p.e));
    if (k === 'cut') document.execCommand('delete');
  });
  ta.addEventListener('dragstart', e => e.preventDefault());
  ta.addEventListener('drop', e => { e.preventDefault(); const t = e.dataTransfer.getData('text/plain'); if (t) edInsert(ED.text.length, ED.text.length, edGlue() + t); });
  /* a part selected with the mouse opens the ring where the button is let go (wherever that is; a double
     click waits a moment, as a third one may follow) */
  ta.addEventListener('mousedown', e => {
    clearTimeout(ED.ringT);
    if (e.button !== 0) return;
    // (pressed on what is still selected, the browser would take it for dragging that text away)
    if (e.detail === 1 && !e.shiftKey) getSelection().removeAllRanges();
    addEventListener('mouseup', ev => { ED.ringT = setTimeout(() => edSelected(ev.clientX, ev.clientY), ev.detail > 1 ? 280 : 0); }, { once: true, capture: true });
  });
  const model = h('button', { class: 'btn sm dim edm', title: 'the model on this machine that writes, and how', onclick: edMenu }, 'asking ollama…');
  const note = h('span', { class: 'ednote' });
  const cards = h('div', { class: 'edcards' });
  const pad = h('div', { class: 'edpad' }, ta, cards);
  // (a press under the last line is a press into the text)
  pad.addEventListener('mousedown', e => { if (e.target === pad) edCaret(ED.text.length); });
  const el = h('div', { id: 'ed', class: 'chamf' },
    h('div', { class: 'edh' }, h('span', { class: 'edt' }, 'scratchpad'), h('span', { class: 'sp' }), model,
      h('button', { class: 'ib', 'aria-label': 'Hide the scratchpad', title: 'hide the scratchpad', html: ICON.x, onclick: () => edToggle(false) })),
    pad, h('div', { class: 'edf' }, note));
  // (the keyboard stays where it is when a button here is pressed: off the text, what is typed next goes to the agent)
  el.addEventListener('mousedown', e => { if (!e.target.closest('#edta,.edhow,.edout')) e.preventDefault(); });
  ED.el = el; ED.ta = ta; ED.parts = { model, note, cards, pad };
  el.hidden = !edOpen();
  edNote('');
  edLoadRuns(id);
  edModels();
  return el;
}
function edUnmount() {
  closeDial(); clearTimeout(ED.ringT);
  edFlush();
  for (const r of edRuns()) r.el = null;
  ED.el = ED.ta = ED.id = ED.parts = ED.ask = ED.part = null; ED.text = '';
  edPaint();
}
function edToggle(on) {
  if (!ED.el) return;
  closeDial();
  ED.el.hidden = !on; edSetPref('open', on ? '1' : '0');
  const b = focusEl.querySelector('.edbtn'); if (b) b.setAttribute('aria-pressed', String(on));
  fitTerm();
  if (on) { edSize(); if (!ED.models) edModels(); }
  termFocus();
}
/* as tall as the terminal's window, never smaller than a useful box */
function edSize() {
  if (!ED.el || ED.el.hidden) return;
  const win = focusEl.querySelector('.win'); if (!win) return;
  ED.el.style.height = Math.min(innerHeight - 40, Math.max(win.offsetHeight, 460)) + 'px';
  edPlace();
}
function edCaret(at) {
  ED.ta.focus({ preventScroll: true });
  const r = edRange(edDoc(), at, at);
  getSelection().collapse(r.startContainer, r.startOffset);
}
function edKey(e) {
  e.stopPropagation();   // (nothing typed here is a shortcut of the canvas, nor goes to the agent)
  if (e.isComposing) return;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    const p = edPart();
    if (p) edSend(ED.text.slice(p.s, p.e), p); else edNote('nothing to send: put the cursor into a paragraph, or select a part', 'err');
  } else if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    const p = edPart(); if (!p) return;
    const r = edRange(edDoc(), p.s, p.e), b = [...r.getClientRects()].pop();
    getSelection().setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
    if (b) edRing(b.right, b.bottom, p, { keys: true });
  } else if (e.key === 'Escape') { e.preventDefault(); if (menuEl) closeMenu(); else termFocus(); }
}

/* ---------------- the ring on a part */
function edSelected(x, y) {
  if (!ED.ta || ED.el.hidden) return;
  const d = edDoc(), sel = edSel(d); if (!sel || sel.s === sel.e) return;
  const p = edTrim(d.text, sel);
  if (p.s < p.e) edRing(x, y, p);
}
/* `from`: the part was selected in the terminal (the slice to the left copies it then: sending the card
   its own words back helps nobody). `keys`: opened from the keyboard. */
function edRing(x, y, part, { from = false, keys = false, more = false } = {}) {
  const n = S.nodes.get(ED.id); if (!n) return;
  const words = (ED.text.slice(part.s, part.e).match(/\S+/g) || []).length;
  // (null: none to ask; undefined: not known yet, the answer waits for it)
  const off = ED.models === null ? 'no model to ask: ollama is not running, or has none' : '';
  if (off) edModels();
  const opt = k => (k === 'say' ? { key: k, label: 'say\u2026', hint: 'say what should happen with it', off }
    : k === 'more' ? { key: k, label: 'more', hint: 'fix, summary, titles, seo, pitch' }
      : k === 'back' ? { key: k, label: 'back', hint: 'the first ring' }
        : k === 'send' ? (from ? { key: 'copy', label: 'copy', hint: 'the tidied text, to the clipboard' } : { key: k, label: 'send to cli', hint: `to ${n.name}, as the bar would` })
          : { key: k, label: ED_DO[k].label, hint: ED_DO[k].hint, off });
  ED.part = { ...part }; edPaint();
  openDial(x, y, (more ? ED_MORE : ED_RING).map(opt), (o, ev) => {
    const p = ED.part; ED.part = null; edPaint();
    // (a press on the dark around the terminal closes the ring, not the terminal with it)
    if (!o && ev && ev.target === focusEl) ev.stopImmediatePropagation();
    if (!o || !p || !ED.ta) return;
    const text = ED.text.slice(p.s, p.e);
    if (o.key === 'more' || o.key === 'back') return edRing(x, y, p, { from, keys, more: o.key === 'more' });
    // (the cursor goes behind the part: still selected, the next letter would write over it)
    if (!from) edCaret(p.e);
    if (o.key === 'send') edSend(text, p);
    else if (o.key === 'copy') edCopy(text);
    else if (o.key === 'say') edAsk(p);
    else edRun(o.key, p);
  }, null, { keys, cap: (words === 1 ? 'this word' : `these ${words} words`) + (keys ? ' \u00b7 arrows, enter' : '') });
}
const edCopy = text => navigator.clipboard && navigator.clipboard.writeText(text).then(() => toast('info', 'copied', { ms: 1500 }));

/* ---------------- a selection in the terminal lands here, and has the ring too */
const edGlue = () => (!ED.text || ED.text.endsWith('\n\n') ? '' : ED.text.endsWith('\n') ? '\n' : '\n\n');
function edTake(x, y) {
  if (!ED.el || ED.el.hidden || !termEl || edPref('take', '1') !== '1') return;
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const rg = sel.getRangeAt(0).cloneRange();
  if (!termEl.contains(rg.startContainer) || !termEl.contains(rg.endContainer)) return;
  const raw = String(sel);
  // (a double click picks one word: that is for copying, not for the scratchpad)
  if (raw.trim().length < 3 || (!/\s/.test(raw.trim()) && raw.trim().length < 24)) return;
  const rowOf = n => (n.nodeType === 1 ? n : n.parentNode).closest('.r');
  const a = rowEls.indexOf(rowOf(rg.startContainer)), b = rowEls.indexOf(rowOf(rg.endContainer));
  const widths = a >= 0 && b >= a ? rowEls.slice(a, b + 1).map(r => r.textContent.replace(/\s+$/, '').length) : null;
  // (begun in the middle of its row: that row says how far in its text stands)
  let firstRow = null;
  if (a >= 0) { const pre = document.createRange(); pre.setStart(rowEls[a], 0); pre.setEnd(rg.startContainer, rg.startOffset); if (pre.toString().length) firstRow = rowEls[a].textContent; }
  const text = cleanTerm(raw, termCols, widths, firstRow);
  if (!text) return;
  // (the same again: it is there already, the ring is for that one)
  const was = text === ED.lastIn ? ED.text.lastIndexOf(text) : -1;
  let s = was;
  if (was < 0) {
    ED.lastIn = text;
    const glue = edGlue();
    s = ED.text.length + glue.length;
    edInsert(ED.text.length, ED.text.length, glue + text);
    ED.parts.pad.scrollTop = ED.parts.pad.scrollHeight;
    ED.el.classList.add('got'); clearTimeout(ED.gotT); ED.gotT = setTimeout(() => ED.el && ED.el.classList.remove('got'), 700);
    // what was selected stays selected: ctrl+c copies it (without it, it would interrupt the agent), and
    // any other key goes to the agent as before
    ED.ta.blur(); sel.removeAllRanges(); sel.addRange(rg);
  }
  edRing(x, y, { s, e: s + text.length }, { from: true });
}

/* ---------------- what stands in the text under its part: an answer, or the question what to do
   The line a part ends on is pushed down by as much as its boxes are high, and they lie in that gap. */
const edRuns = (id = ED.id) => ED.runs.get(id) || [];
function edPlace() {
  if (!ED.ta || ED.el.hidden) return;
  const d = edDoc(), pad = ED.parts.pad, top = pad.getBoundingClientRect().top - pad.scrollTop;
  const boxes = [...edRuns(), ED.ask].filter(x => x && x.el).sort((a, b) => a.e - b.e);
  const gap = new Map();
  for (const x of boxes) { const i = d.lines.findIndex(l => x.e <= l.e), at = i < 0 ? d.lines.length - 1 : i; gap.set(at, [...(gap.get(at) || []), x]); }
  // (the heights first, then every line's gap, then where the boxes go: two layouts, however many there are)
  const high = new Map(boxes.map(x => [x, x.el.offsetHeight]));
  const want = new Map([[ED.ta, 0]]);
  for (const l of d.lines) if (l.el) want.set(l.el, 0);
  const sum = xs => xs.reduce((n, x) => n + high.get(x) + 6, 6);
  for (const [i, xs] of gap) {
    // (a line without an element of its own, the first one after everything was deleted: the next makes room)
    const l = d.lines[i], next = d.lines[i + 1];
    want.set(l.el || (next && next.el) || ED.ta, l.el ? sum(xs) : -sum(xs));
  }
  for (const [el, n] of want) {
    const v = el === ED.ta ? ['paddingBottom', n ? 14 - n + 'px' : ''] : n < 0 ? ['marginTop', -n + 'px'] : ['marginBottom', n ? n + 'px' : ''];
    if (el !== ED.ta && el.style.marginTop && v[0] !== 'marginTop') el.style.marginTop = '';
    if (el.style[v[0]] !== v[1]) el.style[v[0]] = v[1];
  }
  for (const [i, xs] of gap) {
    const l = d.lines[i], r = l.el ? l.el.getBoundingClientRect() : [...edRange(d, l.s, l.e).getClientRects()].pop();
    let y = (r ? r.bottom : pad.getBoundingClientRect().top + 34) - top + 6;
    for (const x of xs) { x.el.style.top = Math.round(y) + 'px'; y += high.get(x) + 6; }
  }
  edPaint(d);
}
/* the parts, shown in the text: the one the ring or the question is about, those a model works on, those answered */
const ED_HL = typeof Highlight === 'function' && globalThis.CSS && CSS.highlights ? CSS.highlights : null;
function edPaint(d = ED.ta && edDoc()) {
  if (!ED_HL) return;
  const set = (k, xs) => { const rs = d ? xs.filter(x => x && x.s < x.e).map(x => edRange(d, x.s, x.e)) : []; if (rs.length) ED_HL.set(k, new Highlight(...rs)); else ED_HL.delete(k); };
  const runs = ED.ta ? edRuns() : [];
  set('ed-work', runs.filter(r => !r.done)); set('ed-ready', runs.filter(r => r.done && !r.err)); set('ed-part', [ED.part, ED.ask]); set('ed-new', [ED.fresh]);
}
/* what was just put in or sent, lit for a moment (no animation: see 00-base.css) */
function edFlash(p) { ED.fresh = p; edPaint(); clearTimeout(ED.freshT); ED.freshT = setTimeout(() => { ED.fresh = null; if (ED.ta) edPaint(); }, 900); }
function edBox(x, cls, ...kids) {
  if (!x.el) { x.el = h('div', { class: 'edc' }); ED.parts.cards.append(x.el); }
  x.el.className = 'edc ' + cls;
  x.el.replaceChildren(...nn(kids));
  return x.el;
}

/* ---------------- "say…": the person's own instruction, the last ones a click away */
const edSaid = () => { try { return JSON.parse(edPref('said', '[]')); } catch { return []; } };
function edAsk(p) {
  edAskEnd();
  const a = ED.ask = { ...p };
  const go = how => { how = how.trim(); if (!how) return; edSetPref('said', JSON.stringify([how, ...edSaid().filter(x => x !== how)].slice(0, 4))); const at = { s: a.s, e: a.e }; edAskEnd(); edRun('custom', at, how); };
  const inp = h('input', { class: 'edhow', type: 'text', spellcheck: 'false', placeholder: 'what should happen with it?  ⏎', 'aria-label': 'What should happen with the selected part',
    onkeydown: e => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); go(inp.value); } else if (e.key === 'Escape') { e.preventDefault(); edAskEnd(); edCaret(a.e); } },
    // (a press elsewhere closes it, unless something is written in it)
    onblur: () => { if (ED.ask === a && !inp.value.trim() && document.hasFocus()) edAskEnd(); } });
  const last = edSaid();
  edBox(a, 'edsay', inp, last.length ? h('div', { class: 'edcf' }, last.map(t => h('button', { class: 'btn sm dim', title: t, onmousedown: e => e.preventDefault(), onclick: () => go(t) }, t.length > 34 ? t.slice(0, 33) + '…' : t))) : null);
  edPlace();
  inp.focus({ preventScroll: true }); edShow(a);
}
function edAskEnd() { const a = ED.ask; if (!a) return; ED.ask = null; if (a.el) a.el.remove(); edPlace(); }
/* a box in sight: the pad scrolls by what is missing */
function edShow(x) {
  const pad = ED.parts.pad, a = x.el.getBoundingClientRect(), b = pad.getBoundingClientRect();
  if (a.bottom > b.bottom - 8) pad.scrollTop += Math.min(a.bottom - b.bottom + 12, a.top - b.top);
  else if (a.top < b.top) pad.scrollTop += a.top - b.top - 12;
}

/* ---------------- a model at work on a part */
async function edRun(action, p, how = '') {
  const n = S.nodes.get(ED.id), what = ED_DO[action];
  const text = ED.text.slice(p.s, p.e);
  const context = what.ctx && n ? `A coding agent's card "${n.name}". Its task: ${String(n.prompt || '').slice(0, 1500)}` : '';
  const job = `w${++ED.seq}.${Date.now().toString(36)}`;
  const run = { job, card: ED.id, action, how, label: how || what.label, s: p.s, e: p.e, out: '', t0: Date.now(), secs: 0, model: edModel(), phase: 'ask', done: false, err: '' };
  ED.runs.set(ED.id, [...edRuns(), run]);
  edDrawRun(run); edShow(run);
  if (!run.model) { await ED.asking; run.model = edModel(); if (run.done) return; }
  req('write', { job, model: run.model, action, text, how, context, think: edPref('think', '0') === '1' }).then(r => {
    if (run.done) return;
    if (!r || !r.ok) return edEnd(run, (r && r.error) || 'weft did not answer');
    run.model = r.model;
    if (r.note) edNote(r.note, 'warn');
    edDrawRun(run);
  });
}
function onWrite(m) {
  const run = [...ED.runs.values()].flat().find(r => r.job === m.job);
  if (!run || run.done) return;
  if (m.phase) { run.phase = m.phase; if (m.n) run.thought = m.n; }
  if (m.delta) { run.out += m.delta; run.phase = 'write'; }
  if (m.done) { run.stats = m.stats || {}; return edEnd(run); }
  if (m.error) return edEnd(run, m.error);
  edDrawRun(run);
}
function edEnd(run, err = '') {
  run.done = true; run.err = err; run.out = cleanOut(run.out); run.secs = Math.round((Date.now() - run.t0) / 1000);
  if (ED.ta && ED.id === run.card) return edDrawRun(run), edKeepRuns(run.card);
  edKeepRuns(run.card);
  const n = S.nodes.get(run.card);
  if (n) toast(err ? 'err' : 'info', err ? `${run.label} in the scratchpad of ${n.name}: ${err}` : `${run.label} is ready in the scratchpad of ${n.name}`, { ms: 9000, action: { label: 'open', run: () => { edSetPref('open', '1'); openFocus(run.card); } } });
}
/* the connection to weft is gone, and with it what was being written on it */
function edLost() { for (const r of [...ED.runs.values()].flat()) if (!r.done) edEnd(r, 'the connection to weft was lost'); }
function edDrop(run) {
  if (!run.done) { run.done = true; send('write_stop', { job: run.job }); }
  ED.runs.set(run.card, edRuns(run.card).filter(r => r !== run));
  if (run.el) run.el.remove();
  edKeepRuns(run.card); edPlace();
}
/* answers nobody decided on yet are there again after a reload (a job still at work is gone with the page) */
function edKeepRuns(id) {
  const keep = edRuns(id).filter(r => r.done && r.out).map(({ action, label, s, e, out, model, secs }) => ({ action, label, s, e, out, model, secs }));
  edSetPref(edTextKey(id, 'answers'), keep.length ? JSON.stringify(keep) : '');
}
function edLoadRuns(id) {
  if (!ED.runs.has(id)) {
    let l = []; try { l = JSON.parse(edPref(edTextKey(id, 'answers'), '[]')); } catch {}
    ED.runs.set(id, l.map(r => ({ ...r, card: id, job: `k${++ED.seq}`, done: true, err: '', t0: 0 })));
  }
  for (const r of edRuns(id)) { r.el = null; edDrawRun(r); }
}
const edSecs = s => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);
function edDrawRun(run) {
  if (!ED.ta || ED.id !== run.card) return;
  const short = (run.model || '').split(':')[0], what = ED_DO[run.action] || ED_DO.custom;
  const secs = run.done ? run.secs : Math.round((Date.now() - run.t0) / 1000);
  const st = run.err ? run.err : run.done ? `${short} \u00b7 ${edSecs(secs)}` : ({
    ask: 'asking', wait: 'waits for ollama', load: 'reading the model into memory, a minute or two',
    think: `thinking${run.thought ? `, ${run.thought} characters` : ''}`, write: 'writing',
  }[run.phase] || '') + `\u2026 ${edSecs(secs)}`;
  const pad = ED.parts.pad.getBoundingClientRect(), b0 = run.el && run.el.getBoundingClientRect(), seen = b0 && b0.bottom <= pad.bottom + 2 && b0.bottom > pad.top;
  const state = run.err ? 'edbad' : run.done ? 'edready' : 'edwork';
  // (built once a state, then only its words change: built anew with every word, "stop" was gone from
  // under the pointer between the press and the click)
  if (!run.el || !run.el.classList.contains(state)) {
    const btn = (label, tip, fn, pri) => h('button', { class: 'btn sm' + (pri ? ' pri' : ' dim'), title: tip, onclick: fn }, label);
    const put = btn('replace', 'put it in place of that part (ctrl+z takes it back)', () => edPut(run, true), what.in);
    const below = btn('keep below', 'put it into the text, under that part', () => edPut(run, false), !what.in);
    edBox(run, state,
      h('div', { class: 'edch' }, h('span', { class: 'edl', title: run.label }, run.label), h('span', { class: 'edst' }), h('span', { class: 'sp' }),
        run.done ? h('button', { class: 'ib', 'aria-label': 'Drop this answer', title: 'drop it', html: ICON.x, onclick: () => edDrop(run) })
          : btn('stop', 'stop it: what is written so far stays', () => edStop(run))),
      h('div', { class: 'edout', hidden: true }),
      run.done && run.out ? h('div', { class: 'edcf' }, what.in ? [put, below] : [below, put],
        btn('send to cli', `to ${(S.nodes.get(run.card) || {}).name || 'the card'}, as the bar would`, () => { edSend(run.out); edDrop(run); }),
        btn('copy', 'to the clipboard', () => edCopy(run.out)))
        : run.err ? h('div', { class: 'edcf' }, btn('again', 'ask once more', () => { edDrop(run); edRun(run.action, { s: run.s, e: run.e }, run.how); })) : null);
  }
  run.el.querySelector('.edst').textContent = st;
  // (while it comes the end is shown, unless the person scrolled up in it; whole, it begins at its beginning)
  const out = run.el.querySelector('.edout'), low = out.scrollTop + out.clientHeight >= out.scrollHeight - 4;
  out.hidden = !run.out; if (out.textContent !== run.out) out.textContent = run.out;
  if (low && !run.done) out.scrollTop = out.scrollHeight;
  edPlace();
  if (seen) edShow(run);
  clearTimeout(run.t); if (!run.done) run.t = setTimeout(() => !run.done && edDrawRun(run), 1000);
}
function edStop(run) {
  if (!run.out) return edDrop(run);
  send('write_stop', { job: run.job });
  edEnd(run);
}
/* an answer into the text: in place of its part, or as a paragraph of its own under it */
function edPut(run, inPlace) {
  const { s, e, out } = run;
  edDrop(run);
  if (inPlace) { edInsert(s, e, out); return edFlash({ s, e: s + out.length }); }
  // (the part may end inside its line: the answer comes after the whole line, a blank line on either side)
  const i = ED.text.indexOf('\n', e), end = i < 0 ? ED.text.length : i, next = ED.text.slice(end + 1).split('\n')[0];
  const pre = ED.text.slice(0, end).trim() ? '\n\n' : '';
  edInsert(end, end, pre + out + (next.trim() ? '\n' : ''));
  edFlash({ s: end + pre.length, e: end + pre.length + out.length });
}

/* ---------------- the models ollama has, and how they work */
const edModel = () => { const l = ED.models || [], want = edPref('model', ''); return l.some(m => m.name === want) ? want : l.length ? l[0].name : ''; };
function edModels() { return (ED.asking = edAskModels()); }
async function edAskModels() {
  const p = ED.parts; if (!p) return;
  const r = await req('write_models', {}, 15000);
  if (ED.parts !== p) return;
  ED.models = r && r.ok && (r.models || []).length ? r.models : null;
  ED.loaded = new Set((r && r.loaded) || []);
  p.model.textContent = ED.models ? edModel().split(':')[0] + ' \u25be' : 'no model';
  if (!ED.models) return edNote((r && r.error) || (r && r.ok ? 'ollama has no models: ollama pull qwen4:35b-a3b' : 'ollama is not running'), 'err');
  if ((r.busy || []).length) edNote(`${r.busy.map(b => b.card).join(', ')} ${r.busy.length > 1 ? 'work' : 'works'} with ${r.busy[0].model}: an answer waits between its requests`, 'warn');
  else if (p.note.classList.contains('err')) edNote('');
}
function edMenu(e) {
  const b = e.currentTarget.getBoundingClientRect(), think = edPref('think', '0') === '1', take = edPref('take', '1') === '1';
  if (!ED.models) edModels();
  popup([{ cap: 'writes with' },
    ...(ED.models || []).map(m => ({ label: m.name, k: m.name === edModel() ? '✓' : ' ', hint: (ED.loaded.has(m.name) ? 'in memory' : '') || (m.size ? `${(m.size / 1e9).toFixed(0)} GB` : ''),
      run: () => { edSetPref('model', m.name); ED.parts.model.textContent = edModel().split(':')[0] + ' \u25be'; } })),
    ...(ED.models ? [] : [{ label: 'ask ollama again', k: ' ', run: edModels }]),
    { sep: true },
    { label: 'let it think first', k: think ? '✓' : ' ', hint: 'better, much slower', run: () => edSetPref('think', think ? '0' : '1') },
    { label: 'take what I select in the terminal', k: take ? '✓' : ' ', run: () => edSetPref('take', take ? '0' : '1') },
  ], b.left, b.bottom + 4);
}
const ED_HINT = 'select a part \u00b7 tab: paragraph \u00b7 ctrl+enter: send';
function edNote(t, kind = '') {
  if (!ED.parts) return;
  const el = ED.parts.note;
  el.textContent = t || ED_HINT; el.title = t || 'select a part: a ring opens with what can be done with it \u00b7 tab: the ring on the paragraph the cursor is in \u00b7 ctrl+enter: that paragraph, or the part, goes to the card'; el.className = 'ednote' + (kind ? ' ' + kind : '');
  clearTimeout(ED.noteT); if (t && kind !== 'err') ED.noteT = setTimeout(() => edNote(''), 12000);
}

/* ---------------- a part to the card, as the bar sends */
function edSend(text, p) {
  const card = S.nodes.get(ED.id); text = text.trim();
  if (!text || !card) return;
  const n = hostOf(card);
  if (!sendAnswers(n.id, text)) {
    if (busyAgent(n)) queueStep(n, text);
    else send('send', { id: n.id, text, mode: 'auto' });
  }
  toast('info', `sent to ${n.name}`, { ms: 2500 });
  if (p) edFlash({ s: p.s, e: p.e });
}
