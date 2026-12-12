// metadata.json keeps brackets that belong to the title; only the edition note goes (#179)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-title-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.LIBRARY_DIR = path.join(tmp, 'library');
fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
const dl = path.join(tmp, 'downloads');
const ids = ['r1', 'r2', 'r3'];
for (const id of ids) { fs.mkdirSync(path.join(dl, id), { recursive: true }); fs.writeFileSync(path.join(dl, id, 'book.m4b'), 'AUDIO'); }
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=x; path=/' } });
  if (u.includes('/torrents/info')) {
    const tag = new URL(u).searchParams.get('tag') || '';
    const id = ids.find((x) => tag.endsWith(x));
    return Response.json([{ hash: 'h' + id, tags: tag, state: 'stalledUP', progress: 1, save_path: dl, content_path: path.join(dl, id) }]);
  }
  throw new Error('network blocked: ' + u);
};
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
Object.assign(state.settings.qbit, { enabled: true, url: 'http://qbit.test' });
state.settings.abs.url = '';
const request = (id, title, author) => ({ id, asin: `M${id.toUpperCase()}00000000`.slice(0, 10), status: 'downloading', requestedBy: 'u0', download: { client: 'qbit', ref: 'spokarr-' + id },
  book: { asin: `M${id}`, manual: true, title, authors: [author], narrators: [], series: [], genres: [], cover: '' } });
const { poll } = await import('../src/requests.mjs');

test('the imported metadata.json title keeps the real title', async () => {
  state.requests.push(request('r1', 'The (Honest) Truth About Dishonesty', 'Dan Ariely'));
  state.requests.push(request('r2', '[Un]Natural Selection', 'Some Author'));
  state.requests.push(request('r3', 'The Lord of the Rings [Dramatised Adaptation]', 'J. R. R. Tolkien'));
  await poll();
  const title = (id) => JSON.parse(fs.readFileSync(path.join(state.requests.find((r) => r.id === id).path, 'metadata.json'), 'utf8')).title;
  assert.equal(title('r1'), 'The (Honest) Truth About Dishonesty');
  assert.equal(title('r2'), '[Un]Natural Selection');
  assert.equal(title('r3'), 'The Lord of the Rings', 'an edition note still goes');
});
