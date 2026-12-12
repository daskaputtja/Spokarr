// The verification gate: a finished download goes into the library only once it has shown that it is the
// recording that was requested. Identity is the store (region) and the ASIN; the files must then match that
// product's running time within a tolerance, and nothing may point to another book or another recording.
// Anything that cannot show this is held back for review with the reasons, and never imported on a guess.
import { getBook, REGIONS } from './audible.mjs';
import { measureDownload } from './audiometa.mjs';
import { scoreRelease } from './indexers.mjs';
import { looksDramatised, sameSeq, seqNumber, titleKind } from './match.mjs';
import { state } from './store.mjs';
import { norm } from './util.mjs';

// Audible gives the running time in whole minutes: a short book needs this much room for the rounding alone
const ROUNDING_MIN = 1;
const PARTICLES = new Set(['von', 'vom', 'van', 'der', 'den', 'del', 'della', 'des', 'de', 'la', 'le', 'du', 'ter', 'ten', 'jr', 'sr']);
const surname = (name) => norm(name).split(' ').filter((w) => w.length > 1 && !PARTICLES.has(w)).pop() || '';

export const verifySettings = () => ({
  enabled: state.settings.general.verifyImports !== false,
  tolerance: Number(state.settings.general.verifyTolerance) || 1,
  narrator: state.settings.general.verifyNarrator === true,
});

/**
 * Whether the files and the release name name the book's narrator. 'confirmed' when one of the expected
 * narrators is named, 'contradicted' when a narrator tag names someone else, 'unconfirmed' when nothing says.
 * Composer and artist tags often hold the author, so a tag that names the author proves nothing either way.
 */
export function narratorEvidence(book, tags, releaseTitle = '') {
  const want = (book.narrators || []).map(surname).filter(Boolean);
  if (!want.length) return { state: 'unconfirmed', named: [] };
  const authors = (book.authors || []).map(surname);
  const hasWant = (s) => { const w = new Set(norm(s).split(' ')); return want.some((x) => w.has(x)); };
  const texts = [releaseTitle, ...tags.flatMap((t) => [t.narrator, t.composer, t.artist, t.albumArtist, t.album, t.title, t.description])].filter(Boolean);
  if (texts.some(hasWant)) return { state: 'confirmed', named: [] };
  // a tag that is meant to name the reader, naming someone who is neither a narrator nor the author
  const named = [...new Set(tags.flatMap((t) => [t.narrator, t.composer]).filter(Boolean)
    .filter((s) => !authors.some((a) => a && new Set(norm(s).split(' ')).has(a))))];
  return { state: named.length ? 'contradicted' : 'unconfirmed', named };
}

/**
 * Checks a finished download against the requested product. Returns
 *   { ok, reasons: [{ code, ...details }], expectedMin, measuredMin, diffPct, narrator, checkedAt }
 * `ok` is true only when every check passed. `deps` replaces the Audible lookup and the file probe (tests).
 */
export async function verifyDownload(req, dlPath, deps = {}) {
  const { lookup = getBook, measure = measureDownload } = deps;
  const conf = verifySettings();
  const book = req.book || {};
  const reasons = [];
  const out = { ok: false, reasons, region: req.region || state.settings.general.region, asin: req.asin, checkedAt: new Date().toISOString() };
  if (!REGIONS[out.region]) out.region = 'us';

  // 1. Identity: a manual request has no ASIN, so there is nothing to check its files against
  if (book.manual || !/^[A-Z0-9]{10}$/.test(String(req.asin || ''))) {
    reasons.push({ code: 'no_asin' });
  }
  let product = null;
  if (!reasons.length) {
    try {
      product = await lookup(req.asin, out.region);
    } catch (e) {
      // gone from the store: withdrawn or replaced by another recording
      reasons.push(e?.code === 'book_not_found' ? { code: 'withdrawn' } : { code: 'audible_unreachable', error: e?.message || String(e) });
    }
  }
  if (product) {
    // 2. Still the same book and the same recording as when it was requested
    if (!titleKind(book.title, product.title, product.subtitle, product.series)) reasons.push({ code: 'title_changed', was: book.title, now: product.title });
    for (const s of book.series || []) {
      if (seqNumber(s.seq) == null) continue;
      const now = (product.series || []).find((x) => norm(x.title) === norm(s.title));
      if (now && !sameSeq(now.seq, s.seq)) reasons.push({ code: 'series_changed', series: s.title, was: s.seq, now: now.seq });
    }
    const nowNarr = new Set((product.narrators || []).map(norm));
    if ((book.narrators || []).some((n) => !nowNarr.has(norm(n)))) reasons.push({ code: 'narrator_changed', was: book.narrators.join(', '), now: (product.narrators || []).join(', ') });
    // 3. A dramatisation or an abridged edition only when that is what was asked for
    if (looksDramatised(product) && !book.drama) reasons.push({ code: 'dramatisation' });
    if (product.abridged && !book.abridged) reasons.push({ code: 'abridged' });
  }
  // 4. The release that was downloaded: another book of the series, another volume, a bundle
  if (req.release?.title) {
    const sc = scoreRelease(product ? { ...book, series: product.series?.length ? product.series : book.series } : book, { title: req.release.title });
    const bad = sc.minus.filter((m) => ['other_title', 'wrong_volume', 'bundle', 'wrong_language'].includes(m));
    if (bad.length) reasons.push({ code: 'release_other_book', why: bad.join(', '), release: req.release.title });
  }
  // 5. The files: their running time against the product's
  const m = await measure(dlPath).catch((e) => ({ files: 0, seconds: null, unreadable: [], tags: [], error: e.message }));
  out.files = m.files;
  if (!m.files) reasons.push({ code: 'no_audio', error: m.error || '' });
  else if (m.seconds == null) reasons.push({ code: 'runtime_unreadable', files: m.unreadable.slice(0, 5).join(', ') });
  else out.measuredMin = Math.round(m.seconds / 6) / 10;
  const expected = product?.minutes || 0;
  if (product) {
    out.expectedMin = expected;
    if (!expected) reasons.push({ code: 'runtime_unknown' });
    else if (m.seconds != null) {
      const minutes = m.seconds / 60;
      out.diffPct = Math.round((minutes - expected) / expected * 1000) / 10;
      const room = Math.max(expected * conf.tolerance / 100, ROUNDING_MIN);
      if (Math.abs(minutes - expected) > room) reasons.push({ code: 'runtime_mismatch', expected, measured: out.measuredMin, diffPct: out.diffPct, tolerance: conf.tolerance });
    }
  }
  // 6. The narrator: a tag naming another reader holds it back; no word either way only with the setting
  const ev = narratorEvidence(product || book, m.tags || [], req.release?.title || '');
  out.narrator = ev.state;
  if (ev.state === 'contradicted') reasons.push({ code: 'narrator_mismatch', named: ev.named.slice(0, 3).join(', ') });
  else if (ev.state === 'unconfirmed' && conf.narrator && (product || book).narrators?.length) reasons.push({ code: 'narrator_unconfirmed' });
  // An ASIN in the tags that is not this one: often the same book from another store, so it is noted only
  const tagAsin = (m.tags || []).map((t) => t.asin).find(Boolean);
  if (tagAsin) out.tagAsin = tagAsin;
  out.ok = !reasons.length;
  return out;
}
