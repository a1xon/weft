// The scratchpad beside a terminal: a selection lands in it tidied, and a ring opens on it; so does one on
// any part selected in the pad, and a press beside the ring closes it. A model on this machine works on
// that part (a fake ollama here, at OLLAMA_HOST, see run.sh): each answer stands in the text under its
// part, several at once, until it is put in, sent to the card or dropped. Loose notes, each card its own.
const { chromium } = require(process.env.PLAYWRIGHT);
const fs = require('fs');
const http = require('http');
const W = process.env.SANDBOX;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// ---- a fake ollama: what it was asked is kept, the answer streams a word at a time
const asked = []; let slow = false, hungUp = 0;
const PORT = Number((process.env.OLLAMA_HOST || '127.0.0.1:11999').split(':').pop());
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', d => { body += d; });
  req.on('end', async () => {
    const json = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.url === '/api/tags') return json(200, { models: [{ name: 'qwen4:35b-a3b', size: 36e9 }, { name: 'gemma4:31b-it-q4_K_M', size: 20e9 }, { name: 'nomic-embed-text:latest', size: 2e8 }] });
    if (req.url === '/api/ps') return json(200, { models: [{ name: 'gemma4:31b-it-q4_K_M', model: 'gemma4:31b-it-q4_K_M' }] });
    if (req.url !== '/api/chat') return json(404, { error: 'not here' });
    const b = JSON.parse(body); asked.push({ b, http: req.httpVersion });
    if (b.model.startsWith('missing')) return json(404, { error: `model '${b.model}' not found` });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    let gone = false; res.on('close', () => { if (!res.writableFinished) { gone = true; hungUp++; } });
    const words = slow ? Array(60).fill('slow ') : ['The ', 'numbers ', 'one ', 'to ', 'sixty.'];
    for (const w of words) {
      if (gone) return;
      res.write(JSON.stringify({ model: b.model, message: { role: 'assistant', content: w }, done: false }) + '\n');
      await sleep(slow ? 300 : 80);
    }
    res.end(JSON.stringify({ model: b.model, message: { role: 'assistant', content: '' }, done: true, eval_count: 5, eval_duration: 5e8 }) + '\n');
  });
});

