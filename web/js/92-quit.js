/* ------------------------------------------------------------ quit */
// Nothing running means nothing to lose, so it just quits. With agents running the question is
// what happens to them: ending them is the default, because a window left behind is the problem.
let gone = false, leaving = null;
/* a question before something that cannot be undone: what is lost, and two buttons. `who` is the line that
   matters, `note` what else there is to know */
function askFirst({ title, who, note, yes, run }) {
  const shut = () => { modal.hidden = true; };
  const go = h('button', { class: 'btn danger', onclick: () => { shut(); run(); } }, yes);
  modal.replaceChildren(h('div', { class: 'win quit chamf', role: 'dialog', 'aria-label': title },
    h('div', { class: 'mh' }, h('h2', {}, title), h('button', { class: 'ib', 'aria-label': 'Close', html: ICON.x, onclick: shut })),
    h('div', { class: 'qb' }, h('p', { class: 'who' }, who), h('p', { class: 'note' }, note),
      h('div', { class: 'qa' }, go, h('button', { class: 'btn dim', onclick: shut }, 'cancel')))));
  modal.onpointerdown = e => { if (e.target === modal) shut(); };
  closeMenu();
  modal.hidden = false;
  go.focus();
}
const many = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
const named = (ns, max = 3) => ns.slice(0, max).map(n => n.name).join(', ') + (ns.length > max ? ` and ${ns.length - max} more` : '');
/* what clearing the flow's progress would take with it: null when there is nothing */
function progressLost() {
  const cards = [...S.nodes.values()].filter(n => kindOf(n) !== 'note').map(n => [n, S.rt.get(n.id)]).filter(([, r]) => r);
  const results = cards.filter(([, r]) => r.out_n > 0), going = cards.filter(([, r]) => ['busy', 'starting', 'attention'].includes(r.status)).map(([n]) => n);
  if (!results.length && !going.length && !cards.some(([, r]) => r.runs > 0)) return null;
  return (results.length ? `${many(results.length, 'result')} ${results.length === 1 ? 'is' : 'are'} cleared from the cards.` : 'The cards forget what they have done.')
    + (going.length ? ` ${named(going)} ${going.length === 1 ? 'is' : 'are'} in the middle of something.` : '');
}
/* the whole flow again, from its first cards */
function runFlow() {
  const first = [...S.nodes.values()].filter(n => kindOf(n) === 'agent' && !n.draft && n.agent !== 'step' && (n.prompt || n.cmd) && !incoming(n.id).length);
  const who = progressLost();
  if (!who || !first.length) return send('run');   // (nothing to lose; with no card to start, the daemon says so)
  askFirst({ title: 'run everything again?', who, yes: `clear and run ${many(first.length, 'card')}`, run: () => send('run'),
    note: `${first.length === 1 ? `${first[0].name} is` : `All ${first.length} cards at the start of a flow are`} sent ${first.length === 1 ? 'its' : 'their'} prompt again. This cannot be undone. To run one card, use its own run button.` });
}
function resetFlow() {
  const who = progressLost();
  if (!who) return toast('info', 'nothing to reset: no card has run');
  askFirst({ title: 'reset every card?', who, yes: 'reset', run: () => send('reset'), note: 'The cards, their prompts and links stay. This cannot be undone.' });
}
function stopAll() {
  const live = [...S.nodes.values()].filter(n => (S.rt.get(n.id) || {}).alive);
  if (!live.length) return toast('info', 'no agent is running');
  const going = live.filter(n => ['busy', 'starting'].includes(S.rt.get(n.id).status));
  askFirst({ title: 'stop all agents?', yes: `stop ${many(live.length, 'agent')}`, run: () => { for (const n of live) send('stop', { id: n.id }); },
    who: going.length ? `${named(going)} ${going.length === 1 ? 'is' : 'are'} working right now.` : 'None of them is working right now.',
    note: 'Their terminals close. Cards and results stay, and a card you start again goes on where its conversation was.' });
}
function quitWeft() {
  const live = [...S.nodes.values()].filter(n => kindOf(n) === 'agent' && (S.rt.get(n.id) || {}).alive);
  const working = live.filter(n => ['busy', 'starting', 'attention'].includes(S.rt.get(n.id).status));
  const names = named(working);
  const end = h('button', { class: 'btn danger', onclick: () => leave(true, live.length) }, live.length ? 'end all agents and quit' : 'quit');
  modal.replaceChildren(h('div', { class: 'win quit chamf' },
    h('div', { class: 'mh' }, h('h2', {}, 'quit weft?'), h('button', { class: 'ib', 'aria-label': 'Close', html: ICON.x, onclick: () => { modal.hidden = true; } })),
    h('div', { class: 'qb' },
      live.length
        ? h('p', { class: 'who' }, many(live.length, 'agent') + (live.length === 1 ? ' is' : ' are') + ' running' + (working.length ? '; ' + names + (working.length === 1 ? ' is' : ' are') + ' working right now.' : '.'))
        : h('p', { class: 'who' }, 'No agent is running.'),
      h('p', { class: 'note' }, live.length
        ? 'Ending them closes their terminals. The canvas, results and worktrees stay saved; weft in this folder brings them back.'
        : 'The canvas and its results stay saved; weft in this folder brings them back.'),
      h('div', { class: 'qa' }, end,
        live.length ? h('button', { class: 'btn', onclick: () => leave(false, live.length) }, 'quit, keep agents running') : null,
        h('button', { class: 'btn dim', onclick: () => { modal.hidden = true; } }, 'cancel')))));
  modal.onpointerdown = e => { if (e.target === modal) modal.hidden = true; };
  modal.hidden = false;
  end.focus();
}
function leave(end, agents) {
  modal.hidden = true;
  if (!ws || ws.readyState !== 1) return toast('err', 'not connected to weft');
  leaving = { end, agents };
  send('quit', { end });
}
// the daemon says goodbye; its closing socket does too, in case the message did not make it
function farewell(m) {
  if (gone) return;
  gone = true;
  closeMenu(); modal.hidden = true;
  const dir = shortDir(projDir());
  const n = m.agents || 0;
  const plural = n === 1 ? '' : 's';
  const what = m.end
    ? (n ? `${n} agent${plural} ended and ${n === 1 ? 'its terminal' : 'their terminals'} closed.` : 'Nothing was left running.')
    : `${n} agent${n === 1 ? ' keeps' : 's keep'} running in tmux.`;
  const keep = !m.end && n > 0;
  $('#bye').replaceChildren(h('div', { class: 'by' },
    h('span', { class: 'word' }, 'weft', h('i')),
    h('h2', {}, 'weft has stopped'),
    h('p', {}, what + ' You can close this tab.'),
    h('p', {}, 'Run weft in ' + (dir || 'the project folder') + ' to pick up where you left off.'),
    keep ? h('p', {}, 'To look at them:') : null,
    keep ? h('code', {}, `tmux -L ${S.project.sock || 'weft'} attach -t ${S.project.session || ''}`) : null,
    keep ? h('p', {}, 'To end them later:') : null,
    keep ? h('code', {}, 'weft stop') : null));
  $('#bye').hidden = false;
  document.title = 'weft stopped';
}
