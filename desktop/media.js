// Opens the photos, videos, voice notes and documents that read.js lists with a number. A photo goes to Claude as a
// picture, and a video as a few of them. Claude can't hear, so speech is turned into text here, by whisper.cpp, which
// build.sh compiles into the extension. documents.js reads the documents.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Trouble, NOTICE, WEB, attachments } = require('./read.js');
const { HOME, HERE, WINDOWS } = require('./web.js');
const documents = require('./documents.js');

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

// Without the times, and without the line Whisper repeats over and over when nobody speaks.
const untimed = text => text.split('\n').map(l => l.replace(/^\[[\d:.]+ --> [\d:.]+\]/, '').trim()).filter(Boolean).filter((l, i, all) => !(i > 1 && l === all[i - 1] && l === all[i - 2])).join(' ');

async function words({ file, key, chat }, folder, language) {
  const wav = path.join(folder, 'note.wav');
  if (WEB) fs.writeFileSync(wav, Buffer.from(await require('./webread.js').media(key, chat.jid), 'base64'));
  else if (!sound(file, wav)) throw new Trouble("macOS couldn't open this voice note.");
  return hear(wav, language);
}

const sound = (file, wav) => !run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', file, wav]).status;

function hear(wav, language) {
  if (!WINDOWS) fs.chmodSync(WHISPER, 0o700); // the Claude app unpacks every file without permission to run
  const r = run(WHISPER, ['-m', place(inUse()), '-f', wav, '-l', language, '-np', '-t', String(Math.min(8, os.cpus().length))]); // not -nt: without timestamps it skips parts of long notes
  if (WINDOWS && r.status === 0xC0000135) throw new Trouble('Voice notes need Microsoft\'s Visual C++ package, which this PC doesn\'t have. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and try again.');
  if (r.status !== 0) throw new Trouble(r.error?.code === 'ETIMEDOUT' ? inUse() === 'large' && WINDOWS ? 'The large voice model is too slow for this on this PC. Offer to switch to the small one, with set_up.' : 'This is too long to write out.' : "The words couldn't be written out.");
  return untimed(r.stdout) || '(no words heard)';
}

// Pictures from a video, spread evenly over it.
const FRAMES = 6, FILM = `ObjC.import('AVFoundation'); ObjC.import('CoreMedia'); ObjC.import('AppKit');
function run([file, folder, count, pixels]) { // $.AVURLAsset is undefined, though the class is there
  const film = $.NSClassFromString('AVURLAsset').URLAssetWithURLOptions($.NSURL.fileURLWithPath(file), $()), seconds = $.CMTimeGetSeconds(film.duration), maker = $.NSClassFromString('AVAssetImageGenerator').assetImageGeneratorWithAsset(film);
  maker.appliesPreferredTrackTransform = true; maker.maximumSize = $.NSMakeSize(pixels, pixels);
  maker.requestedTimeToleranceBefore = maker.requestedTimeToleranceAfter = { value: 0, timescale: 1, flags: 1, epoch: 0 }; // or it gives the nearest key frame, often the same one
  for (let i = 0; i < count; i++) {
    const image = maker.copyCGImageAtTimeActualTimeError($.CMTimeMakeWithSeconds(seconds * (i + 0.5) / count, 600), null, null);
    $.NSBitmapImageRep.alloc.initWithCGImage(image).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.7 })).writeToFileAtomically(folder + '/frame-' + i + '.jpg', true);
  }
  return seconds;
}`;

