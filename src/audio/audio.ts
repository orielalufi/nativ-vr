// Web Audio: a cabin bus (engine as heard inside, chimes, music) and a street
// bus (traffic, rain, wind, tyres) whose low-pass opens with the driver's
// window. Engine = synthesized firing harmonics + intake noise driven by RPM
// and load. Spatial one-shots (horns, crashes) use HRTF panners; the listener
// follows the head.
import * as THREE from 'three';
import { loadAudio, Progress } from '../core/assets';

const SFX = ['belt', 'click', 'crash', 'door', 'ev_ready', 'gear', 'horn', 'indicator', 'nav_chime', 'rain_loop', 'sensor_beep', 'start_ice', 'tyre', 'window', 'wiper'];

export class AudioEngine {
  ctx: AudioContext;
  master: GainNode;
  cabin: GainNode;
  street: GainNode;
  streetLP: BiquadFilterNode;
  music: GainNode;
  buffers = new Map<string, AudioBuffer>();
  private eng: { oscs: OscillatorNode[]; gains: GainNode[]; lp: BiquadFilterNode; out: GainNode; noise: AudioBufferSourceNode; noiseG: GainNode } | null = null;
  private wind!: { g: GainNode; f: BiquadFilterNode };
  private tyre!: { g: GainNode; f: BiquadFilterNode };
  private rain: { src: AudioBufferSourceNode; g: GainNode } | null = null;
  private city!: GainNode;
  private hornSrc: AudioBufferSourceNode | null = null;
  private tick: AudioBufferSourceNode | null = null;
  private lastBlink = false;
  private noiseBuf: AudioBuffer;
  muted = false;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    const c = this.ctx;
    this.master = c.createGain(); this.master.connect(c.destination);
    this.cabin = c.createGain(); this.cabin.connect(this.master);
    this.streetLP = c.createBiquadFilter(); this.streetLP.type = 'lowpass'; this.streetLP.frequency.value = 900;
    this.street = c.createGain(); this.street.connect(this.streetLP); this.streetLP.connect(this.master);
    this.music = c.createGain(); this.music.connect(this.cabin);
    this.noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0); let last = 0;
    for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
  }

  async load(p: Progress) {
    await Promise.all(SFX.map(async (n) => { try { this.buffers.set(n, await loadAudio(this.ctx, `audio/sfx/${n}.ogg`, p)); } catch { /* reported by loader */ } }));
  }
  resume() { if (this.ctx.state !== 'running') void this.ctx.resume(); }

  private noise(): AudioBufferSourceNode { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true; return s; }

  /** Start continuous layers (engine, wind, tyres, city ambience). */
  start() {
    const c = this.ctx;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 0.7;
    const out = c.createGain(); out.gain.value = 0; lp.connect(out); out.connect(this.cabin);
    const oscs: OscillatorNode[] = [], gains: GainNode[] = [];
    for (const [type, mul, g] of [['sawtooth', 1, 0.5], ['square', 0.5, 0.25], ['sawtooth', 2, 0.18], ['triangle', 3, 0.1]] as [OscillatorType, number, number][]) {
      const o = c.createOscillator(); o.type = type; o.frequency.value = 26 * mul;
      const gg = c.createGain(); gg.gain.value = g; o.connect(gg); gg.connect(lp); o.start();
      (o as unknown as { mul: number }).mul = mul;
      oscs.push(o); gains.push(gg);
    }
    const noise = this.noise(), ng = c.createGain(); ng.gain.value = 0;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 400; nf.Q.value = 0.8;
    noise.connect(nf); nf.connect(ng); ng.connect(out); noise.start();
    this.eng = { oscs, gains, lp, out, noise, noiseG: ng };
    const w = this.noise(), wf = c.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 500; const wg = c.createGain(); wg.gain.value = 0;
    w.connect(wf); wf.connect(wg); wg.connect(this.cabin); w.start();
    this.wind = { g: wg, f: wf };
    const tn = this.noise(), tf = c.createBiquadFilter(); tf.type = 'bandpass'; tf.frequency.value = 1100; tf.Q.value = 6; const tg = c.createGain(); tg.gain.value = 0;
    tn.connect(tf); tf.connect(tg); tg.connect(this.street); tn.start();
    this.tyre = { g: tg, f: tf };
    const cn = this.noise(), cf = c.createBiquadFilter(); cf.type = 'lowpass'; cf.frequency.value = 350; this.city = c.createGain(); this.city.gain.value = 0.12;
    cn.connect(cf); cf.connect(this.city); this.city.connect(this.street); cn.start();
  }

  setRain(on: number) {
    const b = this.buffers.get('rain_loop');
    if (!b) return;
    if (!this.rain) {
      const src = this.ctx.createBufferSource(); src.buffer = b; src.loop = true;
      const g = this.ctx.createGain(); g.gain.value = 0; src.connect(g); g.connect(this.street);
      // rain on the roof is heard even with the window closed (direct to cabin, darker)
      const roof = this.ctx.createBiquadFilter(); roof.type = 'lowpass'; roof.frequency.value = 1400;
      const rg = this.ctx.createGain(); rg.gain.value = 0.35; src.connect(roof); roof.connect(rg); rg.connect(this.cabin);
      src.start();
      this.rain = { src, g };
    }
    this.rain.g.gain.setTargetAtTime(on * 0.9, this.ctx.currentTime, 0.5);
  }

  play(name: string, gain = 1, pos?: THREE.Vector3, rate = 1) {
    const b = this.buffers.get(name);
    if (!b || this.muted) return null;
    const s = this.ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = gain;
    s.connect(g);
    if (pos) {
      const p = this.ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 4; p.rolloffFactor = 1.2;
      p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z;
      g.connect(p); p.connect(this.street);
    } else g.connect(this.cabin);
    s.start();
    return s;
  }

  setHorn(on: boolean) {
    if (on && !this.hornSrc) { const s = this.play('horn', 0.9); if (s) { s.loop = true; this.hornSrc = s; } }
    else if (!on && this.hornSrc) { this.hornSrc.stop(); this.hornSrc = null; }
  }
  setWindowOpen(v: number) {
    const t = this.ctx.currentTime;
    this.streetLP.frequency.setTargetAtTime(900 + v * 11000, t, 0.15);
    this.street.gain.setTargetAtTime(0.45 + v * 0.75, t, 0.15);
  }

  /** Per-frame update from the vehicle. */
  update(o: { rpm: number; load: number; running: boolean; kmh: number; slip: number; blink: boolean; blinkActive: boolean; head: THREE.Object3D; wet: number }) {
    const t = this.ctx.currentTime;
    const L = this.ctx.listener, m = o.head.matrixWorld.elements;
    if (L.positionX) {
      L.positionX.value = m[12]; L.positionY.value = m[13]; L.positionZ.value = m[14];
      L.forwardX.value = -m[8]; L.forwardY.value = -m[9]; L.forwardZ.value = -m[10];
      L.upX.value = m[4]; L.upY.value = m[5]; L.upZ.value = m[6];
    }
    if (this.eng) {
      const f = Math.max(12, (o.rpm / 60) * 2); // 4-stroke 4-cyl: 2 firings per revolution
      for (const osc of this.eng.oscs) osc.frequency.setTargetAtTime(f * (osc as unknown as { mul: number }).mul, t, 0.03);
      this.eng.lp.frequency.setTargetAtTime(300 + o.load * 2200 + o.rpm * 0.15, t, 0.05);
      this.eng.out.gain.setTargetAtTime(o.running ? 0.08 + o.load * 0.12 + (o.rpm / 7000) * 0.08 : 0, t, 0.08);
      this.eng.noiseG.gain.setTargetAtTime(o.running ? o.load * 0.05 : 0, t, 0.08);
    }
    if (this.wind) { const v = Math.min(1, o.kmh / 130); this.wind.g.gain.setTargetAtTime(v * v * 0.35, t, 0.2); this.wind.f.frequency.setTargetAtTime(300 + v * 1500, t, 0.2); }
    if (this.tyre) { this.tyre.g.gain.setTargetAtTime(Math.min(0.4, o.slip * 0.5) * (1 - o.wet * 0.6), t, 0.05); this.tyre.f.frequency.setTargetAtTime(900 + o.kmh * 6, t, 0.1); }
    // indicator relay tick on each blink edge
    if (o.blinkActive && o.blink !== this.lastBlink) this.play('indicator', o.blink ? 0.5 : 0.35, undefined, o.blink ? 1 : 0.85);
    this.lastBlink = o.blink;
    void this.tick;
  }
}
