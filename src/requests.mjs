// Requests: approval, download, import into the library
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { absAddTags, absEnabled, absImproveChapters, absItems, absListKnown, absMatch, absScan, absServerKind } from './abs.mjs';
import { contentLanguage, getBook, region } from './audible.mjs';
import { findReleases, searchesChaptarr } from './indexers.mjs';
import { CLIENT_NAMES, clientStatus, removeClientDownload, startClientDownload } from './downloads.mjs';
import { chaptarrEnabled, chaptarrGrab, chaptarrSearchAgain, sendToChaptarr } from './chaptarr.mjs';
import { libraryTitle } from './util.mjs';
import { verifyDownload, verifySettings } from './verify.mjs';
import { EventEmitter } from 'node:events';
import { notify } from './notify.mjs';
import { LIBRARY_DIR, save, state } from './store.mjs';
import { cleanTitle, firstAuthor, fitBytes, log, logWarn, norm, randomId, realAuthors, safeName, uncache, UserError } from './util.mjs';

// States: pending → (approved) searching → downloading → processing → available
//         processing → review (held by the verification gate) → available | failed
//         declined | not_found | failed
export const ACTIVE = ['downloading', 'processing'];
const msg = (code, params = {}) => ({ code, params });

export function publicRequest(r) {
  const u = state.users.find((x) => x.id === r.requestedBy);
  const a = state.users.find((x) => x.id === r.decidedBy);
  return {
    id: r.id, asin: r.asin, status: r.status, progress: r.progress || 0, eta: r.eta || '',
    message: r.message || null, createdAt: r.createdAt, updatedAt: r.updatedAt, stalled: r.status === 'downloading' && !!r.stalled,
    nextSearch: nextSearchAt(r) ? new Date(nextSearchAt(r)).toISOString() : null, source: r.source || null,
    release: r.release ? { title: r.release.title, size: r.release.size, indexer: r.release.indexer, protocol: r.release.protocol || 'usenet' } : null,
    chosen: r.status === 'pending' && r.chosenGuid ? r.chosen || null : null,
    book: r.book, absId: r.absId || null,
    // what the verification gate found: shown under "Needs review", and read by library connectors
    verify: r.verify ? { ok: r.verify.ok, skipped: !!r.verify.skipped, reasons: r.verify.reasons || [], expectedMin: r.verify.expectedMin ?? null,
      measuredMin: r.verify.measuredMin ?? null, diffPct: r.verify.diffPct ?? null, narrator: r.verify.narrator || null, region: r.verify.region || null,
      checkedAt: r.verify.checkedAt || null, approvedBy: r.verify.approvedBy || null } : null,
    requestedBy: u ? { id: u.id, username: u.username } : null,
    decidedBy: a ? { id: a.id, username: a.username } : null,
  };
}

/**
 * Tells whether a request's book was removed from Audiobookshelf: the request was linked to a library item,
 * Audiobookshelf has answered with its list, and the item is not in it (deleted, or its folder is missing).
 * An Audiobookshelf that is down, or an import not scanned yet (no absId), is not "removed" (#124).
 */
function removedCheck(items) {
  if (!absListKnown()) return () => false;
  const ids = new Set(items.map((i) => i.id));
  return (req) => req.status === 'available' && !!req.absId && !ids.has(req.absId);
}

/** Status of a book for the interface: available in the library, or the state of its request. */
export async function statusResolver({ strict = false } = {}) {
  const items = await absItems({ strict });
  const byAsin = new Map(items.filter((i) => i.asin).map((i) => [i.asin, i]));
  // Title fallback only for library items without ASIN and only with a matching author - a title-only
  // comparison matches every book with the same title. Items with an ASIN match by ASIN alone, so a
  // different edition (other narrator, abridged) does not count as owned.
  const byTitleAuthor = new Map(items
    .filter((i) => i.key && i.author && !i.asin)
    .map((i) => [`${i.key}|${i.author}`, i]));
  const reqByAsin = new Map(state.requests.map((r) => [r.asin, r]));
  const removed = removedCheck(items);
  return (book) => {
    let abs = byAsin.get(book.asin);
    if (!abs) {
      const key = norm(cleanTitle(book.title));
      for (const name of book.authors || []) {
        const author = norm(firstAuthor(name));
        if (author && (abs = byTitleAuthor.get(`${key}|${author}`))) break;
      }
    }
    if (abs) return { state: 'available', absId: abs.id };
    const req = reqByAsin.get(book.asin);
    // removed from Audiobookshelf: the book can be requested like any other (#124)
    if (req && removed(req)) return null;
    if (req && req.status !== 'declined') return { state: req.status, progress: req.progress || 0, requestId: req.id };
    return null;
  };
}

/**
 * Chaptarr mode: the book is handed to Chaptarr, which searches, downloads and imports it. A release
 * picked by hand goes through Spokarr's own download clients – or, where Spokarr has no indexer of its
 * own, comes from Chaptarr's indexers and is downloaded by Chaptarr as well (#28).
 */
async function handToChaptarr(req) {
  const now = new Date().toISOString();
  if (req.status === 'downloading' && req.download?.client === 'chaptarr') {
    await chaptarrSearchAgain(req.download.ref);
    Object.assign(req, { message: msg('chaptarr_waiting'), stalled: false, progressAt: Date.now(), updatedAt: now });
    return;
  }
  let sent;
  try {
    sent = await sendToChaptarr(req.book);
  } catch (e) {
    if (e.code !== 'chaptarr_no_match') throw e;
    Object.assign(req, { status: 'not_found', progress: 0, release: null, download: null, eta: '', stalled: false, message: msg('chaptarr_no_match'), updatedAt: now });
    return;
  }
  Object.assign(req, {
    status: 'downloading', progress: 0, eta: '', stalled: false, misses: 0, lastProgress: 0, progressAt: Date.now(), updatedAt: now,
    download: { client: 'chaptarr', ref: sent.ref }, message: msg('chaptarr_waiting'), chosenGuid: null,
    release: { title: `Chaptarr: ${sent.title}`, size: 0, guid: null, indexer: 'Chaptarr', protocol: 'chaptarr' },
  });
  log('Handed to Chaptarr', req.book.title, '→', sent.title);
}

