/** Moves values smoothly over time. Starting a new ramp (or cancel) replaces the old one. */
export class Ramps {
  constructor() { this.active = new Map(); }

  start(id, from, to, ms, apply) {
    this.cancel(id);
    if (!(ms > 0) || from === to) return apply(to, true);
    const began = Date.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - began) / ms);
      if (t >= 1) this.cancel(id);
      apply(from + (to - from) * t, t >= 1);
    }, 40);
    this.active.set(id, timer);
  }

  cancel(id) { clearInterval(this.active.get(id)); this.active.delete(id); }
  cancelAll() { for (const id of [...this.active.keys()]) this.cancel(id); }
}
