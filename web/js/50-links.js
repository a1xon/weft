/* ------------------------------------------------------------ runtime messages (coalesced per frame) */
const dirtyRt = new Set(); let rtFrame = 0;
function queueRt(m) {
  S.rt.set(m.id, m);
  dirtyRt.add(m.id);
  if (!rtFrame) rtFrame = requestAnimationFrame(() => {
    rtFrame = 0;
    for (const id of dirtyRt) renderRt(id);
    dirtyRt.clear();
    renderTicker(); updateKanbanLinks();
  });
}
const prevStatus = new Map();
function renderRt(id) {
  const r = S.rt.get(id), n = S.nodes.get(id);
  if (r && n) {
    const was = prevStatus.get(id); prevStatus.set(id, r.status);
    if (was && was !== r.status && hasPing(n) && ['done', 'failed', 'attention', 'blocked'].includes(r.status) && !['done', 'failed'].includes(was)) notifyPing(n, r);
    if (r.status === 'attention' && was !== 'attention') {
      const gate = isGate(kindOf(n)), q = (r.issue || '').trim().split('\n')[0];
      toast('warn', gate ? `${n.name} is waiting for you.` : q ? `${n.name} asks you: ${q.length > 90 ? q.slice(0, 89) + '\u2026' : q}` : `${n.name} waits at a dialog.`,
        { ms: 12000, action: gate ? { label: 'review', run: () => { select([id]); centerOn(id); } } : { label: q ? 'answer' : 'show', run: () => showPlea(id) } });
    }
  }
  renderNode(id);
  renderEtaTop();
  if (SB.id === id) renderShotbox();
  if (r && n && n.takeover) drawHands();
  for (const e of S.edges.values()) if (e.from === id || e.to === id) styleEdge(e);
  updateJunction(id);
  for (const e of outgoing(id)) updateJunction(e.to);
  if (S.sel.has(id)) { renderOmni(); renderQueue(); }
  if (S.fly && S.fly.id === id) updateFlyLive();
  if (RD.id === id) updateReaderLive();
  if (S.focus === id) updateFocusHead();
}
function renderTicker() {
  const c = { busy: 0, starting: 0, attention: 0, waiting: 0, done: 0, failed: 0, blocked: 0 };
  for (const [id, r] of S.rt) { const n = S.nodes.get(id); if (kindOf(n) === 'note') continue; if (r.status in c) c[r.status]++; }
  const work = c.busy + c.starting;
  const chips = nn([
    work ? h('span', { class: 'tk am wk', title: 'show the next card that is working', onclick: nextWorking }, h('b', {}, work), ' working') : null,
    c.waiting ? h('span', { class: 'tk', title: 'waiting for the cards before them' }, h('b', {}, c.waiting), h('span', { class: 'tn' }, ' waiting')) : null,
    c.attention ? h('span', { class: 'tk vi', title: c.attention > 1 ? 'show the next card that needs you' : 'show the card that needs you', onclick: nextNeedy },
      h('b', {}, c.attention), c.attention > 1 ? ' need you' : ' needs you') : null,
    c.blocked ? h('span', { class: 'tk rd' }, h('b', {}, c.blocked), ' blocked') : null,
    c.failed ? failedChip(c.failed) : null,
    readyChip(),
    c.done ? h('span', { class: 'tk gr', title: 'done' }, h('b', {}, c.done), h('span', { class: 'tn' }, ' done')) : null,
  ]);
  // (it is asked after every update of a working card: the top bar is drawn again only when a chip changed)
  const tick = $('#tick'), key = chips.map(x => x.outerHTML).join('');
  if (tick._key === key) return;
  tick._key = key;
  tick.replaceChildren(...chips);
  drawTitle();
  fitTop();
}
/* the "working" and "needs you" chips step through their cards, in reading order (top to bottom, left to right) */
const lastShown = {};
function stepThrough(key, statuses, show) {
  const ids = [...S.rt.entries()].filter(([id, r]) => statuses.includes(r.status) && S.nodes.has(id) && kindOf(S.nodes.get(id)) !== 'note')
    .map(([id]) => S.nodes.get(id)).sort((a, b) => a.y - b.y || a.x - b.x).map(n => n.id);
  if (!ids.length) return;
  show(lastShown[key] = ids[(ids.indexOf(lastShown[key]) + 1) % ids.length]);
}
const nextWorking = () => stepThrough('work', ['busy', 'starting'], id => { select([id]); centerOn(id); });
const nextNeedy = () => stepThrough('needs', ['attention'], showPlea);
setInterval(() => {
  if (document.hidden) return;
  for (const [id, n] of S.nodes) {
    const r = S.rt.get(id);
    if (r && ['busy', 'done', 'failed'].includes(r.status)) { const el = nodeEls.get(id); if (el) el.stx.textContent = statusText(n, r); }
  }
  if (S.focus) updateFocusHead();
}, 1000);

