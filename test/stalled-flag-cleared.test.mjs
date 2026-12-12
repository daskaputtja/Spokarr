// A stalled download that then finishes or fails is no longer marked stalled (#161)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-stf-'));
process.env.LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-lib-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-dl-'));
const { state, loadState } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
const { poll, publicRequest } = await import('../src/requests.mjs');

let slot = null;
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (url.hostname !== 'sab.test') throw new Error('network blocked: ' + u);
  if (url.searchParams.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
  return Response.json({ history: { slots: [slot] } });
};
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k', category: 'spokarr' });
state.settings.abs.url = '';

function stalledRequest(id) {
  const asin = `B00000000${id}`;
  const r = { id: `r${id}`, asin, requestedBy: 'u0', createdAt: '2026-11-01T00:00:00Z',
    book: { asin, title: `Book ${id}`, subtitle: '', authors: ['Ann Author'], narrators: [], series: [], genres: [] },
    status: 'downloading', progress: 99.9, lastProgress: 99.9, progressAt: Date.now() - 7 * 3600e3, stalled: true,
    message: { code: 'stalled', params: { hours: 6 } }, download: { client: 'sab', ref: `SABnzbd_nzo_${id}` } };
  state.requests = [r];
  return r;
}

test('a stalled download that finishes is available and not stalled', async () => {
  const r = stalledRequest(1);
  const job = path.join(downloads, 'Book 1');
  fs.mkdirSync(job, { recursive: true });
  fs.writeFileSync(path.join(job, 'book.m4b'), 'audio');
  slot = { nzo_id: 'SABnzbd_nzo_1', status: 'Completed', storage: job };
  await poll();
  assert.equal(r.status, 'available', JSON.stringify(r.message));
  assert.equal(r.stalled, false);
  assert.ok(!publicRequest(r).stalled);
});

test('a stalled download that fails shows as failed, not stalled', async () => {
  const r = stalledRequest(2);
  slot = { nzo_id: 'SABnzbd_nzo_2', status: 'Failed', fail_message: 'Out of retention', storage: '' };
  await poll();
  assert.equal(r.status, 'failed');
  assert.equal(r.stalled, false);
});

test('a request saved earlier as available with the flag left on is not shown as stalled', () => {
  const r = stalledRequest(3);
  Object.assign(r, { status: 'available', message: null });
  assert.equal(publicRequest(r).stalled, false);
});
