// Notifications: Discord webhook and ntfy
import { state } from './store.mjs';
import { log, trimUrl, UserError } from './util.mjs';

export const EVENTS = ['pending', 'approved', 'available', 'declined', 'failed', 'stalled', 'new_book'];

// Message texts per notification language; {title} is the book, {user} the person who requested it
const TEXT = {
  en: {
    pending: ['New request', '{user} requested “{title}”. It is waiting for approval.'],
    approved: ['Request approved', '“{title}” for {user} is being downloaded.'],
    available: ['Audiobook available', '“{title}” is ready to listen to in Audiobookshelf.'],
    declined: ['Request declined', 'The request for “{title}” by {user} was declined.'],
    failed: ['Request failed', 'No download for “{title}”: {reason}'],
    stalled: ['Download stalled', '“{title}” has not made progress for {hours} h.'],
    new_book: ['New book', 'New from {name}: “{title}” (followed by {follower}).'],
    test: ['Spokarr test', 'Notifications are working.'],
    requestedBy: 'Requested by', narrator: 'Narrator', open: 'Open in Spokarr',
    reasons: { not_found: 'no matching release found', download_failed: 'download failed', import_failed: 'import failed', held_for_review: 'downloaded, but held for review – it could not be verified' },
  },
  de: {
    pending: ['Neue Anfrage', '{user} hat «{title}» angefragt. Die Anfrage wartet auf Freigabe.'],
    approved: ['Anfrage freigegeben', '«{title}» für {user} wird geladen.'],
    available: ['Hörbuch verfügbar', '«{title}» ist bereit zum Hören in Audiobookshelf.'],
    declined: ['Anfrage abgelehnt', 'Die Anfrage von {user} für «{title}» wurde abgelehnt.'],
    failed: ['Anfrage fehlgeschlagen', 'Kein Download für «{title}»: {reason}'],
    stalled: ['Download hängt', '«{title}» macht seit {hours} Std. keinen Fortschritt.'],
    new_book: ['Neues Buch', 'Neu von {name}: «{title}» (gefolgt von {follower}).'],
    test: ['Spokarr-Test', 'Benachrichtigungen funktionieren.'],
    requestedBy: 'Angefragt von', narrator: 'Sprecher', open: 'In Spokarr öffnen',
    reasons: { not_found: 'kein passendes Release gefunden', download_failed: 'Download fehlgeschlagen', import_failed: 'Einsortieren fehlgeschlagen', held_for_review: 'geladen, aber zur Prüfung zurückgehalten – nicht bestätigt' },
  },
};
const COLORS = { pending: 0xf59e0b, approved: 0x6366f1, available: 0x22c55e, declined: 0x64748b, failed: 0xef4444, stalled: 0xf97316, new_book: 0x0ea5e9, test: 0x8b5cf6 };
const NTFY_TAGS = { pending: 'hourglass', approved: 'arrow_down', available: 'headphones', declined: 'no_entry', failed: 'warning', stalled: 'snail', new_book: 'sparkles', test: 'white_check_mark' };

function compose(event, info) {
  const lang = TEXT[state.settings.general.notifyLanguage] ? state.settings.general.notifyLanguage : 'en';
  const t = TEXT[lang];
  if (info.reasonKey) info = { ...info, reason: (t.reasons[info.reasonKey] || info.reasonKey) + (info.detail ? ` (${info.detail})` : '') };
  const fill = (s) => s.replace(/\{(\w+)\}/g, (_, k) => info[k] ?? '');
  const [title, body] = t[event];
  const appUrl = trimUrl(state.settings.general.appUrl);
  return {
    t, title: fill(title), body: fill(body),
    url: appUrl && info.asin ? `${appUrl}/#/book/${info.asin}` : appUrl || undefined,
    icon: appUrl ? `${appUrl}/icon-512.png` : undefined,
  };
}

async function post(url, body, headers = {}) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`${new URL(url).host} responded ${r.status}`);
}

