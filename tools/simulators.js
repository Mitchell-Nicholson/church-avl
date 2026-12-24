// Stand-ins for the real gear, used by the demo and the tests.
import dgram from 'node:dgram';
import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { decode, encode, f, i } from '../lib/osc.js';

const s = (value) => ({ type: 's', value });
const bindUdp = (sock, port) => new Promise((r) => sock.bind(port, '127.0.0.1', () => r(sock.address().port)));

export async function fakeX32({ port = 0, names = {}, bus = 0 } = {}) {
  const sock = dgram.createSocket('udp4');
  const values = new Map(); // address -> arg
  const watchers = new Map();
  const log = [];
  for (const [base, name] of Object.entries(names)) {
    const mix = base.startsWith('/dca') ? base : `${base}/mix`;
    values.set(`${base}/config/name`, s(name));
    values.set(`${mix}/fader`, f(0.5));
    values.set(`${mix}/on`, i(1));
    if (bus && !base.startsWith('/bus')) {
      const send = `${base}/mix/${String(bus).padStart(2, '0')}`;
      values.set(`${send}/level`, f(0.5)); values.set(`${send}/on`, i(1));
    }
  }
  sock.on('message', (buf, from) => {
    const { address, args } = decode(buf);
    const me = `${from.address}:${from.port}`;
    const reply = (a, v) => sock.send(encode(a, v), from.port, from.address);
    if (address === '/xinfo') return reply('/xinfo', [s('127.0.0.1'), s('DEMO'), s('X32'), s('4.06')]);
    if (address === '/xremote') return watchers.set(me, { from, until: Date.now() + 10000 });
    if (!args.length) { const v = values.get(address) ?? (address.endsWith('/name') ? s('') : null); return v && reply(address, [v]); }
    log.push({ address, value: args[0] });
    set(address, { type: address.endsWith('/on') ? 'i' : 'f', value: args[0] }, me);
  });
  function set(address, arg, except) {
    values.set(address, arg);
    for (const [k, w] of watchers) if (k !== except && w.until > Date.now()) sock.send(encode(address, [arg]), w.from.port, w.from.address);
  }
  return { port: await bindUdp(sock, port), log, values, set, close: () => sock.close() };
}

export async function fakeLightkey({ port = 0 } = {}) {
  const sock = dgram.createSocket('udp4');
  const log = [];
  sock.on('message', (b) => { const { address, args } = decode(b); log.push({ address, value: args[0], args }); });
  return { port: await bindUdp(sock, port), log, close: () => sock.close() };
}

/** A small gradient picture, so thumbnails travel the same path as real ones. */
function png(w, h, hue) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    raw[y * (w * 3 + 1) + 1 + x * 3 + c] = 90 + 55 * Math.cos((hue - c * 120) * Math.PI / 180) + 40 * (x / w - y / h);
  }
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Answers like the Spotify app would, without a Mac. */
export function fakeSpotify() {
  const songs = [['Morning Light', 'Demo Band'], ['Still Waters', 'Sample Choir'], ['Open Doors', 'Example Trio']];
  const log = [];
  let status = 'closed', n = 0;
  const run = async (name, args = []) => {
    if (name === 'status') return status === 'closed' ? 'closed' : [status, ...songs[n]].join('\x1f');
    log.push([name, ...args].join(' '));
    if (name === 'open' && status === 'closed') status = 'paused';
    if (name === 'pause') status = 'paused';
    if (name === 'play' || name === 'list') status = 'playing';
    if (name === 'next') n = (n + 1) % songs.length;
    if (name === 'previous') n = (n + songs.length - 1) % songs.length;
    return '';
  };
  return { run, log };
}

