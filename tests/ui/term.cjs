// The terminal of a card, opened large: what is typed there reaches the agent, and is seen at once.
const { chromium } = require(process.env.PLAYWRIGHT);
const fs = require('fs');
const W = process.env.SANDBOX;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM });
  const ctx = await b.newContext({ viewport: { width: 1600, height: 900 } });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const waitFor = async (fn, t = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < t) { if (await fn()) return true; await sleep(100); } return false; };
  await p.goto(fs.readFileSync(W + '/url.txt', 'utf8').trim()); await p.waitForSelector('#pad:not([hidden]) textarea'); await sleep(400);
  await p.keyboard.press('Escape'); await sleep(200);
  // what the page sends is written down: [op, args]
  await p.evaluate(() => { window.sent = []; const orig = send; window.send = (op, a) => { window.sent.push([op, a || {}]); orig(op, a); }; });
  const sent = op => p.evaluate(op => window.sent.filter(s => s[0] === op).map(s => s[1].k ?? s[1].text), op);
  const forget = () => p.evaluate(() => { window.sent.length = 0; });

  // a shell with a line editor: letters are echoed, the arrow keys move its cursor through them
  await p.evaluate(() => send('node_add', { node: { name: 'shell', agent: 'sh', x: 300, y: 200, cmd: "PS1='$ ' bash --norc --noprofile -i" }, run: true }));
  ok(await waitFor(async () => /\$/.test(await p.evaluate(() => ((S.rt.get('n1') || {}).pv || []).join('\n'))), 20000), 'a shell runs on a card');
  await p.locator('.nw[data-id="n1"] .live').click();
  ok(await waitFor(async () => (await p.locator('#term .r').count()) > 5, 5000), 'its terminal opens large');
  const text = () => p.locator('#term').innerText();
  const curAt = () => p.evaluate(() => { const c = document.querySelector('#term .cur'); if (!c) return null; const r = document.createRange(); r.setStart(c.closest('.r'), 0); r.setEndBefore(c); return { ch: c.textContent, col: r.toString().length }; });
  ok(await waitFor(async () => await p.evaluate(() => document.activeElement === termIn), 2000), 'and has the keyboard');

  // --- a letter is on the screen long before the next tick of the daemon (it used to wait for it: up to 100 ms)
  await p.evaluate(() => {
    window.lag = []; let at = 0;
    const orig = send; window.send = (op, a) => { if (op === 'text') at = performance.now(); orig(op, a); };
    new MutationObserver(() => { if (at) { window.lag.push(performance.now() - at); at = 0; } }).observe(document.querySelector('#term'), { childList: true, subtree: true, characterData: true });
  });
  for (const ch of 'abcdefghijklmnop') { await p.keyboard.press(ch); await sleep(130); }
  ok(await waitFor(async () => /\$ abcdefghijklmnop/.test(await text()), 5000), 'typed letters reach the shell and are shown');
  const lag = (await p.evaluate(() => window.lag)).sort((a, b) => a - b);
  const mid = lag[Math.floor(lag.length / 2)] || 999;
  ok(lag.length >= 12 && mid < 40, `a letter shows ${mid.toFixed(0)} ms after it was sent (middle of ${lag.length}: ${lag.map(x => x.toFixed(0)).join(' ')})`);

  // --- the cursor follows the arrow keys, though no letter on the screen changes
  const end = await curAt();
  ok(end && end.col === 18, 'the cursor stands behind what was typed (column ' + (end && end.col) + ')');
  await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft');
  ok(await waitFor(async () => { const c = await curAt(); return c && c.col === 15 && c.ch === 'n'; }, 3000), '← three times: it stands on the "n" (' + JSON.stringify(await curAt()) + ')');
  await p.keyboard.press('Home');
  ok(await waitFor(async () => { const c = await curAt(); return c && c.col === 2 && c.ch === 'a'; }, 3000), 'Home: on the first letter');
  await p.keyboard.press('End');
  ok(await waitFor(async () => { const c = await curAt(); return c && c.col === 18; }, 3000), 'End: behind the last again');
  ok((await p.locator('#term .cur').evaluate(e => getComputedStyle(e).backgroundColor)) !== 'rgba(0, 0, 0, 0)', 'and it is a solid block');
  await sleep(100);
  const off = await p.evaluate(() => { const a = document.querySelector('#term .cur').getBoundingClientRect(), b = termIn.getBoundingClientRect(); return [Math.abs(a.left - b.left), Math.abs(a.top - b.top)]; });
  ok(off[0] <= 2 && off[1] <= 2, 'the field that takes the letters stands on it (an input method shows what it composes there)');

  // --- the keyboard stays with the agent
  await p.locator('#focus .fh2 .nm').click();
  ok(await p.evaluate(() => document.activeElement === termIn), 'a click on the header does not take the keyboard');
  await p.keyboard.press('q');
  ok(await waitFor(async () => /abcdefghijklmnopq/.test(await text()), 3000), 'the next letter still goes to the shell');
  // a double click selects a word: the keyboard is off the field, yet the next key is the agent's
  const row = p.locator('#term .r', { hasText: 'abcdefghijklmnopq' }).first();
  const rb = await row.boundingBox();
  await p.mouse.dblclick(rb.x + 60, rb.y + rb.height / 2);
  ok((await p.evaluate(() => String(getSelection()))).includes('abcdefghijklmnopq'), 'a double click selects a word of the output');
  await p.keyboard.down('Control');
  ok((await p.evaluate(() => String(getSelection()))).includes('abcdefghijklmnopq'), 'ctrl held down leaves the selection (ctrl+c copies it)');
  await forget();
  await p.keyboard.press('c'); await p.keyboard.up('Control');
  ok((await sent('key')).length === 0, 'and ctrl+c with a selection is not sent to the shell as an interrupt');
  await p.keyboard.press('r');
  ok(await waitFor(async () => /abcdefghijklmnopqr/.test(await text()), 3000), 'and the key after it is typed into the shell all the same');
  ok(await p.evaluate(() => document.activeElement === termIn), 'which has the keyboard again');
  // a plain click on the text gives it back without a key
  await p.evaluate(() => document.activeElement.blur());
  await p.mouse.click(rb.x + 400, rb.y + rb.height / 2);
  ok(await p.evaluate(() => document.activeElement === termIn), 'a click on the text gives the keyboard back');

  // --- nothing typed here is a shortcut of the canvas
  await forget();
  await p.keyboard.press('Control+k');
  ok((await sent('key')).join() === 'C-k' && await p.evaluate(() => document.activeElement === termIn), 'ctrl+k goes to the shell only (the bar under the terminal does not open its commands)');
  await p.keyboard.press('Control+u'); await sleep(200);

  // --- letters put together by the system (a dead key and a letter, an input method) arrive whole
  await p.keyboard.insertText('ô'); await p.keyboard.insertText('^'); await p.keyboard.insertText('`');
  ok(await waitFor(async () => /\$ ô\^`/.test(await text()), 3000), 'ô, ^ and ` (dead keys on a German keyboard) are typed (' + (await sent('text')).join('') + ')');
  await p.keyboard.type(' x y'); 
  ok(await waitFor(async () => /\$ ô\^` x y/.test(await text()), 3000), 'spaces too');
  await p.keyboard.press('Control+u');
  // a paste is sent as one
  await forget();
  await p.evaluate(() => { const d = new DataTransfer(); d.setData('text/plain', 'echo pasted'); termIn.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); });
  ok(await waitFor(async () => /\$ echo pasted/.test(await text()), 3000) && (await sent('text')).join('|') === 'echo pasted', 'a paste goes in as one piece');
  await p.keyboard.press('Control+u');

  // --- ctrl+z: a shell gets it, an agent's program does not (it would suspend itself for good)
  await forget();
  await p.keyboard.press('Control+z'); await sleep(100);
  ok((await sent('key')).join() === 'C-z', 'ctrl+z reaches a command card\'s shell');
  // the window not being the one typed into shows as a hollow cursor
  await p.evaluate(() => dispatchEvent(new Event('blur')));
  ok((await p.locator('#term .cur').evaluate(e => getComputedStyle(e).backgroundColor)) === 'rgba(0, 0, 0, 0)', 'another window in front: the cursor is hollow');
  await p.evaluate(() => dispatchEvent(new Event('focus')));
  ok((await p.locator('#term .cur').evaluate(e => getComputedStyle(e).backgroundColor)) !== 'rgba(0, 0, 0, 0)', 'back: solid again');
  await p.locator('#focus .btn', { hasText: 'back to canvas' }).click();
  ok(await p.locator('#focus').isHidden(), 'the button leaves');

  await p.evaluate(() => send('node_add', { node: { name: 'agent', agent: 'claude', prompt: 'LONG=30 count slowly', x: 300, y: 520 }, run: true }));
  ok(await waitFor(async () => ['busy', 'starting'].includes(await p.locator('.nw[data-id="n2"]').getAttribute('data-st')), 40000), 'an agent works');
  await p.evaluate(() => openFocus('n2'));
  ok(await waitFor(async () => (await p.locator('#term .r').count()) > 5 && await p.evaluate(() => document.activeElement === termIn), 5000), 'its terminal opens');
  await forget();
  await p.keyboard.press('Control+z'); await sleep(100);
  ok((await sent('key')).join() === 'C-_', 'ctrl+z in Claude Code takes back what was typed (its ctrl+_), it is not suspended');
  await forget();
  await p.keyboard.press('Shift+Enter'); await sleep(100);
  ok((await sent('key')).join() === 'M-Enter', 'shift+enter is still its new line');
  await forget();
  await p.keyboard.press('Escape'); await sleep(150);
  ok((await sent('key')).join() === 'Escape' && await p.locator('#focus').isVisible(), 'Esc goes to the agent too, and the terminal stays');
  await p.mouse.click(5, 5);
  ok(await p.locator('#focus').isHidden(), 'a click outside leaves');
  await p.keyboard.press('f'); await sleep(100);
  ok(await p.locator('#focus').isHidden() && !errs.length, 'and the keys are the canvas\'s again' + (errs.length ? ' (' + errs.join('; ') + ')' : ''));

  // --- links: Codex shows a markdown link by its label alone (underlined); the address is in the session log its
  // process keeps open. A card whose process holds such a log open: its labels and web addresses can be clicked
  const logDir = W + '/codex-home/sessions/2026/12/15', log = logDir + '/rollout-2026-12-15T10-00-00-x.jsonl';
  fs.mkdirSync(logDir, { recursive: true });
  const said = t => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] } });
  fs.writeFileSync(log, [JSON.stringify({ type: 'session_meta', payload: { cwd: W + '/proj' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: '[Tool link](nope.md)' } }),
    said('**[Read me](README.md)** · [Gone file](gone/old.md:12)'), ''].join('\n'));
  const show = 'printf "\\033[1;4mRead me\\033[0m \\302\\267 \\033[4mGone file\\033[0m \\302\\267 \\033[4mTool link\\033[0m \\302\\267 docs at https://example.org/a?b=1.\\n"';
  await p.evaluate(([log, show]) => send('node_add', { node: { name: 'codexish', agent: 'sh', x: 900, y: 200, cmd: `bash -c 'exec 9<${log}; ${show}; exec sleep 600'` }, run: true }), [log, show]);
  ok(await waitFor(async () => /Read me/.test(await p.evaluate(() => ((S.rt.get('n3') || {}).pv || []).join('\n'))), 20000), 'a card shows underlined labels (as Codex does)');
  await p.evaluate(() => openFocus('n3'));
  const href = sel => p.evaluate(sel => { const e = document.querySelector(sel); return e && e.dataset.href; }, sel);
  ok(await waitFor(async () => (await href('#term .tl.U')) != null, 5000), 'its terminal makes a label a link');
  ok(await href('#term i.U.tl') === W + '/proj/README.md', 'the label goes to the file it named, as a full path from the session\'s folder (' + await href('#term i.U.tl') + ')');
  const labels = await p.evaluate(() => [...document.querySelectorAll('#term .tl')].map(e => [e.textContent, e.dataset.href]));
  ok(labels.some(([t, h]) => t === 'Gone file' && h === W + '/proj/gone/old.md:12'), 'a link to a file that is not there keeps where it pointed (' + JSON.stringify(labels) + ')');
  ok(!labels.some(([t]) => t === 'Tool link'), 'what a tool printed is no link of the agent\'s');
  ok(labels.some(([t, h]) => t === 'https://example.org/a?b=1' && h === t), 'a web address in the text is a link, without the full stop after it');
  await p.evaluate(() => { window.opened = []; window.open = (u) => { window.opened.push(u); return null; }; });
  await p.locator('#term .tl', { hasText: 'https://example.org' }).click();
  ok((await p.evaluate(() => window.opened)).join() === 'https://example.org/a?b=1', 'a click opens the web address in the browser');
  await p.locator('#term .tl', { hasText: 'Gone file' }).click();
  ok(await waitFor(async () => /not there/.test(await p.locator('.toast').allInnerTexts().then(a => a.join(' '))), 3000), 'a file that is not there says so instead of opening');
  await forget();
  ok(await p.evaluate(() => document.activeElement === termIn), 'the keyboard stays with the agent');
  await p.evaluate(() => closeFocus());
  ok(!errs.length, 'no page errors' + (errs.length ? ' (' + errs.join('; ') + ')' : ''));

  console.log(fails ? `${fails} FAILED` : 'TERM OK');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
