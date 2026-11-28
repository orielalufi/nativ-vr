// Local damage. Contacts are classified into zones in car space; effects stay
// where the contact happened:
//  * dents  — body vertices near the contact are pushed in along the impact
//             direction (smooth falloff); hood buckles on frontal hits;
//  * scratches — up to 24 segments that follow the contact path while
//             scraping, rendered by the paint shader (bare metal + primer);
//  * lights — per-side headlight / tail-light breakage (emission off on that
//             side only, glass darkened), the matching headlight beam is off;
//  * mirrors — fold, then detach as a physics debris body;
//  * windshield cracks, engine smoke, steering pull, engine power loss.
// repair() restores everything (garage).
import * as THREE from 'three';
import type { Vehicle } from './vehicle';

export type Zone = 'fl' | 'fr' | 'f' | 'rl' | 'rr' | 'b' | 'l' | 'r';
export const ZONE_NAME: Record<Zone, string> = { fl: 'חזית שמאל', f: 'מכסה מנוע', fr: 'חזית ימין', l: 'צד שמאל', r: 'צד ימין', rl: 'אחור שמאל', b: 'אחור', rr: 'אחור ימין' };
const MAX_SCR = 24;

export class DamageModel {
  zones: Record<Zone, number> = { fl: 0, fr: 0, f: 0, rl: 0, rr: 0, b: 0, l: 0, r: 0 };
  engine = 0;
  steering = 0;
  windshield = 0;
  crackPoint = new THREE.Vector3(0, 1, 1.2);
  uniforms = {
    uCarInv: { value: new THREE.Matrix4() },
    uScrA: { value: Array.from({ length: MAX_SCR }, () => new THREE.Vector4(0, -10, 0, 0)) },
    uScrB: { value: Array.from({ length: MAX_SCR }, () => new THREE.Vector4(0, -10, 0, 0)) },
    uBrokenL: { value: 0 }, uBrokenR: { value: 0 }, uBrokenRL: { value: 0 }, uBrokenRR: { value: 0 },
  };
  private scrN = 0;
  private lastScrape: { p: THREE.Vector3; t: number; idx: number } | null = null;
  private originals = new Map<THREE.BufferAttribute, Float32Array>();
  private bodyMeshes: THREE.Mesh[] = [];
  private mirrorParts: Record<'l' | 'r', THREE.Object3D[]> = { l: [], r: [] };
  private mirrorState = { l: 0, r: 0 }; // 0 ok, 1 folded, 2 detached
  private debris: { body: import('@dimforge/rapier3d-compat').RigidBody; obj: THREE.Object3D }[] = [];
  private smoke: THREE.Points;
  private smokeData: { p: THREE.Vector3; v: THREE.Vector3; life: number }[] = [];
  private time = 0;
  hood?: THREE.Object3D;
  events: { zone: Zone; severity: number; t: number }[] = [];

