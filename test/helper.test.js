import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createHelper, loadCode } from '../helper.js';
import { ConfigStore, validate } from '../lib/config.js';
import { runOnOtherMac, Spotify } from '../lib/spotify.js';
import { fakeSpotify } from '../tools/simulators.js';

const fake = fakeSpotify();
const link = `spotify:playlist:${'a'.repeat(22)}`;
let server, at;
before(async () => {
  server = createHelper({ code: '123456', run: fake.run });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  at = { host: '127.0.0.1', port: server.address().port };
});
after(() => server.close());

test('controls Spotify on another Mac', async () => {
  const s = new Spotify({ enabled: true, playlists: [{ id: 'p', link }], run: runOnOtherMac({ ...at, code: '123456' }) });
  await s.command('list', 'p');
  assert.deepEqual(s.now, { status: 'playing', title: 'Morning Light', artist: 'Demo Band' });
  await s.command('next'); await s.command('pause');
  assert.deepEqual([s.now.status, s.now.title], ['paused', 'Still Waters']);
  assert.deepEqual(fake.log, ['open', `list ${link}`, 'next', 'pause']);
  s.close();
});

test('refuses anything but Spotify commands', async () => {
  const send = (body) => fetch(`http://127.0.0.1:${at.port}/spotify`, { method: 'POST', headers: { 'x-helper-code': '123456' }, body: JSON.stringify(body) }).then((r) => r.status);
  const before = fake.log.length;
  for (const b of [{ name: 'quit' }, { name: 'constructor' }, { name: 'list', link: 'x" & do shell script "ls' }, null]) assert.equal(await send(b), 400);
  assert.equal(fake.log.length, before);
});

test('explains Mac problems, a missing helper and a wrong code', async () => {
  const denied = createHelper({ code: '123456', run: async () => { throw Object.assign(new Error(), { code: 'denied' }); } });
  await new Promise((r) => denied.listen(0, '127.0.0.1', r));
  await assert.rejects(runOnOtherMac({ host: '127.0.0.1', port: denied.address().port, code: '123456' })('status'), { code: 'denied' });
  denied.close();
  await assert.rejects(runOnOtherMac({ host: '127.0.0.1', port: 9, code: '123456' })('status'), { code: 'unreachable' });
  for (let n = 0; n < 5; n++) await assert.rejects(runOnOtherMac({ ...at, code: '000000' })('status'), { code: 'badcode' });
  await assert.rejects(runOnOtherMac({ ...at, code: '123456' })('status'), { code: 'badcode' }); // locked out for a minute
});

test('code is remembered; settings are checked and older ones still work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'help-'));
  assert.equal(loadCode(join(dir, 'a', 'h.json')), loadCode(join(dir, 'a', 'h.json')));
  const { data } = new ConfigStore(join(dir, 'c.json'));
  assert.equal(validate({ ...data, spotify: { enabled: true, playlists: [] } }).spotify.host, '');
  assert.throws(() => validate({ ...data, spotify: { ...data.spotify, host: '10.0.0.2', code: '12' } }), /6-digit/);
  assert.equal(validate({ ...data, spotify: { ...data.spotify, host: '10.0.0.2', code: '123456' } }).spotify.code, '123456');
});
