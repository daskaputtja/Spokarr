// Imports with long non-Latin titles: folder names stay within the 255-byte limit of file systems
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
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { fitBytes } = await import('../src/util.mjs');

// A finished SABnzbd job per request (ABS is not configured, so linking is skipped)
const jobs = {};
globalThis.fetch = async (u) => {
  const p = new URL(u).searchParams;
  const json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
  if (p.get('mode') === 'queue') return json({ queue: { slots: [] } });
  if (p.get('mode') === 'history') return json({ history: { slots: [{ status: 'Completed', storage: jobs[p.get('nzo_ids')] }] } });
  return json({});
};
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
state.settings.abs.url = '';
const { poll } = await import('../src/requests.mjs');

async function importAs(id, author, title) {
  const job = path.join(dir, 'downloads', id);
  fs.mkdirSync(job, { recursive: true });
  fs.writeFileSync(path.join(job, 'book.m4b'), 'audio');
  jobs[id] = job;
  state.requests.push({ id, asin: `M${id}`, status: 'downloading', download: { client: 'sab', ref: id },
    book: { manual: true, title, authors: [author], narrators: [], series: [], genres: [], cover: '' } });
  await poll();
  return state.requests.find((r) => r.id === id);
}

const jp = 'とある魔術の禁書目録 外伝 とある科学の超電磁砲 第一部 学園都市の夏休みに起きた不思議な事件とその後の物語 完全版 オーディオブック 朗読 特別編集 長編 全二十巻 合本 版 上巻 下巻 合わせて';

test('a long Japanese title is imported, twice', async () => {
  assert.ok(Buffer.byteLength(jp) > 255);
  for (const id of ['j1', 'j2']) {
    const req = await importAs(id, '鎌池和馬', jp);
    assert.equal(req.status, 'available', JSON.stringify(req.message));
    const name = path.basename(req.path);
    assert.ok(Buffer.byteLength(name) <= 255, `${Buffer.byteLength(name)} bytes`);
    assert.ok(jp.startsWith(name.replace(/ \(\d+\)$/, '')), 'the start of the title');
  }
});

test('names are cut at a character, never inside one', () => {
  assert.equal(fitBytes('Stephen King', 240), 'Stephen King');
  assert.equal(Buffer.byteLength(fitBytes('日'.repeat(100), 240)), 240);
  assert.equal(fitBytes('😀'.repeat(70), 240), '😀'.repeat(60));
  assert.equal(fitBytes('ab cd', 3), 'ab');
});
