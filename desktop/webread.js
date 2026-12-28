// Stands in for the database in read.js where there is none to read, which is Windows. WhatsApp for Windows encrypts its
// messages on disk, so this asks WhatsApp Web, in the window that web.js opens. It gives read.js the same chats and
// messages as the Mac's database.
const { createHash } = require('node:crypto');
const { Trouble, TYPES, OPENS, EPOCH, clean, oneLine, hiddenJids, WhatsApp } = require('./read.js');
const web = require('./web.js');

const KINDS = { image: 1, video: 2, ptt: 3, audio: 3, vcard: 4, multi_vcard: 4, location: 5, document: 8, gif: 11, sticker: 15, poll_creation: 46, call_log: 59 };
const ENDINGS = { 'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };
const NOT_A_MESSAGE = ['e2e_notification', 'notification', 'notification_template', 'gp2', 'protocol', 'ciphertext', 'broadcast_notification', 'revoked', 'newsletter_notification', 'debug', 'pinned_message'];
// Chats and messages have long names here. A number made from the name stays the same after a restart.
const number = (name, digits) => parseInt(createHash('sha256').update(name).digest('hex').slice(0, 12), 16) % 9 * 10 ** (digits - 1) + 10 ** (digits - 1) + parseInt(createHash('sha256').update(name).digest('hex').slice(12, 24), 16) % 10 ** (digits - 1);
const seen = new Map(); // number -> { key, chat }, for the photos, videos, voice notes and documents shown so far

const chatList = page => page.js(() => {
  const C = require('WAWebCollections'), me = require('WAWebContactCollection').ContactCollection.getMeContact();
  return {
    me: [me.id, me.phoneNumber].map(x => x?.user || String(x?._serialized || x || '').split('@')[0]).filter(Boolean),
    chats: C.Chat.getModelsArray().map(c => {
      const k = C.Contact.get(c.id), p = k?.phoneNumber?._serialized || k?.phoneNumber;
      return { jid: c.id._serialized, server: c.id.server, name: c.formattedTitle || '', phone: String(p || (c.id.server === 'c.us' ? c.id.user : '')).split('@')[0], archived: !!c.archive, unread: Math.max(0, c.unreadCount || 0), last: c.t || 0 };
    }),
  };
});

// Load what the filter needs from WhatsApp's store in the browser, then hand over plain data.
const load = (page, filter) => page.js(async a => {
  const C = require('WAWebCollections'), more = require('WAWebChatLoadMessages').loadEarlierMsgs, wanted = new Set(a.jids);
  const chats = C.Chat.getModelsArray().filter(c => wanted.has(c.id._serialized) && (!a.since || c.t > a.since)), skip = new Set(a.skip);
  const list = c => c.msgs.getModelsArray().filter(m => !skip.has(m.type)), enough = c => {
    const all = list(c).filter(m => !a.mine || m.id.fromMe);
    return a.since ? c.msgs.getModelsArray()[0]?.t <= a.since : !a.words && all.length >= a.last;
  };
  const queue = [...chats];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let c; (c = queue.shift());) for (let i = 0; i < a.pages && !enough(c); i++) if (!((await more({ chat: c })) || []).length) break;
  }));
  const text = m => (m.type === 'chat' ? m.body : [m.type === 'document' ? m.filename : '', m.caption, m.type === 'poll_creation' ? m.pollName : ''].filter((t, i, all) => t && all.indexOf(t) === i).join('\n')) || '';
  let found = chats.flatMap(c => list(c).map(m => [c, m]));
  if (a.words) { // WhatsApp's search reaches further back, but takes hours to learn the messages copied over by a new link
    const have = new Set(found.map(([, m]) => m.id.toString()));
    for (let n = 1; n < 6; n++) {
      const r = await C.Msg.search(a.words, n, 100);
      found.push(...r.messages.map(m => C.Msg.get(m.id) || m).map(m => [C.Chat.get(m.id.remote), m]).filter(([c, m]) => c && wanted.has(c.id._serialized) && !skip.has(m.type) && !have.has(m.id.toString())));
      if (r.eof) break;
    }
  }
  if (a.keys) found = found.filter(([, m]) => a.keys.includes(m.id.toString()));
  if (a.since) found = found.filter(([, m]) => m.t > a.since);
  if (a.mine) found = found.filter(([, m]) => m.id.fromMe);
  if (a.words) found = found.filter(([, m]) => text(m).toLowerCase().includes(a.words.toLowerCase()));
  found.sort((x, y) => x[1].t - y[1].t);
  if (a.last) found = found.slice(-a.last);
  const jid = x => x?._serialized || (x ? String(x) : ''), names = {}, name = j => {
    if (j && !(j in names)) { const k = C.Contact.get(j), p = k?.phoneNumber?._serialized || k?.phoneNumber; names[j] = k?.name || k?.verifiedName || k?.pushname || (p ? '+' + String(p).split('@')[0] : ''); }
    return j;
  };
  const messages = await Promise.all(found.map(async ([c, m]) => {
    let reacted = [];
    if (m.hasReaction) {
      const r = C.Reactions.get(m.id) || await C.Reactions.find(m.id).catch(() => null);
      reacted = (r?.reactions?.getModelsArray() || []).flatMap(x => (x.senders.getModelsArray ? x.senders.getModelsArray() : x.senders).map(s => ({ jid: name(jid(s.senderUserJid)), emoji: s.reactionText || x.aggregateEmoji }))).filter(x => x.emoji);
    }
    const q = m.quotedStanzaID && m.quotedMsg;
    return { chat: jid(c.id), key: m.id.toString(), stanza: m.id.id, t: m.t, mine: !!m.id.fromMe, type: m.type, file: m.type === 'document' ? m.filename || '' : '', mime: m.mimetype || '', link: m.type === 'chat' && m.subtype === 'url', text: text(m), title: m.type === 'chat' && m.subtype === 'url' ? m.title || '' : '', push: m.notifyName || '',
      author: name(jid(m.author)), tags: (m.mentionedJidList || []).map(t => name(jid(t))), quote: q ? { from: jid(m.quotedParticipant), text: ((q.type === 'chat' && q.body) || q.caption || '').replace(/@(\d{8,})/g, (all, n) => (names[name(n + '@lid')] ? '@' + names[n + '@lid'] : all)) } : null, reacted };
  }));
  return { messages, names };
}, filter);

