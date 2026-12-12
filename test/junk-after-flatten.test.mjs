// Junk files (.par2, .sfv, .nfo …) stay out of the library when the release is wrapped in a folder
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spokarr-test-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.LIBRARY_DIR = path.join(dir, 'library');
fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
const { loadState, state } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// a usenet job whose content sits in one extra folder, with its repair files
const job = path.join(dir, 'downloads', 'Author - Book');
const inner = path.join(job, '[M4B] Author - Book');
fs.mkdirSync(inner, { recursive: true });
for (const f of ['book.m4b', 'book.vol00+01.par2', 'release.nfo', 'book.sfv']) fs.writeFileSync(path.join(inner, f), 'x');
fs.writeFileSync(path.join(job, 'top.nzb'), 'x');

Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
state.settings.abs.url = ''; // Audiobookshelf off: only the import matters
globalThis.fetch = async (u) => {
  const p = new URL(String(u)).searchParams;
  if (p.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
  if (p.get('mode') === 'history') return Response.json({ history: { slots: [{ status: 'Completed', storage: job }] } });
  return Response.json({});
};
const book = { asin: 'B000000001', title: 'Book', authors: ['Jane Author'], narrators: [], series: [], genres: [], release: '2020-01-01' };
state.requests.push({ id: 'r1', asin: book.asin, book, status: 'downloading', requestedBy: 'u', download: { client: 'sab', ref: 'n1' } });
const { poll } = await import('../src/requests.mjs');

test('only the book (and Spokarr\'s metadata) lands in the library', async () => {
  await poll();
  assert.equal(state.requests[0].status, 'available', JSON.stringify(state.requests[0].message));
  const files = fs.readdirSync(path.join(process.env.LIBRARY_DIR, 'Jane Author', 'Book')).sort();
  assert.deepEqual(files, ['book.m4b', 'metadata.json']);
});
