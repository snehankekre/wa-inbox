// The Claude app's version of bin/wa-send: a text goes through the WhatsApp Mac app, with a shortcut that uses Siri's
// "send message" action. Files, tags, replies, edits, reactions, forwarding, unsending and the About line go through
// WhatsApp Web, in web.js.
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const read = require('./read.js');
const web = require('./web.js');

const { Trouble } = read, { HOME, HERE, WINDOWS, Unsure, sleep } = web;
const JOBS = path.join(HOME, 'scheduled'), UNSURE = path.join(HOME, 'unsure.json'), AGENTS = path.join(os.homedir(), 'Library/LaunchAgents');
const SHORTCUT = 'wa-inbox message';
const address = chat => (chat.group ? chat.id : `+${chat.phone}`); // what the shortcut takes
const hasTag = text => /(^|[\s(])@\p{L}/u.test(text);
const command = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
const label = id => `com.wa-inbox.${id}`;

const hasShortcut = () => (command('/usr/bin/shortcuts', ['list']).stdout || '').split('\n').includes(SHORTCUT);

// macOS lets only a person add a shortcut, so this opens it. shortcut/build.js made the file.
function addShortcut() {
  const file = ['.', '../shortcut'].map(d => path.join(__dirname, d, `${SHORTCUT}.shortcut`)).find(f => fs.existsSync(f));
  if (command('/usr/bin/open', [file]).status) throw new Trouble("macOS couldn't open the shortcut. Check that Apple's Shortcuts app is on this Mac.");
}

const ADD = 'A Shortcuts window is open. Click Add Shortcut. The first time a message is sent, macOS asks for permission: choose Always Allow.';

function setUpTexts() {
  if (WINDOWS) return 'On Windows, texts go through WhatsApp Web, so the step "chrome" is the only one needed.';
  if (hasShortcut()) return 'Ready to send texts through the WhatsApp Mac app.';
  addShortcut();
  return ADD;
}

function pick(chats, want) {
  want = want.trim();
  const byPhone = /^\+?[\d\s()-]{7,}$/.test(want), digits = want.replace(/\D/g, ''), low = want.toLowerCase();
  const hits = chats.filter(c => (byPhone ? c.phone === digits : c.name.toLowerCase() === low));
  if (hits.length === 1) return hits[0];
  const near = hits.length ? hits : byPhone ? [] : chats.filter(c => c.name.toLowerCase().includes(low));
  throw new Trouble([hits.length ? `${hits.length} chats are called '${want}'. Use the phone number.` : `You have no chat called '${want}'. Use the full name or the phone number, as they appear in WhatsApp.`,
    ...near.slice(0, 10).map(c => `  ${c.name}${c.phone ? `  +${c.phone}` : ''}`)].join('\n'));
}

// Chats where a send got no tick. Another send there could arrive twice, so it waits until the person has looked.
const unsureChats = () => { try { return JSON.parse(fs.readFileSync(UNSURE, 'utf8')); } catch { return {}; } };
function unsure(chat, on = true) {
  const known = unsureChats();
  if (on) known[chat.id] = chat.name; else delete known[chat.id];
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(UNSURE, JSON.stringify(known));
}
function ready(chat, checked) {
  if (checked) unsure(chat, false);
  if (unsureChats()[chat.id]) throw new Trouble(`The last send to ${chat.name} wasn't confirmed, so this one could arrive on top of it. Ask the user to look at the chat, then use checked.`);
}

function notRepeated(chat, text) {
  const [again] = read.query(`select 1 from ZWAMESSAGE where ZCHATSESSION = ${chat.pk} and ZISFROMME = 1 and ZMESSAGETYPE = 0 and ZTEXT = ${read.quote(text)} and ZMESSAGEDATE > ${read.now() - 86400} limit 1`);
  if (again) throw new Trouble(`Not sent to ${chat.name}: the same message went there in the last 24 hours.`);
}

// Send a text with the shortcut, then find it in WhatsApp's database.
async function deliverText(chat, text) {
  notRepeated(chat, text);
  const [{ last }] = read.query('select coalesce(max(Z_PK), 0) last from ZWAMESSAGE');
  command('/usr/bin/open', ['-gja', 'WhatsApp']);
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const input = path.join(HOME, `input-${randomUUID()}.json`);
  fs.writeFileSync(input, JSON.stringify({ to: address(chat), text }), { mode: 0o600 });
  const r = await new Promise(done => {
    let err = '';
    const p = spawn('/usr/bin/shortcuts', ['run', SHORTCUT, '--input-path', input], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 90000 });
    p.stderr.setEncoding('utf8').on('data', d => (err += d));
    p.on('error', e => done({ code: 1, err: e.message }));
    p.on('close', (code, signal) => done({ code, signal, err }));
  });
  fs.rmSync(input, { force: true });
  if (r.signal) { unsure(chat); throw new Unsure(`macOS is probably asking for permission to send to ${chat.name}. Choose Always Allow if you see the question, then look at the chat before trying again.`); }
  if (r.code) { unsure(chat); throw new Unsure(`The shortcut stopped with an error while sending to ${chat.name}: ${r.err.trim().slice(-200) || 'no reason given'}. Look at the chat before trying again.`); }
  for (const end = Date.now() + 30000; Date.now() < end; await sleep(1000)) {
    const [m] = read.query(`select ZCHATSESSION chat, ZMESSAGESTATUS status from ZWAMESSAGE where Z_PK > ${last} and ZISFROMME = 1 and ZTEXT = ${read.quote(text)} limit 1`);
    if (m?.chat === chat.pk && m.status > 0) return;
  }
  unsure(chat);
  throw new Unsure(`The message to ${chat.name} isn't in that chat as sent. It may still arrive. Look at the chat before trying again.`);
}

