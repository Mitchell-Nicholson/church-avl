import { api, el, toast } from './ui.js';

const CONNECT = [['tcp', 'VISCA over TCP (port 5678)', 5678], ['udp', 'VISCA over UDP (port 1259)', 1259], ['sony', 'Sony VISCA over IP (port 52381)', 52381]];
const INPUTS = [['ch', 'Channel', 32], ['auxin', 'Aux in', 8], ['fxrtn', 'FX return', 8]].flatMap(([k, t, n]) => Array.from({ length: n }, (_, i) => ({ target: `${k}:${i + 1}`, label: `${t} ${i + 1}` })));

export async function openSetup(dialog, state) {
  const config = await api('GET', 'config');
  const input = (value, extra = {}) => el('input', { value, ...extra });
  const field = (label, node, cls = '') => el('label', { className: cls }, label, node);
  const options = (list, value) => { const s = el('select', {}, ...list.map(([v, t]) => el('option', { value: v }, t))); s.value = value; return s; };
  const ip = (value) => input(value, { placeholder: '192.168.1.50', autocapitalize: 'off', spellcheck: false });
  const say = (text) => el('p', {}, text);
  const box = (title, ...kids) => el('fieldset', {}, el('legend', {}, title), ...kids);

  const atem = ip(config.atem.host), x32 = ip(config.x32.host), pp = ip(config.propresenter.host), ppPort = input(config.propresenter.port, { inputMode: 'numeric' });

  /* Livestream picture */
  const kind = options([['off', 'Not set up'], ['device', 'A video device or screen on this Mac'], ['url', 'A network video address']], config.output.kind);
  const device = options([[config.output.name ?? '', config.output.name || 'Loading…']], config.output.name ?? '');
  const url = input(config.output.url ?? '', { placeholder: 'rtsp://192.168.1.70/stream', autocapitalize: 'off', spellcheck: false });
  const deviceField = field('Device', device, 'wide'), urlField = field('Address', url, 'wide');
  const showKind = () => { deviceField.hidden = kind.value !== 'device'; urlField.hidden = kind.value !== 'url'; };
  kind.addEventListener('change', showKind); showKind();
  api('GET', 'devices').then((names) => {
    const all = [...new Set([config.output.name, ...names].filter(Boolean))];
    device.replaceChildren(...(all.length ? all : ['']).map((n) => el('option', { value: n }, n || 'None found')));
    if (config.output.name) device.value = config.output.name;
  }, (e) => { if (!config.output.name) device.replaceChildren(el('option', { value: '' }, e.message)); });

  /* Cameras */
  const atemInputs = [['0', 'Not connected to the ATEM'], ...(state.switcher?.inputs.filter((i) => !i.extra).map((i) => [String(i.id), `${i.id}: ${i.name}`]) ?? Array.from({ length: 8 }, (_, i) => [String(i + 1), `Input ${i + 1}`]))];
  const cams = [], holder = el('div');
  const addCamera = (c) => {
    const name = input(c.name, { maxLength: 40 }), host = ip(c.host), protocol = options(CONNECT, c.protocol);
    const port = input(c.port, { inputMode: 'numeric' });
    protocol.addEventListener('change', () => { port.value = CONNECT.find(([v]) => v === protocol.value)[2]; });
    if (!atemInputs.some(([v]) => v === String(c.input))) atemInputs.push([String(c.input), `Input ${c.input}`]);
    const inputNo = options(atemInputs, String(c.input)), address = input(c.video, { placeholder: 'rtsp://192.168.1.60:554/2', autocapitalize: 'off', spellcheck: false });
    const flipPan = el('input', { type: 'checkbox', checked: c.flipPan }), flipTilt = el('input', { type: 'checkbox', checked: c.flipTilt });
    const entry = () => ({ id: c.id, presets: c.presets, name: name.value, host: host.value.trim(), protocol: protocol.value, port: Number(port.value), input: Number(inputNo.value), video: address.value.trim(), flipPan: flipPan.checked, flipTilt: flipTilt.checked });
    const node = el('div', { className: 'cam' },
      el('div', { className: 'pair' }, field('Name', name), field('ATEM input', inputNo)),
      el('div', { className: 'pair' }, field('IP address', host), field('Connection', protocol), field('Port', port)),
      el('div', { className: 'pair' }, field('Video address (for the picture and following)', address)),
      el('div', { className: 'flip' }, el('label', {}, flipPan, 'Reverse left/right'), el('label', {}, flipTilt, 'Reverse up/down'),
        el('button', { type: 'button', className: 'quiet', onclick: () => { cams.splice(cams.indexOf(entry), 1); node.remove(); } }, 'Remove')));
    cams.push(entry); holder.append(node);
  };
  config.cameras.forEach(addCamera);

  /* Online mix */
  const bus = options([['0', 'Choose a bus'], ...Array.from({ length: 16 }, (_, i) => [String(i + 1), `Bus ${i + 1}`])], String(config.bus));
  const loudest = options([[-10, '-10 dB'], [-5, '-5 dB'], [0, 'Normal max (0 dB)'], [5, '+5 dB'], [10, 'No limit (+10 dB)'], ...([-10, -5, 0, 5, 10].includes(config.maxDb) ? [] : [[config.maxDb, `${config.maxDb} dB`]])], String(config.maxDb));
  const boxes = INPUTS.map((t) => { const tick = el('input', { type: 'checkbox', checked: config.channels.includes(t.target) }), label = el('span', {}, t.label); return { ...t, tick, node: el('label', {}, tick, label), show: (n) => { label.textContent = n ? `${t.label}: ${n}` : t.label; } }; });
  const scan = async (quiet) => {
    try {
      const names = Object.fromEntries((await api('GET', 'x32/scan')).map((n) => [n.target, n.name]));
      for (const b of boxes) b.show(names[b.target]);
      for (const o of bus.options) if (+o.value) o.textContent = `Bus ${o.value}${names[`bus:${o.value}`] ? `: ${names[`bus:${o.value}`]}` : ''}`;
      if (!quiet) toast('Names loaded');
    } catch (e) { if (!quiet) toast(`${e.message}. Save the mixer's address first.`); }
  };

  const error = el('p', { className: 'error', role: 'alert' }), save = el('button', { className: 'primary' }, 'Save');
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault(); error.textContent = ''; save.disabled = true;
    try {
      await api('PUT', 'config', {
        atem: { ...config.atem, host: atem.value.trim() }, x32: { ...config.x32, host: x32.value.trim() }, propresenter: { host: pp.value.trim(), port: Number(ppPort.value) },
        bus: Number(bus.value), maxDb: Number(loudest.value), channels: boxes.filter((b) => b.tick.checked).map((b) => b.target),
        cameras: cams.map((c) => c()), output: { kind: kind.value, name: device.value, url: url.value.trim() },
      });
      dialog.close(); toast('Settings saved');
    } catch (err) { error.textContent = err.message; }
    save.disabled = false;
  } },
    box('ATEM', say('ATEM Setup (or ATEM Software Control) shows its IP address. It must be plugged into the network, not only USB.'), field('IP address', atem, 'wide')),
    box('Livestream picture', say('This should be the ProPresenter screen that feeds your encoder.'), field('Where it comes from', kind, 'wide'), deviceField, urlField),
    box('Cameras', say('The video address is usually rtsp://, the camera’s IP address, then :554/1 or :554/2. Use /2 if it works: it is smaller and quicker. If the camera needs a login, write rtsp://name:password@address.'), holder,
      el('button', { type: 'button', onclick: () => addCamera({ name: `Camera ${cams.length + 1}`, host: '', protocol: 'tcp', port: 5678, input: Math.min(8, cams.length + 1), video: '', flipPan: false, flipTilt: false, presets: {} }) }, 'Add camera')),
    box('Online mix', say('Broadcast can only change this one bus. The room mix, the main speakers and every other bus stay out of reach.'), field('X32 IP address', x32, 'wide'), el('div', { className: 'fields' }, field('Bus for the online mix', bus), field('Loudest', loudest)),
      el('button', { type: 'button', onclick: () => scan(false) }, 'Load channel names'), say('Tick the channels to show:'), el('div', { className: 'checks' }, ...boxes.map((b) => b.node))),
    box('ProPresenter', say('In ProPresenter: Settings > Network shows the IP address and port.'), el('div', { className: 'fields' }, field('IP address', pp), field('Port', ppPort))),
    el('div', { className: 'sticky' }, error, el('div', { className: 'row' }, el('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), save)));
  dialog.replaceChildren(el('h2', {}, 'Broadcast settings'), form);
  dialog.showModal(); dialog.scrollTop = 0;
  if (config.x32.host) scan(true);
}
