// Across filesystems, a single-file SABnzbd job leaves no empty job folder behind (#159)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-exdev-'));
process.env.LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-lib-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-dl-'));
const { state, loadState } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
const { poll } = await import('../src/requests.mjs');

// downloads and library on two filesystems: every rename between them fails with EXDEV
const rename = fsp.rename;
fsp.rename = async (from, to) => {
  if (String(from).startsWith(downloads) && !String(to).startsWith(downloads)) throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
  return rename(from, to);
};

let storage = '';
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (url.hostname !== 'sab.test') throw new Error('network blocked: ' + u);
  if (url.searchParams.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
  return Response.json({ history: { slots: [{ nzo_id: 'SABnzbd_nzo_1', status: 'Completed', storage }] } });
};
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k', category: 'spokarr' });
state.settings.abs.url = '';

test('the emptied job folder is removed after the copy', async () => {
  const job = path.join(downloads, 'complete', 'spokarr', 'Ann Author - A Book');
  fs.mkdirSync(job, { recursive: true });
  storage = path.join(job, 'book.m4b');
  fs.writeFileSync(storage, 'audio');
  state.requests.push({ id: 'r1', asin: 'B000000001', status: 'downloading', download: { client: 'sab', ref: 'SABnzbd_nzo_1' },
    book: { asin: 'B000000001', title: 'A Book', subtitle: '', authors: ['Ann Author'], narrators: [], series: [], genres: [] }, requestedBy: 'u0', createdAt: new Date().toISOString() });
  await poll();
  const r = state.requests.find((x) => x.id === 'r1');
  assert.equal(r.status, 'available', JSON.stringify(r.message));
  assert.ok(fs.existsSync(path.join(r.path, 'book.m4b')));
  assert.equal(fs.existsSync(storage), false);
  assert.equal(fs.existsSync(job), false, 'job folder removed');
  assert.ok(fs.existsSync(path.join(downloads, 'complete', 'spokarr')), 'category folder kept');
});
