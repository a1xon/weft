// weft edit: the extension's edit mode in a real Chromium (headless, extensions on) reaching weft
// through native messaging. A site of plain HTML files in a folder of the board, served by a plain
// server: text typed over on the page is written into the page's own file at once (white space,
// entities and bold kept; the same text twice told apart by its order; a text also in another file
// changed only in this page's), links and buttons do nothing while editing, esc drops a change,
// ctrl+z takes the last one back, a text in two places of the file asks which, text a script made
// goes onto the card that collects the site's changes (ctrl+z takes it off again), a reload keeps
// editing with what can be taken back, the right-click menu starts on the text it was opened on. A
// page a framework renders ("Vue") is not written: its changes gather on that card, done (ctrl+⏎)
// starts it (Claude, Sonnet, high, the prompt with every change). A site with no server here (a
// "live website": a name mapped to the test server) asks once which board collects for it. Needs
// a full Chromium (chrome-headless-shell has no extensions): CHROME, else Playwright's. The write
// menu: a model on this machine (a fake ollama here, at OLLAMA_HOST) writes the clicked text anew,
// put in place as if typed, and the page's search description, which goes onto the card.
const { chromium } = require(process.env.PLAYWRIGHT);
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const W = process.env.SANDBOX, BIN = process.env.WEFT_UI_BIN;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const ID = 'jbabimhfbehpngcbcpdllclojiebcomn';

function fullChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = path.join(process.env.HOME, '.cache/ms-playwright');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) { const p = path.join(cache, d, 'chrome-linux64/chrome'); if (fs.existsSync(p)) return p; }
  return '';
}
const flow = () => { try { return JSON.parse(fs.readFileSync(W + '/proj/.weft/flow.json', 'utf8')); } catch { return { nodes: [] }; } };
const received = id => { try { return fs.readFileSync(`${W}/proj/.weft/run/received-${id}.log`, 'utf8'); } catch { return ''; } };
const read = f => fs.readFileSync(f, 'utf8');
async function until(f, ms = 6000) {
  for (let t = 0; t < ms; t += 100) { const v = await f(); if (v) return v; await sleep(100); }
  return await f();
}

// a fake ollama for the write menu: what it was asked is kept; a search snippet when asked for one
const asked = [];
const SNIPPETS = 'Title: Schläger für jedes Spiel\nDescription: Finde den Schläger, der zu deinem Spiel passt: Hölzer und Beläge im Vergleich, mit Werten für Tempo, Spin und Kontrolle.\n\n'
  + 'Title: Tischtennis-Schläger im Vergleich\nDescription: Hölzer und Beläge nach Tempo, Spin und Kontrolle verglichen, damit du den Schläger findest, der zu deinem Spiel passt.';
const fakeOllama = require('http').createServer((req, res) => {
  let body = ''; req.on('data', d => { body += d; });
  req.on('end', () => {
    const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.url === '/api/tags') return json({ models: [{ name: 'gemma4:31b-it-q4_K_M', size: 20e9 }, { name: 'qwen4:35b-a3b', size: 36e9 }] });
    if (req.url === '/api/ps') return json({ models: [] });
    const b = JSON.parse(body); asked.push(b);
    const text = /search result snippet/.test(b.messages[0].content) ? SNIPPETS : 'Schläger für jedes Match';
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    for (const w of text.split(/(?<= )/)) res.write(JSON.stringify({ model: b.model, message: { role: 'assistant', content: w }, done: false }) + '\n');
    res.end(JSON.stringify({ model: b.model, message: { role: 'assistant', content: '' }, done: true, eval_count: 9, eval_duration: 1e9 }) + '\n');
  });
});

const S = W + '/proj/site';
const INDEX = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Shop</title>
<style>body{font:18px sans-serif;margin:40px} nav a{margin-right:24px} .cta{padding:10px 18px;font-size:20px;user-select:none} p{margin:14px 0}</style>
<nav><a href="/about.html" id="nav-docs">Docs</a><a href="/blog/">Blog</a></nav>
<main>
  <h1 id="plans">Plans</h1>
  <p id="fine">Prices
    without tax.</p>
  <p id="amp">Fast &amp; fair <b>pricing</b> for teams.</p>
  <button class="cta" id="buy" onclick="document.title = 'pressed'">Get started</button>
  <template><p>Choose a plan</p></template>
  <p id="choose">Choose a plan</p>
