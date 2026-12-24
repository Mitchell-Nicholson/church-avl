// Runs on the Mac that plays Spotify, when that isn't the Mac running the app.
// It accepts only the few Spotify commands in lib/spotify.js, and only with the code.
import { randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HELPER_PORT, parseLink, runOnMac } from './lib/spotify.js';

const COMMANDS = new Set(['status', 'open', 'play', 'pause', 'next', 'previous', 'list']);

/** The code is made once and remembered, so pairing survives restarts. */
export function loadCode(file) {
  try {
    const { code } = JSON.parse(readFileSync(file, 'utf8'));
    if (/^\d{6}$/.test(code)) return code;
  } catch { /* first run */ }
  const code = String(randomInt(100000, 1000000));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ code }), { mode: 0o600 });
  return code;
}

export function createHelper({ code, run = runOnMac }) {
  const wrong = new Map();
  let status = null;
  const right = (given) => { const a = Buffer.from(String(given ?? '')), b = Buffer.from(code); return a.length === b.length && timingSafeEqual(a, b); };

  async function handle(req) {
    if (req.method !== 'POST' || req.url !== '/spotify') return [404, {}];
    const who = req.socket.remoteAddress, w = wrong.get(who);
    const recent = w && Date.now() - w.at < 60000 ? w.count : 0;
    if (recent >= 5) return [429, { error: 'badcode' }];
    if (!right(req.headers['x-helper-code'])) { wrong.set(who, { count: recent + 1, at: Date.now() }); return [401, { error: 'badcode' }]; }
    let text = '';
    for await (const c of req) { text += c; if (text.length > 1000) return [413, {}]; }
    let body;
    try { body = JSON.parse(text); } catch { return [400, {}]; }
    const { name, link } = body ?? {};
    if (!COMMANDS.has(name)) return [400, {}];
    const uri = name === 'list' ? parseLink(link) : null;
    if (name === 'list' && !uri) return [400, {}];
    try {
      // Share one status check, so a waiting macOS permission question isn't asked repeatedly.
      if (name === 'status') return [200, { result: await (status ??= run('status').finally(() => { status = null; })) }];
      return [200, { result: await run(name, uri ? [uri] : []) }];
    } catch (err) { return [200, { error: err.code ?? 'failed' }]; }
  }

  return createServer((req, res) => {
    handle(req).catch(() => [500, {}]).then(([code, data]) => {
      res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify(data));
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const code = loadCode(join(homedir(), '.church-avl', 'spotify-helper.json'));
  const server = createHelper({ code });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? 'The Spotify helper is already running in another window.' : err);
    process.exit(1);
  });
  server.listen(HELPER_PORT, () => {
    const ips = Object.values(networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
    console.log('\n  The Spotify helper is running.\n\n  In the AVL app, open Settings > Spotify, choose "Another Mac" and enter:\n');
    console.log(`  IP address:   ${ips.join('  or  ') || 'not connected to a network'}`);
    console.log(`  Helper code:  ${code}\n\n  Keep this window open. Press Ctrl+C to stop.\n`);
    // Ask macOS for permission now, while someone is at this Mac.
    runOnMac('status').catch((err) => { if (err.code === 'denied' || err.code === 'missing') console.log(`  Problem: ${err.code === 'missing' ? 'Spotify is not installed on this Mac.' : 'allow Terminal to control Spotify in System Settings > Privacy & Security > Automation.'}\n`); });
  });
}
