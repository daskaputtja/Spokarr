// Child process for restart-mid-import.test.mjs: one phase of a Spokarr run on a temp DATA_DIR.
// argv: <phase: setup|first|second> <root> <client: sab|qbit>
import fs from 'node:fs';
import path from 'node:path';

const [phase, root, client] = process.argv.slice(2);
process.env.DATA_DIR = path.join(root, 'data');
process.env.LIBRARY_DIR = path.join(root, 'lib');
const DL = path.join(root, 'downloads', 'Brandon Sanderson - The Way of Kings');
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.hostname === 'cover.test') {
    if (phase === 'first') return new Promise(() => {}); // a slow cover: the process is restarted meanwhile
    return new Response('', { status: 404 });
  }
  if (u.hostname === 'sab.test') {
    if (u.searchParams.get('mode') === 'queue') return Response.json({ queue: { slots: [] } });
    return Response.json({ history: { slots: [{ nzo_id: 'nzo1', status: 'Completed', storage: DL }] } });
  }
  if (u.hostname === 'qbit.test') {
    if (u.pathname.endsWith('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=x; path=/' } });
    return Response.json([{ hash: 'h', tags: 'spokarr-r1', state: 'stalledUP', progress: 1, content_path: DL, save_path: path.dirname(DL) }]);
  }
  throw new Error('network blocked: ' + u);
};
const { loadState, state, save } = await import('../src/store.mjs');
await loadState();
// stand-in files that no Audible running time would match: the verification gate has its own tests
(await import('../src/store.mjs')).state.settings.general.verifyImports = false;
if (phase === 'setup') {
  fs.mkdirSync(DL, { recursive: true });
  fs.writeFileSync(path.join(DL, 'book.m4b'), 'audio');
  fs.mkdirSync(process.env.LIBRARY_DIR, { recursive: true });
  Object.assign(state.settings.sab, { enabled: client === 'sab', url: 'http://sab.test', apiKey: 'k' });
  Object.assign(state.settings.qbit, { enabled: client === 'qbit', url: 'http://qbit.test' });
  state.settings.abs.url = '';
  await save.settings();
  state.requests = [{ id: 'r1', asin: 'B000000001', status: 'downloading', decidedBy: 'u1', requestedBy: 'u1',
    download: client === 'sab' ? { client: 'sab', ref: 'nzo1' } : { client: 'qbit', ref: 'spokarr-r1' },
    book: { asin: 'B000000001', title: 'The Way of Kings', subtitle: '', authors: ['Brandon Sanderson'], narrators: [], series: [], genres: [],
      release: '2010-08-31', cover: 'http://cover.test/c.jpg', language: 'english' } }];
  await save.requests();
  process.exit(0);
}
const { poll } = await import('../src/requests.mjs');
if (phase === 'first') {
  poll();
  // wait until the files are in the library, then a bit for the save, and "restart" (exit)
  const lib = path.join(process.env.LIBRARY_DIR, 'Brandon Sanderson', 'The Way of Kings', 'book.m4b');
  for (let i = 0; i < 100 && !fs.existsSync(lib); i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 200));
  process.exit(0);
}
await poll(); // picks up the interrupted import
await poll();
process.exit(0);
