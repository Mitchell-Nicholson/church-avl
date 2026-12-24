const LAYERS = ['audio', 'props', 'messages', 'announcements', 'slide', 'media', 'video_input'];
const VISUAL = LAYERS.filter((l) => l !== 'audio');
const enc = encodeURIComponent;
const httpError = (message, status) => Object.assign(new Error(message), { status });

/** Playlists come as a tree of folders; volunteers just need a flat list. */
export function flattenPlaylists(nodes, folder = '') {
  return (Array.isArray(nodes) ? nodes : nodes ? [nodes] : []).flatMap((n) => {
    const type = n.type ?? n.field_type;
    if (type === 'group') return flattenPlaylists(n.children ?? n.playlists, folder ? `${folder} / ${n.id.name}` : n.id.name);
    return [{ id: n.id.uuid, name: n.id.name, folder }];
  });
}

/** Finds how many leading indexes exist, where exists(i) is true then false forever. */
export async function countLeading(exists, limit = 400) {
  if (!(await exists(0))) return 0;
  let lo = 0, hi = 8;
  while (hi < limit && (await exists(hi))) { lo = hi; hi *= 2; }
  hi = Math.min(hi, limit);
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (await exists(mid)) lo = mid; else hi = mid;
  }
  return lo + 1;
}

export class ProPresenter {
  constructor({ host, port, onChange = () => {}, pollMs = 1000 }) {
    this.onChange = onChange;
    this.base = host && port ? `http://${host}:${port}` : null;
    this.online = false;
    this.live = {};
    this.pollMs = pollMs;
    if (this.base) this.poll();
  }

  async request(path, { method = 'GET', body, timeout = 4000 } = {}) {
    if (!this.base) throw httpError('ProPresenter is not set up yet', 503);
    let res;
    try {
      res = await fetch(this.base + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw httpError('ProPresenter is not responding', 503);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw httpError(res.status === 404 ? 'ProPresenter could not find that item' : `ProPresenter said no (${res.status})`, res.status === 404 ? 404 : 502);
    }
    return res;
  }

  async json(path) {
    const res = await this.request(path);
    try { return await res.json(); } catch { throw httpError('ProPresenter sent an unexpected reply', 502); }
  }

  async run(path, options) { const r = await this.request(path, options); await r.body?.cancel(); this.pollSoon(); }

  async poll() {
    clearTimeout(this.timer);
    if (this.polling) { this.again = true; return; }
    this.polling = true;
    let next = { live: {}, online: false };
    try {
      const layers = await this.json('/v1/status/layers');
      const [slide, screens] = await Promise.all([
        this.json('/v1/status/slide').catch(() => null),
        this.json('/v1/status/audience_screens').catch(() => null),
      ]);
      next = { online: true, live: {
        layers: Object.fromEntries(LAYERS.map((l) => [l, !!layers?.[l]])),
        text: slide?.current?.text ?? '',
        nextText: slide?.next?.text ?? '',
        slideId: slide?.current?.uuid ?? '',
        screensOn: typeof screens === 'boolean' ? screens : null,
      } };
    } catch { /* offline */ }
    this.polling = false;
    if (this.closed) return;
    if (next.online !== this.online || JSON.stringify(next.live) !== JSON.stringify(this.live)) {
      Object.assign(this, next);
      this.onChange();
    }
    this.timer = setTimeout(() => this.poll(), this.again ? 100 : this.online ? this.pollMs : 3000);
    this.again = false;
  }

  pollSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.poll(), 150); }

  async mediaPlaylists() { return flattenPlaylists(await this.json('/v1/media/playlists')); }

  async mediaItems(playlist) {
    const items = [];
    for (let start = 0; start < 2000; start += 100) { // ProPresenter returns 100 at a time
      const page = (await this.json(`/v1/media/playlist/${enc(playlist)}?start=${start}`)).items ?? [];
      const known = new Set(items.map((x) => x.id));
      const fresh = page.filter((x) => !known.has(x.id.uuid));
      items.push(...fresh.map((x) => ({ id: x.id.uuid, name: x.id.name, type: x.type, duration: x.duration || 0 })));
      if (page.length < 100 || !fresh.length) break;
    }
    return items;
  }

  playMedia(playlist, item) { return this.run(`/v1/media/playlist/${enc(playlist)}/${enc(item)}/trigger`); }

  async playlists() { return flattenPlaylists(await this.json('/v1/playlists')); }

  async playlistItems(playlist) {
    const { items = [] } = await this.json(`/v1/playlist/${enc(playlist)}`);
    return items.map((x, n) => ({ index: x.id.index ?? n, name: x.id.name, type: x.type }));
  }

  /** Counting via thumbnails keeps numbering right even when a song uses a custom arrangement. */
  slideCount(playlist, index) {
    return countLeading(async (n) => {
      try {
        const r = await this.request(this.slidePath(playlist, index, n, 20));
        await r.body?.cancel();
        return true;
      } catch (err) { if (err.status === 404) return false; throw err; }
    });
  }

  slidePath(playlist, index, cue, quality = 400) { return `/v1/playlist/${enc(playlist)}/${index}/thumbnail/${cue}?quality=${quality}`; }
  slideThumb(playlist, index, cue) { return this.request(this.slidePath(playlist, index, cue)); }
  mediaThumb(id) { return this.request(`/v1/media/${enc(id)}/thumbnail?quality=400`); }
  showSlide(playlist, index, cue) { return this.run(`/v1/playlist/${enc(playlist)}/${index}/${cue}/trigger`); }
  showItem(playlist, index) { return this.run(`/v1/playlist/${enc(playlist)}/${index}/trigger`); }
  next() { return this.run('/v1/trigger/next'); }
  previous() { return this.run('/v1/trigger/previous'); }
  async looks() { return (await this.json('/v1/looks')).map((x) => ({ id: x.id.uuid, name: x.id.name })); }
  setLook(id) { return this.run(`/v1/look/${enc(id)}/trigger`); }
  screens(on) { return this.run('/v1/status/audience_screens', { method: 'PUT', body: on }); }

  async clear(what) {
    const layers = what === 'all' ? VISUAL : LAYERS.includes(what) ? [what] : null;
    if (!layers) throw httpError('Unknown layer', 400);
    await Promise.all(layers.map((l) => this.run(`/v1/clear/layer/${l}`)));
  }

  close() { this.closed = true; clearTimeout(this.timer); }
}
