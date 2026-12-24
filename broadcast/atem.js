import { createRequire } from 'node:module';

const { Atem, listVisibleInputs } = createRequire(import.meta.url)('./vendor/atem.cjs');
const httpError = (message, status) => Object.assign(new Error(message), { status });
// Internal source types worth offering besides real inputs: black, bars, color, media, SuperSource.
const EXTRAS = new Set([1, 2, 3, 4, 6]);

export class Switcher {
  constructor({ host, port, onChange = () => {} }) {
    this.onChange = onChange;
    this.online = false;
    if (!host) return;
    this.atem = new Atem({ address: host, port, disableExitHandlers: true, maxReconnectDelay: 5000 });
    this.atem.on('connected', () => { this.online = true; onChange(); });
    this.atem.on('disconnected', () => { this.online = false; onChange(); });
    this.atem.on('stateChanged', () => { if (this.online) onChange(); });
    this.atem.on('error', () => {}); // reconnects by itself
    this.atem.connect(host, port).catch(() => {});
  }

  get me() { return this.online ? this.atem.state?.video?.mixEffects?.[0] : undefined; }

  /** Sources people can actually see right now, including both halves of a transition or SuperSource. */
  live() { return this.me ? listVisibleInputs('program', this.atem.state) : []; }

  inputs() {
    return Object.values(this.atem.state?.inputs ?? {})
      .filter((i) => i && (i.internalPortType === 0 || EXTRAS.has(i.internalPortType)) && (i.meAvailability & 1))
      .map((i) => ({ id: i.inputId, name: i.longName || i.shortName, extra: i.internalPortType !== 0 }))
      .sort((a, b) => a.extra - b.extra || a.id - b.id);
  }

  state() {
    const me = this.me;
    if (!me) return null;
    const s = this.atem.state;
    return {
      inputs: this.inputs(),
      program: me.programInput,
      preview: me.previewInput,
      live: this.live(),
      moving: !!me.transitionPosition?.inTransition,
      black: !!(me.fadeToBlack?.isFullyBlack || me.fadeToBlack?.inTransition),
      overlay: s.video.downstreamKeyers?.[0] ? !!s.video.downstreamKeyers[0].onAir : null,
      recording: s.recording?.status ? s.recording.status.state === 1 : null,
      macros: (s.macro?.macroProperties ?? []).map((m, id) => ({ id, name: m?.name, used: m?.isUsed })).filter((m) => m.used).map(({ id, name }) => ({ id, name: name || `Macro ${id + 1}` })),
    };
  }

  async run(name, ...args) {
    if (!this.me) throw httpError('The ATEM is not connected', 503);
    let timer;
    try {
      await Promise.race([this.atem[name](...args), new Promise((_, no) => { timer = setTimeout(no, 3000, new Error('timeout')); })]);
    } catch { throw httpError('The ATEM did not respond', 503); } finally { clearTimeout(timer); }
  }

  source(id) {
    if (!this.me) throw httpError('The ATEM is not connected', 503);
    if (!this.inputs().some((i) => i.id === id)) throw httpError('Unknown input', 404);
    return id;
  }
  preview(id) { return this.run('changePreviewInput', this.source(id)); }
  program(id) { return this.run('changeProgramInput', this.source(id)); }
  cut() { return this.run('cut'); }
  auto() { return this.run('autoTransition'); }
  black() { return this.run('fadeToBlack'); }
  overlay(on) { return this.run('setDownstreamKeyOnAir', on, 0); }
  record(on) { return this.run(on ? 'startRecording' : 'stopRecording'); }
  macro(id) {
    if (!this.state()?.macros.some((m) => m.id === id)) throw httpError('Unknown macro', 404);
    return this.run('macroRun', id);
  }

  close() { this.online = false; this.atem?.removeAllListeners(); this.atem?.on('error', () => {}); this.atem?.destroy().catch(() => {}); }
}
