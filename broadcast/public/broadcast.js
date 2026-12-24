import { api, attempt, dbText, el, makeFader, post, toast } from './ui.js';
import { openSetup } from './setup.js';

const $ = (id) => document.getElementById(id);
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
let state = null, me = null, connected = true;
let picked = remember('camera');
const camera = () => state?.cameras.find((c) => c.id === picked) ?? state?.cameras[0];

/* ---------- Live pictures: one stream carries every picture on the page ---------- */
const video = {
  ids: '', stop: null,
  /** Asks only for pictures that are on screen now. */
  update() {
    const seen = document.hidden || !state ? [] : [...document.querySelectorAll('canvas[data-feed]')].filter((c) => c.offsetParent && c.dataset.feed).map((c) => c.dataset.feed);
    const ids = [...new Set(seen)].sort().join(',');
    if (ids === this.ids) return;
    this.ids = ids;
    this.stop?.abort();
    if (ids) this.read(ids, this.stop = new AbortController());
  },
  async read(ids, stop) {
    const names = ids.split(',');
    try {
      const res = await fetch(`/api/video?ids=${encodeURIComponent(ids)}`, { signal: stop.signal });
      if (!res.ok) throw new Error('refused');
      const reader = res.body.getReader();
      let buf = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const joined = new Uint8Array(buf.length + value.length);
        joined.set(buf); joined.set(value, buf.length); buf = joined;
        while (buf.length >= 5) {
          const size = new DataView(buf.buffer, buf.byteOffset).getUint32(1);
          if (buf.length < 5 + size) break;
          this.draw(names[buf[0]], buf.slice(5, 5 + size));
          buf = buf.slice(5 + size);
        }
      }
    } catch { /* try again below */ }
    if (!stop.signal.aborted) setTimeout(() => { if (this.ids === ids) { this.ids = ''; this.update(); } }, 1500);
  },
  async draw(id, jpeg) {
    const spots = [...document.querySelectorAll(`canvas[data-feed="${CSS.escape(id)}"]`)];
    if (!spots.length) return;
    try {
      const pic = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
      for (const c of spots) {
        if (c.width !== pic.width || c.height !== pic.height) { c.width = pic.width; c.height = pic.height; }
        c.getContext('2d').drawImage(pic, 0, 0);
      }
      pic.close();
    } catch { /* one bad picture; the next replaces it */ }
  },
};
document.addEventListener('visibilitychange', () => video.update());
addEventListener('resize', () => video.update());
const wipe = (c) => c.getContext('2d').clearRect(0, 0, c.width, c.height);

