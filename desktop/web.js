// WhatsApp Web in a Chrome window with a separate profile, over the DevTools protocol. The Claude app's version of the
// Chrome half of bin/wa-send. If WhatsApp Web changes, both need the same fix.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Trouble, hiddenJids } = require('./read.js');
const actions = require('./actions.js');

const WINDOWS = process.platform === 'win32', HERE = WINDOWS ? 'PC' : 'Mac';
const HOME = WINDOWS ? path.join(process.env.APPDATA || os.homedir(), 'wa-inbox') : path.join(os.homedir(), 'Library/Application Support/wa-inbox');
const PROFILE = path.join(HOME, 'chrome'), LINKED = path.join(HOME, 'linked'), PORT = path.join(PROFILE, 'DevToolsActivePort');
const WHATSAPP = 'https://web.whatsapp.com', BROWSERS = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'];
const sleep = ms => new Promise(done => setTimeout(done, ms));

class Closed extends Error {} // the person closed the window after scanning the code
class Unsure extends Error {} // it may or may not have been sent; never retry this by itself

class Page {
  constructor() { this.n = 0; this.waiting = new Map(); this.events = []; this.open = true; }

  got(text) { const m = JSON.parse(text); if (m.id) { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); } else this.events.push(m); }

  gone() { this.open = false; if (WINDOWS) fs.rmSync(BUSY, { force: true }); for (const done of this.waiting.values()) done({ error: { message: 'Chrome closed the connection' } }); this.waiting.clear(); }

  static async open(url) {
    const p = new Page(), ws = new WebSocket(url);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('Chrome refused the connection')); });
    ws.onmessage = e => p.got(e.data);
    p.ended = new Promise(done => (ws.onclose = done));
    p.ended.then(() => p.gone());
    p.send = text => ws.send(text);
    return p;
  }

  // Over the browser's input and output, which no other program can reach. It closes when this program ends. Unless it is
  // in front, its window opens out of sight without taking the keyboard, or what someone types in Claude would go to it.
  static async start(app, args, front) {
    args = [...args, ...(front ? [WHATSAPP] : ['--no-startup-window'])];
    const p = new Page(), browser = spawn(app, ['--remote-debugging-pipe', ...args], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    let text = '';
    p.ended = new Promise(done => browser.on('error', done).on('exit', done));
    p.ended.then(() => p.gone());
    p.hangUp = () => { browser.stdio[3].destroy(); browser.stdio[4].destroy(); };
    browser.stdio[3].on('error', () => p.gone());
    browser.stdio[4].setEncoding('utf8').on('error', () => p.gone()).on('data', d => { const all = (text + d).split('\0'); text = all.pop(); all.forEach(m => p.got(m)); });
    p.send = m => browser.stdio[3].write(m + '\0');
    if (!front) await p.cdp('Target.createTarget', { url: WHATSAPP, newWindow: true, background: true }).catch(() => {});
    for (const end = Date.now() + 40000; ; await sleep(300)) {
      const { targetInfos = [] } = await p.cdp('Target.getTargets').catch(() => ({}));
      const tab = targetInfos.find(t => t.type === 'page' && t.url.startsWith('https://web.whatsapp.com'));
      if (tab) { p.target = tab.targetId; p.session = (await p.cdp('Target.attachToTarget', { targetId: tab.targetId, flatten: true })).sessionId; break; }
      if (!p.open || Date.now() > end) { p.hangUp(); throw new Trouble("The browser didn't open WhatsApp Web. Try again in a minute, and check the internet connection."); }
    }
    if (!front) {
      await moveTo(p, { left: -32000, top: -32000 });
      await p.cdp('Emulation.setFocusEmulationEnabled', { enabled: true }); // sending a file needs the page to have the focus
    }
    return p;
  }

  // A browser started while the last one is still running would hand over to it and end. Chrome can stay on after its
  // windows have closed, and it quits once nobody is connected to it.
  async close() {
    this.cdp('Browser.close').catch(() => {});
    await Promise.race([this.ended || sleep(1500), sleep(3000)]);
    this.hangUp?.();
    await Promise.race([this.ended, sleep(7000)]);
  }

  async cdp(method, params = {}) {
    if (!this.open) throw new Error(`${method}: the browser is closed`);
    const m = await new Promise(done => {
      const id = ++this.n;
      const timer = setTimeout(() => { this.waiting.delete(id); done({ error: { message: 'no answer from Chrome' } }); }, 120000);
      this.waiting.set(id, r => { clearTimeout(timer); done(r); });
      this.send(JSON.stringify({ id, method, params, ...(this.session && !method.startsWith('Browser.') && { sessionId: this.session }) }));
    });
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  }

  // fn runs inside the WhatsApp page, so it can use only its argument
  async js(fn, arg = null) {
    const r = await this.cdp('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(arg)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n')[0]);
    return r.result.value;
  }

  async until(fn, arg, seconds, what) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) { const got = await this.js(fn, arg); if (got) return got; }
    throw new Trouble(`Gave up waiting for ${what}. Nothing was sent.`);
  }

  // Names load after WhatsApp Web says it is ready. Until they stop changing, a name can be missing, or look like it
  // belongs to one person when two have it.
  async steady(fn, arg) {
    let last, since = Date.now();
    for (const end = Date.now() + 60000; Date.now() < end; await sleep(500)) {
      const now = await this.js(fn, arg), seen = JSON.stringify(now);
      if (seen !== last) { last = seen; since = Date.now(); } else if (now?.length && Date.now() - since > 3000) return now;
    }
    throw new Trouble('Names are still loading in WhatsApp Web. Nothing was sent. Try again in a minute.');
  }
}

