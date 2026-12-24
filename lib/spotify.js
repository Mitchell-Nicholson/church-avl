import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const httpError = (message, status) => Object.assign(new Error(message), { status });
const SEP = '\x1f';

// Values are always passed as arguments, never pasted into the script text.
const SCRIPTS = {
  status: `on run argv
  if application "Spotify" is not running then return "closed"
  set sep to character id 31
  set theState to "stopped"
  set theTitle to ""
  set theArtist to ""
  tell application "Spotify"
    if player state is playing then set theState to "playing"
    if player state is paused then set theState to "paused"
    try
      set theTitle to (name of current track) as text
    end try
    try
      set theArtist to (artist of current track) as text
    end try
  end tell
  return theState & sep & theTitle & sep & theArtist
end run`,
  open: `on run argv
  if application "Spotify" is not running then
    tell application "Spotify" to launch
    delay 4
  end if
end run`,
  play: 'tell application "Spotify" to play',
  pause: 'tell application "Spotify" to pause',
  next: 'tell application "Spotify" to next track',
  previous: 'tell application "Spotify" to previous track',
  list: `on run argv
  set theLink to item 1 of argv
  tell application "Spotify" to play track theLink
end run`,
};

/** Runs one of the scripts above with the Mac's own osascript tool. */
export function runOnMac(name, args = []) {
  if (process.platform !== 'darwin') return Promise.reject(Object.assign(new Error('not a Mac'), { code: 'unsupported' }));
  if (!['/Applications', join(homedir(), 'Applications')].some((d) => existsSync(join(d, 'Spotify.app')))) {
    return Promise.reject(Object.assign(new Error('not installed'), { code: 'missing' }));
  }
  return new Promise((resolve, reject) => {
    // Long timeout: the first call waits while someone answers macOS's permission question.
    execFile('/usr/bin/osascript', ['-e', SCRIPTS[name], ...args], { timeout: 30000 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.replace(/\n$/, ''));
      reject(Object.assign(new Error(stderr.trim() || 'osascript failed'), { code: /-1743\b/.test(stderr) ? 'denied' : 'failed' }));
    });
  });
}

export const HELPER_PORT = 8081;

/** Like runOnMac, but asks helper.js on another Mac to do it. */
export function runOnOtherMac({ host, port = HELPER_PORT, code }) {
  return async (name, args = []) => {
    let data;
    try {
      const res = await fetch(`http://${host}:${port}/spotify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-helper-code': code },
        body: JSON.stringify({ name, link: args[0] }),
        signal: AbortSignal.timeout(name === 'status' ? 8000 : 40000),
      });
      data = await res.json();
    } catch { throw Object.assign(new Error('helper unreachable'), { code: 'unreachable' }); }
    if (typeof data.result === 'string') return data.result;
    throw Object.assign(new Error('helper error'), { code: data.error ?? 'failed' });
  };
}

/** Accepts a Spotify share link or URI; returns the URI, or null. */
export function parseLink(raw) {
  const m = /^(?:https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(playlist|album|artist|track)[/:]([A-Za-z0-9]{22})(?:\?\S*)?$/.exec(String(raw ?? '').trim());
  return m ? `spotify:${m[1]}:${m[2]}` : null;
}

export const PROBLEMS = {
  unsupported: 'Spotify control needs a Mac. If Spotify is on another Mac, choose that in Settings.',
  missing: 'Spotify is not installed on that Mac',
  denied: 'The Mac is blocking control of Spotify. On it, open System Settings > Privacy & Security > Automation and turn on Spotify under Terminal.',
  unreachable: "Can't reach the Mac that plays Spotify. Check that it is on and its Spotify helper window is open.",
  badcode: 'The Spotify helper code is wrong. Check it in Settings.',
  failed: 'Spotify is not responding',
};

export class Spotify {
  constructor({ enabled = false, playlists = [], run = runOnMac, watching = () => true, onChange = () => {}, pollMs = 2000 }) {
    Object.assign(this, { run, watching, onChange, pollMs });
    this.playlists = new Map(playlists.map((p) => [p.id, parseLink(p.link)]).filter(([, uri]) => uri));
    this.now = { status: enabled ? 'closed' : 'off', title: '', artist: '' };
    this.enabled = enabled;
    if (enabled) this.poll();
  }

  set(now) {
    if (this.closed || JSON.stringify(now) === JSON.stringify(this.now)) return;
    this.now = now;
    this.onChange();
  }

  async refresh() {
    try {
      const [status, title = '', artist = ''] = (await this.run('status')).split(SEP);
      const clean = (t) => (t === 'missing value' ? '' : t);
      this.set({ status, title: clean(title), artist: clean(artist) });
    } catch (err) { this.set({ status: PROBLEMS[err.code] ? err.code : 'failed', title: '', artist: '' }); }
  }

  async poll() {
    if (this.watching() && !this.busy) await this.refresh();
    if (!this.closed) this.timer = setTimeout(() => this.poll(), this.pollMs);
  }

  async command(name, id) {
    if (!this.enabled) throw httpError('Spotify is not turned on in Settings', 503);
    if (this.busy) throw httpError('Spotify is still working on the last tap', 409);
    const args = [];
    if (name === 'list') {
      if (!this.playlists.has(id)) throw httpError('Unknown playlist', 404);
      args.push(this.playlists.get(id));
    }
    this.busy = true;
    try {
      if (name === 'play' || name === 'list') await this.run('open');
      await this.run(name, args);
      await this.refresh();
    } catch (err) {
      throw httpError(PROBLEMS[err.code] ?? PROBLEMS.failed, 503);
    } finally { this.busy = false; }
  }

  close() { this.closed = true; clearTimeout(this.timer); }
}