async function message({ chat: want, text = '', file, at, checked, reply_to: reply }) {
  text = text.trim();
  if (file) {
    file = path.resolve(file.replace(/^~(?=\/)/, os.homedir()));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Trouble(`There is no file at ${file}`);
  } else if (!text) throw new Trouble('There is nothing to send.');
  if (file && reply) throw new Trouble('A file can\'t be sent as a reply. Send the text as the reply, and the file after it.');
  const time = at && due(at);
  if (reply) reply = await read.which(reply);
  if (!WINDOWS && !file && !reply) {
    const chat = pick([...new read.WhatsApp().chats.values()].map(c => ({ id: c.jid, pk: c.id, name: c.name, phone: c.phone, group: c.group })), want);
    if (chat.group ? !hasTag(text) : chat.phone) {
      if (!hasShortcut()) { addShortcut(); throw new Trouble(`Nothing was sent yet. ${ADD} Then ask me to send it again.`); }
      ready(chat, checked);
      if (time) { notRepeated(chat, text); return schedule(chat, text, time); }
      await deliverText(chat, text);
      return `Sent to ${chat.name}${chat.phone ? ` (+${chat.phone})` : ''}.`;
    }
  }
  return web.whatsapp(async page => {
    const chat = await web.find(page, want, pick);
    ready(chat, checked);
    if (time) { // a wrong tag or reply should fail now, while someone can fix it
      if (!file) await web.tagged(page, chat, text);
      return schedule(chat, text, time, { file, reply: reply && { stanza: (await web.quoted(page, chat, reply)).id } });
    }
    const quote = await web.deliver(page, { chat, text, file, reply }, unsure);
    return `Sent to ${chat.name}${chat.phone ? ` (+${chat.phone})` : ''}${quote ? `, as a reply to ${quote.who}: ${quote.said}` : ''}.`;
  });
}

function due(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(text), t = m && new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  if (!t || t.getMonth() !== m[2] - 1 || t.getHours() !== +m[4]) throw new Trouble("Write the time as 'YYYY-MM-DD HH:MM', in this computer's time zone.");
  const ahead = t - Date.now(); // launchd has no year, so a year ahead would be ambiguous
  if (ahead <= 0 || ahead > 300 * 86400000) throw new Trouble('The time must be in the future, and less than 300 days away.');
  return t;
}

// launchd runs this at the set time, and once when it is loaded, which catches a time that passed while the Mac was off.
// It is a shell script because nothing else is sure to be on the Mac when the Claude app is closed.
const RUN = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
id=$1 due=$2
get() { plutil -extract "$1" raw -o - job.json; }
state() { plutil -replace state -string "$1" job.json; }
say() { osascript -e 'on run a' -e 'display notification (item 1 of a) with title "WhatsApp"' -e 'end run' "$1"; }
finish() { rm -f "$HOME/Library/LaunchAgents/com.wa-inbox.$id.plist"; launchctl bootout "gui/$(id -u)/com.wa-inbox.$id"; exit 0; }
late=$(($(date +%s) - due))
[ "$late" -lt 0 ] && exit 0
[ "$(get state)" = waiting ] || exit 0
name=$(get chat.name)
if [ "$late" -gt 3600 ]; then
  state "not sent: The Mac was off or asleep at that time."
  say "Scheduled message for $name: not sent. The Mac was off or asleep at that time."
  finish