async function pageUrl() {
  try {
    const port = fs.readFileSync(PORT, 'utf8').split('\n')[0];
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
    return pages.find(t => t.type === 'page' && t.url.startsWith('https://web.whatsapp.com'))?.webSocketDebuggerUrl;
  } catch { return undefined; }
}

function state() {
  try {
    const S = require('WAWebSocketModel').Socket, m = require('WAWebStreamModel').Stream;
    if (S.state === 'CONNECTED' && S.hasSynced && m.mode === 'MAIN') return 'ready';
  } catch { /* still loading */ }
  return location.pathname.startsWith('/login') || document.querySelector('canvas') ? 'unlinked' : 'loading';
}

let queue = Promise.resolve(), linking = false;
// Run work(page) with WhatsApp Web connected and its names loaded. One at a time. Chrome is closed at the end.
function whatsapp(work, link = false) {
  if (linking) return Promise.reject(new Trouble('A browser window with a code is open and waiting. On the phone: WhatsApp > Settings > Linked devices > Link a device, and scan it. Ask again once the window has gone.'));
  linking = link;
  const turn = queue.then(() => session(work, link)).finally(() => { if (link) linking = false; });
  // Once it is linked, open the window again, out of sight, for the older messages to arrive
  const hide = () => { if (link && WINDOWS) return session(() => {}, false, true).catch(() => {}); };
  queue = turn.then(hide, e => { if (e instanceof Closed) return hide(); });
  return turn;
}

function browser() {
  const places = WINDOWS ? ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'BraveSoftware/Brave-Browser/Application/brave.exe']
    .flatMap(b => [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean).map(d => path.join(d, b)))
    : BROWSERS.flatMap(b => [`/Applications/${b}.app`, path.join(os.homedir(), `Applications/${b}.app`)]);
  const app = places.find(p => fs.existsSync(p));
  if (!app) throw new Trouble('This needs Google Chrome. Install it from google.com/chrome and try again.');
  return app;
}

// Chat, the Code tab and Claude Code in a terminal each run a copy of this, and two of them in one browser profile would
// sign each other out. So one has the browser at a time, and closes it when another copy asks and it isn't working.
const BUSY = path.join(HOME, 'browser.pid'), WANTED = path.join(HOME, 'browser.wanted');
function holder() {
  try {
    const pid = Number(fs.readFileSync(BUSY, 'utf8'));
    if (!pid || pid === process.pid) return 0;
    process.kill(pid, 0);
    return pid;
  } catch (e) { return e.code === 'EPERM' ? 1 : 0; }
}

