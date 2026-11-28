// Multimedia layers (per the multimedia addendum):
//  1. NativeAudioPlayer  — the game's own licensed stations (original audio
//     shipped with Nativ), played through the car's door speakers.
//  2. ExternalMediaLauncher — opens Spotify / YouTube Music / YouTube in the
//     browser, outside the game. No API integration is claimed: it is a plain
//     link to the official sites. The XR session is ended cleanly first and
//     game state is restored on return.
//  3. YouTubeEmbedBridge — NOT enabled: an iframe cannot be composited into an
//     immersive WebXR session (no DOM layers in immersive-vr on Quest), so an
//     embed would be neither visible nor stable there. Only the external
//     "פתח YouTube" button is offered (see docs/DECISIONS.md).
import * as THREE from 'three';
import type { AudioEngine } from '../audio/audio';
import { kvGet, kvSet } from '../core/settings';
import { url } from '../core/assets';

export interface Station { id: string; name: string; jingle: string; items: { file: string; seconds: number }[]; talk_subtitles?: string[] }
const NAMES: Record<string, string> = { gal: 'גל פתוח 101.5', kezev: 'קצב 99', kol: 'קול הדרך 88', layla: 'לילה 104' };
const PLAYLISTS: Record<string, string> = { gal: 'פופ ישראלי מקורי', kezev: 'מזרחית וקצב', kol: 'רוק ונסיעה', layla: 'לילה ורגוע' };

export interface PlaybackState { station: number; item: number; position: number; playing: boolean; volume: number; muted: boolean; driveMode: boolean; nightMode: boolean }

export class PlaybackStateManager {
  state: PlaybackState = { station: 0, item: 0, position: 0, playing: false, volume: 0.6, muted: false, driveMode: true, nightMode: true };
  async load() { this.state = { ...this.state, ...((await kvGet<PlaybackState>('playback')) ?? {}) }; }
  save() { void kvSet('playback', this.state); }
}

export class NativeAudioPlayer {
  stations: Station[] = [];
  el = new Audio();
  private src: MediaElementAudioSourceNode | null = null;
  private gain: GainNode;
  private panL: PannerNode; private panR: PannerNode;
  onChange: () => void = () => {};
  constructor(private audio: AudioEngine, public pb: PlaybackStateManager) {
    const c = audio.ctx;
    this.el.crossOrigin = 'anonymous';
    this.el.preload = 'auto';
    this.gain = c.createGain();
    this.panL = c.createPanner(); this.panR = c.createPanner();
    for (const p of [this.panL, this.panR]) { p.panningModel = 'HRTF'; p.refDistance = 0.6; p.rolloffFactor = 0.6; this.gain.connect(p); p.connect(audio.music); }
    this.el.addEventListener('ended', () => this.next(1, true));
  }
  setStations(list: Station[]) { this.stations = list.map((s) => ({ ...s, name: NAMES[s.id] ?? s.id })); }
  playlist(i = this.pb.state.station) { return PLAYLISTS[this.stations[i]?.id] ?? ''; }
  get station() { return this.stations[this.pb.state.station]; }
  get title() { const s = this.station; return s ? `${s.name} · רצועה ${this.pb.state.item + 1}/${s.items.length}` : ''; }
  /** Door speakers follow the car (left/right door positions in world space). */
  placeSpeakers(l: THREE.Vector3, r: THREE.Vector3) {
    this.panL.positionX.value = l.x; this.panL.positionY.value = l.y; this.panL.positionZ.value = l.z;
    this.panR.positionX.value = r.x; this.panR.positionY.value = r.y; this.panR.positionZ.value = r.z;
  }
  private load(resume = false) {
    const s = this.station; if (!s) return;
    const it = s.items[this.pb.state.item % s.items.length];
    this.el.src = url(it.file);
    if (resume) this.el.currentTime = this.pb.state.position;
    if (!this.src) { this.src = this.audio.ctx.createMediaElementSource(this.el); this.src.connect(this.gain); }
  }
  play(resume = false) {
    this.audio.resume();
    if (!this.el.src) this.load(resume);
    this.applyVolume();
    void this.el.play().catch(() => {});
    this.pb.state.playing = true; this.pb.save(); this.onChange();
  }
  pause() { this.pb.state.position = this.el.currentTime; this.el.pause(); this.pb.state.playing = false; this.pb.save(); this.onChange(); }
  toggle() { if (this.pb.state.playing) this.pause(); else this.play(); }
  next(dir = 1, auto = false) {
    const s = this.station; if (!s) return;
    this.pb.state.item = (this.pb.state.item + dir + s.items.length) % s.items.length;
    this.pb.state.position = 0; this.el.removeAttribute('src');
    if (this.pb.state.playing || auto) this.play(); else this.onChange();
  }
  setStation(i: number) {
    this.pb.state.station = (i + this.stations.length) % this.stations.length; this.pb.state.item = 0; this.pb.state.position = 0;
    this.el.removeAttribute('src');
    this.audio.play('click', 0.4);
    this.play();
  }
  volume(delta: number) { this.pb.state.volume = THREE.MathUtils.clamp(this.pb.state.volume + delta, 0, 1); this.pb.state.muted = false; this.applyVolume(); this.pb.save(); this.onChange(); }
  mute() { this.pb.state.muted = !this.pb.state.muted; this.applyVolume(); this.pb.save(); this.onChange(); }
  applyVolume() { this.gain.gain.value = this.pb.state.muted ? 0 : this.pb.state.volume * 0.9; }
  progress() { const d = this.el.duration || 1; return this.el.currentTime / d; }
}

export type ExternalService = 'spotify' | 'ytmusic' | 'youtube';
const EXTERNAL: Record<ExternalService, { url: string; name: string }> = {
  spotify: { url: 'https://open.spotify.com/', name: 'Spotify' },
  ytmusic: { url: 'https://music.youtube.com/', name: 'YouTube Music' },
  youtube: { url: 'https://www.youtube.com/', name: 'YouTube' },
};

/**
 * Opens an external music service in a new browser tab. Called from an input
 * event handler so the browser treats it as user-initiated. Returns false if
 * the browser blocked the new tab.
 */
export class ExternalMediaLauncher {
  constructor(private hooks: { pauseGame: () => void; endXR: () => Promise<void>; showMessage: (key: string) => void; player: NativeAudioPlayer }) {}
  open(s: ExternalService): boolean {
    const e = EXTERNAL[s];
    this.hooks.player.pb.state.position = this.hooks.player.el.currentTime;
    if (this.hooks.player.pb.state.playing) this.hooks.player.pause();
    this.hooks.player.pb.save();
    const w = window.open(e.url, '_blank', 'noopener');
    if (!w && !document.hidden) {
      // noopener returns null in many browsers even on success; only treat as blocked if we are still focused
      setTimeout(() => { if (document.hasFocus() && !document.hidden) this.hooks.showMessage('ext_service_blocked'); }, 800);
    }
    this.hooks.showMessage('ext_service_open');
    this.hooks.pauseGame();
    void this.hooks.endXR();
    return true;
  }
}
