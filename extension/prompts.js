// weft prompts: a page on this machine that asks for them gets a prompt box wherever it wants one, to
// say right there what should change, and to whom (a new agent with its model and reasoning, or an
// agent on the board). The page asks with `<meta name="weft-prompts">` and marks each place with an
// element `data-weft-prompt="<what is here>"`, optionally `data-weft-context` (what the page knows
// about the place: the agent gets it, as the page's words) and `data-weft-pictures` (addresses of
// the pictures shown there, one per line). The element stays empty; the box goes into it.
//
// The box is the extension's own, in a closed shadow root: the page sees an element, never the box.
// It cannot read what is typed, pick for the person or send: only a key or a click of the person
// sends (`isTrusted`). And only a file of a weft board's folder gets boxes: a page from anywhere else
// (a download, a site) gets none, so no page can put an agent to work by itself. The card goes to
// the board of the file's folder, or the one the person picked for this file (kept, as every pick).
(() => {
  if (globalThis.__weftPrompts || location.protocol !== 'file:') return;
  globalThis.__weftPrompts = true;
  if (!document.querySelector('meta[name="weft-prompts"]')) return;

  const ACCENT = '#5cc8ff';
  const tune = globalThis.__weftTune;
  const ask = msg => new Promise(res => {
    try { chrome.runtime.sendMessage(msg, r => res(r || { error: chrome.runtime.lastError && chrome.runtime.lastError.message })); }
    catch (e) { res({ error: String(e && e.message || e) }); }
  });
  const weft = msg => ask({ t: 'weft', msg });
  const store = {
    get: k => new Promise(r => { try { chrome.storage.local.get(k, v => r(v && v[k])); } catch { r(undefined); } }),
    set: (k, v) => { try { chrome.storage.local.set({ [k]: v }); } catch {} },
  };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  const CSS = `
    :host { all: initial; display: block; }
    * { box-sizing: border-box; }
    .w { font: 12px/1.5 weft-mono, "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: #c6d2e4;
      -webkit-font-smoothing: antialiased; font-variant-ligatures: none; background: #0a0e15; border: 1px solid #2a3a50;
      border-radius: 3px; padding: 8px 10px; display: grid; gap: 7px; margin: 8px 0 0; }
    .w:focus-within { border-color: #3d5370; }
    .hd { display: flex; align-items: center; gap: 8px; color: #566782; min-width: 0; }
    .logo { font: 600 12px/1 weft-display, "Chakra Petch", ui-sans-serif, system-ui, sans-serif; color: ${ACCENT}; letter-spacing: .06em; flex: none; }
    .where { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    textarea { display: block; width: 100%; min-height: 48px; resize: vertical; background: #04060a; border: 1px solid #2a3a50;
      border-radius: 2px; padding: 6px 8px; color: #eaf2ff; outline: none; font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; }
    textarea::placeholder { color: #566782; }
    textarea:focus { border-color: ${ACCENT}; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    select, button { font: inherit; color: inherit; }
    select { background: #0e141d; border: 1px solid #2a3a50; border-radius: 2px; padding: 3px 6px; color: #c6d2e4; max-width: 100%; min-width: 0; }
    select:hover { border-color: #3d5370; }
    select:focus-visible, button:focus-visible { outline: 1px solid ${ACCENT}; outline-offset: 1px; }
    .to { flex: 1 1 180px; }
    .board { flex: 0 1 auto; }
    .model, .effort { flex: 0 1 auto; }
    button { background: ${ACCENT}; color: #04121c; border: 1px solid ${ACCENT}; border-radius: 2px; padding: 3px 12px; cursor: pointer; font-weight: 700; margin-left: auto; }
    button:hover { background: #8fdbff; }
    button:disabled { opacity: .4; cursor: default; }
    kbd { font: inherit; opacity: .7; font-size: 10px; margin-left: 3px; }
    .st { color: #8496b0; min-height: 0; }
    .st:empty { display: none; }
    .st.err { color: #ff5c7a; }
    .st.ok { color: #3ddc97; }
    .st code { color: #eaf2ff; background: #04060a; padding: 0 4px; border-radius: 2px; }
    .st .open { all: unset; cursor: pointer; color: ${ACCENT}; text-decoration: underline; margin-left: 6px; }
    [hidden] { display: none !important; }
  `;

  // `home`: the board of the file's folder; the box sends to the board picked for this file
  let boards = null, home = null, asked = 0, loading = null;
  const BOARD_KEY = 'prompts:board:' + location.pathname;
  let picked = '';
  const boardOf = () => (boards && boards.boards.find(b => b.dir === picked)) || home;
  const boxes = new Set();

  // which board this file belongs to, and what can be picked there (asked again when it is old)
  function load(force) {
    if (loading) return loading;
    if (!force && boards && Date.now() - asked < 30000) return Promise.resolve();
    loading = (async () => {
      const r = await weft({ op: 'boards', url: location.href });
      asked = Date.now();
      loading = null;
      if (!r || !r.ok) { boards = { down: true, offline: r && r.offline, error: r && r.error }; home = null; return; }
      boards = r;
      const g = r.guess;
      home = g && g.file && !g.new ? r.boards.find(b => b.dir === g.dir) || null : null;
      picked = (await store.get(BOARD_KEY)) || '';
    })();
    return loading;
  }

  async function fonts() {
    try {
      if ([...document.fonts].some(f => f.family.replace(/["']/g, '') === 'weft-mono')) return;
      const r = await ask({ t: 'fonts' });
      for (const f of (r && r.fonts) || []) document.fonts.add(new FontFace(f.family, Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), { weight: f.weight }));
    } catch {}
  }

  function attach(el) {
    if (el.shadowRoot || boxes.has(el)) return;
    let root;
    try { root = el.attachShadow({ mode: 'closed' }); } catch { return; }
    root.innerHTML = `<style>${CSS}</style>
      <div class="w">
        <div class="hd"><span class="logo">◇ weft</span><span class="where"></span></div>
        <textarea placeholder="What should change here?"></textarea>
        <div class="row"><select class="to" title="who works on it"></select><select class="board" title="the board the card goes to"></select><select class="model" title="the model a new agent runs" hidden></select><select class="effort" title="how much it reasons" hidden></select><button class="go">send <kbd>ctrl ⏎</kbd></button></div>
        <div class="st"></div>
      </div>`;
    const $ = s => root.querySelector(s);
    const ta = $('textarea'), boardSel = $('.board'), toSel = $('.to'), modelSel = $('.model'), effortSel = $('.effort'), go = $('.go'), st = $('.st');
    $('.where').textContent = el.dataset.weftPrompt || '';
    const status = (kind, html) => { st.className = 'st' + (kind ? ' ' + kind : ''); st.innerHTML = html; };
    const box = { el, fill };
    boxes.add(box);

    async function fill() {
      if (!boards || boards.down) {
        toSel.innerHTML = '';
        go.disabled = true;
        status('err', boards && boards.offline ? 'weft is not connected: run <code>weft extension</code> in a terminal once.' : esc((boards && boards.error) || 'weft did not answer'));
        return;
      }
      const board = boardOf();
      boardSel.innerHTML = '';
      for (const b of boards.boards) {
        boardSel.add(new Option(`on ${b.name}${b.up ? (b.working ? ` · ${b.working} working` : '') : ' · asleep'}${b === home ? ' · this file' : ''}`, b.dir));
      }
      boardSel.value = board.dir;
      boardSel.title = board === home ? boards.guess.why : 'the board the card goes to (this file is in ' + home.name + ')';
      const keep = toSel.value || (await store.get('prompts:to')) || '';
      toSel.innerHTML = '';
      const kinds = boards.agents.length ? boards.agents : ['claude'];
      const first = keep.startsWith('new:') ? keep.slice(4) : boards.agent;
      for (const a of [first, ...kinds.filter(k => k !== first)].filter(Boolean)) {
        if (kinds.includes(a)) toSel.add(new Option(`a new ${a} agent`, 'new:' + a));
      }
      const working = board.agents || [];
      if (working.length) {
        const g = document.createElement('optgroup');
        g.label = 'an agent on ' + board.name;
        for (const a of working) g.appendChild(new Option(`${a.id} · ${a.name}${a.status === 'busy' || a.status === 'starting' ? ' (working: waits as a card)' : ''}`, 'id:' + a.id));
        toSel.add(g);
      }
      if ([...toSel.options].some(o => o.value === keep)) toSel.value = keep;
      go.disabled = false;
      if (st.className === 'st err') status('', '');
      await tune.fill(boards, toSel.value, working, modelSel, effortSel);
    }
    toSel.addEventListener('change', () => {
      store.set('prompts:to', toSel.value);
      tune.fill(boards, toSel.value, boardOf().agents || [], modelSel, effortSel);
    });
    // (one board for every box of this file)
    boardSel.addEventListener('change', () => {
      picked = boardSel.value === home.dir ? '' : boardSel.value;
      store.set(BOARD_KEY, picked);
      for (const b of boxes) b.fill();
    });
    // the agents on the board change: read again when the person comes back to a box
    ta.addEventListener('focus', () => load(false).then(() => { for (const b of boxes) b.fill(); }));

    let sending = false;
    async function send(e) {
      if (!e.isTrusted || sending || go.disabled) return;
      const note = ta.value.trim();
      if (!note) { ta.focus(); status('err', 'say what should change first'); return; }
      sending = true;
      go.disabled = true;
      status('', 'sending…');
      const g = boards.guess;
      const board = boardOf();
      const to = toSel.value;
      const pictures = String(el.dataset.weftPictures || '').split('\n').map(x => x.trim()).filter(Boolean)
        .map(x => { try { return new URL(x, location.href).href; } catch { return ''; } }).filter(Boolean);
      const label = el.dataset.weftPrompt || '';
      const msg = {
        op: 'send', board: board.dir, new_board: false, cwd: (g && g.dir === board.dir && g.cwd) || '',
        to: to.startsWith('id:') ? to.slice(3) : '', agent: to.startsWith('new:') ? to.slice(4) : '', draft: false,
        ...tune.read(to, modelSel, effortSel),
        page: { url: location.href, title: document.title, w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
        marks: [{ note, label, place: { label, context: el.dataset.weftContext || '', pictures } }],
        log: { log: [], failed: [] },
      };
      const r = await weft(msg);
      sending = false;
      go.disabled = false;
      if (!r || !r.ok) { status('err', esc((r && r.error) || 'weft did not answer')); return; }
      ta.value = '';
      const what = r.queued ? `queued for ${esc(r.host || '')} as ${esc(r.id)}` : r.typed ? `told ${esc(r.id)}` : `${esc(r.id)} is on it`;
      status('ok', `✓ ${what}${r.name ? ' · ' + esc(r.name) : ''}<button class="open">open board</button>`);
      const ob = st.querySelector('.open');
      if (ob) ob.addEventListener('click', ev => { if (ev.isTrusted) ask({ t: 'open', url: r.url }); });
      load(true).then(() => { for (const b of boxes) b.fill(); });
    }
    go.addEventListener('click', send);
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(e); }
    });
    // (the page's own keys, such as its shortcuts, do not fire while typing here)
    for (const t of ['keyup', 'keypress', 'input']) ta.addEventListener(t, e => e.stopPropagation());
    if (boards) fill();
  }

  function scan() {
    for (const b of [...boxes]) if (!b.el.isConnected) boxes.delete(b);
    for (const el of document.querySelectorAll('[data-weft-prompt]')) attach(el);
  }

  (async () => {
    await load(true);
    if (boards && !boards.down && !home) return; // not a file of a weft board: no boxes
    fonts();
    scan();
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; scan(); });
    }).observe(document.documentElement, { childList: true, subtree: true });
  })();
})();
