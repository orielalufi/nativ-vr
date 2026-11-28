// Cockpit controls: real 3D parts with mechanical travel (buttons depress,
// stalks and the gear lever move between detents, the belt tongue follows the
// hand to the buckle). Each control calls VehicleState, so the dashboard,
// lamps, sounds and rules all react to the same change. Works with a poking
// fingertip (controllers or tracked hands), a grabbing hand, the controller
// ray, or the mouse on desktop.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Vehicle } from './vehicle';
import { Gear, GEAR_LETTER, Lights, Power } from './vehicleState';
import { canvasTex } from '../world/materials';
import { t } from '../core/loc';

export type Kind = 'button' | 'lever' | 'handle' | 'belt';
export interface Interactable {
  id: string; kind: Kind; label: string;
  obj: THREE.Object3D;            // moving part
  zone: THREE.Object3D;           // reference frame for hit testing (local origin = control centre)
  radius: number;
  // button
  axis?: THREE.Vector3; travel?: number; depth?: number; latched?: boolean; hold?: boolean;
  onPress?: () => void; onRelease?: () => void;
  // lever: value along local axis in metres between detents
  detents?: number[]; value?: number; index?: number; leverAxis?: THREE.Vector3; leverRest?: THREE.Vector3; onDetent?: (i: number) => boolean;
  grabbedBy?: string | null; grabStart?: THREE.Vector3; valueStart?: number;
}

export interface HandInput { id: 'left' | 'right'; tip: THREE.Vector3 | null; grip: THREE.Vector3 | null; gripping: boolean; haptic: (v: number, ms: number) => void }

const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 1, roughness: 0.18 });
const blackPlastic = new THREE.MeshStandardMaterial({ color: 0x141516, metalness: 0.1, roughness: 0.42 });
const softTouch = new THREE.MeshStandardMaterial({ color: 0x1f2022, metalness: 0, roughness: 0.75 });
const strapMat = new THREE.MeshStandardMaterial({ color: 0x202224, roughness: 0.9 });

function labelTex(text: string, color = '#e8eef2', bg = 'rgba(0,0,0,0)') {
  return canvasTex(256, 128, (g) => { g.fillStyle = bg; g.fillRect(0, 0, 256, 128); g.fillStyle = color; g.font = '700 44px Heebo'; g.textAlign = 'center'; g.fillText(text, 128, 80); });
}

export class Cockpit {
  items: Interactable[] = [];
  group = new THREE.Group();     // added under the car model (moves with the car)
  cluster!: { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; mesh: THREE.Mesh };
  screenMesh!: THREE.Mesh;
  screenSize = { w: 0.27, h: 0.16 };
  tooltip!: THREE.Mesh;
  private tooltipTex = new Map<string, THREE.CanvasTexture>();
  private beltStrap!: THREE.Mesh;
  private beltTongue!: THREE.Object3D;
  private beltAnchor = new THREE.Vector3(0.3, 0.98, -0.06);
  private buckle = new THREE.Vector3(-0.2, 0.4, 0.28);
  eye = new THREE.Vector3(0, 0.9, 0.52); // central driving position of this car (measured from renders)
  message: (key: string) => void = () => {};
  onMedia: (cmd: string) => void = () => {};
  windowHeld = 0;
  hornHeld = false;
  private clusterT = 0;
  private flashText = ''; private flashT = 0;
  /** Driver messages appear in the instrument cluster (no floating panels in the cabin). */
  flash(text: string, seconds = 3) { this.flashText = text; this.flashT = seconds; this.clusterT = 0; }

