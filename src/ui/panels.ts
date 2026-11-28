// Spatial UI (no flat HTML in VR): Hebrew RTL panels drawn on canvas and
// shown as curved 3D surfaces; buttons are hit-tested from the controller
// ray, a fingertip, or the mouse. Includes the cinematic splash (real load
// stages), the showroom main menu, pause/recovery and mode panels.
import * as THREE from 'three';
import { t } from '../core/loc';
import type { Progress } from '../core/assets';

export interface PanelButton { id: string; label: string; sub?: string; x: number; y: number; w: number; h: number; accent?: boolean; disabled?: boolean }

export class Panel {
  canvas = document.createElement('canvas');
  tex: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  buttons: PanelButton[] = [];
  hover = '';
  title = ''; subtitle = ''; body: string[] = [];
  onClick: (id: string) => void = () => {};
  constructor(public w = 1.1, public h = 0.66, px = 1400) {
    this.canvas.width = px; this.canvas.height = Math.round(px * h / w);
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(w, h, 24, 1);
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setZ(i, -(x * x) * 0.35); } // gentle curve toward the viewer
    geo.computeVertexNormals();
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false, depthTest: true }));
    this.mesh.renderOrder = 20;
    Object.defineProperty(this.mesh.userData, 'panel', { value: this, enumerable: false }); // not serialised by clone()
  }
  set(title: string, buttons: PanelButton[], subtitle = '', body: string[] = []) { this.title = title; this.subtitle = subtitle; this.buttons = buttons; this.body = body; this.draw(); }
  draw() {
    const g = this.canvas.getContext('2d')!, W = this.canvas.width, H = this.canvas.height;
    g.direction = 'rtl';
    g.clearRect(0, 0, W, H);
    const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(10,22,28,0.92)'); grd.addColorStop(1, 'rgba(6,12,16,0.92)');
    g.fillStyle = grd; g.beginPath(); g.roundRect(0, 0, W, H, 48); g.fill();
    g.strokeStyle = 'rgba(69,198,193,0.55)'; g.lineWidth = 4; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#eaf4f6'; g.font = '700 76px Heebo'; g.fillText(this.title, W / 2, 92);
    if (this.subtitle) { g.fillStyle = '#86a0aa'; g.font = '400 40px Heebo'; g.fillText(this.subtitle, W / 2, 160); }
    this.body.forEach((line, i) => { g.fillStyle = '#c9d8dd'; g.font = '400 38px Heebo'; g.fillText(line, W / 2, 230 + i * 54); });
    for (const b of this.buttons) {
      const x = b.x * W, y = b.y * H, w = b.w * W, h = b.h * H;
      const hov = this.hover === b.id;
      g.fillStyle = b.disabled ? 'rgba(40,50,55,0.6)' : b.accent ? (hov ? '#6fe0db' : '#45c6c1') : hov ? '#1d3a45' : '#11252d';
      g.beginPath(); g.roundRect(x, y, w, h, 28); g.fill();
      g.strokeStyle = hov ? '#9ff3ee' : 'rgba(69,198,193,0.35)'; g.lineWidth = hov ? 5 : 2; g.stroke();
      g.fillStyle = b.accent ? '#062226' : '#eaf4f6'; g.font = `700 ${b.sub ? 50 : 54}px Heebo`;
      g.fillText(b.label, x + w / 2, y + h / 2 - (b.sub ? 18 : 0));
      if (b.sub) { g.fillStyle = b.accent ? '#0d3b3e' : '#86a0aa'; g.font = '400 32px Heebo'; g.fillText(b.sub, x + w / 2, y + h / 2 + 34); }
    }
    this.tex.needsUpdate = true;
  }
  hit(uv: THREE.Vector2): PanelButton | null {
    const x = uv.x, y = 1 - uv.y;
    return this.buttons.find((b) => !b.disabled && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) ?? null;
  }
  setHover(id: string) { if (id !== this.hover) { this.hover = id; this.draw(); } }
}

/** Grid layout helper: rows of buttons in RTL order (first item on the right). */
export function grid(items: { id: string; label: string; sub?: string; accent?: boolean; disabled?: boolean }[], cols: number, top = 0.3, bottom = 0.94, pad = 0.04): PanelButton[] {
  const rows = Math.ceil(items.length / cols);
  const cw = (1 - pad * (cols + 1)) / cols, rh = (bottom - top - pad * (rows - 1)) / rows;
  return items.map((it, i) => ({ ...it, x: 1 - pad - cw - (i % cols) * (cw + pad), y: top + Math.floor(i / cols) * (rh + pad), w: cw, h: rh }));
}