const id = (index, name, uuid) => ({ index, name, uuid });
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export async function fakeProPresenter({ port = 0, mediaCount = 6 } = {}) {
  const log = [];
  const live = { video_input: false, media: false, slide: false, announcements: false, props: false, messages: false, audio: false };
  let screens = true, current = null, song = null, cue = 0;
  const names = ['Welcome Loop', 'Countdown 5 min', 'Announcements', 'Baptism Video', 'Offering Background', 'Closing Blessing'];
  const media = Array.from({ length: mediaCount }, (_, n) => ({ id: id(n, names[n] ?? `Clip ${n + 1}`, uuid(100 + n)), type: n % 2 ? 'video' : 'image', artist: '', duration: n % 2 ? 60 * n : 0 }));
  const songs = { 1: ['Amazing Grace', ['Amazing grace, how sweet the sound\nThat saved a wretch like me', 'I once was lost, but now am found\nWas blind, but now I see', "'Twas grace that taught my heart to fear\nAnd grace my fears relieved"]], 3: ['Sermon Notes', ['Welcome', 'Psalm 23', 'The Lord is my shepherd', 'I shall not want', 'He restores my soul']] };
  const items = [
    { id: id(0, 'Worship', ''), type: 'header' }, { id: id(1, 'Amazing Grace', uuid(1)), type: 'presentation' },
    { id: id(2, 'Message', ''), type: 'header' }, { id: id(3, 'Sermon Notes', uuid(3)), type: 'presentation' },
  ];
  const hue = (t) => [...t].reduce((a, c) => a + c.charCodeAt(0) * 7, 0) % 360;
  const picture = (t) => png(160, 90, hue(t));
  const show = (n, c) => { song = n; cue = c; current = songs[n][1][c]; live.slide = true; };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'); const p = url.pathname; let m;
    const json = (d) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); };
    const done = () => { log.push(`${req.method} ${p}`); res.writeHead(204).end(); };
    const none = () => res.writeHead(404).end();
    const image = (t) => { res.setHeader('content-type', 'image/png'); res.end(picture(t)); };
    if (p === '/v1/status/layers') return json(live);
    if (p === '/v1/status/slide') return json({ current: { text: live.slide ? current : '', notes: '', uuid: live.slide ? `${song}-${cue}` : '' }, next: { text: (live.slide && songs[song][1][cue + 1]) || '', notes: '', uuid: '' } });
    if (p === '/v1/status/audience_screens') {
      if (req.method === 'GET') return json(screens);
      let b = ''; req.on('data', (c) => { b += c; }).on('end', () => { screens = JSON.parse(b); done(); }); return;
    }
    if (p === '/v1/media/playlists') return json([{ id: id(0, 'Sunday', uuid(50)), type: 'group', children: [{ id: id(0, 'Service Media', uuid(51)), type: 'playlist', children: [] }] }]);
    if (p === `/v1/media/playlist/${uuid(51)}`) { const st = Number(url.searchParams.get('start') ?? 0); return json({ id: id(0, 'Service Media', uuid(51)), items: media.slice(st, st + 100) }); }
    if ((m = /^\/v1\/media\/playlist\/[^/]+\/([^/]+)\/trigger$/.exec(p))) { if (!media.some((x) => x.id.uuid === m[1])) return none(); live.media = true; return done(); }
    if ((m = /^\/v1\/media\/([^/]+)\/thumbnail$/.exec(p))) { const x = media.find((y) => y.id.uuid === m[1]); return x ? image(x.id.name) : none(); }
    if (p === '/v1/looks') return json([{ id: id(0, 'Worship', uuid(70)) }, { id: id(1, 'Sermon', uuid(71)) }]);
    if (/^\/v1\/look\/[^/]+\/trigger$/.test(p)) return done();
    if (p === '/v1/playlists') return json([{ id: id(0, 'Sunday Morning', uuid(60)), type: 'playlist' }]);
    if (p === `/v1/playlist/${uuid(60)}`) return json({ id: id(0, 'Sunday Morning', uuid(60)), items });
    if ((m = /^\/v1\/playlist\/[^/]+\/(\d+)\/thumbnail\/(\d+)$/.exec(p))) { const t = songs[m[1]]?.[1][m[2]]; return t ? image(t) : none(); }
    if ((m = /^\/v1\/playlist\/[^/]+\/(\d+)\/(\d+)\/trigger$/.exec(p))) { if (!songs[m[1]]?.[1][m[2]]) return none(); show(Number(m[1]), Number(m[2])); return done(); }
    if ((m = /^\/v1\/trigger\/(next|previous)$/.exec(p))) { const c = cue + (m[1] === 'next' ? 1 : -1); if (song && songs[song][1][c]) show(song, c); return done(); }
    if ((m = /^\/v1\/clear\/layer\/(\w+)$/.exec(p))) { if (!(m[1] in live)) return none(); live[m[1]] = false; return done(); }
    none();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { port: server.address().port, log, live, close: () => { server.close(); server.closeAllConnections(); } };
}