/* ---------- Switcher ---------- */
let more = false, sources = '';
function renderSwitcher() {
  const s = state.switcher;
  $('switcher').hidden = state.status.atem === 'off';
  for (const id of ['cut', 'auto', 'black', 'overlay', 'record']) $(id).disabled = !s;
  if (!s) { $('program').replaceChildren(); $('preview').replaceChildren(); sources = ''; $('macros').replaceChildren(); return; }
  const shown = s.inputs.filter((i) => !i.extra || more || i.id === s.program || i.id === s.preview);
  const key = JSON.stringify([shown, s.macros]);
  if (key !== sources) {
    sources = key;
    for (const bus of ['program', 'preview']) $(bus).replaceChildren(...shown.map((i) => el('button', { 'data-input': i.id, onclick: () => attempt(`atem/${bus}`, { input: i.id }) }, i.name)));
    $('macros').replaceChildren(...s.macros.map((m) => el('button', { onclick: () => attempt('atem/macro', { id: m.id }) }, m.name)));
  }
  for (const b of $('program').children) b.classList.toggle('lit', s.live.includes(+b.dataset.input) || +b.dataset.input === s.program);
  for (const b of $('preview').children) b.classList.toggle('lit', +b.dataset.input === s.preview);
  $('more').hidden = !s.inputs.some((i) => i.extra);
  $('more').textContent = more ? 'Fewer sources' : 'More sources';
  $('auto').textContent = s.moving ? 'Fading…' : 'Fade';
  $('black').classList.toggle('on', s.black);
  if (!armed.black) $('black').textContent = s.black ? 'Bring back picture' : 'Fade to black';
  $('overlay').hidden = s.overlay === null; $('overlay').classList.toggle('on', !!s.overlay); $('overlay').textContent = s.overlay ? 'Overlay on' : 'Overlay';
  $('record').hidden = s.recording === null; $('record').classList.toggle('on', !!s.recording);
  if (!armed.record) $('record').textContent = s.recording ? 'Recording' : 'Record';
}
// Big mistakes need a second tap.
const armed = {};
function twice(id, question, act) {
  if (armed[id]) { clearTimeout(armed[id]); delete armed[id]; $(id).classList.remove('armed'); act(); return; }
  $(id).textContent = question; $(id).classList.add('armed');
  armed[id] = setTimeout(() => { delete armed[id]; $(id).classList.remove('armed'); render(); }, 3000);
}
$('more').addEventListener('click', () => { more = !more; render(); });
$('cut').addEventListener('click', () => attempt('atem/cut'));
$('auto').addEventListener('click', () => attempt('atem/auto'));
$('black').addEventListener('click', () => (state.switcher.black ? attempt('atem/black') : twice('black', 'Tap again', () => attempt('atem/black'))));
$('overlay').addEventListener('click', () => attempt('atem/overlay', { on: !state.switcher.overlay }));
$('record').addEventListener('click', () => (state.switcher.recording ? twice('record', 'Tap to stop', () => attempt('atem/record', { on: false })) : attempt('atem/record', { on: true })));