// ---------- Searching again ----------
// An approved request without a good release stays "not found" and is searched again every few hours
// (Settings → General). A book that is not released yet waits for its release date.
const retryHours = () => {
  const h = Number(state.settings.general.retryHours);
  return Number.isFinite(h) && h >= 0 ? h : 12;
};
/** Release date of an Audible book that is still to come (pre-order), else null */
export function releaseLater(book) {
  if (!book || book.manual || !/^\d{4}-\d{2}-\d{2}/.test(book.release || '')) return null;
  const t = Date.parse(book.release.slice(0, 10) + 'T00:00:00Z');
  return t > Date.now() ? t : null;
}
/** When the next automatic search for this request is due, or null when there is none */
export function nextSearchAt(req) {
  const h = retryHours();
  if (req.status !== 'not_found' || !req.decidedBy || req.message?.code === 'chosen_gone') return null;
  // A pre-order is searched on its release date even with "search again" off (0): that is what the
  // request says ("Spokarr searches on …"), and nothing else would ever search it (#94)
  const later = releaseLater(req.book);
  if (later) return later;
  if (req.message?.code === 'not_released') {
    const searched = Date.parse(req.searchedAt || req.updatedAt || '') || 0;
    const release = Date.parse(String(req.book?.release || '').slice(0, 10) + 'T00:00:00Z') || 0;
    // not searched since the release: due now
    if (searched < release) return searched || Date.now();
    // searched after the release and still "not released": that search failed (indexer down). Wait like
    // any other retry instead of every round – with search again off, every 12 hours
    return searched + (h || 12) * 3600e3;
  }
  if (!h) return null;
  const base = Date.parse(req.searchedAt || req.updatedAt || '') || Date.now();
  return base + h * 3600e3;
}
let lastRetry = 0;
async function retrySearches() {
  if (Date.now() - lastRetry < 5 * 60e3) return;
  lastRetry = Date.now();
  // a few per round, so a long list does not keep the indexers busy
  const due = state.requests.filter((r) => { const t = nextSearchAt(r); return t && t <= Date.now() && !starting.has(r.id); }).slice(0, 5);
  for (const req of due) {
    const preorder = req.message?.code === 'not_released';
    try {
      await startDownload(req);
    } catch (e) {
      req.searchedAt = new Date().toISOString();
      log('Search again failed:', req.book.title, e.message);
      continue;
    }
    if (req.status === 'downloading') {
      log('Found on a later search:', req.book.title);
      notify('approved', req);
    } else if (preorder && req.status === 'not_found' && req.message?.code !== 'not_released') {
      // approving a pre-order holds back "not found" until it is out; this was its first search since
      // the release, so the requester hears about it now – once, later rounds no longer start as a pre-order
      notify('failed', req, { reasonKey: 'not_found' });
    }
  }
  if (due.length) await save.requests();
  // Audible moves pre-order dates: checked once a day after the searches (Audible being slow holds up
  // nothing), so a book that came out early is due in the next round
  const preorders = state.requests.filter((r) => r.status === 'not_found' && r.message?.code === 'not_released'
    && Date.now() - (Date.parse(r.releaseCheckedAt || '') || 0) > 24 * 3600e3).slice(0, 10);
  for (const r of preorders) await refreshRelease(r);
  if (preorders.length) await save.requests();
}

// A request whose search or hand-off to the client failed. It has to stay requestable: without a status
// it would be "already requested" forever, and "downloading" with nothing in a client is never polled.
const stranded = (req) => !req.status || (req.status === 'downloading' && !req.download);
function markFailed(req, error) {
  Object.assign(req, { status: 'failed', progress: 0, download: null, eta: '', stalled: false,
    message: msg('download_failed', { error }), updatedAt: new Date().toISOString() });
}

// Requests whose search is running right now. The background retry, a second click on approve, or a
// person requesting the book again could otherwise overlap, and both searches sent a download: the
// request followed only the second, the first was never imported (#82).
const starting = new Set();
async function startDownload(req, guid) {
  // before the try: a refused second start must not mark the running one as failed
  if (starting.has(req.id)) throw new UserError('already_requested', {}, 409);
  starting.add(req.id);
  try {
    await searchAndStart(req, guid);
    // Deleted while the search ran (it can take a minute): nothing would follow this download, it would
    // never be imported nor removed, and requesting the book again would download it a second time
    if (!state.requests.includes(req)) {
      if (req.download) await removeClientDownload(req.download).catch((e) => log('Removing download of a deleted request failed:', e.message));
      throw new UserError('not_found', {}, 404);
    }
  } catch (e) {
    if (stranded(req)) {
      markFailed(req, e.message);
      await save.requests();
    }
    throw e;
  } finally {
    starting.delete(req.id);
  }
}

/**
 * The book is stored with the request, and with it the release date Audible had then. Pre-order dates
 * move, so before waiting for one, Audible's current date is taken over. A failed lookup keeps the old one.
 */
async function refreshRelease(req) {
  req.releaseCheckedAt = new Date().toISOString();
  if (!req.book || req.book.manual || !req.asin) return;
  try {
    const b = await getBook(req.asin);
    if (b?.release && b.release !== req.book.release) req.book = { ...req.book, release: b.release };
  } catch { /* Audible unreachable or the book gone from the store: keep the stored date */ }
  const later = releaseLater(req.book);
  if (later && req.message?.code === 'not_released') req.message = msg('not_released', { date: new Date(later).toISOString().slice(0, 10) });
}

