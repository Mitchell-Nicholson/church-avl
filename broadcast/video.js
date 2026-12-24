import { spawn } from 'node:child_process';
import { SIZE } from './detect.js';

const END = Buffer.from([0xff, 0xd9]);
// USB video devices only accept their own frame rates, and don't say which; try the usual ones.
const RATES = ['30', '60', '29.97', '59.94', '25', '50'];
const DETECT_FPS = 6;

/** Video sources we'll hand to ffmpeg. Anything else is refused. */
export const validUrl = (url) => /^(rtsp|rtsps|rtmp|rtmps|srt|udp|http|https):\/\/[^\s"'<>]{3,300}$/.test(url);

export function inputArgs(source, attempt = 0) {
  if (source.kind === 'url') {
    return [...(/^rtsps?:/.test(source.url) ? ['-rtsp_transport', attempt % 2 ? 'udp' : 'tcp', '-timeout', '6000000'] : ['-rw_timeout', '6000000']),
      '-fflags', 'nobuffer', '-flags', 'low_delay', '-i', source.url];
  }
  if (source.kind === 'device') {
    const screen = /^Capture screen/.test(source.name);
    return ['-f', 'avfoundation', ...(screen ? ['-capture_cursor', '0'] : []), '-framerate', screen ? '30' : RATES[attempt % RATES.length], '-i', `${source.name}:none`];
  }
  if (source.kind === 'test') return ['-re', '-f', 'lavfi', '-i', source.graph];
  throw new Error('Unknown video source');
}

/** Never let a camera's password from its address reach a screen or a log. */
export const hidePassword = (text) => text.replace(/:\/\/[^@\s/]+@/g, '://');

function explain(text) {
  const line = hidePassword(text).trim().split('\n').filter(Boolean).at(-1) ?? '';
  if (/401|Unauthorized/i.test(text)) return 'Wrong user name or password in the video address';
  if (/404|Not Found/i.test(text)) return 'The camera answered, but that video address is wrong';
  if (/Connection refused|timed out|No route|Host is down|unreachable/i.test(text)) return "Can't reach the video at that address";
  if (/Video device not found|Invalid device/i.test(text)) return 'That video device is not plugged in';
  if (/not authorized|denied|Failed to create AV capture/i.test(text)) return 'The Mac is blocking video. Allow Terminal under Privacy & Security > Camera (or Screen Recording).';
  return line.slice(0, 140) || 'The video stopped';
}

/** One video feed: small JPEGs for people to watch, and raw pictures for finding people. */
export class Feed {
  constructor({ id, source, ffmpeg, width = 640, fps = 10, detect = false, onFrame = () => {}, onPicture = () => {}, onChange = () => {} }) {
    Object.assign(this, { id, source, ffmpeg, width, fps, detect, onFrame, onPicture, onChange });
    this.wanted = false; this.status = 'idle'; this.problem = ''; this.attempt = 0;
  }

  want(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    clearTimeout(this.idle);
    if (on) { if (!this.child && !this.retry) this.start(); }
    // Linger, so switching between cameras doesn't restart the video each time.
    else this.idle = setTimeout(() => { if (!this.wanted) this.stop(); }, 8000);
  }

  set(status, problem = '') {
    if (status === this.status && problem === this.problem) return;
    this.status = status; this.problem = problem;
    this.onChange();
  }

  start() {
    this.retry = null;
    if (this.closed) return;
    const fit = `scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease:force_divisible_by=2,showinfo=checksum=0`;
    const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', ...inputArgs(this.source, this.attempt),
      '-map', '0:v:0', '-an', '-vf', `fps=${this.fps},scale=${this.width}:-2`, '-c:v', 'mjpeg', '-q:v', '6', '-f', 'image2pipe', 'pipe:1',
      ...(this.detect ? ['-map', '0:v:0', '-an', '-vf', `fps=${DETECT_FPS},${fit},pad=${SIZE}:${SIZE}:0:0:color=0x727272`, '-pix_fmt', 'bgr24', '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:3'] : [])];
    const child = this.child = spawn(this.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe', this.detect ? 'pipe' : 'ignore'] });
    this.set('starting', this.problem);
    let errors = '', got = 0, size = null;
    const alive = () => { clearTimeout(this.stall); this.stall = setTimeout(() => child.kill('SIGKILL'), got ? 6000 : 20000); };
    alive();

    let jpeg = Buffer.alloc(0);
    child.stdout.on('data', (d) => {
      jpeg = Buffer.concat([jpeg, d]);
      let end;
      while ((end = jpeg.indexOf(END)) >= 0) {
        const frame = jpeg.subarray(0, end + 2);
        jpeg = jpeg.subarray(end + 2);
        got++;
        alive();
        this.set('playing');
        this.onFrame(this.id, Buffer.from(frame));
      }
      if (jpeg.length > 5e6) jpeg = Buffer.alloc(0);
    });
    if (this.detect) {
      const bytes = SIZE * SIZE * 3;
      let chunks = [], have = 0;
      child.stdio[3].on('data', (d) => {
        chunks.push(d); have += d.length;
        if (have < bytes) return;
        const all = Buffer.concat(chunks);
        let at = 0;
        for (; all.length - at >= bytes; at += bytes) if (size && all.length - at < 2 * bytes) this.onPicture(this.id, { frame: new Uint8Array(all.subarray(at, at + bytes)).buffer, ...size });
        chunks = [all.subarray(at)]; have = all.length - at;
      });
    }
    child.stderr.on('data', (d) => {
      const text = String(d);
      // showinfo reports the shape of the picture inside the square we asked for.
      const s = /showinfo.* s:(\d+)x(\d+) /.exec(text);
      if (s) size = { width: +s[1], height: +s[2] };
      errors = (errors + text.split('\n').filter((l) => !/showinfo/.test(l)).join('\n')).slice(-3000);
    });
    child.on('error', () => {});
    child.on('close', () => {
      clearTimeout(this.stall);
      if (this.child !== child) return;
      this.child = null;
      if (this.closed || !this.wanted) return this.set('idle');
      if (!got) this.attempt++;
      this.set('problem', got ? 'The video stopped. Reconnecting…' : explain(errors));
      this.retry = setTimeout(() => (this.wanted ? this.start() : (this.retry = null)), got ? 1000 : this.source.kind === 'device' && this.attempt % RATES.length ? 300 : 4000);
    });
  }

  stop() {
    clearTimeout(this.retry); clearTimeout(this.stall); clearTimeout(this.idle);
    this.retry = null;
    const c = this.child;
    this.child = null;
    c?.kill('SIGKILL');
    this.set('idle');
  }
  close() { this.closed = true; this.wanted = false; this.stop(); }
}

/** Lists the Mac's cameras, capture devices and screens. */
export function parseDevices(text) {
  const names = [];
  let video = false;
  for (const line of text.split('\n')) {
    if (/video devices:/.test(line)) video = true;
    else if (/audio devices:/.test(line)) video = false;
    else if (video) { const m = /\] \[\d+\] (.+?)\s*$/.exec(line); if (m) names.push(m[1]); }
  }
  return names;
}
export function listDevices(ffmpeg) {
  if (process.platform !== 'darwin') return Promise.resolve([]);
  return new Promise((resolve) => {
    const c = spawn(ffmpeg, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''], { stdio: ['ignore', 'ignore', 'pipe'] });
    let text = '';
    const timer = setTimeout(() => c.kill('SIGKILL'), 15000);
    c.stderr.on('data', (d) => { text += d; });
    c.on('error', () => {});
    c.on('close', () => { clearTimeout(timer); resolve(parseDevices(text)); });
  });
}
