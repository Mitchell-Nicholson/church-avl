import { openSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.filter((x) => x != null));
  return n;
}

let state = null;
let me = null;
let toastTimer;
export function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error("Can't reach the AVL computer"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong'), { status: res.status });
  return data;
}
const post = (path, body = {}) => api('POST', path, body);
const attempt = (path, body) => post(path, body).then(() => true, (e) => { toast(e.message); return false; });

/* ---------- Faders ---------- */
const clamp = (v) => Math.max(0, Math.min(1, v));
function dbText(v) {
  if (v <= 0) return 'Off';
  const db = v >= 0.5 ? v * 40 - 30 : v >= 0.25 ? v * 80 - 50 : v >= 0.0625 ? v * 160 - 70 : v * 480 - 90;
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/**
 * A slider that only moves by dragging: tapping the track does nothing, so a
 * stray touch can't make a mic jump to full volume.
 */
function makeFader({ label, send, format }) {
  let shown = null, max = 1, enabled = false, drag = null, holdUntil = 0, sending = false, queued = null;
  const root = el('div', { className: 'fader', tabIndex: 0, role: 'slider', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 }, el('div', { className: 'fill' }), el('div', { className: 'knob' }));
  const value = el('span', { className: 'strip-value' });
  const paint = () => {
    root.style.setProperty('--v', shown === null ? 0 : clamp(shown / max));
    root.classList.toggle('unknown', shown === null);
    root.setAttribute('aria-disabled', !enabled);
    root.setAttribute('aria-valuenow', Math.round(clamp((shown ?? 0) / max) * 100));
    value.textContent = format(shown, max);
    root.setAttribute('aria-valuetext', value.textContent);
  };
  // One request in flight at a time; only the newest position waits behind it.
  async function push(v) {
    if (sending) { queued = v; return; }
    sending = true;
    try { await send(v); } catch (e) { toast(e.message); queued = null; }
    sending = false;
    holdUntil = Date.now() + 500;
    if (queued !== null) { const q = queued; queued = null; push(q); }
  }
  const move = (v) => { shown = clamp(v / max) * max; paint(); push(shown); };
  root.addEventListener('pointerdown', (e) => {
    if (!enabled || e.button) return;
    root.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, from: Math.min(shown ?? 0, max), width: root.clientWidth - 34, moved: false };
  });
  root.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    move(drag.from + (dx / drag.width) * max);
  });
  const end = () => { if (drag?.moved) holdUntil = Date.now() + 500; drag = null; };
  root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end);
  const nudge = (d) => { if (enabled) { holdUntil = Date.now() + 500; move(Math.min(shown ?? 0, max) + d * max); } };
  root.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 0.02, ArrowUp: 0.02, ArrowLeft: -0.02, ArrowDown: -0.02, PageUp: 0.1, PageDown: -0.1 }[e.key];
    if (d) { e.preventDefault(); nudge(d); }
  });
  const row = el('div', { className: 'fader-row' },
    el('button', { className: 'step', 'aria-label': `${label} down`, onclick: () => nudge(-0.03) }, '−'), root,
    el('button', { className: 'step', 'aria-label': `${label} up`, onclick: () => nudge(0.03) }, '+'));
  return { row, value, update(v, m, on) {
    max = m; enabled = on;
    for (const b of row.querySelectorAll('button')) b.disabled = !on;
    if (!on) drag = null;
    if (!drag && !sending && Date.now() > holdUntil) shown = v;
    paint();
  }, release() { holdUntil = 0; } };
}

