import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConfigStore, settingsFile } from '../lib/config.js';
import { ProPresenter } from '../lib/propresenter.js';
import { sendPaths, stripPaths, X32 } from '../lib/x32.js';
import { Switcher } from './atem.js';
import { BroadcastConfig, validate } from './config.js';
import { Detector } from './detect.js';
import { Follower, PACES } from './follow.js';
import { ensureParts } from './parts.js';
import { Camera, MOVES } from './ptz.js';
import { Feed, listDevices } from './video.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
// Read once, so an update installed while the app runs can't mix old and new pages.
const PAGES = new Map([
  ...['index.html', 'broadcast.js', 'setup.js', 'broadcast.css', 'app.webmanifest'].map((n) => [n, readFileSync(join(HERE, 'public', n))]),
  ...['ui.js', 'style.css', 'icon.svg'].map((n) => [n, readFileSync(join(ROOT, 'public', n))]),
]);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

/**
 * mainFile: the AVL app's settings, for its PINs. getParts: supplies ffmpeg and the person finder.
 * testVideo: replaces real video sources in the demo and tests.
 */
export function createBroadcast({ configFile, mainFile, getParts, testVideo, demo = false }) {
  const main = () => JSON.parse(readFileSync(mainFile, 'utf8'));
  const store = new BroadcastConfig(configFile, main());
  const viewers = new Set(), watchers = new Set();
  const latest = new Map(); // feed id -> newest JPEG
  let atem, x32, pp, detector, parts = null, partsNote = 'Getting the video parts ready', pending, closed = false;
  let cameras = new Map(), feeds = new Map(), follow = new Map();

  /* ---------- Connections ---------- */
  function connect() {
    const c = store.data;
    disconnect();
    atem = new Switcher({ ...c.atem, onChange });
    pp = new ProPresenter({ ...c.propresenter, onChange });
    // The online mix can only ever touch this one bus: no other mixer addresses exist in here.
    x32 = new X32({ ...c.x32, onChange, strips: c.bus ? [
      { id: 'master', target: `bus:${c.bus}`, maxDb: c.maxDb },
      ...c.channels.map((t) => ({ id: t, paths: sendPaths(t, c.bus), maxDb: c.maxDb })),
    ] : [] });
    for (const cam of c.cameras) {
      cameras.set(cam.id, new Camera({ ...cam, onChange, isLive: () => atem.live().includes(cam.input) }));
      follow.set(cam.id, { on: false, status: 'off', brain: new Follower(), people: [], at: 0 });
    }
    connectVideo();
  }

  function disconnect() {
    atem?.close(); x32?.close(); pp?.close();
    for (const c of cameras.values()) c.close();
    for (const f of feeds.values()) f.close();
    cameras = new Map(); feeds = new Map(); follow = new Map(); latest.clear();
  }

  function connectVideo() {
    if (!parts) return;
    const add = (id, source, options) => { if (source) feeds.set(id, new Feed({ id, source, ffmpeg: parts.ffmpeg, onChange, onFrame, ...options })); };
    const { output, cameras: cams } = store.data;
    add('output', testVideo?.('output') ?? (output.kind === 'off' ? null : output), { width: 960, fps: 15 });
    for (const c of cams) add(c.id, testVideo?.(c.id) ?? (c.video ? { kind: 'url', url: c.video } : null), { width: 640, fps: 10, detect: true, onPicture });
    refreshFeeds();
  }

  async function prepare() {
    try {
      parts = await getParts((note) => { partsNote = note; onChange(); });
      if (closed) return;
      partsNote = '';
      connectVideo();
    } catch {
      partsNote = "The video parts couldn't be downloaded. Everything else works. Check the internet, then restart to try again.";
    }
    onChange();
  }

  /** Only decode video that someone is watching or that a camera is following with. */
  function refreshFeeds() {
    for (const [id, feed] of feeds) feed.want(follow.get(id)?.on || [...watchers].some((w) => w.ids.includes(id)));
  }

  /* ---------- Video out: one connection carries every feed a page asked for ---------- */
  function onFrame(id, jpeg) {
    latest.set(id, jpeg);
    for (const w of watchers) if (w.ids.includes(id)) { w.next.set(id, jpeg); pump(w); }
  }
  function pump(w) {
    // If the tablet's Wi-Fi is behind, older pictures are replaced rather than queued.
    while (w.next.size && !w.res.writableNeedDrain) {
      const [id, jpeg] = w.next.entries().next().value;
      w.next.delete(id);
      const head = Buffer.alloc(5);
      head.writeUInt8(w.ids.indexOf(id)); head.writeUInt32BE(jpeg.length, 1);
      w.res.write(Buffer.concat([head, jpeg]));
    }
  }

  /* ---------- Following people ---------- */
  function ensureDetector() {
    if (detector || !parts) return;
    detector = new Detector({
      model: parts.model, wasm: parts.wasm, onPeople,
      onFail: () => { detector = null; for (const id of follow.keys()) stopFollowing(id); partsNote = 'The person finder stopped. Turn Follow on again to restart it.'; onChange(); },
    });
  }
  function onPicture(id, picture) { if (follow.get(id)?.on) detector?.offer(id, picture); }
  function onPeople(id, people) {
    const f = follow.get(id), cam = cameras.get(id);
    if (!f?.on || !cam) return;
    f.at = Date.now();
    f.people = people;
    const go = f.brain.update(people, f.at);
    f.status = go.status; f.target = go.target;
    if (cam.online) cam.drive({ pan: go.pan, tilt: go.tilt, zoom: 0 });
    onChange();
  }
  // If pictures stop arriving, the camera must not keep turning.
  const watchdog = setInterval(() => {
    for (const [id, f] of follow) {
      if (f.on && Date.now() - f.at > 1200 && f.status !== 'waiting') { f.status = 'waiting'; f.people = []; f.target = null; cameras.get(id)?.halt(); onChange(); }
    }
  }, 300);
  function stopFollowing(id) {
    const f = follow.get(id);
    if (!f?.on) return;
    f.on = false; f.status = 'off'; f.people = []; f.target = null;
    cameras.get(id)?.halt();
    refreshFeeds();
    onChange();
  }

  /* ---------- State ---------- */
  function snapshot() {
    const c = store.data;
    const status = (host, online) => (!host ? 'off' : online ? 'ready' : 'error');
    const live = atem.live(), sw = atem.state();
    return {
      demo, partsNote,
      status: { atem: status(c.atem.host, !!sw), x32: status(c.x32.host, x32.online), propresenter: status(c.propresenter.host, pp.online) },
      switcher: sw,
      moves: Object.entries(MOVES).map(([id, m]) => ({ id, label: m.label })),
      cameras: c.cameras.map(({ id, name, input, presets, host }) => {
        const f = follow.get(id), feed = feeds.get(id);
        return {
          id, name, input, presets, ...cameras.get(id).state(), setUp: !!host,
          live: !!input && live.includes(input), next: !!sw && !!input && sw.preview === input,
          video: feed ? { status: feed.status, problem: feed.problem } : null,
          follow: { on: f.on, status: f.status, pace: f.brain.pace, people: f.people.map(({ x, y, w, h }) => [x, y, w, h].map((n) => +n.toFixed(3))), target: f.target ? [f.target.x, f.target.y, f.target.w, f.target.h].map((n) => +n.toFixed(3)) : null },
        };
      }),
      output: feeds.has('output') ? { status: feeds.get('output').status, problem: feeds.get('output').problem } : null,
      bus: c.bus, channels: c.channels.map((t) => ({ id: t, label: stripPaths(t).label })), strips: x32.state(),
      show: pp.live,
    };
  }
  function onChange() {
    if (closed) return;
    pending ??= setTimeout(() => {
      pending = null;
      const data = `data: ${JSON.stringify(snapshot())}\n\n`;
      for (const res of viewers) res.write(data);
    }, 60);
  }
  const heartbeat = setInterval(() => { for (const res of viewers) res.write(': hi\n\n'); }, 15000);

  /* ---------- Sign-in, with the AVL app's own PINs ---------- */
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
  const token = (role, pins) => createHmac('sha256', store.data.secret).update(`${role}:${role === 'admin' ? pins.adminPin : pins.fullPin}`).digest('hex');
  function role(req) {
    const given = /(?:^|;\s*)avlb=([0-9a-f]{64})/.exec(req.headers.cookie ?? '')?.[1];
    if (!given) return null;
    const pins = main();
    return ['admin', 'full'].find((r) => same(given, token(r, pins))) ?? null;
  }
  const tries = new Map();
  function login(req, res, pin) {
    const who = req.socket.remoteAddress, t = tries.get(who);
    const recent = t && Date.now() - t.at < 60000 ? t.count : 0;
    if (recent >= 5) fail(429, 'Too many tries. Wait a minute and try again.');
    const pins = main();
    const r = same(pin, pins.adminPin) ? 'admin' : same(pin, pins.fullPin) ? 'full' : null;
    if (!r) { tries.set(who, { count: recent + 1, at: Date.now() }); fail(401, 'That PIN is not right'); }
    tries.delete(who);
    res.setHeader('set-cookie', `avlb=${token(r, pins)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);
    return { role: r };
  }

  /* ---------- Commands ---------- */
  const whole = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : fail(400, 'Bad number'));
  const unit = (v, lo = -1) => (typeof v === 'number' && v >= lo && v <= 1 ? v : fail(400, 'Bad value'));
  const bool = (v) => (typeof v === 'boolean' ? v : fail(400, 'Expected true or false'));
  const key = (v) => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : fail(400, 'Bad item'));
  const cam = (b) => cameras.get(b.camera) ?? fail(404, 'Unknown camera');
  /** Anything done by hand takes the camera back from following. */
  const byHand = (b) => { const c = cam(b); c.need(); stopFollowing(b.camera); return c; };

  const posts = {
    'atem/preview': (b) => atem.preview(b.input),
    'atem/program': (b) => atem.program(b.input),
    'atem/cut': () => atem.cut(),
    'atem/auto': () => atem.auto(),
    'atem/black': () => atem.black(),
    'atem/overlay': (b) => atem.overlay(bool(b.on)),
    'atem/record': (b) => atem.record(bool(b.on)),
    'atem/macro': (b) => atem.macro(b.id),
    'ptz/drive': (b) => byHand(b).joystick({ pan: unit(b.pan ?? 0), tilt: unit(b.tilt ?? 0), zoom: unit(b.zoom ?? 0) }),
    'ptz/stop': (b) => { stopFollowing(b.camera); cam(b).stop(); },
    'ptz/recall': (b) => byHand(b).recall(whole(b.preset, 1, 9)),
    'ptz/store': (b) => {
      const n = whole(b.preset, 1, 9), label = typeof b.label === 'string' ? b.label.trim().slice(0, 24) : '';
      byHand(b).store(n);
      store.update({ cameras: store.data.cameras.map((c) => (c.id === b.camera ? { ...c, presets: { ...c.presets, [n]: label || `Shot ${n}` } } : c)) });
    },
    'ptz/home': (b) => byHand(b).home(),
    'ptz/focus': (b) => cam(b).autoFocus(),
    'ptz/move': (b) => byHand(b).move(b.move, whole(b.seconds, 2, 120)),
    'ptz/tour': (b) => {
      const c = byHand(b);
      const presets = Object.keys(store.data.cameras.find((x) => x.id === b.camera).presets).map(Number);
      if (presets.length < 2) fail(400, 'Save at least two shots first');
      c.tour(presets, whole(b.seconds, 5, 600));
    },
    'follow/on': (b) => {
      const c = cam(b), f = follow.get(b.camera);
      c.need();
      if (!feeds.has(b.camera)) fail(400, parts ? 'Add this camera’s video address in Settings first' : 'The video parts are still downloading');
      ensureDetector();
      if (partsNote.startsWith('The person finder')) partsNote = '';
      c.stop();
      f.brain.reset();
      if (b.x !== undefined) f.brain.pick({ x: unit(b.x, 0), y: unit(b.y, 0) });
      f.on = true; f.at = Date.now(); f.status = 'looking';
      refreshFeeds();
      onChange();
    },
    'follow/off': (b) => { cam(b); stopFollowing(b.camera); },
    'follow/pace': (b) => { cam(b); if (!Object.hasOwn(PACES, b.pace)) fail(400, 'Unknown pace'); follow.get(b.camera).brain.pace = b.pace; onChange(); },
    'mix/level': (b) => x32.setLevel(b.id, unit(b.level, 0)),
    'mix/on': (b) => x32.setOn(b.id, bool(b.on)),
    'pp/next': () => pp.next(),
    'pp/previous': () => pp.previous(),
    'pp/clear': () => pp.clear('all'),
    'pp/look': (b) => pp.setLook(key(b.id)),
    'pp/slide': (b) => pp.showSlide(key(b.playlist), whole(b.index, 0, 9999), whole(b.cue, 0, 9999)),
  };
  const number = (v) => (/^\d{1,4}$/.test(v ?? '') ? Number(v) : fail(400, 'Bad number'));
  const gets = {
    'pp/looks': () => pp.looks(),
    'pp/playlists': (q) => (q.has('playlist') ? pp.playlistItems(key(q.get('playlist'))) : pp.playlists()),
    'pp/slides': async (q) => ({ count: await pp.slideCount(key(q.get('playlist')), number(q.get('index'))) }),
  };
  const admin = {
    'GET config': () => store.editable(),
    'GET devices': async () => (parts ? listDevices(parts.ffmpeg) : fail(503, 'The video parts are still downloading')),
    'GET x32/scan': async () => {
      const names = await x32.scanNames();
      return names.filter((n) => /^(ch|auxin|fxrtn|bus):/.test(n.target));
    },
    'PUT config': (b) => { store.update(validate(b)); connect(); onChange(); return store.editable(); },
  };

  async function readBody(req) {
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
      if (req.method !== 'GET' || !PAGES.has(name)) fail(404, 'Not found');
      res.setHeader('content-type', TYPES[extname(name)]);
      res.setHeader('cache-control', 'no-cache');
      res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'");
      return res.end(PAGES.get(name));
    }

    const route = url.pathname.slice(5);
    if (route === 'login' && req.method === 'POST') return json(login(req, res, (await readBody(req)).pin));
    const r = role(req);
    if (route === 'me') return json({ role: r });
    if (!r) fail(401, 'Enter the PIN to continue');

    const a = `${req.method} ${route}`;
    if (Object.hasOwn(admin, a)) {
      if (r !== 'admin') fail(403, 'Enter the Settings PIN');
      return json(await admin[a](req.method === 'GET' ? null : await readBody(req)));
    }
    if (a === 'GET events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`retry: 2000\ndata: ${JSON.stringify(snapshot())}\n\n`);
      viewers.add(res);
      return res.on('close', () => viewers.delete(res));
    }
    if (a === 'GET video') {
      const w = { res, ids: (url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 9), next: new Map() };
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      for (const id of w.ids) if (latest.has(id) && feeds.get(id)?.status === 'playing') w.next.set(id, latest.get(id));
      watchers.add(w);
      res.on('drain', () => pump(w));
      res.on('close', () => { watchers.delete(w); if (!closed) refreshFeeds(); });
      pump(w);
      return refreshFeeds();
    }
    if (a === 'GET pp/thumb') {
      const q = url.searchParams;
      const img = await pp.slideThumb(key(q.get('playlist')), number(q.get('index')), number(q.get('cue')));
      const type = img.headers.get('content-type') ?? '';
      res.setHeader('content-type', /^image\/(jpeg|png)/.test(type) ? type : 'image/jpeg');
      res.setHeader('cache-control', 'private, max-age=60');
      return Readable.fromWeb(img.body).on('error', () => res.destroy()).pipe(res);
    }
    if (req.method === 'POST' && Object.hasOwn(posts, route)) return json(await posts[route](await readBody(req)));
    if (req.method === 'GET' && Object.hasOwn(gets, route)) return json(await gets[route](url.searchParams));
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
  const ready = prepare();

  return {
    server, store, ready, snapshot,
    close() {
      closed = true;
      clearInterval(heartbeat); clearInterval(watchdog); clearTimeout(pending);
      disconnect();
      detector?.close();
      for (const v of viewers) v.end();
      server.close(); server.closeAllConnections();
    },
  };
}

export function startBroadcast(options) {
  const port = Number(process.env.PORT) || 8090;
  const app = createBroadcast(options);
  app.server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? 'Broadcast is already running in another window.' : err);
    process.exit(1);
  });
  // Leave cameras still when the window is closed or Ctrl+C is pressed.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { app.close(); setTimeout(() => process.exit(0), 200); });
  app.server.listen(port, () => {
    const ips = Object.values(networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
    const pins = JSON.parse(readFileSync(options.mainFile, 'utf8'));
    console.log(`\n  Broadcast is running${options.demo ? ' (DEMO: nothing real is connected)' : ''}\n`);
    console.log(`  On this computer:    http://localhost:${port}`);
    for (const ip of ips) console.log(`  On iPads:            http://${ip}:${port}`);
    console.log(`\n  These are the same PINs as the AVL app:\n  Full controls PIN: ${pins.fullPin}   (to use Broadcast)\n  Settings PIN:      ${pins.adminPin}   (to set it up)\n\n  Keep this window open. Press Ctrl+C to stop.\n`);
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const mainFile = process.env.AVL_CONFIG || settingsFile(ROOT);
  const folder = dirname(mainFile), configFile = join(folder, 'broadcast.json');
  if (process.argv.includes('--check')) {
    // Used by update.js: prove this version loads with copies of the real settings, then quit.
    const dir = mkdtempSync(join(tmpdir(), 'avlb-check-'));
    try {
      if (existsSync(mainFile)) copyFileSync(mainFile, join(dir, 'config.json'));
      if (existsSync(configFile)) copyFileSync(configFile, join(dir, 'broadcast.json'));
      new BroadcastConfig(join(dir, 'broadcast.json'), new ConfigStore(join(dir, 'config.json')).data);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } else {
    new ConfigStore(mainFile); // makes the PINs if the AVL app has never run
    startBroadcast({ configFile, mainFile, getParts: (say) => ensureParts(join(folder, 'parts'), (t) => { console.log(`  ${t}...`); say(t); }) });
  }
}