class WebWhatsApp {
  constructor({ me, chats }) {
    const hide = hiddenJids();
    this.me = me;
    this.chats = new Map();
    for (const c of chats.sort((a, b) => b.last - a.last)) {
      if (!['g.us', 'lid', 'c.us'].includes(c.server) || hide.has(c.jid)) continue; // status updates and broadcast lists
      const id = number(c.jid, 6);
      this.chats.set(id, { id, jid: c.jid, phone: c.phone, group: c.server === 'g.us', name: oneLine(c.name, 80) || (c.phone ? `+${c.phone}` : `chat ${id}`), archived: c.archived, unread: c.unread, last: c.last - EPOCH });
    }
  }

  async messages({ chat, since, mine, ids, words, last }) {
    const keys = ids?.map(n => seen.get(n)).filter(Boolean);
    if (keys && !keys.length) return [];
    const byJid = new Map([...this.chats.values()].map(c => [c.jid, c])), jids = chat ? [chat.jid] : keys ? keys.map(k => k.chat) : [...byJid.keys()];
    const { messages, names } = await web.whatsapp(page => load(page, { jids, since: since && since + EPOCH, mine, words, last: keys ? 0 : last, keys: keys?.map(k => k.key), skip: NOT_A_MESSAGE, pages: chat || keys ? 60 : 20 }));
    const user = jid => jid.split('@')[0], named = jid => oneLine(names[jid], 60), isMe = jid => this.me.includes(user(jid));
    return messages.filter(m => byJid.has(m.chat)).map(m => {
      const c = byJid.get(m.chat), kind = m.link ? 7 : KINDS[m.type] ?? (m.type === 'chat' ? 0 : m.type), tags = new Map(m.tags.map(t => [user(t), t]));
      const id = number(m.key, 8), raw = [...new Set([m.text, m.title].filter(Boolean))].join('\n');
      if (OPENS.includes(kind)) seen.set(id, { key: m.key, chat: m.chat });
      let body = clean(raw).replace(/@(\d{8,})/g, (_, n) => '@' + (this.me.includes(n) ? 'me' : tags.has(n) && named(tags.get(n)) || n));
      if (kind) body = `[${TYPES[kind] || `type ${kind}`}${OPENS.includes(kind) ? ` ${id}` : ''}] ${body}`.trim();
      const quote = m.quote && { mine: isMe(m.quote.from), text: m.quote.text };
      return { chat: c, id, key: m.key, stanza: m.stanza, name: /\.\w{2,5}$/.test(m.file) ? m.file : `${m.file}.${ENDINGS[m.mime] || ''}`, kind, ts: m.t - EPOCH, mine: m.mine, body, quote, who: m.mine ? 'Me' : c.group ? named(m.author) || oneLine(m.push, 60) || 'someone' : c.name,
        toMe: !m.mine && (!c.group || !!quote?.mine || m.tags.some(isMe)),
        reacted: m.reacted.map(r => ({ emoji: oneLine(r.emoji, 12), who: isMe(r.jid) ? 'me' : named(r.jid) || (c.group ? 'someone' : c.name) })) };
    });
  }
}
WebWhatsApp.prototype.find = WhatsApp.prototype.find;