let updaters = [];
let builtFor = '';
function build() {
  updaters = [];
  const { lights, scenes, mics, music, speakers, playlists } = state.layout;
  const simple = state.view === 'simple';
  const none = (t) => el('p', { className: 'empty' }, t);

  $('light-list').replaceChildren(...lights.map(({ id, label }) => {
    const fader = makeFader({ label, send: (level) => post('light/level', { id, level }), format: (v) => (v === null ? 'Not set yet' : `${Math.round(v * 100)}%`) });
    const quick = el('div', { className: 'quick' }, ...[['Off', 0], ['Low', 0.3], ['Half', 0.6], ['Full', 1]].map(([t, level]) =>
      el('button', { 'aria-label': `${label} ${t}`, onclick: () => { fader.release(); attempt('light/level', { id, level, fadeMs: 2500 }); } }, t)));
    updaters.push(() => {
      const on = state.status.lightkey !== 'off';
      fader.update(state.lightkey.faders[id]?.level ?? null, 1, on);
      for (const b of quick.children) b.disabled = !on;
    });
    return el('div', { className: 'strip' }, el('div', { className: 'strip-head' }, el('span', { className: 'strip-name' }, label), fader.value), fader.row, quick);
  }));
  if (!lights.length && !scenes.length) $('light-list').append(none('No lights yet. Add them in Settings.'));

  $('scene-list').replaceChildren(...scenes.map(({ id, label }) => {
    const button = (on, text) => el('button', { 'aria-label': `${label} ${text}`, onclick: () => attempt('light/scene', { id, on }) }, text);
    const on = button(true, 'On'), off = button(false, 'Off');
    updaters.push(() => { on.classList.toggle('lit', state.lightkey.scenes[id]?.last === true); on.disabled = off.disabled = state.status.lightkey === 'off'; });
    return el('div', { className: 'scene' }, el('span', {}, label), on, off);
  }));

  buildColors();
  const strips = (list, isMusic) => list.map(({ id, label }) => {
    const name = el('span', { className: 'strip-name' });
    const fader = makeFader({ label: label || id, send: (level) => post('strip/level', { id, level }), format: (v, max) => (v === null ? '' : simple ? `${Math.round(clamp(v / max) * 100)}%` : dbText(v)) });
    const mute = el('button', { className: 'mute', onclick: () => attempt('strip/on', { id, on: !state.strips[id].on }) });
    const fade = isMusic ? el('button', { className: 'fade', onclick: () => { fader.release(); attempt('strip/level', { id, level: 0, fadeMs: 4000 }); } }, 'Fade out') : null;
    const root = el('div', { className: 'strip' }, el('div', { className: 'strip-head' }, name, fader.value, fade, mute), fader.row);
    updaters.push(() => {
      const s = state.strips[id] ?? { level: null, on: null, max: 1, name: '' };
      const ready = state.status.x32 === 'ready' && s.level !== null;
      const title = label || s.name || 'Unnamed';
      name.textContent = title;
      fader.row.querySelector('[role=slider]').setAttribute('aria-label', title);
      fader.update(s.level, s.max || 1, ready);
      root.classList.toggle('muted', s.on === false);
      mute.className = `mute ${s.on === null ? '' : s.on ? 'on' : 'off'}`;
      mute.textContent = s.on === null ? '…' : s.on ? 'On' : 'Muted';
      mute.setAttribute('aria-label', `${title}: ${s.on ? 'on, tap to mute' : 'muted, tap to turn on'}`);
      mute.disabled = !ready || s.on === null;
      if (fade) fade.disabled = !ready;
    });
    return root;
  });
  $('mic-list').replaceChildren(...(mics.length ? strips(mics) : [none('No microphones yet. Add them in Settings.')]));
  $('music-list').replaceChildren(...(music.length ? strips(music, true) : simple ? [] : [none('No music channels yet. Add them in Settings.')]));
  $('speaker-list').replaceChildren(...(speakers.length ? strips(speakers) : [none('No speakers yet. Add them in Settings.')]));
  $('speakers').hidden = simple && !speakers.length;
  $('spotify-lists').replaceChildren(...playlists.map(({ id, label }) => el('button', { onclick: () => spotify('list', { id }) }, label)));
}

/* ---------- Colors ---------- */
let colorPick = 'all';
function buildColors() {
  const { colors } = state.layout;
  $('colors').hidden = !colors.length;
  if (!colors.some((c) => c.id === colorPick)) colorPick = 'all';
  const groups = colors.length > 1 ? [{ id: 'all', label: 'All' }, ...colors] : colors;
  const chosen = () => (colorPick === 'all' ? colors.map((c) => c.id) : [colorPick]);
  $('color-groups').hidden = colors.length < 2;
  $('color-groups').replaceChildren(...groups.map(({ id, label }) => {
    const b = el('button', { onclick: () => { colorPick = id; render(); } }, label);
    updaters.push(() => b.setAttribute('aria-pressed', colorPick === id));
    return b;
  }));
  const swatch = (color, label, rgb) => {
    const b = el('button', { className: rgb ? '' : 'normal', onclick: async () => { for (const id of chosen()) if (!(await attempt('light/color', { id, color }))) break; } }, label);
    if (rgb) {
      b.style.setProperty('--c', `rgb(${rgb.map((v) => Math.round(40 + v * 200)).join(' ')})`);
      b.style.setProperty('--ink', rgb[0] * 0.3 + rgb[1] * 0.6 + rgb[2] * 0.1 > 0.33 ? '#111' : '#fff');
    }
    updaters.push(() => {
      b.disabled = state.status.lightkey === 'off';
      b.classList.toggle('lit', !!rgb && chosen().every((id) => state.lightkey.colors[id]?.last === color));
    });
    return b;
  };
  $('palette').replaceChildren(...state.palette.map((c) => swatch(c.id, c.label, c.rgb)), swatch('normal', 'Normal (back to Lightkey)'));
}