/* ---------- Cameras ---------- */
let tabsFor = '', shotsFor = '', saving = false, moveArmed = 0;
function renderCameras() {
  const cam = camera();
  $('camera').hidden = !cam;
  const key = JSON.stringify(state.cameras.map((c) => [c.id, c.name, !!c.video]));
  if (key !== tabsFor) {
    tabsFor = key;
    $('camera-tabs').replaceChildren(...(state.cameras.length ? state.cameras.map((c) => el('button', { 'data-id': c.id, onclick: () => pick(c.id) },
      el('div', { className: 'thumb' }, c.video ? el('canvas', { 'data-feed': c.id }) : null), el('span', {}, c.name))) : [el('p', { className: 'empty' }, 'No cameras yet. Add them in Settings.')]));
  }
  if (!cam) return;
  for (const b of $('camera-tabs').children) {
    const c = state.cameras.find((x) => x.id === b.dataset.id);
    b.setAttribute('aria-pressed', c.id === cam.id);
    b.classList.toggle('live', c.live); b.classList.toggle('next', c.next && !c.live);
  }
  const canvas = $('view-canvas'), feed = cam.video ? cam.id : '';
  if (canvas.dataset.feed !== feed) { feed ? canvas.dataset.feed = feed : delete canvas.dataset.feed; wipe(canvas); }
  $('view-badge').textContent = cam.live ? 'On air' : cam.next ? 'Next' : '';
  $('view-badge').className = `badge ${cam.live ? 'live' : 'next'}`;
  const playing = cam.video?.status === 'playing';
  $('view-note').textContent = !cam.setUp ? 'Add this camera’s IP address in Settings.' : playing ? '' : !cam.video ? (state.partsNote || 'Add this camera’s video address in Settings to see it here.') : cam.video.problem || 'Starting the video…';
  if (!playing) wipe(canvas);

  // Boxes around people; tap one to follow them.
  $('people').replaceChildren(...(playing && cam.follow.on ? cam.follow.people.map(([x, y, w, h]) => {
    const t = cam.follow.target, mine = t && Math.abs(t[0] + t[2] / 2 - x - w / 2) < 0.05;
    return el('button', { className: mine ? 'target' : '', 'aria-label': 'Follow this person', style: `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`,
      onpointerdown: () => attempt('follow/on', { camera: cam.id, x: x + w / 2, y: y + h / 2 }) });
  }) : []));
  const f = cam.follow;
  $('follow').classList.toggle('on', f.on);
  $('follow').textContent = f.on ? 'Stop following' : 'Follow a person';
  $('follow').disabled = !cam.online || !cam.video;
  $('follow-note').textContent = { off: '', looking: 'Looking for someone…', following: 'Following. Tap someone else to switch.', waiting: 'Waiting for video…' }[f.status];
  for (const b of $('pace').children) b.setAttribute('aria-pressed', b.dataset.pace === f.pace);

  document.querySelector('.sticks').classList.toggle('off', !cam.online);
  for (const id of ['halt', 'focus', 'home']) $(id).disabled = !cam.online;
  const shots = JSON.stringify([cam.id, cam.presets, saving, cam.preset, cam.online]);
  if (shots !== shotsFor) {
    shotsFor = shots;
    $('shots').classList.toggle('saving', saving);
    $('save-mode').setAttribute('aria-pressed', saving); $('save-mode').textContent = saving ? 'Cancel' : 'Save a shot';
    $('shots').replaceChildren(...Array.from({ length: 9 }, (_, k) => {
      const n = k + 1, name = cam.presets[n];
      return el('button', { disabled: !cam.online || (!name && !saving), className: name ? (cam.preset === n ? 'lit' : '') : 'empty-shot', onclick: () => shot(n) }, name ?? (saving ? `Save as ${n}` : `Empty ${n}`));
    }));
  }
  if (!$('moves').children.length) $('moves').append(...state.moves.map((m) => el('button', { 'data-move': m.id, onclick: () => attempt('ptz/move', { camera: camera().id, move: m.id, seconds: +$('seconds').value }) }, m.label)),
    el('button', { 'data-move': 'tour', onclick: () => attempt('ptz/tour', { camera: camera().id, seconds: +$('seconds').value }) }, 'Cycle shots when off air'));
  for (const b of $('moves').children) { b.disabled = !cam.online; b.classList.toggle('lit', !!cam.auto && (cam.auto.kind === 'tour' ? b.dataset.move === 'tour' : b.dataset.move === cam.auto.name)); }
}
function pick(id) { stick.release(); picked = id; remember('camera', id); saving = false; moveArmed = 0; render(); }
async function shot(n) {
  const cam = camera();
  if (saving) {
    const label = await ask('Name this shot', { value: cam.presets[n] ?? '', ok: 'Save', max: 24 });
    if (label === null) return;
    if (await attempt('ptz/store', { camera: cam.id, preset: n, label })) toast('Shot saved');
    saving = false; return render();
  }
  if (cam.live && moveArmed !== n) { moveArmed = n; setTimeout(() => { moveArmed = 0; }, 3000); return toast('This camera is on air. Tap again to move it.'); }
  moveArmed = 0;
  attempt('ptz/recall', { camera: cam.id, preset: n });
}
$('save-mode').addEventListener('click', () => { saving = !saving; render(); });
$('follow').addEventListener('click', () => attempt(camera().follow.on ? 'follow/off' : 'follow/on', { camera: camera().id }));
$('pace').append(...[['gentle', 'Gentle'], ['normal', 'Normal'], ['quick', 'Quick']].map(([p, t]) => el('button', { 'data-pace': p, onclick: () => attempt('follow/pace', { camera: camera().id, pace: p }) }, t)));
$('halt').addEventListener('click', () => { stick.release(); attempt('ptz/stop', { camera: camera().id }); });
$('focus').addEventListener('click', () => attempt('ptz/focus', { camera: camera().id }));
$('home').addEventListener('click', () => attempt('ptz/home', { camera: camera().id }));