/* ------------------------------------------------------------ flow reconcile */
/* a queued prompt's card that joined its agent (merge.rs): what looked at it looks at the agent now */
const mergedInto = new Map();
function applyFlow(nodes, edges) {
  const seen = new Set();
  let read = null;
  for (const n of nodes) { seen.add(n.id); S.nodes.set(n.id, n); placeNode(n); renderNode(n.id); }
  for (const id of [...S.nodes.keys()]) if (!seen.has(id)) {
    const into = seen.has(mergedInto.get(id)) ? mergedInto.get(id) : null;
    mergedInto.delete(id);
    S.nodes.delete(id);
    const el = nodeEls.get(id); if (el) el.root.remove();
    dropJunction(id);
    if (into && S.sel.has(id)) S.sel.add(into);
    nodeEls.delete(id); S.rt.delete(id); S.sel.delete(id);
    if (S.fly && S.fly.id === id) closeFly();
    if (S.focus === id) closeFocus();
    if (RD.id === id) { if (into) read = into; else closeReader(); }
  }
  const seenE = new Set();
  for (const e of edges) { seenE.add(e.id); S.edges.set(e.id, e); }
  for (const id of [...S.edges.keys()]) if (!seenE.has(id)) {
    S.edges.delete(id);
    const el = edgeEls.get(id); if (el) el.g.remove();
    edgeEls.delete(id);
    if (S.selEdge === id) { S.selEdge = null; buildEdgeBar(); }
  }
  drawAllEdges();
  updateKanbanBadges();
  updateKanbanLinks();
  folderSpread();   // (whether cards say which folder they work in depends on all of them)
  for (const id of S.nodes.keys()) renderNode(id);
  $('#empty').hidden = S.nodes.size > 0;
  renderOmni(); renderQueue();
  if (pad.open) renderPad();
  if (S.fly && !insideFly()) renderFly();
  rememberDeploys();
  if (read) openReader(read);
}
function whenNode(id) {
  return new Promise(res => {
    let n = 0;
    const t = () => { if (nodeEls.has(id) || ++n > 40) res(); else requestAnimationFrame(t); };
    t();
  });
}

