import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { update } from '../update.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCHER = 'Start AVL (Mac).command';
let server, source, tarball;
const copy = () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'avl-up-')), 'church-avl-main');
  cpSync(ROOT, dir, { recursive: true, filter: (f) => !/[\\/](\.git|runtime|data)$/.test(f) });
  return dir;
};
const publish = (dir) => { tarball = execFileSync('tar', ['-czf', '-', '-C', dirname(dir), 'church-avl-main'], { maxBuffer: 1e8 }); };

before(async () => {
  process.env.AVL_CONFIG = join(mkdtempSync(join(tmpdir(), 'avl-cfg-')), 'config.json');
  server = createServer((q, r) => (tarball ? r.end(tarball) : r.writeHead(500).end()));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  source = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('installs a newer version, drops removed files, keeps this computer\'s own', async () => {
  const app = copy(), next = copy();
  mkdirSync(join(app, 'runtime')); writeFileSync(join(app, 'runtime', 'node'), 'mine');
  writeFileSync(join(app, 'lib', 'gone.js'), '');
  writeFileSync(join(next, 'public', 'style.css'), 'new look');
  publish(next);
  assert.equal(await update(app, { source }), 'updated');
  assert.equal(readFileSync(join(app, 'public', 'style.css'), 'utf8'), 'new look');
  assert.equal(readFileSync(join(app, 'runtime', 'node'), 'utf8'), 'mine');
  assert.ok(!existsSync(join(app, 'lib', 'gone.js')));
  assert.ok(!readdirSync(app).includes('.update'));
  if (process.platform !== 'win32') assert.ok(statSync(join(app, LAUNCHER)).mode & 0o100);
  assert.equal(await update(app, { source }), 'current');
});

test('a broken, incompatible or damaged version is refused', async () => {
  const app = copy();
  const good = readFileSync(join(app, 'server.js'), 'utf8');
  const broken = copy(); writeFileSync(join(broken, 'server.js'), 'this is not code'); publish(broken);
  assert.equal(await update(app, { source }), 'failed');
  const missing = copy(); rmSync(join(missing, 'lib', 'x32.js')); publish(missing);
  assert.equal(await update(app, { source }), 'failed');
  tarball = tarball.subarray(0, 500);
  assert.equal(await update(app, { source }), 'failed');
  assert.equal(readFileSync(join(app, 'server.js'), 'utf8'), good);
  assert.ok(existsSync(join(app, 'lib', 'x32.js')));
});

test('no internet leaves everything alone', async () => {
  tarball = null;
  assert.equal(await update(copy(), { source }), 'offline');
  assert.equal(await update(copy(), { source: 'http://127.0.0.1:9' }), 'offline');
});
