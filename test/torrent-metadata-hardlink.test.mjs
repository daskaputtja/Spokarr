// Importing a seeding torrent never changes the torrent's own files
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
// the torrent as qBittorrent has it, on the same disk as the library, so the import hardlinks
const torrent = path.join(tmp, 'downloads', 'Author - Book [M4B]');
fs.mkdirSync(torrent, { recursive: true });
fs.writeFileSync(path.join(torrent, 'Book.m4b'), 'AUDIO');
const ORIGINAL = '{"title":"metadata shipped in the torrent"}';
fs.writeFileSync(path.join(torrent, 'metadata.json'), ORIGINAL);

globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=x; path=/' } });
  if (u.includes('/torrents/info')) return Response.json([{ hash: 'h', tags: 'spokarr-r1', state: 'stalledUP', progress: 1, save_path: path.dirname(torrent), content_path: torrent }]);
  throw new Error('unexpected fetch ' + u);
};
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
Object.assign(state.settings.qbit, { enabled: true, url: 'http://qbit.test' });
state.requests.push({ id: 'r1', asin: 'B000000001', status: 'downloading', download: { client: 'qbit', ref: 'spokarr-r1' },
  book: { asin: 'B000000001', title: 'Book', authors: ['Author'], narrators: [], series: [], genres: [], cover: '' } });
const { poll } = await import('../src/requests.mjs');

test("the torrent's metadata.json stays as it was, the library gets Spokarr's", async () => {
  await poll();
  const req = state.requests[0];
  assert.equal(req.status, 'available');
  assert.equal(fs.readFileSync(path.join(torrent, 'metadata.json'), 'utf8'), ORIGINAL);
  assert.equal(JSON.parse(fs.readFileSync(path.join(req.path, 'metadata.json'), 'utf8')).asin, 'B000000001');
  // the audio itself is still shared, not copied
  assert.equal(fs.statSync(path.join(req.path, 'Book.m4b')).ino, fs.statSync(path.join(torrent, 'Book.m4b')).ino);
});
