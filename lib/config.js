import { randomBytes, randomInt } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripPaths } from './x32.js';
import { parseAddress, parseFixtures } from './lightkey.js';
import { HELPER_PORT, parseLink } from './spotify.js';

const bad = (message) => { throw Object.assign(new Error(message), { status: 400 }); };

const DEFAULTS = {
  churchName: 'Church AVL',
  x32: { host: '', port: 10023 },
  lightkey: { host: '', port: 21600 },
  propresenter: { host: '', port: 50001 },
  lights: [],
  scenes: [],
  colors: [],
  mics: [],
  music: [],
  speakers: [],
  spotify: { enabled: false, host: '', port: HELPER_PORT, code: '', playlists: [] },
};

export function text(v, what, max = 40) {
  if (typeof v !== 'string') bad(`${what} is missing`);
  const s = v.trim();
  if (s.length > max) bad(`${what} is too long`);
  return s;
}
export function device(v, what) {
  const host = text(v?.host ?? '', `${what} address`, 100);
  if (host && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) bad(`${what}: "${host}" is not a valid address. Enter only the IP, like 192.168.1.50`);
  const port = Number(v?.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) bad(`${what}: the port must be a number from 1 to 65535`);
  return { host, port };
}
export function list(v, what, each) {
  if (!Array.isArray(v)) bad(`${what} is missing`);
  if (v.length > 40) bad(`${what}: 40 is the most you can add`);
  const seen = new Set();
  return v.map((x, n) => {
    const item = each(x ?? {}, `${what} #${n + 1}`);
    let id = /^[a-z0-9]{1,16}$/.test(x?.id ?? '') ? x.id : randomBytes(4).toString('hex');
    if (seen.has(id)) id = randomBytes(4).toString('hex');
    seen.add(id);
    return { id, ...item };
  });
}
function strip(x, what) {
  if (!stripPaths(x.target)) bad(`${what}: choose a mixer channel`);
  const maxDb = Number(x.maxDb ?? 0);
  if (!(maxDb >= -60 && maxDb <= 10)) bad(`${what}: the loudest level must be between -60 and 10 dB`);
  return { label: text(x.label ?? '', `${what} name`), target: x.target, maxDb };
}
function playlist(x, what) {
  const label = text(x.label ?? '', `${what} name`);
  if (!label) bad(`${what} needs a name`);
  const link = text(x.link ?? '', `${what} link`, 250);
  if (!parseLink(link)) bad(`${what} ("${label}"): in Spotify, use Share > Copy link to playlist, and paste that`);
  return { label, link };
}
function colorGroup(x, what) {
  const label = text(x.label ?? '', `${what} name`);
  if (!label) bad(`${what} needs a name`);
  const fixtures = text(x.fixtures ?? '', `${what} fixtures`, 1000);
  if (!parseFixtures(fixtures)) bad(`${what} ("${label}"): enter the fixture names from Lightkey, separated by commas`);
  return { label, fixtures };
}
/** A blank host means Spotify is on the same Mac as this app. */
function spotifyMac(x) {
  const at = device({ host: x.host ?? '', port: x.port ?? HELPER_PORT }, 'Spotify Mac');
  const code = at.host ? text(x.code ?? '', 'Spotify helper code') : '';
  if (at.host && !/^\d{6}$/.test(code)) bad('Enter the 6-digit code shown in the Spotify helper window');
  return { enabled: x.enabled === true, ...at, code };
}
/** Adds the "show on the simple page" choice to an item. */
const shown = (each, byDefault) => (x, what) => ({ ...each(x, what), simple: typeof x.simple === 'boolean' ? x.simple : byDefault });
function light(needsCue) {
  return (x, what) => {
    const label = text(x.label ?? '', `${what} name`);
    if (!label) bad(`${what} needs a name`);
    const address = text(x.address ?? '', `${what} address`, 250);
    const parsed = parseAddress(address);
    if (!parsed || (needsCue && !parsed.on)) bad(`${what} ("${label}"): paste the address from Lightkey's External Control > Copy OSC Address`);
    return { label, address };
  };
}

/** Checks everything that came from the settings page; throws a readable error. */
export function validate(input) {
  return {
    churchName: text(input?.churchName ?? '', 'Church name', 60) || DEFAULTS.churchName,
    x32: device(input.x32, 'Sound mixer'),
    lightkey: device(input.lightkey, 'Lightkey'),
    propresenter: device(input.propresenter, 'ProPresenter'),
    lights: list(input.lights, 'Light sliders', shown(light(false), true)),
    scenes: list(input.scenes, 'Light scenes', shown(light(true), true)),
    colors: list(input.colors, 'Color groups', shown(colorGroup, false)),
    mics: list(input.mics, 'Microphones', shown(strip, true)),
    music: list(input.music, 'Music', shown(strip, true)),
    speakers: list(input.speakers, 'Speakers', shown(strip, false)),
    spotify: { ...spotifyMac(input.spotify ?? {}), playlists: list(input.spotify?.playlists, 'Spotify playlists', shown(playlist, true)) },
  };
}

export function validPin(pin, { optional = false } = {}) {
  if (optional && pin === '') return '';
  if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) bad('PINs must be 4 to 12 digits');
  return pin;
}
const newPin = () => String(randomInt(100000, 1000000));

export class ConfigStore {
  constructor(file) {
    this.file = file;
    let raw = null;
    try { raw = readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (raw === null) {
      this.data = { ...structuredClone(DEFAULTS), adminPin: newPin(), fullPin: newPin(), accessPin: '', secret: randomBytes(32).toString('hex') };
      this.save();
    } else {
      // Refuse to start on a damaged file rather than silently wiping the church's setup.
      let parsed;
      try { parsed = JSON.parse(raw); } catch { throw new Error(`${file} is not valid JSON. Fix it, or delete it to start over.`); }
      this.data = { ...structuredClone(DEFAULTS), ...parsed };
      this.data = { ...this.data, ...validate(this.data) };
      validPin(this.data.adminPin);
      validPin(this.data.accessPin ?? '', { optional: true });
      const { secret, fullPin } = this.data;
      if (fullPin) validPin(fullPin);
      // Fill in what older versions didn't have.
      if (!secret) this.data.secret = randomBytes(32).toString('hex');
      while (!this.data.fullPin || [this.data.adminPin, this.data.accessPin].includes(this.data.fullPin)) this.data.fullPin = newPin();
      if (!secret || this.data.fullPin !== fullPin) this.save();
    }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  update(patch) { this.data = { ...this.data, ...patch }; this.save(); }

  /** Everything the settings page needs; never the PINs or secret. */
  editable() {
    const { adminPin, fullPin, accessPin, secret, locked, ...rest } = this.data;
    return { ...rest, hasAccessPin: !!accessPin };
  }
}

/**
 * Settings live outside the app folder so updating the app never loses them.
 * The first version kept them inside its folder; bring those along once.
 */
export function settingsFile(appFolder, home = homedir()) {
  const file = join(home, '.church-avl', 'config.json');
  if (existsSync(file)) return file;
  const old = [];
  for (const parent of new Set([dirname(appFolder), join(home, 'Desktop')])) {
    try {
      for (const name of readdirSync(parent)) if (/^church-avl/i.test(name)) old.push(join(parent, name, 'data', 'config.json'));
    } catch { /* folder missing or private */ }
  }
  const newest = old.filter((f) => existsSync(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (newest) {
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(newest, file);
    console.log(`Brought your settings over from ${newest}`);
  }
  return file;
}
