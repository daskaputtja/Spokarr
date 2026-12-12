// Another book of the same series must never be picked for a request: a Dune request scored Dune Messiah
// and Children of Dune as high as Dune itself (70, picked automatically), Golden Son came within 5 points of
// Red Rising. Cases from the metadata probe run of 12 Dec 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spk-wrongbook-'));
const { loadState } = await import('../src/store.mjs');
await loadState();
const { scoreRelease } = await import('../src/indexers.mjs');
const { titleKind, titleInRelease, wrongSeriesNumber } = await import('../src/match.mjs');

const MB = 1048576;
const dune = { title: 'Dune', subtitle: 'Dune, Book 1', authors: ['Frank Herbert'], narrators: ['Scott Brick', 'Orlagh Cassidy', 'Euan Morton', 'Simon Vance'],
  language: 'english', minutes: 1265, series: [{ title: 'Dune', seq: '1' }] };
const redRising = { title: 'Red Rising', subtitle: '', authors: ['Pierce Brown'], narrators: ['Tim Gerard Reynolds'], language: 'english', minutes: 970,
  series: [{ title: 'Red Rising Saga', seq: '1' }] };
const dcc = { title: 'Dungeon Crawler Carl', subtitle: 'Dungeon Crawler Carl, Book 1', authors: ['Matt Dinniman'], narrators: ['Jeff Hays'], language: 'english', minutes: 830,
  series: [{ title: 'Dungeon Crawler Carl', seq: '1' }] };
const wok = { title: 'The Way of Kings', subtitle: 'The Stormlight Archive, Book 1', authors: ['Brandon Sanderson'], narrators: ['Michael Kramer', 'Kate Reading'],
  language: 'english', minutes: 2730, series: [{ title: 'The Stormlight Archive', seq: '1' }, { title: 'Cosmere', seq: '' }] };

const score = (book, title, mb = 800) => scoreRelease(book, { title, size: mb * MB });

test('Dune: the sequels are other books, Dune itself is still usable', () => {
  for (const t of ['Frank Herbert - Dune Messiah (Scott Brick) [M4B]', 'Frank Herbert - Children of Dune - Unabridged', 'Frank.Herbert.-.God.Emperor.of.Dune.MP3',
    'Frank Herbert - Dune 02 - Dune Messiah']) {
    const r = score(dune, t);
    assert.equal(r.ok, false, t);
    assert.ok(r.minus.includes('other_title') || r.minus.includes('wrong_volume'), `${t}: ${r.minus}`);
  }
  for (const t of ['Frank Herbert - Dune (Unabridged) Scott Brick, Simon Vance [M4B]', 'Frank Herbert - Dune 01 - Dune', 'Frank.Herbert-Dune-AUDIOBOOK-WEB-ENG-2007-GRP',
    'Dune: Book 1 by Frank Herbert']) {
    const r = score(dune, t);
    assert.ok(r.ok, `${t}: ${r.minus}`);
  }
  // and the right one now ranks far above the sequel
  assert.ok(score(dune, 'Frank Herbert - Dune [M4B]').score - score(dune, 'Frank Herbert - Dune Messiah [M4B]').score >= 40);
});

test('Red Rising: Golden Son is book 2, not book 1', () => {
  for (const t of ['Pierce Brown - Red Rising 2 - Golden Son (Tim Gerard Reynolds)', 'Pierce Brown - Golden Son (Red Rising Saga, Book 2) Unabridged',
    'Pierce Brown - Red Rising Saga #2 - Golden Son', 'Pierce Brown - Golden Son - Red Rising']) {
    const r = score(redRising, t);
    assert.equal(r.ok, false, `${t}: ${r.minus}`);
  }
  for (const t of ['Pierce Brown - Red Rising (Tim Gerard Reynolds) M4B', 'Pierce Brown - Red Rising Saga 1 - Red Rising', 'Pierce Brown - Red Rising (Red Rising Saga, Book 1)']) {
    assert.ok(score(redRising, t).ok, t);
  }
});