async function searchAndStart(req, guid) {
  guid = guid || req.chosenGuid || null;
  req.searchedAt = new Date().toISOString();
  // A pre-order has no release yet: wait for the release date instead of searching
  let later = !guid && releaseLater(req.book);
  if (later) {
    await refreshRelease(req);
    later = releaseLater(req.book);
  }
  if (later) {
    Object.assign(req, { status: 'not_found', progress: 0, release: null, download: null, eta: '', stalled: false, updatedAt: new Date().toISOString(),
      message: msg('not_released', { date: new Date(later).toISOString().slice(0, 10) }) });
    return;
  }
  if (chaptarrEnabled() && !guid) return handToChaptarr(req);
  // A finished download whose import failed (no permission, disk full) is still in its client: import it
  // from there. Adding the same release again only works where the client hands back the torrent it
  // already has (Transmission, Deluge) – qBittorrent drops the duplicate (a magnet gets 409), the new tag
  // never shows up and Retry ended in "not found in download client" every time (#239).
  if (req.status === 'failed' && req.message?.code === 'import_failed' && req.download && (!guid || guid === req.release?.guid)) {
    const st = await clientStatus(req.download).catch(() => null);
    if (st?.state === 'done') {
      Object.assign(req, { status: 'downloading', message: null, stalled: false, misses: 0, progressAt: Date.now(), updatedAt: new Date().toISOString() });
      log('Importing again from the download client:', req.book.title);
      return;
    }
  }
  const releases = await findReleases(req.book, req.searchTerm);
  // a release turned down in review is not picked again on its own (a person can still choose it)
  const turnedDown = new Set(req.rejectedGuids || []);
  const rel = guid ? releases.find((r) => r.guid === guid) : releases.find((r) => r.ok && !turnedDown.has(r.guid));
  const running = req.status === 'downloading' && req.download;
  // "Search again" on a stalled download has to try another release: sending the one that stalled again
  // only deletes what it already has and starts it over from 0 %
  if (running && !guid && rel && rel.guid === req.release?.guid) {
    const other = releases.find((r) => r.ok && r.guid !== rel.guid && !turnedDown.has(r.guid));
    if (!other) { req.message = msg('no_other_release'); return; }
    return searchAndStart(req, other.guid);
  }
  if (!rel) {
    // a running (e.g. stalled) download is kept when there is nothing better
    if (running) { req.message = releases.length ? msg('no_safe_match', { count: releases.length }) : msg('nothing_found'); return; }
    Object.assign(req, { progress: 0, release: null, nzo: null, download: null, eta: '', stalled: false, updatedAt: new Date().toISOString() });
    req.status = 'not_found';
    req.message = guid ? msg('chosen_gone') : releases.length ? msg('no_safe_match', { count: releases.length }) : msg('nothing_found');
    // the release picked with the request is gone: Retry searches normally instead of asking for it forever (#120)
    if (guid && guid === req.chosenGuid) req.chosenGuid = null;
    logWarn('No release:', req.book.title, releases.length ? `– ${releases.length} results, none a safe match` : '– nothing found on the indexers');
    return;
  }
  // replacing a stalled, running or failed download: remove the old one from its client first. A failed
  // torrent left in Transmission or Deluge was handed back as the "duplicate" of the same release, so
  // Retry took over the broken torrent and failed again at once (#90). A finished download whose
  // import failed stays: adding it again picks it up and imports it once more, without a new download.
  const broken = req.status === 'failed' && req.download && req.message?.code === 'download_failed';
  if (running || broken) await removeClientDownload(req.download).catch((e) => log('Removing old download failed:', e.message));
  const before = req.message;
  Object.assign(req, { progress: 0, message: null, release: null, nzo: null, download: null, misses: 0, eta: '', stalled: false, lastProgress: 0, progressAt: Date.now(), updatedAt: new Date().toISOString() });
  try {
    // a release from Chaptarr's indexers is downloaded and imported by Chaptarr (#28)
    req.download = rel.via === 'chaptarr' ? await chaptarrGrab(rel) : await startClientDownload(req, rel);
  } catch (e) {
    // a pre-order whose release could not be handed to the download client (client down) keeps its
    // "not released" mark: without it nextSearchAt() has nothing to go on and, with search again off,
    // the book is never searched again
    if (before?.code === 'not_released') req.message = before;
    throw e;
  }
  req.release = { title: rel.title, size: rel.size, guid: rel.guid, indexer: rel.indexer, protocol: rel.protocol || 'usenet' };
  req.status = 'downloading';
  // the pick is used once – "search again" on a stalled download must be free to choose another one
  req.chosenGuid = null;
  log('Downloading', req.book.title, '→', rel.title);
}

// ---------- Manual requests (books that are not, or no longer, in the Audible catalog) ----------
// They get an id in the shape of an ASIN, starting with "M" – real ASINs start with a digit (ISBN) or
// "B" – so book page, approval, release list and notifications work the same way.
export const isManualId = (id) => /^M[A-Z0-9]{9}$/.test(String(id || ''));
// the same list as the form in public/pages/manual.js: Turkish was offered there but fell back to the
// content language here, so its releases were all "wrong language" (#80)
const LANGS = ['english', 'german', 'french', 'italian', 'spanish', 'japanese', 'dutch', 'turkish'];

/** The book behind an id: from Audible, or the stored manual entry. */
export async function bookFor(asin) {
  if (!isManualId(asin)) {
    return getBook(asin).catch((e) => {
      // Gone from the store (delisted, or not sold in a newly chosen region): a request still has the
      // whole book, so its page and release list keep working (#131).
      const stored = e.code === 'book_not_found' && state.requests.find((x) => x.asin === asin && x.book?.title)?.book;
      if (stored) return stored;
      throw e;
    });
  }
  const r = state.requests.find((x) => x.asin === asin && x.book?.manual);
  if (!r) throw new UserError('book_not_found', {}, 404);
  return r.book;
}

function manualBook(input) {
  const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const title = clean(input.title, 200);
  const author = clean(input.author, 120);
  const narrator = clean(input.narrator, 120);
  if (!title) throw new UserError('manual_no_title');
  if (!author) throw new UserError('manual_no_author');
  const year = /^\d{4}$/.test(String(input.year || '').trim()) ? String(input.year).trim() : '';
  return {
    asin: 'M' + randomId(5).toUpperCase().slice(0, 9).padEnd(9, '0'), manual: true,
    title, subtitle: '', authors: [author], narrators: narrator ? [narrator] : [],
    requireNarrator: !!narrator && input.requireNarrator !== false,
    drama: input.kind === 'drama',
    minutes: 0, abridged: input.abridged === true, release: year ? `${year}-01-01` : '', series: [],
    cover: '', coverSmall: '', language: LANGS.includes(input.language) ? input.language : contentLanguage(),
    publisher: '', summary: clean(input.note, 500), genres: [], rating: null,
  };
}

/** Step 1 of a manual request: search the indexers, nothing is requested or downloaded yet. */
export async function searchManual(user, input = {}) {
  if (!user.permissions.request && user.role !== 'admin') throw new UserError('forbidden', {}, 403);
  const book = manualBook(input);
  needsOwnIndexer(user);
  return (await findReleases(book)).map(({ link, ...r }) => r);
}

/**
 * Searching Chaptarr's indexers adds the book and its author to Chaptarr. That is for those whose
 * requests go through without approval; anyone else gets what they got before Chaptarr was searched (#28).
 */
function needsOwnIndexer(user) {
  if (searchesChaptarr() && user.role !== 'admin' && !user.permissions.autoApprove) throw new UserError('indexer_not_configured');
}

