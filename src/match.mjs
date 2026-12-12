// Book identity: is this the book (and the recording) that was asked for? Shared by the release scorer
// and the verification gate that runs before a download goes into the library.
import { cleanTitle, norm } from './util.mjs';

const ARTICLE = /^(the|a|an|der|die|das|le|la|les|el|il) /;
// "…, Book 1", "(Volume 2)", "- Part 3" at the end of a title
const BOOK_SUFFIX = /\s*[,(:-]?\s*\b(book|volume|vol|part|band|teil|folge)\s+\d+(\.\d+)?\)?\s*$/i;
// Several books in one product or release: "Books 1-3", "Box Set", "Omnibus", "The Original Albums"
export const BUNDLE = /\b(albums|collection|box ?set|boxed set|omnibus|anthology|complete series|books? \d+\s*(-|–|to|and|&)\s*\d+|\d+\s*(-|–|to)\s*\d+\s*(books|series))\b/i;
export const isBundle = (s) => BUNDLE.test(String(s || '').replace(/[._]+/g, ' '));

/** Normalised title: no trailing "Book 1", no leading article, no punctuation or edition notes. */
export function tnorm(s) {
  const full = cleanTitle(s);
  // a title that is nothing but "Book 1" keeps it
  const t = full.replace(BOOK_SUFFIX, '').trim() || full;
  return norm(t).replace(ARTICLE, '');
}

/**
 * How an Audible product title matches the wanted title: 'exact', 'variant' or null.
 *   exact:   same normalised title ("The Hitchhiker's Guide…" = "Hitchhiker's Guide…",
 *            "…Sorcerer's Stone, Book 1" = "…Sorcerer's Stone")
 *   variant: the wanted title split at a colon where one half is the title and the other is in the
 *            subtitle or a series name ("Mistborn: The Final Empire"), or the product title with an
 *            edition label after a colon ("World War Z: The Complete Edition")
 * Another book of the same series ("Dune Messiah" for "Dune") never matches, and neither does a bundle
 * unless the wanted title names one.
 */
export function titleKind(want, title, subtitle = '', series = []) {
  const w = tnorm(want);
  const t = tnorm(title);
  if (!w || !t) return null;
  if (isBundle(title) && !isBundle(want)) return null;
  if (w === t) return 'exact';
  const context = norm([subtitle, ...(series || []).map((s) => s.title || '')].join(' '));
  if (String(want).includes(':')) {
    const [a, b] = String(want).split(/:(.*)/s).map(tnorm);
    if ((t === b && a && context.includes(a)) || (t === a && b && context.includes(b))) return 'variant';
  }
  if (String(title).includes(':') && tnorm(String(title).split(':')[0]) === w) return 'variant';
  return null;
}

/** Series positions as numbers: "1" = "1.0", "1.5" is not "1", "Book 2" is "2". null if none. */
export const seqNumber = (x) => {
  const m = /\d+(?:[.,]\d+)?/.exec(String(x ?? ''));
  return m ? Number(m[0].replace(',', '.')) : null;
};
export const sameSeq = (a, b) => seqNumber(a) != null && seqNumber(a) === seqNumber(b);

/**
 * Whether a recording is a dramatisation rather than a reading. Audible labels radio dramatisations
 * "unabridged" all the same. What works: a "Full Cast" or "Various" credit, the original_recording format,
 * or the words in the title or publisher. A large cast alone does not: Lincoln in the Bardo has 166 readers
 * and is a plain reading.
 */
const DRAMA = /dramati[sz]|full[- ]cast|radio (play|drama|series|adaptation)|bbc radio|audio drama|radio 4|h(oe|ö)rspiel/i;
export function looksDramatised(book) {
  const text = [book.title, book.subtitle, book.publisher].join(' ');
  const credit = (book.narrators || []).some((n) => ['full cast', 'various', 'various narrators', 'a full cast'].includes(norm(n)));
  return DRAMA.test(text) || credit || book.format === 'original_recording';
}

// Words in a release name that say nothing about which book it is
const NOISE = new Set(('unabridged abridged ungekuerzt ungekuerzte gekuerzt gekuerzte lesung hoerbuch hoerbuecher audiobook audiobooks '
  + 'abook audio book buch band teil folge vol volume part pt tome episode series saga trilogy cycle chronicles sequence novel roman '
  + 'mp3 m4b m4a aac flac ogg opus wma kbps cbr vbr web dl retail audible rip read narrated by gelesen gesprochen von '
  + 'with and ft feat eng english en german deutsch ger de uk us repack proper edition remastered retail').split(' '));
