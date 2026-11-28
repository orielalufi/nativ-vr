// Pedestrians: rigged Mixamo humans (Soldier: Idle/Walk/Run; Michelle uses
// the same clips retargeted by bone name). State machine per person:
// walk the sidewalk loop -> at a corner maybe go to a crosswalk -> wait (look
// left/right) for the walk signal or a traffic gap -> cross -> continue.
// Reactions: horn (stop + look at the car), danger (run clear), hit
// (non-graphic: stumble back and sit down, then get up) — reported to the
// rules engine as a serious error. Simple separation steering avoids clipping.
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as skClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { City, Crosswalk } from '../world/city';

type State = 'walk' | 'toCross' | 'wait' | 'cross' | 'look' | 'flee' | 'hit' | 'getup';
interface Ped {
  root: THREE.Object3D; mixer: THREE.AnimationMixer; acts: Record<string, THREE.AnimationAction>; head?: THREE.Bone;
  state: State; loop: number; seg: number; pos: THREE.Vector3; target: THREE.Vector3; speed: number;
  cw: Crosswalk | null; t: number; lookAt: THREE.Vector3 | null; yaw: number; fall: number; cur: string; onRoad: boolean;
}

export class Pedestrians {
  peds: Ped[] = [];
  group = new THREE.Group();
  onHit: (p: THREE.Vector3) => void = () => {};
  constructor(private city: City) {}

