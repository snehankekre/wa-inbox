// The words, or the pages as pictures, of a document someone sent. A PDF is read by pdf.js, which build.sh adds to the
// extension, and its pages are drawn by the computer's own PDF viewer. Word and Excel files are zips with XML inside.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { inflateRawSync } = require('node:zlib');
const { Trouble, clean } = require('./read.js');
const tidy = text => clean(text.replace(/\t/g, '  '));

const WINDOWS = process.platform === 'win32';
const PART = 4000, BARE = 20; // characters in one part of a file without pages; a page with fewer than BARE is a scan
const PICTURES = 4; // pages shown at once
const PLAIN = ['txt', 'csv', 'tsv', 'md', 'json', 'xml', 'html', 'htm', 'eml', 'ics', 'vcf', 'log', 'srt'];
const PDFJS = [path.join(__dirname, 'pdfjs'), path.join(__dirname, '../.pdfjs/package')].find(d => fs.existsSync(d));

function unzip(file) {
  const b = fs.readFileSync(file), files = new Map(), end = b.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0) throw new Trouble('The file is damaged, or locked with a password.');
  for (let at = b.readUInt32LE(end + 16), n = b.readUInt16LE(end + 10); n--;) {
    const [method, size, name, extra, note, start] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 20), b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32), b.readUInt32LE(at + 42)];
    files.set(b.toString('utf8', at + 46, at + 46 + name), () => {
      const from = start + 30 + b.readUInt16LE(start + 26) + b.readUInt16LE(start + 28), data = b.subarray(from, from + size);
      return (method ? inflateRawSync(data, { maxOutputLength: 2e8 }) : data).toString('utf8');
    });
    at += 46 + name + extra + note;
  }
  return files;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = xml => xml.replace(/<[^>]*>/g, '').replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, n, name) => (name ? ENTITIES[name] ?? all : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(n))));
const attribute = (tag, name) => plain(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '');

