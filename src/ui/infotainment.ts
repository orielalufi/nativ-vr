// In-car multimedia screen (Hebrew, RTL), drawn to a canvas that is composited
// with the reverse-camera render target. Touch with a fingertip, the
// controller ray, or the mouse. While driving fast the UI reduces to large
// essential controls (InCarMediaUI drive mode).
import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import type { City } from '../world/city';
import type { NativeAudioPlayer, ExternalMediaLauncher } from '../media/media';
import type { Settings } from '../core/settings';
import { Gear } from '../vehicle/vehicleState';

type App = 'home' | 'music' | 'map' | 'car' | 'camera' | 'settings' | 'mirrors';
interface Hit { x: number; y: number; w: number; h: number; fn: () => void }
export interface Destination { name: string; p: THREE.Vector3 }

const W = 1024, H = 608;
const C = { bg: '#071015', panel: '#0f1d24', line: '#1d3540', text: '#eaf4f6', dim: '#86a0aa', acc: '#45c6c1', warn: '#ffb02e', bad: '#ff5a4a' };

export class Infotainment {
  canvas = document.createElement('canvas');
  tex: THREE.CanvasTexture;
  material: THREE.ShaderMaterial;
  app: App = 'home';
  hits: Hit[] = [];
  route: THREE.Vector3[] = [];
  routeDest: Destination | null = null;
  nextInstr = '';
  mirrorSel: 'mirrorL' | 'mirrorC' | 'mirrorR' = 'mirrorL';
  dirty = true;
  private t = 0;
  private toast = ''; private toastT = 0;
  onSettings: (s: Settings) => void = () => {};
  onRecenter: () => void = () => {};
  onNavigate: (d: Destination | null) => void = () => {};
  destinations: Destination[] = [];
  damageReport: () => { name: string; v: number }[] = () => [];

  constructor(private car: Vehicle, private city: City, private player: NativeAudioPlayer, private launcher: ExternalMediaLauncher, public settings: Settings, camTex: THREE.Texture) {
    this.canvas.width = W; this.canvas.height = H;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.material = new THREE.ShaderMaterial({
      uniforms: { ui: { value: this.tex }, cam: { value: camTex }, camOn: { value: 0 }, bright: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform sampler2D ui; uniform sampler2D cam; uniform float camOn; uniform float bright; varying vec2 vUv;
        void main(){ vec4 u = texture2D(ui, vUv); vec3 c = texture2D(cam, vec2(1.0 - vUv.x, vUv.y)).rgb;
          vec3 col = mix(c * camOn, u.rgb, camOn > 0.5 ? u.a : 1.0) * bright;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
      toneMapped: false,
    });
    player.onChange = () => { this.dirty = true; };
  }

  flash(msg: string) { this.toast = msg; this.toastT = 2.5; this.dirty = true; }

  /** Tap at canvas coordinates (0..W, 0..H). */
  tap(u: number, v: number) {
    const x = u * W, y = (1 - v) * H;
    for (let i = this.hits.length - 1; i >= 0; i--) { const h = this.hits[i]; if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) { h.fn(); this.dirty = true; return true; } }
    return false;
  }

  update(dt: number, warnings: string[]) {
    this.t -= dt; this.toastT -= dt;
    const reverse = this.car.state.gear === Gear.R && this.car.state.electrics;
    this.material.uniforms.camOn.value = reverse ? 1 : 0;
    this.material.uniforms.bright.value = this.car.state.electrics ? (this.player.pb.state.nightMode ? 0.75 : 1) : 0.0;
    if (this.t > 0 && !this.dirty && !reverse) return;
    this.t = reverse ? 1 / 20 : 1 / 6;
    this.dirty = false;
    this.draw(reverse, warnings);
    this.tex.needsUpdate = true;
  }

  private btn(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string, fn: () => void, active = false, size = 34) {
    g.fillStyle = active ? C.acc : C.panel; g.beginPath(); g.roundRect(x, y, w, h, 18); g.fill();
    g.strokeStyle = C.line; g.lineWidth = 2; g.stroke();
    g.fillStyle = active ? '#062226' : C.text; g.font = `600 ${size}px Heebo`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x + w / 2, y + h / 2 + 2);
    this.hits.push({ x, y, w, h, fn });
  }

