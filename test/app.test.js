import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server.js';
import { decode, encode, f, i } from '../lib/osc.js';
import { dbToFader, faderToDb, stripPaths, X32 } from '../lib/x32.js';
import { parseAddress } from '../lib/lightkey.js';
import { countLeading } from '../lib/propresenter.js';
import { parseLink, Spotify } from '../lib/spotify.js';
import { ConfigStore, settingsFile } from '../lib/config.js';
import { fakeLightkey, fakeProPresenter, fakeSpotify, fakeX32 } from '../tools/simulators.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) { const v = await check(); if (v) return v; }
  assert.fail(`timed out: ${check}`);
}

let x, l, p, app, base, cookie = '';
const sp = fakeSpotify();
const signIn = async (pin) => { cookie = ''; cookie = (await call('POST', 'login', { pin })).headers.get('set-cookie').split(';')[0]; };
const call = async (method, path, body = method === 'POST' ? {} : undefined, headers = {}) => {
  const res = await fetch(`${base}/api/${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie, ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
};
async function snapshot() {
  const ctl = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: { cookie }, signal: ctl.signal });
  let text = '';
  for await (const c of res.body) { text += Buffer.from(c); if (/data: .*\n\n/.test(text)) break; }
  ctl.abort();
  return JSON.parse(/data: (.*)\n\n/.exec(text)[1]);
}

before(async () => {
  [x, l, p] = await Promise.all([fakeX32({ names: { '/ch/01': 'Pastor', '/dca/1': 'Band', '/main/st': 'Mains', '/main/m': 'Subs' } }), fakeLightkey(), fakeProPresenter({ mediaCount: 130 })]);
  const file = join(mkdtempSync(join(tmpdir(), 'avl-')), 'config.json');
  const at = (d) => ({ host: '127.0.0.1', port: d.port });
  writeFileSync(file, JSON.stringify({
    adminPin: '9999', fullPin: '5678', accessPin: '', x32: at(x), lightkey: at(l), propresenter: at(p),
    lights: [{ id: 'house', label: 'House', address: '/live/P/cue/House/activate' }],
    scenes: [{ id: 'walk', label: 'Walk-in', address: '/live/P/cue/Walk_In/toggle' }],
    colors: [{ id: 'wash', label: 'Wash', fixtures: 'Par 1, Wall *' }],
    mics: [{ id: 'm1', label: '', target: 'ch:1', maxDb: 0 }],
    music: [{ id: 'band', label: 'Band', target: 'dca:1', maxDb: -10 }],
    speakers: [{ id: 'subs', label: 'Subs', target: 'mono:1', maxDb: 0 }],
    spotify: { enabled: true, playlists: [{ id: 'pre', label: 'Pre', link: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc' }, { id: 'team', label: 'Team', simple: false, link: `spotify:album:${'a'.repeat(22)}` }] },
  }));
  app = createApp({ configFile: file, runSpotify: sp.run });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await until(async () => { const s = await snapshot(); return s.strips.m1.level !== null && s.strips.band.on !== null && s.status.propresenter === 'ready'; });
});
after(() => { app.close(); x.close(); l.close(); p.close(); });

test('OSC bytes match the spec', () => {
  assert.equal(encode('/ch/01/mix/fader', [f(0.5)]).toString('hex'), Buffer.from('/ch/01/mix/fader\0\0\0\0,f\0\0').toString('hex') + '3f000000');
  assert.deepEqual(decode(encode('/a', [i(3), { type: 's', value: 'four' }])), { address: '/a', args: [3, 'four'] });
  assert.equal(decode(Buffer.from('/abc')), null);
  assert.equal(decode(Buffer.from('/a\0\0,f\0\0')), null);
});

test('fader taper and paths', () => {
  for (const [v, db] of [[0.75, 0], [0.5, -10], [0.25, -30], [0.0625, -60], [1, 10]]) { assert.equal(faderToDb(v), db); assert.equal(dbToFader(db), v); }
  assert.equal(stripPaths('ch:1').fader, '/ch/01/mix/fader');
  assert.equal(stripPaths('dca:8').on, '/dca/8/on');
  assert.equal(stripPaths('main:1').fader, '/main/st/mix/fader');
  for (const t of ['ch:33', 'ch:0', 'constructor:1', '', undefined]) assert.equal(stripPaths(t), null);
});

test('Lightkey addresses', () => {
  assert.equal(parseAddress('/live/P/cue/A/activate').fader, '/live/P/cue/A/intensity');
  assert.equal(parseAddress('/live/P/frame/F/cue/A').off, '/live/P/frame/F/cue/A/deactivate');
  assert.deepEqual(parseAddress('/output/master'), { fader: '/output/master' });
  for (const a of ['', 'x', '/live/My Page/cue/A/activate', '/live/stop']) assert.equal(parseAddress(a), null);
});

test('slide counting', async () => {
  for (const n of [0, 1, 7, 8, 9, 33, 100]) assert.equal(await countLeading(async (k) => k < n), n);
});

test('mixer: level, limit, mute, and changes made at the desk', async () => {
  assert.equal((await call('POST', 'strip/level', { id: 'm1', level: 0.25 })).status, 200);
  await until(() => x.log.some((m) => m.address === '/ch/01/mix/fader' && m.value === 0.25));
  await call('POST', 'strip/level', { id: 'band', level: 1 });
  await until(() => x.values.get('/dca/1/fader').value === 0.5); // capped at -10 dB
  await call('POST', 'strip/on', { id: 'm1', on: false });
  await until(() => x.values.get('/ch/01/mix/on').value === 0);
  await wait(400);
  x.set('/ch/01/mix/fader', f(0.6));
  await until(async () => Math.abs((await snapshot()).strips.m1.level - 0.6) < 0.001);
  assert.equal((await snapshot()).strips.m1.name, 'Pastor');
});

test('music fades gradually and a new move cancels the fade', async () => {
  await call('POST', 'strip/level', { id: 'band', level: 0.5 });
  const from = x.log.length;
  await call('POST', 'strip/level', { id: 'band', level: 0, fadeMs: 400 });
  await until(() => x.values.get('/dca/1/fader').value === 0);
  assert.ok(x.log.length - from > 5);
  await call('POST', 'strip/level', { id: 'band', level: 0.5, fadeMs: 1000 });
  await wait(200);
  await call('POST', 'strip/level', { id: 'band', level: 0.1 });
  await wait(1100);
  assert.ok(Math.abs(x.values.get('/dca/1/fader').value - 0.1) < 0.001);
});

test('Lightkey: slider and scenes', async () => {
  await call('POST', 'light/level', { id: 'house', level: 0.5, fadeMs: 2000 }); // unknown start: no fade
  await until(() => l.log.at(-1)?.address === '/live/P/cue/House/intensity' && l.log.at(-1).value === 0.5);
  await call('POST', 'light/scene', { id: 'walk', on: true });
  await until(() => l.log.at(-1).address === '/live/P/cue/Walk_In/activate');
  await call('POST', 'light/scene', { id: 'walk', on: false });
  await until(() => l.log.at(-1).address === '/live/P/cue/Walk_In/deactivate');
});

test('saving settings keeps known light levels', async () => {
  const { Lightkey } = await import('../lib/lightkey.js');
  const old = new Lightkey({ faders: [{ id: 'a', address: '/live/P/cue/A/activate' }] });
  old.faders.get('a').level = 0.4;
  const next = new Lightkey({ faders: [{ id: 'b', address: '/live/P/cue/A' }, { id: 'c', address: '/live/P/cue/C' }], previous: old });
  assert.deepEqual(next.state().faders, { b: { level: 0.4 }, c: { level: null } });
});

test('simple page cannot reach full controls, and can be returned to', async () => {
  let s = await snapshot();
  assert.equal(s.view, 'simple');
  assert.deepEqual([s.layout.speakers, s.strips.subs, s.layout.playlists.map((q) => q.id)], [[], undefined, ['pre']]);
  assert.equal((await call('POST', 'strip/level', { id: 'subs', level: 0.1 })).status, 404);
  assert.equal((await call('POST', 'strip/on', { id: 'subs', on: false })).status, 404);
  assert.equal((await call('POST', 'spotify/list', { id: 'team' })).status, 404);
  assert.equal((await call('GET', 'pp/playlists')).status, 403);
  await signIn('5678');
  assert.equal((await call('GET', 'config')).status, 403);
  s = await snapshot();
  assert.equal(s.view, 'full');
  assert.equal(s.strips.subs.name, 'Subs');
  assert.equal((await call('POST', 'strip/level', { id: 'subs', level: 0.25 })).status, 200);
  await until(() => x.values.get('/main/m/mix/fader').value === 0.25);
  cookie = (await call('POST', 'simple')).headers.get('set-cookie').split(';')[0];
  assert.equal((await snapshot()).view, 'simple');
  cookie = '';
});

test('Spotify: opens, plays a playlist, skips, pauses', async () => {
  assert.equal((await call('POST', 'spotify/list', { id: 'pre' })).status, 200);
  assert.deepEqual(sp.log, ['open', 'list spotify:playlist:37i9dQZF1DXcBWIGoYBM5M']);
  assert.deepEqual((await snapshot()).spotify, { status: 'playing', title: 'Morning Light', artist: 'Demo Band', problem: '' });
  await call('POST', 'spotify/next'); await call('POST', 'spotify/pause');
  const s = (await snapshot()).spotify;
  assert.deepEqual([s.status, s.title], ['paused', 'Still Waters']);
  const id = '37i9dQZF1DXcBWIGoYBM5M';
  assert.equal(parseLink(`https://open.spotify.com/intl-de/album/${id}`), `spotify:album:${id}`);
  for (const bad of ['', 'https://evil.com/playlist/x', `spotify:playlist:${id}" & quit`, 'https://spotify.link/abc']) assert.equal(parseLink(bad), null);
  const blocked = new Spotify({ enabled: true, run: async () => { throw Object.assign(new Error('no'), { code: 'denied' }); } });
  await assert.rejects(blocked.command('play'), /Automation/);
  await until(() => blocked.now.status === 'denied');
  blocked.close();
});