  constructor(private car: Vehicle) {
    car.model.add(this.group);
    this.buildCluster();
    this.buildScreenHousing();
    this.buildControls();
    this.buildBelt();
    const tt = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.06), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
    tt.renderOrder = 10; tt.visible = false;
    this.tooltip = tt;
    this.group.add(tt);
  }

  private add(it: Interactable) { this.items.push(it); return it; }
  private faceEye(o: THREE.Object3D) { o.lookAt(this.car.model.localToWorld(this.eye.clone())); }

  // ---------- displays ----------
  private buildCluster() {
    const canvas = document.createElement('canvas');
    canvas.width = 1024; canvas.height = 384;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.22, metalness: 0 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.1275), mat);
    mesh.position.set(0, 0.76, 1.235);
    this.group.add(mesh);
    this.car.model.updateMatrixWorld(true);
    this.faceEye(mesh);
    const hood = new THREE.Mesh(new RoundedBoxGeometry(0.39, 0.16, 0.06, 3, 0.02), softTouch);
    hood.position.z = -0.032;
    mesh.add(hood);
    this.cluster = { canvas, tex, mesh };
  }
  private buildScreenHousing() {
    const { w, h } = this.screenSize;
    const bezel = new THREE.Mesh(new RoundedBoxGeometry(w + 0.024, h + 0.024, 0.03, 3, 0.008), blackPlastic);
    const pos = new THREE.Vector3(-0.385, 0.77, 1.27);
    bezel.position.copy(pos);
    this.group.add(bezel);
    this.screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    this.screenMesh.position.set(0, 0, 0.0155);
    bezel.add(this.screenMesh);
    this.car.model.updateMatrixWorld(true);
    bezel.lookAt(this.car.model.localToWorld(this.eye.clone()));
    // fill to the dash surface so the screen is part of the dashboard, not floating
    const stalk = new THREE.Mesh(new RoundedBoxGeometry(w * 0.7, 0.1, 0.12, 2, 0.02), softTouch);
    stalk.position.set(0, -0.06, -0.06);
    bezel.add(stalk);
  }
  /** Redraw the instrument cluster (15 Hz). */
  updateCluster(dt: number, warnings: string[]) {
    this.clusterT -= dt; this.flashT -= dt;
    if (this.clusterT > 0) return;
    this.clusterT = 1 / 15;
    const c = this.car, st = c.state, g = this.cluster.canvas.getContext('2d')!;
    g.direction = 'rtl';
    g.clearRect(0, 0, 1024, 384);
    const bg = g.createLinearGradient(0, 0, 0, 384); bg.addColorStop(0, '#05080b'); bg.addColorStop(1, '#0d1419');
    g.fillStyle = bg; g.fillRect(0, 0, 1024, 384);
    if (!st.electrics) { if (this.flashT > 0) { g.fillStyle = '#cfe9ec'; g.font = '600 30px Heebo'; g.textAlign = 'center'; g.fillText(this.flashText, 512, 200); } this.cluster.tex.needsUpdate = true; return; }
    const arc = (cx: number, frac: number, color: string, label: string, value: string, unit: string) => {
      g.lineWidth = 16; g.strokeStyle = '#1f2a31'; g.beginPath(); g.arc(cx, 220, 140, Math.PI * 0.8, Math.PI * 2.2); g.stroke();
      g.strokeStyle = color; g.beginPath(); g.arc(cx, 220, 140, Math.PI * 0.8, Math.PI * (0.8 + 1.4 * Math.max(0, Math.min(1, frac)))); g.stroke();
      g.fillStyle = '#e9f1f5'; g.textAlign = 'center'; g.font = '700 92px Heebo'; g.fillText(value, cx, 236);
      g.font = '400 30px Heebo'; g.fillStyle = '#8fa3ad'; g.fillText(unit, cx, 280); g.fillText(label, cx, 330);
    };
    const kmh = Math.abs(c.kmh);
    arc(250, kmh / 200, '#45c6c1', 'מהירות', String(Math.round(kmh)), 'קמ״ש');
    arc(774, c.powertrain.rpm / 7000, c.powertrain.rpm > 6000 ? '#ff5a4a' : '#e7b800', 'סל״ד ×1000', (c.powertrain.rpm / 1000).toFixed(1), '');
    // gear + PRND strip
    g.textAlign = 'center'; g.font = '700 54px Heebo';
    GEAR_LETTER.forEach((L, i) => { g.fillStyle = i === st.gear ? '#ffffff' : '#46555d'; g.fillText(L, 452 + i * 40, 96); });
    if (st.gear === Gear.D) { g.font = '400 26px Heebo'; g.fillStyle = '#8fa3ad'; g.fillText(`הילוך ${c.powertrain.gearIndex}`, 512, 130); }
    // fuel bar
    g.fillStyle = '#1f2a31'; g.fillRect(432, 300, 160, 14); g.fillStyle = st.energy < 0.15 ? '#ff5a4a' : '#45c6c1'; g.fillRect(432 + 160 * (1 - st.energy), 300, 160 * st.energy, 14);
    g.font = '400 24px Heebo'; g.fillStyle = '#8fa3ad'; g.fillText('דלק', 512, 344);
    // tell-tales
    const lamp = (x: number, on: boolean, col: string, txt: string) => { g.fillStyle = on ? col : '#1a2328'; g.font = '700 30px Heebo'; g.fillText(txt, x, 40); };
    lamp(80, st.leftLamp(), '#2fe36b', '◀'); lamp(944, st.rightLamp(), '#2fe36b', '▶');
    lamp(170, st.parkingBrake, '#ff4a3a', '(P)'); lamp(260, !st.belt && st.running, '#ff4a3a', 'חגורה');
    lamp(370, st.lights === Lights.HIGH, '#3a8dff', 'אור גבוה'); lamp(654, st.lights === Lights.LOW, '#2fe36b', 'אורות');
    lamp(760, st.cruise, '#2fe36b', `שיוט ${st.cruiseKmh}`); lamp(860, st.doorDriverOpen, '#ff4a3a', 'דלת');
    if (this.flashT > 0) { g.fillStyle = 'rgba(8,20,24,0.9)'; g.fillRect(332, 160, 360, 60); g.fillStyle = '#ffffff'; g.font = '700 28px Heebo'; g.fillText(this.flashText, 512, 200); }
    else if (warnings.length) { g.fillStyle = '#ffb02e'; g.font = '700 28px Heebo'; g.fillText('⚠ ' + warnings[0], 512, 190); }
    if ((st.power === Power.ACC || st.power === Power.ON) && this.flashT <= 0) { g.fillStyle = '#8fa3ad'; g.font = '400 26px Heebo'; g.fillText(t('press_brake_to_start'), 512, 190); }
    this.cluster.tex.needsUpdate = true;
  }

  // ---------- controls ----------
  private button(id: string, label: string, pos: THREE.Vector3, geo: THREE.BufferGeometry, mat: THREE.Material, face: THREE.Texture | null, parent: THREE.Object3D, onPress: () => void, opts: { hold?: boolean; onRelease?: () => void; faceEye?: boolean } = {}) {
    const zone = new THREE.Group();
    zone.position.copy(pos);
    parent.add(zone);
    if (opts.faceEye !== false) { this.car.model.updateMatrixWorld(true); this.faceEye(zone); }
    else zone.rotation.x = -Math.PI / 2; // armrest switch: press downwards
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.021, 0.012, 28).rotateX(Math.PI / 2), chrome);
    housing.position.z = -0.004;
    zone.add(housing);
    const cap = new THREE.Mesh(geo, mat);
    zone.add(cap);
    if (face) {
      const f = new THREE.Mesh(new THREE.CircleGeometry(0.0145, 24), new THREE.MeshStandardMaterial({ map: face, transparent: true, emissiveMap: face, emissive: 0xffffff, emissiveIntensity: 0.7 }));
      f.position.z = 0.0072;
      cap.add(f);
    }
    return this.add({ id, kind: 'button', label, obj: cap, zone, radius: 0.026, axis: new THREE.Vector3(0, 0, -1), travel: 0.004, depth: 0, latched: false, hold: opts.hold, onPress, onRelease: opts.onRelease });
  }

  private buildControls() {
    this.car.model.updateMatrixWorld(true);
    const c = this.car, st = c.state, kmh = () => c.kmh, brake = () => c.controls.brake;
    const res = (r: { ok: boolean; reason: string }) => { if (r.reason) this.message(r.reason); };
    const capGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.012, 28).rotateX(Math.PI / 2);
    // engine start/stop
    this.button('start', 'התנעה / כיבוי', new THREE.Vector3(-0.235, 0.69, 1.18), capGeo, blackPlastic, labelTex('התנעה', '#ff5a4a'), this.group, () => res(st.pressStart(brake(), kmh())));
    // hazards (red triangle)
    const hz = canvasTex(128, 128, (g) => { g.strokeStyle = '#ff3b30'; g.lineWidth = 12; g.beginPath(); g.moveTo(64, 18); g.lineTo(112, 104); g.lineTo(16, 104); g.closePath(); g.stroke(); });
    this.button('hazard', 'אורות חירום', new THREE.Vector3(-0.385, 0.875, 1.3), capGeo, blackPlastic, hz, this.group, () => st.toggleHazards());
    // light switch
    this.button('lights', 'אורות: כבוי / נמוך / גבוה', new THREE.Vector3(0.235, 0.69, 1.18), capGeo, blackPlastic, labelTex('אורות', '#9fe8ff'), this.group, () => res(st.cycleLights()));
    // electronic parking brake
    this.button('epb', 'בלם חניה', new THREE.Vector3(-0.33, 0.47, 0.47), capGeo, blackPlastic, labelTex('(P)', '#ff5a4a'), this.group, () => res(st.setParkingBrake(!st.parkingBrake)), { faceEye: true });
    // horn: the wheel hub, rotates with the wheel
    const hub = new THREE.Group(); hub.position.set(0, 0, -0.03); hub.rotation.y = Math.PI; this.car.steeringPivot.add(hub);
    this.add({ id: 'horn', kind: 'button', label: 'צופר', obj: new THREE.Object3D(), zone: hub, radius: 0.07, axis: new THREE.Vector3(0, 0, -1), travel: 0.006, depth: 0, hold: true,
      onPress: () => { this.hornHeld = true; st.setHorn(true); }, onRelease: () => { this.hornHeld = false; st.setHorn(false); } });
    // steering-wheel media keys (spokes)
    const small = new THREE.CylinderGeometry(0.009, 0.009, 0.006, 20).rotateX(Math.PI / 2);
    const media: [string, string, number, number, string][] = [['vol_up', 'עוצמה +', 0.085, 0.012, '+'], ['vol_down', 'עוצמה −', 0.085, -0.012, '−'], ['next', 'תחנה הבאה', -0.085, 0.012, '›'], ['prev', 'תחנה קודמת', -0.085, -0.012, '‹']];
    for (const [id, label, x, y, sym] of media) {
      const zone = new THREE.Group(); zone.position.set(x, y, -0.02); this.car.steeringPivot.add(zone);
      zone.rotation.y = Math.PI;
      const cap = new THREE.Mesh(small, blackPlastic); zone.add(cap);
      const f = new THREE.Mesh(new THREE.CircleGeometry(0.008, 16), new THREE.MeshStandardMaterial({ map: labelTex(sym), transparent: true, emissiveMap: labelTex(sym), emissive: 0xffffff, emissiveIntensity: 0.6 }));
      f.position.z = 0.0035; cap.add(f);
      this.add({ id, kind: 'button', label, obj: cap, zone, radius: 0.014, axis: new THREE.Vector3(0, 0, -1), travel: 0.0025, depth: 0, onPress: () => this.onMedia(id) });
    }
    // stalks: indicator (left of column) and wipers (right of column)
    const stalk = (id: string, label: string, side: number, detents: number[], onDetent: (i: number) => boolean, start: number) => {
      const zone = new THREE.Group(); zone.position.set(side * 0.055, 0.63, 1.05); this.group.add(zone);
      const arm = new THREE.Group(); zone.add(arm);
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.011, 0.13, 14).rotateZ(Math.PI / 2), softTouch);
      rod.position.x = side * 0.065; arm.add(rod);
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.03, 16).rotateZ(Math.PI / 2), blackPlastic);
      tip.position.x = side * 0.125; arm.add(tip);
      return this.add({ id, kind: 'lever', label, obj: arm, zone, radius: 0.07, detents, index: start, value: detents[start], leverAxis: new THREE.Vector3(0, 1, 0), onDetent });
    };
    // indicator: up (+) = right, down (−) = left (detents are rotation angles in rad)
    stalk('indicator', 'מחוון: למעלה ימינה, למטה שמאלה', 1, [-0.22, 0, 0.22], (i) => { const r = st.setIndicator(i - 1); res(r); return r.ok; }, 1);
    stalk('wipers', 'מגבים: כבוי / לסירוגין / רגיל / מהיר', -1, [0.18, 0, -0.12, -0.24], (i) => { const r = st.setWipers(i === 0 ? 1 : i === 1 ? 0 : i); res(r); return r.ok; }, 1);
    // gear selector: P R N D along the car's z axis (P furthest forward)
    {
      const zone = new THREE.Group(); zone.position.set(-0.33, 0.43, 0.62); this.group.add(zone);
      const base = new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.05, 0.24, 3, 0.015), softTouch); zone.add(base);
      const gate = canvasTex(128, 256, (g) => { g.fillStyle = '#0c0d0e'; g.fillRect(0, 0, 128, 256); g.fillStyle = '#cfd8dc'; g.font = '700 40px Heebo'; g.textAlign = 'center'; ['P', 'R', 'N', 'D'].forEach((L, i) => g.fillText(L, 92, 52 + i * 56)); g.fillStyle = '#333'; g.fillRect(40, 20, 10, 216); });
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.22), new THREE.MeshStandardMaterial({ map: gate, emissiveMap: gate, emissive: 0xffffff, emissiveIntensity: 0.25 })); plate.rotation.x = -Math.PI / 2; plate.position.y = 0.026; zone.add(plate);
      const lever = new THREE.Group(); zone.add(lever);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.009, 0.09, 12), chrome); stem.position.y = 0.07; lever.add(stem);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.026, 24, 16).scale(1, 1.2, 1.3), new THREE.MeshPhysicalMaterial({ color: 0x18191b, roughness: 0.35, clearcoat: 0.6 })); knob.position.y = 0.125; lever.add(knob);
      this.add({ id: 'gear', kind: 'lever', label: 'בורר הילוכים P R N D', obj: lever, zone, radius: 0.08, detents: [0.075, 0.025, -0.025, -0.075], index: 0, value: 0.075, leverAxis: new THREE.Vector3(0, 0, 1),
        onDetent: (i) => { const r = st.requestGear([Gear.P, Gear.R, Gear.N, Gear.D][i], kmh(), brake()); res(r); return r.ok; } });
    }
    // window switch on the driver door armrest (hold: down = open)
    const door = c.doorL ?? this.group;
    const winZone = new THREE.Vector3(0.79, 0.665, 0.36);
    const wz = door === this.group ? winZone : door.worldToLocal(c.model.localToWorld(winZone.clone()));
    this.button('window', 'חלון: לחיצה ארוכה פותחת/סוגרת', wz, new RoundedBoxGeometry(0.03, 0.012, 0.045, 2, 0.004), blackPlastic, null, door, () => { this.windowHeld = st.windowDriver > 0.5 ? -1 : 1; }, { hold: true, onRelease: () => { this.windowHeld = 0; }, faceEye: false });
    // inner door handle (pull)
    const hz2 = new THREE.Vector3(0.83, 0.65, 0.28);
    const hzl = door === this.group ? hz2 : door.worldToLocal(c.model.localToWorld(hz2.clone()));
    const hzone = new THREE.Group(); hzone.position.copy(hzl); door.add(hzone);
    this.add({ id: 'door', kind: 'handle', label: 'ידית דלת — משיכה', obj: hzone, zone: hzone, radius: 0.06, onPress: () => res(st.setDoor(!st.doorDriverOpen, kmh())) });
  }

  private buildBelt() {
    const anchor = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.08, 0.03, 2, 0.01), blackPlastic);
    anchor.position.copy(this.beltAnchor); this.group.add(anchor);
    const buckle = new THREE.Mesh(new RoundedBoxGeometry(0.035, 0.06, 0.025, 2, 0.008), new THREE.MeshStandardMaterial({ color: 0x8a1c14, roughness: 0.5 }));
    buckle.position.copy(this.buckle); this.group.add(buckle);
    const tongue = new THREE.Group();
    const tm = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.045, 0.004), chrome); tongue.add(tm);
    tongue.position.copy(this.beltAnchor).add(new THREE.Vector3(0, -0.07, 0.02));
    this.group.add(tongue);
    this.beltTongue = tongue;
    this.beltStrap = new THREE.Mesh(new THREE.BufferGeometry(), strapMat);
    this.group.add(this.beltStrap);
    this.add({ id: 'belt', kind: 'belt', label: 'חגורת בטיחות — אחזו ומשכו אל האבזם', obj: tongue, zone: tongue, radius: 0.06 });
    this.updateStrap();
  }
  private updateStrap() {
    const a = this.beltAnchor, b = this.beltTongue.position;
    const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, 0, 0.12 * Math.min(1, a.distanceTo(b) / 0.4)));
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    this.beltStrap.geometry.dispose();
    this.beltStrap.geometry = new THREE.TubeGeometry(curve, 10, 0.012, 4, false).scale(1, 1, 1);
  }

  // ---------- interaction ----------
  private local = new THREE.Vector3();
  private hover: Interactable | null = null;

  /** Fingertip / grab interaction for both hands. Returns ids the hands are holding. */
  update(dt: number, hands: HandInput[], warnings: string[]) {
    const st = this.car.state;
    let hover: Interactable | null = null, hoverD = 1e9;
    for (const it of this.items) {
      if (it.kind === 'button') {
        let depth = 0;
        for (const h of hands) {
          if (!h.tip) continue;
          it.zone.worldToLocal(this.local.copy(h.tip));
          const lateral = Math.hypot(this.local.x, this.local.y);
          const d = this.local.length();
          if (d < 0.12 && d < hoverD) { hoverD = d; hover = it; }
          if (lateral < it.radius * 0.75 && this.local.z < 0.012 && this.local.z > -0.03) depth = Math.max(depth, 0.012 - this.local.z - 0.008);
        }
        it.depth = Math.max(0, Math.min(it.travel!, depth));
        it.obj.position.z = -it.depth;
        const pressed = it.depth >= it.travel! * 0.8;
        if (pressed && !it.latched) { it.latched = true; it.onPress?.(); for (const h of hands) h.haptic(0.4, 25); }
        else if (!pressed && it.latched && it.depth < it.travel! * 0.3) { it.latched = false; it.onRelease?.(); }
      } else if (it.kind === 'lever' || it.kind === 'handle' || it.kind === 'belt') {
        for (const h of hands) {
          if (!h.grip) continue;
          it.zone.worldToLocal(this.local.copy(h.grip));
          const d = it.kind === 'lever' ? this.local.length() : this.local.length();
          if (d < 0.14 && d < hoverD) { hoverD = d; hover = it; }
          if (h.gripping && !it.grabbedBy && d < it.radius) { it.grabbedBy = h.id; it.grabStart = h.grip.clone(); it.valueStart = it.value; h.haptic(0.3, 20); }
          if (!h.gripping && it.grabbedBy === h.id) this.release(it, h);
          if (it.grabbedBy === h.id) this.drag(it, h);
        }
      }
    }
    this.hover = hover;
    this.showTooltip(hover, hoverD);
    // window motor
    if (this.windowHeld) st.setWindow(st.windowDriver + this.windowHeld * dt * 0.35);
    // lever visuals follow state changes made elsewhere (keyboard, recovery)
    for (const it of this.items) if (it.kind === 'lever' && !it.grabbedBy) this.syncLever(it);
    this.updateCluster(dt, warnings);
  }

  private drag(it: Interactable, h: HandInput) {
    const parent = it.zone;
    const p0 = parent.worldToLocal(it.grabStart!.clone()), p1 = parent.worldToLocal(h.grip!.clone());
    if (it.kind === 'lever') {
      if (it.id === 'gear') { it.value = THREE.MathUtils.clamp(it.valueStart! + (p1.z - p0.z), -0.08, 0.08); it.obj.position.z = it.value; it.obj.rotation.x = -it.value * 2; }
      else { const v = THREE.MathUtils.clamp(it.valueStart! + (p1.y - p0.y) * 4, -0.3, 0.3); it.value = v; it.obj.rotation.z = v; }
    } else if (it.kind === 'handle') {
      if (p1.distanceTo(p0) > 0.035) { it.onPress?.(); it.grabbedBy = null; h.haptic(0.6, 40); }
    } else if (it.kind === 'belt') {
      const local = this.group.worldToLocal(h.grip!.clone());
      this.beltTongue.position.copy(local);
      this.updateStrap();
      if (local.distanceTo(this.buckle) < 0.06) { this.car.state.setBelt(true); it.grabbedBy = null; h.haptic(0.9, 60); this.beltTongue.position.copy(this.buckle).add(new THREE.Vector3(0, 0.045, 0)); this.updateStrap(); }
    }
  }
  private release(it: Interactable, h: HandInput) {
    it.grabbedBy = null;
    if (it.kind === 'lever') {
      let best = 0;
      it.detents!.forEach((d, i) => { if (Math.abs(d - it.value!) < Math.abs(it.detents![best] - it.value!)) best = i; });
      if (best !== it.index) { if (it.onDetent!(best)) { it.index = best; h.haptic(0.5, 30); } }
      this.syncLever(it);
    } else if (it.kind === 'belt' && !this.car.state.belt) {
      this.beltTongue.position.copy(this.beltAnchor).add(new THREE.Vector3(0, -0.07, 0.02)); this.updateStrap();
    }
  }
  /** Lever positions mirror VehicleState (so keyboard / auto-cancel move the parts too). */
  private syncLever(it: Interactable) {
    const st = this.car.state;
    if (it.id === 'gear') { it.index = st.gear; it.value = it.detents![st.gear]; it.obj.position.z = it.value; it.obj.rotation.x = -it.value * 2; }
    if (it.id === 'indicator') { it.index = st.indicator + 1; it.value = it.detents![it.index]; it.obj.rotation.z = it.value; }
    if (it.id === 'wipers') { it.index = st.wipers === 1 ? 0 : st.wipers === 0 ? 1 : st.wipers; it.value = it.detents![it.index]; it.obj.rotation.z = it.value; }
  }
  /** Ray / mouse activation of the control under the pointer. */
  activate(it: Interactable) {
    if (it.kind === 'button') { it.onPress?.(); if (it.hold) setTimeout(() => it.onRelease?.(), 250); it.depth = it.travel; }
    else if (it.kind === 'handle') it.onPress?.();
    else if (it.kind === 'belt') { if (this.car.state.belt) { this.car.state.setBelt(false); this.beltTongue.position.copy(this.beltAnchor).add(new THREE.Vector3(0, -0.07, 0.02)); } else { this.car.state.setBelt(true); this.beltTongue.position.copy(this.buckle).add(new THREE.Vector3(0, 0.045, 0)); } this.updateStrap(); }
    else if (it.kind === 'lever') {
      const next = ((it.index ?? 0) + 1) % it.detents!.length;
      if (it.onDetent!(next)) it.index = next;
      this.syncLever(it);
    }
  }
  /** Meshes for ray picking (zones). */
  pickTargets(): { obj: THREE.Object3D; it: Interactable }[] {
    return this.items.map((it) => ({ obj: it.zone, it }));
  }
  private showTooltip(it: Interactable | null, d: number) {
    if (!it || d > 0.12) { this.tooltip.visible = false; return; }
    let tex = this.tooltipTex.get(it.id);
    if (!tex) {
      tex = canvasTex(512, 96, (g) => { g.fillStyle = 'rgba(8,14,18,0.82)'; g.beginPath(); g.roundRect(0, 0, 512, 96, 30); g.fill(); g.fillStyle = '#fff'; g.font = '600 38px Heebo'; g.textAlign = 'center'; g.fillText(it.label, 256, 62); });
      this.tooltipTex.set(it.id, tex);
    }
    const m = this.tooltip.material as THREE.MeshBasicMaterial;
    if (m.map !== tex) { m.map = tex; m.needsUpdate = true; }
    const wp = it.zone.getWorldPosition(new THREE.Vector3());
    this.tooltip.position.copy(this.group.worldToLocal(wp)).add(new THREE.Vector3(0, 0.06, -0.02));
    this.tooltip.scale.set(1.6, 0.6, 1);
    this.tooltip.visible = true;
    this.tooltip.lookAt(this.car.model.localToWorld(this.eye.clone()));
  }
}
