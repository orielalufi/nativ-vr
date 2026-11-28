// Rigged human hands (WebXR Input Profiles "generic-hand", MIT) posed by
// forward kinematics. The GLB stores all 25 joints flat under the armature, so
// each finger chain is re-solved from its rest pose: every joint flexes about
// the axis (bone x palm-normal), which curls fingers toward the palm.
// Poses: open, relaxed, controller grip, point, pinch, wheel wrap, lever, fist.
// With hand tracking, three.js' XRHandMeshModel drives the same mesh from real joints.
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as skClone } from 'three/examples/jsm/utils/SkeletonUtils.js';

export type PoseName = 'open' | 'relaxed' | 'grip' | 'point' | 'pinch' | 'wheel' | 'lever' | 'fist' | 'button';
/** Per finger: [proximal, intermediate, distal] flex (rad); thumb: [metacarpal, proximal, distal] + opposition. */
interface Pose { thumb: [number, number, number, number]; index: [number, number, number]; middle: [number, number, number]; ring: [number, number, number]; pinky: [number, number, number] }
const P = (t: number[], i: number[], m: number[], r: number[], p: number[]): Pose => ({ thumb: t as Pose['thumb'], index: i as Pose['index'], middle: m as Pose['middle'], ring: r as Pose['ring'], pinky: p as Pose['pinky'] });
export const POSES: Record<PoseName, Pose> = {
  open: P([0, 0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]),
  relaxed: P([0.1, 0.15, 0.1, 0.2], [0.25, 0.3, 0.2], [0.35, 0.4, 0.25], [0.45, 0.45, 0.3], [0.55, 0.5, 0.3]),
  grip: P([0.35, 0.3, 0.25, 0.7], [0.9, 1.0, 0.6], [1.15, 1.25, 0.8], [1.2, 1.25, 0.8], [1.25, 1.2, 0.8]),
  point: P([0.4, 0.45, 0.35, 0.8], [0.05, 0.05, 0.02], [1.35, 1.5, 0.9], [1.4, 1.5, 0.9], [1.4, 1.45, 0.9]),
  button: P([0.45, 0.5, 0.35, 0.8], [0.15, 0.12, 0.05], [1.3, 1.45, 0.9], [1.35, 1.45, 0.9], [1.35, 1.4, 0.9]),
  pinch: P([0.35, 0.45, 0.45, 0.9], [0.75, 0.75, 0.45], [0.5, 0.5, 0.3], [0.55, 0.5, 0.3], [0.6, 0.55, 0.3]),
  wheel: P([0.2, 0.25, 0.2, 0.45], [1.05, 1.15, 0.7], [1.2, 1.25, 0.8], [1.25, 1.25, 0.8], [1.3, 1.2, 0.75]),
  lever: P([0.3, 0.35, 0.3, 0.6], [1.2, 1.3, 0.85], [1.3, 1.4, 0.9], [1.35, 1.4, 0.9], [1.35, 1.35, 0.85]),
  fist: P([0.6, 0.6, 0.5, 1.0], [1.5, 1.6, 1.0], [1.55, 1.6, 1.0], [1.55, 1.6, 1.0], [1.55, 1.55, 1.0]),
};
const FINGERS = ['index', 'middle', 'ring', 'pinky'] as const;
const JOINTS = ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];

interface Rest { p: THREE.Vector3; q: THREE.Quaternion }

export class PosedHand {
  root = new THREE.Group();      // follow target (grip space or snapped wheel frame)
  mesh: THREE.Object3D;
  bones = new Map<string, THREE.Bone>();
  rest = new Map<string, Rest>();
  palmN = new THREE.Vector3();
  current: Pose = structuredClone(POSES.relaxed);
  target: Pose = structuredClone(POSES.relaxed);
  readonly side: 'left' | 'right';
  indexTip = new THREE.Vector3(); // world, updated each frame

