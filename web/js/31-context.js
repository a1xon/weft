/* ------------------------------------------------------------ how full an agent's context is */
/* The daemon reads it from the log of the agent's session (context.rs): the tokens of its last request,
   and how many it holds before its CLI compacts the conversation to a summary. The terminal's head
   always shows it, a card once it is half full; from CTX_NEAR on weft suggests to hand the work over
   while the agent still remembers all of it. A click opens that. */
const CTX_CARD = 50, CTX_NEAR = 75, CTX_FULL = 90;
const ctxPct = r => (r && r.ctx && r.ctx.full ? Math.min(100, Math.round(100 * r.ctx.used / r.ctx.full)) : null);
function drawContext(el, r, from) {
  const p = ctxPct(r);
  el.hidden = p === null || p < from;
  if (el.hidden || el._p === p) return;
  el._p = p;
  el.classList.toggle('near', p >= CTX_NEAR && p < CTX_FULL);
  el.classList.toggle('full', p >= CTX_FULL);
  const k = n => Math.round(n / 1000) + 'k', round = 2 * Math.PI * 5.5;
  el.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke-width="3"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="5.5" stroke-dasharray="${(round * p / 100).toFixed(1)} 99" transform="rotate(-90 8 8)"/></svg><span>${p}%</span>`;
  el.title = `context: ${k(r.ctx.used)} of about ${k(r.ctx.full)} tokens. When it is full its conversation is compacted to a summary and details are lost.\nclick: hand the work over to a fresh agent, with a note from this one`;
  el.setAttribute('aria-label', `context ${p}% full, hand over`);
}
/* a line in "and then…" for an agent that is nearly full: go on with a fresh one */
function contextNote(r, hand) {
  const p = ctxPct(r);
  if (p === null || p < CTX_NEAR) return null;
  return h('p', { class: 'nx ctxn' }, `Its context is ${p}% full: soon it is cut down to a summary. `,
    h('button', { class: 'lnk', onclick: hand }, 'hand over to a fresh agent'));
}
