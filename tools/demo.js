// Runs the app against pretend equipment, so people can practise safely.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.js';
import { fakeLightkey, fakeProPresenter, fakeSpotify, fakeX32 } from './simulators.js';

const [x, l, p] = await Promise.all([
  fakeX32({ names: { '/ch/01': 'Pastor', '/ch/02': 'Host', '/ch/03': 'Vocal 1', '/ch/04': 'Vocal 2', '/auxin/05': 'Playback', '/dca/1': 'Band', '/main/st': 'Main Speakers', '/main/m': 'Subs' } }),
  fakeLightkey(), fakeProPresenter(),
]);
const at = (d) => ({ host: '127.0.0.1', port: d.port });
const file = join(mkdtempSync(join(tmpdir(), 'avl-demo-')), 'config.json');
writeFileSync(file, JSON.stringify({
  churchName: 'Grace Chapel', adminPin: '1234', fullPin: '5678', accessPin: '', secret: 'demo-only',
  x32: at(x), lightkey: at(l), propresenter: at(p),
  lights: [{ id: 'house', label: 'House lights', address: '/live/House/cue/House_Lights/activate' }, { id: 'stage', label: 'Stage lights', address: '/live/Stage/cue/Stage_Wash/activate' }],
  scenes: ['Walk-in', 'Worship', 'Sermon'].map((label, n) => ({ id: `s${n}`, label, address: `/live/Looks/cue/${label}/activate` })),
  colors: [{ id: 'wash', label: 'Stage wash', fixtures: 'Wash 1, Wash 2' }, { id: 'wall', label: 'Back wall', fixtures: 'Wall *' }],
  mics: [1, 2, 3, 4].map((n) => ({ id: `m${n}`, label: '', target: `ch:${n}`, maxDb: 0 })),
  music: [{ id: 'play', label: 'Background music', target: 'auxin:5', maxDb: 0 }, { id: 'band', label: '', target: 'dca:1', maxDb: 0, simple: false }],
  speakers: [{ id: 'mains', label: 'Main speakers', target: 'main:1', maxDb: 0 }, { id: 'subs', label: 'Subs', target: 'mono:1', maxDb: 0 }],
  spotify: { enabled: true, playlists: ['Before service', 'After service'].map((label, n) => ({ id: `p${n}`, label, link: `spotify:playlist:${String(n).repeat(22)}` })) },
}));
start({ configFile: file, demo: true, runSpotify: fakeSpotify().run });
