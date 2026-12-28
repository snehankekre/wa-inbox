// Opens the photos and voice notes that read.js lists with a number. A photo goes to Claude as a picture. Claude can't
// hear, so a voice note is turned into text here, by whisper.cpp, which build.sh compiles into the extension.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Trouble, NOTICE, WEB, attachments } = require('./read.js');
const { HOME, HERE, WINDOWS } = require('./web.js');

// A Mac's graphics chip runs the large model in seconds. On a PC's processor it took over a minute for each half minute
// of sound, so Windows starts with the small one, which makes a few more mistakes. set_up switches between them.
const MODELS = {
  small: { name: 'ggml-small-q5_1.bin', size: 190085487, sha: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb' },
  large: { name: 'ggml-large-v3-turbo-q5_0.bin', size: 574041195, sha: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' },
};
const WHISPER = path.join(__dirname, WINDOWS ? 'windows/whisper-cli.exe' : 'whisper-cli'), PID = path.join(HOME, 'download.pid'), CHOICE = path.join(HOME, 'voice-model');
const place = which => path.join(HOME, MODELS[which].name), here = which => fs.existsSync(place(which)), mb = which => `${Math.round(MODELS[which].size / 1e6)} MB`;
const chosen = () => { try { const c = fs.readFileSync(CHOICE, 'utf8').trim(); if (c in MODELS) return c; } catch { /* never chosen */ } return WINDOWS ? 'small' : 'large'; };
const inUse = () => [chosen(), 'small', 'large'].find(here); // the other one, until the chosen one has arrived
const MOST = 5, ROOM = 900000; // the Claude app refuses an answer over about 1 MB, so the pictures share this many characters

const run = (command, args, more) => spawnSync(command, args, { encoding: 'utf8', timeout: 200000, maxBuffer: 2 ** 26, windowsHide: true, ...more });

async function picture({ file, key, chat }, folder, room) {
  if (WEB) return { type: 'image', data: await require('./webread.js').media(key, chat.jid, Math.floor(room)), mimeType: 'image/jpeg' };
  const out = path.join(folder, 'photo.jpg');
  for (const pixels of [1568, 1200, 900, 600]) {
    if (run('/usr/bin/sips', ['-Z', pixels, '-s', 'format', 'jpeg', '-s', 'formatOptions', '75', file, '--out', out]).status) break;
    const data = fs.readFileSync(out).toString('base64');
    if (data.length <= room) return { type: 'image', data, mimeType: 'image/jpeg' };
  }
  throw new Trouble("macOS couldn't open this photo.");
}

const untimed = text => text.split('\n').map(l => l.replace(/^\[[\d:.]+ --> [\d:.]+\]/, '').trim()).filter(Boolean).join(' ');

async function words({ file, key, chat }, folder, language) {
  const wav = path.join(folder, 'note.wav');
  if (WEB) fs.writeFileSync(wav, Buffer.from(await require('./webread.js').media(key, chat.jid), 'base64'));
  else if (run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', file, wav]).status) throw new Trouble("macOS couldn't open this voice note.");
  if (!WINDOWS) fs.chmodSync(WHISPER, 0o700); // the Claude app unpacks every file without permission to run
  const r = run(WHISPER, ['-m', place(inUse()), '-f', wav, '-l', language, '-np', '-t', String(Math.min(8, os.cpus().length))]); // not -nt: without timestamps it skips parts of long notes
  if (WINDOWS && r.status === 0xC0000135) throw new Trouble('Voice notes need Microsoft\'s Visual C++ package, which this PC doesn\'t have. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and try again.');
  if (r.status !== 0) throw new Trouble(r.error?.code === 'ETIMEDOUT' ? inUse() === 'large' && WINDOWS ? 'The large voice model is too slow for this note on this PC. Offer to switch to the small one, with set_up.' : 'This voice note is too long to write out.' : "The voice note couldn't be written out.");
  return untimed(r.stdout) || '(no words heard)';
}

const appleChip = () => { if (!WINDOWS && process.arch !== 'arm64') throw new Trouble('Voice notes need a Mac with an Apple chip (M1 or later).'); };

function voiceReady() {
  appleChip();
  if (!inUse()) throw new Trouble(`Voice notes need a one-time ${mb(chosen())} download, a speech model that runs on this ${HERE}. Ask the user if that is OK, then run set_up with the step "voice".`);
}

async function open(numbers, language = 'auto') {
  if (!/^(auto|[a-z]{2})$/.test(language)) throw new Trouble('Write the language as two letters, such as en, id or ru.');
  if (!Array.isArray(numbers) || !numbers.length || numbers.length > MOST || !numbers.every(Number.isInteger)) throw new Trouble(`Give 1 to ${MOST} numbers, as in [photo 123].`);
  const found = await attachments(numbers), pictures = found.filter(m => m.kind === 1).length, content = [{ type: 'text', text: NOTICE }];
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-inbox-'));
  try {
    for (const m of found) {
      const about = `${m.chat.name}, ${m.when}, ${m.who}: ${m.body}`;
      try {
        if (!WEB && !m.file) throw new Trouble("It isn't on this Mac yet. Open it once in WhatsApp, then ask again.");
        if (m.kind === 1) content.push({ type: 'text', text: about }, await picture(m, folder, ROOM / pictures));
        else { voiceReady(); content.push({ type: 'text', text: `${about}\n  Written out by software, so names and numbers may be wrong: ${await words(m, folder, language)}` }); }
      } catch (e) {
        if (!(e instanceof Trouble)) throw e;
        content.push({ type: 'text', text: `${about}\n  Can't open it: ${e.message}` });
      }
    }
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  return { content };
}

// Runs by itself, so it goes on if the Claude app is closed. A connection that stalls is dropped, and the next try carries
// on from there.
const DOWNLOAD = `for try in $(seq 60); do
  [ "$(stat -f %z "$1.part" 2>/dev/null)" = "$3" ] && break
  curl -fsSL -C - --connect-timeout 15 --speed-time 15 --speed-limit 5000 -o "$1.part" "$2" && break
  sleep 5
done
[ "$(stat -f %z "$1.part" 2>/dev/null)" = "$3" ] || exit 1
if [ "$(shasum -a 256 "$1.part" | cut -d ' ' -f 1)" = "$4" ]; then mv "$1.part" "$1"; else rm "$1.part"; fi`;

// The same for Windows, which has curl too.
const DOWNLOAD_WINDOWS = `Set-Content -LiteralPath "$PSScriptRoot\\download.pid" $PID
$model, $url, $size, $sha = $args; $part = "$model.part"
function Got { (Test-Path -LiteralPath $part) -and (Get-Item -LiteralPath $part).Length -eq [long]$size }
for ($i = 0; $i -lt 60 -and -not (Got); $i++) { curl.exe -fsSL -C - --connect-timeout 15 --speed-time 15 --speed-limit 5000 -o $part $url; if (-not (Got)) { Start-Sleep 5 } }
if (-not (Got)) { exit 1 }
if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -eq $sha) { Move-Item -LiteralPath $part $model } else { Remove-Item -LiteralPath $part }`;

function startDownload(which) {
  const { name, size, sha } = MODELS[which], args = [place(which), `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${name}`, String(size), sha];
  if (!WINDOWS) {
    const job = spawn('/bin/sh', ['-c', DOWNLOAD, 'sh', ...args], { detached: true, stdio: 'ignore' });
    fs.writeFileSync(PID, String(job.pid));
    return job.unref();
  }
  // PowerShell quits at once if it is started detached, and dies with Claude if it isn't. Started by "start", it does neither.
  const script = path.join(HOME, 'download.ps1');
  fs.writeFileSync(script, DOWNLOAD_WINDOWS);
  fs.rmSync(PID, { force: true });
  run('cmd.exe', [`/d /c start "" /b powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${[script, ...args].map(a => `"${a}"`).join(' ')}`], { windowsVerbatimArguments: true, stdio: 'ignore' });
}

// Two downloads writing to one file would ruin it. Process numbers are reused, so look at what the process is running.
function downloading(which) {
  if (WINDOWS) try { return /powershell/i.test(run('tasklist.exe', ['/FI', `PID eq ${Number(fs.readFileSync(PID, 'utf8'))}`, '/FO', 'CSV', '/NH']).stdout); } catch { return false; }
  try { return run('/bin/ps', ['-ww', '-o', 'command=', '-p', String(Number(fs.readFileSync(PID, 'utf8')))]).stdout.includes(place(which)); } catch { return false; }
}

function setUpVoice(want) {
  appleChip();
  if (want !== undefined && !(want in MODELS)) throw new Trouble('The voice models are "small" and "large".');
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  if (want) fs.writeFileSync(CHOICE, want);
  const which = chosen(), other = which === 'small' ? 'large' : 'small', meanwhile = here(other) ? ` Until then, the ${other} one is used.` : '';
  if (here(which)) return `Voice notes are ready, with the ${which} model.`;
  const got = fs.statSync(`${place(which)}.part`, { throwIfNoEntry: false })?.size || 0, done = `${Math.floor(got / MODELS[which].size * 100)}%`;
  if (downloading(which)) return `Still downloading the ${which} model, ${done} done.${meanwhile} Try again in a few minutes.`;
  startDownload(which);
  return `${got ? `The download had stopped at ${done} and is going again` : `Downloading the ${which} model, ${mb(which)}`}. It takes a few minutes, and goes on if the Claude app is closed.${meanwhile} Then ask for the voice note again.`;
}

module.exports = { open, setUpVoice, startDownload, untimed, DOWNLOAD };
