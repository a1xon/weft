// weft tune: the model and reasoning pickers of the mark box (mark.js) and of the prompt boxes a page
// asks for (prompts.js). What each agent can take comes with weft's answer about the boards
// (`tune` of `boards_reply` in src/browser.rs): its models, its reasoning levels, the models the
// levels apply to, and what the launch pad has for it now. A pick is kept per agent in the
// extension's storage, so the next box starts with it. A new agent takes the model and the level
// picked; an agent on the board keeps its model and takes the level picked from that prompt on
// ("as it runs" leaves it alone).
globalThis.__weftTune ||= (() => {
  const key = agent => 'tune:' + agent;
  const store = {
    get: k => new Promise(r => { try { chrome.storage.local.get(k, v => r(v && v[k])); } catch { r(undefined); } }),
    set: (k, v) => { try { chrome.storage.local.set({ [k]: v }); } catch {} },
  };
  // (`effortApplies` in 80-pad.js: "" stands for the CLI's own default model)
  const applies = (t, model) => {
    const em = (t && t.effort_models) || [];
    const m = model || '';
    return !em.length || em.some(x => (x === '' ? !m : m.includes(x)));
  };
  const opt = (v, label) => new Option(label, v);

  // Fill the two pickers for `to` ('new:<agent>' or 'id:<card>') on a board whose agents are
  // `agents` (from the boards answer). Hidden where nothing can be picked.
  async function fill(r, to, agents, modelSel, effortSel) {
    const tune = (r && r.tune) || {};
    modelSel.innerHTML = '';
    effortSel.innerHTML = '';
    modelSel.hidden = effortSel.hidden = true;
    if (to.startsWith('new:')) {
      const agent = to.slice(4), t = tune[agent];
      if (!t) return;
      const kept = (await store.get(key(agent))) || {};
      if (t.model && t.models && t.models.length) {
        modelSel.add(opt('', 'model: its default'));
        for (const m of t.models) modelSel.add(opt(m.id, m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id));
        const want = kept.model != null ? kept.model : (t.last && t.last.model) || '';
        if (want && ![...modelSel.options].some(o => o.value === want)) modelSel.add(opt(want, want));
        modelSel.value = want;
        modelSel.hidden = false;
      }
      levels(t, modelSel.hidden ? '' : modelSel.value, '', kept.effort != null ? kept.effort : (t.last && t.last.effort) || '', effortSel);
      const keep = () => store.set(key(agent), {
        model: modelSel.hidden ? kept.model : modelSel.value,
        effort: effortSel.hidden ? kept.effort : effortSel.value,
      });
      modelSel.onchange = () => {
        levels(t, modelSel.value, '', effortSel.hidden ? kept.effort || '' : effortSel.value, effortSel);
        keep();
      };
      effortSel.onchange = keep;
      return;
    }
    const host = (agents || []).find(a => 'id:' + a.id === to);
    const t = host && tune[host.agent];
    if (!t) return;
    // (keeps its model; its level only when the person picks one)
    levels(t, host.model || '', `reasoning: as it runs (${host.effort || 'auto'})`, '', effortSel);
    modelSel.onchange = effortSel.onchange = null;
  }

  function levels(t, model, keep, want, effortSel) {
    effortSel.innerHTML = '';
    effortSel.hidden = true;
    if (!t || !(t.efforts || []).length || !applies(t, model)) return;
    effortSel.add(opt('', keep || 'reasoning: auto'));
    for (const e of t.efforts) effortSel.add(opt(e, 'reasoning: ' + e));
    effortSel.value = [...effortSel.options].some(o => o.value === want) ? want : '';
    effortSel.hidden = false;
  }

  // What goes with the send: undefined where nothing was picked (weft decides as before).
  function read(to, modelSel, effortSel) {
    const isNew = to.startsWith('new:');
    return {
      model: isNew && !modelSel.hidden ? modelSel.value : undefined,
      effort: effortSel.hidden || (!isNew && !effortSel.value) ? undefined : effortSel.value,
    };
  }

  return { fill, read };
})();
