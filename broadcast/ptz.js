import dgram from 'node:dgram';
import net from 'node:net';

const httpError = (message, status) => Object.assign(new Error(message), { status });
export const PROTOCOLS = { tcp: 5678, udp: 1259, sony: 52381 };
const DEADMAN = 700; // ms without a fresh joystick message before we stop the camera

const hex = (s) => Buffer.from(s.replace(/ /g, ''), 'hex');
const byte = (n) => n.toString(16).padStart(2, '0');

/** VISCA commands. pan/tilt/zoom run from -1 to 1; up, right and zooming in are positive. */
export const visca = {
  drive(pan, tilt) {
    const p = Math.max(1, Math.round(Math.abs(pan) * 0x18)), t = Math.max(1, Math.round(Math.abs(tilt) * 0x14));
    return hex(`81 01 06 01 ${byte(p)} ${byte(t)} ${pan < 0 ? '01' : pan > 0 ? '02' : '03'} ${tilt > 0 ? '01' : tilt < 0 ? '02' : '03'} ff`);
  },
  zoom(v) { return hex(`81 01 04 07 ${v === 0 ? '00' : byte((v > 0 ? 0x20 : 0x30) + Math.round(Math.abs(v) * 7))} ff`); },
  home: () => hex('81 01 06 04 ff'),
  autoFocus: () => hex('81 01 04 38 02 ff'),
  recall: (n) => hex(`81 01 04 3f 02 ${byte(n)} ff`),
  store: (n) => hex(`81 01 04 3f 01 ${byte(n)} ff`),
  ask: () => hex('81 09 06 12 ff'),
};

/** One network connection to a camera, in any of the three common VISCA styles. */
class ViscaLink {
  constructor({ host, port, protocol, onUp, onDown, onReply }) {
    Object.assign(this, { host, port, protocol, onUp, onDown, onReply, seq: 0, buffer: Buffer.alloc(0) });
    protocol === 'tcp' ? this.openTcp() : this.openUdp();
  }

  openTcp() {
    if (this.closed) return;
    const s = this.socket = net.connect({ host: this.host, port: this.port, noDelay: true });
    s.setTimeout(8000, () => s.destroy());
    s.on('connect', () => { s.setKeepAlive(true, 5000); this.buffer = Buffer.alloc(0); this.onUp(); });
    s.on('data', (d) => this.read(d));
    s.on('error', () => {});
    s.on('close', () => { if (this.closed) return; this.onDown(); this.retry = setTimeout(() => this.openTcp(), 3000); });
  }

  openUdp() {
    const s = this.socket = dgram.createSocket('udp4');
    s.on('error', () => {});
    s.on('message', (d) => this.read(this.protocol === 'sony' ? d.subarray(8) : d));
    s.connect(this.port, this.host, (err) => {
      if (err || this.closed) return;
      this.ready = true;
      if (this.protocol === 'sony') s.send(hex('02 00 00 01 00 00 00 00 01')); // reset the message counter
    });
  }

  read(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    let end;
    while ((end = this.buffer.indexOf(0xff)) >= 0) {
      this.onReply(this.buffer.subarray(0, end + 1));
      this.buffer = this.buffer.subarray(end + 1);
    }
    if (this.buffer.length > 64) this.buffer = Buffer.alloc(0);
  }

  send(packet) {
    if (this.protocol === 'tcp') { if (this.socket.readyState === 'open') this.socket.write(packet); return; }
    if (!this.ready) return;
    if (this.protocol === 'sony') {
      const head = Buffer.alloc(8);
      head.writeUInt16BE(packet[1] === 0x09 ? 0x0110 : 0x0100);
      head.writeUInt16BE(packet.length, 2);
      head.writeUInt32BE(this.seq = (this.seq + 1) >>> 0, 4);
      packet = Buffer.concat([head, packet]);
    }
    this.socket.send(packet, () => {});
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    const s = this.socket;
    setTimeout(() => { this.protocol === 'tcp' ? s.destroy() : s.close(); }, 50);
  }
}

/** Slow moves that run by themselves for a set time. */
export const MOVES = {
  'zoom-in': { label: 'Slow zoom in', zoom: 0.01 },
  'zoom-out': { label: 'Slow zoom out', zoom: -0.01 },
  'pan-left': { label: 'Slow pan left', pan: -0.01 },
  'pan-right': { label: 'Slow pan right', pan: 0.01 },
  'tilt-up': { label: 'Slow tilt up', tilt: 0.01 },
  'tilt-down': { label: 'Slow tilt down', tilt: -0.01 },
};