/** Cinematic splash: light strips converge, the logo is revealed by a sweeping light, real loading stages below. */
export class Splash {
  scene = new THREE.Scene();
  group = new THREE.Group();
  private strips: THREE.Mesh[] = [];
  private logo: THREE.Mesh;
  private logoMat: THREE.ShaderMaterial;
  private stageCanvas = document.createElement('canvas');
  private stageTex: THREE.CanvasTexture;
  private time = 0;
  done = false;
  constructor() {
    this.scene.background = new THREE.Color(0x020507);
    this.scene.add(this.group);
    // road-light tunnel: thin strips streaming toward the viewer
    for (let i = 0; i < 48; i++) {
      const geo = new THREE.PlaneGeometry(0.018, 2.4); geo.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: i % 4 === 0 ? 0xf5c84c : 0x45c6c1, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const a = (i / 48) * Math.PI * 2 + Math.random() * 0.1;
      const r = 1.4 + Math.random() * 1.1;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r * 0.7, -4 - Math.random() * 16);
      m.rotation.z = a + Math.PI / 2;
      m.userData.a = a; m.userData.speed = 6 + Math.random() * 6;
      this.strips.push(m); this.group.add(m);
    }
    const c = document.createElement('canvas'); c.width = 2048; c.height = 1024;
    const g = c.getContext('2d')!; g.direction = 'rtl'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ffffff'; g.font = '800 420px Heebo'; g.fillText(t('title'), 1024, 400);
    g.font = '500 120px Heebo'; g.fillStyle = '#cfe9ec'; g.fillText(t('subtitle'), 1024, 700);
    g.font = '600 64px Heebo'; g.fillStyle = '#45c6c1'; g.direction = 'ltr'; g.fillText('NATIV 3.0 — REALISM EDITION / ' + t('made_by'), 1024, 880);
    const lt = new THREE.CanvasTexture(c); lt.colorSpace = THREE.SRGBColorSpace;
    this.logoMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: lt }, uT: { value: 0 } }, transparent: true, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform sampler2D map; uniform float uT; varying vec2 vUv;
        void main(){ vec4 c = texture2D(map, vUv); float sweep = uT * 1.6 - 0.3; float edge = smoothstep(sweep, sweep - 0.25, 1.0 - vUv.x);
          float glow = exp(-pow((1.0 - vUv.x - sweep) * 14.0, 2.0)) * c.a;
          gl_FragColor = vec4(c.rgb * edge + vec3(0.6, 1.0, 0.98) * glow * 1.5, c.a * max(edge, glow)); }`,
    });
    this.logo = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.1), this.logoMat);
    this.logo.position.set(0, 0.25, -2.6);
    this.group.add(this.logo);
    this.stageCanvas.width = 1600; this.stageCanvas.height = 420;
    this.stageTex = new THREE.CanvasTexture(this.stageCanvas); this.stageTex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.42), new THREE.MeshBasicMaterial({ map: this.stageTex, transparent: true, toneMapped: false }));
    sp.position.set(0, -0.62, -2.6);
    this.group.add(sp);
  }
  /** Draw real progress for each named stage (fraction of its requests finished). */
  progress(p: Progress) {
    const g = this.stageCanvas.getContext('2d')!; g.direction = 'rtl';
    g.clearRect(0, 0, 1600, 420);
    p.stages.forEach((s, i) => {
      const f = p.fraction(i), y = 40 + i * 92;
      g.fillStyle = f >= 1 ? '#45c6c1' : i === p.current ? '#eaf4f6' : '#4a5d65'; g.font = '600 46px Heebo'; g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillText((f >= 1 ? '✓ ' : '') + t(s.key), 1560, y);
      g.fillStyle = '#16262d'; g.fillRect(40, y - 8, 820, 16);
      g.fillStyle = '#45c6c1'; g.fillRect(40 + 820 * (1 - f), y - 8, 820 * f, 16);
      g.textAlign = 'left'; g.fillStyle = '#86a0aa'; g.font = '400 34px Heebo'; g.fillText(`${s.done}/${s.total}`, 880, y);
    });
    this.stageTex.needsUpdate = true;
  }
  private start = performance.now();
  /** Wall-clock driven (keeps working when the tab is throttled; no fake waiting). */
  update(dt: number) {
    this.time = (performance.now() - this.start) / 1000;
    for (const m of this.strips) {
      m.position.z += m.userData.speed * dt * (1.4 - Math.min(1, this.time / 3));
      if (m.position.z > 0.5) m.position.z = -20;
      (m.material as THREE.MeshBasicMaterial).opacity = Math.min(0.85, this.time * 0.6) * (1 - Math.min(0.75, Math.max(0, this.time - 2.2) * 0.5)) * Math.min(1, (m.position.z + 20) / 6);
    }
    this.logoMat.uniforms.uT.value = Math.min(1.2, Math.max(0, this.time - 0.8) / 1.6);
  }
  setLogo(img: HTMLImageElement) {
    const tex = this.logoMat.uniforms.map.value as THREE.CanvasTexture;
    const g = (tex.image as HTMLCanvasElement).getContext('2d')!;
    const h = 380, w = (img.width / img.height) * h;
    g.clearRect(0, 0, 2048, 780);
    g.drawImage(img, 1024 - w / 2, 40, w, h);
    g.direction = 'rtl'; g.textAlign = 'center'; g.fillStyle = '#ffffff'; g.font = '500 110px Heebo';
    g.fillText(t("subtitle"), 1024, 560);
    tex.needsUpdate = true;
  }
  get introDone() { return this.time > 3.2; }
}

/** Short original splash sound (synthesised: rising fifths + filtered swell). */
export function splashSound(ctx: AudioContext) {
  const t0 = ctx.currentTime + 0.05, out = ctx.createGain(); out.gain.value = 0.0; out.connect(ctx.destination);
  out.gain.linearRampToValueAtTime(0.22, t0 + 0.8); out.gain.linearRampToValueAtTime(0.0, t0 + 3.4);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(300, t0); lp.frequency.exponentialRampToValueAtTime(5000, t0 + 2.2); lp.connect(out);
  for (const [f, d] of [[146.8, 0], [220, 0.35], [293.7, 0.7], [440, 1.05]] as [number, number][]) {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = (Math.random() - 0.5) * 8;
    const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, t0 + d); g.gain.linearRampToValueAtTime(0.25, t0 + d + 0.4); g.gain.linearRampToValueAtTime(0.0, t0 + 3.3);
    o.connect(g); g.connect(lp); o.start(t0 + d); o.stop(t0 + 3.5);
  }
}

/** 3D showroom used as the main menu: glossy floor, light strips, turntable. */
export function buildShowroom(): { scene: THREE.Scene; turntable: THREE.Group } {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05090c);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(14, 64).rotateX(-Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: 0x0b0f12, roughness: 0.12, metalness: 0.4, clearcoat: 1 }));
  scene.add(floor);
  const turntable = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.5, 0.08, 64), new THREE.MeshStandardMaterial({ color: 0x1a2127, metalness: 0.8, roughness: 0.3 }));
  disc.position.y = 0.04; turntable.add(disc);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.45, 0.02, 8, 96).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x45c6c1 }));
  ring.position.y = 0.085; turntable.add(ring);
  scene.add(turntable);
  for (let i = 0; i < 7; i++) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(8, 0.04, 0.12), new THREE.MeshBasicMaterial({ color: 0xe8f6ff }));
    strip.position.set(0, 4.2, -6 + i * 2); scene.add(strip);
  }
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 6, 64, 1, true), new THREE.MeshStandardMaterial({ color: 0x0c1418, side: THREE.BackSide, roughness: 0.9, envMapIntensity: 0 }));
  wall.position.y = 3; scene.add(wall);
  const key = new THREE.SpotLight(0xffffff, 220, 30, 0.6, 0.5, 1.2); key.position.set(4, 6, 4); key.castShadow = true; scene.add(key, key.target);
  const rim = new THREE.SpotLight(0x9ff3ee, 160, 30, 0.6, 0.6, 1.2); rim.position.set(-5, 4, -4); scene.add(rim, rim.target);
  scene.add(new THREE.HemisphereLight(0xbcd7e6, 0x101418, 0.4));
  return { scene, turntable };
}
