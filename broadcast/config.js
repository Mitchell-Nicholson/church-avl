import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { device, list, text } from '../lib/config.js';
import { sendPaths } from '../lib/x32.js';
import { PROTOCOLS } from './ptz.js';
import { validUrl } from './video.js';

const bad = (message) => { throw Object.assign(new Error(message), { status: 400 }); };

function camera(x, what) {
  const name = text(x.name ?? '', `${what} name`);
  if (!name) bad(`${what} needs a name`);
  if (!Object.hasOwn(PROTOCOLS, x.protocol)) bad(`${name}: choose how to connect`);
  const at = device({ host: x.host ?? '', port: x.port || PROTOCOLS[x.protocol] }, name);
  const input = Number(x.input) || 0;
  if (!Number.isInteger(input) || input < 0 || input > 20) bad(`${name}: the ATEM input must be from 1 to 8`);
  const video = text(x.video ?? '', `${name} video address`, 300);
  if (video && !validUrl(video)) bad(`${name}: the video address should look like rtsp://192.168.1.60:554/1`);
  const presets = {};
  for (const [n, label] of Object.entries(x.presets ?? {})) if (/^[1-9]$/.test(n)) presets[n] = text(label, `${name} preset name`, 24);
  return { name, protocol: x.protocol, ...at, input, video, flipPan: x.flipPan === true, flipTilt: x.flipTilt === true, presets };
}

function output(x) {
  if (!x?.kind || x.kind === 'off') return { kind: 'off' };
  if (x.kind === 'device') { const name = text(x.name ?? '', 'Livestream video device', 100); if (!name || /[:\n]/.test(name)) bad('Choose the livestream video device'); return { kind: 'device', name }; }
  if (x.kind === 'url') { const url = text(x.url ?? '', 'Livestream address', 300); if (!validUrl(url)) bad('The livestream address should start with rtsp:// or similar'); return { kind: 'url', url }; }
  return bad('Choose where the livestream picture comes from');
}

export function validate(x) {
  const bus = Number(x?.bus);
  if (!Number.isInteger(bus) || bus < 0 || bus > 16) bad('Choose the X32 bus for the online mix');
  const maxDb = Number(x.maxDb ?? 0);
  if (!(maxDb >= -60 && maxDb <= 10)) bad('The loudest level must be between -60 and 10 dB');
  if (!Array.isArray(x.channels) || x.channels.some((t) => !sendPaths(t, 1))) bad('Unknown mixer channel');
  return {
    atem: device({ host: x.atem?.host ?? '', port: x.atem?.port || 9910 }, 'ATEM'),
    x32: device({ host: x.x32?.host ?? '', port: x.x32?.port || 10023 }, 'Sound mixer'),
    propresenter: device({ host: x.propresenter?.host ?? '', port: x.propresenter?.port || 50001 }, 'ProPresenter'),
    bus, maxDb,
    channels: [...new Set(x.channels)],
    cameras: list(x.cameras, 'Cameras', camera).slice(0, 8),
    output: output(x.output),
  };
}

export class BroadcastConfig {
  /** `main` is the AVL app's settings: a new setup starts from its mixer and ProPresenter addresses. */
  constructor(file, main) {
    this.file = file;
    if (existsSync(file)) {
      let raw;
      try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not valid JSON. Fix it, or delete it to start over.`); }
      this.data = { ...validate(raw), secret: raw.secret || randomBytes(32).toString('hex') };
    } else {
      this.data = { ...validate({ x32: main.x32, propresenter: main.propresenter, bus: 0, channels: [], cameras: [], output: { kind: 'off' } }), secret: randomBytes(32).toString('hex') };
      this.save();
    }
  }
  update(patch) { this.data = { ...this.data, ...patch }; this.save(); }
  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
  editable() { const { secret, ...rest } = this.data; return rest; }
}
