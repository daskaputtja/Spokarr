// Invite links use a Spokarr address saved in Settings → General without a reload (#165)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The real settings page in a sandbox, with lib/i18n stubbed and a minimal DOM
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-settings-'));
fs.mkdirSync(path.join(sb, 'pages'));
fs.writeFileSync(path.join(sb, 'package.json'), '{"type":"module"}');
fs.copyFileSync(path.join(root, 'public/pages/settings.js'), path.join(sb, 'pages/settings.js'));
fs.copyFileSync(path.join(root, 'public/session.js'), path.join(sb, 'session.js'));
fs.writeFileSync(path.join(sb, 'i18n.js'), 'export const t = (k) => k;');
fs.writeFileSync(path.join(sb, 'lib.js'), `
  const H = globalThis.__H;
  export const esc = (s) => String(s ?? ''), icon = new Proxy({}, { get: () => '' }), languageName = (l) => l;
  export const errText = (e) => e.message, toast = () => {}, copyText = async () => true, busy = async (b, f) => f();
  export const view = () => H.view;
  export const api = async (p) => H.api('GET', p);
  export const put = async (p, b) => H.api('PUT', p, b);
  export const post = async (p, b) => H.api('POST', p, b);`);

const el = (props = {}) => ({ listeners: {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }, querySelector: () => el(), querySelectorAll: () => [], ...props });
const val = (v) => ({ value: v });
const chk = (c) => ({ checked: c });
const form = (fields) => el({
  region: val('de'), contentLanguage: val(''), tagRequester: chk(true), appUrl: val(''), stallHours: val('6'), retryHours: val('12'),
  updateCheck: chk(true), requireAuthor: chk(false), verifyImports: chk(true), verifyNarrator: chk(false), verifyTolerance: val('1'), discoverGenres: val(''), hiddenGenres: val(''), genreSort: val('popular'), rowItems: val('20'),
  request: chk(true), autoApprove: chk(false), manageRequests: chk(false), ...fields,
});
let stored;
let currentForm;
globalThis.__H = {
  view: el({ innerHTML: '' }),
  api: async (m, p, b) => {
    if (p === '/api/settings' && m === 'PUT') { Object.assign(stored.general, b.general); return structuredClone(stored); }
    if (p === '/api/settings') return structuredClone(stored);
    return [];
  },
};
globalThis.document = { getElementById: (id) => (id === 'f' ? currentForm : null), querySelector: () => null };
globalThis.location = { origin: 'http://192.168.1.20:5057', hash: '#/settings/general' };
const { session } = await import(pathToFileURL(path.join(sb, 'session.js')).href);
const { pageSettings } = await import(pathToFileURL(path.join(sb, 'pages/settings.js')).href);
const settings = (general) => ({ general: { region: 'de', appUrl: '', defaultPermissions: { request: true }, ...general }, regions: ['us', 'de'], effectiveLanguage: general.contentLanguage || 'german', events: [] });
async function submit(f) {
  currentForm = f;
  await pageSettings('general');
  for (const h of f.listeners.submit) h({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
}

test('saving the Spokarr address updates the address invite links are built from', async () => {
  stored = settings({ contentLanguage: '' });
  session.config = { appUrl: '' }; // what /api/config said when the page was loaded
  await submit(form({ appUrl: val('https://spokarr.example.com') }));
  assert.equal(stored.general.appUrl, 'https://spokarr.example.com');
  assert.equal(session.config.appUrl, 'https://spokarr.example.com');
});

test('clearing the address clears it in the browser too', async () => {
  stored = settings({ contentLanguage: '', appUrl: 'https://spokarr.example.com' });
  session.config = { appUrl: 'https://spokarr.example.com' };
  await submit(form({ appUrl: val('') }));
  assert.equal(session.config.appUrl, '');
});