// Text without pages, cut at line ends.
function parts(text, title = '') {
  const out = [];
  let part = '';
  for (const line of text.replace(/[ \t\u00a0\f\r]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').split('\n').flatMap(l => l.match(new RegExp(`.{1,${PART}}`, 'gsu')) || [''])) {
    if (part && part.length + line.length > PART) { out.push(part); part = ''; }
    part += line + '\n';
  }
  return [...out, part].map(p => title + p.trimEnd()).filter(p => p.trim());
}

function word(file) {
  const files = unzip(file), xml = files.get('word/document.xml')?.();
  if (!xml) throw new Trouble("This isn't a Word file that can be read.");
  const text = xml.replace(/<w:(instrText|delText)\b[^>]*>[^<]*<\/w:\1>/g, '').replace(/<w:tab\/>/g, '\t').replace(/<w:(br|cr)\b[^>]*>/g, '\n')
    .replace(/<w:tc[ >].*?<\/w:tc>/gs, cell => cell.replace(/<\/w:p>(?=.*<w:p[ >])/gs, ' ').replace(/<\/w:p>/g, '') + ' | ').replace(/ \| <\/w:tr>/g, '\n').replace(/<\/w:p>/g, '\n');
  const pictures = [...files.keys()].filter(f => f.startsWith('word/media/')).length;
  return parts(plain(text) + (pictures ? `\n(${pictures} pictures in this file aren't shown.)` : ''));
}

// Excel keeps a date as a number of days, and only the cell's format says that it is one.
function dateStyles(xml = '') {
  const codes = new Map([...xml.matchAll(/<numFmt\b[^>]*>/g)].map(([t]) => [Number(attribute(t, 'numFmtId')), attribute(t, 'formatCode').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')]));
  return [...(/<cellXfs\b.*?<\/cellXfs>/s.exec(xml)?.[0] || '').matchAll(/<xf\b[^>]*>/g)].map(([t]) => {
    const id = Number(attribute(t, 'numFmtId'));
    return codes.has(id) ? /[dmyhs]/i.test(codes.get(id).replace(/general/gi, '')) : (id >= 14 && id <= 22) || (id >= 45 && id <= 47);
  });
}

function date(days, from1904) {
  const t = new Date(Math.round((days + (from1904 ? 1462 : 0) - 25569) * 86400) * 1000);
  if (isNaN(t)) return String(days);
  const text = t.toISOString(), clock = text.slice(11, 16);
  return days < 1 ? clock : text.slice(0, 10) + (days % 1 ? ` ${clock}` : '');
}

function excel(file) {
  const files = unzip(file), get = name => files.get(name)?.() || '', book = get('xl/workbook.xml');
  if (!book) throw new Trouble("This isn't an Excel file that can be read.");
  const strings = [...get('xl/sharedStrings.xml').matchAll(/<si>(.*?)<\/si>|<si\/>/gs)].map(m => plain((m[1] || '').replace(/<rPh\b.*?<\/rPh>/gs, '')));
  const dates = dateStyles(get('xl/styles.xml')), from1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(book);
  const where = new Map([...get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map(([t]) => [attribute(t, 'Id'), attribute(t, 'Target')]));
  return [...book.matchAll(/<sheet\b[^>]*>/g)].flatMap(([tag]) => {
    const target = where.get(attribute(tag, 'r:id')) || '', xml = get(target.startsWith('/') ? target.slice(1) : `xl/${target}`), rows = [];
    for (const [, head, row] of xml.matchAll(/<row\b([^>]*)(?<!\/)>(.*?)<\/row>/gs)) {
      const cells = [];
      for (const [, tag, inner = ''] of row.matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
        const letters = /\br="([A-Z]+)/.exec(tag)?.[1], type = attribute(tag, 't'), raw = /<v\b[^>]*>(.*?)<\/v>/s.exec(inner)?.[1] ?? '';
        const column = letters ? [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : cells.length;
        const number = Number(raw);
        cells[column] = type === 's' ? strings[raw] : type === 'inlineStr' ? plain(inner) : type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE')
          : type || !raw ? plain(raw) : dates[Number(attribute(tag, 's'))] ? date(number, from1904) : String(Number(number.toPrecision(15)));
      }
      const text = Array.from(cells, c => (c ?? '').replace(/\s*\n\s*/g, ' / ').trim()).join(' | ').replace(/[ |]+$/, '');
      if (text) rows.push(`${attribute(head, 'r') || rows.length + 1}: ${text}`);
    }
    const title = `Sheet "${attribute(tag, 'name')}"${/state="(very)?hidden"/i.test(tag) ? ', hidden' : ''}`;
    return rows.length ? parts(rows.join('\n'), `${title}\n`) : [`${title}\n(empty)`];
  });
}

async function openPdf(file) {
  if (!PDFJS) throw new Trouble('The PDF reader is missing. Install WhatsApp Inbox again.');
  for (const name of ['DOMMatrix', 'ImageData', 'Path2D']) globalThis[name] ??= class {}; // only drawing needs the real ones
  const { log, warn } = console;
  console.log = console.warn = () => {}; // it complains that it can't draw, and stdout is for the answers to Claude
  const pdfjs = await import(pathToFileURL(path.join(PDFJS, 'legacy/build/pdf.min.mjs')).href).finally(() => Object.assign(console, { log, warn }));
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(PDFJS, 'legacy/build/pdf.worker.min.mjs')).href;
  try {
    return await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), cMapUrl: `${path.join(PDFJS, 'cmaps')}/`, cMapPacked: true, verbosity: 0, isEvalSupported: false, useSystemFonts: true }).promise;
  } catch (e) {
    throw new Trouble(e.name === 'PasswordException' ? 'This PDF is locked with a password.' : `This PDF can't be read (${e.message}).`);
  }
}

// A PDF has pieces of text with a place on the page, and no spaces between the columns of a table.
async function pageText(pdf, n) {
  const page = await pdf.getPage(n);
  let text = '', end, base;
  for (const { str, transform: [, , , , x, y], width, height, hasEOL } of (await page.getTextContent()).items) {
    if (str && end !== undefined && !/\s$/.test(text)) {
      const size = height || 10, gap = x - end;
      if (Math.abs(y - base) > size / 2) text += '\n';
      else if (gap > size * 1.5 || gap < -size) text += '   ';
      else if (gap > size * 0.15) text += ' ';
    }
    text += str + (hasEOL ? '\n' : '');
    if (str) { end = x + width; base = y; }
  }
  const filled = (await page.getAnnotations()).filter(a => !a.hidden && !a.password).map(a => (a.subtype === 'FreeText' ? a.contentsObj?.str : a.fieldValue && a.fieldValue !== 'Off' ? `${a.fieldName}: ${[].concat(a.fieldValue).join(', ')}` : '')).filter(Boolean);
  return text.trim() + (filled.length ? `\nFilled in on this page:\n${[...new Set(filled)].join('\n')}` : '');
}

// Draws pages with what comes with the computer: PDFKit on a Mac, Windows.Data.Pdf on Windows.
const DRAW_MAC = `ObjC.import('PDFKit'); ObjC.import('AppKit');
function run([file, first, count, pixels, folder]) {
  const pdf = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(file));
  for (let i = 0; i < count; i++) {
    const page = pdf.pageAtIndex(first - 1 + i), box = page.boundsForBox($.kPDFDisplayBoxCropBox).size, turned = page.rotation % 180, w = turned ? box.height : box.width, h = turned ? box.width : box.height, k = pixels / Math.max(w, h);
    const tiff = page.thumbnailOfSizeForBox($.NSMakeSize(w * k, h * k), $.kPDFDisplayBoxCropBox).TIFFRepresentation;
    $.NSBitmapImageRep.imageRepWithData(tiff).representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.75 })).writeToFileAtomically(folder + '/page-' + i + '.jpg', true);
  }
}`;
const DRAW_WINDOWS = `$ErrorActionPreference = 'Stop'; $file, $first, $count, $pixels, $folder = $args
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime], [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime], [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime], [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$tasks = [System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$typed = ($tasks | ? { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]; $bare = ($tasks | ? { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
function Get-Done($work, $type) { $t = if ($type) { $typed.MakeGenericMethod($type).Invoke($null, @($work)) } else { $bare.Invoke($null, @($work)) }; $t.Wait(); if ($type) { $t.Result } }
$pdf = Get-Done ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync((Get-Done ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])))) ([Windows.Data.Pdf.PdfDocument])
for ($i = 0; $i -lt [int]$count; $i++) {
  $page = $pdf.GetPage([int]$first - 1 + $i); $k = [int]$pixels / [Math]::Max($page.Size.Width, $page.Size.Height)
  $how = New-Object Windows.Data.Pdf.PdfPageRenderOptions; $how.DestinationWidth = [uint32]($page.Size.Width * $k); $how.DestinationHeight = [uint32]($page.Size.Height * $k); $how.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::JpegEncoderId
  $out = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream; Get-Done ($page.RenderToStreamAsync($out, $how))
  $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($out); $to = [IO.File]::Create("$folder\\page-$i.jpg"); $in.CopyTo($to); $to.Close(); $page.Dispose()
}`;

function draw(file, first, count, folder, room) {
  const script = path.join(folder, 'draw.ps1');
  if (WINDOWS) fs.writeFileSync(script, DRAW_WINDOWS);
  for (const pixels of [1568, 1200, 900, 600]) {
    const args = [file, String(first), String(count), String(pixels), folder];
    const r = WINDOWS ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { timeout: 60000, windowsHide: true, encoding: 'utf8' })
      : spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', DRAW_MAC, ...args], { timeout: 60000, encoding: 'utf8' });
    if (r.status) throw new Trouble("The pages couldn't be drawn.");
    const pages = Array.from({ length: count }, (_, i) => fs.readFileSync(path.join(folder, `page-${i}.jpg`)).toString('base64'));
    if (pages.reduce((n, p) => n + p.length, 0) <= room) return pages.map(data => ({ type: 'image', data, mimeType: 'image/jpeg' }));
  }
  throw new Trouble('The pages are too large to show.');
}

const extension = name => path.extname(name || '').slice(1).toLowerCase();

// { text, pictures } from the given page on, in at most letters characters. Says what was left out and how to get it.
async function open(file, folder, { page = 1, pictures = false, letters = 60000, room = 900000 } = {}) {
  const type = extension(file), end = (last, all, what) => (last < all ? `\n(Stopped after ${what} ${last} of ${all}. To go on, open it again with page ${last + 1}.)` : '');
  const inside = all => { if (page > all) throw new Trouble(`It has only ${all === 1 ? 'one page' : `${all} pages`}.`); };
  if (type !== 'pdf') {
    if (pictures) throw new Trouble('Only the pages of a PDF can be shown as pictures.');
    let all;
    if (type === 'docx') all = word(file);
    else if (type === 'xlsx' || type === 'xlsm') all = excel(file);
    else if (PLAIN.includes(type)) all = parts(fs.readFileSync(file, 'utf8'));
    else if (['doc', 'rtf', 'odt'].includes(type) && !WINDOWS) all = parts(spawnSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], { encoding: 'utf8', maxBuffer: 2 ** 27 }).stdout || '');
    else throw new Trouble(`${type ? `.${type} files` : 'Files like this'} can't be read here. PDF, Word (.docx), Excel (.xlsx) and text files can.`);
    if (!all.length) return { text: '(There are no words in it.)', pictures: [] };
    inside(all.length);
    let last = page, text = all[page - 1];
    while (last < all.length && text.length + all[last].length <= letters) text += `\n${all[last++]}`;
    return { text: tidy(text) + end(last, all.length, 'part'), pictures: [] };
  }
  const pdf = await openPdf(file);
  try {
    const all = pdf.numPages, show = first => { const n = Math.min(PICTURES, all - first + 1); return { text: `Pages ${first} to ${first + n - 1} of ${all}, as pictures.${end(first + n - 1, all, 'page')}`, pictures: draw(file, first, n, folder, room) }; };
    inside(all);
    if (pictures) return show(page);
    let last = page - 1, text = '';
    const bare = [];
    while (last < all) {
      const words = await pageText(pdf, last + 1);
      if (text && text.length + words.length > letters) break;
      last++;
      if (words.length < BARE) bare.push(last);
      text += `\n--- page ${last}\n${words}`;
    }
    if (bare.length === last - page + 1) return show(page); // scanned: there is nothing but pictures
    const scans = bare.length ? `\n(No words on page ${bare.join(', ')}. To see a page, open it again with pictures and that page.)` : '';
    return { text: tidy(text).trim() + scans + end(last, all, 'page'), pictures: [] };
  } finally { pdf.destroy(); }
}

module.exports = { open, extension };
