// XR rig + input router.
//  Rig: child of the car, so the seated user moves with the car (no forced
//  camera motion). Recenter puts the current head pose at the seat eye point
//  and aligns yaw with the car (+ seat height / forward settings).
//  Steering (מצב סימולטור): grab the rim with grip; each hand keeps its own
//  reference so one/two-hand driving, regrip and hand switching never jump;
//  without hands the wheel self-centres with speed. מצב נוח: left stick
//  steers, speed-sensitive. Pedals: right trigger = gas, left = brake.
//  Safety: tracking loss -> wheel held, throttle cut, gentle braking; trigger
//  must be released after menus before gas is accepted.
import * as THREE from 'three';
import { XRHandModelFactory } from 'three/examples/jsm/webxr/XRHandModelFactory.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PosedHand, handMaterial } from './hands';
import type { Vehicle } from '../vehicle/vehicle';
import type { HandInput } from '../vehicle/cockpit';
import type { Settings } from '../core/settings';
import { url } from '../core/assets';

export type Side = 'left' | 'right';
interface HandState {
  side: Side; index: number; source: XRInputSource | null; grip: THREE.Group; ray: THREE.Group; tracked: THREE.Group;
  posed: PosedHand; trigger: number; squeeze: number; stick: THREE.Vector2; btn: boolean[]; prevBtn: boolean[];
  lostT: number; onWheel: boolean; isHand: boolean; uiLock: boolean;
  wheel: { rimAngle0: number; lastPhi: number; acc: number; ref: number } | null;
}

export class SteeringWheel {
  angle = 0; // degrees, + clockwise (right)
  center = new THREE.Vector3(); u = new THREE.Vector3(); v = new THREE.Vector3(); a = new THREE.Vector3(); // car-local frame
  radius = 0.148;
  constructor(private car: Vehicle) {
    const p = car.steeringPivot;
    this.center.copy(p.position);
    const q = p.quaternion.clone();
    // the pivot's local +Z points away from the driver; u = 12 o'clock, v = 3 o'clock as seen by the driver
    this.a.set(0, 0, -1).applyQuaternion(q);
    this.u.set(0, 1, 0).applyQuaternion(q);
    this.v.crossVectors(this.u, this.a).normalize();
  }
  /** Hand angle on the wheel plane (rad, clockwise from 12 o'clock) and distance to the rim. */
  measure(worldP: THREE.Vector3) {
    const l = this.car.model.worldToLocal(worldP.clone()).sub(this.center);
    const plane = l.dot(this.a);
    const inPlane = l.clone().addScaledVector(this.a, -plane);
    const phi = Math.atan2(inPlane.dot(this.v), inPlane.dot(this.u));
    return { phi, rimDist: Math.hypot(inPlane.length() - this.radius, plane) };
  }
  /** World frame for a hand gripping the rim at wheel-relative angle `rim` (rad). */
  handFrame(rim: number, side: Side, out: THREE.Object3D) {
    const ang = rim + THREE.MathUtils.degToRad(this.angle);
    const radial = this.u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(this.v, Math.sin(ang));
    const cw = this.u.clone().multiplyScalar(-Math.sin(ang)).addScaledVector(this.v, Math.cos(ang)); // clockwise tangent
    const zAxis = (side === 'right' ? cw.clone().negate() : cw.clone()).negate(); // grip -Z runs along the rim toward 12 o'clock on each side
    const xAxis = side === 'right' ? radial.clone() : radial.clone().negate();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
    xAxis.crossVectors(yAxis, zAxis).normalize();
    const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const pos = this.center.clone().addScaledVector(radial, this.radius).addScaledVector(this.a, 0.012);
    m.setPosition(pos);
    m.premultiply(this.car.model.matrixWorld);
    m.decompose(out.position, out.quaternion, out.scale);
  }
}

export class XRControls {
  rig = new THREE.Group();
  hands: Record<Side, HandState>;
  wheel: SteeringWheel;
  throttle = 0; brake = 0; handbrake = 0;
  stickSteer = 0;
  messages: string[] = [];
  triggerGate = false;
  rayHit: ((origin: THREE.Vector3, dir: THREE.Vector3, click: boolean, side: Side) => boolean) | null = null;
  onButton: (side: Side, button: number) => void = () => {};
  private rayLine: Record<Side, THREE.Line>;
  eye = new THREE.Vector3(0, 0.9, 0.52);
  trackingLost = false;