/* ------------------------------------------------------------ links and junctions */
const edgeG = $('#edgeG'), juncG = $('#juncG'), beadG = $('#beadG'), handG = $('#handG');
const handEls = new Map();
/* a fresh agent that took over from another: a dotted baton line, not a link (nothing fires along it) */
function drawHands() {
  const want = new Set();
  for (const n of S.nodes.values()) {
    // a hand-over's baton, or a twin's thread back to the agent whose conversation it copied
    const a = (n.takeover && S.nodes.get(n.takeover)) || (n.twin && S.nodes.get(n.twin));
    if (!a) continue;
    want.add(n.id);
    let el = handEls.get(n.id);
    if (!el) { el = sv('path', { class: 'hand' }); handG.append(el); handEls.set(n.id, el); }
    el.setAttribute('d', pathBetween(a.x + nw(a), a.y + PY, n.x, n.y + PY));
    const r = S.rt.get(n.id);
    el.classList.toggle('wait', !!(r && r.hand_wait));
    el.classList.toggle('twin', !n.takeover && !!n.twin);
  }
  for (const [id, el] of handEls) if (!want.has(id)) { el.remove(); handEls.delete(id); }
}
function targetPoint(e) {
  const t = S.nodes.get(e.to);
  if (incoming(e.to).length >= 2) return { x: t.x - JX - 15, y: t.y + PY, junction: true };
  return { x: t.x, y: t.y + PY, junction: false };
}
function pathBetween(x1, y1, x2, y2) {
  const dx = Math.max(54, Math.abs(x2 - x1) * 0.5);
  return `M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
}
const NEXT_ON = { done: 'ok', ok: 'fail', fail: 'done' };
function drawEdge(e) {
  const a = S.nodes.get(e.from), b = S.nodes.get(e.to);
  if (!a || !b) return;
  let el = edgeEls.get(e.id);
  if (!el) {
    const g = sv('g', { class: 'ed' }), vis = sv('path', { class: 'vis', id: 'p-' + e.id }), hit = sv('path', { class: 'hit' });
    g.dataset.edge = e.id;
    const chip = sv('g', { class: 'chip' }), rect = sv('rect', { x: -9, y: -9, width: 18, height: 18 }), tx = sv('text');
    const title = sv('title'), each = sv('text', { class: 'eachtx', y: -16 });
    chip.append(title, rect, tx, each); g.append(hit, vis, chip);
    // a click selects it; a drag takes the nearer end somewhere else (`grabLink`)
    hit.addEventListener('pointerdown', ev => { ev.stopPropagation(); closeMenu(); closeFly(); if (ev.button === 0) grabLink(ev, e.id); else selectEdge(e.id); });
    hit.addEventListener('dblclick', ev => { ev.stopPropagation(); spliceInto(e.id, 'agent'); });
    hit.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); selectEdge(e.id); edgeMenu(e.id, ev.clientX, ev.clientY); });
    // the chip is a switch: click it to cycle always / only if ok / only if it fails
    chip.addEventListener('pointerdown', ev => ev.stopPropagation());
    chip.addEventListener('click', ev => { ev.stopPropagation(); const cur = S.edges.get(e.id); if (cur) send('edge_set', { id: e.id, on: NEXT_ON[cur.on] || 'done' }); });
    chip.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); selectEdge(e.id); edgeMenu(e.id, ev.clientX, ev.clientY); });
    const rest = sv('circle', { class: 'rest', r: 4 }); rest.style.display = 'none'; g.append(rest);
    edgeG.append(g);
    el = { g, vis, hit, chip, tx, rest, title, each };
    edgeEls.set(e.id, el);
  }
  const p = targetPoint(e);
  const x1 = a.x + nw(a), y1 = a.y + PY;
  const d = pathBetween(x1, y1, p.x, p.y);
  el.vis.setAttribute('d', d); el.hit.setAttribute('d', d);
  const dx = Math.max(54, Math.abs(p.x - x1) * 0.5);
  const mx = (x1 + 3 * (x1 + dx) + 3 * (p.x - dx) + p.x) / 8, my = (y1 + p.y) / 2;
  el.chip.setAttribute('transform', `translate(${mx} ${my})`);
  el.mid = { x: mx, y: my };
  el.rest.setAttribute('cx', p.x - 12); el.rest.setAttribute('cy', p.y);
}
function styleEdge(e) {
  const el = edgeEls.get(e.id); if (!el) return;
  const to = S.rt.get(e.to), from = S.rt.get(e.from);
  const arrived = !!(to && to.arrived.includes(e.id));
  el.g.dataset.k = e.on;
  el.g.classList.toggle('arr', arrived);
  // (as the junction's segment: a card that works or starts sends something down a link that is not in)
  el.g.classList.toggle('run', !!(from && (from.status === 'busy' || from.status === 'starting')) && !arrived);
  el.g.classList.toggle('sel', S.selEdge === e.id);
  el.tx.textContent = e.on === 'ok' ? '✓' : e.on === 'fail' ? '✕' : '›';
  el.title.textContent = { done: 'fires when the source finishes (click to change)', ok: 'fires only if the source succeeds (click to change)', fail: 'fires only if the source fails (click to change)' }[e.on];
  el.g.classList.toggle('each', !!e.each);
  el.each.textContent = e.each ? 'for each' : '';
}
/* "for each" (src/engine/each.rs): the card it leads to is copied once per job the source lists */
async function setEach(id, on) {
  const e = S.edges.get(id); if (!e) return;
  const r = await req('edge_each', { id, each: on });
  if (!r.ok) return toast('warn', r.error || 'could not change that link');
  const a = S.nodes.get(e.from), b = S.nodes.get(e.to);
  if (on && a && b) tip('each', `For each: ${a.name} is asked to end its answer with the jobs as a numbered list. When ${b.name} starts, it takes the first job and weft makes a copy of it for each other one (${S.cfg.each_max} at most, a longer list is shared out). What comes after waits for all of them.`, 12000);
}
function drawAllEdges() {
  drawHands();
  drawTalks();
  for (const e of S.edges.values()) drawEdge(e);
  for (const id of S.nodes.keys()) updateJunction(id);
  for (const id of [...juncEls.keys()]) if (!S.nodes.has(id)) dropJunction(id);
  for (const e of S.edges.values()) styleEdge(e);
}
function redrawEdgesOf(id) {
  drawHands();
  drawTalksOf(id);
  for (const e of S.edges.values()) if (e.from === id || e.to === id) drawEdge(e);
  updateJunction(id);
  for (const e of outgoing(id)) updateJunction(e.to);
}
function arc(cx, cy, r, a0, a1) {
  const p = a => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
  return `M${p(a0)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`;
}
function dropJunction(id) {
  const el = juncEls.get(id); if (!el) return;
  el.link.remove(); el.g.remove(); juncEls.delete(id);
}
function updateJunction(id) {
  const n = S.nodes.get(id);
  if (!n || incoming(id).length < 2) return dropJunction(id);
  const inc = incoming(id);
  let el = juncEls.get(id);
  if (!el) {
    const g = sv('g', { class: 'jn' });
    el = { g, segs: [], key: '' };
    g.append(sv('circle', { class: 'base', r: 15 }), sv('circle', { r: 22, fill: 'transparent' }));
    el.link = sv('path', { class: 'jl' });
    el.gl = sv('text', { class: 'gl' }); el.ct = sv('text', { class: 'ct', y: 29 });
    g.append(el.gl, el.ct);
    const open = ev => {
      ev.preventDefault(); ev.stopPropagation(); closeMenu();
      const cur = S.nodes.get(id); if (!cur) return;
      popup([
        { cap: `${cur.name}: start when…` },
        { k: cur.join !== 'any' ? '●' : ' ', label: 'all inputs have arrived', hint: 'Promise.all', run: () => send('node_set', { id, patch: { join: 'all' } }) },
        { k: cur.join === 'any' ? '●' : ' ', label: 'the first input arrives', hint: 'Promise.any', run: () => send('node_set', { id, patch: { join: 'any' } }) },
      ], ev.clientX, ev.clientY);
    };
    g.addEventListener('pointerdown', ev => { if (ev.button === 0) open(ev); });
    g.addEventListener('contextmenu', open);
    juncG.append(el.link, g);
    juncEls.set(id, el);
  }
  const cx = n.x - JX, cy = n.y + PY;
  el.g.setAttribute('transform', `translate(${cx} ${cy})`);
  el.link.setAttribute('d', `M${cx + 15} ${cy}H${n.x}`);
  const r = S.rt.get(id), any = n.join === 'any', k = inc.length;
  const states = inc.map(e => {
    if (r && r.arrived.includes(e.id)) return 'arr';
    const s = S.rt.get(e.from);
    if (s && (s.status === 'blocked' || ((s.status === 'done' || s.status === 'failed') && !(e.on === 'done' || (e.on === 'ok' && s.ok !== false) || (e.on === 'fail' && s.ok === false))))) return 'bad';
    if (s && (s.status === 'busy' || s.status === 'starting')) return 'run';
    return '';
  });
  const key = k + '|' + states.join() + '|' + any + '|' + (r && r.status === 'blocked');
  if (el.key !== key) {
    el.key = key;
    for (const s of el.segs) s.remove();
    el.segs = [];
    const gap = 0.34;
    for (let i = 0; i < k; i++) {
      const a0 = -Math.PI / 2 + i * 2 * Math.PI / k + gap / 2, a1 = -Math.PI / 2 + (i + 1) * 2 * Math.PI / k - gap / 2;
      const p = sv('path', { class: 'seg ' + states[i], d: arc(0, 0, 15, a0, a1) });
      el.g.insertBefore(p, el.gl); el.segs.push(p);
    }
    el.gl.textContent = any ? '≥1' : '&';
    const have = states.filter(s => s === 'arr').length;
    el.ct.textContent = any ? 'any' : `${have}/${k}`;
    const full = any ? have > 0 : have === k;
    el.g.classList.toggle('full', full);
    el.g.classList.toggle('blk', !!(r && r.status === 'blocked'));
    el.link.classList.toggle('on', full);
  }
}
function bead(edgeId) {
  const el = edgeEls.get(edgeId); if (!el) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = sv('circle', { class: 'bead', r: 4.5 });
  const am = sv('animateMotion', { dur: '0.85s', fill: 'freeze', calcMode: 'spline', keySplines: '.3 0 .2 1', keyTimes: '0;1' });
  const mp = sv('mpath'); mp.setAttribute('href', '#p-' + edgeId);
  am.append(mp); c.append(am); beadG.append(c);
  try { am.beginElement(); } catch {}
  setTimeout(() => c.remove(), 1100);
}