</main>
<footer><a href="/about.html" id="foot-docs">Docs</a> · <span id="copy">&copy; 2025 Shop</span></footer>
<script>const m = document.createElement('p'); m.id = 'made'; m.textContent = 'Made by a script'; document.querySelector('main').appendChild(m);</script>
</html>
`;
const ABOUT = `<!doctype html><html lang="en"><meta charset="utf-8"><title>About</title><h1>About us</h1><footer><span>&copy; 2025 Shop</span></footer></html>\n`;
const VUE = `<!doctype html><html lang="de"><meta charset="utf-8"><title>App</title><body style="font:18px sans-serif;margin:40px">
<div id="app"><h2 id="hello">Willkommen zurück</h2><p id="sub">Schläger für jedes Spiel</p></div>
<script>for (const id of ['hello', 'sub']) document.getElementById(id).__vueParentComponent = { type: { __name: 'Hello', __file: 'src/components/Hello.vue' }, parent: { type: { name: 'App', __file: 'src/App.vue' }, parent: null } };</script>
</body></html>
`;

(async () => {
  const chrome = fullChrome();
  if (!chrome) { console.log('SKIP edit: no full Chromium (set CHROME)'); return; }
  await new Promise(r => fakeOllama.listen(Number((process.env.OLLAMA_HOST || '127.0.0.1:11999').split(':').pop()), '127.0.0.1', r));

  // --- the extension, its host told to the test browser; the test copy may run anywhere (no
  // toolbar click headless) and opens its bar's shadow root so it can be read
  fs.mkdirSync(W + '/cfg/BraveSoftware/Brave-Browser', { recursive: true });
  const inst = spawnSync(BIN, ['extension'], { encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: W + '/data' } });
  ok(inst.status === 0, 'weft extension: ' + inst.stdout.split('\n')[0]);
  const ext = W + '/data/weft/extension';
  ok(fs.existsSync(ext + '/edit.js'), 'edit.js is among the extension files');
  const host = JSON.parse(fs.readFileSync(W + '/cfg/BraveSoftware/Brave-Browser/NativeMessagingHosts/weft.browser.json', 'utf8'));
  for (const d of /brave/.test(chrome) ? [] : [W + '/profile']) {
    fs.mkdirSync(d + '/NativeMessagingHosts', { recursive: true });
    fs.writeFileSync(d + '/NativeMessagingHosts/weft.browser.json', JSON.stringify(host));
  }
  const extT = W + '/ext-test';
  fs.cpSync(ext, extT, { recursive: true });
  const man = JSON.parse(read(extT + '/manifest.json'));
  ok(man.commands.edit && man.permissions.includes('contextMenus'), 'the manifest has the edit shortcut and the menu');
  man.host_permissions = ['<all_urls>'];
  fs.writeFileSync(extT + '/manifest.json', JSON.stringify(man));
  fs.writeFileSync(extT + '/edit.js', read(extT + '/edit.js').replace("attachShadow({ mode: 'closed' })", "attachShadow({ mode: 'open' })"));

  // --- the site: plain HTML files in the board's folder, served from their own folder
  fs.mkdirSync(S + '/blog', { recursive: true });
  fs.writeFileSync(S + '/index.html', INDEX);
  fs.writeFileSync(S + '/about.html', ABOUT);
  fs.writeFileSync(S + '/blog/index.html', '<h1>Blog</h1>\n');
  fs.writeFileSync(S + '/vue.html', VUE);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: S, stdio: 'ignore' });
  await sleep(800);

  const ctx = await chromium.launchPersistentContext(W + '/profile', {
    executablePath: chrome, headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${extT}`, `--load-extension=${extT}`, '--host-resolver-rules=MAP live.test 127.0.0.1'],
  });
  try {
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 });
    const p = await ctx.newPage();
    const perrs = []; p.on('pageerror', e => perrs.push(e.message));
    await p.goto(`http://127.0.0.1:${port}/`);
    await sleep(500);
    const editKey = menu => sw.evaluate(async m => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await edit(t, m); }, !!menu);
    const say = () => p.locator('weft-edit .msg').textContent({ timeout: 1000 }).catch(() => '');
    const on = () => p.evaluate(() => !!document.querySelector('weft-edit'));
    // the middle of a word of an element's text, and the word selected
    const wordAt = (sel, word) => p.evaluate(([sel, word]) => {
      const el = document.querySelector(sel);
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const i = t.data.indexOf(word);
        if (i < 0) continue;
        const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + word.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      return null;
    }, [sel, word]);
    const select = (sel, word) => p.evaluate(([sel, word]) => {
      const el = document.querySelector(sel);
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const i = t.data.indexOf(word);
        if (i < 0) continue;
        const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + word.length);
        getSelection().removeAllRanges(); getSelection().addRange(r);
        return true;
      }
      return false;
    }, [sel, word]);
    // click a word (editing starts there), select it, type over it, ⏎
    async function retype(sel, word, put, key = 'Enter') {
      const at = await wordAt(sel, word);
      if (!at) return false;
      await p.mouse.click(at.x, at.y); await sleep(150);
      await select(sel, word);
      await p.keyboard.type(put);
      if (key) await p.keyboard.press(key);
      return true;
    }

    // --- on: the bar, the hint
    await editKey(false);
    ok(await until(on, 3000), 'Alt+Shift+E puts the edit bar on the page');
    ok(/click a text to change it/.test(await say()), 'it says what to do: ' + await say());

    // --- a word typed over: into the file, the line break of the file kept
    await retype('#fine', 'without', 'including');
    let f = await until(() => read(S + '/index.html').includes('including tax.') && read(S + '/index.html'));
    ok(f && f.includes('<p id="fine">Prices\n    including tax.</p>'), 'the word is written into index.html, its line break kept');
    ok(/saved in site\/index\.html:7/.test(await until(async () => /saved/.test(await say()) && say())), 'the bar names the file and line: ' + await say());
    ok(await p.evaluate(() => document.querySelector('#fine').textContent.includes('including') && !document.querySelector('[contenteditable]')), 'the page shows it, and nothing stays editable');
    await p.screenshot({ path: W + '/edit-1-saved.png' });

    // --- bold kept, the entity kept
    await retype('#amp', 'pricing', 'prices');
    f = await until(() => read(S + '/index.html').includes('<b>prices</b>') && read(S + '/index.html'));
    ok(f && f.includes('<p id="amp">Fast &amp; fair <b>prices</b> for teams.</p>'), 'a word in bold stays in bold, & stays &amp;');

    // --- the same text twice in the file: the one on the page that was clicked (a link: nothing opens)
    const url = p.url();
    await retype('#foot-docs', 'Docs', 'Manual');
    f = await until(() => read(S + '/index.html').includes('>Manual<') && read(S + '/index.html'));
    ok(f && f.includes('id="nav-docs">Docs</a>') && f.includes('id="foot-docs">Manual</a>'), 'the second "Docs" is changed, not the first');
    ok(p.url() === url, 'the link did not open');

    // --- a text also in another file: changed in this page's file only
    await retype('#copy', '2025', '2026');
    f = await until(() => read(S + '/index.html').includes('2026') && read(S + '/index.html'));
    ok(f && f.includes('<span id="copy">&copy; 2026 Shop</span>') && read(S + '/about.html').includes('2025'), 'index.html changed (&copy; kept), about.html not');

    // --- a button (that cannot be selected): typed at its end, never pressed
    let at = await wordAt('#buy', 'started');
    await p.mouse.click(at.x, at.y); await sleep(150);
    await p.keyboard.press('End');
    await p.keyboard.type(' now');
    await p.keyboard.press('Enter');
    f = await until(() => read(S + '/index.html').includes('Get started now') && read(S + '/index.html'));
    ok(!!f, 'the button says "Get started now" in the file');
    ok(await p.title() === 'Shop', 'the button was not pressed (space, click, Enter)');

    // --- ctrl+z: the last change taken back, in the file and on the page
    await p.keyboard.press('Control+z');
    f = await until(() => !read(S + '/index.html').includes('Get started now') && read(S + '/index.html'));
    ok(f && f.includes('>Get started</button>'), 'ctrl+z takes the button text back in the file');
    ok(await p.evaluate(() => document.querySelector('#buy').textContent === 'Get started'), '... and on the page');

    // --- esc while typing: dropped, the file untouched
    const before = read(S + '/index.html');
    at = await wordAt('#plans', 'Plans');
    await p.mouse.click(at.x, at.y); await sleep(150);
    await p.keyboard.type('XYZ');
    await p.keyboard.press('Escape');
    await sleep(600);
    ok(await p.evaluate(() => document.querySelector('#plans').textContent === 'Plans') && read(S + '/index.html') === before, 'esc drops what was typed; the file is as it was');
    ok(await on(), 'and editing goes on');

    // --- in two places of the file (one the page does not show): which?
    await retype('#choose', 'a plan', 'your plan');
    const asks = await until(async () => /in 2 places/.test(await say()) && say());
    ok(!!asks, 'the bar asks which of the two places: ' + await say());
    ok(read(S + '/index.html') === before, 'nothing is written before the pick');
    await p.locator('weft-edit .msg button[data-p="1"]').click();
    f = await until(() => read(S + '/index.html').includes('Choose your plan') && read(S + '/index.html'));
    ok(f && f.includes('<template><p>Choose a plan</p></template>') && f.includes('<p id="choose">Choose your plan</p>'), 'the place picked is changed, the other not');

    // --- text a script made: onto the card that collects, the file untouched; ctrl+z takes it off
    const now = read(S + '/index.html');
    await retype('#made', 'script', 'robot');
    const kept = await until(async () => /on n\d+/.test(await say()) && say());
    ok(/in no HTML file: on n\d+ texts on 127\.0\.0\.1:\d+ \(1 change\)/.test(kept || ''), 'text in no HTML file goes on the card: ' + await say());
    ok(read(S + '/index.html') === now, 'the file is untouched');
    let coll = flow().nodes.find(n => n.collect && n.draft);
    ok(coll && coll.collect.items.length === 1 && coll.prompt.includes('"Made by a script" -> "Made by a robot"'), 'the card collects it: ' + (coll ? coll.id : 'none'));
    ok(await p.locator('weft-edit .done').isVisible(), 'done is offered');
    await p.keyboard.press('Control+z');
    ok(await until(async () => /taken back from n\d+ \(0 changes left\)/.test(await say())), 'ctrl+z takes it off the card: ' + await say());
    ok(await p.evaluate(() => document.querySelector('#made').textContent === 'Made by a script') && !(await p.locator('weft-edit .done').isVisible()),
      'the page says it again, nothing waits');
    ok(flow().nodes.find(n => n.id === coll.id).collect.items.length === 0, 'the card has nothing now');

    // --- a reload (a server that reloads after a save): still editing, and ctrl+z still works
    await p.reload(); await sleep(1200);
    ok(await until(on, 3000), 'after a reload the page is edited again');
    ok(/still editing/.test(await say()), 'it says so: ' + await say());
    await p.keyboard.press('Control+z');
    f = await until(() => read(S + '/index.html').includes('<p id="choose">Choose a plan</p>') && read(S + '/index.html'));
    ok(!!f, 'ctrl+z after the reload takes back the change made before it');

    // --- the right-click menu: editing starts on the text it was opened on
    at = await wordAt('#plans', 'Plans');
    await p.mouse.click(at.x, at.y, { button: 'right' }); await sleep(150);
    await editKey(true); await sleep(200);
    await p.keyboard.press('End');
    await p.keyboard.type(' & prices');
    await p.keyboard.press('Enter');
    f = await until(() => read(S + '/index.html').includes('Plans &amp; prices') && read(S + '/index.html'));
    ok(!!f, '"Edit text here" starts on the heading; typed text is written as HTML (&amp;)');

    // --- esc with nothing open: off
    await p.keyboard.press('Escape'); await sleep(300);
    ok(!(await on()), 'esc stops editing');
    await p.screenshot({ path: W + '/edit-2-off.png' });

    // --- a page a framework renders: its changes gather on the card, done starts it
    const vue = read(S + '/vue.html');
    await p.goto(`http://127.0.0.1:${port}/vue.html`); await sleep(500);
    await editKey(false);
    await until(on, 3000);
    await retype('#hello', 'zurück', 'daheim');
    ok(/vue renders this text: on n\d+/.test(await until(async () => /on n\d+/.test(await say()) && say()) || ''), 'Vue text goes on the card: ' + await say());
    await retype('#sub', 'jedes', 'dein');
    ok(await until(async () => /\(2 changes\)/.test(await say())), 'a second one on the same card: ' + await say());
    ok(read(S + '/vue.html') === vue, 'the file is not written (the text is the template\'s, or a translation\'s)');
    let card = flow().nodes.find(n => n.id === coll.id);
    ok(card.draft && card.collect.items.length === 2, 'the same card, still waiting');
    const t = card.prompt;
    ok(t.startsWith('I changed 2 texts by hand on 127.0.0.1:' + port + ', in the browser.'), 'the prompt: ' + t.slice(0, 90));
    ok(t.includes('1. "Willkommen zurück" -> "Willkommen daheim"\n   (on /vue.html, language de, h2#hello, <Hello> src/components/Hello.vue)'), 'with where it was seen and the component');
    ok(t.includes('2. "Schläger für jedes Spiel" -> "Schläger für dein Spiel"'), 'and the second');
    ok(card.agent === 'claude' && card.model === 'sonnet' && card.effort === 'high', 'a light agent: ' + [card.agent, card.model, card.effort].join(' '));
    await p.screenshot({ path: W + '/edit-3-collected.png' });
    await p.keyboard.press('Control+Enter');
    ok(await until(async () => /is on it: 2 texts changed in the code, Gemini writes the other languages/.test(await say())), 'done: ' + await say());
    ok(await until(() => !flow().nodes.find(n => n.id === coll.id).draft), 'the card starts');
    let got = false;
    for (let i = 0; i < 60 && !got; i++) { await sleep(300); got = /Willkommen daheim/.test(received(coll.id)) && /Schläger für dein Spiel/.test(received(coll.id)); }
    ok(got, 'its agent was given both');
    ok(!(await p.locator('weft-edit .done').isVisible()), 'nothing waits any more');
    await p.keyboard.press('Escape'); await sleep(300);

    // --- the write menu: a model on this machine writes the clicked text anew (the page as its file
    // has it again: a framework's text is never written to it)
    await p.goto(`http://127.0.0.1:${port}/vue.html`); await sleep(500);
    await editKey(false);
    await until(on, 3000);
    await p.locator('weft-edit .wr').click();
    ok(await until(async () => (await p.locator('weft-edit .wm option').allInnerTexts()).join('|') === 'qwen4:35b-a3b|gemma4:31b-it-q4_K_M'),
      'the write menu lists the models ollama has, the local agent\'s order first: ' + (await p.locator('weft-edit .wm option').allInnerTexts()).join('|'));
    ok(await p.locator('weft-edit .wacts button[data-w="rephrase"]').isDisabled(), 'nothing to rephrase before a text is clicked');
    const sub = await wordAt('#sub', 'Spiel');
    await p.mouse.click(sub.x, sub.y); await sleep(200);
    ok(!(await p.locator('weft-edit .wacts button[data-w="rephrase"]').isDisabled()), 'a text clicked: it can be written anew');
    await p.locator('weft-edit .wacts button[data-w="rephrase"]').click();
    ok(await until(async () => (await p.locator('weft-edit .wout .wo').count()) === 1, 10000), 'the answer is offered: ' + await p.locator('weft-edit .wst').innerText());
    const wa = asked[asked.length - 1];
    ok(wa && wa.model === 'qwen4:35b-a3b' && /reads clearly/.test(wa.messages[0].content) && wa.messages[1].content.endsWith('Schläger für jedes Spiel')
      && /A p on the web page "App" \(http:\/\/127\.0\.0\.1:\d+\/vue\.html\)\. What is written goes in its place/.test(wa.messages[1].content), 'asked to rephrase that text, with the page as context');
    ok(/qwen4 · rephrase · \d+ s · 9\.0 tok\/s/.test(await p.locator('weft-edit .wst').innerText()), 'how long it took: ' + await p.locator('weft-edit .wst').innerText());
    await p.locator('weft-edit .wout button[data-use="0"]').click(); await sleep(150);
    ok((await p.locator('#sub').innerText()) === 'Schläger für jedes Match', 'use puts it in place, as if typed');
    await p.keyboard.press('Enter');
    ok(await until(async () => /vue renders this text: on n\d+/.test(await say())), '⏎ keeps it like any change: ' + await say());
    let wcard = flow().nodes.find(n => n.collect && n.draft && !/live\.test/.test(n.collect.site));
    ok(wcard && wcard.prompt.includes('"Schläger für jedes Spiel" -> "Schläger für jedes Match"'), 'the card has it: ' + (wcard ? wcard.prompt.split('\n').filter(l => /->/.test(l)).join(' | ') : 'no card'));
    // the page's search snippet: the description used goes onto the card
    await p.locator('weft-edit .wacts button[data-w="seo"]').click();
    ok(await until(async () => (await p.locator('weft-edit .wout .wo').count()) === 2, 10000), 'two search snippets are offered');
    ok(/seo/.test(await p.locator('weft-edit .wst').innerText()) && /Write 3 options of a search result snippet/.test(asked[asked.length - 1].messages[0].content)
      && /Willkommen/.test(asked[asked.length - 1].messages[1].content), 'asked for them with what the page says');
    const lens = SNIPPETS.split('\n').filter(Boolean).map(l => l.replace(/^\w+: /, '').length).join(',');
    ok((await p.locator('weft-edit .wout .wo small').allInnerTexts()).join(',') === lens, 'each with its length in characters: ' + lens);
    await p.locator('weft-edit .wout button[data-sd="1"]').click();
    ok(await until(async () => /the search description: on n\d+ .*\(2 changes\)/.test(await say())), 'description → card: ' + await say());
    wcard = flow().nodes.find(n => n.id === wcard.id);
    ok(wcard.prompt.includes('"" -> "Hölzer und Beläge nach Tempo, Spin und Kontrolle verglichen, damit du den Schläger findest, der zu deinem Spiel passt."')
      && wcard.prompt.includes('the page\'s search description (<meta name="description">)'), 'on the card, for its agent to put where it comes from');
    await p.screenshot({ path: W + '/edit-5-write.png' });
    // a key typed into the menu's own field is that field's (esc there does not stop editing)
    await p.mouse.click(sub.x, sub.y); await sleep(200);
    await p.locator('weft-edit .whow').click(); await p.keyboard.type('kürzer'); await p.keyboard.press('Escape'); await sleep(200);
    ok(await on(), 'esc in the menu\'s field leaves editing on');
    await p.keyboard.press('Escape'); await sleep(200);
    await p.keyboard.press('Escape'); await sleep(300);

    // --- a live website (no server of it on this machine): which board collects is asked once
    await p.goto(`http://live.test:${port}/`); await sleep(500);
    await editKey(false);
    ok(await until(on, 3000), 'edit mode on a website weft has no folder for');
    await retype('#plans', 'Plans', 'Pricing');
    ok(await until(async () => /which board collects the text changes of live\.test:\d+/.test(await say())), 'the bar asks which board: ' + await say());
    await p.screenshot({ path: W + '/edit-4-board.png' });
    const opt = await p.evaluate(() => [...document.querySelector('weft-edit').shadowRoot.querySelectorAll('select.bd option')].map(o => o.value));
    const board = opt.find(d => /\/proj$/.test(d));
    ok(!!board, 'the board is among those offered: ' + opt.join(', '));
    await p.locator('weft-edit select.bd').selectOption(board);
    await p.locator('weft-edit .msg button[data-b]').click();
    ok(await until(async () => /on n\d+ texts on live\.test:\d+ \(1 change\)/.test(await say())), 'collected there: ' + await say());
    const live = flow().nodes.find(n => n.collect && n.draft && /live\.test/.test(n.collect.site));
    ok(live && live.prompt.includes('"Plans & prices" -> "Pricing & prices"') && live.id !== coll.id, 'on a card of its own: ' + (live ? live.id : 'none'));
    ok(read(S + '/index.html').includes('Plans &amp; prices'), 'no file written for a website');
    // the next page of the site: the board is known, the card still waits
    await p.keyboard.press('Escape'); await sleep(300);
    await p.goto(`http://live.test:${port}/about.html`); await sleep(500);
    await editKey(false);
    ok(await until(async () => /1 text change waits on n\d+/.test(await say())), 'another page of the site: the waiting change is told: ' + await say());
    await retype('h1', 'About', 'All about');
    ok(await until(async () => /\(2 changes\)/.test(await say())), 'without asking again: ' + await say());
    await p.keyboard.press('Escape'); await sleep(300);
    ok(!(await on()), 'esc stops; the changes stay on the card');
    ok(flow().nodes.find(n => n.id === live.id).collect.items.length === 2 && flow().nodes.find(n => n.id === live.id).draft, 'two, waiting for done');
    ok(perrs.length === 0, 'no errors on the pages: ' + perrs.join(' | '));
  } finally {
    await ctx.close();
    srv.kill();
    fakeOllama.close();
  }
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exitCode = fails ? 1 : 0;
})().catch(e => { console.error(e); process.exit(1); });