/**
 * Step 2: request with the release the person picked. With auto-approve that release is downloaded
 * right away; otherwise the request waits for approval and approving downloads exactly that release.
 */
export async function createManualRequest(user, input = {}) {
  if (!user.permissions.request && user.role !== 'admin') throw new UserError('forbidden', {}, 403);
  const book = manualBook(input);
  const key = (b) => [b.title, b.authors[0], b.narrators[0] || '', b.abridged, !!b.drama].map((x) => norm(String(x))).join('|');
  const same = state.requests.find((r) => r.book?.manual && key(r.book) === key(book));
  if (same && !['declined', 'not_found', 'failed'].includes(same.status)) throw new UserError('already_requested', {}, 409);
  if (same) Object.assign(book, { asin: same.asin });
  const guid = input.guid ? String(input.guid) : null;
  // Waiting for approval: remember which release was picked, so the admin sees what they approve
  let chosen = null;
  const auto = user.role === 'admin' || user.permissions.autoApprove;
  if (guid && !auto) {
    needsOwnIndexer(user);
    const rel = (await findReleases(book)).find((r) => r.guid === guid);
    if (!rel) throw new UserError('chosen_gone', {}, 409);
    chosen = { title: rel.title, size: rel.size, indexer: rel.indexer, protocol: rel.protocol || 'usenet' };
  }
  const req = await submitRequest(user, book.asin, book, guid);
  if (chosen && req.status === 'pending') { req.chosen = chosen; await save.requests(); }
  return req;
}

/** New request by a user. Users without auto-approve create a pending request. */
export async function createRequest(user, asin) {
  if (!user.permissions.request && user.role !== 'admin') throw new UserError('forbidden', {}, 403);
  return submitRequest(user, asin, await bookFor(asin));
}

async function submitRequest(user, asin, book, guid = null) {
  let req = state.requests.find((r) => r.asin === asin);
  // A book that was removed from Audiobookshelf can be requested again, by a person: follows and reading
  // lists leave it alone (autoRequest), the copy may have been deleted on purpose (#124)
  const gone = !!req && req.status === 'available' && !!req.absId && removedCheck(await absItems())(req);
  if (req && !gone && !['declined', 'not_found', 'failed'].includes(req.status)) throw new UserError('already_requested', {}, 409);
  if (gone) for (const k of ['absId', 'path', 'download', 'linkScanned', 'linkRetryAt']) delete req[k];
  // An approved pre-order that is only waiting for its release date is not over: asking again would hand
  // it to someone else and drop the approval (#133). A "not found" request that is merely searched again
  // now and then can still be requested again – the book page offers that.
  if (req && req.status === 'not_found' && req.decidedBy && (releaseLater(req.book) || req.message?.code === 'not_released')) throw new UserError('already_requested', {}, 409);
  const now = new Date().toISOString();
  if (req) delete req.source;
  if (!req) {
    req = { id: randomId(5), asin, createdAt: now };
    state.requests.unshift(req);
  }
  // asking again for a declined, not found or failed book is a new request: today's date, nothing left over
  // from the old one (it was listed as months old and sorted far down under "newest first") (#122)
  Object.assign(req, { book, manual: !!book.manual, region: state.settings.general.region, requestedBy: user.id, decidedBy: null, createdAt: now, updatedAt: now, message: null, release: null, chosenGuid: guid,
    chosen: null, progress: 0, stalled: false, eta: '' });
  const auto = user.role === 'admin' || user.permissions.autoApprove;
  if (auto) {
    req.decidedBy = user.id;
    await startDownload(req, guid);
    if (req.status === 'not_found' && req.message?.code !== 'not_released') notify('failed', req, { reasonKey: 'not_found' });
  } else {
    req.status = 'pending';
    notify('pending', req);
  }
  await save.requests();
  return req;
}

/**
 * A request Spokarr makes on its own for a person (followed author or series, reading list). It goes
 * through the person's normal approval and is skipped when the book is already requested or owned.
 */
export async function autoRequest(user, asin, source) {
  // a disabled person can no longer sign in, and nothing is requested in their name either (#92)
  if (!user || user.disabled || (!user.permissions?.request && user.role !== 'admin')) return null;
  if (state.requests.some((r) => r.asin === asin)) return null;
  const book = await bookFor(asin);
  // already in the library – with title and author, so an item without ASIN is recognised too (#63).
  // An Audiobookshelf that has never answered throws here: the callers try again later instead of
  // requesting a book that may well be in the library (#285)
  const owned = (await statusResolver({ strict: true }))(book);
  if (owned?.state === 'available') return null;
  const req = await submitRequest(user, asin, book);
  req.source = source;
  await save.requests();
  log(`Requested automatically (${source}):`, book.title, 'for', user.username);
  return req;
}

/** Approve a pending request, retry one, or download a hand-picked release. */
export async function approveRequest(admin, id, guid) {
  const req = state.requests.find((r) => r.id === id);
  if (!req) throw new UserError('not_found', {}, 404);
  if (ACTIVE.includes(req.status) && !guid && !req.stalled) throw new UserError('already_requested', {}, 409);
  // an import is running: it finishes the request on its own and marks it available, so a release picked
  // now would be started in the download client and then never followed or imported
  if (req.status === 'processing') throw new UserError('already_requested', {}, 409);
  const wasPending = req.status === 'pending';
  req.decidedBy = admin.id;
  await startDownload(req, guid);
  if (req.status === 'downloading' && wasPending) notify('approved', req);
  if (req.status === 'not_found' && req.message?.code !== 'not_released') notify('failed', req, { reasonKey: 'not_found' });
  await save.requests();
  return req;
}
/** Hand-picked release for a book that has no request yet (admins / request managers). */
export async function requestWithRelease(user, asin, guid, term = '') {
  let req = state.requests.find((r) => r.asin === asin);
  if (!req) {
    req = { id: randomId(5), asin, createdAt: new Date().toISOString(), book: await bookFor(asin), requestedBy: user.id };
    state.requests.unshift(req);
  }
  // picked from a search with a term of its own: the release is only found again with that term
  if (term) req.searchTerm = term;
  else delete req.searchTerm;
  return approveRequest(user, req.id, guid);
}
export async function declineRequest(admin, id) {
  const req = state.requests.find((r) => r.id === id);
  if (!req) throw new UserError('not_found', {}, 404);
  // Only a request that still waits for a decision: not one another manager has just approved and is
  // being searched or downloaded (the download would keep running unfollowed) (#143)
  if (req.status !== 'pending' || starting.has(req.id)) throw new UserError('already_requested', {}, 409);
  Object.assign(req, { status: 'declined', decidedBy: admin.id, updatedAt: new Date().toISOString() });
  notify('declined', req);
  await save.requests();
  return req;
}