  constructor(private renderer: THREE.WebGLRenderer, public camera: THREE.PerspectiveCamera, private car: Vehicle, handGLB: Record<Side, GLTF>, private settings: Settings) {
    car.root.add(this.rig);
    this.rig.add(camera);
    this.wheel = new SteeringWheel(car);
    const factory = new XRHandModelFactory();
    factory.setPath(url('assets/models/generic-hand/'));
    const mk = (side: Side, index: number): HandState => {
      const grip = renderer.xr.getControllerGrip(index), ray = renderer.xr.getController(index), tracked = renderer.xr.getHand(index);
      tracked.add(factory.createHandModel(tracked, 'mesh'));
      this.rig.add(grip, ray, tracked);
      const posed = new PosedHand(handGLB[side], side, handMaterial(settings.handsSkin));
      car.root.parent!.add(posed.root); // positioned in world each frame
      return { side, index, source: null, grip, ray, tracked, posed, trigger: 0, squeeze: 0, stick: new THREE.Vector2(), btn: [], prevBtn: [], lostT: 0, onWheel: false, isHand: false, uiLock: false, wheel: null };
    };
    this.hands = { left: mk('left', 0), right: mk('right', 1) };
    // controllers report their handedness on connect (index order is not guaranteed)
    for (const i of [0, 1]) {
      const ray = renderer.xr.getController(i);
      ray.addEventListener('connected', (e: { data: XRInputSource }) => {
        const side = (e.data.handedness === 'left' ? 'left' : 'right') as Side;
        const h = this.hands[side];
        if (h.index !== i) { // swap the XR spaces so hands[side] always reads its own controller
          const other = this.hands[side === 'left' ? 'right' : 'left'];
          [h.grip, other.grip] = [other.grip, h.grip];
          [h.ray, other.ray] = [other.ray, h.ray];
          [h.tracked, other.tracked] = [other.tracked, h.tracked];
          [h.index, other.index] = [other.index, h.index];
          [other.source, h.source] = [h.source, null];
          h.ray.add(this.rayLine[side]); other.ray.add(this.rayLine[side === 'left' ? 'right' : 'left']);
        }
        h.source = e.data; h.isHand = !!e.data.hand;
      });
      ray.addEventListener('disconnected', () => { for (const s of ['left', 'right'] as Side[]) if (this.hands[s].index === i) { this.hands[s].source = null; this.release(this.hands[s]); } });
    }
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x9ff3ee, transparent: true, opacity: 0.7 });
    this.rayLine = { left: new THREE.Line(lineGeo, lineMat), right: new THREE.Line(lineGeo, lineMat) };
    this.hands.left.ray.add(this.rayLine.left); this.hands.right.ray.add(this.rayLine.right);
    renderer.xr.addEventListener('sessionstart', () => setTimeout(() => this.recenter(), 400));
  }

  setHandsMaterial(kind: 'glove' | 'skin') { for (const s of ['left', 'right'] as Side[]) this.hands[s].posed.mesh.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).material = handMaterial(kind); }); }

  /** Move the head + controller spaces to another parent (showroom menu <-> car seat). */
  mountTo(parent: THREE.Object3D) {
    if (this.camera.parent === parent) return;
    parent.add(this.camera);
    for (const s of ['left', 'right'] as Side[]) { const h = this.hands[s]; parent.add(h.grip, h.ray, h.tracked); }
  }
  /** Place the current head pose at the seat eye point, facing the car's forward (+Z). */
  recenter() {
    const cam = this.camera;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion); f.y = 0;
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    const psi = -Math.atan2(f.x, f.z);
    this.rig.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), psi);
    const eye = this.eye.clone().add(new THREE.Vector3(0, this.settings.seatHeight, this.settings.seatForward));
    const head = cam.position.clone().applyQuaternion(this.rig.quaternion);
    if (!this.renderer.xr.isPresenting) head.set(0, 0, 0);
    this.rig.position.copy(eye.sub(head));
    this.messages.push('recentered');
  }

  private release(h: HandState) { if (h.wheel) { h.wheel = null; this.rereference(); } h.onWheel = false; }
  private rereference() { for (const s of ['left', 'right'] as Side[]) { const w = this.hands[s].wheel; if (w) { w.ref = this.wheel.angle; w.acc = 0; } } }
  haptic(side: Side, v: number, ms: number) {
    if (!this.settings.haptics) return;
    const act = this.hands[side].source?.gamepad?.hapticActuators?.[0] as unknown as { pulse?: (v: number, ms: number) => void } | undefined;
    act?.pulse?.(v, ms);
  }
  cockpitHands(): HandInput[] {
    return (['left', 'right'] as Side[]).map((s) => {
      const h = this.hands[s];
      const present = this.renderer.xr.isPresenting && (h.isHand ? h.tracked.visible : h.grip.visible);
      if (!present) return { id: s, tip: null, grip: null, gripping: false, haptic: () => {} };
      let tip: THREE.Vector3, grip: THREE.Vector3;
      if (h.isHand) {
        const j = (h.tracked as unknown as { joints: Record<string, THREE.Object3D> }).joints;
        tip = (j['index-finger-tip']?.getWorldPosition(new THREE.Vector3())) ?? new THREE.Vector3();
        grip = (j['middle-finger-metacarpal']?.getWorldPosition(new THREE.Vector3())) ?? new THREE.Vector3();
      } else { tip = h.posed.indexTip.clone(); grip = h.grip.getWorldPosition(new THREE.Vector3()); }
      return { id: s, tip: h.onWheel ? null : tip, grip: h.onWheel ? null : grip, gripping: h.squeeze > 0.6 && !h.onWheel, haptic: (v, ms) => this.haptic(s, v, ms) };
    });
  }

  update(dt: number, kmh: number, frameHasPose: boolean) {
    const presenting = this.renderer.xr.isPresenting;
    this.trackingLost = presenting && !frameHasPose;
    let anyLost = false;
    for (const s of ['left', 'right'] as Side[]) {
      const h = this.hands[s];
      const gp = h.source?.gamepad;
      h.prevBtn = h.btn;
      h.btn = gp ? gp.buttons.map((b) => b.pressed) : [];
      h.trigger = gp?.buttons[0]?.value ?? 0;
      h.squeeze = gp?.buttons[1]?.value ?? 0;
      h.stick.set(gp?.axes[2] ?? 0, gp?.axes[3] ?? 0);
      if (h.isHand && presenting) {
        const j = (h.tracked as unknown as { joints: Record<string, THREE.Object3D> }).joints;
        const w = j['wrist'], tips = ['index-finger-tip', 'middle-finger-tip', 'ring-finger-tip'].map((n) => j[n]);
        if (w && tips.every(Boolean)) {
          const wp = w.getWorldPosition(new THREE.Vector3());
          const curl = tips.reduce((acc, t) => acc + t!.getWorldPosition(new THREE.Vector3()).distanceTo(wp), 0) / 3;
          h.squeeze = curl < 0.09 ? 1 : 0;
          const pinch = j['thumb-tip'].getWorldPosition(new THREE.Vector3()).distanceTo(j['index-finger-tip'].getWorldPosition(new THREE.Vector3()));
          h.trigger = pinch < 0.02 ? 1 : 0;
        }
      }
      for (let b = 0; b < h.btn.length; b++) if (h.btn[b] && !h.prevBtn[b]) this.onButton(s, b);
      const visible = h.isHand ? h.tracked.visible : h.grip.visible;
      if (presenting && h.source && !visible) { h.lostT += dt; if (h.lostT > 0.25) { anyLost = true; this.release(h); } } else h.lostT = 0;
    }
    // ----- steering -----
    const sens = this.settings.steerSensitivity;
    const lock = this.car.lockDeg;
    if (this.settings.steerMode === 'sim' && presenting) {
      for (const s of ['left', 'right'] as Side[]) {
        const h = this.hands[s];
        const gripPos = h.isHand ? ((h.tracked as unknown as { joints: Record<string, THREE.Object3D> }).joints['middle-finger-metacarpal']?.getWorldPosition(new THREE.Vector3()) ?? null) : h.grip.getWorldPosition(new THREE.Vector3());
        if (!gripPos) continue;
        const m = this.wheel.measure(gripPos);
        if (!h.wheel && h.squeeze > 0.6 && m.rimDist < 0.075 && !(h.posed.root.userData.busy)) {
          h.wheel = { rimAngle0: m.phi - THREE.MathUtils.degToRad(this.wheel.angle), lastPhi: m.phi, acc: 0, ref: this.wheel.angle };
          h.onWheel = true; this.rereference(); this.haptic(s, 0.35, 30);
        } else if (h.wheel && h.squeeze < 0.4) this.release(h);
        if (h.wheel) {
          let d = m.phi - h.wheel.lastPhi;
          if (d > Math.PI) d -= Math.PI * 2; else if (d < -Math.PI) d += Math.PI * 2;
          h.wheel.acc += d; h.wheel.lastPhi = m.phi;
          // a hand pulled far off the rim lets go (natural regrip)
          if (m.rimDist > 0.2) this.release(h);
        }
      }
      const grips = (['left', 'right'] as Side[]).map((s) => this.hands[s].wheel).filter(Boolean) as NonNullable<HandState['wheel']>[];
      if (grips.length) {
        const target = grips.reduce((acc, g) => acc + g.ref + THREE.MathUtils.radToDeg(g.acc) * sens, 0) / grips.length;
        const maxStep = 1080 * dt;
        this.wheel.angle += THREE.MathUtils.clamp(target - this.wheel.angle, -maxStep, maxStep);
      } else this.selfCenter(dt, kmh);
    } else if (this.settings.steerMode === 'comfort' && presenting) {
      const x = this.hands.left.stick.x;
      const target = Math.sign(x) * Math.pow(Math.abs(x), 1.4) * lock * (1 / (1 + Math.abs(kmh) / 55)) * sens;
      this.wheel.angle += (target - this.wheel.angle) * Math.min(1, dt * 5);
    } else if (!presenting) {
      const target = this.stickSteer * lock * (1 / (1 + Math.abs(kmh) / 70)) * sens;
      if (Math.abs(this.stickSteer) > 0.01) this.wheel.angle += (target - this.wheel.angle) * Math.min(1, dt * 4);
      else this.selfCenter(dt, kmh);
    }
    this.wheel.angle = THREE.MathUtils.clamp(this.wheel.angle, -lock, lock);
    // ----- pedals -----
    if (presenting) {
      const r = this.hands.right, l = this.hands.left;
      this.throttle = r.uiLock || r.isHand ? 0 : r.trigger;
      this.brake = l.uiLock || l.isHand ? 0 : l.trigger;
      if (this.triggerGate) { if (r.trigger < 0.05) this.triggerGate = false; this.throttle = 0; }
    }
    if (anyLost || this.trackingLost) { this.throttle = 0; this.brake = Math.max(this.brake, 0.35); if (anyLost) this.messages.push('controller_lost'); }
    // ----- hand visuals + rays -----
    for (const s of ['left', 'right'] as Side[]) {
      const h = this.hands[s];
      const showPosed = presenting && !h.isHand && h.grip.visible;
      h.posed.root.visible = showPosed;
      this.rayLine[s].visible = false;
      if (!showPosed) continue;
      if (h.wheel) { this.wheel.handFrame(h.wheel.rimAngle0, s, h.posed.root); h.posed.setPose('wheel'); }
      else {
        h.grip.getWorldPosition(h.posed.root.position); h.grip.getWorldQuaternion(h.posed.root.quaternion);
        const touchTrig = h.source?.gamepad?.buttons[0]?.touched;
        if (h.squeeze > 0.6) h.posed.setPose('fist');
        else if (!touchTrig) h.posed.setPose('point');
        else { h.posed.setPose('grip'); h.posed.setIndexCurl(h.trigger); }
      }
      h.posed.update(dt);
    }
    // controller rays for UI (only when the hand is free)
    for (const s of ['left', 'right'] as Side[]) {
      const h = this.hands[s];
      if (!presenting || h.wheel || !h.ray.visible || !this.rayHit) { h.uiLock = false; continue; }
      const o = h.ray.getWorldPosition(new THREE.Vector3());
      const d = new THREE.Vector3(0, 0, -1).applyQuaternion(h.ray.getWorldQuaternion(new THREE.Quaternion()));
      const click = h.trigger > 0.7 && !(h.prevBtn[0]);
      const hit = this.rayHit(o, d, click, s);
      h.uiLock = hit;
      this.rayLine[s].visible = hit;
      if (hit && click) { this.haptic(s, 0.2, 15); this.triggerGate = true; }
    }
  }
  private selfCenter(dt: number, kmh: number) {
    const rate = Math.min(520, 20 + Math.abs(kmh) * 7);
    const a = this.wheel.angle;
    this.wheel.angle -= Math.sign(a) * Math.min(Math.abs(a), rate * dt);
  }
}