// Discord refuses the whole message (HTTP 400) when one part is too long: a full cast of 40 narrators
// lost every notification about that book (#53). Title and description are cut too.
const LIMIT = { title: 256, description: 4096, field: 1024 };
const clip = (s, n) => { const a = [...String(s)]; return a.length > n ? a.slice(0, n - 1).join('') + '…' : String(s); };
/** As many whole names as fit, then "+12" for the rest: "A, B, C +12" */
function names(list, n) {
  const all = String(list).split(', ');
  let out = '';
  for (let i = 0; i < all.length; i++) {
    const next = out ? `${out}, ${all[i]}` : all[i];
    const more = i + 1 < all.length ? ` +${all.length - i - 1}` : '';
    if (next.length + more.length > n) return out ? `${out} +${all.length - i}` : clip(all[i], n);
    out = next;
  }
  return out;
}

async function sendDiscord(conf, event, info) {
  const m = compose(event, info);
  const fields = [];
  if (info.user) fields.push({ name: m.t.requestedBy, value: clip(info.user, LIMIT.field), inline: true });
  if (info.narrator) fields.push({ name: m.t.narrator, value: names(info.narrator, LIMIT.field), inline: true });
  await post(conf.webhook, {
    username: 'Spokarr',
    ...(m.icon ? { avatar_url: m.icon } : {}),
    embeds: [{
      title: clip(m.title, LIMIT.title), description: clip(m.body, LIMIT.description), color: COLORS[event],
      ...(m.url ? { url: m.url } : {}),
      ...(info.cover ? { thumbnail: { url: info.cover } } : {}),
      fields, footer: { text: 'Spokarr' }, timestamp: new Date().toISOString(),
    }],
  });
}

async function sendNtfy(conf, event, info) {
  const m = compose(event, info);
  let server = trimUrl(conf.server || 'https://ntfy.sh');
  // The ntfy app shows topic links like https://ntfy.sh/mytopic, and that was pasted as the server: ntfy
  // then published Spokarr's JSON as the plain text of the message, and the test still said ok (#257)
  // Only the last part of the path counts: a server called like the topic (http://ntfy with topic "ntfy",
  // a Docker service name) is no topic link
  if (conf.topic) {
    try {
      const u = new URL(server);
      if (u.pathname.endsWith('/' + conf.topic)) { u.pathname = u.pathname.slice(0, -conf.topic.length - 1); server = trimUrl(u.href); }
    } catch { /* not a URL: post() reports it */ }
  }
  await post(server, {
    topic: conf.topic, title: m.title, message: m.body, tags: [NTFY_TAGS[event]],
    priority: event === 'failed' || event === 'stalled' ? 4 : 3,
    ...(m.url ? { click: m.url } : {}),
    ...(m.icon ? { icon: m.icon } : {}),
  }, conf.token ? { Authorization: `Bearer ${conf.token}` } : {});
}

const AGENTS = { discord: sendDiscord, ntfy: sendNtfy };
const ready = (name, c) => !!c && (name === 'discord' ? !!c.webhook : !!c.topic);

/** Sends an event to every enabled agent that subscribed to it. Never throws. */
export async function notify(event, req, extra = {}) {
  const conf = state.settings.notifications || {};
  const u = state.users.find((x) => x.id === req?.requestedBy);
  const info = {
    title: req?.book?.title || '', asin: req?.asin, cover: req?.book?.coverSmall || req?.book?.cover,
    narrator: (req?.book?.narrators || []).join(', '), user: u?.username || '', ...extra,
  };
  // A new book from a follow was not requested by anyone: the person following it is named in the text,
  // not as "Requested by" in the Discord message
  if (event === 'new_book') { info.follower = info.user; info.user = ''; }
  await Promise.all(Object.entries(AGENTS).map(async ([name, send]) => {
    const c = conf[name];
    if (!c?.enabled || !ready(name, c) || !(c.events || []).includes(event)) return;
    try { await send(c, event, info); } catch (e) { log(`Notification via ${name} failed:`, e.message); }
  }));
}

/** Test button in the settings: sends one message with the given (unsaved) values. */
export async function testNotify(name, c) {
  if (!AGENTS[name]) throw new UserError('not_found', {}, 404);
  if (!ready(name, c)) throw new UserError(name === 'discord' ? 'notify_no_webhook' : 'notify_no_topic');
  try {
    await AGENTS[name](c, 'test', { title: 'Spokarr' });
  } catch (e) {
    throw new UserError('notify_failed', { message: e.message });
  }
  return { ok: true };
}
