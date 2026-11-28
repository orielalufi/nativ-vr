// Player vehicle: Rapier rigid body + DynamicRayCastVehicleController (4 wheels,
// springs/dampers, tyre friction per surface) driven by the ported Powertrain
// and VehicleState. Physics runs at a fixed 120 Hz; the visual model is
// interpolated between physics states (no frame-rate dependent motion).
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { VehicleState, Gear, Lights } from './vehicleState';
import { Powertrain, SPEC_DEFAULT } from './powertrain';
import { DamageModel } from './damage';

type R = typeof RAPIER_NS;

export interface Controls { throttle: number; brake: number; steerDeg: number; handbrake: number }

/** Grip per surface: [dry, wet factor]. Game design values (documented), not tyre lab data. */
export const SURFACES: Record<string, [number, number]> = {
  asphalt: [1.0, 0.68], marking: [0.92, 0.5], sidewalk: [0.85, 0.65], gravel: [0.62, 0.5], dirt: [0.55, 0.42], curb: [0.85, 0.65],
};

const WHEELS = [
  { name: 'WheelFrontL', front: true }, { name: 'WheelFrontR', front: true },
  { name: 'WheelRearL', front: false }, { name: 'WheelRearR', front: false },
];

export class Vehicle {
  state = new VehicleState();
  powertrain = new Powertrain(SPEC_DEFAULT, this.state);
  controls: Controls = { throttle: 0, brake: 0, steerDeg: 0, handbrake: 0 };
  body!: RAPIER_NS.RigidBody;
  vc!: RAPIER_NS.DynamicRayCastVehicleController;
  root = new THREE.Group(); // interpolated visual transform
  model!: THREE.Object3D;
  wheelPivots: { steer: THREE.Object3D; spin: THREE.Object3D; front: boolean; baseY: number }[] = [];
  steeringPivot = new THREE.Object3D();
  steeringAxis = new THREE.Vector3(0, 0, 1);
  doorL?: THREE.Object3D;
  doorLRest = new THREE.Quaternion();
  pedalAccel?: THREE.Object3D;
  pedalBrake?: THREE.Object3D;
  wipers?: THREE.Object3D;
  windshield?: THREE.Mesh;
  paintMats: THREE.MeshPhysicalMaterial[] = [];
  headLights: THREE.SpotLight[] = [];
  headMat?: THREE.MeshStandardMaterial;
  brakeMat?: THREE.MeshStandardMaterial;
  signalMat?: THREE.MeshStandardMaterial;
  damage!: DamageModel;
  wetness = 0;
  maxSteerDeg = 34;
  lockDeg = 450;
  speedMs = 0;
  readonly radius = 0.384;
  readonly mass = 1380;
  private prev = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private curr = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private wheelSpin = [0, 0, 0, 0];
  private doorAngle = 0;
  private wiperPhase = 0;
  wiperAngle = 0;

  colliders: RAPIER_NS.Collider[] = [];
  mirrorBroken?: (side: 'l' | 'r' | null) => void;
  slip = 0;
  constructor(public RAPIER: R, public world: RAPIER_NS.World) {}

  get kmh() { return this.speedMs * 3.6; }

