// Finds people in camera pictures. Runs as a worker thread so it can't slow the controls.
import { pathToFileURL } from 'node:url';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

export const SIZE = 416; // pictures arrive as SIZE x SIZE, blue-green-red
const PERSON = 0, FIELDS = 85, SURE = 0.4;

/** Turns the model's raw numbers into boxes, as fractions of the original picture. */
export function readBoxes(data, { width, height }) {
  const found = [];
  let i = 0;
  for (const step of [8, 16, 32]) {
    const cells = SIZE / step;
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++, i += FIELDS) {
      const score = data[i + 4] * data[i + 5 + PERSON];
      if (score < SURE) continue;
      const w = Math.exp(data[i + 2]) * step, h = Math.exp(data[i + 3]) * step;
      found.push({ score, x: (data[i] + x) * step - w / 2, y: (data[i + 1] + y) * step - h / 2, w, h });
    }
  }
  // The model reports each person several times; keep the best of each overlapping set.
  found.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const b of found) {
    if (!keep.some((k) => {
      const w = Math.min(k.x + k.w, b.x + b.w) - Math.max(k.x, b.x), h = Math.min(k.y + k.h, b.y + b.h) - Math.max(k.y, b.y);
      const shared = w > 0 && h > 0 ? w * h : 0;
      return shared / (k.w * k.h + b.w * b.h - shared) > 0.45;
    })) keep.push(b);
  }
  const clip = (v) => Math.max(0, Math.min(1, v));
  return keep.slice(0, 20).map((b) => {
    const x = clip(b.x / width), y = clip(b.y / height);
    return { x, y, w: clip((b.x + b.w) / width) - x, h: clip((b.y + b.h) / height) - y, score: b.score };
  });
}

if (parentPort && workerData?.detector) {
  const ort = await import('./vendor/ort.mjs');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = {
    mjs: new URL('./vendor/ort-wasm-simd-threaded.mjs', import.meta.url).href,
    wasm: pathToFileURL(workerData.wasm).href,
  };
  const session = await ort.InferenceSession.create(workerData.model);
  const input = new Float32Array(3 * SIZE * SIZE);
  parentPort.on('message', async ({ id, frame, width, height }) => {
    const px = new Uint8Array(frame), n = SIZE * SIZE;
    for (let k = 0; k < n; k++) { input[k] = px[k * 3]; input[n + k] = px[k * 3 + 1]; input[2 * n + k] = px[k * 3 + 2]; }
    try {
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
      parentPort.postMessage({ id, people: readBoxes(out[session.outputNames[0]].data, { width, height }) });
    } catch (err) { parentPort.postMessage({ id, people: null, error: String(err) }); }
  });
  parentPort.postMessage({ ready: true });
}

/** Feeds the worker one picture at a time, always the newest from each camera. */
export class Detector {
  constructor({ model, wasm, onPeople, onReady = () => {}, onFail = () => {} }) {
    this.waiting = new Map();
    this.worker = new Worker(fileURLToPath(import.meta.url), { workerData: { detector: true, model, wasm } });
    this.worker.on('message', (m) => {
      if (m.ready) { this.ready = true; onReady(); return this.next(); }
      this.busy = false;
      if (m.people) onPeople(m.id, m.people);
      this.next();
    });
    this.worker.on('error', (err) => { this.ready = false; onFail(err); });
  }
  offer(id, picture) { this.waiting.set(id, picture); this.next(); }
  next() {
    if (!this.ready || this.busy) return;
    const [id] = this.waiting.keys();
    if (id === undefined) return;
    const p = this.waiting.get(id);
    this.waiting.delete(id);
    this.busy = true;
    this.worker.postMessage({ id, ...p });
  }
  close() { this.ready = false; this.worker.terminate(); }
}