const JUNK = /\.(par2|nzb|sfv|srr|nfo|url|torrent|exe|lnk)$/i;
// files that make up an audiobook folder: audio, cover images, ebooks, cue sheets and metadata
const BOOK_FILE = /\.(mp3|m4b|m4a|aac|aax|flac|ogg|oga|opus|wma|wav|mp4|jpe?g|png|webp|gif|epub|pdf|mobi|azw3?|cue|json|opf|abs)$/i;

/** Hardlink (same disk, no extra space) or copy – used for torrents, which must keep seeding. */
async function linkOrCopy(src, dest) {
  const st = await fs.stat(src);
  if (st.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    for (const f of await fs.readdir(src)) await linkOrCopy(path.join(src, f), path.join(dest, f));
    return;
  }
  if (JUNK.test(src)) return;
  try { await fs.link(src, dest); } catch { await fs.copyFile(src, dest); }
}

/**
 * Removes the source after copying. On Unraid/NFS files sometimes stay open as
 * .fuse_hidden, so give the handle a few seconds and only warn if it persists.
 */
async function removeSource(p) {
  for (let i = 1; i <= 5; i++) {
    try { await fs.rm(p, { recursive: true, force: true }); return; }
    catch (e) {
      if (i === 5) { logWarn('Download source left behind (' + (e && e.code) + '): ' + p); return; }
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

/**
 * Many releases wrap the book in one more folder ("_", "[M4B] Author - Title"). Audiobookshelf would
 * take that inner folder as the item and miss metadata.json and the cover, so its content moves up.
 */
export async function flattenSingleFolder(dest) {
  for (let depth = 0; depth < 3; depth++) {
    // A stray file beside the wrapper (Thumbs.db, desktop.ini, "Downloaded from ….txt") is not part of
    // the book and must not keep it one folder too deep; only book files and folders count
    const entries = (await fs.readdir(dest, { withFileTypes: true }))
      .filter((e) => !JUNK.test(e.name) && !e.name.startsWith('.') && (e.isDirectory() || BOOK_FILE.test(e.name)));
    if (entries.length !== 1 || !entries[0].isDirectory()) return;
    // a temporary name first: the inner folder may hold an entry with its own name
    const inner = path.join(dest, `.spokarr-flatten-${Date.now()}`);
    await fs.rename(path.join(dest, entries[0].name), inner);
    for (const f of await fs.readdir(inner)) await fs.rename(path.join(inner, f), path.join(dest, f));
    await fs.rm(inner, { recursive: true, force: true });
    log('Flattened folder', entries[0].name);
  }
}

/**
 * Imported: the files are in the library now, so after a restart only the Audiobookshelf link is left to
 * do. That waits for the scan, so it happens in the background, not in the poll (#287).
 */
async function importDone(req) {
  req.status = 'available';
  req.message = absEnabled() ? msg('not_scanned_yet') : null;
  // retryUnlinked() counts its day from here
  req.updatedAt = new Date().toISOString();
  await save.requests();
  if (req.verify?.ok) imports.emit('verified', { id: req.id, path: req.path, asin: req.asin, region: req.verify.region, minutes: req.verify.measuredMin, approvedBy: req.verify.approvedBy || null });
  if (absEnabled()) {
    freshLinks.add(req.id); // notified after its link attempt
    linkRun ??= linkBooks().catch((e) => log('ABS link failed:', e.message)).finally(() => { linkRun = null; });
  } else notify('available', req);
}

/**
 * Library connectors listen here: 'verified' fires once a download that passed the gate, or that a person
 * approved in review, is in the library ({ id, path, asin, region, minutes, approvedBy }).
 */
export const imports = new EventEmitter();

/**
 * Runs the verification gate on a finished download. Returns true when it is held for review: it stays in
 * the download folder (outside the library, so no media server scans it) with the reasons on the request.
 */
async function heldForReview(req, storage, keep, check = verifyDownload) {
  if (!verifySettings().enabled) { req.verify = { ok: null, skipped: true, checkedAt: new Date().toISOString() }; return false; }
  const v = await check(req, storage);
  req.verify = v;
  if (v.ok) {
    log('Verified', req.book.title, `– ${v.measuredMin} of ${v.expectedMin} min (${v.diffPct}%), narrator ${v.narrator}`);
    return false;
  }
  const codes = v.reasons.map((r) => r.code).join(', ');
  Object.assign(req, { status: 'review', held: { path: storage, keep }, progress: 100, message: msg('held_for_review', { reasons: codes }), updatedAt: new Date().toISOString() });
  await save.requests();
  logWarn('Held for review:', req.book.title, '–', JSON.stringify(v.reasons));
  notify('failed', req, { reasonKey: 'held_for_review', detail: codes });
  return true;
}

const heldRequest = (id) => {
  const req = state.requests.find((r) => r.id === id);
  if (!req) throw new UserError('not_found', {}, 404);
  if (req.status !== 'review' || !req.held?.path) throw new UserError('not_in_review', {}, 409);
  return req;
};

/** A person looked at a held download and lets it into the library as it is. */
export async function approveHeld(admin, id) {
  const req = heldRequest(id);
  const { path: storage, keep } = req.held;
  if (!fss.existsSync(storage)) throw new UserError('held_files_gone', {}, 409);
  req.status = 'processing';
  try {
    await importDownload(req, storage, keep);
  } catch (e) {
    req.status = 'review';
    await save.requests();
    throw e;
  }
  delete req.held;
  req.verify = { ...req.verify, approvedBy: admin.id, approvedAt: new Date().toISOString() };
  log('Approved in review:', req.book.title, 'by', admin.username);
  await importDone(req);
  return req;
}

/** Runs the checks again (Audible was unreachable, the tolerance was changed): imported if they pass now. */
export async function recheckHeld(admin, id, check = verifyDownload) {
  const req = heldRequest(id);
  const { path: storage, keep } = req.held;
  const v = await check(req, storage);
  req.verify = v;
  if (!v.ok) {
    req.message = msg('held_for_review', { reasons: v.reasons.map((r) => r.code).join(', ') });
    req.updatedAt = new Date().toISOString();
    await save.requests();
    return req;
  }
  return approveHeld(admin, id).then((r) => { r.verify = { ...v, approvedBy: null }; return r; });
}

/**
 * Turns a held download down: its files are deleted (a torrent is removed from its client with them), the
 * release is not picked automatically again, and the request is "failed", so "Retry" searches for another.
 */
export async function rejectHeld(admin, id) {
  const req = heldRequest(id);
  const { path: storage, keep } = req.held;
  // out of the client (a torrent with its files, a usenet job from the history), then the files themselves
  await removeClientDownload(req.download).catch((e) => log('Removing rejected download failed:', e.message));
  if (!keep) await removeSource(storage);
  if (req.release?.guid) req.rejectedGuids = [...new Set([...(req.rejectedGuids || []), req.release.guid])].slice(-20);
  const why = (req.verify?.reasons || []).map((r) => r.code).join(', ');
  Object.assign(req, { status: 'failed', download: null, progress: 0, message: msg('rejected_in_review', { reasons: why }), updatedAt: new Date().toISOString() });
  delete req.held;
  log('Rejected in review:', req.book.title, 'by', admin.username, '–', req.release?.title || '');
  await save.requests();
  return req;
}

async function importDownload(req, storage, keepSource) {
  const book = req.book;
  const authors = realAuthors(book.authors);
  // folder names within the 255-byte limit, with room for a " (12)" suffix
  const author = fitBytes(safeName(authors[0] || 'Unknown'), 240);
  const title = fitBytes(safeName(cleanTitle(book.title)), 240);
  let dest = path.join(LIBRARY_DIR, author, title);
  for (let i = 2; fss.existsSync(dest); i++) dest = path.join(LIBRARY_DIR, author, `${title} (${i})`);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  if (keepSource) {
    // a single-file torrent becomes a folder with that file
    const st = await fs.stat(storage);
    if (st.isDirectory()) await linkOrCopy(storage, dest);
    else { await fs.mkdir(dest, { recursive: true }); await linkOrCopy(storage, path.join(dest, path.basename(storage))); }
  } else {
    try {
      // SABnzbd reports a job that unpacks to a single file as that file, not the job folder.
      // Renaming it to dest would leave a file where the book folder belongs, so it moves into
      // the folder instead, as in the keepSource and EXDEV paths.
      if ((await fs.stat(storage)).isDirectory()) await fs.rename(storage, dest);
      else {
        await fs.mkdir(dest, { recursive: true });
        await fs.rename(storage, path.join(dest, path.basename(storage)));
        // the job folder is empty now; rmdir only removes it if nothing else is left
        await fs.rmdir(path.dirname(storage)).catch(() => {});
      }
    } catch (e) {
      // Downloads and library are two separate NFS exports, so rename() fails
      // with EXDEV. Copy the content and remove the source afterwards.
      if (!e || e.code !== 'EXDEV') throw e;
      const st = await fs.stat(storage);
      if (st.isDirectory()) await linkOrCopy(storage, dest);
      else { await fs.mkdir(dest, { recursive: true }); await linkOrCopy(storage, path.join(dest, path.basename(storage))); }
      await removeSource(storage);
      // a job that unpacked to a single file leaves its folder empty, as on the rename path above
      if (!st.isDirectory()) await fs.rmdir(path.dirname(storage)).catch(() => {});
    }
  }
  await flattenSingleFolder(dest);
  // after flattening: a release wrapped in one folder has its .par2/.sfv/.nfo inside that folder (#65)
  if (!keepSource) {
    for (const f of await fs.readdir(dest)) {
      if (JUNK.test(f)) await fs.rm(path.join(dest, f), { force: true });
    }
  }
  // Audiobookshelf metadata file, read on scan
  const meta = {
    title: libraryTitle(book.title), subtitle: book.subtitle || null, authors, narrators: book.narrators,
    series: book.series.map((s) => (s.seq ? `${s.title} #${s.seq}` : s.title)), genres: book.genres,
    publishedYear: (book.release || '').slice(0, 4) || null, publisher: book.publisher || null,
    description: book.summary || null, asin: book.manual ? null : book.asin, language: book.language || null,
    abridged: book.abridged, explicit: false, tags: [], chapters: [],
  };
  // The files are in the library now. Remember where, so a restart during the steps below (metadata,
  // the cover download) does not import them once more: the moved source is gone (import fails), a
  // torrent would be linked a second time into "Title (2)" (#145)
  req.path = dest;
  await save.requests();
  // A torrent's own metadata.json is a hardlink to the seeding file: writing into it would change the
  // torrent's data on disk (bad pieces, a recheck finds it incomplete). A new file is written instead (#96)
  await fs.rm(path.join(dest, 'metadata.json'), { force: true });
  await fs.writeFile(path.join(dest, 'metadata.json'), JSON.stringify(meta, null, 2));
  if (book.cover && !fss.existsSync(path.join(dest, 'cover.jpg'))) {
    try {
      const r = await fetch(book.cover, { signal: AbortSignal.timeout(20000) });
      if (r.ok) await fs.writeFile(path.join(dest, 'cover.jpg'), Buffer.from(await r.arrayBuffer()));
    } catch { /* cover is optional */ }
  }
  req.path = dest;
  log('Imported', dest);
}

/**
 * Whether a link that began at `dir` still belongs to the request. Linking runs beside poll() and the
 * API (#287): a request deleted meanwhile is left alone, and one downloaded again ("Title (2)") is linked
 * by the run for its new import – this one would find the old item and keep the new one unlinked.
 */
const linkCurrent = (req, dir) => req.status === 'available' && req.path === dir && state.requests.includes(req);

async function linkInAbs(req, tries = 24, { scan = true } = {}) {
  if (!absEnabled()) return true;
  const dir = req.path;
  const absPath = path.join(state.settings.abs.libraryMount || LIBRARY_DIR, path.relative(LIBRARY_DIR, dir));
  if (scan) await absScan(absPath);
  // Silo: no match (it takes the ASIN from the tags or folder name, not from the call) and no tags (not stored)
  const silo = await absServerKind().catch(() => 'abs') === 'silo';
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    if (!linkCurrent(req, dir)) return false;
    uncache('abs:items');
    // a list from after the scan, not the last one kept for page views (#285)
    const items = await absItems({ fresh: true });
    if (!linkCurrent(req, dir)) return false;
    // Chaptarr's folder names can differ in detail from what Spokarr expects: fall back to the last two
    // parts of the path (Author/Title). Only for Chaptarr: Spokarr knows the exact folder of its own
    // imports, and before ABS has scanned it, another folder with the same Author/Title (an older
    // edition, another library folder) was taken and its metadata overwritten by the match (#98)
    const tail = req.download?.client === 'chaptarr' ? req.path.split('/').filter(Boolean).slice(-2).join('/') : '';
    const item = items.find((x) => x.path === absPath) || (tail.includes('/') ? items.find((x) => String(x.path || '').endsWith('/' + tail)) : null);
    if (item) {
      req.absId = item.id;
      // A manual book is exactly the edition that is no longer on Audible: matching it would overwrite
      // narrator and runtime with the current edition, so its own metadata.json stays authoritative.
      if (!req.book?.manual && !silo) await absMatch(item.id, req.asin, region().abs).catch(() => false);
      if (!linkCurrent(req, dir)) return false;
      // the region the gate found the book in: a UK ASIN is not on the US store
      const chapterRegion = req.verify?.region || state.settings.general.region;
      const chapters = await absImproveChapters(item.id, req.book?.manual ? null : req.asin, chapterRegion).catch((e) => `error ${e.message}`);
      if (chapters !== 'kept') (String(chapters).startsWith('error') ? logWarn : log)('Chapters', req.book.title, '→', chapters);
      if (!linkCurrent(req, dir)) return false;
      const u = state.users.find((x) => x.id === req.requestedBy);
      if (u && state.settings.general.tagRequester && !silo) {
        await absAddTags(item.id, [`Requested by ${u.username}`]).catch((e) => log('Tagging failed:', e.message));
      }
      uncache('abs:items');
      return true;
    }
  }
  return false;
}

/**
 * Linking a book in Audiobookshelf waits for its scan: up to 24 × 5 s after an import, 10 s for each
 * retry. Inside poll() that held up the progress, imports and failure checks of every other download
 * for minutes, so it runs here in the background, one book at a time (#287). A book that a restart
 * cuts off is "available" with "not scanned yet" on disk, so retryUnlinked() picks it up again.
 */
const freshLinks = new Set();
let linkRun = null;
async function linkBooks() {
  for (;;) {
    // as before in poll(): earlier books first, a fresh import that is not found yet is retried on the next run
    await retryUnlinked();
    for (const id of freshLinks) {
      freshLinks.delete(id);
      const req = state.requests.find((r) => r.id === id);
      // downloaded again or removed in the meantime
      if (!req || req.status !== 'available' || req.absId || !req.path) continue;
      const dir = req.path;
      try {
        if (await linkInAbs(req) && linkCurrent(req, dir)) {
          req.message = null;
          await save.requests();
        }
      } catch (e) { log('ABS link failed:', req.book?.title, e.message); }
      // as before: the notice comes once the link was tried, so the book can be found in Audiobookshelf.
      // Kept in memory only: a restart before this point loses it (#287). None for a deleted request, and
      // a copy downloaded again is announced by the run for its own import
      if (linkCurrent(req, dir)) notify('available', req);
    }
    if (!freshLinks.size) return;
  }
}
/** The running link job, for tests: resolves once every queued book had its turn. */
export const linking = () => linkRun || Promise.resolve();

/**
 * A book Audiobookshelf had not scanned within two minutes is looked for again every 10 minutes for a
 * day, so the ABS match, the chapters and the "Requested by" tag still happen after a slow scan.
 */
async function retryUnlinked() {
  const now = Date.now();
  for (const req of state.requests) {
    if (req.status !== 'available' || req.absId || !req.path || req.message?.code !== 'not_scanned_yet') continue;
    if (freshLinks.has(req.id)) continue; // its first link after the import is still queued
    const since = Date.parse(req.updatedAt || '') || now;
    if (now - since > 24 * 3600e3) continue;
    if (req.linkRetryAt && now - req.linkRetryAt < 10 * 60e3) continue;
    req.linkRetryAt = now;
    try {
      // One library scan on the first retry: the import's own scan may have failed while Audiobookshelf was
      // restarting (#61), and without a folder watcher nothing else would find the book. After that only
      // the item list is read again – a full scan every 10 minutes for a day was a heavy load on
      // large libraries for a book whose path never matches (#67)
      const scan = !req.linkScanned;
      req.linkScanned = true;
      if (await linkInAbs(req, 2, { scan })) {
        req.message = null;
        delete req.linkRetryAt;
        delete req.linkScanned;
        log('Linked in Audiobookshelf after a later scan:', req.book.title);
        await save.requests();
      }
    } catch (e) { log('ABS link retry failed:', req.book.title, e.message); }
  }
}

/**
 * Requests that a restart cut off mid-way, or that older versions left stranded. "processing" is only
 * ever set within one poll, so on the first poll after a start it means the import was interrupted.
 * Returns whether anything changed.
 */
export function recoverInterrupted() {
  let changed = false;
  const now = new Date().toISOString();
  for (const req of state.requests) {
    if (req.status === 'processing') {
      changed = true;
      // imported already: retryUnlinked() links it in Audiobookshelf
      if (req.path) Object.assign(req, { status: 'available', message: msg('not_scanned_yet'), updatedAt: now });
      // otherwise ask the client again; a finished download is imported once more
      else if (req.download) Object.assign(req, { status: 'downloading', message: null, updatedAt: now });
      else markFailed(req, 'interrupted by a restart');
      log('Interrupted import picked up again:', req.book?.title, '→', req.status);
    } else if (stranded(req)) {
      changed = true;
      markFailed(req, req.status ? 'no download in the client' : 'the request could not be started');
      log('Stranded request marked as failed:', req.book?.title);
    }
    // linkInAbs() sets absId as soon as Audiobookshelf lists the item, then matches, fixes the chapters and
    // tags it. A restart in between left absId saved with "not scanned yet", and retryUnlinked() skips a
    // request with absId: the match and tag never came. Without it the link is done again (#291)
    if (req.status === 'available' && req.absId && req.path && req.message?.code === 'not_scanned_yet') {
      changed = true;
      delete req.absId;
      log('Interrupted Audiobookshelf link picked up again:', req.book?.title);
    }
  }
  return changed;
}

// the client did not answer at all (not: answered with an error such as a bad API key)
const unreachable = (e) => /_unreachable$/.test(e?.code || '') || e?.name === 'TimeoutError' || e?.name === 'AbortError'
  || (e instanceof TypeError && /fetch failed/i.test(e.message));

// when poll() last looked at each running download (in memory: a restart counts as a gap)
const lastLook = new Map();
// the progress of each download as last written to requests.json
const savedProgress = new Map();
/** For tests: the requests whose saved progress is remembered. */
export const savedProgressIds = () => [...savedProgress.keys()];
// what of a download is worth a write of requests.json; progress, eta and the stall clock are not (#288)
const persisted = (r) => JSON.stringify([r.status, r.message, r.path, r.absId, r.stalled, r.download, r.linkRetryAt]);
let recovered = false;
let polling = false;
let retryRun = null;
export async function poll() {
  if (polling) return;
  polling = true;
  // requests.json is 4 MB with 2,000 requests: rewritten every 15 s while anything downloads, it wore
  // out SD cards and SSDs. Written only when something worth keeping changed (#288)
  let dirty = false;
  try {
    for (const req of state.requests) {
      // requests from 0.2.x only knew SABnzbd
      if (req.status === 'downloading' && req.nzo && !req.download) { req.download = { client: 'sab', ref: req.nzo }; dirty = true; }
    }
    if (!recovered) {
      recovered = true;
      if (recoverInterrupted()) await save.requests();
    }
    linkRun ??= linkBooks().catch((e) => log('ABS link failed:', e.message)).finally(() => { linkRun = null; });
    // in the background: one slow or unreachable indexer (30-45 s per query, up to 5 searches) held up
    // the status of every download for minutes, so finished downloads waited to be imported (#84)
    retryRun ??= retrySearches().catch((e) => log('Search again failed:', e.message)).finally(() => { retryRun = null; });
    const active = state.requests.filter((r) => r.status === 'downloading' && r.download);
    // a download that left `active` was compared at the end of the poll where it finished (or deleted):
    // its entry goes now, before the early return below, so finished and deleted requests do not pile up
    for (const id of savedProgress.keys()) if (!active.some((r) => r.id === id)) savedProgress.delete(id);
    for (const req of active) if (!savedProgress.has(req.id)) savedProgress.set(req.id, req.progress || 0);
    const before = new Map(active.map((r) => [r.id, persisted(r)]));
    if (!active.length) return;
    // a client that is off or drops packets cost its full timeout (SABnzbd 15 s) once per download, one
    // after another: 150 downloads held up the poll – and every other client's finished downloads – for
    // over half an hour. After one such failure its other downloads wait for the next poll (#283)
    const down = new Set();
    for (const req of active) {
      if (down.has(req.download.client)) continue;
      let st;
      try { st = await clientStatus(req.download); } catch (e) {
        if (unreachable(e)) {
          down.add(req.download.client);
          log('Download status failed:', CLIENT_NAMES[req.download.client] || req.download.client, 'cannot be reached, its downloads are checked on the next poll:', e.message);
        } else log('Download status failed:', req.book.title, e.message);
        continue;
      }
      if (st.state === 'downloading') {
        const now = Date.now();
        // Spokarr was stopped or the host slept: time without a look is not time without progress, so the
        // stall clock starts again instead of raising a false "stalled" alert on the first poll back
        const seen = lastLook.get(req.id);
        lastLook.set(req.id, now);
        if (seen === undefined || now - seen > 10 * 60e3) req.progressAt = now;
        req.progress = st.progress || 0;
        req.eta = st.eta || '';
        req.misses = 0;
        // stall detection: no progress for the configured hours while the client is actually trying
        if (!req.progressAt || st.paused || st.queued || req.progress > (req.lastProgress ?? -1)) {
          req.lastProgress = req.progress;
          req.progressAt = now;
          req.stalled = false;
        }
        const hours = Number(state.settings.general.stallHours) || 6;
        if (!req.stalled && now - req.progressAt > hours * 3600e3) {
          req.stalled = true;
          notify('stalled', req, { hours });
          logWarn('Download stalled:', req.book.title);
        }
        req.message = req.stalled ? msg('stalled', { hours })
          // (a release picked from Chaptarr's indexers is already grabbed: Chaptarr is not searching, #28)
          : st.waiting ? (req.release?.guid ? null : msg('chaptarr_waiting'))
          : st.paused ? msg('paused') : st.message ? msg('client_status', { client: CLIENT_NAMES[req.download?.client] || 'SABnzbd', status: st.message }) : null;
        continue;
      }
      if (st.state === 'missing') {
        // a torrent added by URL takes a moment to show up; give up after about five minutes
        req.misses = (req.misses || 0) + 1;
        if (req.misses > 20) {
          req.status = 'failed';
          req.stalled = false;
          req.message = msg('download_failed', { error: 'not found in download client' });
          notify('failed', req, { reasonKey: 'download_failed', detail: 'not found in download client' });
        }
        continue;
      }
      if (st.state === 'failed') {
        req.status = 'failed';
        req.stalled = false;
        req.message = msg('download_failed', { error: st.message || '' });
        notify('failed', req, { reasonKey: 'download_failed', detail: st.message || '' });
      } else if (st.state === 'done') {
        req.status = 'processing';
        req.progress = 100;
        // a stalled download that finished after all: no "Stalled" badge and no "Search again" on a book in the library
        req.stalled = false;
        // a path left from an earlier import would make recoverInterrupted() skip this one
        delete req.path;
        // and the Audiobookshelf item of an earlier copy (a re-download) would keep the new one from
        // being linked when Audiobookshelf scans it later
        delete req.absId;
        delete req.linkRetryAt;
        await save.requests();
        try {
          // Chaptarr imports on its own – the book is already in the library
          if (st.imported) req.path = st.path;
          // the verification gate: a download that has not shown it is the requested recording waits
          // for review where it is, outside the library
          else if (await heldForReview(req, st.path, !!st.keep)) continue;
          else await importDownload(req, st.path, !!st.keep);
          await importDone(req);
        } catch (e) {
          req.status = 'failed';
          req.message = msg('import_failed', { error: e.message });
          notify('failed', req, { reasonKey: 'import_failed', detail: e.message });
          log('Import failed', req.book.title, e);
        }
      }
      req.updatedAt = new Date().toISOString();
    }
    // progress counts once it moved by a percentage point; the API serves it from memory meanwhile
    if (active.some((r) => persisted(r) !== before.get(r.id) || Math.abs((r.progress || 0) - savedProgress.get(r.id)) >= 1)) dirty = true;
    if (dirty) {
      await save.requests();
      for (const req of active) savedProgress.set(req.id, req.progress || 0);
    }
  } catch (e) {
    log('Download sync failed:', e.message);
  } finally {
    polling = false;
  }
}