/** Joystick and zoom. Repeats while held, because the camera stops if we go quiet. */
const stick = {
  v: { pan: 0, tilt: 0, zoom: 0 }, sent: null, at: 0, busy: false, camera: null,
  set(part) {
    if (!camera()?.online) return;
    this.camera ??= camera().id;
    Object.assign(this.v, part);
    this.push();
  },
  async push() {
    if (this.busy || !this.camera) return;
    const now = JSON.stringify(this.v), still = !this.v.pan && !this.v.tilt && !this.v.zoom;
    if (now === this.sent && (still || Date.now() - this.at < 220)) { if (still) { this.camera = null; this.sent = null; } return; }
    this.busy = true;
    try { await post('ptz/drive', { camera: this.camera, ...this.v }); this.sent = now; } catch (e) { this.sent = null; if (still) this.sent = now; toast(e.message); }
    this.at = Date.now(); this.busy = false;
    if (JSON.stringify(this.v) !== now) this.push();
  },
  release() { for (const n of document.querySelectorAll('.sticks .nub')) n.style.transform = ''; if (this.camera) { this.v = { pan: 0, tilt: 0, zoom: 0 }; this.push(); } },
};
setInterval(() => stick.push(), 80);
// Gentle near the middle, faster at the edge.
const curve = (v) => (Math.abs(v) < 0.08 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.08) / 0.92) ** 2);
function grip(box, onMove, onEnd) {
  const nub = box.querySelector('.nub');
  let held = null;
  box.addEventListener('pointerdown', (e) => { if (held !== null || e.button || !camera()?.online) return; held = e.pointerId; box.setPointerCapture(held); move(e); });
  const move = (e) => {
    if (e.pointerId !== held) return;
    const r = box.getBoundingClientRect(), range = { x: r.width / 2 - 34, y: r.height / 2 - 34 };
    const [x, y] = onMove((e.clientX - r.x - r.width / 2) / range.x, (e.clientY - r.y - r.height / 2) / range.y);
    nub.style.transform = `translate(${x * range.x}px, ${y * range.y}px)`;
  };
  box.addEventListener('pointermove', move);
  const end = (e) => { if (e.pointerId !== held) return; held = null; nub.style.transform = ''; onEnd(); };
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) box.addEventListener(t, end);
}
grip($('stick'), (x, y) => { const far = Math.max(1, Math.hypot(x, y)); x /= far; y /= far; stick.set({ pan: +curve(x).toFixed(2), tilt: +curve(-y).toFixed(2) || 0 }); return [x, y]; }, () => stick.set({ pan: 0, tilt: 0 }));
grip($('zoom'), (_x, y) => { y = Math.max(-1, Math.min(1, y)); stick.set({ zoom: +curve(-y).toFixed(2) || 0 }); return [0, y]; }, () => stick.set({ zoom: 0 }));
addEventListener('blur', () => stick.release());

/* ---------- Online mix ---------- */
let mixFor = '', mixers = [];
function renderMix() {
  const key = JSON.stringify([state.bus, state.channels]);
  if (key !== mixFor) {
    mixFor = key; mixers = [];
    const strip = (id, fallback) => {
      const name = el('span', { className: 'strip-name' });
      const fader = makeFader({ label: fallback, send: (level) => post('mix/level', { id, level }), format: (v) => (v === null ? '' : dbText(v)) });
      const mute = el('button', { className: 'mute', onclick: () => attempt('mix/on', { id, on: !state.strips[id].on }) });
      const root = el('div', { className: 'strip' }, el('div', { className: 'strip-head' }, name, fader.value, mute), fader.row);
      mixers.push(() => {
        const s = state.strips[id] ?? { level: null, on: null, max: 1 }, ready = state.status.x32 === 'ready' && s.level !== null;
        const title = id === 'master' ? fallback : s.name || fallback;
        name.textContent = title;
        fader.row.querySelector('[role=slider]').setAttribute('aria-label', title);
        fader.update(s.level, s.max || 1, ready);
        root.classList.toggle('muted', s.on === false);
        mute.className = `mute ${s.on === null ? '' : s.on ? 'on' : 'off'}`;
        mute.textContent = s.on === null ? '…' : s.on ? 'On' : 'Muted';
        mute.disabled = !ready || s.on === null;
      });
      return root;
    };
    $('master').replaceChildren(...(state.bus ? [strip('master', 'Whole online mix')] : [el('p', { className: 'empty' }, 'Choose the online mix bus in Settings.')]));
    $('channels').replaceChildren(...(state.bus ? state.channels.map((c) => strip(c.id, c.label)) : []));
  }
  const name = state.strips.master?.name;
  $('mix-title').textContent = state.bus ? `Online mix (bus ${state.bus}${name ? `, ${name}` : ''})` : 'Online mix';
  for (const m of mixers) m();
}

