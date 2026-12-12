// A downloaded-again book is linked to its new Audiobookshelf item, not the old one (#209)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-absid-'));
process.env.DATA_DIR = dir;
process.env.LIBRARY_DIR = path.join(dir, 'lib');
process.env.SAB_URL = 'http://sab.test';
process.env.SAB_API_KEY = 'k';
process.env.NEWZNAB_URL = 'http://ix.test';
process.env.NEWZNAB_API_KEY = 'k';
process.env.ABS_URL = 'http://abs.test';
process.env.ABS_API_KEY = 'k';
process.env.ABS_LIBRARY_ID = 'lib1';
// linking right after the import waits up to 24 × 5 s for the scan
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, ms === 5000 ? 0 : ms, ...a);
const job = path.join(dir, 'downloads', 'Some Author - Gone Book');
fs.mkdirSync(job, { recursive: true });
fs.writeFileSync(path.join(job, 'book.m4b'), 'x');
const xml = `<rss><channel><item><title>Some Author - Gone Book (Unabridged) M4B</title><guid>g1</guid>
<enclosure url="http://ix.test/get/g1" length="300000000" type="application/x-nzb"/></item></channel></rss>`;
let absItems = [];
const absCalls = [];
globalThis.fetch = async (u, o = {}) => {
  u = new URL(String(u));
  if (u.host === 'ix.test') return new Response(xml);
  if (u.host === 'sab.test') {
    const m = u.searchParams.get('mode');
    if (m === 'addurl') return Response.json({ status: true, nzo_ids: ['nzo_1'] });
    if (m === 'queue') return Response.json({ queue: { slots: [] } });
    if (m === 'history') return Response.json({ history: { slots: [{ nzo_id: 'nzo_1', status: 'Completed', storage: job }] } });
  }
  if (u.host === 'abs.test') {
    if (u.pathname === '/api/libraries/lib1/items') return Response.json({ results: absItems });
    absCalls.push(`${o.method || 'GET'} ${u.pathname}`);
    if (u.pathname === '/api/items/li_new') return Response.json({ media: { tags: [], audioFiles: [] } });
    return Response.json({});
  }
  throw new Error('blocked ' + u);
};
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
const { requestWithRelease, poll, linking } = await import('../src/requests.mjs');
const admin = { id: 'u1', username: 'admin', role: 'admin', permissions: {} };
state.users.push(admin);
const book = { asin: 'B000000001', title: 'Gone Book', subtitle: '', authors: ['Some Author'], narrators: [], series: [], minutes: 0, language: 'english', release: '2010-01-01', abridged: false, genres: [] };

test('a re-download is linked once Audiobookshelf has scanned it', async () => {
  state.requests.push({ id: 'r1', asin: book.asin, book, status: 'available', absId: 'li_old', requestedBy: 'u1', decidedBy: 'u1', updatedAt: '2025-01-01T00:00:00Z' });
  const req = state.requests[0];
  await requestWithRelease(admin, book.asin, 'g1'); // a manager picks a release to replace a bad copy
  assert.equal(req.status, 'downloading');
  await poll(); await linking(); // imported; Audiobookshelf has not scanned the new folder yet
  assert.equal(req.message?.code, 'not_scanned_yet');
  assert.notEqual(req.absId, 'li_old', 'still points at the old item');
  absItems = [{ id: 'li_new', path: req.path, media: { metadata: { title: 'Gone Book', authorName: 'Some Author', asin: '' } } }];
  await poll(); await linking(); // the next look at Audiobookshelf finds it
  assert.equal(req.absId, 'li_new');
  assert.ok(absCalls.some((c) => c.includes('li_new')), 'the new item was matched and tagged');
});