const CONNECT = new Set(['of', 'the', 'and', 'a', 'an', 'to', 'in', 'on', 'der', 'die', 'das', 'und', 'des', 'von', 'vom', 'le', 'la', 'les', 'du']);
const ARTICLES = new Set(['the', 'a', 'an', 'der', 'die', 'das', 'le', 'la', 'les', 'el', 'il']);

/**
 * Whether a release name names a different book that only contains the wanted title: "Dune Messiah" and
 * "Children of Dune" for "Dune", "Golden Son (Red Rising 2)" for "Red Rising".
 *
 * The title is looked for as a run of words. Where it occurs, the word right before it and right after it
 * must say nothing about the book (author, narrator, series, a number, "Unabridged", a format, …). A word
 * that does ("Messiah", "Children of") makes it another title. Returns
 *   'clean'    the title occurs at least once on its own
 *   'extended' it only occurs as part of a longer title
 *   null       it does not occur as a run of words at all (nothing to judge: the word-based check decides)
 */
export function titleInRelease(book, relTitle, titles = [book.title], noise = []) {
  // a tag in front ("[MAM] Dune", "(2007) Dune") is the indexer's, not part of a title
  const name = String(relTitle || '').replace(/^\s*(?:(?:\[[^\]]*\]|\([^)]*\)|\{[^}]*\})\s*)+/, '');
  const words = norm(name.replace(/(\w)['’`ʼ](\w)/g, '$1$2')).split(' ').filter(Boolean);
  const known = new Set();
  const add = (s) => norm(String(s || '').replace(/(\w)['’`ʼ](\w)/g, '$1$2')).split(' ').forEach((w) => w && known.add(w));
  (book.authors || []).forEach(add);
  (book.narrators || []).forEach(add);
  (book.series || []).forEach((s) => add(s.title));
  add(book.subtitle);
  noise.forEach(add);
  const explained = (w) => w == null || known.has(w) || NOISE.has(w) || /^\d+$/.test(w) || /^\d+k(bps)?$/.test(w) || w.length === 1;
  let seen = false;
  for (const title of titles) {
    const want = norm(String(cleanTitle(title)).replace(/(\w)['’`ʼ](\w)/g, '$1$2')).split(' ').filter(Boolean);
    // a leading article is optional in release names ("Hitchhiker's Guide…")
    const core = ARTICLES.has(want[0]) && want.length > 1 ? want.slice(1) : want;
    if (!core.length) continue;
    for (let i = 0; i + core.length <= words.length; i++) {
      if (core.some((w, k) => words[i + k] !== w)) continue;
      seen = true;
      let before = i - 1;
      if (before >= 0 && ARTICLES.has(words[before])) before--;
      const prev = before >= 0 ? words[before] : null;
      // after the title, an article only counts with what follows it ("Project Hail Mary: A Novel")
      let after = i + core.length;
      if (ARTICLES.has(words[after]) && after + 1 < words.length) after++;
      const next = words[after] ?? null;
      // "of", "and" … only link two parts of one title ("Children of Dune"); author and noise words don't
      const prevOk = explained(prev) && !(CONNECT.has(prev) && !known.has(prev));
      const nextOk = explained(next) && !(CONNECT.has(next) && !known.has(next));
      if (prevOk && nextOk) return 'clean';
    }
  }
  return seen ? 'extended' : null;
}

/**
 * Series positions a release name gives for the book's series: "Red Rising 2", "Red Rising Saga, Book 2",
 * "Dungeon Crawler Carl #6", "(Stormlight Archive 1)". Returns [{ series, want, got }] for each series of
 * the book that is named with a number; a year (four digits) is not a position.
 */
export function seriesNumbers(book, relTitle) {
  const n = ' ' + norm(String(relTitle || '').replace(/#/g, ' ')) + ' ';
  const out = [];
  for (const s of book.series || []) {
    // "Red Rising Saga" is often just "Red Rising" in a release name
    const name = norm(s.title).replace(ARTICLE, '').replace(/ (saga|series|trilogy|cycle|chronicles|sequence)$/, '');
    if (!name) continue;
    const re = new RegExp(`(?:^| )${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: (?:saga|series|trilogy|cycle|chronicles|sequence))?(?: (?:book|band|teil|folge|vol|volume|part|tome|nr|no))? (\\d{1,3}(?: \\d)?)(?= )`, 'g');
    for (const m of n.matchAll(re)) {
      // "1 5" is how "1.5" looks once the dot is gone
      const got = Number(m[1].replace(' ', '.'));
      out.push({ series: s.title, want: seqNumber(s.seq), got });
    }
  }
  return out;
}

/** A release whose name gives another position in one of the book's series than the book has there. */
export function wrongSeriesNumber(book, relTitle) {
  return seriesNumbers(book, relTitle).some((x) => x.want != null && x.got !== x.want);
}