/* ---------- ProPresenter ---------- */
const slides = { loaded: false, run: 0 };
const say = (t) => $('library').replaceChildren(el('p', { className: 'empty' }, t));
async function load(work) {
  const run = ++slides.run;
  say('Loading…');
  try { const paint = await work(); if (run === slides.run) paint(); } catch (e) { if (run === slides.run) say(e.message); }
}
function loadSlides() {
  slides.loaded = true;
  api('GET', 'pp/looks').then((looks) => $('looks').replaceChildren(...looks.map((l) => el('button', { onclick: () => attempt('pp/look', { id: l.id }) }, l.name))), () => $('looks').replaceChildren());
  return load(async () => {
    const lists = await api('GET', 'pp/playlists');
    return () => {
      $('playlist').replaceChildren(...lists.map((p) => el('option', { value: p.id }, p.folder ? `${p.folder} / ${p.name}` : p.name)));
      if (lists.some((p) => p.id === remember('playlist'))) $('playlist').value = remember('playlist');
      lists.length ? loadItems() : say('No playlists found in ProPresenter.');
    };
  });
}
function loadItems() {
  const playlist = $('playlist').value;
  remember('playlist', playlist);
  return load(async () => {
    const items = await api('GET', `pp/playlists?playlist=${encodeURIComponent(playlist)}`);
    return () => $('library').replaceChildren(el('div', { className: 'list' }, ...items.filter((x) => x.type === 'header' || x.type === 'presentation').map((x) => (x.type === 'header' ? el('h3', {}, x.name) : el('button', { onclick: () => openItem(playlist, x) }, x.name)))));
  });
}
function openItem(playlist, item) {
  return load(async () => {
    const q = `playlist=${encodeURIComponent(playlist)}&index=${item.index}`;
    const { count } = await api('GET', `pp/slides?${q}`);
    return () => $('library').replaceChildren(el('div', { className: 'crumb' }, el('button', { onclick: loadItems }, 'All items'), el('strong', {}, item.name)),
      el('div', { className: 'grid' }, ...Array.from({ length: count }, (_, cue) => {
        const pic = el('div', { className: 'pic' });
        pic.append(el('img', { src: `/api/pp/thumb?${q}&cue=${cue}`, alt: '', loading: 'lazy', onerror: () => pic.replaceChildren('No preview') }));
        return el('button', { className: 'tile', onclick: () => attempt('pp/slide', { playlist, index: item.index, cue }) }, pic, el('span', { className: 'cap' }, `Slide ${cue + 1}`));
      })));
  });
}
function renderSlides() {
  const ready = state.status.propresenter === 'ready', { layers = {}, text, nextText } = state.show;
  $('live-now').textContent = !ready ? 'Not connected' : layers.slide ? text || 'Slide (no words)' : 'No slide showing';
  $('live-next').textContent = ready && layers.slide && nextText ? `Next: ${nextText.replace(/\s+/g, ' ')}` : '';
  for (const id of ['back', 'next', 'clear']) $(id).disabled = !ready;
  if (ready && !slides.loaded) loadSlides();
  if (!ready) { slides.loaded = false; slides.run++; say(state.status.propresenter === 'off' ? 'Add ProPresenter in Settings.' : 'Waiting for ProPresenter…'); }
}
$('playlist').addEventListener('change', loadItems);
$('reload').addEventListener('click', loadSlides);
$('back').addEventListener('click', () => attempt('pp/previous'));
$('next').addEventListener('click', () => attempt('pp/next'));
$('clear').addEventListener('click', () => attempt('pp/clear'));

