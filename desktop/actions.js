// What reacting to, unsending and forwarding a message do inside the WhatsApp Web page. bin/wa-send takes these from this
// file by name, so each one starts with "exports.name = " and ends with "};" at the start of a line.

exports.react = async a => {
  const C = require('WAWebCollections'), m = C.Chat.get(a.id).msgs.getModelsArray().find(m => m.id.id === a.key);
  if (!require('WAWebReactionsUtils').canReactToMessage(m)) return { problem: "WhatsApp doesn't allow reactions to that message" };
  await require('WAWebSendReactionMsgAction').sendReactionToMsg(m, a.emoji); // it fails if the reaction isn't sent
  return {};
};

exports.unsend = async a => {
  const c = require('WAWebCollections').Chat.get(a.id), m = c.msgs.getModelsArray().find(m => m.id.id === a.key);
  if (!m.id.fromMe) return { problem: "someone else wrote it, and you can only take back your own" };
  if (!require('WAWebMsgActionCapability').canSenderRevokeMsg(m)) return { problem: 'WhatsApp no longer allows it (about two and a half days after sending)' };
  const [r] = await require('WAWebChatSendMessages').sendRevokeMsgs(c, { type: 'message', list: [m] }, true);
  return { unsure: r?.messageSendResult !== 'OK' };
};

exports.forward = async a => {
  const C = require('WAWebCollections'), Can = require('WAWebMsgActionCapability'), to = C.Chat.get(a.to), m = C.Chat.get(a.id).msgs.getModelsArray().find(m => m.id.id === a.key);
  if (!Can.canForwardMsg(m) || !Can.canForwardMsgToChat(m, to)) return { problem: "WhatsApp doesn't allow forwarding that message there" };
  if (to.contact?.isContactBlocked) return { problem: 'you have blocked that person, and forwarding would unblock them' };
  const mine = () => to.msgs.getModelsArray().filter(m => m.id.fromMe), said = m => m.filehash || m.body || m.caption || '', old = new Set(mine().map(m => m.id.id));
  if (mine().some(x => x.t > Date.now() / 1000 - 86400 && x.type === m.type && said(x) && said(x) === said(m))) return { problem: 'the same message went there in the last 24 hours' };
  await require('WAWebForwardMessageFlowLoadable').requireBundle();
  await require('WAWebForwardMessagesToChat').forwardMessagesToChats({ msgs: [m], chats: [to], includeCaption: true });
  for (let i = 0; i < 180; i++) { if (mine().some(x => !old.has(x.id.id) && x.type === m.type && x.ack >= 1)) return {}; await new Promise(r => setTimeout(r, 500)); }
  return { unsure: true };
};