async function claim() {
  for (const end = Date.now() + 45000; holder(); await sleep(300)) {
    if (Date.now() > end) throw new Trouble('Another Claude window is still using WhatsApp, or waiting for its code to be scanned. Try again in a minute.');
    fs.writeFileSync(WANTED, '');
  }
  fs.rmSync(WANTED, { force: true });
  fs.writeFileSync(BUSY, String(process.pid));
}

// Everything on Windows goes through this window, so it stays open, out of sight, until it has been idle for a while.
let kept, closing, closed; // the page, the timer that closes it, and when that is done
const IDLE = 10 * 60000;

async function openPage(link) {
  const app = browser(), args = [`--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--hide-crash-restore-bubble'];
  fs.mkdirSync(path.join(PROFILE, 'Default'), { recursive: true, mode: 0o700 });
  const prefs = path.join(PROFILE, 'Default/Preferences'); // attaching a file finds WhatsApp's buttons by their English names
  if (!fs.existsSync(prefs)) fs.writeFileSync(prefs, JSON.stringify({ intl: { accept_languages: 'en-US,en', selected_languages: 'en-US,en' } }));
  if (WINDOWS) {
    await closed;
    await claim();
    return Page.start(app, [...args, `--window-position=${link ? '60,40' : '-32000,-32000'}`], link);
  }
  if (await pageUrl()) throw new Trouble('Another WhatsApp send is still running. Try again in a few seconds.');
  fs.rmSync(PORT, { force: true });
  spawnSync('/usr/bin/open', [link ? '-na' : '-gna', app, '--args', '--remote-debugging-port=0', ...args, 'https://web.whatsapp.com']);
  let url;
  for (const end = Date.now() + 40000; !(url = await pageUrl()); await sleep(500)) if (Date.now() > end) throw new Trouble("Chrome didn't open WhatsApp Web. Check your internet connection and try again.");
  return Page.open(url);
}

async function session(work, link, fresh = link) { // fresh: older messages are still arriving
  if (!link && !fs.existsSync(LINKED)) throw new Trouble('This needs WhatsApp Web, which isn\'t linked yet. Use set_up with the step "chrome".');
  clearInterval(closing);
  if (link && kept) { await kept.close(); kept = null; }
  if (kept?.open && await kept.js(state).catch(() => '') === 'ready') {
    try { return await work(kept); } finally { rest(); }
  }
  if (kept) { await kept.close(); kept = null; }
  const page = await openPage(link);
  let ready = false, shown = false, scanned = false;
  try {
    // the browser remembers that its window was out of sight, so put it back where the person can see the code
    if (link && WINDOWS) await moveTo(page, { left: 60, top: 40, width: 1000, height: 720 });
    if (link) await page.cdp('Page.bringToFront');
    for (const start = Date.now(); ; await sleep(500)) {
      const now = await page.js(state).catch(() => ''); // the page reloads while it links, and a closing one doesn't answer
      if (now === 'ready') break;
      shown ||= now === 'unlinked';
      if (now) scanned = shown && now === 'loading'; // the code is gone, so it was scanned
      if (now === 'unlinked' && !link && Date.now() - start > 15000) {
        fs.rmSync(LINKED, { force: true });
        throw new Trouble('WhatsApp signed the sending window out. Use set_up with the step "chrome".');
      }
      if (!page.open && scanned) { fs.writeFileSync(LINKED, ''); throw new Closed(); }
      if (!page.open) throw new Trouble(link ? 'The window was closed before the code was scanned.' : 'The browser closed. Try again.');
      if (Date.now() - start > (link ? 300000 : 100000)) throw new Trouble(link ? 'Nobody scanned the code in time.' : "WhatsApp Web didn't finish loading. Nothing was sent.");
    }
    fs.writeFileSync(LINKED, '');
    await page.steady(() => require('WAWebCollections').Chat.getModelsArray().map(c => c.id._serialized + c.formattedTitle).sort());
    ready = true;
    return await work(page);
  } finally {
    if (WINDOWS && ready && !link) {
      kept = page;
      if (fresh) rest(3 * IDLE, 180000); else rest(); // a new link is still receiving older messages, and closing it would end that
    } else await page.close();
  }
}

async function moveTo(page, bounds) {
  const { windowId } = await page.cdp('Browser.getWindowForTarget', { targetId: page.target });
  await page.cdp('Browser.setWindowBounds', { windowId, bounds });
}

function rest(wait = IDLE, hold = 0) {
  const end = Date.now() + wait, free = Date.now() + hold;
  closing = setInterval(() => {
    if (Date.now() < end && (Date.now() < free || !fs.existsSync(WANTED))) return;
    clearInterval(closing);
    const page = kept;
    kept = null;
    closed = page?.close();
  }, 500);
  closing.unref();
}

const find = (page, want, pick) => page.js(() => {
  const C = require('WAWebCollections');
  return C.Chat.getModelsArray().map(c => {
    const k = C.Contact.get(c.id), p = k && (k.phoneNumber?._serialized || k.phoneNumber);
    return { id: c.id._serialized, name: c.formattedTitle || '', phone: String(p || (c.id.server === 'c.us' ? c.id.user : '')).split('@')[0], group: c.id.server === 'g.us' };
  });
}).then(chats => pick(chats, want));

// "@Ann hi" -> ["@1555 hi", ["1555@c.us"]]. people is [[name, id]]. The longest name wins; a name two people share is refused.
function tag(text, people) {
  const names = new Map(), ids = [];
  for (const [name, id] of people) { const n = name.trim().toLowerCase(); if (n.length > 1) names.set(n, (names.get(n) || new Set()).add(id)); }
  const longest = [...names.keys()].sort((a, b) => b.length - a.length);
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text[i] !== '@' || (i && !/[\s(]/.test(text[i - 1]))) { out += text[i++]; continue; }
    const rest = text.slice(i + 1), low = rest.toLowerCase();
    const name = longest.find(n => low.startsWith(n) && !/^[\p{L}\p{N}]/u.test(low.slice(n.length)));
    if (name) {
      if (names.get(name).size > 1) throw new Trouble(`Two people here are called '${name}'. Use the full name after the @.`);
      const [id] = names.get(name);
      ids.push(id); out += '@' + id.split('@')[0]; i += 1 + name.length;
    } else {
      const word = /^\p{L}[\p{L}\p{N}_]*/u.exec(rest);
      if (word) throw new Trouble(`Nobody in this group is called '${word[0]}', so the tag wouldn't work. Fix the name or drop the @.`);
      out += text[i++];
    }
  }
  return [out, ids];
}

