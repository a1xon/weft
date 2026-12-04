// weft marks: the toolbar button (or Alt+Shift+W) starts the picker on the page; this worker takes
// the screenshots and carries what was marked to weft. weft is reached through the browser's
// native messaging (the `weft` binary itself, installed by `weft extension`), so no address and no
// token of a weft daemon is ever known to a web page or to this extension. A PDF opens in weft's
// own viewer (viewer.html): the browser's PDF viewer lets nothing in. Markdown opens in weft's
// Markdown viewer (md.html), drawn as it reads, its text marked by selecting it; a Markdown file
// from this computer goes there by itself (md-open.js). Alt+Shift+E (or "Edit text here" in the
// right-click menu) edits the text of a page in place (edit.js): HTML files are written at once,
// the rest goes to an agent through the marks box.

const HOST = 'weft.browser';
const VIEWER = chrome.runtime.getURL('viewer.html');
const MD = chrome.runtime.getURL('md.html');

const path = url => { try { return new URL(url).pathname; } catch { return ''; } };
const isPdf = url => /\.pdf$/i.test(path(url));
const isMd = url => /\.(md|markdown|mdown|mkdn?)$/i.test(path(url));
// (back goes to the browser's own view again; `#mark` starts the picker once there is something to mark)
const openIn = (viewer, tab) => chrome.tabs.update(tab.id, { url: `${viewer}?file=${encodeURIComponent(tab.url)}#mark` });

async function start(tab) {
  if (!tab || tab.id == null) return;
  // weft's viewers mark by themselves
  if ((tab.url || '').startsWith(VIEWER) || (tab.url || '').startsWith(MD)) {
    chrome.runtime.sendMessage({ t: 'mark', tab: tab.id }).catch(() => {});
    return;
  }
  try {
    const [probe] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.contentType });
    const type = probe && probe.result;
    if (type === 'application/pdf') { openIn(VIEWER, tab); return; }
    if (/^text\/(x-)?markdown$/.test(type) || (type === 'text/plain' && isMd(tab.url))) { openIn(MD, tab); return; }
    // the page's own world (components, console) first, then the picker beside it
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['probe.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['tune.js', 'mark.js'] });
  } catch (e) {
    if (isPdf(tab.url)) { openIn(VIEWER, tab); return; }
    if (isMd(tab.url)) { openIn(MD, tab); return; }
    refuse(tab, 'weft cannot mark this page: ' + (e && e.message || e));
  }
}

// the browser's own pages, the web store: nothing may run there
function refuse(tab, why) {
  chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#ff5c7a' });
  chrome.action.setBadgeText({ tabId: tab.id, text: '×' });
  chrome.action.setTitle({ tabId: tab.id, title: why });
  setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: '' }), 2500);
}

chrome.action.onClicked.addListener(start);

// Edit text on the page: on, or off again (from the menu: on the text it was opened on). edit.js
// is on dev hosts and local files already, asleep; elsewhere it comes now, with probe.js (which
// says what a framework renders).
async function edit(tab, menu) {
  if (!tab || tab.id == null) return;
  if ((tab.url || '').startsWith(VIEWER) || (tab.url || '').startsWith(MD)) { refuse(tab, 'weft edits the text of web pages, not of its viewers'); return; }
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: at => { const e = globalThis.__weftEdit; if (e) { e.toggle(at); return true; } globalThis.__weftEditGo = at; return false; },
      args: [{ menu: !!menu }],
    });
    if (r && r.result) return;
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['probe.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['edit.js'] });
  } catch (e) {
    refuse(tab, 'weft cannot edit this page: ' + (e && e.message || e));
  }
}
chrome.commands.onCommand.addListener((cmd, tab) => { if (cmd === 'edit') edit(tab, false); });
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'weft-edit', title: 'Edit text here (weft)', contexts: ['page', 'selection', 'link'] }, () => void chrome.runtime.lastError);
});
chrome.contextMenus.onClicked.addListener((info, tab) => { if (info.menuItemId === 'weft-edit') edit(tab, true); });

// What edit.js keeps for its tab while editing (it may reload after a save): on, what can be taken
// back, what waits for an agent. Only for the same site; gone with the tab.
const editKey = id => 'edit:' + id;
chrome.tabs.onRemoved.addListener(id => { chrome.storage.session.remove(editKey(id)).catch(() => {}); });

// weft's fonts, for the box on a web page (it adds them to the page itself: a page may load nothing from here)
const FONTS = [['weft-mono', '100 800', 'fonts/jbmono.woff2'], ['weft-display', '600', 'fonts/chakra-600.woff2']];
let fonts = null;
const base64 = buf => {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const loadFonts = () => (fonts ||= Promise.all(FONTS.map(async ([family, weight, file]) => {
  const r = await fetch(chrome.runtime.getURL(file));
  if (!r.ok) throw new Error(file);
  return { family, weight, data: base64(await r.arrayBuffer()) };
})).then(fonts => ({ fonts }), () => { fonts = null; return { fonts: [] }; }));

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const tab = sender.tab;
  if (!tab) return false;
  if (m.t === 'capture') {
    chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
      .then(url => reply({ url }), e => reply({ error: String(e && e.message || e) }));
    return true;
  }
  if (m.t === 'fonts') {
    loadFonts().then(reply);
    return true;
  }
  if (m.t === 'edit-state') {
    const key = editKey(tab.id);
    let origin = '';
    try { origin = new URL(sender.url || tab.url).origin; } catch {}
    chrome.storage.session.get(key).then(v => {
      const had = v && v[key] && v[key].origin === origin ? v[key] : null;
      if (!m.set) { reply(had || {}); return; }
      return chrome.storage.session.set({ [key]: { ...(had || {}), ...m.set, origin } }).then(() => reply({ ok: true }));
    }).catch(e => reply({ error: String(e && e.message || e) }));
    return true;
  }
  if (m.t === 'weft') {
    chrome.runtime.sendNativeMessage(HOST, m.msg)
      .then(r => reply(r || { ok: false, error: 'weft gave no answer' }),
        e => reply({ ok: false, offline: true, error: String(e && e.message || e) }));
    return true;
  }
  if (m.t === 'open' && /^http:\/\/127\.0\.0\.1:\d+\//.test(m.url || '')) {
    chrome.tabs.create({ url: m.url, index: tab.index + 1, openerTabId: tab.id });
  }
  return false;
});
