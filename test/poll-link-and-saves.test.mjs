// A poll neither waits for Audiobookshelf to link a finished book (#287) nor rewrites requests.json
// when nothing worth keeping changed (#288). The "available" notice still waits for the link attempt.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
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

const jobs = {};
const JOBS = ['j2', 'j3', 'j4', 'j5', 'j6'];
for (const j of JOBS) {
  jobs[j] = path.join(dir, 'downloads', j);
  fs.mkdirSync(jobs[j], { recursive: true });
  fs.writeFileSync(path.join(jobs[j], 'book.m4b'), 'audio');
}
let absItems = [];
const done = new Set();
const notices = [];
const absCalls = [];
// j1 keeps downloading at the same progress; the other jobs finish once they are in `done`
globalThis.fetch = async (u, o = {}) => {
  const url = new URL(String(u));
  const json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
  if (url.hostname === 'ntfy.test') { notices.push(JSON.parse(o.body)); return json({}); }
  if (url.hostname === 'abs.test') {
    if (url.pathname.endsWith('/items')) return json({ results: absItems });
    absCalls.push(`${o.method || 'GET'} ${url.pathname}`);
    return json({});
  }
  const p = url.searchParams;
  if (p.get('mode') === 'queue') {
    return json({ queue: { slots: [{ nzo_id: 'j1', percentage: '40', timeleft: '1:00:00', status: 'Downloading' },
      ...JOBS.filter((j) => !done.has(j)).map((j) => ({ nzo_id: j, percentage: '90', timeleft: '0:01:00', status: 'Downloading' }))] } });
  }
  if (p.get('mode') === 'history') {
    const j = p.get('nzo_ids');
    return json({ history: { slots: done.has(j) ? [{ nzo_id: j, status: 'Completed', storage: jobs[j] }] : [] } });
  }
  return json({});
};
state.settings.notifications = { ntfy: { enabled: true, server: 'http://ntfy.test', topic: 't', events: ['available'] } };
Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
Object.assign(state.settings.abs, { url: 'http://abs.test', apiKey: 'k', libraryId: 'lib1', libraryMount: '/audiobooks' });
const book = (t, manual = true) => ({ asin: `B00000000${t}`, title: `Book ${t}`, authors: ['Ann Author'], narrators: [], series: [], genres: [], cover: '', manual });
state.users.push({ id: 'u1', username: 'bob', role: 'user', permissions: {} });
state.settings.general.tagRequester = true;
state.requests.push(
  { id: 'r1', asin: book(1).asin, book: book(1), status: 'downloading', download: { client: 'sab', ref: 'j1' } },
  { id: 'r2', asin: book(2).asin, book: book(2), status: 'downloading', download: { client: 'sab', ref: 'j2' } },
  { id: 'r3', asin: book(3).asin, book: book(3), status: 'downloading', download: { client: 'sab', ref: 'j3' } },
);
const { poll, linking, savedProgressIds } = await import('../src/requests.mjs');

// every save of requests.json ends with the rename of its .tmp file
let writes = 0;
const rename = fsp.rename;
mock.method(fsp, 'rename', (a, b, ...rest) => {
  if (String(b).endsWith('requests.json')) writes++;
  return rename(a, b, ...rest);
});
const settle = () => new Promise((r) => setImmediate(r));
// lets the frozen clock run until the background link job is done
async function finishLinking() {
  let linked = false;
  const job = linking().then(() => { linked = true; });
  while (!linked) { await settle(); mock.timers.tick(5000); }
  await job;
  for (let i = 0; i < 5; i++) await settle(); // the notice is sent without waiting for it
}
const onDisk = () => JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'requests.json'), 'utf8'));

test('polls with unchanged answers from the client do not rewrite requests.json', async () => {
  await poll(); // the first look sets progress and ETA
  const first = writes;
  assert.ok(first <= 1, `first poll: ${first} writes`);
  for (let i = 0; i < 5; i++) await poll();
  assert.equal(writes, first, `5 polls with nothing new wrote requests.json ${writes - first} more times`);
  assert.equal(state.requests[0].progress, 40, 'progress is still served from memory');
});

