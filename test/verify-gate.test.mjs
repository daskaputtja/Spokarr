// The verification gate: a finished download only goes into the library once it has shown that it is the
// requested recording (region + ASIN, the same book, the narrator, the running time within tolerance).
// Cases from the metadata probe run of 12 Dec 2026.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-verify-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.LIBRARY_DIR = path.join(dir, 'library');
fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
const { loadState, state } = await import('../src/store.mjs');
await loadState();
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { verifyDownload, narratorEvidence } = await import('../src/verify.mjs');
const { probeAudio, measureDownload } = await import('../src/audiometa.mjs');

// ---------- audio files built byte by byte: no ffmpeg needed ----------
const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
function m4b(seconds, tags = {}) {
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12); // timescale
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const KEYS = { title: '©nam', artist: '©ART', narrator: '©nrt', composer: '©wrt' };
  const items = Object.entries(tags).map(([k, v]) => box(KEYS[k], box('data', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from(v))));
  const ilst = box('ilst', ...items);
  const meta = box('meta', Buffer.alloc(4), ilst);
  return Buffer.concat([box('ftyp', Buffer.from('M4B \0\0\0\0M4B mp42')), box('mdat', Buffer.alloc(64)), box('moov', box('mvhd', mvhd), box('udta', meta))]);
}
function mp3Xing(frames) {
  // MPEG-1 layer III, 128 kbps, 44.1 kHz, stereo: 417-byte frames of 1152 samples
  const frame = () => { const f = Buffer.alloc(417); f.set([0xff, 0xfb, 0x90, 0x00]); return f; };
  const first = frame();
  first.write('Xing', 4 + 32, 'latin1');
  first.writeUInt32BE(1, 4 + 32 + 4);
  first.writeUInt32BE(frames, 4 + 32 + 8);
  return Buffer.concat([first, frame(), frame()]);
}
const write = (rel, buf) => { const f = path.join(dir, 'dl', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); return f; };

test('running times are read from M4B and MP3 files, and a multi-part download is added up', async () => {
  const f = write('probe/a.m4b', m4b(3600.5, { title: 'Dune', narrator: 'Scott Brick' }));
  const r = await probeAudio(f);
  assert.equal(r.kind, 'mp4');
  assert.equal(r.seconds, 3600.5);
  assert.equal(r.tags.narrator, 'Scott Brick');
  const x = await probeAudio(write('probe2/part1.mp3', mp3Xing(38281)));
  assert.equal(Math.round(x.seconds), 1000); // 38281 × 1152 / 44100
  write('probe2/part2.m4b', m4b(500));
  const all = await measureDownload(path.join(dir, 'dl', 'probe2'));
  assert.equal(all.files, 2);
  assert.equal(Math.round(all.seconds), 1500);
});

test('a file whose running time cannot be read makes the whole total unknown, not short', async () => {
  write('probe3/1.m4b', m4b(600));
  write('probe3/2.mp3', Buffer.from('not audio at all'));
  const m = await measureDownload(path.join(dir, 'dl', 'probe3'));
  assert.equal(m.seconds, null);
  assert.deepEqual(m.unreadable, ['2.mp3']);
});

// ---------- the checks, with Audible answered from here ----------
const product = (p) => ({ asin: 'B000000001', title: 'Book', subtitle: '', authors: ['Jane Author'], narrators: ['Ann Reader'], minutes: 600,
  abridged: false, format: 'unabridged', series: [], publisher: 'Pub', ...p });
