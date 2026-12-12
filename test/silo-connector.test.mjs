// Silo serves the Audiobookshelf API and says so in the sign-in payload ("Source": "silo"). With Silo:
// the scan after an import covers just the new folder (when Silo's own address is set), and chapters
// come from Audnexus directly, in the region the book was verified in, because Silo's chapter search
// never finds anything. A real Audiobookshelf keeps the existing behaviour.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = dir;
const { loadState, state } = await import('../src/store.mjs');
await loadState();
after(() => fs.rmSync(dir, { recursive: true, force: true }));

let source = 'silo';
let v2ScanStatus = 202;
const calls = [];
const audnexus = { runtimeLengthMs: 3600000, chapters: [{ title: 'One', startOffsetMs: 0 }, { title: 'Two', startOffsetMs: 1800000 }] };
const item = {
  id: 'li1',
  media: {
    audioFiles: [{ index: 1, duration: 1800, metaTags: {} }, { index: 2, duration: 1800, metaTags: {} }],
    chapters: [{ title: 'Track 01.mp3' }, { title: 'Track 02.mp3' }],
  },
};
globalThis.fetch = async (u, o = {}) => {
  const url = new URL(String(u));
  calls.push({ host: url.host, method: o.method || 'GET', path: url.pathname, query: url.search, body: o.body ? JSON.parse(o.body) : null });
  if (url.pathname === '/api/authorize') return Response.json({ user: {}, Source: source });
  if (url.pathname === '/api/v2/scan') return new Response(JSON.stringify({ mode: 'subtree' }), { status: v2ScanStatus });
  if (url.pathname.endsWith('/scan')) return Response.json({});
  if (url.host === 'api.audnex.us') return Response.json(audnexus);
  if (url.pathname === '/api/search/chapters') return Response.json({ error: 'Chapters not found' });
  if (url.pathname === '/api/items/li1') return Response.json(item);
  if (url.pathname === '/api/items/li1/chapters') return Response.json({ success: true });
  return Response.json({});
};
const { absScan, absImproveChapters, absServerKind } = await import('../src/abs.mjs');
const { uncache } = await import('../src/util.mjs');

beforeEach(() => {
  calls.length = 0;
  uncache('abs:');
  Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1', siloUrl: 'http://silo.test' });
  source = 'silo';
  v2ScanStatus = 202;
});

test('Silo is told apart from Audiobookshelf by the sign-in payload', async () => {
  assert.equal(await absServerKind(), 'silo');
  uncache('abs:');
  source = 'docker';
  assert.equal(await absServerKind(), 'abs');
});

test('with Silo and its address set, only the imported folder is scanned', async () => {
  assert.equal(await absScan('/audiobooks/Andy Weir/Project Hail Mary'), true);
  const scans = calls.filter((c) => c.path.endsWith('/scan'));
  assert.deepEqual(scans, [{ host: 'silo.test', method: 'POST', path: '/api/v2/scan', query: '', body: { path: '/audiobooks/Andy Weir/Project Hail Mary' } }]);
});

test('a failed folder scan falls back to a library scan', async () => {
  v2ScanStatus = 500;
  assert.equal(await absScan('/audiobooks/A/B'), true);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/scan')).map((c) => `${c.host}${c.path}`),
    ['silo.test/api/v2/scan', 'abs.test/api/libraries/lib1/scan']);
});

test('without Silo\'s address, the library is scanned as before', async () => {
  state.settings.abs.siloUrl = '';
  assert.equal(await absScan('/audiobooks/A/B'), true);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/scan')).map((c) => c.path), ['/api/libraries/lib1/scan']);
});

test('a real Audiobookshelf gets a library scan even with a Silo address left in the settings', async () => {
  source = 'docker';
  assert.equal(await absScan('/audiobooks/A/B'), true);
  assert.deepEqual(calls.filter((c) => c.path.endsWith('/scan')).map((c) => c.path), ['/api/libraries/lib1/scan']);
});

test('with Silo, Audible chapters come from Audnexus in the given region', async () => {
  assert.equal(await absImproveChapters('li1', 'B0TESTUK01', 'uk'), 'audible:2');
  const nx = calls.find((c) => c.host === 'api.audnex.us');
  assert.equal(nx.path, '/books/B0TESTUK01/chapters');
  assert.equal(nx.query, '?region=uk');
  assert.ok(!calls.some((c) => c.path === '/api/search/chapters'));
  const posted = calls.find((c) => c.path === '/api/items/li1/chapters');
  assert.deepEqual(posted.body.chapters.map((c) => [c.title, c.start, c.end]), [['One', 0, 1800], ['Two', 1800, 3600]]);
});

test('with Audiobookshelf, chapters still come through its own search', async () => {
  source = 'docker';
  assert.equal(await absImproveChapters('li1', 'B0TESTUK01', 'uk'), 'kept');
  assert.ok(calls.some((c) => c.path === '/api/search/chapters' && c.query.includes('region=uk')));
  assert.ok(!calls.some((c) => c.host === 'api.audnex.us'));
});

test('the 1% runtime guard still applies to Audnexus chapters', async () => {
  audnexus.runtimeLengthMs = 3600000 * 1.03;
  try {
    assert.equal(await absImproveChapters('li1', 'B0TESTUK01', 'uk'), 'kept');
    assert.ok(!calls.some((c) => c.path === '/api/items/li1/chapters'));
  } finally { audnexus.runtimeLengthMs = 3600000; }
});
