/** How quickly the camera may chase someone. `gain` turns distance into speed; `max` caps it. */
export const PACES = { gentle: { gain: 0.35, max: 0.16 }, normal: { gain: 0.6, max: 0.3 }, quick: { gain: 0.95, max: 0.5 } };

const START = { x: 0.1, y: 0.1 }; // how far off before the camera moves
const SETTLE = { x: 0.035, y: 0.045 }; // how close before it stops again
const HEAD_AT = 0.22; // where the top of the head should sit, from the top of the picture
const LOST = 900; // ms without seeing the person before stopping
const GIVE_UP = 3000; // ms before accepting anyone, wherever they are

const middle = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const gap = (a, b) => { const p = middle(a), q = middle(b); return Math.hypot(p.x - q.x, (p.y - q.y) * 0.6); };

/**
 * Decides how to steer from the people seen in each picture.
 * Boxes are {x,y,w,h} as fractions of the picture, from the top left.
 */
export class Follower {
  constructor(pace = 'normal') { this.pace = pace; this.reset(); }

  reset() { this.target = null; this.seenAt = 0; this.moving = { x: false, y: false }; }

  /** Follow whoever is nearest this point in the picture. */
  pick(point, now = Date.now()) {
    this.target = { x: point.x - 0.05, y: point.y - 0.1, w: 0.1, h: 0.2, picked: true };
    this.seenAt = now;
    this.moving = { x: false, y: false };
  }

  choose(people, now) {
    if (!people.length) return null;
    if (!this.target || now - this.seenAt > GIVE_UP) {
      // Nobody yet: favour someone large and central.
      return people.reduce((best, b) => (b.w * b.h - Math.abs(middle(b).x - 0.5) * 0.3 > best.w * best.h - Math.abs(middle(best).x - 0.5) * 0.3 ? b : best));
    }
    const inside = (b) => { const p = middle(this.target); return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h; };
    if (this.target.picked) { const hit = people.filter(inside).sort((a, b) => a.w * a.h - b.w * b.h)[0]; if (hit) return hit; }
    const best = people.reduce((a, b) => (gap(b, this.target) < gap(a, this.target) ? b : a));
    // Someone far from where our person was is probably someone else.
    return gap(best, this.target) < Math.max(0.16, this.target.w * 1.2) ? best : null;
  }

  /** Returns {pan, tilt, status, target}; pan and tilt from -1 to 1. */
  update(people, now = Date.now()) {
    const found = this.choose(people, now);
    if (found) {
      const t = this.target;
      const mix = t && !t.picked && now - this.seenAt < LOST ? 0.6 : 1; // smooth out jitter
      this.target = t ? Object.fromEntries(['x', 'y', 'w', 'h'].map((k) => [k, t[k] + (found[k] - t[k]) * mix])) : { ...found };
      this.seenAt = now;
    } else if (!this.target || now - this.seenAt > LOST) {
      this.moving = { x: false, y: false };
      return { pan: 0, tilt: 0, status: 'looking', target: null };
    } else return { pan: 0, tilt: 0, status: 'following', target: this.target };

    const off = { x: middle(this.target).x - 0.5, y: this.target.y - HEAD_AT };
    const speed = {};
    for (const k of ['x', 'y']) {
      const size = Math.abs(off[k]);
      this.moving[k] = size > START[k] || (this.moving[k] && size > SETTLE[k]);
      const { gain, max } = PACES[this.pace] ?? PACES.normal;
      speed[k] = this.moving[k] ? Math.sign(off[k]) * Math.min(max * (k === 'y' ? 0.6 : 1), size * gain) : 0;
    }
    return { pan: speed.x, tilt: speed.y ? -speed.y : 0, status: 'following', target: this.target };
  }
}