fi
state "started, and not confirmed yet. If that time is long past, look at the chat"
open -gja WhatsApp
if shortcuts run "${SHORTCUT}" --input-path input.json; then
  say "Scheduled message for $name is sent."
  cd / && rm -r "$HOME/Library/Application Support/wa-inbox/scheduled/$id"
else
  state "the shortcut stopped with an error. Look at the chat"
  say "Scheduled message for $name: the shortcut stopped with an error. Look at the chat."
fi
finish
`;

// Without more, launchd sends it on a Mac. Everything else needs this extension, so the Claude app has to be open then.
function schedule(chat, text, time, more) {
  const id = randomBytes(3).toString('hex'), folder = path.join(JOBS, id), two = n => String(n).padStart(2, '0');
  const at = `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(path.join(folder, name), data, { mode: 0o600 });
  if (more?.file) { // a copy, so moving the file changes nothing
    fs.mkdirSync(path.join(folder, 'file'));
    const from = more.file;
    more.file = path.join(folder, 'file', path.basename(from));
    fs.copyFileSync(from, more.file);
  }
  write('job.json', JSON.stringify({ what: 'message', app: !more, ours: !!more, ...more, chat, text, id, at, state: 'waiting' })); // the same shape bin/wa-send uses
  if (more) return `Scheduled for ${at} [${id}]. The ${HERE} has to be awake then${more.file && !WINDOWS ? ' and unlocked' : ''}, with the Claude app open.`;
  write('input.json', JSON.stringify({ to: address(chat), text }));
  write('run.sh', RUN);
  write('agent.json', JSON.stringify({ Label: label(id), RunAtLoad: true, ProgramArguments: ['/bin/sh', path.join(folder, 'run.sh'), id, String(time / 1000)],
    StartCalendarInterval: { Month: time.getMonth() + 1, Day: time.getDate(), Hour: time.getHours(), Minute: time.getMinutes() } }));
  fs.mkdirSync(AGENTS, { recursive: true });
  const plist = path.join(AGENTS, `${label(id)}.plist`);
  let r = command('/usr/bin/plutil', ['-convert', 'xml1', '-o', plist, path.join(folder, 'agent.json')]);
  if (!r.status) r = command('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, plist]);
  if (r.status) { cancel(id); throw new Trouble(`macOS refused to schedule it: ${(r.stderr || '').trim()}`); }
  return `Scheduled for ${at} [${id}]. The Mac has to be on and awake.`;
}

// A notification from the computer. The text goes in as a value, so nothing in it can run.
const TOAST = `$k = 'HKCU:\\Software\\Classes\\AppUserModelId\\wa-inbox'; if (-not (Test-Path $k)) { $null = New-Item $k -Force; $null = New-ItemProperty $k DisplayName -Value 'WhatsApp Inbox' }
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText01)
$null = $x.GetElementsByTagName('text').Item(0).AppendChild($x.CreateTextNode($env:WA_INBOX_SAY))
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('wa-inbox').Show([Windows.UI.Notifications.ToastNotification]::new($x)); Start-Sleep 1`;
function notify(text) {
  if (WINDOWS) spawn('powershell.exe', ['-NoProfile', '-Command', TOAST], { stdio: 'ignore', windowsHide: true, env: { ...process.env, WA_INBOX_SAY: text } }).on('error', () => {});
  else command('/usr/bin/osascript', ['-e', 'on run a', '-e', 'display notification (item 1 of a) with title "WhatsApp"', '-e', 'end run', text]);
}

