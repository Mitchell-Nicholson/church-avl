import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Follower } from '../broadcast/follow.js';
import { visca } from '../broadcast/ptz.js';
import { createBroadcast } from '../broadcast/server.js';
import { hidePassword, inputArgs, parseDevices } from '../broadcast/video.js';
import { validate } from '../broadcast/config.js';
import { ConfigStore } from '../lib/config.js';
import { sendPaths } from '../lib/x32.js';
import { fakeAtem, fakeCamera } from '../tools/broadcast-simulators.js';
import { fakeProPresenter, fakeX32 } from '../tools/simulators.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await wait(30); }
  assert.fail(`Timed out: ${what}`);
}

let atem, x32, pp, cams, app, base, cookie, dir;
const at = (d) => ({ host: '127.0.0.1', port: d.port });
const call = async (method, path, body, who = cookie) => {
  const res = await fetch(`${base}/api/${path}`, { method, headers: { cookie: who ?? '', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
};
const ok = async (path, body = {}) => { const r = await call('POST', path, body); assert.equal(r.status, 200, `${path}: ${r.data.error}`); return r.data; };

before(async () => {
  [atem, x32, pp, ...cams] = await Promise.all([fakeAtem(), fakeX32({ bus: 13, names: { '/ch/01': 'Pastor', '/ch/02': 'Host', '/bus/13': 'Livestream' } }), fakeProPresenter(), fakeCamera(), fakeCamera({ protocol: 'udp' }), fakeCamera({ protocol: 'sony' })]);
  dir = mkdtempSync(join(tmpdir(), 'avlb-test-'));
  const mainFile = join(dir, 'config.json'), configFile = join(dir, 'broadcast.json');
  writeFileSync(mainFile, JSON.stringify({ adminPin: '1234', fullPin: '5678', accessPin: '' }));
  new ConfigStore(mainFile);
  writeFileSync(configFile, JSON.stringify({ atem: at(atem), x32: at(x32), propresenter: at(pp), bus: 13, maxDb: 0, channels: ['ch:1', 'ch:2'], output: { kind: 'off' },
    cameras: cams.map((c, n) => ({ id: `cam${n + 1}`, name: `Cam ${n + 1}`, ...at(c), protocol: c.protocol, input: n + 1, video: '', presets: {} })) }));
  app = createBroadcast({ configFile, mainFile, getParts: () => Promise.reject(new Error('none')) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  cookie = (await call('POST', 'login', { pin: '5678' })).cookie;
  await until(() => { const s = app.snapshot(); return s.switcher && s.status.x32 === 'ready' && s.status.propresenter === 'ready' && s.cameras.every((c) => c.online) && s.strips.master.level !== null && s.strips['ch:1'].level !== null; }, 'everything connects');
});
after(() => { app?.close(); for (const d of [atem, x32, pp, ...(cams ?? [])]) d?.close(); setTimeout(() => process.exit(), 300).unref(); });

test('a PIN is always needed, and only the Settings PIN opens settings', async () => {
  assert.equal((await call('GET', 'config', null, '')).status, 401);
  assert.equal((await call('POST', 'atem/cut', {}, '')).status, 401);
  assert.equal((await call('GET', 'config')).status, 403);
  assert.equal((await call('POST', 'login', { pin: '9999' }, '')).status, 401);
  const admin = (await call('POST', 'login', { pin: '1234' }, '')).cookie;
  const { data } = await call('GET', 'config', null, admin);
  assert.equal(data.bus, 13);
  assert.equal(data.secret, undefined);
});

test('ATEM: switching, fading, overlay, recording and macros', async () => {
  assert.deepEqual(app.snapshot().switcher.inputs.slice(0, 2), [{ id: 1, name: 'Camera 1', extra: false }, { id: 2, name: 'Camera 2', extra: false }]);
  await ok('atem/preview', { input: 3 });
  await until(() => app.snapshot().switcher.preview === 3, 'preview changes');
  await ok('atem/cut');
  await until(() => app.snapshot().switcher.program === 3, 'cut takes the preview');
  assert.deepEqual(app.snapshot().cameras.map((c) => c.live), [false, false, true]);
  await ok('atem/auto'); await until(() => atem.log.includes('DAut'), 'fade');
  await ok('atem/program', { input: 1 }); await until(() => app.snapshot().switcher.program === 1, 'program');
  await ok('atem/black'); await until(() => app.snapshot().switcher.black, 'black');
  await ok('atem/black'); await until(() => !app.snapshot().switcher.black, 'picture back');
  await ok('atem/overlay', { on: true }); await until(() => app.snapshot().switcher.overlay, 'overlay');
  await ok('atem/record', { on: true }); await until(() => app.snapshot().switcher.recording, 'recording');
  assert.deepEqual(app.snapshot().switcher.macros, [{ id: 0, name: 'Picture in 2' }]);
  await ok('atem/macro', { id: 0 }); await until(() => atem.log.includes('MAct'), 'macro');
  assert.equal((await call('POST', 'atem/program', { input: 77 })).status, 404);
  assert.equal((await call('POST', 'atem/macro', { id: 5 })).status, 404);
});

test('VISCA commands match the published format', () => {
  const h = (b) => b.toString('hex');
  assert.equal(h(visca.drive(-1, 1)), '8101060118140101ff');
  assert.equal(h(visca.drive(0, 0)), '8101060101010303ff');
  assert.equal(h(visca.zoom(1)), '8101040727ff');
  assert.equal(h(visca.zoom(-0.01)), '8101040730ff');
  assert.equal(h(visca.zoom(0)), '8101040700ff');
  assert.equal(h(visca.recall(3)), '8101043f0203ff');
});

test('every kind of camera moves, and stops by itself if the tablet goes quiet', async () => {
  for (const [n, cam] of cams.entries()) {
    await ok('ptz/drive', { camera: `cam${n + 1}`, pan: 1, tilt: 0.5, zoom: 0 });
    await until(() => cam.speed.pan === 1 && cam.speed.tilt > 0, 'camera moves');
    await until(() => cam.speed.pan === 0 && cam.speed.tilt === 0, 'camera stops without being told', 1500);
    assert.ok(cam.at.pan > 0);
  }
  assert.equal((await call('POST', 'ptz/drive', { camera: 'cam1', pan: 5 })).status, 400);
  assert.equal((await call('POST', 'ptz/drive', { camera: 'nope', pan: 1 })).status, 404);
});

test('shots can be saved, named and recalled', async () => {
  cams[0].at.pan = 0.4;
  await ok('ptz/store', { camera: 'cam1', preset: 2, label: 'Pulpit' });
  await until(() => cams[0].saved[2], 'saved');
  cams[0].at.pan = -0.4;
  await ok('ptz/recall', { camera: 'cam1', preset: 2 });
  await until(() => Math.abs(cams[0].at.pan - 0.4) < 0.01, 'recalled');
  assert.equal(app.snapshot().cameras[0].presets[2], 'Pulpit');
  assert.equal(JSON.parse(readFileSync(join(dir, 'broadcast.json'), 'utf8')).cameras[0].presets[2], 'Pulpit');
});

test('slow moves finish by themselves and a hand on the joystick cancels them', async () => {
  await ok('ptz/move', { camera: 'cam1', move: 'zoom-in', seconds: 2 });
  await until(() => cams[0].speed.zoom > 0, 'zooming');
  assert.equal(app.snapshot().cameras[0].auto.name, 'zoom-in');
  await until(() => cams[0].speed.zoom === 0 && !app.snapshot().cameras[0].auto, 'finished', 3500);
  await ok('ptz/move', { camera: 'cam1', move: 'pan-left', seconds: 30 });
  await until(() => cams[0].speed.pan < 0, 'panning');
  await ok('ptz/drive', { camera: 'cam1', pan: 0, tilt: 0, zoom: 0 });
  await until(() => cams[0].speed.pan === 0 && !app.snapshot().cameras[0].auto, 'cancelled');
});

test('the shot cycle never moves a camera that is on air', async () => {
  await ok('ptz/store', { camera: 'cam1', preset: 3, label: 'Wide' });
  await ok('atem/program', { input: 1 });
  await until(() => app.snapshot().cameras[0].live, 'on air');
  cams[0].log.length = 0;
  await ok('ptz/tour', { camera: 'cam1', seconds: 5 });
  await wait(400);
  assert.ok(!cams[0].log.some((l) => l.startsWith('8101043f02')), 'stayed still on air');
  await ok('atem/program', { input: 2 });
  await until(() => cams[0].log.some((l) => l.startsWith('8101043f02')), 'moves once off air', 6500);
  await ok('ptz/stop', { camera: 'cam1' });
});

test('a camera that drops off is reported and comes back', async () => {
  cams[0].silence(true);
  await until(() => !app.snapshot().cameras[0].online, 'offline', 12000);
  assert.equal((await call('POST', 'ptz/home', { camera: 'cam1' })).status, 503);
  cams[0].silence(false);
  await until(() => app.snapshot().cameras[0].online, 'back', 8000);
});

test('the online mix can only touch its own bus', async () => {
  x32.log.length = 0;
  await ok('mix/level', { id: 'master', level: 0.5 });
  await ok('mix/level', { id: 'ch:1', level: 1 }); // capped at 0 dB
  await ok('mix/on', { id: 'ch:2', on: false });
  await until(() => x32.values.get('/ch/02/mix/13/on').value === 0, 'desk hears it');
  assert.equal(x32.values.get('/ch/01/mix/13/level').value, 0.75);
  const writes = x32.log;
  assert.ok(writes.length >= 3);
  for (const w of writes) assert.match(w.address, /^\/bus\/13\/mix\/|\/mix\/13\//);
  for (const id of ['main', 'ch:9', 'bus:1', '__proto__']) assert.notEqual((await call('POST', 'mix/level', { id, level: 0.5 })).status, 200);
  assert.equal(sendPaths('main', 13), null);
  assert.equal(sendPaths('bus:2', 13), null);
  assert.deepEqual([sendPaths('ch:4', 3).fader, sendPaths('auxin:5', 13).on], ['/ch/04/mix/03/level', '/auxin/05/mix/13/on']);
});

test('ProPresenter: slides and looks', async () => {
  await ok('pp/next');
  const looks = (await call('GET', 'pp/looks')).data;
  assert.equal(looks[0].name, 'Worship');
  await ok('pp/look', { id: looks[0].id });
});

test('settings are checked before they are kept', () => {
  const good = { atem: { host: '10.0.0.5' }, bus: 13, channels: ['ch:1'], cameras: [], output: { kind: 'off' } };
  const cam = { name: 'A', protocol: 'tcp', host: '10.0.0.6', input: 1 };
  assert.equal(validate(good).atem.port, 9910);
  assert.equal(validate({ ...good, cameras: [cam] }).cameras[0].port, 5678);
  assert.throws(() => validate({ ...good, bus: 17 }), /bus/);
  assert.throws(() => validate({ ...good, channels: ['main'] }), /channel/);
  assert.throws(() => validate({ ...good, cameras: [{ ...cam, video: 'file:///etc/passwd' }] }), /rtsp/);
  assert.throws(() => validate({ ...good, output: { kind: 'url', url: 'concat:/etc/passwd' } }), /address/);
});

test('video: passwords are hidden and Mac devices are read', () => {
  assert.equal(hidePassword('rtsp://admin:secret@10.0.0.6/1: 401'), 'rtsp://10.0.0.6/1: 401');
  assert.deepEqual(parseDevices('[AVFoundation indev @ 0x1] AVFoundation video devices:\n[AVFoundation indev @ 0x1] [0] USB Capture\n[AVFoundation indev @ 0x1] [1] Capture screen 1\n[AVFoundation indev @ 0x1] AVFoundation audio devices:\n[AVFoundation indev @ 0x1] [0] Mic\n'), ['USB Capture', 'Capture screen 1']);
  assert.ok(inputArgs({ kind: 'device', name: 'USB Capture' }, 1).includes('60'));
});

/* ---------- Following ---------- */
const box = (x, y = 0.22, w = 0.12, h = 0.5) => ({ x: x - w / 2, y, w, h, score: 0.9 });

test('following steers toward the person, rests when centred, stops when they are gone', () => {
  const f = new Follower('normal');
  assert.ok(f.update([box(0.8)], 0).pan > 0);
  assert.ok(new Follower().update([box(0.2)], 0).pan < 0);
  assert.ok(new Follower().update([box(0.5, 0.45)], 0).tilt < 0, 'person low in the picture: tilt down');
  assert.deepEqual([new Follower().update([box(0.55)], 0).pan, new Follower().update([box(0.55)], 0).tilt], [0, 0]);
  assert.deepEqual([f.update([], 200).pan, f.update([], 1500).status], [0, 'looking']);
});

test('following stays with its person when someone else walks past', () => {
  const f = new Follower();
  f.pick({ x: 0.3, y: 0.45 }, 0);
  f.update([box(0.3), box(0.8, 0.1, 0.3, 0.9)], 100);
  assert.ok(Math.abs(f.target.x + f.target.w / 2 - 0.3) < 0.05);
  f.update([box(0.85, 0.1, 0.3, 0.9)], 300); // ours hidden for a moment
  assert.ok(f.target.x + f.target.w / 2 < 0.4, 'did not jump to the other person');
});

test('following settles on a moving person without overshooting back and forth', () => {
  for (const pace of ['gentle', 'normal', 'quick']) {
    const f = new Follower(pace);
    let person = 0.9, camera = 0.5, flips = 0, last = 0;
    const delayed = [];
    for (let t = 0; t < 20000; t += 160) {
      delayed.push(person - camera + 0.5);
      const seen = delayed.length > 3 ? delayed[delayed.length - 4] : 0.5; // about half a second of video delay
      const { pan } = f.update([box(Math.max(0.01, Math.min(0.99, seen)))], t);
      camera += pan * 0.6 * 0.16; // a picture-width in under two seconds at full speed
      if (pan && last && Math.sign(pan) !== Math.sign(last)) flips++;
      if (pan) last = pan;
    }
    assert.ok(Math.abs(person - camera) < 0.12, `${pace} ends centred`);
    assert.ok(flips <= 1, `${pace} changed direction ${flips} times`);
  }
});