  private draw(reverse: boolean, warnings: string[]) {
    const g = this.canvas.getContext('2d')!;
    g.direction = 'rtl';
    this.hits = [];
    g.clearRect(0, 0, W, H);
    if (reverse) { this.drawReverse(g); return; }
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    const fast = Math.abs(this.car.kmh) > 30;
    // status bar
    g.fillStyle = C.text; g.font = '600 30px Heebo'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const now = new Date();
    g.fillText(`${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`, W - 28, 34);
    g.textAlign = 'left'; g.fillStyle = C.dim; g.fillText(`${Math.round(this.car.state.energy * 100)}% דלק`, 28, 34);
    g.textAlign = 'center'; g.fillStyle = C.acc; g.font = '700 28px Heebo'; g.fillText('נתיב 3.0', W / 2, 34);
    if (warnings.length) { g.fillStyle = C.warn; g.font = '600 26px Heebo'; g.fillText('⚠ ' + warnings[0], W / 2, 70); }
    const body = { x: 24, y: 90, w: W - 48, h: H - 190 };
    switch (fast && (this.app === 'settings' || this.app === 'mirrors') ? 'home' : this.app) {
      case 'home': this.home(g, body, fast); break;
      case 'music': this.music(g, body, fast); break;
      case 'map': this.map(g, body); break;
      case 'car': this.carApp(g, body); break;
      case 'camera': this.app = 'home'; this.home(g, body, fast); break;
      case 'settings': this.settingsApp(g, body); break;
      case 'mirrors': this.mirrors(g, body); break;
    }
    // dock
    const dock: [App, string][] = [['home', 'בית'], ['music', 'מוזיקה'], ['map', 'ניווט'], ['car', 'רכב'], ['settings', 'הגדרות']];
    const dw = (W - 48 - 4 * 12) / 5;
    dock.forEach(([a, label], i) => this.btn(g, W - 24 - dw - i * (dw + 12), H - 88, dw, 70, label, () => { this.app = a; }, this.app === a, 30));
    if (this.toastT > 0) { g.fillStyle = 'rgba(8,20,24,0.94)'; g.beginPath(); g.roundRect(120, H / 2 - 60, W - 240, 120, 24); g.fill(); g.fillStyle = C.text; g.font = '600 32px Heebo'; g.textAlign = 'center'; g.fillText(this.toast, W / 2, H / 2 + 4); }
  }

