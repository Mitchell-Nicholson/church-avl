import { api, el, toast } from './app.js';

const LOUDEST = [[-20, 'Quiet'], [-10, 'Medium'], [-5, 'Loud'], [0, 'Normal max (0 dB)'], [5, '+5 dB'], [10, 'No limit (+10 dB)']];
const KINDS = [['ch', 'Channel', 32], ['auxin', 'Aux in', 8], ['fxrtn', 'FX return', 8], ['bus', 'Bus', 16], ['mtx', 'Matrix', 6], ['dca', 'DCA', 8], ['main', 'Main LR', 1], ['mono', 'Main M/C', 1]];
const TARGETS = KINDS.flatMap(([k, label, max]) => Array.from({ length: max }, (_, n) => ({ target: `${k}:${n + 1}`, label: max === 1 ? label : `${label} ${n + 1}`, name: '' })));

export async function openSettings(dialog) {
  const config = await api('GET', 'config');
  let targets = TARGETS;
  const input = (value, extra = {}) => el('input', { value, ...extra });
  const field = (label, node, cls = '') => el('label', { className: cls }, label, node);

  const church = input(config.churchName, { maxLength: 60 });
  const devices = {};
  const device = (key, title, help) => {
    const host = input(config[key].host, { placeholder: '192.168.1.50', autocapitalize: 'off', spellcheck: false });
    const port = input(config[key].port, { inputMode: 'numeric' });
    devices[key] = () => ({ host: host.value.trim(), port: Number(port.value) });
    return [el('legend', {}, title), el('p', {}, help), el('div', { className: 'fields' }, field('IP address', host), field('Port', port))];
  };

  function group(items, { add, blank, row }) {
    const rows = [];
    const holder = el('div');
    const append = (item) => {
      const r = row(item);
      const simple = el('input', { type: 'checkbox', checked: item.simple });
      const entry = { read: () => ({ id: item.id, simple: simple.checked, ...r.read() }), relabel: r.relabel };
      const box = el('div', { className: `item ${r.cls ?? ''}` }, ...r.nodes, field('Simple page', simple, 'check'), el('button', { type: 'button', className: 'quiet', onclick: () => { rows.splice(rows.indexOf(entry), 1); box.remove(); } }, 'Remove'));
      rows.push(entry); holder.append(box);
    };
    items.forEach(append);
    return { node: el('div', {}, holder, el('button', { type: 'button', onclick: () => append(blank()) }, add)), read: () => rows.map((r) => r.read()), relabel: () => rows.forEach((r) => r.relabel?.()) };
  }
  const lightRow = (x) => {
    const label = input(x.label, { maxLength: 40 }), address = input(x.address, { placeholder: '/live/Page/cue/Name/activate', autocapitalize: 'off', spellcheck: false });
    return { cls: 'light', nodes: [field('Name', label), field('Lightkey OSC address', address)], read: () => ({ label: label.value, address: address.value }) };
  };
  const stripRow = (x) => {
    const label = input(x.label, { maxLength: 40, placeholder: 'Use mixer name' });
    const target = el('select'), max = el('select', {}, ...LOUDEST.map(([v, t]) => el('option', { value: v }, t)));
    if (!LOUDEST.some(([v]) => v === x.maxDb)) max.append(el('option', { value: x.maxDb }, `${x.maxDb} dB`));
    max.value = x.maxDb;
    const relabel = () => { const v = target.value || x.target; target.replaceChildren(...targets.map((t) => el('option', { value: t.target }, t.name ? `${t.label}: ${t.name}` : t.label))); target.value = v; };
    relabel();
    return { nodes: [field('Name', label), field('Mixer channel', target), field('Loudest allowed', max)], read: () => ({ label: label.value, target: target.value, maxDb: Number(max.value) }), relabel };
  };
  const lights = group(config.lights, { add: 'Add light slider', blank: () => ({ label: '', address: '', simple: true }), row: lightRow });
  const scenes = group(config.scenes, { add: 'Add light scene', blank: () => ({ label: '', address: '', simple: true }), row: lightRow });
  const colors = group(config.colors, { add: 'Add color group', blank: () => ({ label: '', fixtures: '', simple: false }), row: (x) => {
    const label = input(x.label, { maxLength: 40 }), fixtures = input(x.fixtures, { placeholder: 'Par 1, Par 2', autocapitalize: 'off', spellcheck: false });
    return { cls: 'light', nodes: [field('Name', label), field('Fixture names in Lightkey', fixtures)], read: () => ({ label: label.value, fixtures: fixtures.value }) };
  } });
  const mics = group(config.mics, { add: 'Add microphone', blank: () => ({ label: '', target: 'ch:1', maxDb: 0, simple: true }), row: stripRow });
  const music = group(config.music, { add: 'Add music channel', blank: () => ({ label: '', target: 'auxin:5', maxDb: 0, simple: true }), row: stripRow });
  const speakers = group(config.speakers, { add: 'Add speakers', blank: () => ({ label: '', target: 'main:1', maxDb: 0, simple: false }), row: stripRow });
  const playlists = group(config.spotify.playlists, { add: 'Add playlist', blank: () => ({ label: '', link: '', simple: true }), row: (x) => {
    const label = input(x.label, { maxLength: 40 }), link = input(x.link, { placeholder: 'https://open.spotify.com/playlist/…', autocapitalize: 'off', spellcheck: false });
    return { cls: 'light', nodes: [field('Name', label), field('Spotify link', link)], read: () => ({ label: label.value, link: link.value }) };
  } });
  const useSpotify = el('input', { type: 'checkbox', checked: config.spotify.enabled });
  const where = el('select', {}, el('option', { value: 'here' }, 'This Mac (the one running this app)'), el('option', { value: 'other' }, 'Another Mac'));
  where.value = config.spotify.host ? 'other' : 'here';
  const otherHost = input(config.spotify.host, { placeholder: '192.168.1.60', autocapitalize: 'off', spellcheck: false });
  const otherCode = input(config.spotify.code, { inputMode: 'numeric', maxLength: 6 });
  const other = el('div', {}, el('p', {}, 'On that Mac, open "Start Spotify Helper (Mac)" from the same app folder. Its window shows both of these.'), el('div', { className: 'fields' }, field('IP address', otherHost), field('Helper code', otherCode)));
  const showOther = () => { other.hidden = where.value === 'here'; };
  where.addEventListener('change', showOther); showOther();
  const scan = async (quiet) => {
    try { targets = await api('GET', 'x32/scan'); mics.relabel(); music.relabel(); speakers.relabel(); if (!quiet) toast('Channel names loaded'); }
    catch (e) { if (!quiet) toast(`${e.message}. Save the mixer's address first.`); }
  };

  const adminPin = input('', { type: 'password', inputMode: 'numeric', autocomplete: 'new-password', placeholder: 'Leave blank to keep' });
  const fullPin = input('', { type: 'password', inputMode: 'numeric', autocomplete: 'new-password', placeholder: 'Leave blank to keep' });
  const needPin = el('input', { type: 'checkbox', checked: config.hasAccessPin });
  const accessPin = input('', { type: 'password', inputMode: 'numeric', autocomplete: 'new-password', placeholder: config.hasAccessPin ? 'Leave blank to keep' : '4 to 12 digits' });
  const accessField = field('Simple page PIN', accessPin, 'wide');
  const sync = () => { accessField.hidden = !needPin.checked; }; needPin.addEventListener('change', sync); sync();
  const error = el('p', { className: 'error', role: 'alert' });
  const save = el('button', { className: 'primary' }, 'Save');

  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault(); error.textContent = '';
    const body = { churchName: church.value, lights: lights.read(), scenes: scenes.read(), colors: colors.read(), mics: mics.read(), music: music.read(), speakers: speakers.read(), spotify: { enabled: useSpotify.checked, host: where.value === 'other' ? otherHost.value.trim() : '', port: config.spotify.port, code: otherCode.value.trim(), playlists: playlists.read() } };
    for (const [k, read] of Object.entries(devices)) body[k] = read();
    if (adminPin.value) body.adminPin = adminPin.value;
    if (fullPin.value) body.fullPin = fullPin.value;
    if (!needPin.checked) { if (config.hasAccessPin) body.accessPin = ''; }
    else if (accessPin.value) body.accessPin = accessPin.value;
    else if (!config.hasAccessPin) { error.textContent = 'Enter a simple page PIN, or turn that option off.'; return; }
    if (useSpotify.checked && where.value === 'other' && !otherHost.value.trim()) { error.textContent = 'Enter the IP address of the Mac that plays Spotify.'; return; }
    save.disabled = true;
    try { await api('PUT', 'config', body); dialog.close(); toast('Settings saved'); } catch (err) { error.textContent = err.message; }
    save.disabled = false;
  } },
    field('Church name', church, 'wide'),
    el('fieldset', {}, ...device('x32', 'Sound mixer (X32)', 'On the mixer: Setup > Network shows its IP address. The port is always 10023.'), el('button', { type: 'button', onclick: () => scan(false) }, 'Load channel names')),
    el('fieldset', {}, ...device('lightkey', 'Lightkey', 'In Lightkey: Settings > External Control, turn on OSC. Use the IP address of that Mac, or 127.0.0.1 if this app runs on it.')),
    el('fieldset', {}, ...device('propresenter', 'ProPresenter', 'In ProPresenter: Settings > Network, turn on Enable Network. Copy the IP address and port shown there.')),
    el('fieldset', {}, el('legend', {}, 'Light sliders'), el('p', {}, 'In Lightkey, set the cue to be a fader. Control-click it, choose External Control > Copy OSC Address, and paste it here.'), lights.node),
    el('fieldset', {}, el('legend', {}, 'Light scenes'), el('p', {}, 'Cues to turn on and off. Paste each address the same way.'), scenes.node),
    el('fieldset', {}, el('legend', {}, 'Light colors'), el('p', {}, 'Name a group, then list its color-changing fixtures exactly as Lightkey names them, separated by commas. Use * to match many, like Par*.'), colors.node),
    el('fieldset', {}, el('legend', {}, 'Microphones'), mics.node),
    el('fieldset', {}, el('legend', {}, 'Music'), music.node),
    el('fieldset', {}, el('legend', {}, 'Speakers'), el('p', {}, 'Main speakers are usually Main LR. Subs may be Main M/C, a matrix or a bus, depending on how your mixer is wired.'), speakers.node),
    el('fieldset', {}, el('legend', {}, 'Spotify'), el('p', {}, 'Controls the Spotify app on a Mac. The first time, that Mac will ask to let Terminal control Spotify: choose Allow. In Spotify, use Share > Copy link to playlist to add buttons.'), el('label', {}, useSpotify, ' Use Spotify'), field('Spotify plays on', where, 'wide'), other, playlists.node),
    el('fieldset', {}, el('legend', {}, 'PINs'), el('p', {}, 'Items with "Simple page" ticked are what anyone can use. Everything else needs the full controls PIN.'), field('New full controls PIN', fullPin, 'wide'), field('New settings PIN', adminPin, 'wide'), el('label', {}, needPin, ' Ask for a PIN on the simple page too'), accessField),
    el('div', { className: 'sticky' }, error, el('div', { className: 'row' }, el('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), save)));
  dialog.replaceChildren(el('h2', {}, 'Settings'), form);
  dialog.showModal(); dialog.scrollTop = 0;
  if (config.x32.host) scan(true);
}