/* ---------- Spotify ---------- */
let spotifyBusy = false;
async function spotify(what, body) {
  spotifyBusy = true; renderSpotify();
  await attempt(`spotify/${what}`, body);
  spotifyBusy = false; renderSpotify();
}
function renderSpotify() {
  const { status, title, artist, problem } = state.spotify;
  $('spotify').hidden = status === 'off';
  const text = spotifyBusy ? ['One moment…'] : problem ? [problem] : title ? [title, el('small', {}, `${artist}${status === 'playing' ? '' : ' (paused)'}`)] : ['Nothing playing'];
  $('song').replaceChildren(...text);
  $('play').textContent = status === 'playing' ? 'Pause' : 'Play';
  const stuck = status === 'unsupported' || status === 'missing';
  for (const b of $('spotify').querySelectorAll('button')) b.disabled = spotifyBusy || stuck || (!!b.dataset.spotify && status === 'closed');
}
for (const b of document.querySelectorAll('[data-spotify]')) b.addEventListener('click', () => spotify(b.dataset.spotify));
$('play').addEventListener('click', () => spotify(state.spotify.status === 'playing' ? 'pause' : 'play'));

/* ---------- Status ---------- */
let connected = true;
function render() {
  if (!state) return;
  const shut = !!state.locked;
  $('locked').hidden = !shut;
  $('main').hidden = $('tabs').hidden = shut;
  $('lock').hidden = shut || state.othersLocked;
  if (shut) {
    document.title = $('church').textContent = state.churchName;
    $('view').hidden = $('open-settings').hidden = true;
    $('notices').dataset.key = ''; $('notices').replaceChildren(...(connected ? [] : [el('p', {}, 'Lost contact with the AVL computer. Trying again…')]));
    if ($('settings').open) $('settings').close();
    me = null;
    return;
  }
  const simple = state.view === 'simple';
  if (document.body.dataset.view !== state.view || $('view').hidden) {
    document.body.dataset.view = state.view;
    $('view').hidden = false;
    $('view').textContent = simple ? 'More controls' : 'Simple view';
    $('open-settings').hidden = simple;
    if (simple && library.mode !== 'media') setMode('media');
  }
  const key = JSON.stringify([state.view, state.layout]);
  if (key !== builtFor) { builtFor = key; build(); }
  document.title = $('church').textContent = state.churchName;
  for (const u of updaters) u();
  renderSpotify();

  const notes = [];
  const note = (text, info, button) => notes.push(el('p', { className: info ? 'info' : '' }, text, button));
  if (!connected) note('Lost contact with the AVL computer. Trying again…');
  if (state.othersLocked) note('Locked for everyone else. Only this device can make changes.', true, el('button', { onclick: unlock }, 'Unlock for everyone'));
  if (state.demo) note('Practice mode. Nothing here touches the real equipment.', true);
  const { x32, lightkey, propresenter } = state.status;
  if (x32 === 'error') note('The sound mixer is not responding. Check that it is on.');
  if (lightkey === 'error') note('Lightkey is not responding. Check that it is open on the lighting computer.');
  if (propresenter === 'error') note('ProPresenter is not responding. Check that it is open on the screens computer.');
  const live = state.live;
  if (live.screensOn === false) note('The audience screens are turned off, so nothing will show.', false, el('button', { onclick: () => attempt('pp/screens', { on: true }) }, 'Turn screens on'));
  if (x32 === 'off' && lightkey === 'off' && propresenter === 'off') note(simple ? 'Welcome! Tap More controls and enter the Settings PIN to connect your equipment.' : 'Welcome! Open Settings to connect your equipment.', true);
  const html = notes.map((n) => n.outerHTML).join('');
  if ($('notices').dataset.key !== html) { $('notices').dataset.key = html; $('notices').replaceChildren(...notes); }

  const L = live.layers ?? {};
  const also = [['media', 'Media'], ['video_input', 'Live video'], ['announcements', 'Announcements'], ['props', 'Props'], ['messages', 'Message']].filter(([k]) => L[k]).map(([, t]) => t);
  const words = L.slide ? live.text || 'Slide (no words)' : '';
  $('live-now').textContent = propresenter === 'ready' ? words || also.join(' + ') || 'Nothing' : 'Not connected';
  $('live-next').textContent = L.slide && live.nextText ? `Next: ${live.nextText.replace(/\s+/g, ' ')}` : words && also.length ? `With: ${also.join(', ')}` : '';
  for (const b of document.querySelectorAll('.live-buttons button')) b.disabled = propresenter !== 'ready';
  if (propresenter === 'ready' && !library.loaded) loadPlaylists();
  if (propresenter !== 'ready') { library.loaded = false; if (!library.busy) showMessage(propresenter === 'off' ? 'ProPresenter is not set up yet. Add it in Settings.' : 'Waiting for ProPresenter…'); }
}

