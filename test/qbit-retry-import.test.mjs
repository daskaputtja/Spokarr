// Retry after a failed import takes the finished torrent that is still in qBittorrent, instead of adding
// the release again: qBittorrent drops the duplicate and its new tag never shows up (#239)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LIBRARY_DIR = path.join(tmp, 'library');
fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const torrent = path.join(tmp, 'downloads', 'Author - Book [M4B]');
fs.mkdirSync(torrent, { recursive: true });
fs.writeFileSync(path.join(torrent, 'Book.m4b'), 'AUDIO');

const OLD = 'spokarr-r1-aaaaaa';
const added = [];
const found = [{ title: 'Author - Book (Unabridged) M4B', guid: 'g1', downloadUrl: 'http://px.test/dl/g1', size: 300000000, protocol: 'torrent', seeders: 5, indexer: 'Tracker', indexerId: 1, categories: [{ id: 3030 }] }];
globalThis.fetch = async (url, o = {}) => {
  const u = String(url);
  if (u.startsWith('http://px.test/api/v1/search')) return Response.json(found);
  if (u.includes('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=x; path=/' } });
  // like qBittorrent 5: the duplicate is accepted, then dropped – only the first torrent is ever listed
  if (u.includes('/torrents/add')) { added.push(o.body.get('tags')); return new Response('Ok.'); }
  if (u.includes('/torrents/info')) return Response.json([{ hash: 'h', tags: OLD, state: 'stalledUP', progress: 1, save_path: path.dirname(torrent), content_path: torrent }]);
  if (u.includes('/torrents/delete')) return new Response('');
  throw new Error('unexpected fetch ' + u);
};
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
Object.assign(state.settings.qbit, { enabled: true, url: 'http://qbit.test' });
Object.assign(state.settings.prowlarr, { enabled: true, url: 'http://px.test', apiKey: 'k' });
state.settings.abs.url = '';
state.users.push({ id: 'adm', username: 'admin', role: 'admin', permissions: {} });
const req = { id: 'r1', asin: 'B000000001', status: 'failed', requestedBy: 'adm', decidedBy: 'adm', createdAt: new Date().toISOString(),
  message: { code: 'import_failed', params: { error: 'EACCES: permission denied' } },
  download: { client: 'qbit', ref: OLD }, release: { title: 'Author - Book (Unabridged) M4B', guid: 'g1', indexer: 'Tracker (Prowlarr)', protocol: 'torrent' },
  book: { asin: 'B000000001', title: 'Book', authors: ['Author'], narrators: [], series: [], genres: [], cover: '', language: 'english', minutes: 600 } };
state.requests.push(req);
const { approveRequest, poll } = await import('../src/requests.mjs');

test('Retry after a failed import imports the torrent qBittorrent still has', async () => {
  await approveRequest(state.users[0], 'r1');
  assert.deepEqual(added, [], 'the release is not added to qBittorrent again');
  assert.equal(req.status, 'downloading');
  assert.equal(req.download.ref, OLD, 'still following the torrent that is there');
  await poll();
  assert.equal(req.status, 'available', JSON.stringify(req.message));
  assert.ok(fs.existsSync(path.join(req.path, 'Book.m4b')));
});
