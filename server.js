import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConfigStore, settingsFile, validate, validPin } from './lib/config.js';
import { X32 } from './lib/x32.js';
import { COLORS, Lightkey } from './lib/lightkey.js';
import { ProPresenter } from './lib/propresenter.js';
import { PROBLEMS, runOnOtherMac, Spotify } from './lib/spotify.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const FILES = new Set(['index.html', 'app.js', 'ui.js', 'settings.js', 'style.css', 'icon.svg', 'app.webmanifest']);
// Read once, so an update installed while the app runs can't mix old and new pages.
const PAGES = new Map([...FILES].map((name) => [name, readFileSync(join(ROOT, 'public', name))]));
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createApp({ configFile, demo = false, runSpotify }) {
  const store = new ConfigStore(configFile);
  const viewers = new Set();
  let x32, lightkey, pp, spotify, pending;

  function connect() {
    x32?.close(); lightkey?.close(); pp?.close(); spotify?.close();
    const c = store.data;
    x32 = new X32({ ...c.x32, strips: [...c.mics, ...c.music, ...c.speakers], onChange });
    lightkey = new Lightkey({ ...c.lightkey, faders: c.lights, scenes: c.scenes, colors: c.colors, previous: lightkey, onChange });
    pp = new ProPresenter({ ...c.propresenter, onChange });
    spotify = new Spotify({ ...c.spotify, run: runSpotify ?? (c.spotify.host ? runOnOtherMac(c.spotify) : undefined), watching: () => viewers.size > 0, onChange });
  }

  // Roles: 'user' gets the simple page, 'full' gets everything, 'admin' can also change settings.
  const allowed = (r, list) => (r === 'user' ? list.filter((x) => x.simple) : list);
  const pick = (r, list) => allowed(r, list).map(({ id, label }) => ({ id, label }));
  const only = (states, items) => Object.fromEntries(items.flat().filter((x) => states[x.id]).map((x) => [x.id, states[x.id]]));
  function snapshot(r) {
    const c = store.data;
    if (r === 'locked') return { locked: true, churchName: c.churchName };
    const layout = Object.fromEntries(['lights', 'scenes', 'colors', 'mics', 'music', 'speakers'].map((k) => [k, pick(r, c[k])]));
    layout.playlists = pick(r, c.spotify.playlists);
    const lit = lightkey.state();
    const status = (host, online) => (!host ? 'off' : online ? 'ready' : 'error');
    return {
      demo,
      othersLocked: !!c.locked,
      palette: COLORS,
      view: r === 'user' ? 'simple' : 'full',
      churchName: c.churchName,
      layout,
      status: { x32: status(c.x32.host, x32.online), lightkey: lightkey.status, propresenter: status(c.propresenter.host, pp.online) },
      strips: only(x32.state(), [layout.mics, layout.music, layout.speakers]),
      lightkey: { faders: only(lit.faders, [layout.lights]), scenes: only(lit.scenes, [layout.scenes]), colors: only(lit.colors, [layout.colors]) },
      spotify: { ...spotify.now, problem: PROBLEMS[spotify.now.status] ?? '' },
      live: pp.live,
    };
  }

  // Many changes arrive in bursts while a slider moves; group them.
  function onChange() {
    pending ??= setTimeout(() => {
      pending = null;
      const text = {};
      for (const res of viewers) res.write((text[res.role] ??= `data: ${JSON.stringify(snapshot(res.role))}\n\n`));
    }, 50);
  }
  const heartbeat = setInterval(() => { for (const res of viewers) res.write(': hi\n\n'); }, 15000);

  // --- Sign-in. The cookie is tied to the PIN, so changing a PIN signs people out.
  const PIN = { admin: 'adminPin', full: 'fullPin', user: 'accessPin' };
  const token = (role) => createHmac('sha256', store.data.secret).update(`${role}:${store.data[PIN[role]]}${store.data.locked ? `:${store.data.locked}` : ''}`).digest('hex');
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
  function role(req) {
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).map((c) => c.split('=')));
    // Locking changes what a valid cookie looks like, so even signed-in devices are shut out.
    if (store.data.locked) return cookies.avl && same(cookies.avl, token('admin')) ? 'admin' : 'locked';
    for (const r of ['admin', 'full']) if (cookies.avl && same(cookies.avl, token(r))) return r;
    if (!store.data.accessPin) return 'user';
    return cookies.avl && same(cookies.avl, token('user')) ? 'user' : null;
  }
  const tries = new Map();
  function login(req, res, pin) {
    const who = req.socket.remoteAddress;
    const t = tries.get(who);
    const recent = t && Date.now() - t.at < 60000 ? t.count : 0;
    if (recent >= 5) fail(429, 'Too many tries. Wait a minute and try again.');
    const r = same(pin, store.data.adminPin) ? 'admin' : same(pin, store.data.fullPin) ? 'full' : store.data.accessPin && same(pin, store.data.accessPin) ? 'user' : null;
    if (!r) { tries.set(who, { count: recent + 1, at: Date.now() }); fail(401, 'That PIN is not right'); }
    if (store.data.locked && r !== 'admin') fail(401, 'The controls are locked. Only the Settings PIN works.');
    tries.delete(who);
    setCookie(res, r);
    return { role: r };
  }
  const setCookie = (res, r) => res.setHeader('set-cookie', `avl=${token(r)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);

  // --- Input helpers
  const level = (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : fail(400, 'Level must be from 0 to 1'));
  const fade = (v = 0) => (typeof v === 'number' && v >= 0 && v <= 30000 ? v : fail(400, 'Bad fade time'));
  const bool = (v) => (typeof v === 'boolean' ? v : fail(400, 'Expected true or false'));
  const index = (v) => (/^\d{1,5}$/.test(String(v)) ? Number(v) : fail(400, 'Bad number'));
  const key = (v) => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : fail(400, 'Bad item'));

  const visible = (r, id, ...lists) => {
    if (!lists.some((l) => allowed(r, store.data[l]).some((x) => x.id === id))) fail(404, 'Unknown control');
    return id;
  };
  const strip = (r, id) => visible(r, id, 'mics', 'music', 'speakers');

  const posts = {
    'strip/level': (b, r) => x32.setLevel(strip(r, b.id), level(b.level), fade(b.fadeMs)),
    'strip/on': (b, r) => x32.setOn(strip(r, b.id), bool(b.on)),
    'light/level': (b, r) => lightkey.setLevel(visible(r, b.id, 'lights'), level(b.level), fade(b.fadeMs)),
    'light/color': (b, r) => lightkey.setColor(visible(r, b.id, 'colors'), b.color),
    'light/scene': (b, r) => lightkey.setScene(visible(r, b.id, 'scenes'), bool(b.on)),
    'pp/media': (b) => pp.playMedia(key(b.playlist), key(b.item)),
    'pp/slide': (b) => pp.showSlide(key(b.playlist), index(b.index), index(b.cue)),
    'pp/item': (b) => pp.showItem(key(b.playlist), index(b.index)),
    'pp/next': () => pp.next(),
    'pp/previous': () => pp.previous(),
    'pp/clear': (b) => pp.clear(b.layer),
    'pp/screens': (b) => pp.screens(bool(b.on)),
    'spotify/play': () => spotify.command('play'),
    'spotify/pause': () => spotify.command('pause'),
    'spotify/next': () => spotify.command('next'),
    'spotify/previous': () => spotify.command('previous'),
    'spotify/list': (b, r) => {
      if (!allowed(r, store.data.spotify.playlists).some((x) => x.id === b.id)) fail(404, 'Unknown playlist');
      return spotify.command('list', b.id);
    },
    // Hands a shared tablet back to the simple page; the PIN is needed to return.
    simple: (b, r, res) => { store.data.accessPin ? setCookie(res, 'user') : res.setHeader('set-cookie', 'avl=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); },
  };
  const FULL_ONLY = new Set(['pp/slide', 'pp/item', 'pp/playlists', 'pp/slides', 'pp/thumb/slide']);
  const gets = {
    'pp/media': (q) => (q.has('playlist') ? pp.mediaItems(key(q.get('playlist'))) : pp.mediaPlaylists()),
    'pp/playlists': (q) => (q.has('playlist') ? pp.playlistItems(key(q.get('playlist'))) : pp.playlists()),
    'pp/slides': async (q) => ({ count: await pp.slideCount(key(q.get('playlist')), index(q.get('index'))) }),
  };
  const images = {
    'pp/thumb/media': (q) => pp.mediaThumb(key(q.get('id'))),
    'pp/thumb/slide': (q) => pp.slideThumb(key(q.get('playlist')), index(q.get('index')), index(q.get('cue'))),
  };
  function setLock(on) {
    store.update({ locked: on ? randomBytes(8).toString('hex') : '' });
    for (const v of viewers) { v.role = role(v.req); if (!v.role) v.end(); }
    onChange();
  }
  const admin = {
    'POST lock': () => setLock(true),
    'POST unlock': (b, res) => { setLock(false); setCookie(res, 'admin'); },
    'GET config': () => store.editable(),
    'GET x32/scan': () => x32.scanNames(),
    'PUT config': (b, res) => {
      const next = validate(b);
      if (b.adminPin) next.adminPin = validPin(b.adminPin);
      if (b.fullPin) next.fullPin = validPin(b.fullPin);
      if (b.accessPin !== undefined) next.accessPin = validPin(b.accessPin, { optional: true });
      const pins = Object.values(PIN).map((k) => next[k] ?? store.data[k]).filter(Boolean);
      if (new Set(pins).size < pins.length) fail(400, 'Each PIN must be different');
      store.update(next);
      setCookie(res, 'admin');
      connect();
      onChange();
      // People must sign in again if their PIN changed.
      if (b.accessPin !== undefined || b.fullPin) for (const v of viewers) if (v.role !== 'admin') v.end();
      return store.editable();
    },
  };

  async function readBody(req) {
    // Requiring JSON means other websites can't quietly submit commands from a visitor's browser.
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) fail(415, 'Expected JSON');
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > 200000) fail(413, 'Too much data'); chunks.push(c); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { fail(400, 'Bad JSON'); }
    return body && typeof body === 'object' ? body : fail(400, 'Bad JSON');
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    const json = (data) => { res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(data ?? { ok: true })); };

    if (!url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (req.method !== 'GET' || !FILES.has(name)) fail(404, 'Not found');
      const body = PAGES.get(name);
      res.setHeader('content-type', TYPES[extname(name)]);
      res.setHeader('cache-control', 'no-cache');
      res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'");
      return res.end(body);
    }

    const route = url.pathname.slice(5);
    if (route === 'login' && req.method === 'POST') return json(login(req, res, (await readBody(req)).pin));
    const r = role(req);
    if (route === 'me') return json({ role: r });
    if (!r) fail(401, 'Enter the PIN to continue');

    if (r === 'locked' && route !== 'events') fail(423, 'The controls are locked');

    const a = `${req.method} ${route}`;
    if (Object.hasOwn(admin, a)) {
      if (r !== 'admin') fail(403, 'Enter the settings PIN');
      return json(await admin[a](req.method !== 'GET' ? await readBody(req) : null, res));
    }
    if (route === 'events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`retry: 2000\ndata: ${JSON.stringify(snapshot(r))}\n\n`);
      res.role = r;
      viewers.add(res);
      return res.on('close', () => viewers.delete(res));
    }
    if (r === 'user' && FULL_ONLY.has(route)) fail(403, 'That needs the full controls');
    if (req.method === 'POST' && Object.hasOwn(posts, route)) return json(await posts[route](await readBody(req), r, res));
    if (req.method === 'GET' && Object.hasOwn(gets, route)) return json(await gets[route](url.searchParams));
    if (req.method === 'GET' && Object.hasOwn(images, route)) {
      const img = await images[route](url.searchParams);
      const type = img.headers.get('content-type') ?? '';
      res.setHeader('content-type', /^image\/(jpeg|png)/.test(type) ? type : 'image/jpeg');
      res.setHeader('cache-control', 'private, max-age=60');
      return Readable.fromWeb(img.body).on('error', () => res.destroy()).pipe(res);
    }
    fail(404, 'Not found');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(err);
      if (res.headersSent) return res.destroy();
      res.writeHead(err.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.status ? err.message : 'Something went wrong' }));
    });
  });
  connect();

  return {
    server, store,
    close() {
      clearInterval(heartbeat); clearTimeout(pending);
      x32.close(); lightkey.close(); pp.close(); spotify.close();
      for (const v of viewers) v.end();
      server.close(); server.closeAllConnections();
    },
  };
}

export function start(options) {
  const port = Number(process.env.PORT) || 8080;
  const app = createApp(options);
  app.server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the app already running?` : err);
    process.exit(1);
  });
  app.server.listen(port, () => {
    const ips = Object.values(networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
    console.log(`\n  ${app.store.data.churchName} is running${options.demo ? ' (DEMO: nothing real is connected)' : ''}\n`);
    console.log(`  On this computer:    http://localhost:${port}`);
    for (const ip of ips) console.log(`  On phones/tablets:   http://${ip}:${port}`);
    console.log(`\n  Full controls PIN: ${app.store.data.fullPin}\n  Settings PIN:      ${app.store.data.adminPin}\n\n  Keep this window open. Press Ctrl+C to stop.\n`);
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const configFile = process.env.AVL_CONFIG || settingsFile(ROOT);
  if (process.argv.includes('--check')) {
    // Used by update.js: prove this version loads with a copy of the real settings, then quit.
    const dir = mkdtempSync(join(tmpdir(), 'avl-check-'));
    try {
      if (existsSync(configFile)) copyFileSync(configFile, join(dir, 'config.json'));
      new ConfigStore(join(dir, 'config.json'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else start({ configFile });
}
