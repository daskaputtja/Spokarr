// Persistent state: settings, users, sessions and requests as JSON files in DATA_DIR
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { appUrl, initLog, log, logWarn, randomId, trimUrl, UserError } from './util.mjs';

const env = process.env;
export const DATA_DIR = env.DATA_DIR || '/data';
// Container path of the audiobook library – fixed by the volume mount, therefore not editable in the UI
export const LIBRARY_DIR = env.LIBRARY_DIR || '/audiobooks';

const files = {};
/**
 * Reads a JSON file; `fallback` only when it does not exist yet. A file that exists but cannot be read
 * (hand-edited with a typo, empty after a power cut) used to count as missing, and the next save wrote
 * the empty default over it: settings, requests or accounts were gone (#34). It is now copied aside, and
 * unless the data is disposable (`disposable`, e.g. sessions) Spokarr stops with a clear message.
 */
async function readJson(name, fallback, { disposable = false } = {}) {
  const f = path.join(DATA_DIR, name);
  let text;
  try { text = await fs.readFile(f, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${f} cannot be read (${e.message}). Check its owner and permissions, then restart.`);
  }
  // a byte order mark, as some editors on Windows save it, is not a reason to stop
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) {
    // named after the content: a restart loop (Docker, Kubernetes) keeps one copy instead of one per start
    const copy = `${f}.corrupt-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
    await fs.copyFile(f, copy);
    const why = text.trim() ? e.message : 'the file is empty';
    if (disposable) { logWarn(`${name} is not valid JSON (${why}) – starting without it, a copy is in ${copy}`); return fallback; }
    throw new Error(`${f} is not valid JSON (${why}). Spokarr stops instead of overwriting it. `
      + `A copy is in ${copy}. Fix the file, or put back a backup, then restart.`);
  }
}
function writer(name, get) {
  let chain = Promise.resolve();
  return () => {
    const done = chain.then(async () => {
      const f = path.join(DATA_DIR, name);
      // A .tmp left by an interrupted save (full disk, kill) may belong to the user Spokarr ran as before a
      // PUID/PGID change: opening it then failed with EACCES on every save, and nobody could sign in (#266).
      // Removing it only needs write access to the folder.
      await fs.rm(f + '.tmp', { force: true });
      // flushed to disk before the rename, so a power cut cannot leave an empty file behind
      const fh = await fs.open(f + '.tmp', 'w', 0o600);
      try {
        await fh.writeFile(JSON.stringify(get(), null, 2));
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.rename(f + '.tmp', f);
    });
    // the next save of this file waits for this one, whatever its outcome
    chain = done.catch((e) => log(`Saving ${name} failed:`, e.message));
    // A caller that waits for the save learns that it failed (full disk, read-only or foreign-owned data
    // folder) instead of reporting success for a change that is gone after the next restart
    const result = done.catch((e) => { throw new UserError('save_failed', { file: name, error: e.code || e.message }, 507); });
    result.catch(() => {}); // a save nobody waits for must not crash the process with an unhandled rejection
    return result;
  };
}

export const DEFAULT_PERMISSIONS = { request: true, autoApprove: false, manageRequests: false };

/** Settings seeded from environment variables on first start (keeps older .env setups working). */
function settingsFromEnv() {
  const rows = String(env.DISCOVER_ROWS || '').split(';').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [title, keywords = '', narrator = ''] = r.split('|').map((x) => x.trim());
    return { title, keywords: keywords || title, narrator };
  });
  return {
    general: {
      region: (env.AUDIBLE_REGION || 'us').toLowerCase(),
      contentLanguage: (env.CONTENT_LANGUAGE || '').toLowerCase(),
      discoverRows: rows,
      // Genres for custom discover rows and the genre search (env only seeds this)
      discoverGenres: String(env.DISCOVER_GENRES || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean),
      genreSort: env.GENRE_SORT || 'popular',
      hiddenGenres: String(env.HIDDEN_GENRES || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean),
      rowItems: 20,
      defaultPermissions: { ...DEFAULT_PERMISSIONS },
      tagRequester: true,
      appUrl: appUrl(env.APP_URL),
      notifyLanguage: (env.AUDIBLE_REGION || '').toLowerCase() === 'de' ? 'de' : 'en',
      stallHours: 6,
      updateCheck: env.UPDATE_CHECK !== 'false',
      requireAuthor: false,
      // Verification before import: a finished download only goes into the library once its running time
      // matches Audible's for the requested ASIN (within verifyTolerance %) and nothing points to another
      // book or recording. Anything else waits under "Needs review" and never reaches the library.
      verifyImports: true,
      verifyTolerance: 1,
      // also hold downloads whose files and release name do not name any of the book's narrators
      verifyNarrator: false,
      // search approved requests without a good release again every n hours (0 = off)
      retryHours: env.RETRY_HOURS !== undefined && env.RETRY_HOURS !== '' ? Number(env.RETRY_HOURS) : 12,
    },
    notifications: {
      discord: { enabled: false, webhook: '', events: ['pending', 'available', 'failed', 'stalled'] },
      ntfy: { enabled: false, server: 'https://ntfy.sh', topic: '', token: '', events: ['pending', 'available', 'failed', 'stalled'] },
    },
    abs: {
      url: trimUrl(env.ABS_URL),
      publicUrl: trimUrl(env.ABS_PUBLIC_URL || env.ABS_URL),
      apiKey: env.ABS_API_KEY || '',
      libraryId: env.ABS_LIBRARY_ID || '',
      libraryMount: env.ABS_LIBRARY_MOUNT || LIBRARY_DIR,
      // Silo only: its own API, for scanning just the imported folder (optional)
      siloUrl: trimUrl(env.SILO_URL),
    },
    sab: {
      enabled: !!env.SAB_URL || !env.NZBGET_URL,
      url: trimUrl(env.SAB_URL),
      apiKey: env.SAB_API_KEY || '',
      category: env.SAB_CATEGORY || 'spokarr',
      pathFrom: '', pathTo: '',
    },
    nzbget: {
      enabled: !!env.NZBGET_URL,
      url: trimUrl(env.NZBGET_URL),
      username: env.NZBGET_USERNAME || '',
      password: env.NZBGET_PASSWORD || '',
      category: env.NZBGET_CATEGORY || 'spokarr',
      pathFrom: '', pathTo: '',
    },
    qbit: {
      enabled: !!env.QBIT_URL,
      url: trimUrl(env.QBIT_URL),
      username: env.QBIT_USERNAME || '',
      password: env.QBIT_PASSWORD || '',
      category: env.QBIT_CATEGORY || 'spokarr',
      pathFrom: '', pathTo: '',
    },
    transmission: {
      enabled: !!env.TRANSMISSION_URL,
      url: trimUrl(env.TRANSMISSION_URL),
      username: env.TRANSMISSION_USERNAME || '',
      password: env.TRANSMISSION_PASSWORD || '',
      label: env.TRANSMISSION_LABEL ?? 'spokarr',
      downloadDir: env.TRANSMISSION_DOWNLOAD_DIR || '',
      pathFrom: '', pathTo: '',
    },
    deluge: {
      enabled: !!env.DELUGE_URL,
      url: trimUrl(env.DELUGE_URL),
      password: env.DELUGE_PASSWORD || '',
      label: env.DELUGE_LABEL ?? 'spokarr',
      downloadDir: env.DELUGE_DOWNLOAD_DIR || '',
      pathFrom: '', pathTo: '',
    },
    // Chaptarr as backend: requests are handed over instead of searched and downloaded by Spokarr
    chaptarr: {
      enabled: !!(env.CHAPTARR_URL && env.CHAPTARR_API_KEY),
      url: trimUrl(env.CHAPTARR_URL),
      apiKey: env.CHAPTARR_API_KEY || '',
      rootFolder: env.CHAPTARR_ROOT_FOLDER || '',
      qualityProfileId: Number(env.CHAPTARR_QUALITY_PROFILE_ID) || null,
      metadataProfileId: Number(env.CHAPTARR_METADATA_PROFILE_ID) || null,
      pathFrom: '', pathTo: '',
    },
    // Single sign-on (OpenID Connect), matched to the Audiobookshelf accounts
    oidc: {
      enabled: !!(env.OIDC_ISSUER && env.OIDC_CLIENT_ID),
      issuer: trimUrl(env.OIDC_ISSUER),
      clientId: env.OIDC_CLIENT_ID || '',
      clientSecret: env.OIDC_CLIENT_SECRET || '',
      label: env.OIDC_BUTTON_LABEL || 'SSO',
      usernameClaim: env.OIDC_USERNAME_CLAIM || 'preferred_username',
      hidePassword: false,
      autoLaunch: false,
    },
    prowlarr: {
      enabled: !!env.PROWLARR_URL,
      url: trimUrl(env.PROWLARR_URL),
      apiKey: env.PROWLARR_API_KEY || '',
      categories: env.PROWLARR_CATEGORIES || '3030',
    },
    indexers: env.NEWZNAB_URL ? [{
      id: randomId(4), name: 'Indexer', url: trimUrl(env.NEWZNAB_URL), apiKey: env.NEWZNAB_API_KEY || '',
      categories: env.NEWZNAB_CATEGORIES || '3030', enabled: true,
    }] : [],
  };
}