test('updating keeps settings from the first version', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  const old = join(home, 'Desktop', 'church-avl', 'data');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'config.json'), JSON.stringify({ churchName: 'Rest', adminPin: '123456', accessPin: '', secret: 's', x32: { host: '10.0.0.5', port: 10023 }, mics: [{ id: 'a', label: 'P', target: 'ch:1', maxDb: 0 }] }));
  const file = settingsFile(join(home, 'Downloads', 'church-avl 2'), home);
  assert.equal(file, join(home, '.church-avl', 'config.json'));
  const { data } = new ConfigStore(file);
  assert.deepEqual([data.adminPin, data.x32.host, data.mics[0].simple, data.speakers.length], ['123456', '10.0.0.5', true, 0]);
  assert.match(data.fullPin, /^\d{6}$/);
  assert.equal(JSON.parse(readFileSync(file)).fullPin, data.fullPin);
});

test('light colors: set, hand back, and hidden from the simple page', async () => {
  cookie = '';
  assert.equal((await call('POST', 'light/color', { id: 'wash', color: 'red' })).status, 404);
  await signIn('5678');
  l.log.length = 0;
  assert.equal((await call('POST', 'light/color', { id: 'wash', color: 'orange' })).status, 200);
  await until(() => l.log.length === 2);
  assert.deepEqual(l.log.map((m) => m.address), ['/fixture/Par_1/overrides/color', '/fixture/Wall_*/overrides/color']);
  assert.deepEqual(l.log[0].args.map((v) => +v.toFixed(2)), [1, 0.35, 0]);
  assert.equal((await snapshot()).lightkey.colors.wash.last, 'orange');
  await call('POST', 'light/color', { id: 'wash', color: 'normal' });
  await until(() => l.log.at(-1).address === '/fixture/Wall_*/overrides/color/clear');
  assert.equal((await call('POST', 'light/color', { id: 'wash', color: 'plaid' })).status, 400);
  cookie = '';
});

