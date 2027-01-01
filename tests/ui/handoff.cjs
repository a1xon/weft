// Handing work over the way it is mostly done: *hand off* drawn from the ◇, then what the new agent should
// do typed into the bar at the bottom. The old agent writes its note first (told what comes next), the new
// one starts with it, the person's own requests and the state of the repository, in the old one's folder.
// And what goes wrong on the way: the old agent is stopped, or asks something, or the daemon is replaced.
const { chromium } = require(process.env.PLAYWRIGHT);
const fs = require('fs'); const cp = require('child_process');
const W = process.env.SANDBOX, BIN = process.env.WEFT_UI_BIN;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM });
  const p = await (await b.newContext({ viewport: { width: 1700, height: 900 } })).newPage();
  p.setDefaultTimeout(8000);
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const st = id => p.locator('.nw[data-id="' + id + '"]').getAttribute('data-st');
  const waitFor = async (fn, t = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < t) { if (await fn()) return true; await sleep(150); } return false; };
  const waitSt = (id, want, t = 45000) => waitFor(async () => want.includes(await st(id)), t);
  const line = id => p.locator('.nw[data-id="' + id + '"] .stx').innerText().catch(() => '');
  const received = id => { try { return fs.readFileSync(W + '/proj/.weft/run/received-' + id + '.log', 'utf8'); } catch { return ''; } };
  const node = id => p.evaluate(i => S.nodes.get(i), id);
  const open = async () => { await p.goto('about:blank'); await p.goto(fs.readFileSync(W + '/url.txt', 'utf8').trim()); await p.waitForFunction(() => loaded); await sleep(300); await p.evaluate(() => pad.open && closePad()); };
  const add = (n, run) => p.evaluate(([nd, r]) => req('node_add', { node: nd, run: r }).then(x => x.id), [n, run]);
  // *hand off* from the dial leaves a draft with its prompt open; the person goes to the bar instead
  const handOff = async (from, text, x, y) => {
    const id = await p.evaluate(([f, at]) => spawnHandoff(f, at), [from, { x, y }]);
    await p.locator('#omni textarea').click();
    await p.keyboard.type(text); await p.keyboard.press('Control+Enter');
    return id;
  };

  await open();
  const a = await add({ agent: 'claude', name: 'slug', prompt: 'Fix the slugify function in textkit/slug.py so that tests/test_slug.py passes.', x: 0, y: 0 }, true);
  const c = await add({ agent: 'claude', name: 'asks', prompt: 'ASK_QUESTION Choose a colour for the docs.', x: 0, y: 500 }, true);
  ok(await waitSt(a, ['done']), 'the first agent finishes');
  await p.evaluate(i => req('send', { id: i, text: 'Keep the public API.', mode: 'auto' }), a); await sleep(600);
  ok(await waitSt(a, ['done']), 'and a second request');

  const n = await handOff(a, 'take over here and run the whole suite', 420, 0);
  ok(await waitFor(async () => !(await node(n)).draft, 4000), 'what is typed into the bar sets the drawn hand-off going');
  ok((await node(n)).prompt === 'take over here and run the whole suite', 'and is what the card was asked: ' + (await node(n)).prompt);
  ok(await waitFor(async () => /taking over/.test(await line(n)), 4000), 'it waits for the note: ' + await line(n));
  ok(received(n) === '', 'nothing has reached it yet');
  ok(await waitFor(() => received(a).includes('will take over this work from you')), 'the old agent is asked for the note');
  ok(received(a).includes('> take over here and run the whole suite'), 'and told what comes next');
  ok(await waitFor(() => received(n).includes('Taking over from "slug"')), 'the new one is given the hand-over');
  const doc = received(n);
  for (const [want, what] of [['### Handover note from slug', 'the note'], ['goal: make the textkit tests pass', 'in the old agent\'s words'], ['### The original task\nFix the slugify', 'the task'],
    ['- Keep the public API.', 'what you asked after it'], ['branch: main', 'the branch'], ['uncommitted changes of "slug", yours now:\n  M textkit/slug.py', 'the files the old agent changed, as its own'],
    [`result ${a}\``, 'where to read more'], ['run the whole suite', 'what it is to do']]) ok(doc.includes(want), `it holds ${what}`);
  ok((doc.match(/Taking over from/g) || []).length === 1, 'once');
  ok(await waitSt(n, ['done']), 'and it does the work');
  await p.screenshot({ path: W + '/handoff-1.png' });
  const n2 = await handOff(n, 'go on', 840, 0);
  ok(await waitFor(() => received(n2).includes('Taking over from "')), 'handed on once more');
  ok((received(n2).match(/Taking over from/g) || []).length === 1 && received(n2).includes('- "slug" was asked: Fix the slugify'), 'the third agent still knows the first task, without the first document');

  // --- an agent that asks you something: handing over is the answer
  ok(await waitSt(c, ['attention']), 'another agent asks a question');
  const q = await handOff(c, 'blue. go on from here', 420, 500);
  ok(await waitFor(() => received(c).includes('will take over this work from you'), 20000), 'it is asked for the note at once, not after an answer');
  ok(await waitFor(() => received(q).includes('Taking over from "asks"')), 'and its work goes on in the new card');

  // --- an agent stopped while it is waited for
  const d = await add({ agent: 'claude', name: 'slow', prompt: 'Explain the wrap function. SLOW', x: 1200, y: 500 }, true);
  ok(await waitSt(d, ['busy'], 15000), 'an agent is working');
  const s = await handOff(d, 'finish this', 1600, 500);
  ok(await waitFor(async () => /waiting for slow to finish/.test(await line(s)), 5000), 'a busy agent finishes its step first: ' + await line(s));
  await p.evaluate(i => req('send', { id: i, text: 'and say hello', mode: 'auto' }), s);
  ok(await waitFor(async () => /finish this\n\nand say hello/.test((await node(s)).prompt), 3000), 'what is typed meanwhile joins what it is asked');

  // --- the daemon is replaced while it waits: it waits on
  cp.execFileSync(BIN, ['stop', W + '/proj', '--keep'], { stdio: 'ignore' }); await sleep(300);
  const url = cp.execFileSync(BIN, ['open', W + '/proj', '--no-open']).toString().trim().split('\n').pop().trim(); fs.writeFileSync(W + '/url.txt', url);
  await open();
  ok(await waitFor(async () => /taking over/.test(await line(s)), 8000), 'after the daemon was replaced it still waits: ' + await line(s));
  ok(received(s) === '', 'and has not started without the note');
  // (a message of several lines is one prompt for an agent that ran through a restart, too)
  ok(await waitFor(() => /=== prompt ===\n\[weft\] Request: another agent[^]*gotchas/.test(received(d)), 45000), 'the old agent finished its step and is asked (' + await st(d) + ', ' + await line(d) + '; ' + await line(s) + ')');
  ok(received(d).split('=== prompt ===').length === 3, 'in one prompt (' + (received(d).split('=== prompt ===').length - 1) + ' in all)');
  await p.evaluate(i => req('stop', { id: i }), d);
  ok(await waitFor(() => received(s).includes('Taking over from "slow"'), 30000), 'the old agent stopped: the new one goes on');
  ok(received(s).includes('and say hello'), 'with all it was asked');

  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e); process.exit(1); });
