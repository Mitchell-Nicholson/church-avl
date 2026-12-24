// Runs Broadcast against pretend equipment: npm run demo:broadcast
import { mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureParts } from '../broadcast/parts.js';
import { startBroadcast } from '../broadcast/server.js';
import { ConfigStore } from '../lib/config.js';
import { fakeAtem, fakeCamera } from './broadcast-simulators.js';
import { fakeProPresenter, fakeX32 } from './simulators.js';

const names = { '/ch/01': 'Pastor', '/ch/02': 'Host', '/ch/03': 'Vocal 1', '/ch/04': 'Vocal 2', '/ch/09': 'Keys', '/auxin/05': 'Playback', '/bus/13': 'Livestream' };
const [atem, x32, pp, ...cams] = await Promise.all([fakeAtem(), fakeX32({ names, bus: 13 }), fakeProPresenter(), fakeCamera(), fakeCamera({ protocol: 'udp' }), fakeCamera({ protocol: 'sony' })]);
const dir = mkdtempSync(join(tmpdir(), 'avlb-demo-')), at = (d) => ({ host: '127.0.0.1', port: d.port });
const mainFile = join(dir, 'config.json');
writeFileSync(mainFile, JSON.stringify({ adminPin: '1234', fullPin: '5678', accessPin: '' }));
new ConfigStore(mainFile);
writeFileSync(join(dir, 'broadcast.json'), JSON.stringify({
  atem: at(atem), x32: at(x32), propresenter: at(pp), bus: 13, maxDb: 0, channels: ['ch:1', 'ch:2', 'ch:3', 'ch:4', 'ch:9', 'auxin:5'], output: { kind: 'off' },
  cameras: cams.map((c, n) => ({ id: `cam${n + 1}`, name: `Camera ${n + 1}`, ...at(c), protocol: c.protocol, input: n + 1, video: '', presets: n ? {} : { 1: 'Pulpit', 2: 'Wide stage', 3: 'Band' } })),
}));
const test = (id) => ({ kind: 'test', graph: id === 'output' ? 'testsrc2=size=1280x720:rate=30' : `gradients=size=1280x720:rate=30:seed=${id.at(-1)}:speed=0.01` });
startBroadcast({ configFile: join(dir, 'broadcast.json'), mainFile, demo: true, testVideo: test, getParts: (say) => ensureParts(join(homedir(), '.church-avl', 'parts'), say) });