export const state = { settings: null, users: [], sessions: {}, requests: [], invites: [], follows: [], lists: [] };
export const save = {
  settings: writer('settings.json', () => state.settings),
  users: writer('users.json', () => state.users),
  sessions: writer('sessions.json', () => state.sessions),
  requests: writer('requests.json', () => state.requests),
  invites: writer('invites.json', () => state.invites),
  // followed authors and series, books from reading lists (Hardcover, Goodreads export)
  follows: writer('follows.json', () => state.follows),
  lists: writer('lists.json', () => state.lists),
};

export async function loadState() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await initLog(DATA_DIR).catch((e) => logWarn('Log file not available:', e.message));
  const seed = settingsFromEnv();
  const stored = await readJson('settings.json', null);
  state.settings = stored
    ? {
      ...seed, ...stored,
      general: { ...seed.general, ...stored.general },
      abs: { ...seed.abs, ...stored.abs },
      sab: { ...seed.sab, ...stored.sab },
      nzbget: { ...seed.nzbget, ...stored.nzbget },
      qbit: { ...seed.qbit, ...stored.qbit },
      transmission: { ...seed.transmission, ...stored.transmission },
      deluge: { ...seed.deluge, ...stored.deluge },
      chaptarr: { ...seed.chaptarr, ...stored.chaptarr },
      prowlarr: { ...seed.prowlarr, ...stored.prowlarr },
      oidc: { ...seed.oidc, ...stored.oidc },
      notifications: {
        discord: { ...seed.notifications.discord, ...stored.notifications?.discord },
        ntfy: { ...seed.notifications.ntfy, ...stored.notifications?.ntfy },
      },
    }
    : seed;
  if (!stored) { await save.settings(); log('Created settings.json from environment variables'); }
  state.users = await readJson('users.json', []);
  // sessions are disposable: the worst case is that everyone signs in again
  state.sessions = await readJson('sessions.json', {}, { disposable: true });
  state.requests = await readJson('requests.json', []);
  state.invites = await readJson('invites.json', []);
  state.follows = await readJson('follows.json', []);
  state.lists = await readJson('lists.json', []);
  // Requests from versions before user accounts belong to the owner
  const owner = state.users.find((u) => u.owner);
  let migrated = false;
  for (const r of state.requests) if (!r.requestedBy && owner) { r.requestedBy = owner.id; migrated = true; }
  if (migrated) await save.requests();
  return files;
}