  constructor(private car: Vehicle, scene: THREE.Object3D) {
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat.name?.startsWith('Paint')) { this.bodyMeshes.push(m); this.patchPaint(mat); }
      if (mat.name === 'Headlight') this.patchLight(mat, true);
      if (mat.name === 'Brakelight' || mat.name === 'Signallight') this.patchLight(mat, false);
      if (/BodyDoorLMirror/.test(m.name)) this.mirrorParts.l.push(m);
      if (/BodyDoorRMirror/.test(m.name)) this.mirrorParts.r.push(m);
    });
    this.hood = scene.getObjectByName('BodyHood') ?? undefined;
    for (const m of this.bodyMeshes) {
      const a = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      if (!this.originals.has(a)) { const f = new Float32Array(a.count * 3); for (let i = 0; i < a.count; i++) { f[i * 3] = a.getX(i); f[i * 3 + 1] = a.getY(i); f[i * 3 + 2] = a.getZ(i); } this.originals.set(a, f); }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(60 * 3), 3));
    this.smoke = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0x8a8a88, size: 0.6, transparent: true, opacity: 0.35, depthWrite: false }));
    this.smoke.frustumCulled = false;
    car.root.parent?.add(this.smoke);
  }

  // ---------- shaders ----------
  private carPosVertex = `
    vec4 nCar = vec4(transformed, 1.0);
    vCarPos = (uCarInv * modelMatrix * nCar).xyz;`;
  private patchPaint(m: THREE.MeshStandardMaterial) {
    if (m.userData.nativDamage) return; // shared material: patch once
    m.userData.nativDamage = true;
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = (sh, r) => {
      prev?.call(m, sh, r);
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uCarInv; varying vec3 vCarPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>' + this.carPosVertex);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vCarPos; uniform vec4 uScrA[${MAX_SCR}]; uniform vec4 uScrB[${MAX_SCR}];
        float dHash(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        float scratchMask(vec3 p){ float m = 0.0;
          for (int i = 0; i < ${MAX_SCR}; i++) { vec3 a = uScrA[i].xyz, b = uScrB[i].xyz; float w = uScrA[i].w; if (w <= 0.0) continue;
            vec3 ab = b - a; float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-5), 0.0, 1.0);
            float d = length(p - (a + ab * t));
            // streaks parallel to the scrape direction
            vec3 dir = normalize(ab + vec3(1e-4)); float along = dot(p - a, dir);
            float streak = step(0.55, dHash(floor(vec3(along * 3.0, (p.y + p.x) * 260.0, p.z * 0.0)) ));
            m = max(m, smoothstep(w, w * 0.25, d) * mix(0.55, 1.0, streak) * uScrB[i].w); }
          return m; }`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          float scr = scratchMask(vCarPos);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.55, 0.56, 0.58), vec3(0.72, 0.72, 0.7), dHash(floor(vCarPos * 400.0))), scr);
          roughnessFactor = mix(roughnessFactor, 0.62, scr);`)
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\n material.clearcoat *= 1.0 - scr;\n#endif');
    };
    m.customProgramCacheKey = () => 'nativ-paint-damage';
    m.needsUpdate = true;
  }
  private patchLight(m: THREE.MeshStandardMaterial, front: boolean) {
    if (m.userData.nativDamage) return;
    m.userData.nativDamage = true;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uCarInv; varying vec3 vCarPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>' + this.carPosVertex);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCarPos; uniform float uBrokenL; uniform float uBrokenR; uniform float uBrokenRL; uniform float uBrokenRR;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float brk = ${front ? 'vCarPos.x > 0.0 ? uBrokenL : uBrokenR' : 'vCarPos.x > 0.0 ? uBrokenRL : uBrokenRR'};
          totalEmissiveRadiance *= 1.0 - brk;
          diffuseColor.rgb *= 1.0 - brk * 0.6;`);
    };
    m.customProgramCacheKey = () => `nativ-light-${front}`;
    m.needsUpdate = true;
  }

  // ---------- impacts ----------
  zoneOf(local: THREE.Vector3): Zone {
    if (local.z > 1.45) return Math.abs(local.x) < 0.45 ? 'f' : local.x > 0 ? 'fl' : 'fr';
    if (local.z < -1.35) return Math.abs(local.x) < 0.45 ? 'b' : local.x > 0 ? 'rl' : 'rr';
    return local.x > 0 ? 'l' : 'r';
  }
  /** Contact with force (N) at world point, direction = impulse direction into the car. */
  impact(pointW: THREE.Vector3, dirW: THREE.Vector3, force: number, sliding: number) {
    const local = this.car.root.worldToLocal(pointW.clone());
    const zone = this.zoneOf(local);
    const sev = THREE.MathUtils.clamp((force - 6000) / 90000, 0, 1);
    const dirL = dirW.clone().transformDirection(new THREE.Matrix4().copy(this.car.root.matrixWorld).invert());
    // scrape: extend the current segment along the contact path
    if (force > 1200 && sliding > 1.2) this.scrape(local, Math.min(0.06, 0.02 + force / 400000));
    if (sev <= 0) return;
    this.zones[zone] = Math.min(1, this.zones[zone] + sev * 0.6);
    this.events.push({ zone, severity: sev, t: this.time });
    this.dent(local, dirL, sev);
    if (zone === 'f' || zone === 'fl' || zone === 'fr') {
      this.engine = Math.min(1, this.engine + sev * (zone === 'f' ? 0.5 : 0.3));
      this.steering = Math.min(1, this.steering + sev * 0.25) * (zone === 'fl' ? 1 : zone === 'fr' ? 1 : 0.6);
      if (sev > 0.35 && local.y > 0.5) { this.windshield = Math.min(1, this.windshield + sev); this.crackPoint.set(local.x * 0.6, 0.98, 1.0); }
      if (this.hood && zone === 'f') this.hood.rotation.x = Math.min(0.09, this.hood.rotation.x + sev * 0.05);
    }
    if (zone === 'fl' && this.zones.fl > 0.32) this.uniforms.uBrokenL.value = 1;
    if (zone === 'fr' && this.zones.fr > 0.32) this.uniforms.uBrokenR.value = 1;
    if (zone === 'rl' && this.zones.rl > 0.3) this.uniforms.uBrokenRL.value = 1;
    if (zone === 'rr' && this.zones.rr > 0.3) this.uniforms.uBrokenRR.value = 1;
    for (const side of ['l', 'r'] as const) {
      const hit = side === 'l' ? zone === 'l' || zone === 'fl' : zone === 'r' || zone === 'fr';
      if (hit && Math.abs(local.z - 0.4) < 0.7 && local.y > 0.6) { if (sev > 0.55) this.detachMirror(side); else if (sev > 0.15) this.foldMirror(side); }
    }
  }
  private scrape(local: THREE.Vector3, width: number) {
    const ls = this.lastScrape;
    if (ls && this.time - ls.t < 0.2 && ls.p.distanceTo(local) < 0.8) {
      const a = this.uniforms.uScrA.value[ls.idx], b = this.uniforms.uScrB.value[ls.idx];
      if (new THREE.Vector3(a.x, a.y, a.z).distanceTo(local) < 0.9) { b.set(local.x, local.y, local.z, Math.min(1, b.w + 0.05)); ls.p.copy(local); ls.t = this.time; return; }
    }
    const idx = this.scrN++ % MAX_SCR;
    this.uniforms.uScrA.value[idx].set(local.x, local.y, local.z, width);
    this.uniforms.uScrB.value[idx].set(local.x + 0.01, local.y, local.z, 0.7);
    this.lastScrape = { p: local.clone(), t: this.time, idx };
  }
  private dent(local: THREE.Vector3, dirL: THREE.Vector3, sev: number) {
    const R = 0.22 + sev * 0.25, depth = 0.015 + sev * 0.07;
    const carInv = new THREE.Matrix4().copy(this.car.root.matrixWorld).invert();
    const pW = new THREE.Vector3(), v = new THREE.Vector3();
    for (const m of this.bodyMeshes) {
      if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
      const toCar = new THREE.Matrix4().multiplyMatrices(carInv, m.matrixWorld);
      const bs = m.geometry.boundingSphere!.clone().applyMatrix4(toCar);
      if (bs.center.distanceTo(local) > bs.radius + R) continue;
      const fromCar = toCar.clone().invert();
      const a = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      let changed = false;
      for (let i = 0; i < a.count; i++) {
        v.fromBufferAttribute(a, i).applyMatrix4(toCar);
        const d = v.distanceTo(local);
        if (d > R) continue;
        const f = (1 - (d / R) ** 2) ** 2;
        pW.copy(v).addScaledVector(dirL, depth * f).applyMatrix4(fromCar);
        a.setXYZ(i, pW.x, pW.y, pW.z);
        changed = true;
      }
      if (changed) { a.needsUpdate = true; m.geometry.computeVertexNormals(); }
    }
  }
  private foldMirror(side: 'l' | 'r') {
    if (this.mirrorState[side]) return;
    this.mirrorState[side] = 1;
    for (const p of this.mirrorParts[side]) p.rotation.y += side === 'l' ? 0.9 : -0.9;
  }
  private detachMirror(side: 'l' | 'r') {
    if (this.mirrorState[side] === 2) return;
    this.mirrorState[side] = 2;
    const R = this.car.RAPIER, W = this.car.world;
    const g = new THREE.Group();
    const parts = this.mirrorParts[side];
    if (!parts.length) return;
    const c = new THREE.Box3(); for (const p of parts) c.expandByObject(p);
    const center = c.getCenter(new THREE.Vector3());
    g.position.copy(center);
    this.car.root.parent!.add(g);
    for (const p of parts) g.attach(p);
    const lv = this.car.body.linvel();
    const body = W.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(center.x, center.y, center.z).setLinvel(lv.x * 0.8, 1.5, lv.z * 0.8).setAngvel({ x: 3, y: 5, z: 2 }));
    W.createCollider(R.ColliderDesc.cuboid(0.12, 0.05, 0.12).setDensity(300), body);
    this.debris.push({ body, obj: g });
    this.car.mirrorBroken?.(side);
  }

  // ---------- queries ----------
  powerFactor() { return 1 - Math.max(0, this.engine - 0.4) * 0.8; }
  alignmentPullDeg() { return (this.zones.fl - this.zones.fr) * 2.2 * this.steering; }
  headlightBroken(s: 'l' | 'r') { return (s === 'l' ? this.uniforms.uBrokenL.value : this.uniforms.uBrokenR.value) > 0.5; }
  warnings(): string[] {
    const w: string[] = [];
    if (this.engine > 0.45) w.push('תקלה במנוע — סעו למוסך');
    if (this.steering > 0.3) w.push('תקלה בהגה — הרכב מושך לצד');
    if (this.headlightBroken('l') || this.headlightBroken('r')) w.push('פנס קדמי שבור');
    return w;
  }
  report() { return (Object.keys(ZONE_NAME) as Zone[]).map((z) => ({ name: ZONE_NAME[z], v: this.zones[z] })); }
  total() { return Object.values(this.zones).reduce((a, b) => a + b, 0) / 8; }

  update(dt: number) {
    this.time += dt;
    this.car.root.updateMatrixWorld();
    this.uniforms.uCarInv.value.copy(this.car.root.matrixWorld).invert();
    for (const d of this.debris) { const t = d.body.translation(), r = d.body.rotation(); d.obj.position.set(t.x, t.y, t.z); d.obj.quaternion.set(r.x, r.y, r.z, r.w); }
    // engine smoke from under the hood
    if (this.engine > 0.55 && this.car.state.running && Math.random() < dt * 25) {
      const p = this.car.root.localToWorld(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.85, 1.9));
      this.smokeData.push({ p, v: new THREE.Vector3((Math.random() - 0.5) * 0.3, 0.6 + Math.random() * 0.4, (Math.random() - 0.5) * 0.3), life: 2.2 });
    }
    const pos = this.smoke.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.smokeData = this.smokeData.filter((s) => (s.life -= dt) > 0).slice(-60);
    for (let i = 0; i < 60; i++) {
      const s = this.smokeData[i];
      if (s) { s.p.addScaledVector(s.v, dt); pos.setXYZ(i, s.p.x, s.p.y, s.p.z); } else pos.setXYZ(i, 0, -100, 0);
    }
    pos.needsUpdate = true;
  }

  repair() {
    for (const [a, f] of this.originals) { for (let i = 0; i < a.count; i++) a.setXYZ(i, f[i * 3], f[i * 3 + 1], f[i * 3 + 2]); a.needsUpdate = true; }
    for (const m of this.bodyMeshes) m.geometry.computeVertexNormals();
    for (const k of Object.keys(this.zones) as Zone[]) this.zones[k] = 0;
    this.engine = this.steering = this.windshield = 0;
    for (const v of this.uniforms.uScrA.value) v.set(0, -10, 0, 0);
    for (const v of this.uniforms.uScrB.value) v.set(0, -10, 0, 0);
    this.uniforms.uBrokenL.value = this.uniforms.uBrokenR.value = this.uniforms.uBrokenRL.value = this.uniforms.uBrokenRR.value = 0;
    if (this.hood) this.hood.rotation.x = 0;
    for (const side of ['l', 'r'] as const) {
      if (this.mirrorState[side] === 1) for (const p of this.mirrorParts[side]) p.rotation.y -= side === 'l' ? 0.9 : -0.9;
      this.mirrorState[side] = 0;
    }
    for (const d of this.debris) {
      this.car.world.removeRigidBody(d.body);
      const door = this.car.model.getObjectByName(d.obj.children[0]?.name.includes('DoorL') ? 'BodyDoorLColor1' : 'BodyDoorRColor1');
      for (const ch of [...d.obj.children]) { (door ?? this.car.model).attach(ch); }
      d.obj.removeFromParent();
    }
    this.debris = [];
    this.restoreMirrorTransforms();
    this.car.mirrorBroken?.(null);
  }
  private mirrorRest = new Map<THREE.Object3D, THREE.Matrix4>();
  /** Remember mirror part transforms (called once after binding). */
  rememberMirrors() { for (const p of [...this.mirrorParts.l, ...this.mirrorParts.r]) this.mirrorRest.set(p, p.matrix.clone()); }
  private restoreMirrorTransforms() { for (const [p, m] of this.mirrorRest) { m.decompose(p.position, p.quaternion, p.scale); } }
}