/* ---------- Page ---------- */
function render() {
  if (!state) return;
  $('main').hidden = $('tabs').hidden = $('open-settings').hidden = false;
  $('links').replaceChildren(...[['atem', 'ATEM'], ['x32', 'X32'], ['propresenter', 'ProPresenter']].map(([k, t]) => el('span', { className: state.status[k] }, t)));
  const notes = [];
  if (!connected) notes.push(el('p', {}, 'Lost contact with the Broadcast computer. Trying again…'));
  if (state.demo) notes.push(el('p', { className: 'info' }, 'Practice mode. Nothing here touches the real equipment.'));
  if (state.partsNote) notes.push(el('p', { className: 'info' }, state.partsNote));
  const names = { atem: 'The ATEM', x32: 'The sound mixer', propresenter: 'ProPresenter' };
  for (const [k, n] of Object.entries(names)) if (state.status[k] === 'error') notes.push(el('p', {}, `${n} is not responding. Check that it is on and connected to the network.`));
  for (const c of state.cameras) if (c.setUp && !c.online) notes.push(el('p', {}, `${c.name} is not responding.`));
  const key = notes.map((n) => n.outerHTML).join('');
  if ($('notices').dataset.key !== key) { $('notices').dataset.key = key; $('notices').replaceChildren(...notes); }
  const out = state.output;
  $('output-note').textContent = out?.status === 'playing' ? '' : !out ? (state.partsNote || 'Choose the livestream picture in Settings.') : out.problem || 'Starting the video…';
  if (out?.status !== 'playing') wipe(document.querySelector('[data-feed=output]'));
  renderSwitcher(); renderCameras(); renderMix(); renderSlides();
  video.update();
}
function go(tab) {
  document.body.dataset.tab = tab; remember('tab', tab);
  for (const b of document.querySelectorAll('[data-go]')) b.setAttribute('aria-pressed', b.dataset.go === tab);
  stick.release(); video.update();
}
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => { go(b.dataset.go); scrollTo(0, 0); });

let answer = null, check = null;
function ask(title, { value = '', ok = 'Continue', max = 60, pin = false, required = false, test = null } = {}) {
  const i = $('ask-input');
  $('ask-title').textContent = title; $('ask-ok').textContent = ok; $('ask-cancel').hidden = required; $('ask-error').textContent = '';
  i.type = pin ? 'password' : 'text'; i.inputMode = pin ? 'numeric' : 'text'; i.maxLength = max; i.value = value;
  check = test;
  if (!$('ask').open) $('ask').showModal();
  return new Promise((r) => { answer = r; });
}
const reply = (v) => { $('ask').close(); answer?.(v); answer = null; };
$('ask').addEventListener('cancel', (e) => { e.preventDefault(); if (!$('ask-cancel').hidden) reply(null); });
$('ask-cancel').addEventListener('click', () => reply(null));
$('ask').querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { reply(check ? await check($('ask-input').value) : $('ask-input').value.trim()); } catch (err) { $('ask-error').textContent = err.message; $('ask-input').select(); }
});
const signIn = (title, required) => ask(title, { pin: true, max: 12, required, test: async (pin) => (await post('login', { pin })).role });

$('open-settings').addEventListener('click', async () => {
  if (me !== 'admin') { const r = await signIn('Settings PIN', false); if (r) me = r; if (r !== 'admin') { if (r) toast('That is not the Settings PIN'); return; } }
  openSetup($('settings'), state).catch((e) => { if (e.status === 401 || e.status === 403) me = null; toast(e.message); });
});

let events;
function listen() {
  events?.close();
  events = new EventSource('/api/events');
  events.onmessage = (e) => { connected = true; state = JSON.parse(e.data); render(); };
  events.onerror = () => { connected = false; render(); if (events.readyState === EventSource.CLOSED) setTimeout(begin, 2000); };
}
async function begin() {
  try { me = (await api('GET', 'me')).role ?? await signIn('Full controls PIN', true); listen(); } catch { setTimeout(begin, 2000); }
}
go(['video', 'cameras', 'mix', 'slides'].includes(remember('tab')) ? remember('tab') : 'video');
begin();