/* ---------- Media and slides ---------- */
const library = { mode: 'media', loaded: false, busy: false, playlist: '', items: [], song: null, run: 0 };
const showMessage = (t) => $('library').replaceChildren(el('p', { className: 'empty' }, t));
const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };

async function loading(work) {
  const run = ++library.run;
  library.busy = true;
  showMessage('Loading…');
  try { const paint = await work(); if (run === library.run) paint(); }
  catch (e) { if (run === library.run) showMessage(e.message); }
  if (run === library.run) library.busy = false;
}
function loadPlaylists() {
  library.loaded = true; library.song = null;
  return loading(async () => {
    const lists = await api('GET', library.mode === 'media' ? 'pp/media' : 'pp/playlists');
    const saved = remember(`playlist-${library.mode}`);
    return () => {
      $('playlist').replaceChildren(...lists.map((p) => el('option', { value: p.id }, p.folder ? `${p.folder} / ${p.name}` : p.name)));
      if (!lists.length) return showMessage('No playlists found in ProPresenter.');
      if (lists.some((p) => p.id === saved)) $('playlist').value = saved;
      loadItems();
    };
  });
}
function loadItems() {
  library.playlist = $('playlist').value; library.song = null;
  remember(`playlist-${library.mode}`, library.playlist);
  return loading(async () => {
    const q = `playlist=${encodeURIComponent(library.playlist)}`;
    const items = await api('GET', `${library.mode === 'media' ? 'pp/media' : 'pp/playlists'}?${q}`);
    return () => { library.items = items; paintItems(); };
  });
}
const unmark = () => { for (const t of document.querySelectorAll('.tile.sent')) t.classList.remove('sent'); };
function tile({ src, title, detail, go }) {
  const pic = el('div', { className: 'pic' });
  const img = el('img', { src, alt: '', loading: 'lazy', onerror: () => pic.replaceChildren('No preview') });
  pic.append(img);
  const b = el('button', { className: 'tile', onclick: async () => {
    if (!(await go())) return;
    unmark();
    b.classList.add('sent');
  } }, pic, el('span', { className: 'cap' }, title, detail ? el('small', {}, detail) : null));
  return b;
}
const time = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function paintItems() {
  const find = $('search').value.trim().toLowerCase();
  const match = library.items.filter((x) => !find || (x.type !== 'header' && x.name.toLowerCase().includes(find)));
  if (!match.length) return showMessage(find ? 'Nothing matches that search.' : 'This playlist is empty.');
  const { playlist } = library;
  if (library.mode === 'media') {
    return $('library').replaceChildren(el('div', { className: 'grid' }, ...match.map((x) => tile({
      src: `/api/pp/thumb/media?id=${encodeURIComponent(x.id)}`, title: x.name,
      detail: x.type === 'image' ? 'Picture' : `${x.type === 'audio' ? 'Audio' : 'Video'}${x.duration ? ` ${time(x.duration)}` : ''}`,
      go: () => attempt('pp/media', { playlist, item: x.id }),
    }))));
  }
  $('library').replaceChildren(el('div', { className: 'list' }, ...match.map((x) => (x.type === 'header' ? el('h3', {}, x.name)
    : el('button', { onclick: () => (x.type === 'presentation' ? openSong(x) : attempt('pp/item', { playlist, index: x.index })) }, x.type === 'presentation' ? x.name : `${x.name} (show now)`)))));
}
function openSong(song) {
  const { playlist } = library;
  library.song = song;
  loading(async () => {
    const q = `playlist=${encodeURIComponent(playlist)}&index=${song.index}`;
    const { count } = await api('GET', `pp/slides?${q}`);
    return () => $('library').replaceChildren(
      el('div', { className: 'crumb' }, el('button', { onclick: () => { library.song = null; paintItems(); } }, 'All items'), el('strong', {}, song.name)),
      count ? el('div', { className: 'grid' }, ...Array.from({ length: count }, (_, cue) => tile({
        src: `/api/pp/thumb/slide?${q}&cue=${cue}`, title: `Slide ${cue + 1}`, go: () => attempt('pp/slide', { playlist, index: song.index, cue }),
      }))) : el('p', { className: 'empty' }, 'No slides found.'));
  });
}
$('playlist').addEventListener('change', loadItems);
$('search').addEventListener('input', () => { if (!library.busy && library.items.length) { library.song = null; paintItems(); } });
$('reload').addEventListener('click', loadPlaylists);
function setMode(mode) {
  library.mode = mode; library.items = []; $('search').value = '';
  for (const o of document.querySelectorAll('[data-mode]')) o.setAttribute('aria-pressed', o.dataset.mode === mode);
  if (state?.status.propresenter === 'ready') loadPlaylists();
}
for (const b of document.querySelectorAll('[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
for (const b of document.querySelectorAll('[data-post]')) b.addEventListener('click', async () => { if (await attempt(b.dataset.post)) unmark(); });
$('clear').addEventListener('click', async () => { if (await attempt('pp/clear', { layer: 'all' })) unmark(); });

/* ---------- Tabs, PIN, startup ---------- */
function go(tab) {
  document.body.dataset.tab = tab; remember('tab', tab);
  for (const b of document.querySelectorAll('[data-go]')) b.setAttribute('aria-pressed', b.dataset.go === tab);
}
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => { go(b.dataset.go); scrollTo(0, 0); });
go(['lights', 'sound', 'screens'].includes(remember('tab')) ? remember('tab') : 'lights');

let pinDone = null;
function askPin(title, required) {
  if ($('pin').open) return Promise.resolve(null);
  $('pin-title').textContent = title; $('pin-input').value = ''; $('pin-error').textContent = ''; $('pin-cancel').hidden = required;
  $('pin').showModal();
  return new Promise((r) => { pinDone = r; });
}
const closePin = (r) => { $('pin').close(); pinDone?.(r); pinDone = null; };
$('pin').addEventListener('cancel', (e) => { e.preventDefault(); if (!$('pin-cancel').hidden) closePin(null); });
$('pin-cancel').addEventListener('click', () => closePin(null));
$('pin').querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { closePin((await post('login', { pin: $('pin-input').value })).role); } catch (err) { $('pin-error').textContent = err.message; $('pin-input').select(); }
});
$('open-settings').addEventListener('click', async () => {
  if (me !== 'admin') { const r = await askPin('Settings PIN', false); if (r !== 'admin') { if (r) { toast('That is not the Settings PIN'); begin(); } return; } me = r; listen(); }
  openSettings($('settings')).catch((e) => { if (e.status === 401 || e.status === 403) me = null; toast(e.message); });
});