test('Dungeon Crawler Carl: book 6 has the series name in it, but the wrong number', () => {
  const r = score(dcc, "Matt Dinniman - Dungeon Crawler Carl 6 - The Butcher's Masquerade (Jeff Hays)");
  assert.equal(r.ok, false);
  assert.ok(r.minus.includes('wrong_volume'));
  assert.ok(score(dcc, 'Matt Dinniman - Dungeon Crawler Carl 1 - Dungeon Crawler Carl (Jeff Hays)').ok);
  assert.ok(score(dcc, 'Matt Dinniman - Dungeon Crawler Carl, Book 1 [Soundbooth Theater]').ok);
});

test('bundles are never the single book', () => {
  for (const t of ['Frank Herbert - Dune Books 1-3 [M4B]', 'Pierce Brown - Red Rising Trilogy Box Set', 'Frank Herbert - Dune Omnibus', 'Frank.Herbert.Dune.1-6.Series']) {
    const r = score(t.startsWith('Pierce') ? redRising : dune, t, 3000);
    assert.equal(r.ok, false, t);
  }
});

test('a book in two series: the number of either one counts, a series without a number is no evidence', () => {
  assert.ok(score(wok, 'Brandon Sanderson - The Stormlight Archive 1 - The Way of Kings (Michael Kramer, Kate Reading)', 1800).ok);
  assert.ok(score(wok, 'Brandon Sanderson - Cosmere - The Way of Kings', 1800).ok);
  assert.equal(score(wok, 'Brandon Sanderson - The Stormlight Archive 2 - Words of Radiance', 1800).ok, false);
  assert.equal(wrongSeriesNumber(wok, 'Stormlight Archive 2'), true);
  assert.equal(wrongSeriesNumber(wok, 'Stormlight Archive 1 (2010)'), false);
});

test('titleInRelease tells a title on its own from a title inside a longer one', () => {
  assert.equal(titleInRelease(dune, 'Frank Herbert - Dune [M4B]'), 'clean');
  assert.equal(titleInRelease(dune, 'Frank Herbert - Dune Messiah'), 'extended');
  assert.equal(titleInRelease(dune, 'Frank Herbert - Children of Dune'), 'extended');
  assert.equal(titleInRelease(dune, 'Frank Herbert - Arrakis'), null);
  // an indexer's tag in front, and "A Novel" after the title, are not part of another title
  assert.equal(titleInRelease(dune, '[MAM] Dune - Frank Herbert'), 'clean');
  const phm = { title: 'Project Hail Mary', authors: ['Andy Weir'], narrators: ['Ray Porter'], series: [] };
  assert.equal(titleInRelease(phm, 'Andy Weir - Project Hail Mary: A Novel (Unabridged)'), 'clean');
  assert.equal(titleInRelease(redRising, 'Pierce Brown - Golden Son (Red Rising)'), 'extended');
});

test('Audible product titles: exact, variant, or another book', () => {
  assert.equal(titleKind('Dune', 'Dune'), 'exact');
  assert.equal(titleKind('Dune', 'Dune Messiah'), null);
  assert.equal(titleKind("Harry Potter and the Sorcerer's Stone", "Harry Potter and the Sorcerer's Stone, Book 1"), 'exact');
  assert.equal(titleKind("The Hitchhiker's Guide to the Galaxy", "Hitchhiker's Guide to the Galaxy"), 'exact');
  assert.equal(titleKind('Mistborn: The Final Empire', 'The Final Empire', '', [{ title: 'Mistborn' }]), 'variant');
  assert.equal(titleKind('World War Z', 'World War Z: The Complete Edition'), 'variant');
  assert.equal(titleKind("The Hitchhiker's Guide to the Galaxy", "The Hitchhiker's Guide to the Galaxy: The Original Radio Scripts Collection"), null);
});
