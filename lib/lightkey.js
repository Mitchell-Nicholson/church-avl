import { f } from './osc.js';
import { OscLink } from './udp.js';
import { Ramps } from './ramp.js';

const CUE = /^(\/live\/[^/]+(?:\/frame\/[^/]+)?\/cue\/[^/]+)(?:\/(?:activate|deactivate|toggle|intensity))?$/;

/**
 * Accepts what Lightkey's "Copy OSC Address" puts on the clipboard.
 * Returns {fader} and, for cues, {on, off}; null when it isn't a usable address.
 */
export function parseAddress(raw) {
  const address = String(raw ?? '').trim();
  if (!/^\/[\x21-\x7e\u00a1-\uffff]+$/.test(address) || address.length > 250) return null;
  const cue = CUE.exec(address);
  if (cue) return { fader: `${cue[1]}/intensity`, on: `${cue[1]}/activate`, off: `${cue[1]}/deactivate` };
  if (address === '/output/master' || /^\/fixture\/[^/]+\/overrides\/[^/]+$/.test(address)) return { fader: address };
  return null;
}

/** Colours offered in the app, as red/green/blue from 0 to 1. */
export const COLORS = [
  ['red', 'Red', [1, 0, 0]], ['orange', 'Orange', [1, 0.35, 0]], ['amber', 'Amber', [1, 0.6, 0.1]], ['yellow', 'Yellow', [1, 0.9, 0]],
  ['green', 'Green', [0, 1, 0]], ['teal', 'Teal', [0, 1, 0.55]], ['cyan', 'Cyan', [0, 0.9, 1]], ['blue', 'Blue', [0, 0, 1]],
  ['purple', 'Purple', [0.5, 0, 1]], ['magenta', 'Magenta', [1, 0, 0.85]], ['pink', 'Pink', [1, 0.35, 0.6]], ['white', 'White', [1, 1, 1]],
].map(([id, label, rgb]) => ({ id, label, rgb }));

/** "Par 1, Par 2" -> OSC base addresses, or null if a name can't be used. */
export function parseFixtures(raw) {
  const names = String(raw ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  if (!names.length || names.length > 40 || names.some((n) => /[\/#{}\x00-\x1f]/.test(n))) return null;
  return names.map((n) => `/fixture/${n.replace(/ /g, '_')}/overrides/color`);
}

/**
 * Lightkey's OSC input is one-way: it never confirms or reports levels.
 * So levels here mean "last value this app sent", and start out unknown.
 */
export class Lightkey {
  constructor({ host, port = 21600, faders = [], scenes = [], colors = [], previous = null, onChange = () => {} }) {
    this.onChange = onChange;
    this.ramps = new Ramps();
    this.faders = new Map(faders.map((x) => [x.id, { ...parseAddress(x.address), level: null }]).filter(([, x]) => x.fader));
    this.scenes = new Map(scenes.map((x) => [x.id, { ...parseAddress(x.address), last: null }]).filter(([, x]) => x.on));
    this.colors = new Map(colors.map((x) => [x.id, { paths: parseFixtures(x.fixtures), key: x.fixtures, last: null }]).filter(([, x]) => x.paths));
    // Lightkey can't tell us its levels, so carry over what we know when settings are saved.
    for (const kind of ['faders', 'scenes', 'colors']) {
      for (const x of this[kind].values()) {
        const old = [...(previous?.[kind].values() ?? [])].find((o) => (o.key ?? o.fader) === (x.key ?? x.fader));
        if (old) Object.assign(x, kind === 'faders' ? { level: old.level } : { last: old.last });
      }
    }
    this.status = host ? 'ready' : 'off';
    if (host) this.link = new OscLink({ host, port, onError: () => this.fail() });
  }

  fail() {
    this.lastError = Date.now();
    if (this.status === 'error') return;
    this.status = 'error';
    this.onChange();
  }

  send(address, args) {
    if (!this.link?.send(address, args)) throw Object.assign(new Error('Lightkey is not connected'), { status: 503 });
    // A refused packet reports back within milliseconds; silence means it probably got there.
    clearTimeout(this.okTimer);
    const sent = Date.now();
    this.okTimer = setTimeout(() => {
      if ((this.lastError ?? 0) < sent && this.status !== 'ready') { this.status = 'ready'; this.onChange(); }
    }, 500);
  }

  setLevel(id, level, fadeMs = 0) {
    const x = this.faders.get(id);
    if (!x) throw Object.assign(new Error('Unknown light'), { status: 404 });
    // With no known starting point a fade could flash the room, so go straight there.
    this.ramps.start(id, x.level ?? level, level, fadeMs, (v) => {
      try { this.send(x.fader, [f(v)]); x.level = v; } catch (err) {
        this.ramps.cancel(id);
        if (!fadeMs) throw err;
      }
      this.onChange();
    });
  }

  setScene(id, on) {
    const x = this.scenes.get(id);
    if (!x) throw Object.assign(new Error('Unknown light scene'), { status: 404 });
    this.send(on ? x.on : x.off, []);
    x.last = on;
    this.onChange();
  }

  /** color is an id from COLORS, or 'normal' to give the lights back to Lightkey. */
  setColor(id, color) {
    const x = this.colors.get(id);
    const c = COLORS.find((k) => k.id === color);
    if (!x) throw Object.assign(new Error('Unknown lights'), { status: 404 });
    if (!c && color !== 'normal') throw Object.assign(new Error('Unknown color'), { status: 400 });
    for (const path of x.paths) c ? this.send(path, c.rgb.map(f)) : this.send(`${path}/clear`, []);
    x.last = color;
    this.onChange();
  }

  state() {
    return {
      faders: Object.fromEntries([...this.faders].map(([id, x]) => [id, { level: x.level }])),
      scenes: Object.fromEntries([...this.scenes].map(([id, x]) => [id, { last: x.last }])),
      colors: Object.fromEntries([...this.colors].map(([id, x]) => [id, { last: x.last }])),
    };
  }

  close() { this.ramps.cancelAll(); clearTimeout(this.okTimer); this.link?.close(); }
}