  private home(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }, fast: boolean) {
    const tiles: [string, string, () => void][] = fast
      ? [['מוזיקה', this.player.station?.name ?? '', () => { this.app = 'music'; }], ['ניווט', this.routeDest?.name ?? 'בחרו יעד', () => { this.app = 'map'; }]]
      : [['מוזיקה', this.player.station?.name ?? '', () => { this.app = 'music'; }], ['ניווט', this.routeDest?.name ?? 'בחרו יעד', () => { this.app = 'map'; }], ['רכב', 'מצב ותקלות', () => { this.app = 'car'; }],
         ['מראות', 'כיוון מראות', () => { this.app = 'mirrors'; }], ['הגדרות', 'נהיגה ותצוגה', () => { this.app = 'settings'; }], ['יום / לילה', this.player.pb.state.nightMode ? 'מסך לילה' : 'מסך יום', () => { this.player.pb.state.nightMode = !this.player.pb.state.nightMode; this.player.pb.save(); }]];
    const cols = fast ? 2 : 3, tw = (b.w - (cols - 1) * 16) / cols, th = fast ? b.h : (b.h - 16) / 2;
    tiles.forEach(([title, sub, fn], i) => {
      const cx = b.x + b.w - tw - (i % cols) * (tw + 16), cy = b.y + Math.floor(i / cols) * (th + 16);
      g.fillStyle = C.panel; g.beginPath(); g.roundRect(cx, cy, tw, th, 22); g.fill(); g.strokeStyle = C.line; g.stroke();
      g.fillStyle = C.text; g.textAlign = 'center'; g.font = `700 ${fast ? 56 : 40}px Heebo`; g.fillText(title, cx + tw / 2, cy + th / 2 - 14);
      g.fillStyle = C.dim; g.font = `400 ${fast ? 34 : 26}px Heebo`; g.fillText(sub, cx + tw / 2, cy + th / 2 + 34);
      this.hits.push({ x: cx, y: cy, w: tw, h: th, fn });
    });
  }

  private music(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }, fast: boolean) {
    const p = this.player, s = p.pb.state;
    g.fillStyle = C.panel; g.beginPath(); g.roundRect(b.x, b.y, b.w, 150, 22); g.fill();
    g.textAlign = 'right'; g.fillStyle = C.text; g.font = '700 40px Heebo'; g.fillText(p.station?.name ?? '—', b.x + b.w - 30, b.y + 48);
    g.fillStyle = C.dim; g.font = '400 28px Heebo'; g.fillText(`${p.playlist()} · ${p.title}`, b.x + b.w - 30, b.y + 92);
    g.fillStyle = C.line; g.fillRect(b.x + 30, b.y + 124, b.w - 60, 8); g.fillStyle = C.acc; g.fillRect(b.x + b.w - 30 - (b.w - 60) * p.progress(), b.y + 124, (b.w - 60) * p.progress(), 8);
    const y = b.y + 170, bw = fast ? 200 : 150;
    this.btn(g, b.x + b.w - bw, y, bw, 90, '⏮', () => p.next(-1), false, 44);
    this.btn(g, b.x + b.w - bw * 2 - 16, y, bw, 90, s.playing ? '⏸' : '▶', () => p.toggle(), s.playing, 44);
    this.btn(g, b.x + b.w - bw * 3 - 32, y, bw, 90, '⏭', () => p.next(1), false, 44);
    this.btn(g, b.x + b.w - bw * 4 - 48, y, bw, 90, s.muted ? 'השתקה ✓' : 'השתקה', () => p.mute(), s.muted, 30);
    if (!fast) {
      this.btn(g, b.x, y, 90, 90, '−', () => p.volume(-0.1), false, 48);
      this.btn(g, b.x + 100, y, 90, 90, '+', () => p.volume(0.1), false, 48);
      g.fillStyle = C.dim; g.font = '400 24px Heebo'; g.textAlign = 'center'; g.fillText(`עוצמה ${Math.round(s.volume * 100)}`, b.x + 95, y + 112);
      // stations
      const sw = (b.w - 3 * 12) / 4;
      p.stations.forEach((st, i) => this.btn(g, b.x + b.w - sw - i * (sw + 12), y + 130, sw, 64, st.name, () => p.setStation(i), i === s.station, 26));
      // external services (open outside the game; no integration claimed)
      const ew = (b.w - 2 * 12) / 3;
      this.btn(g, b.x + b.w - ew, y + 210, ew, 56, 'פתח Spotify', () => this.launcher.open('spotify'), false, 26);
      this.btn(g, b.x + b.w - ew * 2 - 12, y + 210, ew, 56, 'פתח YouTube Music', () => this.launcher.open('ytmusic'), false, 26);
      this.btn(g, b.x, y + 210, ew, 56, 'פתח YouTube', () => this.launcher.open('youtube'), false, 26);
    }
  }

  private map(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }) {
    const mw = b.w * 0.62, mx = b.x, my = b.y, mh = b.h;
    g.save(); g.beginPath(); g.roundRect(mx, my, mw, mh, 22); g.clip();
    g.fillStyle = '#0b1a20'; g.fillRect(mx, my, mw, mh);
    const car = this.car.position, fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.car.quaternion);
    const yaw = Math.atan2(fwd.x, fwd.z), scale = 1.1;
    g.translate(mx + mw / 2, my + mh * 0.65); g.rotate(yaw + Math.PI); g.scale(scale, scale);
    g.translate(-car.x, -car.z);
    g.strokeStyle = '#2d4752'; g.lineCap = 'round';
    for (const e of this.city.net.edges) {
      const a = this.city.net.nodes[e.a], c = this.city.net.nodes[e.b];
      g.lineWidth = this.city.net.halfWidth(e) * 2; g.beginPath(); g.moveTo(a.x, a.z); g.lineTo(c.x, c.z); g.stroke();
    }
    if (this.route.length > 1) { g.strokeStyle = C.acc; g.lineWidth = 3.2; g.beginPath(); this.route.forEach((p, i) => (i ? g.lineTo(p.x, p.z) : g.moveTo(p.x, p.z))); g.stroke(); }
    g.restore();
    // car arrow
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(mx + mw / 2, my + mh * 0.65 - 18); g.lineTo(mx + mw / 2 + 12, my + mh * 0.65 + 12); g.lineTo(mx + mw / 2 - 12, my + mh * 0.65 + 12); g.fill();
    if (this.nextInstr) { g.fillStyle = 'rgba(7,16,21,0.9)'; g.fillRect(mx, my, mw, 64); g.fillStyle = C.text; g.font = '700 32px Heebo'; g.textAlign = 'center'; g.fillText(this.nextInstr, mx + mw / 2, my + 40); }
    // destinations
    const lx = b.x + mw + 16, lw = b.w - mw - 16;
    this.destinations.forEach((d, i) => this.btn(g, lx, b.y + i * 66, lw, 56, d.name, () => this.onNavigate(d), this.routeDest?.name === d.name, 26));
    if (this.routeDest) this.btn(g, lx, b.y + this.destinations.length * 66, lw, 56, 'ביטול ניווט', () => this.onNavigate(null), false, 26);
  }

  private carApp(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }) {
    const st = this.car.state;
    g.textAlign = 'right'; g.fillStyle = C.text; g.font = '700 36px Heebo'; g.fillText('מצב הרכב', b.x + b.w - 20, b.y + 34);
    const rows: [string, string, string][] = [
      ['דלק', `${Math.round(st.energy * 100)}%`, st.energy < 0.15 ? C.bad : C.text],
      ['בלם חניה', st.parkingBrake ? 'מופעל' : 'משוחרר', st.parkingBrake ? C.warn : C.text],
      ['חגורת בטיחות', st.belt ? 'חגורה' : 'לא חגורה', st.belt ? C.text : C.bad],
      ['מגבים', ['כבוי', 'לסירוגין', 'רגיל', 'מהיר'][st.wipers], C.text],
      ['חלון נהג', st.windowDriver > 0.05 ? `פתוח ${Math.round(st.windowDriver * 100)}%` : 'סגור', C.text],
    ];
    rows.forEach(([k, v, col], i) => { g.fillStyle = C.dim; g.font = '400 28px Heebo'; g.fillText(k, b.x + b.w - 20, b.y + 90 + i * 46); g.fillStyle = col; g.textAlign = 'left'; g.fillText(v, b.x + b.w * 0.45, b.y + 90 + i * 46); g.textAlign = 'right'; });
    const dmg = this.damageReport();
    g.fillStyle = C.text; g.font = '700 30px Heebo'; g.textAlign = 'left'; g.fillText('נזקים', b.x + 20, b.y + 34);
    dmg.forEach((d, i) => { g.fillStyle = C.dim; g.font = '400 26px Heebo'; g.fillText(d.name, b.x + 20, b.y + 84 + i * 40); g.fillStyle = C.line; g.fillRect(b.x + 200, b.y + 70 + i * 40, 180, 14); g.fillStyle = d.v > 0.6 ? C.bad : d.v > 0.25 ? C.warn : C.acc; g.fillRect(b.x + 200, b.y + 70 + i * 40, 180 * d.v, 14); });
  }

  private settingsApp(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }) {
    const s = this.settings, set = (patch: Partial<Settings>) => { Object.assign(s, patch); this.onSettings(s); };
    const row = (i: number, label: string, items: [string, () => void, boolean][]) => {
      const y = b.y + i * 70;
      g.fillStyle = C.text; g.font = '600 28px Heebo'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(label, b.x + b.w, y + 28);
      const w = 150;
      items.forEach(([t, fn, on], k) => this.btn(g, b.x + b.w - 300 - (k + 1) * (w + 10), y, w, 56, t, fn, on, 24));
    };
    row(0, 'היגוי', [['סימולטור', () => set({ steerMode: 'sim' }), s.steerMode === 'sim'], ['נוח', () => set({ steerMode: 'comfort' }), s.steerMode === 'comfort']]);
    row(1, `רגישות הגה ${s.steerSensitivity.toFixed(1)}`, [['−', () => set({ steerSensitivity: Math.max(0.5, s.steerSensitivity - 0.1) }), false], ['+', () => set({ steerSensitivity: Math.min(2, s.steerSensitivity + 0.1) }), false]]);
    row(2, 'איכות', [['חלק', () => set({ quality: 'smooth' }), s.quality === 'smooth'], ['מאוזן', () => set({ quality: 'balanced' }), s.quality === 'balanced'], ['אולטרה', () => set({ quality: 'ultra' }), s.quality === 'ultra']]);
    row(3, 'זמן ומזג אוויר', [['יום', () => set({ timeOfDay: 'day' }), s.timeOfDay === 'day'], ['שקיעה', () => set({ timeOfDay: 'sunset' }), s.timeOfDay === 'sunset'], ['לילה', () => set({ timeOfDay: 'night' }), s.timeOfDay === 'night'], [s.weather === 'rain' ? 'גשם ✓' : 'גשם', () => set({ weather: s.weather === 'rain' ? 'clear' : 'rain' }), s.weather === 'rain']]);
    row(4, 'מושב', [['נמוך', () => set({ seatHeight: s.seatHeight - 0.02 }), false], ['גבוה', () => set({ seatHeight: s.seatHeight + 0.02 }), false], ['קדימה', () => set({ seatForward: s.seatForward + 0.02 }), false], ['אחורה', () => set({ seatForward: s.seatForward - 0.02 }), false]]);
    row(5, 'נוחות', [[s.vignette ? 'מסגור ✓' : 'מסגור', () => set({ vignette: !s.vignette }), s.vignette], ['מירכוז', () => this.onRecenter(), false], [s.handsSkin === 'glove' ? 'כפפות' : 'ידיים', () => set({ handsSkin: s.handsSkin === 'glove' ? 'skin' : 'glove' }), false]]);
  }

  private mirrors(g: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }) {
    const s = this.settings;
    const sel = this.mirrorSel;
    const names: [typeof sel, string][] = [['mirrorL', 'מראה שמאל'], ['mirrorC', 'מראה פנימית'], ['mirrorR', 'מראה ימין']];
    names.forEach(([k, n], i) => this.btn(g, b.x + b.w - 300 - i * 310, b.y, 300, 64, n, () => { this.mirrorSel = k; }, sel === k, 28));
    const adj = (dy: number, dp: number) => { const v = s[sel]; s[sel] = [THREE.MathUtils.clamp(v[0] + dy, -0.3, 0.3), THREE.MathUtils.clamp(v[1] + dp, -0.25, 0.25)]; this.onSettings(s); };
    const cx = b.x + b.w / 2, cy = b.y + 230;
    this.btn(g, cx - 60, cy - 150, 120, 90, '▲', () => adj(0, 0.02), false, 44);
    this.btn(g, cx - 60, cy + 60, 120, 90, '▼', () => adj(0, -0.02), false, 44);
    this.btn(g, cx + 80, cy - 45, 120, 90, '▶', () => adj(-0.02, 0), false, 44);
    this.btn(g, cx - 200, cy - 45, 120, 90, '◀', () => adj(0.02, 0), false, 44);
    this.btn(g, cx - 60, cy - 45, 120, 90, 'איפוס', () => { s[sel] = [0, 0]; this.onSettings(s); }, false, 26);
  }

  private drawReverse(g: CanvasRenderingContext2D) {
    // guide lines over the camera image (transparent canvas = camera shows through)
    const steer = this.car.controls.steerDeg / this.car.lockDeg;
    const line = (side: number, col: string, z0: number, z1: number) => {
      g.strokeStyle = col; g.lineWidth = 9; g.beginPath();
      for (let k = 0; k <= 20; k++) {
        const z = z0 + (z1 - z0) * (k / 20);
        const bend = -steer * z * z * 0.35;
        const persp = 1 / (1 + z * 0.55);
        const x = W / 2 + (side * 330 + bend * 220) * persp, y = H - 40 - (H * 0.62) * (1 - persp) * 1.6;
        if (k) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    };
    for (const s of [-1, 1]) { line(s, '#ff4a3a', 0, 0.7); line(s, '#ffd21a', 0.7, 1.6); line(s, '#2fe36b', 1.6, 3); }
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(0, 0, W, 58); g.fillStyle = '#fff'; g.font = '600 28px Heebo'; g.textAlign = 'center'; g.fillText('מצלמה אחורית — בדקו גם במראות', W / 2, 38);
  }
}
