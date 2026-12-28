// Makes "wa-inbox send.shortcut", the file both versions open for the person to add. Signing a shortcut needs a Mac that is
// signed in to iCloud, which a user's Mac may not be, so the signed file is kept here. Run it only to
// change the shortcut, or before Apple's certificate on it ends on 25 January 2028.
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ids = Object.fromEntries(['input', 'to', 'text', 'phone', 'send'].map(k => [k, randomUUID().toUpperCase()]));
const out = (k, name) => ({ OutputUUID: ids[k], Type: 'ActionOutput', OutputName: name });
const value = (k, name) => ({ Value: out(k, name), WFSerializationType: 'WFTextTokenAttachment' });
const words = (k, name) => ({ Value: { string: '\ufffc', attachmentsByRange: { '{0, 1}': out(k, name) } }, WFSerializationType: 'WFTextTokenString' });
const step = (action, k, p) => ({ WFWorkflowActionIdentifier: `is.workflow.actions.${action}`, WFWorkflowActionParameters: { ...p, UUID: ids[k] } });
const flow = {
  WFWorkflowClientVersion: '2700', WFWorkflowMinimumClientVersion: 900, WFWorkflowMinimumClientVersionString: '900',
  WFWorkflowIcon: { WFWorkflowIconStartColor: 4292093695, WFWorkflowIconGlyphNumber: 59511 }, WFWorkflowImportQuestions: [],
  WFWorkflowTypes: [], WFWorkflowHasShortcutInputVariables: true, WFWorkflowOutputContentItemClasses: [],
  WFWorkflowInputContentItemClasses: ['WFDictionaryContentItem', 'WFStringContentItem', 'WFGenericFileContentItem'],
  WFWorkflowActions: [
    step('detect.dictionary', 'input', { WFInput: { Value: { Type: 'ExtensionInput' }, WFSerializationType: 'WFTextTokenAttachment' } }),
    step('getvalueforkey', 'to', { WFDictionaryKey: 'to', WFInput: value('input', 'Dictionary') }),
    step('getvalueforkey', 'text', { WFDictionaryKey: 'text', WFInput: value('input', 'Dictionary') }),
    step('phonenumber', 'phone', { WFPhoneNumber: words('to', 'Dictionary Value') }), // the send step fails on a number given as plain text
    step('sendmessage', 'send', { WFSendMessageActionRecipients: value('phone', 'Phone Number'), WFSendMessageContent: words('text', 'Dictionary Value'),
      ShowWhenRun: false, IntentAppDefinition: { BundleIdentifier: 'net.whatsapp.WhatsApp', Name: 'WhatsApp', TeamIdentifier: '57T9237FN3' } })],
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shortcut-')), json = path.join(dir, 'flow.json'), raw = path.join(dir, 'raw.shortcut');
fs.writeFileSync(json, JSON.stringify(flow));
execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', raw, json]);
execFileSync('/usr/bin/shortcuts', ['sign', '--mode', 'anyone', '--input', raw, '--output', path.join(__dirname, 'wa-inbox send.shortcut')], { stdio: 'ignore' });
fs.rmSync(dir, { recursive: true });