export class Camera {
  constructor({ id, name, host, port, protocol = 'tcp', flipPan = false, flipTilt = false, onChange = () => {}, isLive = () => false }) {
    Object.assign(this, { id, name, flipPan, flipTilt, onChange, isLive });
    this.online = false;
    this.now = { pan: 0, tilt: 0, zoom: 0 };
    this.auto = null; // {kind:'move'|'tour', ...}
    this.preset = null;
    if (!host) return;
    this.link = new ViscaLink({
      host, port: port || PROTOCOLS[protocol], protocol,
      onUp: () => { this.seen(); this.halt(); },
      onDown: () => this.setOnline(false),
      onReply: () => this.seen(),
    });
    // Asking for its position every few seconds is how we know a camera is still there.
    this.timer = setInterval(() => {
      if (this.online && Date.now() - this.last > 9000) this.setOnline(false);
      this.link.send(visca.ask());
    }, 2500);
    this.firstAsk = setTimeout(() => this.link.send(visca.ask()), 200);
  }

  seen() { this.last = Date.now(); this.setOnline(true); }
  setOnline(v) {
    if (v === this.online) return;
    this.online = v;
    if (!v) { this.now = { pan: 0, tilt: 0, zoom: 0 }; this.endAuto(); }
    this.onChange();
  }

  need() { if (!this.online) throw httpError(`${this.name} is not connected`, 503); }

  /** Low-level movement; sends only what changed. Values from -1 to 1. */
  drive({ pan = 0, tilt = 0, zoom = 0 }) {
    const was = this.now;
    this.now = { pan, tilt, zoom };
    if (pan !== was.pan || tilt !== was.tilt) {
      const p = visca.drive(this.flipPan ? -pan : pan, this.flipTilt ? -tilt : tilt);
      this.link.send(p);
      if (!pan && !tilt) this.link.send(p); // a lost "stop" would be bad, so say it twice
      this.preset = null;
    }
    if (zoom !== was.zoom) {
      this.link.send(visca.zoom(zoom));
      if (!zoom) this.link.send(visca.zoom(0));
      this.preset = null;
    }
  }

  halt() {
    clearTimeout(this.deadman);
    if (!this.link) return;
    this.now = { pan: 0, tilt: 0, zoom: 0 };
    for (let n = 0; n < 2; n++) { this.link.send(visca.drive(0, 0)); this.link.send(visca.zoom(0)); }
  }

  endAuto() {
    clearTimeout(this.autoTimer);
    if (!this.auto) return;
    this.auto = null;
    this.onChange();
  }

  /** Joystick. Must be repeated while held; the camera stops if the tablet goes quiet. */
  joystick(v) {
    this.need();
    this.endAuto();
    this.drive(v);
    clearTimeout(this.deadman);
    if (v.pan || v.tilt || v.zoom) this.deadman = setTimeout(() => this.halt(), DEADMAN);
  }

  stop() { this.endAuto(); this.halt(); }

  goTo(n) { this.halt(); this.link.send(visca.recall(n)); this.preset = n; this.onChange(); }
  recall(n) { this.need(); this.endAuto(); this.goTo(n); }
  store(n) { this.need(); this.link.send(visca.store(n)); this.preset = n; this.onChange(); }
  home() { this.need(); this.stop(); this.link.send(visca.home()); }
  autoFocus() { this.need(); this.link.send(visca.autoFocus()); }

  move(kind, seconds) {
    this.need();
    if (!Object.hasOwn(MOVES, kind)) throw httpError('Unknown move', 400);
    this.stop();
    const { pan, tilt, zoom } = MOVES[kind];
    this.auto = { kind: 'move', name: kind, until: Date.now() + seconds * 1000 };
    this.drive({ pan, tilt, zoom });
    this.autoTimer = setTimeout(() => this.stop(), seconds * 1000);
    this.onChange();
  }

  /** Visits presets in turn, but only while the audience can't see this camera. */
  tour(presets, seconds) {
    this.need();
    this.stop();
    this.auto = { kind: 'tour', presets, seconds, at: -1 };
    const step = () => {
      const a = this.auto;
      if (!this.isLive()) { a.at = (a.at + 1) % presets.length; this.goTo(presets[a.at]); }
      this.autoTimer = setTimeout(step, seconds * 1000);
    };
    step();
  }

  state() {
    return { online: this.online, preset: this.preset, auto: this.auto && { kind: this.auto.kind, name: this.auto.name ?? '' } };
  }

  close() {
    clearInterval(this.timer); clearTimeout(this.firstAsk);
    this.endAuto();
    this.halt();
    this.link?.close();
  }
}