test('lock shuts out everyone, even signed-in devices, until the Settings PIN', async () => {
  await signIn('5678'); const full = cookie;
  assert.equal((await call('POST', 'lock')).status, 403);
  await signIn('9999'); const admin = cookie;
  assert.equal((await call('POST', 'lock')).status, 200);
  for (const c of ['', full, admin]) {
    cookie = c;
    for (const path of ['strip/on', 'pp/next', 'spotify/play', 'light/level', 'unlock', 'simple']) assert.equal((await call('POST', path)).status, 423, path);
    assert.equal((await call('GET', 'config')).status, 423);
    assert.deepEqual(Object.keys(await snapshot()), ['locked', 'churchName']);
  }
  assert.ok(JSON.parse(readFileSync(app.store.file)).locked); // survives a restart
  cookie = '';
  assert.equal((await call('POST', 'login', { pin: '5678' })).status, 401);
  await signIn('9999');
  assert.equal((await call('POST', 'pp/next')).status, 200); // this device only
  assert.equal((await snapshot()).othersLocked, true);
  assert.equal((await call('POST', 'unlock')).status, 200);
  cookie = full;
  assert.equal((await call('POST', 'pp/next')).status, 200);
  cookie = '';
});

test('ProPresenter: browse, show, clear', async () => {
  await signIn('5678');
  const [list] = (await call('GET', 'pp/media')).data;
  assert.deepEqual([list.name, list.folder], ['Service Media', 'Sunday']);
  const items = (await call('GET', `pp/media?playlist=${list.id}`)).data;
  assert.equal(items.length, 130); // crosses the 100-item page
  assert.equal((await call('POST', 'pp/media', { playlist: list.id, item: items[0].id })).status, 200);
  await until(async () => (await snapshot()).live.layers.media);
  const thumb = await fetch(`${base}/api/pp/thumb/media?id=${items[0].id}`);
  assert.equal(thumb.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await thumb.arrayBuffer()).toString('latin1', 1, 4), 'PNG');
  const [pl] = (await call('GET', 'pp/playlists')).data;
  assert.equal((await call('GET', `pp/slides?playlist=${pl.id}&index=3`)).data.count, 5);
  await call('POST', 'pp/slide', { playlist: pl.id, index: 3, cue: 1 });
  await until(async () => (await snapshot()).live.text === 'Psalm 23');
  await call('POST', 'pp/next');
  await until(async () => (await snapshot()).live.text === 'The Lord is my shepherd');
  await call('POST', 'pp/clear', { layer: 'all' });
  assert.ok(!p.live.slide && !p.live.media);
  assert.ok(!p.log.includes('GET /v1/clear/layer/audio'));
  await call('POST', 'pp/screens', { on: false });
  await until(async () => (await snapshot()).live.screensOn === false);
});

