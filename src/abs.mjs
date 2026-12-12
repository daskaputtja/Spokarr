// Audiobookshelf: sign-in, library status, scan, match and tags
import { state } from './store.mjs';
import { cached, cleanTitle, fetchJson, firstAuthor, log, norm, trimUrl, uncache, UserError } from './util.mjs';

const cfg = () => state.settings.abs;
export const absEnabled = () => !!(cfg().url && cfg().apiKey);
const headers = (key = cfg().apiKey) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });

/** Checks that a URL points to an Audiobookshelf server. */
export async function absStatus(url) {
  const u = trimUrl(url);
  if (!/^https?:\/\//.test(u)) throw new UserError('abs_invalid_url');
  const d = await fetchJson(`${u}/status`, {}, 10000).catch(() => { throw new UserError('abs_unreachable', { url: u }); });
  if (d.app !== 'audiobookshelf') throw new UserError('abs_not_abs', { url: u });
  return { version: d.serverVersion, initialized: d.isInit };
}

/** Signs a user in against Audiobookshelf. Returns the ABS user and a token valid for that user. */
export async function absLogin(username, password, url = cfg().url) {
  if (!url) throw new UserError('abs_not_configured', {}, 503);
  let r;
  try {
    r = await fetch(`${trimUrl(url)}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new UserError('abs_unreachable', { url }, 503);
  }
  if (r.status === 401 || r.status === 403) throw new UserError('login_failed', {}, 401);
  if (r.status === 429) throw new UserError('login_rate_limited', {}, 429);
  if (!r.ok) throw new UserError('abs_error', { status: r.status }, 502);
  const d = await r.json();
  const u = d.user;
  if (!u?.id) throw new UserError('abs_error', { status: 'no user' }, 502);
  if (u.isActive === false || u.isLocked) throw new UserError('login_disabled', {}, 403);
  return {
    user: { id: u.id, username: u.username, type: u.type, email: u.email || null },
    token: u.accessToken || u.token || null,
  };
}

/** Creates a permanent API key for Spokarr, using the token of an ABS admin (first setup). */
export async function absCreateApiKey(token, userId, url = cfg().url) {
  const r = await fetch(`${trimUrl(url)}/api/api-keys`, {
    method: 'POST', headers: headers(token),
    body: JSON.stringify({ name: 'Spokarr', isActive: true, userId }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) return null; // Audiobookshelf before 2.26 has no API keys – the admin can paste a token in the settings
  const d = await r.json();
  return d.apiKey?.apiKey || null;
}

export async function absLibraries(url = cfg().url, key = cfg().apiKey) {
  const d = await fetchJson(`${trimUrl(url)}/api/libraries`, { headers: headers(key) }, 10000)
    .catch((e) => { throw new UserError(e.status === 401 ? 'abs_bad_key' : 'abs_unreachable', { url }); });
  return (d.libraries || []).map((l) => ({
    id: l.id, name: l.name, mediaType: l.mediaType, folders: (l.folders || []).map((f) => f.fullPath),
  }));
}
export async function absUsers() {
  const d = await fetchJson(`${cfg().url}/api/users`, { headers: headers() }, 10000);
  return (d.users || []).map((u) => ({ id: u.id, username: u.username, email: u.email || '', type: u.type, isActive: u.isActive !== false }));
}

/**
 * Creates a normal Audiobookshelf user (invite links). Needs an API key of an ABS admin – the key
 * Spokarr creates during the first setup belongs to the owner and has these rights.
 */
export async function absCreateUser(username, password) {
  if (!absEnabled()) throw new UserError('abs_not_configured', {}, 503);
  let r;
  try {
    r = await fetch(`${trimUrl(cfg().url)}/api/users`, {
      method: 'POST', headers: headers(),
      body: JSON.stringify({
        username, password, type: 'user', isActive: true,
        permissions: { download: true, update: false, delete: false, upload: false, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true },
        librariesAccessible: [], itemTagsSelected: [],
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new UserError('abs_unreachable', { url: cfg().url }, 503);
  }
  const body = await r.text();
  if (r.status === 401 || r.status === 403) throw new UserError('abs_no_admin', {}, 502);
  if (!r.ok) {
    if (/taken|exists/i.test(body)) throw new UserError('invite_username_taken', {}, 409);
    throw new UserError('abs_error', { status: r.status }, 502);
  }
  let d = {};
  try { d = JSON.parse(body); } catch { /* checked below */ }
  if (!d.user?.id) throw new UserError('abs_error', { status: 'no user' }, 502);
  return { id: d.user.id, username: d.user.username, type: d.user.type };
}

async function libraryId() {
  if (cfg().libraryId) return cfg().libraryId;
  const books = (await absLibraries()).filter((l) => l.mediaType === 'book');
  // No library chosen: the one Spokarr imports into (its folder holds the library mount), not just
  // the first book library – an "E-Books" library listed first would get every check and scan
  const trim = (x) => String(x || '').replace(/[\\/]+$/, '');
  const mount = trim(cfg().libraryMount);
  const holds = (l) => mount && l.folders.some((f) => mount === trim(f) || mount.startsWith(trim(f) + '/'));
  return (books.find(holds) || books[0])?.id || '';
}

/** Plausible person name – keeps library folders like "!! Sorted" or "01 Hörbücher" out. */
const looksLikeName = (s) => /^\p{L}[\p{L}\p{N}.,'’&-]*(\s+[\p{L}\p{N}.,'’&-]+){0,4}$/u.test(s)
  && String(s).trim().length >= 3;

/**
 * Author from the folder name when ABS has no metadata. Two layouts are in use:
 * "Author - Series - Title" in one folder, and "Author/Title" (the layout Spokarr itself creates on
 * import), where the last folder is the title and the author is its parent.
 */
export const authorFromPath = (p) => {
  const segs = String(p || '').split('/').map((s) => s.trim()).filter(Boolean);
  const last = segs[segs.length - 1] || '';
  const [first] = last.split(' - ');
  if (last.includes(' - ') && looksLikeName(first.trim())) return firstAuthor(first.trim());
  const parent = segs[segs.length - 2] || '';
  return looksLikeName(parent) ? firstAuthor(parent) : '';
};

// Last list Audiobookshelf answered, per server and library. A refresh that fails (a big library that
// takes too long, a restart) keeps using it: an empty list meant "nothing is owned", so book pages
// offered owned books and follows and reading lists requested them again (#285)
let lastGood = null;
// Last failed fetch: for a minute nobody asks again, so a hung Audiobookshelf costs one wait a minute,
// not one per page view (#285)
let failed = null;
const LIST_TTL = 60e3;
const PAGE_WAIT = 20e3;

// the mount picks the library when none is chosen (libraryId), so a new one is another library
const source = () => `${cfg().url}|${cfg().libraryId}|${cfg().libraryMount}`;

/** Whether Audiobookshelf has answered with the list of the library set up now (it may be minutes old). */
export const absListKnown = () => lastGood?.from === source();

/**
 * One shared fetch of the whole library; callers that come while it runs get the same one. Cached per
 * source: a fetch still running when the settings change belongs to the old library, and callers after
 * the change must not join it (#285). uncache('abs:items') and uncache('abs:') still clear it.
 */
function loadItems(from) {
  const url = cfg().url;
  return cached(`abs:items:${from}`, LIST_TTL, async () => {
    try {
      const lib = await libraryId();
      // The whole library in one answer: on a big library on a slow disk Audiobookshelf needs well over
      // the usual 20 s. Page views do not wait for it that long, see absItems (#285)
      const d = await fetchJson(`${url}/api/libraries/${lib}/items?limit=0&minified=1`, { headers: headers() }, 60000);
      // Only playable audiobooks count as owned: an item that is only an ebook (no audio files), or whose
      // folder is gone (Audiobookshelf keeps it as "missing" until it is cleaned up), is not the audiobook.
      // Fields an older Audiobookshelf does not send are not held against the item.
      const playable = (i) => !i.isMissing && !i.isInvalid && (i.media?.numAudioFiles ?? i.media?.numTracks ?? 1) > 0;
      const items = (d.results || []).filter(playable).map((i) => ({
        id: i.id, path: i.path,
        asin: i.media?.metadata?.asin || '',
        key: norm(cleanTitle(i.media?.metadata?.title || '')),
        author: norm(firstAuthor(i.media?.metadata?.authorName) || i.media?.metadata?.authors?.[0]?.name || authorFromPath(i.path)),
      }));
      // an answer for a library that is no longer configured does not replace the current one's
      if (from === source()) { lastGood = { from, items }; failed = null; }
      return items;
    } catch (e) {
      if (from === source()) failed = { from, at: Date.now(), error: e };
      log('Audiobookshelf unreachable:', e.message);
      throw e;
    }
  });
}

/**
 * Playable items of the library. With a last good list nobody waits: it is returned at once and
 * refreshed in the background. Without one, a page waits at most 20 s and then gets an empty list;
 * `strict` callers (automatic requests, in the background) wait for the answer and throw if there is
 * none – the library is unknown, not empty. `fresh` (linkInAbs after a scan, looking for the imported
 * book) waits for a new list, up to 20 s, unless the last fetch failed less than a minute ago.
 */
export async function absItems({ strict = false, fresh = false } = {}) {
  if (!absEnabled()) return [];
  const from = source();
  const good = lastGood?.from === from ? lastGood.items : null;
  const fallback = (e) => {
    if (good) return good;
    if (strict) throw e;
    return [];
  };
  if (failed?.from === from && Date.now() - failed.at < LIST_TTL) return fallback(failed.error);
  const load = loadItems(from);
  load.catch(() => {}); // a background refresh: its failure is logged in loadItems
  // only an explicit `fresh` waits while a good list exists: a page view never does, even right after
  // someone cleared the cache (#285)
  if (good && (strict || !fresh)) return good;
  if (strict) return load.catch(fallback);
  // the fetch goes on after the wait and fills the cache when it lands
  let timer;
  const wait = new Promise((r) => { timer = setTimeout(r, PAGE_WAIT, null); });
  const items = await Promise.race([load.catch(() => null), wait]).finally(() => clearTimeout(timer));
  return items ?? fallback();
}

/**
 * Asks Audiobookshelf to scan the library. Never throws: it runs right after an import, when the
 * files are already in the library. An Audiobookshelf that was restarting failed the whole import
 * ("fetch failed"), and retrying it downloaded the book again (#61).
 * A plain scan, not a forced one: it finds the new folder and reads its metadata.json all the same,
 * while a forced scan re-reads the metadata.json of every book in the library and so undoes the
 * chapters, the Audible match and the edits made in Audiobookshelf since (#237).
 */
export async function absScan(serverPath = '') {
  try {
    // Silo can scan one folder: the new book is found without walking the whole library
    if (serverPath && siloUrl() && await absServerKind().catch(() => 'abs') === 'silo') {
      const r = await fetch(`${siloUrl()}/api/v2/scan`, {
        method: 'POST', headers: headers(), body: JSON.stringify({ path: serverPath }), signal: AbortSignal.timeout(15000),
      }).catch((e) => ({ ok: false, status: e.message }));
      if (r.ok) return true;
      log('Silo folder scan failed (', r.status, '), scanning the library instead');
    }
    const lib = await libraryId();
    const r = await fetch(`${cfg().url}/api/libraries/${lib}/scan`, { method: 'POST', headers: headers(), signal: AbortSignal.timeout(15000) });
    return r.ok;
  } catch (e) {
    log('Audiobookshelf scan failed:', e.message);
    return false;
  } finally {
    uncache('abs:items');
  }
}

// ---------- Silo ----------
// Silo (siloserver.org) serves the Audiobookshelf API on a port of its own, for Audiobookshelf apps. It
// says so in the sign-in payload ("Source": "silo"), which a real Audiobookshelf fills with how it was
// installed (docker, debian, ...). Three calls behave differently there: a match ignores the provider
// and ASIN it is given (Silo matches by the ASIN in the tags or the folder name), tags are not stored,
// and the chapter search never finds anything. Silo's own API (another port) can scan a single folder.
const siloUrl = () => trimUrl(cfg().siloUrl || '');

/** 'silo' or 'abs'. A failed check is not remembered, so the next call asks again. */
export async function absServerKind(url = cfg().url, key = cfg().apiKey) {
  if (!url || !key) return 'abs';
  return cached(`abs:kind:${trimUrl(url)}`, 10 * 60 * 1000, async () => {
    const d = await fetchJson(`${trimUrl(url)}/api/authorize`, { method: 'POST', headers: headers(key) }, 10000);
    return d?.Source === 'silo' ? 'silo' : 'abs';
  });
}

/** Silo's own API answers on the address given for folder scans (with the same key). */
export async function siloCheck(url, key = cfg().apiKey) {
  const u = trimUrl(url);
  if (!/^https?:\/\//.test(u)) throw new UserError('abs_invalid_url');
  const d = await fetchJson(`${u}/api/v2/scan/capabilities`, { headers: headers(key) }, 10000)
    .catch((e) => { throw new UserError(e.status === 401 || e.status === 403 ? 'abs_bad_key' : 'abs_unreachable', { url: u }); });
  return !!d;
}

export async function absMatch(itemId, asin, provider) {
  const r = await fetch(`${cfg().url}/api/items/${itemId}/match`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ provider, asin, overrideDefaults: true }),
  });
  return r.ok;
}
export async function absAddTags(itemId, tags) {
  const item = await fetchJson(`${cfg().url}/api/items/${itemId}`, { headers: headers() });
  const merged = [...new Set([...(item.media?.tags || []), ...tags])];
  const r = await fetch(`${cfg().url}/api/items/${itemId}/media`, {
    method: 'PATCH', headers: headers(), body: JSON.stringify({ tags: merged }),
  });
  return r.ok;
}

// ---------- Chapters ----------
const AUDNEXUS = 'https://api.audnex.us';
/**
 * Audible's chapters for an ASIN: through Audiobookshelf, which asks Audnexus. Silo has no chapter
 * source, so with Silo Spokarr asks Audnexus itself, in the region the book was verified in.
 */
async function audibleChapters(asin, region) {
  const q = `asin=${encodeURIComponent(asin)}&region=${encodeURIComponent(region)}`;
  if (await absServerKind().catch(() => 'abs') === 'silo') {
    return fetchJson(`${AUDNEXUS}/books/${encodeURIComponent(asin)}/chapters?region=${encodeURIComponent(region)}`, {}, 20000);
  }
  return fetchJson(`${cfg().url}/api/search/chapters?${q}`, { headers: headers() });
}

const looksLikeFileName = (t) => /\.(mp3|m4a|m4b|flac|ogg|opus)$/i.test(t) || /^(cd|disc|track|part)?[\s_-]*\d+[\s_-]/i.test(t);

/**
 * Releases split into many files (one per CD track) give one chapter per file named like the file.
 * Better chapters, in this order:
 *  1. title tags of the files – consecutive files with the same title become one chapter
 *  2. Audible chapters (via Audiobookshelf/Audnexus) – only if the runtime matches within 1 %,
 *     otherwise the chapter marks would drift (other editions often have different pauses)
 */
export async function absImproveChapters(itemId, asin, region) {
  const item = await fetchJson(`${cfg().url}/api/items/${itemId}?expanded=1`, { headers: headers() });
  const files = [...(item.media?.audioFiles || [])].sort((a, b) => a.index - b.index);
  const current = item.media?.chapters || [];
  const duration = files.reduce((s, a) => s + (a.duration || 0), 0);
  if (files.length < 2 || !duration) return 'kept';
  const fileBased = current.length === files.length || current.every((c) => looksLikeFileName(c.title || ''));
  if (current.length && !fileBased) return 'kept';

  let chapters = null;
  let source = '';
  const titles = files.map((a) => (a.metaTags?.tagTitle || '').trim());
  if (titles.every(Boolean)) {
    const grouped = [];
    let t = 0;
    files.forEach((a, i) => {
      if (!grouped.length || grouped.at(-1).title !== titles[i]) grouped.push({ id: grouped.length, start: t, end: t + a.duration, title: titles[i] });
      else grouped.at(-1).end = t + a.duration;
      t += a.duration;
    });
    // only useful if files really share titles and the titles are not just file names
    if (grouped.length >= 2 && grouped.length < files.length && !grouped.every((g) => looksLikeFileName(g.title))) {
      chapters = grouped;
      source = 'tags';
    }
  }
  if (!chapters && asin) {
    const d = await audibleChapters(asin, region).catch(() => null);
    const audible = d?.chapters || [];
    const runtime = (d?.runtimeLengthMs || 0) / 1000;
    if (audible.length >= 2 && runtime && Math.abs(runtime - duration) / duration < 0.01) {
      chapters = audible.map((c, i) => ({
        id: i, title: c.title,
        start: c.startOffsetMs / 1000,
        end: i < audible.length - 1 ? audible[i + 1].startOffsetMs / 1000 : duration,
      }));
      source = 'audible';
    }
  }
  if (!chapters) return 'kept';
  const r = await fetch(`${cfg().url}/api/items/${itemId}/chapters`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ chapters }),
  });
  return r.ok ? `${source}:${chapters.length}` : 'failed';
}