// Windows has nothing of ours to run once the Claude app is closed, and on a Mac only a plain text can go without it, so
// the extension sends the rest while it is open. Jobs from Claude Code on a Mac belong to launchd.
async function sendDue() {
  for (const j of jobs().filter(j => j.state === 'waiting' && (WINDOWS || j.ours))) {
    const late = Date.now() - new Date(j.at.replace(' ', 'T')), folder = path.join(JOBS, j.id);
    if (late < 0 || Date.now() < (j.after || 0)) continue;
    try { fs.mkdirSync(path.join(folder, 'started')); } catch { continue; } // another copy of the extension has it
    const state = text => fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify({ ...j, state: text })), failed = text => { state(text); notify(`Scheduled message for ${j.chat.name}: ${text}`); };
    if (late > 3600000) { failed(`not sent. The ${HERE} was off, asleep, or the Claude app was closed at that time.`); continue; }
    state('started, and not confirmed yet. If that time is long past, look at the chat');
    try {
      await web.whatsapp(async page => {
        const chat = await web.find(page, j.chat, chats => chats.find(c => c.id === j.chat.id)); // by its id, in case the name has changed
        if (!chat) throw new Trouble('not sent. That chat is gone.');
        ready(chat);
        await web.deliver(page, { chat, text: j.text, file: j.file, reply: j.reply }, unsure);
      });
      fs.rmSync(folder, { recursive: true, force: true });
      notify(`Scheduled message for ${j.chat.name} is sent.`);
    } catch (e) {
      if (!(e instanceof Trouble) || (j.tries || 0) > 1) { failed(e.message); continue; }
      fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify({ ...j, tries: (j.tries || 0) + 1, after: Date.now() + 60000 })); // nothing was sent, so try again in a minute
      fs.rmdirSync(path.join(folder, 'started'));
    }
  }
}

const keepTime = () => setInterval(() => sendDue().catch(() => {}), 15000).unref();

function jobs() {
  const ids = fs.existsSync(JOBS) ? fs.readdirSync(JOBS) : [];
  return ids.flatMap(id => { try { return [JSON.parse(fs.readFileSync(path.join(JOBS, id, 'job.json'), 'utf8'))]; } catch { return []; } }).sort((a, b) => (a.at < b.at ? -1 : 1));
}

function scheduled() {
  return jobs().map(j => `${j.at}  [${j.id}]  ${j.what === 'message' ? j.chat.name : 'About line'}: ${j.text.split('\n').join(' / ')}${j.file ? `  (file ${path.basename(j.file)})` : ''}${j.state === 'waiting' ? '' : `\n    ${j.state}`}`).join('\n') || 'Nothing is scheduled.';
}

function cancel(id) {
  if (!/^[0-9a-f]{6}$/.test(id) || !fs.existsSync(path.join(JOBS, id, 'job.json'))) throw new Trouble(`Nothing is scheduled as '${id}'. Look at the list of scheduled messages.`);
  fs.rmSync(path.join(JOBS, id), { recursive: true });
  if (WINDOWS) return 'Cancelled.';
  fs.rmSync(path.join(AGENTS, `${label(id)}.plist`), { force: true });
  command('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label(id)}`]);
  return 'Cancelled.';
}

const edit = ({ chat, starts_with, new_text }) => web.whatsapp(async page => web.edit(page, await web.find(page, chat, pick), starts_with, new_text));

async function react({ chat, message, emoji = '' }) {
  if (emoji && ([...new Intl.Segmenter().segment(emoji)].length !== 1 || !/\p{Emoji}/u.test(emoji) || /^[\d#*]$/.test(emoji))) throw new Trouble('Give one emoji.');
  const which = await read.which(message);
  return web.whatsapp(async page => web.react(page, await web.find(page, chat, pick), which, emoji));
}

async function unsend({ chat, message }) {
  const which = await read.which(message);
  return web.whatsapp(async page => web.unsend(page, await web.find(page, chat, pick), which));
}

async function forward({ chat, message, to: want, checked }) {
  const which = await read.which(message);
  return web.whatsapp(async page => { const to = await web.find(page, want, pick); ready(to, checked); return web.forward(page, await web.find(page, chat, pick), which, to, unsure); });
}

function about({ text }) {
  if ([...text].length > 139) throw new Trouble('The About line can have 1 to 139 characters.');
  return web.whatsapp(page => web.about(page, text));
}

// It waits for the person to scan, which can outlast the app's limit for one tool call, so it goes on in the background.
async function linkChrome() {
  const linking = web.whatsapp(() => {}, true);
  linking.catch(() => {});
  await Promise.race([linking, sleep(2000)]); // no browser, or one already open, fails at once
  return 'A browser window is opening with a code. On the phone: WhatsApp > Settings > Linked devices > Link a device, then scan it within 5 minutes. ' + (WINDOWS ? 'Once it is linked, the window moves out of sight and older messages keep arriving for several minutes. Leave the Claude app open, then ask again.' : 'The window closes by itself once it is linked. Then try the send again.');
}

module.exports = { Unsure, keepTime, sendDue, notify, schedule, message, edit, react, unsend, forward, about, scheduled, cancel, setUpTexts, linkChrome, pick, due };
