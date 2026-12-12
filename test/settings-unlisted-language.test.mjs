// A content language that is not in the menu survives a save of Settings → General (#163)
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

test('a stored language outside the menu is shown selected', async () => {
  stored = settings({ contentLanguage: 'dutch' });
  currentForm = form({});
  await pageSettings('general');
  assert.match(globalThis.__H.view.innerHTML, /<option value="dutch" selected>/);
});

test('the browser then sends it back, so saving another field keeps it', async () => {
  stored = settings({ contentLanguage: 'dutch' });
  currentForm = form({});
  await pageSettings('general');
  // what the browser submits when the stored value is one of the options: the selected option
  const menu = globalThis.__H.view.innerHTML.match(/<select name="contentLanguage">([\s\S]*?)<\/select>/)[1];
  const selected = (menu.match(/<option value="([^"]*)" selected>/) || [])[1] ?? '';
  await submit(form({ contentLanguage: val(selected), stallHours: val('12') }));
  assert.equal(stored.general.stallHours, 12);
  assert.equal(stored.general.contentLanguage, 'dutch');
});

test('languages in the menu are listed once', async () => {
  stored = settings({ contentLanguage: 'german' });
  currentForm = form({});
  await pageSettings('general');
  assert.equal((globalThis.__H.view.innerHTML.match(/<option value="german"/g) || []).length, 1);
});