async function tagged(page, chat, text) {
  if (!chat.group || !text.includes('@')) return [text, []];
  return tag(text, await page.steady(id => {
    const C = require('WAWebCollections'), me = require('WAWebContactCollection').ContactCollection.getMeContact();
    const mine = [me.id, me.phoneNumber].map(x => x?._serialized || x);
    return (C.Chat.get(id).groupMetadata?.participants?.getModelsArray?.() || []).flatMap(p => {
      const k = C.Contact.get(p.id);
      return mine.includes(p.id._serialized) ? [] : [k?.name, k?.pushname, k?.formattedName].filter(Boolean).map(n => [n, p.id._serialized]);
    });
  }, chat.id));
}

// A fresh window knows only the last message of each chat. Load a day of this one for the duplicate check and for edits,
// or more to find a message to reply to.
const loadDays = (page, chat, days = 1) => page.js(async a => {
  const c = require('WAWebCollections').Chat.get(a.id), load = require('WAWebChatLoadMessages').loadEarlierMsgs;
  for (let i = 0; i < 20 * a.days; i++) {
    const first = c.msgs.getModelsArray()[0];
    if (first && first.t < Date.now() / 1000 - 86400 * a.days) return;
    if (!((await load({ chat: c })) || []).length) return;
  }
}, { id: chat.id, days });

