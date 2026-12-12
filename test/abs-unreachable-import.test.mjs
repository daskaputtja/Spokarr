// An import stays a success when Audiobookshelf cannot be reached right after it
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
const library = path.join(dir, 'library');
fs.mkdirSync(library, { recursive: true });
process.env.DATA_DIR = path.join(dir, 'data');
process.env.LIBRARY_DIR = library;
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const job = path.join(dir, 'downloads', 'j1');
fs.mkdirSync(job, { recursive: true });
fs.writeFileSync(path.join(job, 'book.m4b'), 'audio');
// SABnzbd reports the job done; Audiobookshelf is down (restarting)
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (url.hostname === 'abs.test') throw new TypeError('fetch failed');
  const p = url.searchParams;
  const json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
  if (p.get('mode') === 'queue') return json({ queue: { slots: [] } });
  if (p.get('mode') === 'history') return json({ history: { slots: [{ status: 'Completed', storage: job }] } });
  return json({});
};
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1' });
state.requests.push({ id: 'r1', asin: 'B000000001', status: 'downloading', download: { client: 'sab', ref: 'j1' },
  book: { asin: 'B000000001', title: 'The Book', authors: ['Ann Author'], narrators: [], series: [], genres: [], cover: '' } });
const { poll, linking } = await import('../src/requests.mjs');

test('the book is available (not yet scanned), not failed', async () => {
  // linkInAbs waits 24 × 5 s for the item: let the clock run instead of waiting two minutes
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
  const req = state.requests[0];
  assert.equal(req.status, 'available', JSON.stringify(req.message));
  assert.equal(req.message?.code, 'not_scanned_yet');
  assert.ok(fs.existsSync(path.join(library, 'Ann Author', 'The Book', 'book.m4b')));
});
