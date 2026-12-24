// Larger pieces that aren't kept in the app itself: fetched once, checked, and kept
// next to the settings so app updates don't download them again.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const FFMPEG = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-';
const BUILDS = {
  'darwin-arm64': '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
  'darwin-x64': '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
  'linux-x64': 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
};
const build = `${process.platform}-${process.arch}`;
const PARTS = [
  { file: 'ffmpeg-6.1.1', what: 'video reader', url: `${FFMPEG}${build}.gz`, sum: BUILDS[build], unpack: (d) => gunzipSync(d), mode: 0o755 },
  { file: 'yolox_nano-0.1.1.onnx', what: 'person finder', url: 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx', sum: 'c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d' },
  { file: 'ort-1.31.1.wasm', what: 'person finder engine', url: 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz', sum: 'bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c',
    unpack: (d, tmp) => {
      const inside = 'package/dist/ort-wasm-simd-threaded.wasm';
      writeFileSync(join(tmp, 'ort.tgz'), d);
      execFileSync('tar', ['-xzf', 'ort.tgz', inside], { cwd: tmp });
      return readFileSync(join(tmp, inside));
    } },
];

/** Returns {ffmpeg, model, wasm} once everything is in place. */
export async function ensureParts(folder, say = () => {}) {
  mkdirSync(folder, { recursive: true });
  for (const part of PARTS) {
    const target = join(folder, part.file);
    if (existsSync(target)) continue;
    if (!part.sum) throw new Error('This computer is not supported');
    say(`Downloading the ${part.what}`);
    const res = await fetch(part.url, { signal: AbortSignal.timeout(600000) });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const data = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== part.sum) throw new Error('A download was damaged');
    const tmp = join(folder, 'tmp');
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp);
    writeFileSync(join(tmp, 'done'), part.unpack ? part.unpack(data, tmp) : data);
    if (part.mode) chmodSync(join(tmp, 'done'), part.mode);
    renameSync(join(tmp, 'done'), target);
    rmSync(tmp, { recursive: true, force: true });
  }
  const [ffmpeg, model, wasm] = PARTS.map((p) => join(folder, p.file));
  return { ffmpeg, model, wasm };
}