// The one message meant by which: some of its words, or { stanza }, its id. not says what won't happen if it isn't found.
async function quoted(page, chat, which, not = 'Not sent to', reply = true) {
  if (hiddenJids().size && [...hiddenJids()].some(j => j === chat.id || (chat.phone && j.split('@')[0] === chat.phone))) throw new Trouble(`${chat.name} is hidden from Claude.`);
  const days = which.stanza ? 60 : 7;
  await loadDays(page, chat, days);
  const q = await page.js(a => {
    const C = require('WAWebCollections'), plain = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase(), want = plain(a.words);
    const words = m => (m.type === 'chat' ? m.body : m.caption || m.filename) || '';
    const hits = C.Chat.get(a.id).msgs.getModelsArray().filter(m => (a.stanza ? m.id.id === a.stanza : plain(words(m)).includes(want))), same = hits.filter(m => plain(words(m)) === want);
    if (!hits.length) return { problem: a.stanza ? `that one isn't among the last ${a.days} days there` : `no message there from the last ${a.days} days contains those words` };
    if (hits.length > 1 && !same.length) return { problem: `${hits.length} messages there contain those words, so use more of the one you mean` };
    const m = same.pop() || hits[0], k = C.Contact.get(m.author || m.from);
    if (a.reply && !require('WAWebMsgReply').canReplyMsg(m)) return { problem: "WhatsApp doesn't allow replies to that message" };
    return { id: m.id.id, who: m.id.fromMe ? 'you' : k?.name || k?.pushname || 'someone', said: words(m).slice(0, 80) || `[${m.type}]` };
  }, { id: chat.id, words: which.stanza ? '' : which, stanza: which.stanza, days, reply });
  if (q.problem) throw new Trouble(`${not} ${chat.name}: ${q.problem}.`);
  return q;
}

// Send one message or file, and wait for the tick that says WhatsApp has it.
async function deliver(page, { chat, text, file, reply }, unsure) {
  const [body, tags] = file ? [text, []] : await tagged(page, chat, text);
  await loadDays(page, chat);
  const quote = reply && (await quoted(page, chat, reply));
  const a = { id: chat.id, quote: quote?.id, start: Date.now() / 1000 - 5, text: body, tags, name: path.basename(file || ''), kind: /\.(jpe?g|png)$/i.test(file || '') ? 'image' : file ? 'document' : 'chat' };
  const problem = await page.js(a => {
    const day = require('WAWebCollections').Chat.get(a.id).msgs.getModelsArray().filter(m => m.id.fromMe && m.t > Date.now() / 1000 - 86400);
    // messages copied over when the window was linked can lack a tick for good, so only a recent one counts
    if (day.some(m => m.ack < 1 && m.t > Date.now() / 1000 - 900)) return 'an earlier message there still has no tick';
    const same = a.kind === 'document' ? day.some(m => m.type === 'document' && m.filename === a.name) : a.text && day.some(m => m.type === a.kind && (m.caption || m.body || '').trim() === a.text);
    return same ? 'the same message went there in the last 24 hours' : '';
  }, a);
  if (problem) throw new Trouble(`Not sent to ${chat.name}: ${problem}.`);
  a.before = await page.js(a => require('WAWebCollections').Chat.get(a.id).msgs.getModelsArray().map(m => m.id.id), a);
  try {
    if (file) await attach(page, a, file);
    else await page.js(async a => {
      const C = require('WAWebCollections'), l = a.tags.map(j => C.Contact.get(j).id);
      const c = C.Chat.get(a.id), q = a.quote && c.msgs.getModelsArray().find(m => m.id.id === a.quote);
      await require('WAWebSendTextMsgChatAction').sendTextMsgToChat(c, a.text, { ...(l.length && { mentionedJidList: l }), ...(q && { quotedMsg: q }) });
    }, a);
    for (const end = Date.now() + (file ? 120000 : 20000); Date.now() < end; await sleep(500)) {
      if (await page.js(a => require('WAWebCollections').Chat.get(a.id).msgs.getModelsArray().some(m => m.id.fromMe && !a.before.includes(m.id.id) && m.t >= a.start && m.type === a.kind && m.ack >= 1), a)) return quote;
    }
  } catch (e) {
    if (e instanceof Trouble) throw e;
    unsure(chat);
    throw new Unsure(`Something broke while sending to ${chat.name} (${e.message}). Look at the chat before trying again.`);
  }
  unsure(chat);
  throw new Unsure(`WhatsApp hasn't confirmed the message to ${chat.name}. It may still arrive. Look at the chat before trying again.`);
}

