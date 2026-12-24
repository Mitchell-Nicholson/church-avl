import { f, i } from './osc.js';
import { OscLink } from './udp.js';
import { Ramps } from './ramp.js';

const two = (n) => String(n).padStart(2, '0');
const MIX = { on: 'mix/on', fader: 'mix/fader' };
const KINDS = {
  ch: { max: 32, base: (n) => `/ch/${two(n)}`, label: 'Channel', ...MIX },
  auxin: { max: 8, base: (n) => `/auxin/${two(n)}`, label: 'Aux in', ...MIX },
  fxrtn: { max: 8, base: (n) => `/fxrtn/${two(n)}`, label: 'FX return', ...MIX },
  bus: { max: 16, base: (n) => `/bus/${two(n)}`, label: 'Bus', ...MIX },
  mtx: { max: 6, base: (n) => `/mtx/${two(n)}`, label: 'Matrix', ...MIX },
  dca: { max: 8, base: (n) => `/dca/${n}`, label: 'DCA', on: 'on', fader: 'fader' },
  main: { max: 1, base: () => '/main/st', label: 'Main LR', ...MIX },
  mono: { max: 1, base: () => '/main/m', label: 'Main M/C', ...MIX },
};

/** The send from one input ('ch:1') to one mix bus, or null. This never touches the main mix. */
export function sendPaths(target, bus) {
  const paths = /^(ch|auxin|fxrtn):/.test(target ?? '') ? stripPaths(target) : null;
  if (!paths || !Number.isInteger(bus) || bus < 1 || bus > 16) return null;
  const base = paths.name.replace(/config\/name$/, `mix/${two(bus)}`);
  return { fader: `${base}/level`, on: `${base}/on`, name: paths.name, label: paths.label };
}

/** 'ch:1' -> OSC paths, or null when it isn't a real X32 strip. */
export function stripPaths(target) {
  const m = /^([a-z]+):(\d+)$/.exec(target ?? '');
  const kind = m && Object.hasOwn(KINDS, m[1]) ? KINDS[m[1]] : null;
  const n = m ? Number(m[2]) : 0;
  if (!kind || n < 1 || n > kind.max) return null;
  const base = kind.base(n);
  return {
    fader: `${base}/${kind.fader}`,
    on: `${base}/${kind.on}`,
    name: `${base}/config/name`,
    label: kind.max === 1 ? kind.label : `${kind.label} ${n}`,
  };
}

export function allTargets() {
  return Object.entries(KINDS).flatMap(([k, v]) => Array.from({ length: v.max }, (_, n) => `${k}:${n + 1}`));
}

/** X32 fader taper: 0..1 <-> dB. */
export function faderToDb(v) {
  if (v >= 0.5) return v * 40 - 30;
  if (v >= 0.25) return v * 80 - 50;
  if (v >= 0.0625) return v * 160 - 70;
  return v <= 0 ? -Infinity : v * 480 - 90;
}
export function dbToFader(db) {
  if (db >= 10) return 1;
  if (db >= -10) return (db + 30) / 40;
  if (db >= -30) return (db + 50) / 80;
  if (db >= -60) return (db + 70) / 160;
  return db > -90 ? (db + 90) / 480 : 0;
}

const OFFLINE_AFTER = 9000;

export class X32 {
  constructor({ host, port = 10023, strips = [], onChange = () => {} }) {
    this.onChange = onChange;
    this.online = false;
    this.strips = new Map(); // id -> {paths, max, level, on, name}
    this.byPath = new Map(); // OSC address -> [{strip, key}] (a strip may be shown twice)
    this.names = new Map();
    this.ramps = new Ramps();
    this.verify = new Map();
    for (const s of strips) {
      const paths = s.paths ?? stripPaths(s.target);
      if (!paths) continue;
      const strip = { paths, max: dbToFader(s.maxDb ?? 0), level: null, on: null, name: '' };
      this.strips.set(s.id, strip);
      for (const key of ['fader', 'on', 'name']) {
        if (!this.byPath.has(paths[key])) this.byPath.set(paths[key], []);
        this.byPath.get(paths[key]).push({ strip, key });
      }
    }
    if (!host) return;
    this.link = new OscLink({ host, port, onMessage: (m) => this.receive(m), onError: () => {} });
    this.link.onReady = () => this.keepAlive();
    this.lastSeen = 0;
    let tick = 0;
    this.timer = setInterval(() => {
      if (this.online && Date.now() - this.lastSeen > OFFLINE_AFTER) this.setOnline(false);
      this.keepAlive();
      // Full re-read now and then: UDP updates can get lost.
      if (this.online && ++tick % 4 === 0) this.refresh();
    }, 3000);
  }