const connect = async () => new WebWhatsApp(await web.whatsapp(chatList));

// A photo as a JPEG that fits in room characters, a voice note as a 16 kHz WAV, a document as it is, all in base64. A video
// gives { frames, seconds, sound }, with room for each frame. The browser fetches, decrypts and converts them.
const media = (key, chat, room) => web.whatsapp(page => page.js(async a => {
  const C = require('WAWebCollections'), m = C.Msg.getModelsArray().find(m => m.id.toString() === a.key);
  if (!m?.directPath) return { problem: 'WhatsApp no longer has it.' };
  if (m.size > 60e6) return { problem: 'It is over 60 MB, which is too large to open here.' };
  const any = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : any), apply: () => any }); // the performance logger it asks for
  const base64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  try {
    const inTime = (work, seconds) => Promise.race([work, new Promise((ok, no) => setTimeout(() => no(new Error('it is taking too long, so try again in a minute')), seconds * 1000))]);
    const fetchIt = () => require('WAWebDownloadManager').downloadManager.downloadAndMaybeDecrypt({ directPath: m.directPath, encFilehash: m.encFilehash, filehash: m.filehash, mediaKey: m.mediaKey,
      mediaKeyTimestamp: m.mediaKeyTimestamp, type: m.type, mimetype: m.mimetype, signal: new AbortController().signal, downloadQpl: any, downloadOrigin: undefined, partialVideoOpts: undefined, progressiveJpegOpts: undefined });
    const data = await inTime(fetchIt(), 90).catch(async e => {
      if (!/40[34]|410|not.?found/i.test(`${e.name} ${e.message} ${e.status || ''}`)) throw e;
      // WhatsApp's servers drop files after a few weeks. This asks the phone to send it again, as clicking on it would.
      await inTime(m.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 }), 10).catch(() => {});
      for (const end = Date.now() + 40000; Date.now() < end;) { // it can take the phone a while
        await new Promise(r => setTimeout(r, 3000));
        const again = await inTime(fetchIt(), 15).catch(() => null);
        if (again) return again;
      }
      throw new Error("it is no longer on WhatsApp's servers, and the phone hasn't sent it again yet. With the phone on and online, try again in a few minutes");
    });
    const jpeg = async (source, width, height, sizes) => {
      for (const pixels of sizes) {
        const k = Math.min(1, pixels / Math.max(width, height)), canvas = new OffscreenCanvas(Math.round(width * k), Math.round(height * k));
        canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
        const out = base64(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer()));
        if (out.length <= a.room) return out;
      }
      throw new Error('it is too large');
    };
    const kind = (m.mimetype || '').split('/')[0] || m.type;
    if (kind === 'image') { const photo = await createImageBitmap(new Blob([data])); return { data: await jpeg(photo, photo.width, photo.height, [1568, 1200, 900, 600]) }; }
    if (kind !== 'audio' && kind !== 'video') return { data: base64(new Uint8Array(data)) };
    const frames = [];
    let seconds;
    if (kind === 'video') {
      const film = document.createElement('video'), url = URL.createObjectURL(new Blob([data], { type: m.mimetype })), on = name => inTime(new Promise((ok, no) => { film['on' + name] = ok; film.onerror = () => no(new Error('the browser cannot play this video')); }), 20);
      try {
        film.muted = true; film.preload = 'auto';
        const loaded = on('loadeddata'); film.src = url; await loaded;
        seconds = film.duration;
        for (let i = 0; i < a.frames; i++) { const there = on('seeked'); film.currentTime = seconds * (i + 0.5) / a.frames; await there; frames.push(await jpeg(film, film.videoWidth, film.videoHeight, [768, 512, 320])); }
      } finally { URL.revokeObjectURL(url); }
    }
    const decoded = await new OfflineAudioContext(1, 16000, 16000).decodeAudioData(data.slice(0)).catch(e => { if (kind === 'video') return null; throw e; }); // a video without sound
    if (!decoded) return { data: { frames, seconds, sound: null } };
    const sound = decoded.getChannelData(0), wav = new DataView(new ArrayBuffer(44 + sound.length * 2));
    const word = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    word(0, 'RIFF'); wav.setUint32(4, 36 + sound.length * 2, true); word(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, 16000, true); wav.setUint32(28, 32000, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); word(36, 'data'); wav.setUint32(40, sound.length * 2, true);
    sound.forEach((x, i) => wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
    const out = base64(new Uint8Array(wav.buffer));
    return { data: kind === 'video' ? { frames, seconds, sound: out } : out };
  } catch (e) { return { problem: `WhatsApp couldn't fetch it (${String(e.message || e).slice(0, 220)}).` }; }
}, { key, chat, room, frames: 6 })).then(r => { if (r.problem) throw new Trouble(r.problem); return r.data; });

module.exports = { connect, media };
