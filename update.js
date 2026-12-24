// Runs just before the app starts. Fetches the newest version from GitHub and
// swaps it in only if it checks out; on any problem the current version stays.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE = 'https://codeload.github.com/Mitchell-Nicholson/church-avl/tar.gz/refs/heads/main';
const WORK = '.update';
// Things that belong to this computer, not to the app.
const KEEP = new Set(['runtime', 'runtime.tmp', 'data', WORK, '.DS_Store']);

function fingerprint(folder) {
  const hash = createHash('sha256');
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === '.DS_Store' || (!prefix && KEEP.has(e.name))) continue;
      const name = prefix + e.name;
      if (e.isDirectory()) walk(join(dir, e.name), `${name}/`);
      else hash.update(`${name}\0`).update(createHash('sha256').update(readFileSync(join(dir, e.name))).digest());
    }
  };
  walk(folder, '');
  return hash.digest('hex');
}

/** Puts every item from `from` into `app`; undoes everything if one step fails. */
function swap(app, from, old) {
  const undo = [];
  mkdirSync(old, { recursive: true });
  try {
    for (const name of readdirSync(from)) {
      if (KEEP.has(name)) continue;
      const target = join(app, name);
      if (existsSync(target)) {
        renameSync(target, join(old, name));
        undo.push(() => renameSync(join(old, name), target));
      }
      renameSync(join(from, name), target);
      undo.push(() => renameSync(target, join(from, name)));
    }
  } catch (err) {
    for (const step of undo.reverse()) step();
    throw err;
  }
}

/** Returns 'updated', 'current', 'offline', 'failed' or 'skipped'. */
export async function update(app, { source = SOURCE, timeout = 10000 } = {}) {
  if (existsSync(join(app, '.git'))) return 'skipped'; // a developer's copy
  const work = join(app, WORK);
  let data;
  try {
    const res = await fetch(source, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = Buffer.from(await res.arrayBuffer());
  } catch { return 'offline'; }
  try {
    rmSync(work, { recursive: true, force: true });
    const fresh = join(work, 'new');
    mkdirSync(fresh, { recursive: true });
    writeFileSync(join(work, 'new.tar.gz'), data);
    execFileSync('tar', ['-xzf', 'new.tar.gz', '-C', 'new', '--strip-components', '1'], { cwd: work, stdio: 'ignore' });
    if (fingerprint(fresh) === fingerprint(app)) return 'current';
    // The new version must load, and accept this church's settings, before it replaces anything.
    for (const part of ['server.js', join('broadcast', 'server.js')]) {
      if (existsSync(join(fresh, part))) execFileSync(process.execPath, [join(fresh, part), '--check'], { stdio: 'ignore', timeout: 20000 });
    }
    swap(app, fresh, join(work, 'old'));
    return 'updated';
  } catch (err) {
    if (process.env.AVL_DEBUG) console.error(err);
    return 'failed';
  } finally {
    try { rmSync(work, { recursive: true, force: true }); } catch { /* cleared next time */ }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log('Checking for updates...');
  const result = await update(dirname(fileURLToPath(import.meta.url)));
  console.log({
    updated: 'Updated to the newest version.',
    current: 'You have the newest version.',
    offline: "Couldn't reach GitHub, so starting the version you have.",
    failed: "The update didn't work, so starting the version you have.",
    skipped: 'Developer copy: updates are off.',
  }[result]);
}