  // The desk forgets us after 10 s unless /xremote is renewed.
  keepAlive() { this.link.send('/xremote'); this.link.send('/xinfo'); }
  async refresh() {
    const { link } = this;
    let n = 0;
    for (const path of [...this.byPath.keys()]) {
      if (link.closed) return;
      link.send(path);
      if (++n % 12 === 0) await new Promise((r) => setTimeout(r, 15)); // don't flood the desk
    }
  }

  setOnline(v) {
    if (this.online === v) return;
    this.online = v;
    if (v) this.refresh();
    else {
      this.ramps.cancelAll();
      // Never offer a stale level as if it were real.
      for (const s of this.strips.values()) { s.level = null; s.on = null; }
    }
    this.onChange();
  }

  receive({ address, args }) {
    this.lastSeen = Date.now();
    this.setOnline(true);
    if (address.endsWith('/config/name') && typeof args[0] === 'string') this.names.set(address, args[0]);
    let changed = false;
    for (const { strip, key } of this.byPath.get(address) ?? []) {
      const v = args[0];
      if (key === 'fader' && typeof v === 'number') { strip.level = v; changed = true; }
      if (key === 'on' && typeof v === 'number') { strip.on = v === 1; changed = true; }
      if (key === 'name' && typeof v === 'string') { strip.name = v; changed = true; }
    }
    if (changed) this.onChange();
  }

  need(id) {
    const strip = this.strips.get(id);
    if (!strip) throw Object.assign(new Error('Unknown mixer control'), { status: 404 });
    if (!this.online) throw Object.assign(new Error('The sound mixer is not connected'), { status: 503 });
    if (strip.level === null) throw Object.assign(new Error('Still reading the mixer, try again'), { status: 503 });
    return strip;
  }

  write(path, arg) {
    this.link.send(path, [arg]);
    for (const { strip, key } of this.byPath.get(path)) strip[key === 'fader' ? 'level' : 'on'] = key === 'fader' ? arg.value : arg.value === 1;
    // The desk doesn't echo our own changes, so read the value back to be sure it landed.
    clearTimeout(this.verify.get(path));
    this.verify.set(path, setTimeout(() => { this.verify.delete(path); this.link.send(path); }, 300));
    this.onChange();
  }

  setLevel(id, level, fadeMs = 0) {
    const strip = this.need(id);
    const target = Math.min(level, strip.max);
    this.ramps.start(strip.paths.fader, strip.level, target, fadeMs, (v) => this.write(strip.paths.fader, f(v)));
  }

  setOn(id, on) {
    const strip = this.need(id);
    this.write(strip.paths.on, i(on ? 1 : 0));
  }

  /** Asks the desk for every strip's name so setup can show real names. */
  async scanNames() {
    if (!this.online) throw Object.assign(new Error('The sound mixer is not connected'), { status: 503 });
    const targets = allTargets();
    for (const [n, t] of targets.entries()) {
      this.link.send(stripPaths(t).name);
      if (n % 10 === 9) await new Promise((r) => setTimeout(r, 15)); // don't flood the desk
    }
    await new Promise((r) => setTimeout(r, 400));
    return targets.map((t) => {
      const p = stripPaths(t);
      return { target: t, label: p.label, name: this.names.get(p.name) ?? '' };
    });
  }

  state() {
    return Object.fromEntries([...this.strips].map(([id, s]) => [id, {
      level: s.level, on: s.on, name: s.name, max: s.max,
    }]));
  }

  close() {
    clearInterval(this.timer);
    this.ramps.cancelAll();
    for (const t of this.verify.values()) clearTimeout(t);
    this.link?.close();
  }
}
