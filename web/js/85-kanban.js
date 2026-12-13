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
      ? h('button', { class: 'klink', 'data-node': c.node, onclick: () => {
          if (!S.nodes.has(c.node)) return open();
          toggleKanban(false); select([c.node]); centerOn(c.node);
        } })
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
    const id = link.dataset.node, n = S.nodes.get(id), state = S.rt.get(id)?.status || '';
    const title = n ? 'Show ' + n.name + tuneTag(n) : 'Open card to change attachment';
    if (link.title === title && link.dataset.state === state) continue;
    const label = !n ? id : n.name === $('.ktitle', link.closest('.kcard')).textContent ? n.agent + ' · ' + id : n.name;
    link.replaceChildren(h('span', {}, '◎ ' + label), h('span', {}, n ? state : 'off canvas'));
    link.dataset.state = state;
    link.title = title;
  }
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