async function needAdmin(title) {
  if (me === 'admin') return true;
  me = await askPin(title, false) ?? me;
  if (me && me !== 'admin') toast('That is not the Settings PIN');
  return me === 'admin';
}
async function unlock() { if (await needAdmin('Settings PIN to unlock') && await attempt('unlock')) begin(); }
$('unlock').addEventListener('click', unlock);
$('unlock-here').addEventListener('click', async () => { if (await needAdmin('Settings PIN')) begin(); });
$('lock').addEventListener('click', async () => {
  if (await needAdmin('Settings PIN to lock') && await attempt('lock')) begin();
  else if (me) begin();
});
$('view').addEventListener('click', async () => {
  if (state.view === 'full') { if (await attempt('simple')) begin(); return; }
  const r = await askPin('PIN for more controls', false);
  if (r === 'user') toast('That PIN only opens the simple view');
  if (r) begin();
});

let events;
function listen() {
  events?.close();
  events = new EventSource('/api/events');
  events.onmessage = (e) => { connected = true; state = JSON.parse(e.data); render(); };
  events.onerror = () => {
    connected = false; render();
    // The browser stops retrying after a refusal, such as a changed PIN.
    if (events.readyState === EventSource.CLOSED) setTimeout(begin, 2000);
  };
}
async function begin() {
  try {
    me = (await api('GET', 'me')).role;
    if (me === 'locked') return listen();
    if (!me) me = await askPin('Enter the PIN', true);
    if (me) listen();
  } catch { setTimeout(begin, 2000); }
}
begin();
