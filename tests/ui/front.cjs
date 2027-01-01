// What is in front of you: the top bar's chips are whole at every width, "needs you" steps through the
// cards, the title counts them, a desktop notification tells of one while you are elsewhere (a command
// that writes to a file here); nothing is cleared without asking; old cards say days; the gauge of an
// agent's context and its hand over; the launch pad keeps its prompt in view with many boards.
const { chromium } = require(process.env.PLAYWRIGHT);
const fs = require('fs'); const path = require('path');
const W = process.env.SANDBOX;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM });
  const ctx = await b.newContext({ viewport: { width: 1600, height: 900 } });
  const p = await ctx.newPage(); p.setDefaultTimeout(6000);
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const waitFor = async (fn, t = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < t) { if (await fn()) return true; await sleep(150); } return false; };
  const st = id => p.locator('.nw[data-id="' + id + '"]').getAttribute('data-st');
  const notices = () => { try { return fs.readFileSync(W + '/notices.txt', 'utf8'); } catch { return ''; } };
  const sel = () => p.evaluate(() => [...S.sel].join());
  const add = (n, run) => p.evaluate(([nd, r]) => req('node_add', { node: nd, run: r }).then(x => x.id), [n, run]);
  // (a headless page always has the focus: what the person does with the window is played)
  await p.addInitScript(() => { window.__front = true; document.hasFocus = () => window.__front; });
  const front = on => p.evaluate(v => { window.__front = v; dispatchEvent(new Event(v ? 'focus' : 'blur')); }, on);

  // --- thirteen boards that sleep
  for (let i = 0; i < 13; i++) {
    const dir = `${W}/boards/board-${i}`; fs.mkdirSync(dir + '/.weft', { recursive: true });
    fs.writeFileSync(dir + '/.weft/flow.json', JSON.stringify({ nodes: [{ id: 'n1', name: 'x', agent: 'claude', x: 0, y: 0 }], edges: [] }));
    fs.writeFileSync(`${W}/state/weft/board${i}.json`, JSON.stringify({ pid: 0, port: 1, token: 't', dir, session: 's', sock: 'weft-none' }));
  }
  await p.setViewportSize({ width: 1366, height: 768 });
  await p.goto(fs.readFileSync(W + '/url.txt', 'utf8').trim()); await p.waitForSelector('#pad:not([hidden]) textarea');
  ok(await waitFor(async () => await p.locator('.pboards .bdmore').count() === 1, 8000), 'with 14 boards the launch pad folds the ones that sleep');
  const rows = () => p.locator('.pboards .bdrow:not(.bdnew):not(.bdmore)').count();
  ok(await rows() === 5, 'five are listed (' + await rows() + '), the others in one line: ' + await p.locator('.pboards .bdmore').innerText());
  const inView = async () => { const r = await p.locator('#pad .pbox').boundingBox(); return r.y >= 0 && r.y + r.height <= 768; };
  ok(await inView(), 'the prompt is in view');
  await p.screenshot({ path: W + '/front-1-pad.png' });
  await p.locator('.pboards .bdmore').click(); await sleep(150);
  ok(await rows() === 14, 'a click unfolds all of them (' + await rows() + ')');
  ok(await inView(), 'and the prompt is still in view');
  await p.screenshot({ path: W + '/front-2-pad-all.png' });
  await p.locator('.pboards .bdmore').click();
  await p.evaluate(() => closePad()); await p.evaluate(() => toggleBoards());
  ok(await p.locator('.bdmenu .bdrow:not(.bdnew)').count() === 14, 'the list under the board\'s name has every board');
  await p.evaluate(() => closeMenu());
  await p.setViewportSize({ width: 1600, height: 900 });

  // --- cards that need you
  await front(false);
  const ids = [];
  for (const [x, y, name] of [[700, 0, 'second'], [0, 420, 'third'], [0, 0, 'first']]) ids.push(await add({ agent: 'claude', name, prompt: 'ASK_QUESTION Choose a colour.', x, y }, true));
  const [second, third, first] = ids;
  ok(await waitFor(async () => (await Promise.all(ids.map(st))).every(s => s === 'attention'), 40000), 'three agents ask');
  ok(/^\(3\) /.test(await p.title()), 'the tab says so: ' + await p.title());
  ok(await waitFor(() => notices().length > 0, 8000), 'a notification, the page not being in front');
  await waitFor(() => ids.length === (notices().match(/^(first|second|third)\b/gm) || []).length, 8000); await sleep(1500);
  const said = notices();
  ok(/needs? you · proj/.test(said), 'it names the board: ' + said.split('\n')[0]);
  ok(['first', 'second', 'third'].every(n => said.split(n).length === 2), 'every card is told of once');
  await front(true);
  const chip = p.locator('#tick .tk.vi');
  ok((await chip.innerText()).trim() === '3 need you', 'the chip: ' + await chip.innerText());
  const seen = [];
  for (let i = 0; i < 4; i++) { await chip.click(); await sleep(250); seen.push(await sel()); }
  ok(seen.join() === [first, second, third, first].join(), 'its clicks go through them in reading order and round again (' + seen + ')');
  ok(await p.evaluate(() => document.activeElement.closest && !!document.activeElement.closest('.plea')), 'with the cursor in the answer');
  const before = notices();
  await p.keyboard.type('blue'); await p.keyboard.press('Enter');
  ok(await waitFor(async () => /^\(2\) /.test(await p.title()), 8000), 'answered: the title counts down');
  ok(await waitFor(async () => await st(first) === 'done', 30000), 'and the agent finishes');
  ok(notices() === before, 'no notification while you are here');

  // --- the top bar at every width: with every chip there is
  const fail = await add({ agent: 'claude', name: 'breaks', prompt: 'FAIL_TASK', x: 700, y: 420 }, false);
  await p.evaluate(f => {   // (the chips, as many agents make them)
    window.__rt = renderTicker;
    const put = (id, s) => { const r = { ...S.rt.get(f), id, status: s }; S.nodes.set(id, { ...S.nodes.get(f), id, x: 5000, y: 5000 }); S.rt.set(id, r); };
    for (let i = 0; i < 12; i++) put('w' + i, 'busy');
    for (let i = 0; i < 10; i++) put('q' + i, 'waiting');
    for (let i = 0; i < 24; i++) put('d' + i, 'done');
    for (let i = 0; i < 2; i++) { put('f' + i, 'failed'); put('b' + i, 'blocked'); }
    renderTicker();
  }, fail);
  const bar = async w => {
    await p.setViewportSize({ width: w, height: 900 }); await sleep(120);
    return p.evaluate(() => {
      const r = x => x.getBoundingClientRect(), chips = [...document.querySelectorAll('#tick .tk')], all = [...document.querySelectorAll('#top .tk, #top .btn, #projName b')].filter(x => x.offsetWidth);
      const over = (x, y) => r(x).left < r(y).right - 1 && r(y).left < r(x).right - 1;
      return { chips: chips.length, cut: all.filter(x => r(x).left < 0 || r(x).right > innerWidth + 0.5 || x.scrollWidth > x.clientWidth + 1 && x.tagName !== 'B').map(x => x.textContent),
        lap: all.some((x, i) => all.slice(i + 1).some(y => over(x, y))), cls: document.querySelector('#top').className };
    });
  };
  for (const w of [2560, 1920, 1707, 1536, 1440, 1366, 1180, 1000, 820]) {
    const r = await bar(w);
    ok(r.chips === 6 && !r.cut.length && !r.lap, `${w} px: ${r.chips} chips, all whole${r.cls ? ' (' + r.cls + ')' : ''}${r.cut.length ? ', cut: ' + r.cut.join('|') : ''}${r.lap ? ', one over the other' : ''}`);
    if ([1920, 1366, 820].includes(w)) await p.screenshot({ path: `${W}/front-3-bar-${w}.png`, clip: { x: 0, y: 0, width: w, height: 60 } });
  }
  await bar(1366); await p.locator('#bMore').click();
  const more = await p.locator('.menu .mi').allInnerTexts();
  ok(['run flow', 'tidy', 'library'].every(t => more.some(m => m.includes(t))), '··· has the buttons the bar had no room for: ' + more.slice(0, 4).join(' | ').replace(/\n/g, ' '));
  await p.keyboard.press('Escape');
  await p.evaluate(() => { for (const id of [...S.rt.keys()]) if (/^[wqdfb]\d/.test(id)) { S.rt.delete(id); S.nodes.delete(id); } renderTicker(); });
  await p.setViewportSize({ width: 1600, height: 900 }); await sleep(200);
  ok(!(await p.evaluate(() => document.querySelector('#top').className)), 'with room again everything is back');

  // --- run flow, reset and stop all ask
  const out = () => p.evaluate(i => (S.rt.get(i) || {}).out || '', first);
  const had = await out(), dialog = p.locator('#modal:not([hidden]) .win.quit');
  ok(had.length > 0, 'there is a result to lose');
  ok(await p.locator('#bRun').evaluate(e => !e.classList.contains('pri')), 'run flow is a quiet button');
  await p.locator('#bRun').click();
  ok(await dialog.count() === 1, 'run flow asks: ' + (await dialog.innerText().catch(() => '')).replace(/\s+/g, ' '));
  ok(/1 result is cleared/.test(await dialog.innerText()) && /second/.test(await dialog.innerText()), 'and names what would be lost');
  await p.screenshot({ path: W + '/front-4-run.png' });
  await dialog.locator('button', { hasText: 'cancel' }).click(); await sleep(300);
  ok(await out() === had, 'cancel: nothing happened');
  for (const [item, want] of [['reset flow progress', 'reset every card?'], ['stop all agents', 'stop all agents?']]) {
    await p.locator('#bMore').click(); await p.locator('.menu .mi', { hasText: item }).click();
    ok((await dialog.innerText()).includes(want), item + ' asks');
    await p.keyboard.press('Escape'); ok(await dialog.count() === 0, 'esc leaves it');
  }
  ok(await out() === had, 'and the result is still there');

  // --- old cards say days
  const ages = await p.evaluate(() => [90, 3 * 3600, 30 * 3600, 1396.85 * 3600].map(s => age(Date.now() - s * 1000)));
  ok(ages.join() === '1m30s,3h0m,1d6h,58d', 'ages: ' + ages.join(', '));

  // --- how full the context is
  const session = JSON.parse(fs.readFileSync(W + '/proj/.weft/state.json', 'utf8'))[first].session;
  ok(!!session, 'the card has a session');
  const logs = process.env.CLAUDE_CONFIG_DIR + '/projects/p'; fs.mkdirSync(logs, { recursive: true });
  const say = (tokens, text) => fs.writeFileSync(path.join(logs, session + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: text } }) + '\n'
    + JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date().toISOString(), message: { id: 'm1', model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: { input_tokens: 2, cache_read_input_tokens: tokens }, content: [{ type: 'text', text: 'blue it is' }] } }) + '\n');
  const gauge = p.locator(`.nw[data-id="${first}"] .ctx`);
  ok(!(await gauge.isVisible()), 'no gauge while nothing is known');
  const turn = async (tokens, text) => { say(tokens, text); await p.evaluate(([i, t]) => req('send', { id: i, text: t, mode: 'auto' }), [first, text]); await sleep(900); say(tokens, text); await waitFor(async () => await st(first) === 'done', 20000); };
  await turn(302_000, 'Say hello.');
  ok(await waitFor(async () => (await gauge.innerText().catch(() => '')) === '82%', 8000), 'the card says how full its context is: ' + await gauge.innerText().catch(() => '-'));
  ok(await gauge.evaluate(e => e.classList.contains('near')) && /302k of about 368k/.test(await gauge.getAttribute('title')), 'nearly full, in amber: ' + (await gauge.getAttribute('title')).split('\n')[0]);
  await p.evaluate(i => { select([i]); centerOn(i); }, first); await sleep(300);
  ok((await p.locator('#omni').innerText()).includes('82% full'), 'the bar suggests to hand over');
  await p.evaluate(i => openNext(i), first);
  ok(await p.locator('#nextbar .ctxn').count() === 1, 'and so does "and then…"');
  await p.screenshot({ path: W + '/front-5-context.png' });
  await p.locator('#nextbar .ctxn .lnk').click();
  ok(await p.locator('#nextbar .seg button[aria-pressed=true]').first().innerText() === 'hand over', 'a click there turns it into a hand over');
  await p.keyboard.press('Escape');
  await p.evaluate(i => openFocus(i), first); await sleep(300);
  ok((await p.locator('#focus .fh2 .ctx').innerText()) === '82%', 'the terminal\'s head has it too');
  await p.screenshot({ path: W + '/front-6-term.png' });
  await p.locator('#focus .fh2 .ctx').click(); await sleep(200);
  ok(await p.locator('#nextbar:not([hidden])').count() === 1 && await p.locator('#focus:not([hidden])').count() === 0, 'a click on it opens the hand over');
  await p.keyboard.press('Escape');

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e); process.exit(1); });