  /** Builds the physics body and binds the GLB model's parts. */
  init(gltfScene: THREE.Object3D, start: THREE.Vector3, yaw: number) {
    const R = this.RAPIER;
    const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    // explicit mass, low centre of mass and box inertia (stable, documented)
    const desc = R.RigidBodyDesc.dynamic().setTranslation(start.x, start.y + 0.05, start.z)
      .setRotation(rot).setCanSleep(false).setCcdEnabled(true)
      .setAdditionalMassProperties(this.mass, { x: 0, y: 0.48, z: 0.1 }, { x: 1850, y: 2300, z: 600 }, { x: 0, y: 0, z: 0, w: 1 });
    this.body = this.world.createRigidBody(desc);
    this.body.setLinearDamping(0.0);
    this.body.setAngularDamping(0.25);
    const lower = R.ColliderDesc.cuboid(0.93, 0.28, 2.1).setTranslation(0, 0.5, 0.2).setDensity(0).setFriction(0.5).setRestitution(0.05)
      .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(400);
    const cabin = R.ColliderDesc.cuboid(0.75, 0.2, 1.05).setTranslation(0, 0.95, -0.1).setDensity(0).setFriction(0.4)
      .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(400);
    this.colliders.push(this.world.createCollider(lower, this.body), this.world.createCollider(cabin, this.body));
    this.vc = this.world.createVehicleController(this.body);
    this.vc.indexUpAxis = 1;
    this.vc.setIndexForwardAxis = 2;
    const rest = 0.22;
    for (const w of WHEELS) {
      const n = gltfScene.getObjectByName(w.name)!;
      const wp = new THREE.Vector3();
      n.getWorldPosition(wp);
      const i = this.vc.numWheels();
      this.vc.addWheel({ x: wp.x, y: wp.y + rest * 0.6, z: wp.z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, rest, this.radius);
      this.vc.setWheelSuspensionStiffness(i, 38);
      this.vc.setWheelSuspensionCompression(i, 4.2);
      this.vc.setWheelSuspensionRelaxation(i, 3.4);
      this.vc.setWheelMaxSuspensionTravel(i, 0.18);
      this.vc.setWheelMaxSuspensionForce(i, 30000);
      this.vc.setWheelFrictionSlip(i, 2.2);
      this.vc.setWheelSideFrictionStiffness(i, 1.0);
    }
    this.bindModel(gltfScene);
    this.snapshot();
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
  }

  private bindModel(scene: THREE.Object3D) {
    this.model = scene;
    this.root.add(scene);
    scene.updateMatrixWorld(true);
    // wheels: steer pivot (Y) -> spin pivot (X) -> original nodes (rim, disc, calipers stay on steer)
    for (const w of WHEELS) {
      const n = scene.getObjectByName(w.name)!;
      const c = new THREE.Vector3();
      new THREE.Box3().setFromObject(n).getCenter(c);
      const steer = new THREE.Object3D();
      steer.position.copy(c);
      scene.add(steer);
      const spin = new THREE.Object3D();
      steer.add(spin);
      const parts = [n, scene.getObjectByName(w.name + 'Rim'), scene.getObjectByName(w.name + 'BrakeDisc')].filter(Boolean) as THREE.Object3D[];
      for (const p of parts) spin.attach(p);
      const pad = scene.getObjectByName(w.name + 'BrakePad');
      if (pad) steer.attach(pad);
      this.wheelPivots.push({ steer, spin, front: w.front, baseY: c.y });
    }
    // steering wheel: rotate around its column axis
    const sw = scene.getObjectByName('InteriorSteeringWheel01');
    if (sw) {
      const box = new THREE.Box3();
      const parts = ['InteriorSteeringWheel01', 'InteriorSteeringWheel02', 'InteriorSteeringWheel03', 'InteriorSteeringWheel04', 'InteriorSteeringHandleL', 'InteriorSteeringHandleR', 'InteriorSteeringEmblem']
        .map((n) => scene.getObjectByName(n)).filter(Boolean) as THREE.Object3D[];
      for (const p of parts) box.expandByObject(p);
      const c = box.getCenter(new THREE.Vector3());
      const q = new THREE.Quaternion();
      sw.getWorldQuaternion(q);
      this.steeringAxis.set(0, 0, 1).applyQuaternion(q).normalize();
      this.steeringPivot.position.copy(c);
      this.steeringPivot.quaternion.copy(q);
      scene.add(this.steeringPivot);
      for (const p of parts) this.steeringPivot.attach(p);
    }
    this.doorL = scene.getObjectByName('BodyDoorLColor1') ?? undefined;
    if (this.doorL) this.doorLRest.copy(this.doorL.quaternion);
    this.pedalAccel = scene.getObjectByName('InteriorPedalAccel') ?? undefined;
    this.pedalBrake = scene.getObjectByName('InteriorPedalBrake') ?? undefined;
    this.wipers = scene.getObjectByName('BodyWindshieldWipers') ?? undefined;
    this.windshield = (scene.getObjectByName('BodyWindshield') as THREE.Mesh) ?? undefined;
    scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m || !(o as THREE.Mesh).isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      if (m.name?.startsWith('Paint')) this.paintMats.push(m as THREE.MeshPhysicalMaterial);
      if (m.name === 'Headlight') this.headMat = m;
      if (m.name === 'Brakelight') this.brakeMat = m;
      if (m.name === 'Signallight') this.signalMat = m;
      if (m.name === 'License') this.applyIsraeliPlate(m);
    });
    for (const x of [-0.62, 0.62]) {
      const s = new THREE.SpotLight(0xfff3e0, 0, 60, 0.42, 0.55, 1.6);
      s.position.set(x, 0.66, 2.15);
      s.target.position.set(x * 1.2, 0.0, 14);
      this.root.add(s, s.target);
      this.headLights.push(s);
    }
    this.damage = new DamageModel(this, scene);
    this.damage.rememberMirrors();
  }

  /** Fictional yellow Israeli-style plate (no real registration). */
  private applyIsraeliPlate(m: THREE.MeshStandardMaterial) {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 220;
    const g = c.getContext('2d')!;
    g.fillStyle = '#f5c400'; g.fillRect(0, 0, 1024, 220);
    g.strokeStyle = '#111'; g.lineWidth = 10; g.strokeRect(6, 6, 1012, 208);
    g.fillStyle = '#1446a0'; g.fillRect(12, 12, 120, 196);
    g.fillStyle = '#fff'; g.font = '600 46px Heebo'; g.textAlign = 'center'; g.fillText('IL', 72, 175);
    g.fillStyle = '#111'; g.font = '700 150px Heebo'; g.textAlign = 'center'; g.fillText('35-842-07', 575, 170);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    m.map = tex;
    m.color.set(0xffffff);
    m.needsUpdate = true;
  }

  setPaint(hex: number) { for (const m of this.paintMats) { if (m.name.startsWith('Paint 1')) m.color.set(hex); } }

  private snapshot() {
    const t = this.body.translation(), r = this.body.rotation();
    this.curr.p.set(t.x, t.y, t.z);
    this.curr.q.set(r.x, r.y, r.z, r.w);
  }

  /** One fixed physics step (dt = 1/120). */
  step(dt: number, surfaceOf: (c: RAPIER_NS.Collider | null, p: { x: number; z: number } | null) => string) {
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
    const c = this.controls, st = this.state;
    let throttle = c.throttle;
    if (c.brake > 0.25) throttle = 0; // brake override policy
    const lv = this.body.linvel();
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.curr.q);
    this.speedMs = lv.x * fwd.x + lv.y * fwd.y + lv.z * fwd.z;
    st.update(dt, c.steerDeg);
    st.notifyBrake(c.brake);
    const axle = this.powertrain.update(dt, throttle, c.brake, this.speedMs) * this.damage.powerFactor();
    const steer = THREE.MathUtils.degToRad((c.steerDeg / this.lockDeg) * this.maxSteerDeg + this.damage.alignmentPullDeg());
    const pLock = st.gear === Gear.P;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      this.vc.setWheelSteering(i, front ? -steer : 0);
      this.vc.setWheelEngineForce(i, front ? axle * 0.5 / this.radius : 0);
      let brake = c.brake * (front ? 34 : 18);
      if (!front && (st.parkingBrake || c.handbrake > 0.5)) brake += 40;
      if (pLock && front) brake += 60;
      // ABS-like modulation: no locked wheels under hard braking on wet roads
      if (brake > 0 && Math.abs(this.speedMs) > 3 && this.vc.wheelIsInContact(i)) {
        const side = Math.abs(this.vc.wheelSideImpulse(i) ?? 0);
        if (side > 40) brake *= 0.75;
      }
      this.vc.setWheelBrake(i, brake);
      const surf = surfaceOf(this.vc.wheelGroundObject(i), this.vc.wheelContactPoint(i));
      const g = SURFACES[surf] ?? SURFACES.asphalt;
      const mu = g[0] * (1 + (g[1] - 1) * this.wetness);
      this.vc.setWheelFrictionSlip(i, 2.2 * mu);
      this.vc.setWheelSideFrictionStiffness(i, 0.9 * mu + 0.1);
    }
    // aero drag + rolling resistance
    const v = new THREE.Vector3(lv.x, lv.y, lv.z);
    const drag = v.clone().multiplyScalar(-0.5 * 1.2 * 0.62 * v.length() - 0.012 * this.mass * 9.81 * (v.length() > 0.3 ? 1 / v.length() : 0));
    this.body.applyImpulse({ x: drag.x * dt, y: drag.y * dt, z: drag.z * dt }, true);
    // low-speed hold: a held car must not creep downhill
    if ((c.brake > 0.6 || st.parkingBrake || pLock) && Math.abs(this.speedMs) < 0.25 && c.throttle < 0.05) {
      this.body.setLinvel({ x: lv.x * 0.6, y: lv.y, z: lv.z * 0.6 }, true);
    }
    this.vc.updateVehicle(dt);
    let slip = 0;
    for (let i = 0; i < 4; i++) { this.wheelSpin[i] = this.vc.wheelRotation(i) ?? 0; if (this.vc.wheelIsInContact(i)) slip = Math.max(slip, Math.abs(this.vc.wheelSideImpulse(i) ?? 0) / 220); }
    this.slip = slip;
    this.snapshot();
  }

  /** Render-time interpolation + parts animation. alpha in [0,1]. */
  render(alpha: number, dt: number) {
    this.root.position.lerpVectors(this.prev.p, this.curr.p, alpha);
    this.root.quaternion.slerpQuaternions(this.prev.q, this.curr.q, alpha);
    const steer = (this.controls.steerDeg / this.lockDeg) * this.maxSteerDeg;
    for (let i = 0; i < this.wheelPivots.length; i++) {
      const wp = this.wheelPivots[i];
      wp.steer.rotation.y = wp.front ? THREE.MathUtils.degToRad(steer) : 0;
      wp.spin.rotation.x = this.wheelSpin[i];
      const len = this.vc.wheelSuspensionLength(i) ?? 0.22;
      wp.steer.position.y = wp.baseY + (0.22 * 0.6 - len) + 0.0;
    }
    // +steerDeg = clockwise as seen by the driver (right turn); local +Z points away from the driver
    this.steeringPivot.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(this.controls.steerDeg));
    this.steeringPivot.quaternion.premultiply(this.steerBaseQ());
    if (this.pedalAccel) this.pedalAccel.rotation.x = -this.controls.throttle * 0.35;
    if (this.pedalBrake) this.pedalBrake.rotation.x = -this.controls.brake * 0.3;
    const st = this.state;
    this.doorAngle += ((st.doorDriverOpen ? 1 : 0) - this.doorAngle) * Math.min(1, dt * 3);
    if (this.doorL) this.doorL.quaternion.copy(this.doorLRest).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.doorAngle * 1.1));
    // wipers: sweep at the selected rate; angle exported for the windshield rain shader
    const rate = [0, 0.35, 0.9, 1.5][st.wipers];
    if (rate > 0 || this.wiperPhase > 0.001) this.wiperPhase = (this.wiperPhase + dt * Math.max(rate, 1.2)) % 1;
    this.wiperAngle = rate > 0 || this.wiperPhase > 0.001 ? Math.sin(this.wiperPhase * Math.PI) * 1.65 : 0;
    if (this.wipers) this.wipers.rotation.z = -this.wiperAngle * 0.55;
    const headOn = st.lights >= Lights.LOW;
    const high = st.lights === Lights.HIGH;
    for (let i = 0; i < 2; i++) {
      const broken = this.damage.headlightBroken(i === 0 ? 'l' : 'r');
      this.headLights[i].intensity = headOn && !broken ? (high ? 160 : 70) : 0;
      this.headLights[i].distance = high ? 90 : 50;
      this.headLights[i].target.position.y = high ? 0.6 : 0;
    }
    if (this.headMat) { this.headMat.emissive?.set(0xfff6e8); this.headMat.emissiveIntensity = headOn ? 3 : 0.05; }
    if (this.brakeMat) { this.brakeMat.emissive?.set(0xff1a10); this.brakeMat.emissiveIntensity = this.controls.brake > 0.05 && st.electrics ? 5 : headOn ? 1.2 : 0.1; }
    if (this.signalMat) { this.signalMat.emissive?.set(0xff8a00); this.signalMat.emissiveIntensity = st.leftLamp() || st.rightLamp() ? 5 : 0; }
    this.damage.update(dt);
  }

  private _steerBase?: THREE.Quaternion;
  private steerBaseQ() {
    if (!this._steerBase) this._steerBase = this.steeringPivot.quaternion.clone();
    return this._steerBase;
  }

  teleport(p: THREE.Vector3, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x: p.x, y: p.y + 0.3, z: p.z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.snapshot();
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
  }

  /** Contact-force events -> local damage (point + direction from the contact manifold). */
  handleContacts(q: RAPIER_NS.EventQueue) {
    const mine = new Set(this.colliders.map((c) => c.handle));
    q.drainContactForceEvents((e) => {
      const h1 = e.collider1(), h2 = e.collider2();
      if (!mine.has(h1) && !mine.has(h2)) return;
      const other = this.world.getCollider(mine.has(h1) ? h2 : h1);
      const self = this.world.getCollider(mine.has(h1) ? h1 : h2);
      if (!other || !self) return;
      if (this.colliders.includes(other)) return;
      let pt: THREE.Vector3 | null = null; let n: THREE.Vector3 | null = null;
      this.world.contactPair(self, other, (m, flipped) => {
        if (m.numSolverContacts() > 0) { const c = m.solverContactPoint(0); pt = new THREE.Vector3(c.x, c.y, c.z); const nn = m.normal(); n = new THREE.Vector3(nn.x, nn.y, nn.z).multiplyScalar(flipped ? -1 : 1); }
      });
      if (!pt || !n) return;
      const lv = this.body.linvel();
      const v = new THREE.Vector3(lv.x, lv.y, lv.z);
      const nn = n as THREE.Vector3;
      // n points from self to other; the dent goes opposite (into the car)
      const tangential = v.clone().sub(nn.clone().multiplyScalar(v.dot(nn))).length();
      this.damage.impact(pt, nn.clone().negate(), e.totalForceMagnitude(), tangential);
      this.onImpact?.(e.totalForceMagnitude(), pt, other);
    });
  }
  onImpact?: (force: number, p: THREE.Vector3, other: RAPIER_NS.Collider) => void;

  /** Upside down, wedged, or not moving with all wheels off the ground. */
  isStuck(): boolean {
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.curr.q);
    let contact = 0;
    for (let i = 0; i < 4; i++) if (this.vc.wheelIsInContact(i)) contact++;
    return up.y < 0.35 || contact === 0;
  }
  get position() { return this.curr.p; }
  get quaternion() { return this.curr.q; }
}
