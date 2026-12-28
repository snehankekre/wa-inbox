// The Claude app doesn't update an extension that was installed from a file. This looks for a newer release on GitHub once
// a day, and on request downloads it and opens it in Claude, where the person clicks Update. It never replaces its own
// code: that click is what stands between a hijacked GitHub account and everyone's WhatsApp.
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Trouble } = require('./read.js');
const { HOME, WINDOWS } = require('./web.js');

const LATEST = 'https://api.github.com/repos/snehankekre/wa-inbox/releases/latest', SEEN = path.join(HOME, 'update.json');
const PLUGIN = !!process.env.CLAUDE_PLUGIN_ROOT; // started by Claude Code, which updates plugins itself
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).version;

function newer(a, b) {
  const [x, y] = [a, b].map(v => v.replace(/^v/, '').split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

async function latest() {
  const r = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Trouble(`GitHub answered ${r.status}. Try again later.`);
  const { tag_name: tag, assets } = await r.json(), file = assets.find(a => a.name === 'wa-inbox.mcpb');
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !file) throw new Trouble("The newest release on GitHub isn't one this can install.");
  return { version: tag.slice(1), url: file.browser_download_url, digest: file.digest };
}

// A line for the end of an answer, at most once a day, or nothing. It must never get in the way of the answer.
async function notice() {
  if (PLUGIN) return '';
  try {
    const seen = fs.existsSync(SEEN) ? JSON.parse(fs.readFileSync(SEEN, 'utf8')) : {};
    if (Date.now() - (seen.checked || 0) < 86400000) return '';
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    fs.writeFileSync(SEEN, JSON.stringify({ checked: Date.now() }));
    const found = await latest();
    return newer(found.version, version) ? `\n\n(wa-inbox ${found.version} is available, and this is ${version}. After your answer, tell the user in one line and offer to update it with the update tool.)` : '';
  } catch { return ''; }
}

async function update() {
  if (PLUGIN) return 'In Claude Code, run: claude plugin update wa-inbox-windows@snehankekre. Then restart Claude Code.';
  const found = await latest();
  if (!newer(found.version, version)) return `This is the newest version, ${version}.`;
  const data = Buffer.from(await (await fetch(found.url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
  if (found.digest !== `sha256:${createHash('sha256').update(data).digest('hex')}`) throw new Trouble("The download doesn't match what GitHub lists, so nothing was opened. Try again later.");
  const file = path.join(os.homedir(), 'Downloads', `wa-inbox-${found.version}.mcpb`);
  fs.writeFileSync(file, data);
  // Windows doesn't know what an .mcpb file is, and Claude doesn't let an extension open one in it. Show the file instead.
  if (WINDOWS) {
    spawn('explorer.exe', [`/select,"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => {}).unref();
    return `Version ${found.version} is downloaded, not installed yet. A folder is open with the file ${path.basename(file)} selected. In Claude, press Ctrl and the comma key, type "extension" in the search box, choose Extensions, drag the file into that page, and click Update. Then start a new chat.`;
  }
  if (spawnSync('/usr/bin/open', ['-a', 'Claude', file]).status) throw new Trouble(`Version ${found.version} is in Downloads as ${path.basename(file)}. Double-click it, then click Update.`);
  return `Version ${found.version} is open in Claude. Click Update in that window, then start a new chat. The file is also in Downloads.`;
}

module.exports = { newer, notice, update, version };
