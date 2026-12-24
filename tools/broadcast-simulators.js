// A pretend ATEM (speaking its real network protocol) and pretend PTZ cameras.
import dgram from 'node:dgram';
import net from 'node:net';

const text = (s, n) => { const b = Buffer.alloc(n); b.write(s); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const command = (name, body) => { const h = Buffer.alloc(8); h.writeUInt16BE(body.length + 8); h.write(name, 4); return Buffer.concat([h, body]); };

export async function fakeAtem({ port = 0, names = ['Camera 1', 'Camera 2', 'Camera 3', 'Wide'] } = {}) {
  const sock = dgram.createSocket('udp4');
  const log = [], me = { program: 1, preview: 2, black: false, overlay: false, recording: false };
  let peer = null, session = 0x8001, id = 0;
  const send = (flags, payload = Buffer.alloc(0), ack = 0) => {
    const h = Buffer.alloc(12);
    h.writeUInt16BE((flags << 11) | (12 + payload.length)); h.writeUInt16BE(session, 2); h.writeUInt16BE(ack, 4);
    if (flags & 1) h.writeUInt16BE(++id, 10);
    sock.send(Buffer.concat([h, payload]), peer.port, peer.address);
  };
  const buses = () => [command('PrgI', Buffer.concat([u16(0), u16(me.program)])), command('PrvI', Buffer.concat([u16(0), u16(me.preview), Buffer.alloc(4)]))];
  const extra = () => [command('FtbS', Buffer.from([0, +me.black, 0, 0])), command('DskS', Buffer.from([0, +me.overlay, 0, 0, 0, 0, 0, 0])), command('RTMS', Buffer.concat([u16(me.recording ? 1 : 0), u16(0), Buffer.from([0, 0, 0x0e, 0x10])]))];
  const inputs = [...names.map((n, k) => [k + 1, n, 0]), [0, 'Black', 1], [6000, 'SuperSource', 6]];
  const hello = () => {
    const top = Buffer.alloc(28); top[0] = 1; top[1] = 20; top[2] = 1; top[3] = 1; top[6] = 1;
    send(1, Buffer.concat([
      command('_ver', Buffer.from([0, 2, 0, 0x1e])), command('_pin', Buffer.concat([text('ATEM Mini Extreme ISO', 40), Buffer.from([16, 0, 0, 0])])), command('_top', top),
      ...inputs.map(([n, name, kind]) => { const b = Buffer.alloc(36); u16(n).copy(b); text(name, 20).copy(b, 2); text(name.slice(0, 4), 4).copy(b, 22); b[32] = kind; b[34] = 0x1f; b[35] = 1; return command('InPr', b); }),
    ]));
    const m = Buffer.alloc(8 + 12); m[2] = 1; u16(12).copy(m, 4); m.write('Picture in 2', 8);
    send(1, Buffer.concat([...buses(), command('TrPs', Buffer.alloc(8)), command('RMSu', Buffer.alloc(140)), ...extra(), command('MPrp', m), command('InCm', Buffer.from([1, 0, 0, 0]))]));
  };
  const act = {
    CPgI: (b) => { me.program = b.readUInt16BE(2); }, CPvI: (b) => { me.preview = b.readUInt16BE(2); },
    DCut: () => { [me.program, me.preview] = [me.preview, me.program]; }, DAut: () => { [me.program, me.preview] = [me.preview, me.program]; },
    FtbA: () => { me.black = !me.black; }, CDsL: (b) => { me.overlay = b[1] === 1; }, RcTM: (b) => { me.recording = b[0] === 1; }, MAct: () => {},
  };
  sock.on('message', (d, from) => {
    const flags = d[0] >> 3;
    peer = from;
    if (flags & 2) { id = 0; const p = Buffer.alloc(8); p[0] = 2; const h = Buffer.alloc(12); h.writeUInt16BE((2 << 11) | 20); h.writeUInt16BE(session, 2); sock.send(Buffer.concat([h, p]), from.port, from.address); setTimeout(hello, 30); return; }
    if (!(flags & 1)) return;
    send(16, undefined, d.readUInt16BE(10));
    for (let at = 12; at + 8 <= d.length; at += d.readUInt16BE(at)) {
      const name = d.toString('ascii', at + 4, at + 8), body = d.subarray(at + 8, at + d.readUInt16BE(at));
      log.push(name === 'CPgI' || name === 'CPvI' ? `${name} ${body.readUInt16BE(2)}` : name);
      act[name]?.(body);
    }
    send(1, Buffer.concat([...buses(), ...extra()]));
  });
  const beat = setInterval(() => { if (peer) send(1); }, 500);
  await new Promise((r) => sock.bind(port, '127.0.0.1', r));
  return { port: sock.address().port, log, me, close: () => { clearInterval(beat); sock.close(); } };
}

/** A VISCA camera with a position that really changes while it is told to move. */
export async function fakeCamera({ protocol = 'tcp', port = 0 } = {}) {
  const log = [], at = { pan: 0, tilt: 0, zoom: 0 }, speed = { pan: 0, tilt: 0, zoom: 0 }, saved = {}, sockets = new Set();
  let mute = false;
  const hear = (p, reply) => {
    if (mute) return;
    const h = p.toString('hex');
    if (h.startsWith('81090612')) return reply(Buffer.from('90500000000000000000ff', 'hex'));
    log.push(h);
    if (h.startsWith('81010601')) {
      speed.pan = [0, -1, 1, 0][p[6]] * p[4] / 0x18; speed.tilt = [0, 1, -1, 0][p[7]] * p[5] / 0x14;
    } else if (h.startsWith('81010407')) speed.zoom = p[4] === 0 ? 0 : (p[4] >> 4 === 2 ? 1 : -1) * ((p[4] & 15) + 1) / 8;
    else if (h.startsWith('8101043f01')) saved[p[5]] = { ...at };
    else if (h.startsWith('8101043f02')) Object.assign(at, saved[p[5]] ?? {});
    else if (h.startsWith('81010604')) at.pan = at.tilt = 0;
    reply(Buffer.from('9041ff9051ff', 'hex'));
  };
  const step = setInterval(() => { for (const k of ['pan', 'tilt', 'zoom']) at[k] = Math.max(-1, Math.min(1, at[k] + speed[k] * 0.02)); }, 50);
  const split = (d, reply) => { let s = 0, e; while ((e = d.indexOf(0xff, s)) >= 0) { hear(d.subarray(s, e + 1), reply); s = e + 1; } };
  let close;
  if (protocol === 'tcp') {
    const server = net.createServer((c) => { sockets.add(c); c.on('data', (d) => split(d, (r) => c.write(r))); c.on('error', () => {}); c.on('close', () => sockets.delete(c)); });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    port = server.address().port; close = () => { for (const c of sockets) c.destroy(); server.close(); };
  } else {
    const sock = dgram.createSocket('udp4');
    sock.on('message', (d, from) => {
      const sony = protocol === 'sony';
      if (sony && d[0] === 2) { log.push('reset'); return; }
      split(sony ? d.subarray(8) : d, (r) => sock.send(sony ? Buffer.concat([d.subarray(0, 8), r]) : r, from.port, from.address));
    });
    await new Promise((r) => sock.bind(port, '127.0.0.1', r));
    port = sock.address().port; close = () => sock.close();
  }
  return { port, protocol, log, at, speed, saved, silence: (v) => { mute = v; if (v) for (const c of sockets) c.destroy(); }, close: () => { clearInterval(step); close(); } };
}