(async () => {
  await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
  const b = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM });
  const ctx = await b.newContext({ viewport: { width: 1700, height: 950 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const p = await ctx.newPage(); p.setDefaultTimeout(8000);
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const waitFor = async (fn, t = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < t) { if (await fn()) return true; await sleep(50); } return false; };
  const url = fs.readFileSync(W + '/url.txt', 'utf8').trim();
  await p.goto(url); await p.waitForSelector('#pad:not([hidden]) textarea'); await sleep(400);
  await p.keyboard.press('Escape'); await sleep(200);
  const spy = () => p.evaluate(() => { window.sent = []; const orig = send; window.send = (op, a) => { window.sent.push([op, a || {}]); orig(op, a); }; });
  await spy();
  const sent = op => p.evaluate(op => window.sent.filter(s => s[0] === op).map(s => s[1]), op);
  const text = () => p.evaluate(() => ED.text);
  const pageText = () => p.locator('#edta').innerText();
  const ring = () => p.evaluate(() => !dial.hidden);
  const mark = () => p.evaluate(() => (ED.part ? ED.text.slice(ED.part.s, ED.part.e) : null));
  const boxes = () => p.evaluate(() => [...document.querySelectorAll('.edc')].map(e => [e.querySelector('.edl').textContent, e.className.replace('edc ', '')]));
  const write = async t => { await p.evaluate(() => { for (const r of [...edRuns()]) edDrop(r); edCaret(0); document.execCommand('selectAll'); document.execCommand('delete'); }); await p.locator('#edta').focus(); await p.keyboard.insertText(''); await p.evaluate(t => document.execCommand('insertText', false, t), t); };
  // a part of the pad selected with the mouse, from the start of one text in it to the end of another
  const drag = async (a, z = a) => {
    const q = await p.evaluate(([a, z]) => { const d = edDoc(), i = ED.text.indexOf(a), j = ED.text.indexOf(z) + z.length, r = edRange(d, i, i + 1).getBoundingClientRect(), t = edRange(d, j - 1, j).getBoundingClientRect(); return [r.left + 1, r.top + 8, t.right - 1, t.top + 8]; }, [a, z]);
    await p.mouse.move(q[0], q[1]); await p.mouse.down(); await p.mouse.move(q[2], q[3], { steps: 5 }); await p.mouse.up(); await sleep(60);
  };
  const slice = k => p.evaluate(k => { const r = dial.querySelector(`.dpill[data-k="${k}"]`).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, k);
  const pick = async k => { const q = await slice(k); await p.mouse.move(...q); await p.mouse.click(...q); await sleep(50); };
  const ready = () => waitFor(() => p.evaluate(() => edRuns().length > 0 && edRuns().every(r => r.done)), 8000);

  // a shell prints one line longer than its terminal is wide: the terminal breaks it, inside words
  const LINE = Array.from({ length: 60 }, (_, i) => 'n' + (i + 1)).join(' ');
  await p.evaluate(() => send('node_add', { node: { name: 'shell', agent: 'sh', x: 300, y: 200, cmd: "PS1='$ ' bash --norc --noprofile -i" }, run: true }));
  ok(await waitFor(async () => /\$/.test(await p.evaluate(() => ((S.rt.get('n1') || {}).pv || []).join('\n'))), 20000), 'a shell runs on a card');
  await p.locator('.nw[data-id="n1"] .live').click();
  ok(await waitFor(async () => (await p.locator('#term .r').count()) > 5, 5000), 'its terminal opens large');
  const at = await p.evaluate(() => [document.querySelector('#focus .win').getBoundingClientRect(), document.querySelector('#ed').getBoundingClientRect()].map(r => [r.left, r.right, r.top, r.bottom]));
  ok(at[1][0] > at[0][1] && at[1][1] <= 1700, `the scratchpad to the right of it, inside the window (${JSON.stringify(at)})`);
  ok((await p.locator('#ed .btn').count()) === 1 && await p.locator('#focus .edbtn').getAttribute('aria-pressed') === 'true', 'no row of general buttons in it: only the model; its button in the header shows it open');
  ok(await waitFor(async () => /^qwen4/.test(await p.locator('.edm').innerText()), 3000), 'the model is the local agent\'s first: ' + await p.locator('.edm').innerText());
  await p.keyboard.type(`echo "${LINE}"`); await p.keyboard.press('Enter');
  ok(await waitFor(async () => (await p.locator('#term').innerText()).replace(/\n/g, '').includes(LINE + '$'), 5000), 'the shell printed it');

  // ---- select it in the terminal: it lands as the one line it was, and the ring is there for it
  const rows = await p.evaluate(() => {
    const all = [...document.querySelectorAll('#term .r')]; let i = all.length - 1; while (i >= 0 && !all[i].textContent.startsWith('n1 n2')) i--;
    let j = i; while (j < all.length && !all[j].textContent.includes('n60')) j++;
    const w = document.createTreeWalker(all[j], NodeFilter.SHOW_TEXT); let t, e = null; while ((t = w.nextNode())) { const k = t.data.indexOf('n60'); if (k >= 0) { const r = document.createRange(); r.setStart(t, k + 2); r.setEnd(t, k + 3); e = r.getBoundingClientRect(); } }
    const a = all[i].getBoundingClientRect(); return { n: j - i + 1, a: [a.left + 1, a.top + 8], e: [e.right - 1, e.top + 8] };
  });
  ok(rows.n > 1, `the line takes ${rows.n} rows of the terminal`);
  const selectLine = async () => { await p.mouse.move(...rows.a); await p.mouse.down(); await p.mouse.move(...rows.e, { steps: 6 }); await p.mouse.up(); await sleep(120); };
  await selectLine();
  ok((await text()) === LINE, 'selected, it lands whole, the breaks taken out: ' + JSON.stringify((await text()).slice(0, 60)));
  ok(await ring() && (await mark()) === LINE, 'a ring opens, for what landed');
  const centre = await p.evaluate(() => [parseFloat(dial.style.left), parseFloat(dial.style.top)]);
  ok(Math.abs(centre[1] - rows.e[1]) < 200 && centre[0] >= 164, `at the pointer, kept inside the window (${centre} for ${rows.e.map(Math.round)})`);
  ok((await p.locator('#dial .dpill').allInnerTexts()).join() === 'say…,explain,answer,more,copy,prompt,shorter,rephrase', 'eight slices: ' + (await p.locator('#dial .dpill').allInnerTexts()).join());
  await p.keyboard.press('Control+c'); await sleep(80);
  ok(!(await ring()) && (await p.evaluate(() => navigator.clipboard.readText())).replace(/\n/g, '') === LINE && !(await sent('key')).some(k => k.k === 'C-c'),
    'ctrl+c copies what is selected in the terminal (it does not interrupt the agent), and the ring goes');
  await selectLine();
  ok((await text()) === LINE && await ring(), 'the same selected again does not land twice, the ring opens for the one that is there');
  await pick('copy'); await sleep(80);
  ok((await p.evaluate(() => navigator.clipboard.readText())) === LINE, 'its left slice copies the tidied text');
  await p.mouse.click(rows.a[0] + 200, rows.e[1] + 60); await sleep(50); await p.keyboard.type('true');
  ok(await waitFor(async () => /\$ true/.test(await p.locator('#term').innerText()), 3000), 'what is typed next goes to the terminal'); await p.keyboard.press('Enter');
  // a double click on one word is for copying, it does not land
  await p.mouse.dblclick(rows.a[0] + 4, rows.a[1]); await sleep(350);
  ok((await text()) === LINE && !(await ring()), 'a word picked by a double click does not land');

  // ---- a part of the pad: the ring, and every way out of it
  await write('Hello there.\n\nShall I push it? Which branch?\n\nthird');
  await drag('Shall', 'branch?');
  ok(await ring() && (await mark()) === 'Shall I push it? Which branch?' && /these 6 words/.test(await p.locator('.dcap').innerText()), 'a part selected in the pad opens the ring, for that part only');
  await p.mouse.move(...await slice('answer'));
  ok((await p.locator('#dial .dpill.on').innerText()) === 'answer' && /your reply/.test(await p.locator('.dcap').innerText()), 'the slice under the pointer is marked and says what it does');
  const far = await p.evaluate(() => { const r = edRange(edDoc(), 2, 3).getBoundingClientRect(); return [r.left, r.top + 8]; });
  await p.mouse.click(...far); await sleep(50);
  ok(!(await ring()) && (await p.evaluate(() => edSel(edDoc()).s)) < 4 && !asked.length, 'a press beside the ring closes it, and puts the cursor where it was');
  await drag('Shall', 'branch?'); await p.mouse.click(1690, 20); await sleep(50);
  ok(!(await ring()) && (await p.evaluate(() => S.focus)) === 'n1', 'a press on the dark around closes the ring, not the terminal with it');
  await drag('Shall', 'branch?'); await p.keyboard.press('Escape');
  ok(!(await ring()) && (await p.evaluate(() => document.activeElement.id)) === 'edta' && !(await sent('key')).some(k => k.k === 'Escape'), 'esc closes it; the pad keeps the keyboard, the agent hears nothing');
  await drag('third'); await p.keyboard.type('X');
  ok(!(await ring()) && (await text()).endsWith('\n\nX'), 'typing closes it and writes over the part, as without a ring');
  await p.keyboard.press('Control+z'); ok((await text()).endsWith('third'), 'ctrl+z takes that back');
  const w = await p.evaluate(() => { const r = edRange(edDoc(), 7, 8).getBoundingClientRect(); return [r.left + 2, r.top + 8]; });
  await p.mouse.dblclick(...w); await sleep(40); const soon = await ring();
  ok(!soon && await waitFor(ring, 1000) && (await mark()) === 'there', 'a double click opens it for the word, a moment later (a third click may follow)');
  await p.keyboard.press('Escape');

  // ---- two answers at once, each under its part, with the text making room
  slow = false;
  await drag('Shall', 'branch?'); await pick('answer');
  await drag('third'); await pick('rephrase');
  ok(await waitFor(async () => asked.length === 2, 5000), 'two parts are asked about, one after the other without waiting');
  const [a1, a2] = asked.map(a => a.b);
  ok(a1.model === 'qwen4:35b-a3b' && a1.stream === true && a1.think === false && asked[0].http === '1.0', 'the model picked, streamed, no thinking, over HTTP/1.0');
  ok(a1.messages[1].content.endsWith('Shall I push it? Which branch?') && !a1.messages[1].content.includes('Hello there') && /What the text is about[\s\S]*card "shell"/.test(a1.messages[1].content), 'answer: that part only, with the card named as context');
  ok(/reads clearly/.test(a2.messages[0].content) && a2.messages[1].content.endsWith('third') && !/What the text is about/.test(a2.messages[1].content), 'rephrase: its own part, no context');
  await p.evaluate(() => edCaret(0)); await p.keyboard.type('Oh. ');
  ok(await ready() && JSON.stringify(await boxes()) === '[["answer","edready"],["rephrase","edready"]]', 'both answers are there: ' + JSON.stringify(await boxes()));
  ok((await p.evaluate(() => edRuns().map(r => ED.text.slice(r.s, r.e)).join('|'))) === 'Shall I push it? Which branch?|third', 'each still knows its part, though something was written above meanwhile');
  const lay = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.edc')].map(e => e.getBoundingClientRect()), d = edDoc();
    const l = d.lines.filter(x => x.e > x.s).map(x => edRange(d, x.s, x.e).getBoundingClientRect());   // (three lines with words)
    return { over: c.some(x => l.some(y => y.top < x.bottom - 1 && y.bottom > x.top + 1)), under: c[0].top - l[1].bottom, c1: c[1].top - l[2].bottom };
  });
  ok(!lay.over && lay.under >= 0 && lay.under < 16 && lay.c1 >= 0 && lay.c1 < 16, 'each stands right under its part and covers no line of the text ' + JSON.stringify(lay));
  ok(/^qwen4 · \d+ s$/.test(await p.locator('.edc .edst').first().innerText()), 'with the model and the time it took: ' + await p.locator('.edc .edst').first().innerText());
  ok((await p.locator('.edc .btn.pri').allInnerTexts()).join() === 'keep below,replace', 'an answer is kept below first, a rephrase replaces first');
  await p.locator('.edc', { hasText: 'rephrase' }).locator('.btn', { hasText: 'replace' }).click();
  ok((await text()).endsWith('branch?\n\nThe numbers one to sixty.') && (await boxes()).length === 1, 'replace puts it in place of its part');
  await p.keyboard.press('Control+z'); ok((await text()).endsWith('branch?\n\nthird'), 'ctrl+z takes back just that');
  await drag('push it'); await pick('shorter'); await waitFor(async () => (await boxes()).length === 2, 2000); await ready();
  await p.locator('.edc', { hasText: 'shorter' }).locator('.btn', { hasText: 'keep below' }).click();
  ok((await text()) === 'Oh. Hello there.\n\nShall I push it? Which branch?\n\nThe numbers one to sixty.\n\nthird', 'below a part inside a line: after the whole line, blank lines around it: ' + JSON.stringify(await text()));
  await p.locator('.edc', { hasText: 'answer' }).locator('.btn', { hasText: 'send to cli' }).click(); await sleep(100);
  ok((await sent('send')).map(s => s.text).join() === 'The numbers one to sixty.' && !(await boxes()).length, 'an answer goes to the card from its box, and the box goes');
  ok(await waitFor(async () => /\$ The numbers one to sixty\./.test(await p.locator('#term').innerText()), 4000), 'it arrives in the terminal');

  // ---- the left slice sends just that part; ctrl+enter the paragraph the cursor is in
  await write('a note for me\n\necho from-the-pad\n\necho second-one\nstays here');
  await drag('echo from-the-pad'); await p.mouse.move(...await slice('send'));
  const side = await p.evaluate(() => { const r = dial.querySelector('.dpill[data-k=send]').getBoundingClientRect(); return r.right < parseFloat(dial.style.left); });
  ok(side && /to shell, as the bar would/.test(await p.locator('.dcap').innerText()), 'send is the slice to the left, where the terminal is, and names the card');
  await pick('send');
  ok(await waitFor(async () => /\$ echo from-the-pad\s*\nfrom-the-pad/.test(await p.locator('#term').innerText()), 5000), 'that part runs in the card, nothing else of the pad');
  ok((await text()).includes('echo from-the-pad') && await p.evaluate(() => document.activeElement.id === 'edta' && getSelection().isCollapsed), 'it stays in the pad, no longer selected (the next letter would write over it)');
  await p.evaluate(() => edCaret(ED.text.indexOf('second-one'))); await p.keyboard.press('Control+Enter'); await sleep(80);
  ok((await sent('send')).pop().text === 'echo second-one\nstays here', 'ctrl+enter sends the paragraph the cursor is in, not the whole pad');

  // ---- from the keyboard: tab, arrows, enter
  const n0 = asked.length;
  await p.evaluate(() => edCaret(3)); await p.keyboard.press('Tab');
  ok(await ring() && (await mark()) === 'a note for me', 'tab opens the ring on the paragraph the cursor is in');
  await p.keyboard.press('ArrowRight'); const k1 = await p.locator('.dpill.on').innerText(); await p.keyboard.press('ArrowDown'); const k2 = await p.locator('.dpill.on').innerText();
  ok(k1 === 'say…' && k2 === 'explain', `the arrows turn to a slice: ${k1}, ${k2}`);
  await p.keyboard.press('Enter');
  ok(!(await ring()) && await waitFor(async () => asked.length === n0 + 1, 3000) && /Explain in plain words/.test(asked[n0].b.messages[0].content), 'enter picks it');
  await ready(); await p.locator('.edc .ib').click();
  ok(!(await boxes()).length && await p.evaluate(() => document.activeElement.id === 'edta'), 'x drops the answer, the pad keeps the keyboard');

  // ---- the second ring, and the person's own words
  await drag('a note for me'); await pick('more');
  ok((await p.locator('#dial .dpill').allInnerTexts()).join() === 'fix,summary,titles,back,seo,pitch' && (await mark()) === 'a note for me', 'more: a second ring for the same part');
  await pick('back'); await pick('say');
  ok(await p.evaluate(() => document.activeElement.className === 'edhow'), 'say… asks what should happen with it, under the part');
  await p.mouse.click(rows.a[0] + 300, rows.e[1] + 200); await sleep(60);
  ok(!(await p.locator('.edsay').count()), 'a press elsewhere closes it while it is empty');
  await drag('a note for me'); await pick('say'); await p.keyboard.type('as a haiku'); await p.keyboard.press('Enter');
  ok(await waitFor(async () => asked.length === n0 + 2, 3000) && /Do this with the text: as a haiku/.test(asked[n0 + 1].b.messages[0].content) && (await boxes())[0][0] === 'as a haiku', 'the own instruction is asked, its box is named after it');
  await ready(); await p.locator('.edc .btn', { hasText: 'copy' }).click(); await sleep(80);
  ok((await p.evaluate(() => navigator.clipboard.readText())) === 'The numbers one to sixty.', 'copy puts the answer on the clipboard');
  await p.locator('.edc .ib').click(); await drag('a note for me'); await pick('say');
  await p.locator('.edsay .btn', { hasText: 'as a haiku' }).click();
  ok(await waitFor(async () => asked.length === n0 + 3, 3000) && /as a haiku/.test(asked[n0 + 2].b.messages[0].content), 'the last instructions are there to be picked again');
  await ready(); await p.locator('.edc .ib').click();

  // ---- stop hangs up on ollama; a model it does not have says so, and can be asked again
  slow = true;
  await drag('a note for me'); await pick('shorter');
  ok(await waitFor(async () => /slow slow/.test(await p.locator('.edout').innerText()), 5000) && /^writing… \d+ s$/.test(await p.locator('.edst').innerText()), 'a long answer comes word by word: ' + await p.locator('.edst').innerText());
  const stop = await p.locator('.edc .btn', { hasText: 'stop' }).elementHandle(); await sleep(700);
  ok(await stop.evaluate(e => e.isConnected), '"stop" stays the same button while words come in (a click on it is not lost)');
  await stop.click();
  ok(await waitFor(async () => hungUp === 1, 3000), 'stop hangs up, so ollama stops writing');
  ok((await boxes())[0][1] === 'edready' && await p.locator('.edc .btn', { hasText: 'replace' }).count() === 1, 'what came so far can still be used');
  slow = false; await p.locator('.edc .ib').click();
  await p.evaluate(() => { ED.models = [...ED.models, { name: 'missing:7b', size: 1e9 }]; edSetPref('model', 'missing:7b'); });
  await drag('a note for me'); await pick('shorter');
  ok(await waitFor(async () => /model 'missing:7b' not found/.test(await p.locator('.edbad .edst').innerText().catch(() => '')), 5000), 'a model ollama does not have: its error is shown');
  await p.locator('.edm').click();
  ok(/qwen4:35b-a3b[\s\S]*36 GB[\s\S]*gemma4:31b-it-q4_K_M[\s\S]*in memory/.test(await p.locator('.menu').innerText()) && !/nomic/.test(await p.locator('.menu').innerText()), 'the models ollama has are in the menu, the one in memory said, no embedding model');
  await p.locator('.mi', { hasText: 'gemma4' }).click(); await p.locator('.edbad .btn', { hasText: 'again' }).click();
  ok(await ready() && asked[asked.length - 1].b.model === 'gemma4:31b-it-q4_K_M' && (await boxes())[0][1] === 'edready', 'again asks once more, now the model picked');

  // ---- closed while it writes: it goes on, says when it is ready, and is there after a reload
  await drag('stays here'); await pick('prompt'); await p.evaluate(() => closeFocus());
  ok(await waitFor(async () => /prompt is ready in the scratchpad of shell/.test(await p.locator('#toasts').innerText()), 5000), 'the terminal closed: the answer is finished, and said');
  await p.reload(); await p.waitForSelector('.nw[data-id="n1"]'); await sleep(500); await spy();
  await p.locator('.nw[data-id="n1"] .live').click(); await p.waitForSelector('#edta');
  ok((await text()).startsWith('a note for me\n\necho from-the-pad') && (await pageText()).includes('stays here'), 'after a reload the card\'s text is there again');
  ok(JSON.stringify(await boxes()) === '[["shorter","edready"],["prompt","edready"]]', 'with the answers not decided on yet: ' + JSON.stringify(await boxes()));
  ok(await waitFor(async () => /^gemma4/.test(await p.locator('.edm').innerText()), 4000), 'and the model last picked, though not the first');

  // ---- plain text in and out; hidden, the terminal has the room
  await write(''); ok(await p.evaluate(() => ED.ta.classList.contains('empty')), 'emptied, it says what it is for');
  await p.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<h1>big</h1><p>two</p>'], { type: 'text/html' }), 'text/plain': new Blob(['big\r\ntwo'], { type: 'text/plain' }) })]));
  await p.keyboard.press('Control+v'); await p.keyboard.press('Control+a'); await p.keyboard.press('Control+b');
  ok((await text()) === 'big\ntwo' && !(await p.locator('#edta h1,#edta b').count()), 'pasted as plain text, and ctrl+b makes nothing bold');
  await p.keyboard.press('Control+x'); await sleep(60);
  ok((await text()) === '' && (await p.evaluate(() => navigator.clipboard.readText())) === 'big\ntwo', 'cut as plain text');
  const fs1 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#term')).fontSize));
  await p.locator('#ed .ib[aria-label="Hide the scratchpad"]').click();
  const fs2 = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#term')).fontSize));
  ok(await p.locator('#ed').isHidden() && fs2 > fs1, `hidden, the terminal is drawn larger (${fs1} -> ${fs2} px)`);
  await p.locator('#focus .edbtn').click(); ok(await p.locator('#ed').isVisible(), 'its button brings it back');
  // places in the text follow an edit, wherever it is
  const sh = await p.evaluate(() => [['ab CD ef', 'x ab CD ef'], ['ab CD ef', 'ab CxD ef'], ['ab CD ef', 'ab CD! ef'], ['ab CD ef', 'ab  ef'], ['ab CD ef', 'ab CD'], ['ab CD ef', '']].map(([a, b]) => { const q = edShift(a, b, { s: 3, e: 5 }); return b.slice(q.s, q.e); }));
  ok(sh.join('|') === 'CD|CxD|CD||CD|', 'a part keeps its words through edits before, in, after and over it: ' + sh.join('|'));
  const pa = await p.evaluate(() => [['\n\nab\ncd\n\n \nef', [0, 1, 2, 5, 7, 8, 9, 10, 12]], ['', [0]], ['\n', [0, 1]]].map(([t, at]) => at.map(i => { const q = edPara(t, i); return t.slice(q.s, q.e); }).join('|')));
  ok(JSON.stringify(pa) === '["||ab\\ncd|ab\\ncd|ab\\ncd|ab\\ncd|ab\\ncd|ab\\ncd|ef","","|"]', 'the paragraph at a place, between two the one before, none above the first: ' + JSON.stringify(pa));
  await p.evaluate(() => closeFocus());
  ok(!errs.length, 'no page errors' + (errs.length ? ' (' + errs.join('; ') + ')' : ''));

  console.log(fails ? `${fails} FAILED` : 'SCRATCHPAD OK');
  await b.close(); srv.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('FAIL ' + e.message.split('\n')[0]); process.exit(1); });