  constructor(src: GLTF, side: 'left' | 'right', material: THREE.Material) {
    this.side = side;
    this.mesh = skClone(src.scene);
    this.mesh.traverse((o) => {
      const b = o as THREE.Bone;
      if (b.isBone) { this.bones.set(b.name, b); this.rest.set(b.name, { p: b.position.clone(), q: b.quaternion.clone() }); }
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh) { m.material = material; m.frustumCulled = false; m.castShadow = true; }
    });
    // grip-space alignment: fingers (-Y armature) -> -Z (forward), thumb (-Z) -> +Y (up)
    const holder = new THREE.Group();
    holder.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const wrist = this.rest.get('wrist')!.p.clone().applyQuaternion(holder.quaternion);
    const wantWrist = new THREE.Vector3(side === 'right' ? 0.022 : -0.022, -0.018, 0.078);
    holder.position.copy(wantWrist.sub(wrist));
    holder.add(this.mesh);
    this.root.add(holder);
    const w = this.rest.get('wrist')!.p, ip = this.rest.get('index-finger-phalanx-proximal')!.p, pp = this.rest.get('pinky-finger-phalanx-proximal')!.p;
    this.palmN.crossVectors(ip.clone().sub(w), pp.clone().sub(w)).normalize();
    // right hand: (index-wrist)x(pinky-wrist) already points out of the palm (-X); mirrored left hand flips it
    if (side === 'left') this.palmN.negate();
    this.solve();
  }

  setPose(name: PoseName, blend = 1) {
    const a = POSES[name];
    if (blend >= 1) { this.target = structuredClone(a); return; }
    const b = POSES.relaxed;
    const mix = (x: number[], y: number[]) => x.map((v, i) => y[i] + (v - y[i]) * blend);
    this.target = { thumb: mix(a.thumb, b.thumb) as Pose['thumb'], index: mix(a.index, b.index) as Pose['index'], middle: mix(a.middle, b.middle) as Pose['middle'], ring: mix(a.ring, b.ring) as Pose['ring'], pinky: mix(a.pinky, b.pinky) as Pose['pinky'] };
  }
  /** Trigger-driven index curl on top of the current pose (controller analog). */
  setIndexCurl(v: number) { const c = 0.05 + v * 0.95; this.target.index = [c, c * 1.05, c * 0.65]; }

  update(dt: number) {
    const k = Math.min(1, dt * 18);
    const lerp = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) a[i] += (b[i] - a[i]) * k; };
    lerp(this.current.thumb, this.target.thumb);
    for (const f of FINGERS) lerp(this.current[f], this.target[f]);
    this.solve();
    const tip = this.bones.get('index-finger-tip');
    if (tip) tip.getWorldPosition(this.indexTip);
  }

  private chain(prefix: string, flex: number[], extra?: (k: number) => THREE.Quaternion) {
    const names = JOINTS.map((j) => `${prefix}-${j}`).filter((n) => this.rest.has(n));
    let C = new THREE.Quaternion();
    let pos = this.rest.get(names[0])!.p.clone();
    for (let k = 0; k < names.length; k++) {
      const r = this.rest.get(names[k])!, b = this.bones.get(names[k])!;
      if (k > 0) pos = pos.clone().add(this.rest.get(names[k]) ? r.p.clone().sub(this.rest.get(names[k - 1])!.p).applyQuaternion(C) : new THREE.Vector3());
      b.position.copy(pos);
      const fi = k - 1; // metacarpal (k=0) does not flex for fingers
      if (fi >= 0 && fi < flex.length && k < names.length - 1) {
        const next = this.rest.get(names[k + 1])!.p.clone().sub(r.p).normalize().applyQuaternion(C);
        const axis = new THREE.Vector3().crossVectors(next, this.palmN.clone().applyQuaternion(C)).normalize();
        C = new THREE.Quaternion().setFromAxisAngle(axis, flex[fi]).multiply(C);
        if (extra) C = extra(k).multiply(C);
      }
      b.quaternion.copy(C.clone().multiply(r.q));
    }
  }
  private solve() {
    for (const f of FINGERS) this.chain(`${f}-finger`, this.current[f]);
    // thumb: metacarpal flex + opposition (swing across the palm), then phalanges
    const t = this.current.thumb;
    const names = ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'];
    let C = new THREE.Quaternion();
    let pos = this.rest.get(names[0])!.p.clone();
    const flex = [t[0], t[1], t[2]];
    for (let k = 0; k < names.length; k++) {
      const r = this.rest.get(names[k])!, b = this.bones.get(names[k])!;
      if (k > 0) pos = pos.clone().add(r.p.clone().sub(this.rest.get(names[k - 1])!.p).applyQuaternion(C));
      b.position.copy(pos);
      if (k < names.length - 1) {
        const next = this.rest.get(names[k + 1])!.p.clone().sub(r.p).normalize().applyQuaternion(C);
        if (k === 0) {
          // opposition: rotate about the index metacarpal direction so the thumb swings over the palm
          const im = this.rest.get('index-finger-metacarpal')!.p, ip = this.rest.get('index-finger-phalanx-proximal')!.p;
          const opAxis = ip.clone().sub(im).normalize();
          C = new THREE.Quaternion().setFromAxisAngle(opAxis, (this.side === 'right' ? 1 : -1) * t[3] * 0.6).multiply(C);
        }
        const axis = new THREE.Vector3().crossVectors(next, this.palmN).normalize();
        C = new THREE.Quaternion().setFromAxisAngle(axis, flex[k] * 0.8).multiply(C);
      }
      b.quaternion.copy(C.clone().multiply(r.q));
    }
  }
}

/** Skin / driving-glove material (PBR, subtle sheen). */
export function handMaterial(kind: 'glove' | 'skin'): THREE.MeshPhysicalMaterial {
  return kind === 'glove'
    ? new THREE.MeshPhysicalMaterial({ color: 0x23201e, roughness: 0.55, metalness: 0, sheen: 0.6, sheenColor: new THREE.Color(0x5a5048), sheenRoughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.6 })
    : new THREE.MeshPhysicalMaterial({ color: 0xc89478, roughness: 0.62, metalness: 0, sheen: 0.4, sheenColor: new THREE.Color(0xffc4a8), sheenRoughness: 0.6 });
}