const reqFor = (book, release = '') => ({ id: 'x', asin: book.asin, region: 'uk', book, release: release ? { title: release, guid: 'g' } : null });
const run = async (book, files, { release = '', lookup } = {}) => {
  const folder = path.join(dir, 'dl', 'case-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(folder, { recursive: true });
  files.forEach((buf, i) => fs.writeFileSync(path.join(folder, `${i + 1}.m4b`), buf));
  return verifyDownload(reqFor(book, release), folder, { lookup: lookup || (async () => book) });
};
const codes = (v) => v.reasons.map((r) => r.code);

test('the right recording with the right running time passes', async () => {
  const book = product({});
  const v = await run(book, [m4b(300 * 60, { narrator: 'Ann Reader' }), m4b(300 * 60)], { release: 'Jane Author - Book (Ann Reader) M4B' });
  assert.deepEqual(codes(v), []);
  assert.equal(v.ok, true);
  assert.equal(v.narrator, 'confirmed');
  assert.equal(v.expectedMin, 600);
  assert.equal(v.region, 'uk');
});

test('Good Omens: the other reading is only 2.6 % longer, and is held at the 1 % default', async () => {
  const jarvis = product({ asin: 'B00GOODOM1', title: 'Good Omens', authors: ['Terry Pratchett', 'Neil Gaiman'], narrators: ['Martin Jarvis'], minutes: 760 });
  const other = await run(jarvis, [m4b(760 * 1.026 * 60)]);
  assert.deepEqual(codes(other), ['runtime_mismatch']);
  assert.equal(other.reasons[0].diffPct, 2.6);
  assert.ok((await run(jarvis, [m4b(758 * 60)])).ok, '0.3 % off passes');
  // the tolerance is a setting: real files have not been measured against Audible yet
  state.settings.general.verifyTolerance = 3;
  try { assert.ok((await run(jarvis, [m4b(760 * 1.026 * 60)])).ok); } finally { state.settings.general.verifyTolerance = 1; }
});

test('a short book gets a minute of room: Audible rounds its running time to whole minutes', async () => {
  const short = product({ minutes: 20 });
  assert.ok((await run(short, [m4b(20.6 * 60)])).ok);
  assert.deepEqual(codes(await run(short, [m4b(22 * 60)])), ['runtime_mismatch']);
});

test('HHGTTG: a dramatisation is held even though Audible calls it unabridged', async () => {
  const radio = product({ asin: 'B0HHGTTGR1', title: "The Hitchhiker's Guide to the Galaxy", authors: ['Douglas Adams'], narrators: ['Full Cast'], format: 'original_recording', minutes: 180 });
  assert.ok(codes(await run(radio, [m4b(180 * 60)])).includes('dramatisation'));
  // asked for on purpose (a manual request for a radio play): not held for being one
  assert.ok(!codes(await run({ ...radio, drama: true }, [m4b(180 * 60)])).includes('dramatisation'));
});

test('HHGTTG: files that name another reader than Stephen Fry are held', async () => {
  const fry = product({ asin: 'B0HHGTTGF1', title: "The Hitchhiker's Guide to the Galaxy", authors: ['Douglas Adams'], narrators: ['Stephen Fry'], minutes: 350 });
  const v = await run(fry, [m4b(350 * 60, { narrator: 'Simon Jones', artist: 'Douglas Adams' })]);
  assert.deepEqual(codes(v), ['narrator_mismatch']);
  // the author in the composer tag says nothing about the reader
  assert.ok((await run(fry, [m4b(350 * 60, { composer: 'Douglas Adams' })])).ok);
});

test('Dune: a Dune Messiah release is held even if Audible matches', async () => {
  const dune = product({ asin: 'B002V1OF70', title: 'Dune', authors: ['Frank Herbert'], narrators: ['Scott Brick', 'Simon Vance'], minutes: 1265, series: [{ title: 'Dune', seq: '1' }] });
  const v = await run(dune, [m4b(1265 * 60)], { release: 'Frank Herbert - Dune Messiah (Scott Brick) [M4B]' });
  assert.deepEqual(codes(v), ['release_other_book']);
  assert.ok((await run(dune, [m4b(1265 * 60)], { release: 'Frank Herbert - Dune (Scott Brick) [M4B]' })).ok);
});

test('Red Rising: a Golden Son release is held', async () => {
  const rr = product({ asin: 'B00I2VWW5U', title: 'Red Rising', authors: ['Pierce Brown'], narrators: ['Tim Gerard Reynolds'], minutes: 970, series: [{ title: 'Red Rising Saga', seq: '1' }] });
  assert.deepEqual(codes(await run(rr, [m4b(970 * 60)], { release: 'Pierce Brown - Red Rising 2 - Golden Son' })), ['release_other_book']);
});

test('Dungeon Crawler Carl: book 6 is held for a book 1 request', async () => {
  const dcc = product({ asin: 'B08BX5DGM8', title: 'Dungeon Crawler Carl', authors: ['Matt Dinniman'], narrators: ['Jeff Hays'], minutes: 830, series: [{ title: 'Dungeon Crawler Carl', seq: '1' }] });
  assert.deepEqual(codes(await run(dcc, [m4b(830 * 60)], { release: "Matt Dinniman - Dungeon Crawler Carl 6 - The Butcher's Masquerade" })), ['release_other_book']);
});

test('withdrawn, unreachable, manual and unreadable are all held, never guessed', async () => {
  const book = product({});
  const gone = Object.assign(new Error('gone'), { code: 'book_not_found' });
  assert.deepEqual(codes(await run(book, [m4b(600 * 60)], { lookup: async () => { throw gone; } })), ['withdrawn']);
  assert.deepEqual(codes(await run(book, [m4b(600 * 60)], { lookup: async () => { throw new Error('ETIMEDOUT'); } })), ['audible_unreachable']);
  assert.deepEqual(codes(await run({ ...book, manual: true, asin: 'MABCDEFGH1' }, [m4b(600 * 60)])), ['no_asin']);
  assert.deepEqual(codes(await run(book, [Buffer.from('junk')])), ['runtime_unreadable']);
  // the recording changed under the ASIN since it was requested
  const changed = await run(book, [m4b(600 * 60)], { lookup: async () => ({ ...book, narrators: ['Someone Else'] }) });
  assert.deepEqual(codes(changed), ['narrator_changed']);
});

test('narrator evidence: named, contradicted, or silent', () => {
  const b = { authors: ['Douglas Adams'], narrators: ['Stephen Fry'] };
  assert.equal(narratorEvidence(b, [], 'Douglas Adams - HHGTTG (Stephen Fry)').state, 'confirmed');
  assert.equal(narratorEvidence(b, [{ narrator: 'Simon Jones' }]).state, 'contradicted');
  assert.equal(narratorEvidence(b, [{ composer: 'Douglas Adams' }]).state, 'unconfirmed');
});

// ---------- end to end: a finished download that fails is held outside the library ----------
test('a held download stays out of the library; approve imports it, reject deletes it', async () => {
  const { poll, approveHeld, rejectHeld, imports } = await import('../src/requests.mjs');
  const jobs = { ok: path.join(dir, 'downloads', 'ok'), off: path.join(dir, 'downloads', 'off'), bad: path.join(dir, 'downloads', 'bad') };
  for (const [k, p] of Object.entries(jobs)) { fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'book.m4b'), m4b((k === 'ok' ? 600 : 640) * 60)); }
  Object.assign(state.settings.sab, { enabled: true, url: 'http://sab.test', apiKey: 'k' });
  state.settings.abs.url = '';
  const minutes = { B000000011: 600, B000000012: 600, B000000013: 600 };
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    const asin = /products\/([A-Z0-9]{10})/.exec(url.pathname)?.[1];
    if (asin) return Response.json({ product: { asin, title: 'Book ' + asin.slice(-1), authors: [{ name: 'Jane Author' }], narrators: [{ name: 'Ann Reader' }], runtime_length_min: minutes[asin], format_type: 'unabridged' } });
    const p = url.searchParams;
    if (p.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
    if (p.get('mode') === 'history') {
      const slots = ['ok', 'off', 'bad'].map((k, i) => ({ nzo_id: 'n' + (i + 1), status: 'Completed', storage: jobs[k] }));
      return Response.json({ history: { slots: slots.filter((x) => x.nzo_id === p.get('nzo_ids')) } });
    }
    return Response.json({});
  };
  const mk = (id, n) => ({ id, asin: 'B00000001' + n, region: 'us', status: 'downloading', requestedBy: 'u', download: { client: 'sab', ref: 'n' + n },
    release: { title: `Jane Author - Book ${n}`, guid: 'g' + n },
    book: { asin: 'B00000001' + n, title: 'Book ' + n, authors: ['Jane Author'], narrators: ['Ann Reader'], series: [], genres: [], release: '2020-01-01' } });
  state.requests.push(mk('ok', 1), mk('off', 2), mk('bad', 3));
  const seen = [];
  imports.on('verified', (e) => seen.push(e));
  await poll();
  const [ok, off, bad] = ['ok', 'off', 'bad'].map((id) => state.requests.find((r) => r.id === id));
  assert.equal(ok.status, 'available', JSON.stringify(ok.verify));
  assert.equal(ok.verify.ok, true);
  assert.deepEqual(seen.map((e) => e.asin), ['B000000011']);
  for (const r of [off, bad]) {
    assert.equal(r.status, 'review');
    assert.deepEqual(r.verify.reasons.map((x) => x.code), ['runtime_mismatch']);
    assert.ok(fs.existsSync(path.join(r.held.path, 'book.m4b')), 'still in the download folder');
  }
  assert.deepEqual(fs.readdirSync(path.join(process.env.LIBRARY_DIR, 'Jane Author')), ['Book 1']);

  const admin = { id: 'a', username: 'admin' };
  await approveHeld(admin, 'off');
  assert.equal(off.status, 'available');
  assert.equal(off.verify.approvedBy, 'a');
  assert.ok(fs.existsSync(path.join(process.env.LIBRARY_DIR, 'Jane Author', 'Book 2', 'book.m4b')));
  assert.equal(seen.length, 1, 'an approved import is not announced as verified');

  await rejectHeld(admin, 'bad');
  assert.equal(bad.status, 'failed');
  assert.equal(bad.message.code, 'rejected_in_review');
  assert.deepEqual(bad.rejectedGuids, ['g3']);
  assert.equal(fs.existsSync(jobs.bad), false, 'files deleted');
  assert.ok(!fs.existsSync(path.join(process.env.LIBRARY_DIR, 'Jane Author', 'Book 3')));
});