test('bad input is refused', async () => {
  for (const [path, body] of [['strip/level', { id: 'm1', level: 2 }], ['strip/level', { id: 'm1', level: '1' }], ['strip/on', { id: 'm1', on: 1 }], ['pp/media', { playlist: '../x', item: 'a' }], ['pp/clear', { layer: 'nope' }]]) assert.equal((await call('POST', path, body)).status, 400, path);
  assert.equal((await call('POST', 'strip/level', { id: 'zzz', level: 0 })).status, 404);
  assert.equal((await fetch(`${base}/api/pp/next`, { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await fetch(`${base}/../server.js`)).status, 404);
  assert.equal((await fetch(`${base}/data/config.json`)).status, 404);
});

test('unreachable gear is reported, not guessed', async () => {
  const dead = new X32({ host: '127.0.0.1', port: 9, strips: [{ id: 'a', target: 'ch:1' }] });
  await wait(100);
  assert.equal(dead.online, false);
  assert.throws(() => dead.setLevel('a', 0.5), /not connected/);
  dead.close();
});

test('PINs guard settings and, when set, everything', async () => {
  cookie = '';
  assert.equal((await call('GET', 'config')).status, 403);
  assert.equal((await call('POST', 'login', { pin: '0000' })).status, 401);
  const ok = await call('POST', 'login', { pin: '9999' });
  cookie = ok.headers.get('set-cookie').split(';')[0];
  const { data } = await call('GET', 'config');
  assert.ok(!('adminPin' in data) && !('secret' in data));
  assert.equal((await call('GET', 'x32/scan')).data.find((t) => t.target === 'ch:1').name, 'Pastor');
  assert.equal((await call('PUT', 'config', { ...data, x32: { host: 'http://x', port: 1 } })).status, 400);
  assert.equal((await call('PUT', 'config', { ...data, accessPin: '9999' })).status, 400);
  assert.equal((await call('PUT', 'config', { ...data, accessPin: '4321' })).status, 200);
  const admin = cookie; cookie = '';
  assert.equal((await call('POST', 'pp/next')).status, 401);
  cookie = (await call('POST', 'login', { pin: '4321' })).headers.get('set-cookie').split(';')[0];
  assert.equal((await call('POST', 'pp/next')).status, 200);
  assert.equal((await call('GET', 'config')).status, 403);
  cookie = admin;
  for (let n = 0; n < 5; n++) await call('POST', 'login', { pin: '1' });
  assert.equal((await call('POST', 'login', { pin: '9999' })).status, 429);
});