// Files go through WhatsApp's Attach menu, the same way a person sends them.
async function attach(page, a, file) {
  const item = `() => [...document.querySelectorAll('[role=menuitem]')].find(e => ${a.kind === 'image' ? '/^Photos (&|and) videos$/i' : '/^Document$/i'}.test(e.getAttribute('aria-label') || ''))`;
  const caption = "() => [...document.querySelectorAll('[contenteditable=true]')].find(e => /caption/i.test(e.getAttribute('aria-label') || e.getAttribute('aria-placeholder') || ''))";
  const button = "() => [...document.querySelectorAll('[role=button], button')].find(b => /^Send( \\d+ selected)?$/.test(b.getAttribute('aria-label') || ''))";
  const menu = "() => [...document.querySelectorAll('footer button')].find(b => b.getAttribute('aria-label') === 'Attach')";
  const isOpen = id => require('WAWebCollections').Chat.getActive()?.id._serialized === id;
  if ((await page.js(() => document.visibilityState)) !== 'visible') throw new Trouble(`Files can only be sent while the ${HERE} is awake and unlocked. Nothing was sent.`);
  // WhatsApp reuses a preview that is still open or closing, and then sends the earlier file a second time
  await page.until(`() => !(${caption})()`, null, 10, 'an earlier file preview to close');
  await page.cdp('Page.enable');
  await page.cdp('Page.setInterceptFileChooserDialog', { enabled: true });
  await page.js(async id => { await require('WAWebCmd').Cmd.openChatBottom({ chat: require('WAWebCollections').Chat.get(id) }); }, a.id);
  await page.until(isOpen, a.id, 10, 'the chat to open');
  await page.until(`() => !!(${menu})()`, null, 10, 'the Attach button');
  await page.js(`() => (${menu})().click()`);
  await page.until(`() => !!(${item})()`, null, 5, 'the Attach menu');
  page.events.length = 0;
  await page.js(`() => (${item})().click()`);
  let chooser;
  for (const end = Date.now() + 10000; !(chooser = page.events.find(e => e.method === 'Page.fileChooserOpened')); await sleep(200)) if (Date.now() > end) throw new Trouble("WhatsApp didn't ask for the file. Nothing was sent.");
  await page.cdp('DOM.setFileInputFiles', { files: [file], backendNodeId: chooser.params.backendNodeId });
  await page.until(`() => !!(${caption})()`, null, 30, 'the file preview');
  if (a.text) { await page.js(`() => (${caption})().focus()`); await page.cdp('Input.insertText', { text: a.text }); }
  await page.until(`() => !!(${button})()`, null, 5, 'the Send button');
  const [label, words] = await page.js(`() => [(${button})().getAttribute('aria-label'), (${caption})().innerText]`);
  const plain = s => s.split(/\s+/).filter(Boolean).join(' ');
  if (!['Send', 'Send 1 selected'].includes(label) || plain(words) !== plain(a.text)) throw new Trouble("The file preview didn't show just this file and caption. Nothing was sent.");
  if (!(await page.js(isOpen, a.id))) throw new Trouble('The wrong chat was open. Nothing was sent.');
  await page.js(`() => (${button})().click()`);
  await page.until(`() => !(${caption})()`, null, 10, 'the preview to close').catch(() => {}); // it is sent by now, and the tick decides
}