test('a finished download does not hold up the poll while it waits for Audiobookshelf', async () => {
  done.add('j2');
  // linkInAbs sleeps 5 s between its looks at Audiobookshelf; with the clock frozen a poll that waits
  // for it never ends
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let done = false;
    const run = poll().then(() => { done = true; });
    for (const t0 = Date.now(); !done && Date.now() - t0 < 1000;) await new Promise((r) => setImmediate(r));
    assert.ok(done, 'poll() is still waiting for the Audiobookshelf link');
    await run;
    const req = state.requests[1];
    assert.equal(req.status, 'available');
    assert.equal(req.message?.code, 'not_scanned_yet');
    assert.ok(req.path && fs.existsSync(path.join(req.path, 'book.m4b')));
    assert.equal(onDisk()[1].status, 'available', 'the import is saved');
    await settle();
    assert.equal(notices.length, 0, 'no "available" notice before Audiobookshelf had a chance to scan the book');

    // Audiobookshelf lists the new folder: the background job links it and saves that
    absItems = [{ id: 'li2', path: '/audiobooks/Ann Author/Book 2', media: { metadata: { title: 'Book 2', authorName: 'Ann Author' } } }];
    await finishLinking();
  } finally {
    mock.timers.reset();
  }
  const req = state.requests[1];
  assert.equal(req.absId, 'li2');
  assert.equal(req.message, null);
  assert.equal(onDisk()[1].absId, 'li2', 'the link is saved');
  // its progress was compared on the poll where it finished; the next one forgets it
  assert.ok(savedProgressIds().includes('r2'));
  await poll();
  assert.ok(!savedProgressIds().includes('r2'), `still remembered: ${savedProgressIds()}`);
  assert.ok(savedProgressIds().includes('r1'), 'a running download keeps its entry');
  assert.equal(notices.length, 1, 'one notice once the book is linked');
  assert.match(notices[0].message + notices[0].title, /Book 2/);
});

test('a book Audiobookshelf never lists is still announced once, after the link gives up', async () => {
  notices.length = 0;
  done.add('j3');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await poll();
    await settle();
    assert.equal(notices.length, 0, 'no notice while the link is still pending');
    await finishLinking(); // 24 looks × 5 s without the item
  } finally {
    mock.timers.reset();
  }
  const req = state.requests[2];
  assert.equal(req.status, 'available');
  assert.equal(req.message?.code, 'not_scanned_yet');
  assert.equal(req.absId, undefined);
  assert.equal(notices.length, 1, 'one notice after the link attempt');
  assert.match(notices[0].message + notices[0].title, /Book 3/);
});

// requests 4 and 6 are Audible books (matched in Audiobookshelf) whose requester gets a tag
// earlier books were looked for again just now, so the link job has only the new import to do
const quietRetries = () => { for (const r of state.requests) if (r.status === 'available') r.linkRetryAt = Date.now(); };
const item = (id, dir) => ({ id, path: path.join('/audiobooks', path.relative(library, dir)), media: { metadata: { title: 'x', authorName: 'Ann Author' } } });

test('a copy downloaded again while the first link waits is linked to its new item, not the old one', async () => {
  notices.length = 0;
  absCalls.length = 0;
  absItems = [];
  quietRetries();
  state.requests.push({ id: 'r4', asin: book(4).asin, book: book(4, false), requestedBy: 'u1', status: 'downloading', download: { client: 'sab', ref: 'j4' } });
  const req = state.requests.at(-1);
  done.add('j4');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await poll(); // imported, its link waits for Audiobookshelf
    for (let i = 0; i < 5; i++) await settle(); // past the scan, in the 5 s wait for the item
    const first = req.path;
    // a manager picks another release; it is imported next to the first copy
    Object.assign(req, { status: 'downloading', download: { client: 'sab', ref: 'j5' } });
    done.add('j5');
    await poll();
    assert.equal(req.status, 'available');
    assert.notEqual(req.path, first, 'the new copy has its own folder');
    // Audiobookshelf comes back and lists both folders
    absItems = [item('li4old', first), item('li4new', req.path)];
    await finishLinking();
  } finally {
    mock.timers.reset();
  }
  assert.equal(req.absId, 'li4new');
  assert.equal(req.message, null);
  assert.ok(!absCalls.some((c) => c.includes('li4old')), absCalls.join('\n'));
  assert.ok(absCalls.some((c) => c.includes('li4new/match')), 'the new item is matched');
  assert.equal(notices.length, 1, 'one notice, for the copy now in the library');
});

test('a request deleted while its link waits is neither linked nor announced', async () => {
  notices.length = 0;
  absCalls.length = 0;
  absItems = [];
  quietRetries();
  state.requests.push({ id: 'r6', asin: book(6).asin, book: book(6, false), requestedBy: 'u1', status: 'downloading', download: { client: 'sab', ref: 'j6' } });
  const req = state.requests.at(-1);
  done.add('j6');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await poll();
    assert.equal(req.status, 'available');
    // the requester deletes it (DELETE /api/requests/:id), then Audiobookshelf lists the folder
    state.requests = state.requests.filter((r) => r.id !== 'r6');
    absItems = [item('li6', req.path)];
    await finishLinking();
  } finally {
    mock.timers.reset();
  }
  assert.equal(req.absId, undefined);
  assert.deepEqual(absCalls.filter((c) => c.includes('li6')), [], 'no match, chapters or tag on Audiobookshelf');
  assert.equal(notices.length, 0, 'no "available" notice for a deleted request');
});
