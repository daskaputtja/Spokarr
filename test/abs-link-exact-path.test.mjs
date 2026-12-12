// Spokarr's own import is linked to its own folder in Audiobookshelf, never to another edition
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LIBRARY_DIR = path.join(tmp, 'library');
fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const job = path.join(tmp, 'downloads', 'job');
fs.mkdirSync(job, { recursive: true });
fs.writeFileSync(path.join(job, 'a.m4b'), 'x');

const OLD = { id: 'old-german-item', path: '/audiobooks-de/Frank Herbert/Dune', media: { metadata: { title: 'Dune', authorName: 'Frank Herbert' } } };
const NEW = { id: 'new-item', path: '/audiobooks/Frank Herbert/Dune', media: { metadata: { title: 'Dune', authorName: 'Frank Herbert' } } };
let listings = 0;
const writes = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.hostname === 'sab.test') {
    if (u.searchParams.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
    return Response.json({ history: { slots: [{ nzo_id: 'n1', status: 'Completed', storage: job }] } });
  }
  if (opts.method && opts.method !== 'GET') writes.push(`${opts.method} ${u.pathname}`);
  // ABS has not scanned the new folder at first; an older edition lives in another library folder
  if (u.pathname.endsWith('/items')) return Response.json({ results: ++listings < 3 ? [OLD] : [OLD, NEW] });
  if (u.pathname.startsWith('/api/items/')) return Response.json({ media: { tags: [], audioFiles: [] } });
  return Response.json({});
};
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1', libraryMount: '/audiobooks' });
state.users.push({ id: 'u1', username: 'bob', role: 'user', permissions: {} });
const book = { asin: 'B00B7NPRY8', title: 'Dune', authors: ['Frank Herbert'], narrators: [], series: [], genres: [], cover: '', language: 'english' };
state.requests.push({ id: 'r1', asin: book.asin, requestedBy: 'u1', status: 'downloading', download: { client: 'sab', ref: 'n1' }, book });
const { poll, linking } = await import('../src/requests.mjs');

async function runPoll() {
  // linkInAbs waits 5 s between looks: let the clock run instead; linking runs after the poll (#287)
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let done = false;
    const run = poll().then(linking).finally(() => { done = true; });
    while (!done) {
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(5000);
    }
    await run;
  } finally {
    mock.timers.reset();
  }
}

test('an import waits for its own folder instead of taking another edition', async () => {
  await runPoll();
  const req = state.requests[0];
  assert.equal(req.status, 'available');
  assert.equal(req.absId, 'new-item');
  assert.ok(!writes.some((w) => w.includes('old-german-item')), writes.join('\n'));
});

test('a book Chaptarr imported is still found by Author/Title', async () => {
  writes.length = 0;
  state.requests.push({ id: 'r2', asin: 'B000000002', requestedBy: 'u1', status: 'available', message: { code: 'not_scanned_yet' },
    updatedAt: new Date().toISOString(), path: '/chaptarr/books/Frank Herbert/Dune', download: { client: 'chaptarr', ref: '7' }, book: { ...book, asin: 'B000000002' } });
  await runPoll();
  assert.ok(state.requests[1].absId, 'linked');
});