async function edit(page, chat, old, text) {
  const [body, tags] = await tagged(page, chat, text);
  await loadDays(page, chat);
  const r = await page.js(async a => {
    const C = require('WAWebCollections'), Cap = require('WAWebMsgActionCapability'), words = m => (m.type === 'chat' ? m.body || '' : m.caption || '');
    const m = C.Chat.get(a.id).msgs.getModelsArray().filter(m => m.id.fromMe && words(m).startsWith(a.old)).pop();
    if (!m) return { problem: 'none of your messages there starts with that' };
    if (!(m.type === 'chat' ? Cap.canEditText(m) : Cap.canEditCaption(m))) return { problem: 'WhatsApp no longer allows editing it (about 15 minutes after sending)' };
    const was = words(m), l = a.tags.map(j => C.Contact.get(j).id);
    await require('WAWebSendMessageEditAction').sendMessageEdit(m, a.text, l.length ? { mentionedJidList: l } : {});
    for (let i = 0; i < 40; i++) { if (words(m) === a.text && m.latestEditMsgKey) return { was }; await new Promise(r => setTimeout(r, 500)); }
    return { was, slow: true };
  }, { id: chat.id, old, text: body, tags });
  if (r.problem) throw new Trouble(`Not edited: ${r.problem}.`);
  if (r.slow) throw new Unsure(`WhatsApp hasn't confirmed the edit in ${chat.name}. Look at the chat before trying again.`);
  return `Edited in ${chat.name}. It said: ${r.was}`;
}

async function react(page, chat, which, emoji) {
  const m = await quoted(page, chat, which, 'No reaction in', false), r = await page.js(actions.react, { id: chat.id, key: m.id, emoji });
  if (r.problem) throw new Trouble(`No reaction in ${chat.name}: ${r.problem}.`);
  return `${emoji ? `Reacted with ${emoji} to` : 'Took back the reaction to'} the message from ${m.who} in ${chat.name}: ${m.said}`;
}

async function unsend(page, chat, which) {
  const m = await quoted(page, chat, which, 'Nothing was taken back in', false), r = await page.js(actions.unsend, { id: chat.id, key: m.id });
  if (r.problem) throw new Trouble(`Nothing was taken back in ${chat.name}: ${r.problem}.`);
  if (r.unsure) throw new Unsure(`WhatsApp hasn't confirmed it in ${chat.name}. Look at the chat before trying again.`);
  return `Deleted for everyone in ${chat.name}: ${m.said}`;
}

async function forward(page, chat, which, to, unsure) {
  const m = await quoted(page, chat, which, 'Nothing was forwarded from', false);
  await loadDays(page, to);
  let r;
  try { r = await page.js(actions.forward, { id: chat.id, key: m.id, to: to.id }); } catch (e) { unsure(to); throw new Unsure(`Something broke while forwarding to ${to.name} (${e.message}). Look at the chat before trying again.`); }
  if (r.problem) throw new Trouble(`Not forwarded to ${to.name}: ${r.problem}.`);
  if (r.unsure) { unsure(to); throw new Unsure(`WhatsApp hasn't confirmed the message to ${to.name}. It may still arrive. Look at the chat before trying again.`); }
  return `Forwarded to ${to.name}${to.phone ? ` (+${to.phone})` : ''}: the message from ${m.who} in ${chat.name}, ${m.said}`;
}

async function about(page, text) {
  const now = await page.js(async t => {
    await require('WAWebTextStatusAction').setMyTextStatus({ text: t, emoji: null, duration: -1 });
    const me = require('WAWebContactCollection').ContactCollection.getMeContact().id;
    return (await require('WAWebContactTextStatusBridge').getTextStatus(me, 0)).text;
  }, text);
  if (now !== text) throw new Unsure(`Your About now reads "${now}", which isn't what was asked for.`);
  return 'Your About line is changed.';
}

module.exports = { HOME, WINDOWS, HERE, claim, Page, Unsure, sleep, whatsapp, find, tag, tagged, quoted, deliver, edit, react, unsend, forward, about };
