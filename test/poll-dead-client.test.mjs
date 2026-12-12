// One unreachable download client costs its timeout once per poll, not once per download
import { test, after } from 'node:test';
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
const { logBuffer } = await import('../src/util.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// the finished torrent, in its own folder
const job = path.join(dir, 'downloads', 'Torrent Book');
fs.mkdirSync(job, { recursive: true });
fs.writeFileSync(path.join(job, 'book.m4b'), 'audio');

Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
state.settings.qbit = { ...state.settings.qbit, enabled: true, url: 'http://qbit.test', username: 'u', password: 'p' };

let sabCalls = 0;
let qbitAskedAt = 0;
let sabMode = 'timeout';
const json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (url.hostname === 'sab.test') {
    sabCalls++;
    if (sabMode === 'bad_key') return json({ status: false, error: 'API Key Incorrect' });
    // the host is off and packets are dropped: AbortSignal.timeout(15000) fires (shortened here)
    await new Promise((r) => setTimeout(r, 40));
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  }
  if (url.hostname === 'qbit.test') {
    if (url.pathname.endsWith('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=abc; path=/' } });
    qbitAskedAt ||= sabCalls;
    return json([{ hash: 'h1', tags: url.searchParams.get('tag'), state: 'stalledUP', progress: 1, content_path: job, save_path: path.dirname(job) }]);
  }
  throw new TypeError('fetch failed');
};

const book = (i) => ({ asin: `B00000000${i}`, title: `Book ${i}`, authors: ['Ann Author'], narrators: [], series: [], genres: [], cover: '' });
for (let i = 1; i <= 6; i++) state.requests.push({ id: `s${i}`, asin: `B00000000${i}`, status: 'downloading', download: { client: 'sab', ref: `nzo_${i}` }, book: book(i) });
state.requests.push({ id: 'q1', asin: 'B000000009', status: 'downloading', download: { client: 'qbit', ref: 'spokarr-q1-abc' }, book: book(9) });
const { poll } = await import('../src/requests.mjs');

test('a SABnzbd that times out is asked once per poll; the finished torrent is imported', async () => {
  const logFrom = logBuffer.length;
  const t0 = Date.now();
  await poll();
  assert.equal(sabCalls, 1, 'SABnzbd asked once, not once per download');
  assert.equal(qbitAskedAt, 1, 'qBittorrent asked right after the one SABnzbd timeout');
  assert.ok(Date.now() - t0 < 1500);
  const q = state.requests.find((r) => r.id === 'q1');
  assert.equal(q.status, 'available', JSON.stringify(q.message));
  assert.ok(fs.existsSync(path.join(library, 'Ann Author', 'Book 9', 'book.m4b')));
  // the SABnzbd downloads are just not checked this round: no failure, no miss, no stall
  for (const r of state.requests.filter((x) => x.download.client === 'sab')) {
    assert.equal(r.status, 'downloading');
    assert.ok(!r.misses && !r.stalled && !r.message, JSON.stringify(r));
  }
  const lines = logBuffer.slice(logFrom).filter((l) => l.text.startsWith('Download status failed'));
  assert.equal(lines.length, 1, lines.map((l) => l.text).join('\n'));
  assert.match(lines[0].text, /SABnzbd/);

  // the next poll asks it again (once)
  await poll();
  assert.equal(sabCalls, 2);
});

test('a SABnzbd that answers with an error (bad API key) is still asked for every download', async () => {
  sabMode = 'bad_key';
  sabCalls = 0;
  await poll();
  assert.equal(sabCalls, 6);
  for (const r of state.requests.filter((x) => x.download.client === 'sab')) assert.equal(r.status, 'downloading');
});
