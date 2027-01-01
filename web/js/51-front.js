/* ------------------------------------------------------------ the top bar's room, the title, being in front */
/* What needs you is never cut off: the top bar gives way in steps until everything in it has room. First
   the folder's path, then labels beside icons, then the buttons that are in ··· as well. */
const FIT_MAX = 8;
let fitKey = '', fitFrame = 0;
function fitTop() {
  if (fitFrame) return;
  fitFrame = requestAnimationFrame(() => {
    fitFrame = 0;
    const top = $('#top'), name = $('#projName'), b = name.querySelector('b'), path = name.querySelector('.bdpath');
    // (the countdown ticks every second: only what can change the room it takes counts)
    const key = innerWidth + '|' + [...top.querySelectorAll('[hidden]')].map(x => x.id).join() + '|' + top.textContent.replace(/\d/g, '0');
    if (key === fitKey) return;
    fitKey = key;
    const right = x => x.getBoundingClientRect().right;
    const fits = () => top.scrollWidth <= top.clientWidth && (!b || !b.offsetWidth || right(b) <= right(name) + 1)
      && (!path || !path.offsetWidth || path.offsetWidth >= Math.min(70, path.scrollWidth));
    for (let i = 1; i <= FIT_MAX; i++) top.classList.remove('f' + i);
    for (let i = 1; i <= FIT_MAX && !fits(); i++) top.classList.add('f' + i);
  });
}
new MutationObserver(fitTop).observe($('#top'), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
addEventListener('resize', fitTop);
if (document.fonts) document.fonts.ready.then(() => { fitKey = ''; fitTop(); });
/* ··· has what the bar had no room for */
function barLeftOut() {
  const out = [['#bRun', { label: 'run flow\u2026', hint: 'every card again', run: runFlow }], ['#bTidy', { label: 'tidy up', hint: 't', run: tidy }],
    ['#bLib', { label: 'library', hint: 'networks, prompts', run: () => openLibrary() }]]
    .filter(([id]) => !$(id).offsetWidth).map(([, item]) => item);
  return out.length ? [...out, { sep: true }] : [];
}

/* the tab's title says how many cards need you, wherever you are; a ping (75-eta.js) says its own until
   you are back */
let titlePing = '';
function drawTitle() {
  if (gone || !S.project.name) return;
  let needs = 0;
  for (const [id, r] of S.rt) if (r.status === 'attention' && kindOf(S.nodes.get(id)) !== 'note') needs++;
  const t = `${titlePing || (needs ? `(${needs}) ` : '') + S.project.name} – weft`;
  if (document.title !== t) document.title = t;
}

/* the daemon notifies you of a card that needs you while no page of the board is in front (notices.rs) */
let frontTold = null;
function tellFront(again) {
  const on = !document.hidden && document.hasFocus();
  if (!again && on === frontTold) return;
  frontTold = on;
  send('front', { on });
}
for (const ev of ['focus', 'blur']) addEventListener(ev, () => setTimeout(tellFront, 0));
addEventListener('visibilitychange', () => tellFront());