  build(soldier: GLTF, michelle: GLTF, count: number) {
    const clips = soldier.animations;
    const clip = (n: string) => clips.find((c) => c.name === n)!;
    for (let i = 0; i < count; i++) {
      const src = i % 2 === 0 ? michelle : soldier;
      const root = skClone(src.scene);
      root.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) { m.castShadow = true; m.frustumCulled = false; } });
      const mixer = new THREE.AnimationMixer(root);
      const acts: Record<string, THREE.AnimationAction> = {};
      for (const n of ['Idle', 'Walk', 'Run']) acts[n] = mixer.clipAction(clip(n));
      acts.Walk.timeScale = 0.95 + Math.random() * 0.15;
      let head: THREE.Bone | undefined;
      root.traverse((o) => { if ((o as THREE.Bone).isBone && /Head$/.test(o.name)) head = o as THREE.Bone; });
      const loop = i % this.city.pedLoops.length;
      const L = this.city.pedLoops[loop];
      const seg = Math.floor(Math.random() * 4);
      const pos = L[seg].clone().lerp(L[(seg + 1) % 4], Math.random());
      pos.y = 0.15;
      const p: Ped = { root, mixer, acts, head, state: 'walk', loop, seg, pos, target: L[(seg + 1) % 4].clone(), speed: 1.25 + Math.random() * 0.25, cw: null, t: 0, lookAt: null, yaw: 0, fall: 0, cur: '', onRoad: false };
      this.play(p, 'Walk');
      root.position.copy(pos);
      this.group.add(root);
      this.peds.push(p);
    }
  }
  private play(p: Ped, n: string) {
    if (p.cur === n) return;
    const next = p.acts[n];
    next.reset().setEffectiveWeight(1).fadeIn(0.3).play();
    if (p.cur) p.acts[p.cur].fadeOut(0.3);
    p.cur = n;
  }

  /** Distance along `dir` from `from` to the nearest pedestrian in the road corridor ahead (for AI + rules). */
  obstacle(from: THREE.Vector3, dir: THREE.Vector3, range: number): number {
    let best = 1e9;
    for (const p of this.peds) {
      if (!p.onRoad && p.state !== 'wait') continue;
      if (p.state === 'wait' && !p.cw) continue;
      const rel = p.pos.clone().sub(from);
      const along = rel.dot(dir), lat = Math.abs(rel.x * dir.z - rel.z * dir.x);
      if (along > 0 && along < range && lat < (p.state === 'wait' ? 0.5 : 2.6)) best = Math.min(best, along);
    }
    return best;
  }

  update(dt: number, car: { p: THREE.Vector3; dir: THREE.Vector3; kmh: number; horn: boolean }, trafficNear: (p: THREE.Vector3, r: number) => boolean) {
    for (const p of this.peds) {
      p.t += dt;
      const toCar = car.p.clone().sub(p.pos); toCar.y = 0;
      const dCar = toCar.length();
      // hit detection against the player car's footprint (oriented box)
      const rel = p.pos.clone().sub(car.p); const along = rel.dot(car.dir), lat = Math.abs(rel.x * car.dir.z - rel.z * car.dir.x);
      if (p.state !== 'hit' && p.state !== 'getup' && Math.abs(along) < 2.4 && lat < 1.15 && Math.abs(car.kmh) > 3) {
        p.state = 'hit'; p.t = 0; p.fall = 0; this.play(p, 'Idle'); this.onHit(p.pos.clone());
        p.target.copy(p.pos).addScaledVector(car.dir, 1.4 + Math.abs(car.kmh) * 0.03);
      }
      // horn: stop and look at the car
      if (car.horn && dCar < 18 && (p.state === 'walk' || p.state === 'wait')) { p.state = 'look'; p.t = 0; p.lookAt = car.p.clone(); }
      // danger: a fast car heading at a pedestrian on the road -> run clear
      if (p.onRoad && p.state === 'cross' && dCar < 14 && Math.abs(car.kmh) > 12 && car.dir.dot(toCar.clone().normalize().negate()) > 0.8) { p.state = 'flee'; this.play(p, 'Run'); }

      switch (p.state) {
        case 'walk': {
          this.play(p, 'Walk');
          if (this.moveTo(p, p.target, p.speed, dt)) {
            const L = this.city.pedLoops[p.loop];
            const corner = L[(p.seg + 1) % 4];
            p.seg = (p.seg + 1) % 4;
            p.target.copy(L[(p.seg + 1) % 4]);
            // maybe cross at this corner
            if (Math.random() < 0.45) {
              const cw = this.city.crosswalks.filter((c) => Math.min(c.a.distanceTo(corner), c.b.distanceTo(corner)) < 12);
              if (cw.length) { p.cw = cw[Math.floor(Math.random() * cw.length)]; const start = p.cw.a.distanceTo(p.pos) < p.cw.b.distanceTo(p.pos) ? p.cw.a : p.cw.b; p.target.copy(start); p.state = 'toCross'; }
            }
          }
          break;
        }
        case 'toCross': this.play(p, 'Walk'); if (this.moveTo(p, p.target, p.speed, dt)) { p.state = 'wait'; p.t = 0; } break;
        case 'wait': {
          this.play(p, 'Idle');
          const cw = p.cw!;
          const sig = this.city.signals.get(cw.node);
          // look left/right while waiting
          if (p.head) p.head.rotation.y = Math.sin(p.t * 1.6) * 0.7;
          const mid = cw.a.clone().lerp(cw.b, 0.5);
          const go = sig ? sig.pedWalk(cw.axis) && p.t > 0.8 : p.t > 1.5 && !trafficNear(mid, 26) && !(dCar < 24 && Math.abs(car.kmh) > 5);
          if (go) { if (p.head) p.head.rotation.y = 0; const end = cw.a.distanceTo(p.pos) < cw.b.distanceTo(p.pos) ? cw.b : cw.a; p.target.copy(end); p.state = 'cross'; p.onRoad = true; }
          break;
        }
        case 'cross': this.play(p, 'Walk'); if (this.moveTo(p, p.target, p.speed * 1.1, dt)) this.rejoin(p); break;
        case 'flee': if (this.moveTo(p, p.target, 4.2, dt)) this.rejoin(p); break;
        case 'look': {
          this.play(p, 'Idle');
          const want = Math.atan2(car.p.x - p.pos.x, car.p.z - p.pos.z);
          p.yaw += angDiff(want, p.yaw) * Math.min(1, dt * 3);
          if (p.t > 2.2) { p.state = p.cw && p.onRoad ? 'cross' : p.cw ? 'wait' : 'walk'; p.t = 0; }
          break;
        }
        case 'hit': {
          // non-graphic: pushed back, sits down, stays still briefly
          p.fall = Math.min(1, p.fall + dt * 2.2);
          p.pos.lerp(p.target, Math.min(1, dt * 4));
          p.root.rotation.x = -p.fall * 0.5;
          p.root.position.y = (p.onRoad ? 0 : 0.15) - p.fall * 0.45;
          if (p.t > 4) { p.state = 'getup'; p.t = 0; }
          break;
        }
        case 'getup': {
          p.fall = Math.max(0, p.fall - dt * 1.2);
          p.root.rotation.x = -p.fall * 0.5;
          p.root.position.y = (p.onRoad ? 0 : 0.15) - p.fall * 0.45;
          if (p.fall <= 0) { p.root.rotation.x = 0; if (p.cw && p.onRoad) { p.state = 'cross'; } else p.state = 'walk'; }
          break;
        }
      }
      // separation (no clipping between people)
      for (const o of this.peds) if (o !== p) { const d = p.pos.distanceTo(o.pos); if (d < 0.6 && d > 1e-3) p.pos.addScaledVector(p.pos.clone().sub(o.pos).normalize(), (0.6 - d) * 0.5); }
      if (p.state !== 'hit' && p.state !== 'getup') { p.root.position.set(p.pos.x, p.onRoad ? 0 : 0.15, p.pos.z); }
      else { p.root.position.x = p.pos.x; p.root.position.z = p.pos.z; }
      p.root.rotation.y = p.yaw;
      p.root.visible = dCar < 140;
      if (p.root.visible) p.mixer.update(dt);
    }
  }
  private moveTo(p: Ped, t: THREE.Vector3, speed: number, dt: number) {
    const d = t.clone().sub(p.pos); d.y = 0;
    const L = d.length();
    if (L < 0.15) return true;
    d.normalize();
    p.pos.addScaledVector(d, Math.min(L, speed * dt));
    const want = Math.atan2(d.x, d.z);
    p.yaw += angDiff(want, p.yaw) * Math.min(1, dt * 6);
    return false;
  }
  private rejoin(p: Ped) {
    p.onRoad = false;
    p.cw = null;
    // nearest loop + segment
    let best = { loop: p.loop, seg: 0, d: 1e9 };
    this.city.pedLoops.forEach((L, li) => L.forEach((v, si) => { const d = v.distanceTo(p.pos); if (d < best.d) best = { loop: li, seg: si, d }; }));
    p.loop = best.loop; p.seg = best.seg;
    p.target.copy(this.city.pedLoops[p.loop][(p.seg + 1) % 4]);
    p.state = 'walk';
  }
}
function angDiff(a: number, b: number) { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }
