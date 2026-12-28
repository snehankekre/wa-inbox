// Makes "wa-inbox message.shortcut", the file both versions open for the person to add. Signing a shortcut needs a Mac that
// is signed in to iCloud, which a user's Mac may not be, so the signed file is kept here. Run it only to change the
// shortcut, or before Apple's certificate on it ends on 25 January 2028.
//
// Input {"to": "+<digits>" or "<id>@g.us", "text": "..."} -> Send Message with WhatsApp as the app. A person has to be
// given as a phone number, and a group as the plain text of its id.
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAME = 'wa-inbox message';
const ids = {};
const id = k => (ids[k] ??= randomUUID().toUpperCase());
const out = (k, name) => ({ OutputUUID: id(k), Type: 'ActionOutput', OutputName: name });
const value = (k, name) => ({ Value: out(k, name), WFSerializationType: 'WFTextTokenAttachment' });
const words = (k, name) => ({ Value: { string: '\ufffc', attachmentsByRange: { '{0, 1}': out(k, name) } }, WFSerializationType: 'WFTextTokenString' });
const step = (action, k, p) => ({ WFWorkflowActionIdentifier: `is.workflow.actions.${action}`, WFWorkflowActionParameters: { ...p, UUID: id(k) } });
const send = (k, to) => step('sendmessage', k, { WFSendMessageActionRecipients: to, WFSendMessageContent: words('text', 'Text'), ShowWhenRun: false,
  IntentAppDefinition: { BundleIdentifier: 'net.whatsapp.WhatsApp', Name: 'WhatsApp', TeamIdentifier: '57T9237FN3' } });
const branch = (k, mode, p = {}) => step('conditional', k, { GroupingIdentifier: id('if'), WFControlFlowMode: mode, ...p });

const flow = {
  WFWorkflowClientVersion: '2700', WFWorkflowMinimumClientVersion: 900, WFWorkflowMinimumClientVersionString: '900',
  WFWorkflowIcon: { WFWorkflowIconStartColor: 4292093695, WFWorkflowIconGlyphNumber: 59511 }, WFWorkflowImportQuestions: [],
  WFWorkflowTypes: [], WFWorkflowHasShortcutInputVariables: true, WFWorkflowOutputContentItemClasses: [],
  WFWorkflowInputContentItemClasses: ['WFDictionaryContentItem', 'WFStringContentItem', 'WFGenericFileContentItem'],
  WFWorkflowActions: [
    step('detect.dictionary', 'input', { WFInput: { Value: { Type: 'ExtensionInput' }, WFSerializationType: 'WFTextTokenAttachment' } }),
    step('getvalueforkey', 'toValue', { WFDictionaryKey: 'to', WFInput: value('input', 'Dictionary') }),
    step('gettext', 'to', { WFTextActionText: words('toValue', 'Dictionary Value') }),
    step('getvalueforkey', 'textValue', { WFDictionaryKey: 'text', WFInput: value('input', 'Dictionary') }),
    step('gettext', 'text', { WFTextActionText: words('textValue', 'Dictionary Value') }),
    branch('ifGroup', 0, { WFCondition: 99, WFConditionalActionString: '@g.us', WFInput: { Type: 'Variable', Variable: value('to', 'Text') } }), // 99: contains
    send('sendGroup', value('to', 'Text')),
    branch('ifPerson', 1),
    step('phonenumber', 'phone', { WFPhoneNumber: words('to', 'Text') }),
    send('sendPerson', value('phone', 'Phone Number')),
    branch('ifEnd', 2),
  ],
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-')), json = path.join(dir, 'flow.json'), raw = path.join(dir, 'raw.shortcut');
fs.writeFileSync(json, JSON.stringify(flow));
execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', raw, json]);
execFileSync('/usr/bin/shortcuts', ['sign', '--mode', 'anyone', '--input', raw, '--output', path.join(__dirname, `${NAME}.shortcut`)], { stdio: 'ignore' });
fs.chmodSync(path.join(__dirname, `${NAME}.shortcut`), 0o644);
fs.rmSync(dir, { recursive: true });
