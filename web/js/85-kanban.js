/* A project backlog. The daemon owns the order and links. Unsent edits stay in this window. */
const kanbanEl = $('#kanban'), kEditor = $('#kEditor'), kButton = $('#bKanban');
const KB = { board: null, drag: null, controls: null, target: null, large: false };
const kRef = c => ({ id: c.id, revision: c.revision });
const kButtonAt = (text, title, onclick, style = 'dim') =>
  h('button', { class: 'btn sm ' + style, title, 'aria-label': title, onclick }, text);

kButton.onclick = () => toggleKanban();
function toggleKanban(open = kanbanEl.hidden) {
  if (open && !KB.board) return;
  if (open && pad.open) closePad();
  if (open) { closeFly(); closeMenu(); }
  kanbanEl.hidden = !open;
  kButton.setAttribute('aria-expanded', String(open));
  if (open) renderKanban();
  else if (document.activeElement === kButton) kButton.blur();
}
async function kRequest(action, data = {}) {
  const r = await req('kanban', { action, ...data });
  if (!r.ok) toast('err', r.error || 'Could not save your change');
  return r;
}
function onKanban(board) {
  KB.board = board;
  kButton.hidden = !board;
  if (!board) return toggleKanban(false);
  $('b', kButton).textContent = board.error ? '!' : board.cards.filter(c => c.column !== 'done').length || '';
  updateKanbanBadges();
  if (!kanbanEl.hidden && !KB.drag) renderKanban();
}
function renderKanban() {
  const board = KB.board;
  if (board.error) return kanbanEl.replaceChildren(h('p', {}, board.error));
  const x = $('.klanes', kanbanEl)?.scrollLeft || 0;
  const scroll = new Map([...kanbanEl.querySelectorAll('.klist')].map(e => [e.dataset.column, e.scrollTop]));
  const lanes = h('div', { class: 'klanes' }, board.columns.map((col, i) => {
    const cards = board.cards.filter(c => c.column === col.id);
    const list = h('div', { class: 'klist', 'data-column': col.id }, cards.map(kanbanCard));
    const add = () => editKanbanCard({ column: col.id });
    const lane = h('div', { class: 'klane', 'data-lane': col.id },
      h('div', { class: 'khead' }, h('strong', {}, col.title), h('span', {}, cards.length),
        kButtonAt('···', 'Column options for ' + col.title, e => columnOptions(e, col, i)),
        kButtonAt('+', 'Add card to ' + col.title, add)),
      list);
    if (!cards.length) list.append(h('button', { class: 'kempty', onclick: add }, '+ Add a card'));
    lane.ondragover = ev => dragKanban(ev, list);
    lane.ondrop = ev => dragKanban(ev, list, true);
    return lane;
  }));
  const resize = () => { KB.large = !KB.large; renderKanban(); };
  kanbanEl.classList.toggle('large', KB.large);
  kanbanEl.replaceChildren(h('div', { class: 'ktools' },
    h('strong', {}, S.project.name), h('span', {}, 'Drag a node’s top connector onto a card to attach it.'),
    kButtonAt('+ column', 'Add column', e => {
      const r = e.currentTarget.getBoundingClientRect();
      askText(r.left, r.bottom, 'Column name', '', async title => {
        if (title && (await kRequest('column_add', { title })).ok) {
          const el = $('.klanes', kanbanEl); el.scrollLeft = el.scrollWidth;
        }
      });
    }),
    kButtonAt(KB.large ? 'compact' : 'expand', 'Resize Kanban', resize),
    kButtonAt('⌃', 'Collapse Kanban', () => toggleKanban(false))), lanes);
  lanes.scrollLeft = x;
  for (const list of lanes.querySelectorAll('.klist')) list.scrollTop = scroll.get(list.dataset.column) || 0;
  updateKanbanLinks();
  markKanbanSelection();
}
function columnOptions(e, col, index) {
  const cols = KB.board.columns, r = e.currentTarget.getBoundingClientRect(), id = col.id;
  const move = before => kRequest('column_move', { id, before });
  popup(nn([
    { label: 'Rename column', run: () => askText(r.left, r.bottom, 'Column name', col.title,
      title => title && kRequest('column_rename', { id, title })) },
    index > 0 && { label: 'Move left', run: () => move(cols[index - 1].id) },
    index < cols.length - 1 && { label: 'Move right', run: () => move(cols[index + 2]?.id) },
    id.startsWith('col') && { label: 'Remove empty column', danger: true, run: () => kRequest('column_delete', { id }) },
  ]), r.left, r.bottom);
}
function kanbanCard(c) {
  const open = () => editKanbanCard(c);
  const el = h('article', { class: 'kcard', draggable: 'true', 'data-card': c.id },
    h('button', { class: 'ktitle', title: c.body || c.title, onclick: open }, c.title),
    h('div', { class: 'kfoot' }, c.node
      ? [h('button', { class: 'klink', 'data-node': c.node, onclick: () => {
          if (S.nodes.has(c.node)) return kGo(c.node);
          if (archGroupOf(c.node)) return showInArchive(c.node);
          open();
        } }), h('span', { class: 'kacts', 'data-node': c.node })]
      : [kButtonAt('◎ attach', 'Attach a node', () => editKanbanCard(c, 'attach')),
         kButtonAt('▷ start', 'Start a task', () => editKanbanCard(c, 'start'), 'kstart')]));
  el.ondragstart = ev => {
    KB.drag = c;
    ev.dataTransfer.setData('application/x-weft-card', c.id);
    ev.dataTransfer.effectAllowed = 'move';
    el.classList.add('kdrag');
  };
  el.ondragend = () => { KB.drag = null; renderKanban(); };
  return el;
}
function updateKanbanLinks() {
  if (kanbanEl.hidden) return;
  for (const link of kanbanEl.querySelectorAll('.klink')) {
    const id = link.dataset.node, n = S.nodes.get(id), filed = !n && archGroupOf(id);
    const state = n ? S.rt.get(id)?.status || '' : filed ? 'archived' : 'off';
    const title = n ? 'Show ' + n.name + tuneTag(n) : filed ? 'Show it in the archive' : 'Open card to change attachment';
    const key = title + '\u0001' + state + '\u0001' + !!S.rt.get(id)?.out;
    if (link._key === key) continue;
    link._key = key;
    const name = n ? n.name : filed ? filed.nodes.find(x => x.id === id)?.name || id : id;
    const label = name === $('.ktitle', link.closest('.kcard')).textContent ? (n ? n.agent + ' · ' : '') + id : name;
    link.replaceChildren(h('span', {}, '◎ ' + label), h('span', {}, n ? state : filed ? 'archived' : 'off canvas'));
    link.dataset.state = state;
    link.title = title;
    kanbanActs(link.nextElementSibling, id, n, state);
  }
}
/* What the attached agent can be asked from its card: answer it, read its result, open its terminal. */
function kanbanActs(el, id, n, state) {
  if (!el) return;
  const agent = n && kindOf(n) === 'agent' && n.agent !== 'step';
  el.replaceChildren(...nn([
    agent && state === 'attention' ? kButtonAt('answer', 'It waits for you: answer it', () => kGo(id, () => focusPlea(id) || openFly(id, 'result')), 'kask') : null,
    n && S.rt.get(id)?.out ? kButtonAt('result', 'Read its result (r)', () => kGo(id, () => openFly(id, 'result'))) : null,
    agent ? kButtonAt('term', 'Open its terminal (enter)', () => kGo(id, () => openFocus(id))) : null,
  ]));
}
/* From a card to its node: fold the board away, show the node, then do what was asked. */
function kGo(id, then) {
  toggleKanban(false); select([id]); centerOn(id);
  if (then) setTimeout(then, 60);
}
const kCardsOf = id => KB.board && !KB.board.error ? KB.board.cards.filter(c => c.node === id) : [];
const kColumn = id => KB.board.columns.find(c => c.id === id)?.title || id;
const archGroupOf = id => archOn() && AR.groups.find(g => g.nodes.some(n => n.id === id));
function showInArchive(id) {
  const g = archGroupOf(id); if (!g) return;
  toggleKanban(false); openArch(); AR.unfold = g.id; renderArchPanel(); archFull(g.id);
  requestAnimationFrame(() => {
    const el = archEl.panel.querySelector(`.acard[data-node="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' }); el.classList.add('kflash');
    setTimeout(() => el.classList.remove('kflash'), 1600);
  });
}
/* From a node to its cards: unfold the board and bring them into view. */
function showNodeOnKanban(id) {
  const cards = kCardsOf(id); if (!cards.length) return;
  select([id]);
  toggleKanban(true);
  const els = cards.map(c => kanbanEl.querySelector(`.kcard[data-card="${CSS.escape(c.id)}"]`)).filter(Boolean);
  els[0]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  for (const el of els) { el.classList.remove('kflash'); void el.offsetWidth; el.classList.add('kflash'); }
  setTimeout(() => els.forEach(el => el.classList.remove('kflash')), 1600);
}
/* The Kanban mark in a node's header: which cards it works for, in the colour of their column. */
function updateKanbanBadges() {
  for (const [id, el] of nodeEls) {
    const cards = kCardsOf(id), b = el.kanban; if (!b) continue;
    const key = cards.map(c => c.id + c.column + c.title).join('|');
    if (b._key === key) continue;
    b._key = key;
    b.hidden = !cards.length;
    if (!cards.length) continue;
    const open = cards.find(c => c.column !== 'done') || cards[0];
    b.dataset.col = open.column;
    b.lastChild.textContent = cards.length > 1 ? String(cards.length) : '';
    b.title = 'On Kanban: ' + cards.map(c => `${c.title} (${kColumn(c.column)})`).join(', ') + ' · click to show';
    b.setAttribute('aria-label', b.title);
  }
}
function updateKanbanArchive() { updateKanbanLinks(); }
/* Selecting a node lights up its cards on the board, so the two views point at each other. */
function markKanbanSelection() {
  if (!KB.board || KB.board.error) return;
  const sel = new Set(KB.board.cards.filter(c => c.node && S.sel.has(c.node)).map(c => c.id));
  for (const el of kanbanEl.querySelectorAll('.kcard')) el.classList.toggle('ksel', sel.has(el.dataset.card));
}
/* The node's menu: its cards, or put it on the board as a card of its own. */
function kanbanNodeItems(id) {
  if (!KB.board || KB.board.error) return [];
  const n = S.nodes.get(id), cards = kCardsOf(id);
  if (!n || n.agent === 'note') return [];
  if (cards.length) return [{ label: 'show on Kanban', hint: cards.length > 1 ? cards.length + ' cards' : kColumn(cards[0].column), run: () => showNodeOnKanban(id) }, { sep: true }];
  return [{ label: 'add to Kanban', hint: 'a card attached to it', run: () => addNodeToKanban(id) }, { sep: true }];
}
async function addNodeToKanban(id) {
  const n = S.nodes.get(id), st = S.rt.get(id)?.status || '';
  const column = ['busy', 'starting', 'attention'].includes(st) ? 'doing' : st === 'done' ? 'done' : 'todo';
  const title = (n.name || id).replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 240) || id;
  const r = await kRequest('add', { title, body: (n.prompt || '').slice(0, 16000), column, node: id });
  if (r.ok) toast('ok', `On Kanban in ${kColumn(column)}.`, { action: { label: 'show', run: () => showNodeOnKanban(id) } });
}
function dragKanban(e, list, drop = false) {
  if (!KB.drag) return;
  e.preventDefault();
  const c = KB.drag, column = list.dataset.column;
  const before = [...list.querySelectorAll('.kcard:not(.kdrag)')].find(el => {
    const r = el.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2;
  });
  for (const el of kanbanEl.querySelectorAll('.kbefore,.kend')) el.classList.remove('kbefore', 'kend');
  if (drop) return kRequest('move', { ...kRef(c), column, before: before?.dataset.card });
  (before || list).classList.add(before ? 'kbefore' : 'kend');
}
// The same top port still starts a talk when released on another agent.
function kanbanTarget(e) {
  const target = document.elementFromPoint(e.clientX, e.clientY);
  if (kanbanEl.hidden && target?.closest('#bKanban')) {
    KB.large = false;
    toggleKanban(true);
  }
  if (kanbanEl.hidden) return;
  const card = target?.closest('.kcard');
  if (card !== KB.target) {
    KB.target?.classList.remove('kattach');
    KB.target = card;
    card?.classList.add('kattach');
  }
  return card;
}
function dropOnKanban(e, node) {
  const el = kanbanTarget(e);
  KB.target?.classList.remove('kattach'); KB.target = null;
  if (!el) return false;
  const c = KB.board.cards.find(item => item.id === el.dataset.card);
  if (c.node && c.node !== node) toast('warn', 'Already attached. Open the card to change its node.');
  else if (!c.node) kRequest('edit', { ...kRef(c), node });
  return true;
}

function closeCardEditor() {
  if (kEditor.getAttribute('aria-busy') === 'true') return;
  KB.controls = null;
  kEditor.hidden = true;
  kEditor.replaceChildren();
  KB.returnTo?.focus();
}
function editKanbanCard(c, mode = 'edit') {
  const launching = mode === 'start';
  KB.returnTo = document.activeElement;
  const title = h('input', { class: 'fld', value: c.title || '', placeholder: 'What needs doing?', maxlength: 240 });
  const body = h('textarea', { class: 'fld', value: c.body || '', rows: 5, maxlength: 16000, placeholder: 'Notes, context or a prompt for the agent' });
  const col = h('select', { class: 'fld' }, KB.board.columns.map(o => h('option', { value: o.id }, o.title)));
  col.value = c.column;
  const node = h('select', { class: 'fld' }, h('option', { value: '' }, 'No attachment'),
    c.node && !S.nodes.has(c.node) ? h('option', { value: c.node }, c.node + ' · off canvas') : null,
    [...S.nodes.values()].map(n => h('option', { value: n.id }, n.name + ' · ' + n.id)));
  node.value = c.node || '';
  const label = (name, field) => h('label', {}, name, field);
  const controls = h('div', { class: 'pctl' });
  let agent = agentList().find(([a]) => a === S.lastAgent)?.[0] || agentList()[0]?.[0], model = tuned(agent, 'model'), effort = tuned(agent, 'effort'), yolo = yoloDefault(), cwd = newDir();
  const draw = () => {
    const folder = h('button', { class: 'kfolder', title: cwd, onclick: e => {
      const r = e.currentTarget.getBoundingClientRect();
      folderPicker(r.left, r.bottom, { title: 'Start in folder', cur: cwd, refocus: false, onPick: d => { cwd = d; draw(); } });
    } }, '↳ ' + shortDir(cwd));
    controls.replaceChildren(folder, ...agentControls({
      id: 'k', agent, agents: agentList(), model, effort, yolo,
      onAgent: a => { agent = a; model = tuned(a, 'model'); effort = tuned(a, 'effort'); draw(); },
      onModel: v => { model = v; draw(); },
      onEffort: v => { effort = v; draw(); },
      onYolo: v => { yolo = v; draw(); },
    }));
  };
  if (launching && !agent) return toast('warn', 'Configure a prompt agent to start tasks.');
  if (launching) { KB.controls = draw; draw(); }
  let revision = c.revision;
  const submit = async () => {
    if (!title.value.trim()) { title.focus(); shake(title); return; }
    if (kEditor.getAttribute('aria-busy') === 'true') return;
    kEditor.setAttribute('aria-busy', 'true');
    const changes = { title: title.value.trim(), body: body.value, column: col.value };
    let saved = false;
    try {
      if (!c.id) {
        saved = (await kRequest('add', changes)).ok;
      } else if (!launching) {
        saved = (await kRequest('edit', { ...kRef(c), ...changes, node: node.value })).ok;
      } else {
        if (changes.title !== c.title || changes.body !== c.body) {
          const r = await kRequest('edit', { id: c.id, revision, title: changes.title, body: changes.body });
          if (!r.ok) return;
          revision = r.revision;
        }
        const cfg = S.cfg.agents[agent] || {}, p = toWorld(innerWidth / 2, innerHeight / 2);
        const extra = { cwd: cwdField(cwd), model: cfg.model_arg ? model : '',
          effort: cfg.effort_arg && effortApplies(agent, model) ? effort : '', yolo, addenda: addendaIds() };
        const id = await spawnAt(agent, p.x - NW / 2, p.y - NH / 2,
          { kanban: { id: c.id, revision }, lane: true, draft: false, edit: false, extra });
        if (id) { saved = true; toggleKanban(false); }
      }
    } finally { kEditor.removeAttribute('aria-busy'); }
    if (saved) {
      closeCardEditor();
      if (!c.id) {
        const list = [...kanbanEl.querySelectorAll('.klist')].find(el => el.dataset.column === changes.column);
        if (list) list.scrollTop = list.scrollHeight;
      }
    }
  };
  const remove = async () => {
    if (confirm('Delete this Kanban card? Any attached node stays on the canvas.') && (await kRequest('delete', kRef(c))).ok) closeCardEditor();
  };
  const heading = launching ? 'Start a task' : c.id ? 'Edit card' : 'New card';
  const save = launching ? 'Start task' : c.id ? 'Save' : 'Add card';
  kEditor.replaceChildren(h('div', { class: 'kform' },
    h('div', { class: 'khead' }, h('strong', { id: 'kHeading' }, heading), kButtonAt('×', 'Close', closeCardEditor)),
    label('Title', title), label(launching ? 'Task details' : 'Description', body),
    launching ? controls : h('div', { class: 'kfields' }, label('Column', col), c.id ? label('Attach node', node) : null),
    c.follow ? h('small', {}, 'Moves to Done when this task succeeds. Moving the card or changing the attachment stops automatic updates.') : null,
    h('div', { class: 'kbuttons' },
      !launching && c.id ? kButtonAt('Delete', 'Delete card', remove, 'danger') : null,
      h('span'), kButtonAt('Cancel', 'Cancel', closeCardEditor), kButtonAt(save, save, submit, 'pri'))));
  kEditor.hidden = false;
  kEditor.onkeydown = e => {
    if (e.key === 'Enter' && ((e.target === title && !launching) || e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === 'Tab') {
      const focus = [...kEditor.querySelectorAll('input,textarea,select,button:not(:disabled)')];
      const edge = e.shiftKey ? focus[0] : focus.at(-1);
      if (e.target === edge) { e.preventDefault(); (e.shiftKey ? focus.at(-1) : focus[0]).focus(); }
    }
  };
  (mode === 'attach' ? node : title).focus();
}
