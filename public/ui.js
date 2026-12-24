// Helpers shared by the AVL page and the Broadcast page.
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
export const post = (path, body = {}) => api('POST', path, body);
export const attempt = (path, body) => post(path, body).then(() => true, (e) => { toast(e.message); return false; });

/* ---------- Faders ---------- */
export const clamp = (v) => Math.max(0, Math.min(1, v));
export function dbText(v) {
  if (v <= 0) return 'Off';
  const db = v >= 0.5 ? v * 40 - 30 : v >= 0.25 ? v * 80 - 50 : v >= 0.0625 ? v * 160 - 70 : v * 480 - 90;
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/**
 * A slider that only moves by dragging: tapping the track does nothing, so a
 * stray touch can't make a mic jump to full volume.
 */
export function makeFader({ label, send, format }) {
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