async function film({ file, key, chat }, folder, language, room) {
  const wav = path.join(folder, 'film.wav');
  let frames, seconds, heard;
  if (WEB) {
    const got = await require('./webread.js').media(key, chat.jid, Math.floor(room / FRAMES));
    ({ frames, seconds } = got);
    if ((heard = !!got.sound)) fs.writeFileSync(wav, Buffer.from(got.sound, 'base64'));
  } else {
    for (const pixels of [768, 512, 320]) {
      const r = run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FILM, file, folder, String(FRAMES), String(pixels)]);
      if (r.status) throw new Trouble("macOS couldn't open this video.");
      seconds = Number(r.stdout);
      frames = Array.from({ length: FRAMES }, (_, i) => fs.readFileSync(path.join(folder, `frame-${i}.jpg`)).toString('base64'));
      if (frames.join('').length <= room) break;
    }
    heard = sound(file, wav);
  }
  let said = 'It has no sound.';
  if (heard) try { voiceReady(); said = `What is said, written out by software, so names and numbers may be wrong: ${hear(wav, language)}`; } catch (e) { if (!(e instanceof Trouble)) throw e; said = `What is said isn't written out: ${e.message}`; }
  return { text: `${Math.round(seconds)} seconds long. ${frames.length} pictures from it, evenly spread, follow. ${said}`, pictures: frames.map(data => ({ type: 'image', data, mimeType: 'image/jpeg' })) };
}

const appleChip = () => { if (!WINDOWS && process.arch !== 'arm64') throw new Trouble('Voice notes need a Mac with an Apple chip (M1 or later).'); };

function voiceReady() {
  appleChip();
  if (!inUse()) throw new Trouble(`Voice notes need a one-time ${mb(chosen())} download, a speech model that runs on this ${HERE}. Ask the user if that is OK, then run set_up with the step "voice".`);
}

// People also send photos, videos and sound as documents, so their file type decides.
const SENT_AS = { 1: ['jpg', 'jpeg', 'png', 'heic', 'webp', 'gif'], 2: ['mp4', 'mov', 'm4v', '3gp'], 3: ['m4a', 'mp3', 'opus', 'ogg', 'aac', 'wav'] };
const kindOf = m => (m.kind === 8 ? Number(Object.keys(SENT_AS).find(k => SENT_AS[k].includes(documents.extension(m.file || m.name)))) || 8 : m.kind);

async function open(numbers, { language = 'auto', page, pictures } = {}) {
  if (!/^(auto|[a-z]{2})$/.test(language)) throw new Trouble('Write the language as two letters, such as en, id or ru.');
  if (page !== undefined && !(Number.isInteger(page) && page > 0)) throw new Trouble('Give the page as a number from 1.');
  if (!Array.isArray(numbers) || !numbers.length || numbers.length > MOST || !numbers.every(Number.isInteger)) throw new Trouble(`Give 1 to ${MOST} numbers, as in [photo 123].`);
  const found = await attachments(numbers), content = [{ type: 'text', text: NOTICE }];
  const room = ROOM / Math.max(1, found.filter(m => kindOf(m) !== 3).length), letters = Math.floor(60000 / found.length);
  for (const m of found) {
    const about = `${m.chat.name}, ${m.when}, ${m.who}: ${m.body}`, kind = kindOf(m), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-inbox-'));
    try {
      if (!WEB && !m.file) throw new Trouble("It isn't on this Mac yet. Open it once in WhatsApp, then ask again.");
      if (kind === 1) content.push({ type: 'text', text: about }, await picture(m, folder, room));
      else if (kind === 3) { voiceReady(); content.push({ type: 'text', text: `${about}\n  Written out by software, so names and numbers may be wrong: ${await words(m, folder, language)}` }); }
      else {
        let { file } = m;
        if (WEB && kind === 8) fs.writeFileSync(file = path.join(folder, `file.${documents.extension(m.name)}`), Buffer.from(await require('./webread.js').media(m.key, m.chat.jid), 'base64'));
        const got = kind === 2 ? await film(m, folder, language, room) : await documents.open(file, folder, { page, pictures, letters, room });
        content.push({ type: 'text', text: `${about}\n${got.text}` }, ...got.pictures);
      }
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      content.push({ type: 'text', text: `${about}\n  Can't open it: ${e.message}` });
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  }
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
