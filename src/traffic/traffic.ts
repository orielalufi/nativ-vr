// Traffic AI on the lane graph. Longitudinal control = Intelligent Driver
// Model (keeps distance, smooth braking); stop lines obey the signal state
// (Israeli sequence incl. red+amber and flashing green); minor roads and
// roundabout entries yield; pedestrians on crosswalks are virtual obstacles.
// Turns use indicators, braking lights the brake lamps, multi-lane roads allow
// lane changes to overtake slow leaders. Vehicles are Rapier kinematic bodies
// so the player can collide with them. Respawns happen out of sight (>150 m
// and behind the player) — no pop-in.
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { polyAt, type RoadNetwork, type Lane, type Connector } from '../world/roads';
import type { City, Signal } from '../world/city';
import { canvasTex } from '../world/materials';
import { buildCarProxy, CarInstances } from '../world/props';

type R = typeof RAPIER_NS;
const PAINTS = [0xf3f3f1, 0x1d1f22, 0x8f969c, 0x2a4f8c, 0x9b1d1d, 0xc9c3b6, 0x3c5e46, 0xf3f3f1, 0x4a4a4d];

interface Agent {
  obj: THREE.Object3D | null; slot: number; body: RAPIER_NS.RigidBody; kind: 'car' | 'taxi' | 'bus';
  onConn: boolean; id: number; s: number; v: number; v0: number; len: number; nextConn: number;
  lateral: number; laneChangeT: number; prevLateral: number;
  mats: { brake: THREE.MeshStandardMaterial[]; signal: THREE.MeshStandardMaterial[]; head: THREE.MeshStandardMaterial[] };
  blink: number; stopT: number; pos: THREE.Vector3; dir: THREE.Vector3; hazard: number; waitT: number;
}

export class Traffic {
  agents: Agent[] = [];
  group = new THREE.Group();
  night = false;
  private t = 0;
  constructor(private R: R, private world: RAPIER_NS.World, private net: RoadNetwork, private city: City) {}

  cars!: CarInstances;
  taxiSigns!: THREE.InstancedMesh;
  build(lod: GLTF, count: number, player: THREE.Vector3, busCount = 2) {
    this.cars = new CarInstances(buildCarProxy(lod.scene), count);
    this.group.add(this.cars.group);
    const t = canvasTex(256, 64, (g) => { g.fillStyle = '#f2c400'; g.fillRect(0, 0, 256, 64); g.fillStyle = '#111'; g.font = '700 44px Heebo'; g.textAlign = 'center'; g.fillText('מונית', 128, 48); });
    this.taxiSigns = new THREE.InstancedMesh(new RoundedBoxGeometry(0.62, 0.16, 0.22, 2, 0.03), new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.4 }), count);
    this.taxiSigns.frustumCulled = false;
    this.group.add(this.taxiSigns);
    for (let i = 0; i < count + busCount; i++) {
      const bus = i >= count;
      const kind: Agent['kind'] = bus ? 'bus' : i % 7 === 3 ? 'taxi' : 'car';
      const obj = bus ? this.makeBus() : null;
      if (!bus) this.cars.paint(i, kind === 'taxi' ? 0xf4f4f2 : PAINTS[i % PAINTS.length]);
      const mats = obj ? this.collectMats(obj) : { brake: [], signal: [], head: [] };
      const hx = bus ? 1.27 : 0.95, hz = bus ? 6 : 2.15;
      const body = this.world.createRigidBody(this.R.RigidBodyDesc.kinematicPositionBased());
      this.world.createCollider(this.R.ColliderDesc.cuboid(hx, bus ? 1.5 : 0.62, hz).setTranslation(0, bus ? 1.6 : 0.65, bus ? 0 : 0.2), body);
      const a: Agent = { obj, slot: bus ? -1 : i, body, kind, onConn: false, id: 0, s: 0, v: 0, v0: 13, len: hz * 2, nextConn: -1, lateral: 0, laneChangeT: 0, prevLateral: 0, mats, blink: 0, stopT: 0, pos: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), hazard: 0, waitT: 0 };
      if (obj) this.group.add(obj);
      this.agents.push(a);
      this.respawn(a, player, true, bus);
    }
  }

  /** City bus (no licensed bus model available without an account — modelled here; see CREDITS). */
  private makeBus() {
    const g = new THREE.Group();
    const side = canvasTex(1024, 256, (c) => {
      c.fillStyle = '#e9ecea'; c.fillRect(0, 0, 1024, 256); c.fillStyle = '#0b6e4f'; c.fillRect(0, 190, 1024, 30);
      c.fillStyle = '#1a2328'; for (let x = 40; x < 980; x += 118) c.fillRect(x, 40, 104, 110);
      c.fillStyle = '#2b3a42'; c.fillRect(150, 40, 70, 200); c.fillRect(620, 40, 70, 200);
      c.fillStyle = '#0b6e4f'; c.font = '700 40px Heebo'; c.textAlign = 'center'; c.fillText('תחבורה ציבורית · נאות החוף', 512, 245);
    });
    const front = canvasTex(256, 256, (c) => { c.fillStyle = '#e9ecea'; c.fillRect(0, 0, 256, 256); c.fillStyle = '#1a2328'; c.fillRect(16, 30, 224, 120); c.fillStyle = '#111'; c.fillRect(30, 4, 196, 24); c.fillStyle = '#ffb000'; c.font = '700 22px Heebo'; c.textAlign = 'center'; c.fillText('5 · חוף הים', 128, 23); c.fillStyle = '#fff8e0'; c.fillRect(24, 200, 40, 20); c.fillRect(192, 200, 40, 20); });
    const ms = new THREE.MeshStandardMaterial({ map: side, roughness: 0.35, metalness: 0.2 });
    const mf = new THREE.MeshStandardMaterial({ map: front, roughness: 0.35, metalness: 0.2, emissiveMap: front, emissive: 0xffffff, emissiveIntensity: 0.1 });
    const body = new THREE.Mesh(new RoundedBoxGeometry(2.55, 2.9, 12, 4, 0.18), [ms, ms, ms, ms, mf, mf]);
    body.position.y = 1.75; body.castShadow = true; g.add(body);
    const tyre = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.85 });
    for (const z of [-4, 3.6]) for (const x of [-1.15, 1.15]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.32, 24).rotateZ(Math.PI / 2), tyre); w.position.set(x, 0.5, z); g.add(w); }
    const brake = new THREE.MeshStandardMaterial({ name: 'Brakelight', color: 0x400000, emissive: 0xff1a10, emissiveIntensity: 0.2 });
    for (const x of [-1.05, 1.05]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.4, 0.05), brake); l.position.set(x, 1.1, -6.02); g.add(l); }
    const sig = new THREE.MeshStandardMaterial({ name: 'Signallight', color: 0x402000, emissive: 0xff8a00, emissiveIntensity: 0 });
    for (const [x, z] of [[-1.2, 6.02], [1.2, 6.02], [-1.2, -6.02], [1.2, -6.02]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.05), sig); l.position.set(x, 0.85, z); g.add(l); }
    return g;
  }
  private collectMats(o: THREE.Object3D) {
    const m = { brake: [] as THREE.MeshStandardMaterial[], signal: [] as THREE.MeshStandardMaterial[], head: [] as THREE.MeshStandardMaterial[] };
    o.traverse((x) => {
      const mat = (x as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!mat || !(x as THREE.Mesh).isMesh) return;
      if (mat.name === 'Brakelight') m.brake.push(mat);
      if (mat.name === 'Signallight') m.signal.push(mat);
      if (mat.name === 'Headlight') m.head.push(mat);
    });
    return m;
  }

  private path(a: Agent): THREE.Vector3[] { return a.onConn ? this.net.connectors[a.id].pts : this.net.lanes[a.id].pts; }
  private pathLen(a: Agent) { return a.onConn ? this.net.connectors[a.id].len : this.net.lanes[a.id].len; }

  /** Place out of sight of the player (far and preferably behind). */
  respawn(a: Agent, player: THREE.Vector3, initial = false, bus = false) {
    const lanes = this.net.lanes.filter((l) => (bus ? this.net.edges[l.edge].name === 'שדרות הים' : this.net.edges[l.edge].kind !== 'alley'));
    for (let tries = 0; tries < 60; tries++) {
      const l = lanes[Math.floor(Math.random() * lanes.length)];
      const s = Math.random() * l.len;
      const p = polyAt(l.pts, s).p;
      const d = p.distanceTo(player);
      if (d < (initial ? 25 : 150)) continue;
      if (this.agents.some((o) => o !== a && o.pos.distanceTo(p) < 14)) continue;
      a.onConn = false; a.id = l.id; a.s = s; a.v = initial ? l.speed / 3.6 * 0.7 : 0;
      a.v0 = (l.speed / 3.6) * (0.85 + Math.random() * 0.2) * (bus ? 0.8 : 1);
      a.nextConn = this.pickConn(l);
      a.lateral = 0; a.laneChangeT = 0; a.hazard = 0;
      a.pos.copy(p);
      return;
    }
  }
  private pickConn(l: Lane): number {
    if (!l.next.length) return -1;
    const opts = l.next.map((c) => this.net.connectors[c]);
    const w = opts.map((c) => (c.turn === 'S' ? 3 : 1));
    let r = Math.random() * w.reduce((x, y) => x + y, 0);
    for (let i = 0; i < opts.length; i++) { r -= w[i]; if (r <= 0) return opts[i].id; }
    return opts[0].id;
  }

  /** IDM acceleration toward a leader at gap g with closing speed dv. */
  private idm(v: number, v0: number, g: number, dv: number) {
    const a = 1.6, b = 2.6, s0 = 2.2, T = 1.3;
    const ss = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)));
    return a * (1 - Math.pow(v / Math.max(v0, 0.1), 4) - Math.pow(ss / Math.max(g, 0.1), 2));
  }

  /** Decides whether the agent must stop at the end of its lane (signal, yield, roundabout). */
  private mustStop(a: Agent, remaining: number): boolean {
    if (a.onConn || a.nextConn < 0) return false;
    const c = this.net.connectors[a.nextConn];
    const node = this.net.nodes[c.node];
    const sig: Signal | undefined = this.city.signals.get(node.id);
    if (sig) {
      const s = sig.state(c.axis);
      if (s === 'G' || s === 'FG') return false;
      if (s === 'Y' && remaining < a.v * a.v / (2 * 3.5)) return false; // cannot stop comfortably: proceed
      return true;
    }
    // yield: minor (north-south) approaches and roundabout entries give way to vehicles near the node
    const lane = this.net.lanes[a.id];
    const minor = node.kind === 'round' || (Math.abs(lane.pts[1].z - lane.pts[0].z) > Math.abs(lane.pts[1].x - lane.pts[0].x) && node.edges.length > 2);
    if (!minor || remaining > 14) return false;
    const center = new THREE.Vector3(node.x, 0, node.z);
    for (const o of this.agents) {
      if (o === a) continue;
      const d = o.pos.distanceTo(center);
      if (d > (node.kind === 'round' ? 22 : 26)) continue;
      if (o.onConn && this.net.connectors[o.id].node === node.id && o.v > 1) return true;
      if (!o.onConn && this.net.lanes[o.id].to === node.id && o.v > 2 && node.kind !== 'round') {
        const ol = this.net.lanes[o.id];
        const oMinor = Math.abs(ol.pts[1].z - ol.pts[0].z) > Math.abs(ol.pts[1].x - ol.pts[0].x);
        if (!oMinor) return true;
      }
    }
    a.waitT += 0; return false;
  }

  /** Called at fixed rate. player = position/velocity of the player car for following + respawn. */
  step(dt: number, player: { p: THREE.Vector3; dir: THREE.Vector3; v: number; braking: boolean }, pedObstacle: (p: THREE.Vector3, dir: THREE.Vector3, range: number) => number) {
    this.t += dt;
    for (const a of this.agents) {
      const L = this.pathLen(a);
      // leader search (same heading, in my lane corridor)
      let gap = 1e9, dv = 0;
      const fwd = a.dir;
      const check = (p: THREE.Vector3, ov: number, olen: number) => {
        const rel = p.clone().sub(a.pos);
        const along = rel.dot(fwd), lat = Math.abs(rel.x * fwd.z - rel.z * fwd.x);
        if (along > 0 && along < 70 && lat < 1.9) { const g = along - (a.len + olen) / 2; if (g < gap) { gap = g; dv = a.v - ov; } }
      };
      for (const o of this.agents) if (o !== a) check(o.pos, o.v * Math.max(0, o.dir.dot(fwd)), o.len);
      check(player.p, player.v * Math.max(0, player.dir.dot(fwd)), 4.4);
      const remaining = L - a.s;
      if (!a.onConn && this.mustStop(a, remaining) && remaining < 60) { const g = remaining - 6.2; if (g < gap) { gap = Math.max(0.1, g); dv = a.v; } }
      const ped = pedObstacle(a.pos, fwd, 28);
      if (ped < gap) { gap = Math.max(0.1, ped - 3); dv = a.v; }
      let acc = this.idm(a.v, a.hazard > 0 ? 0 : a.v0 * (a.onConn && this.net.connectors[a.id].turn !== 'S' ? 0.55 : 1), gap, dv);
      if (a.hazard > 0) { a.hazard -= dt; acc = Math.min(acc, -3); }
      a.v = Math.max(0, a.v + Math.max(-7, acc) * dt);
      a.s += a.v * dt;
      a.stopT = acc < -0.8 || a.v < 0.3 ? 0.3 : Math.max(0, a.stopT - dt);
      // advance along graph
      while (a.s > this.pathLen(a)) {
        a.s -= this.pathLen(a);
        if (a.onConn) { const c = this.net.connectors[a.id]; a.onConn = false; a.id = c.to; a.nextConn = this.pickConn(this.net.lanes[a.id]); a.v0 = this.net.lanes[a.id].speed / 3.6 * (0.85 + Math.random() * 0.2) * (a.kind === 'bus' ? 0.8 : 1); }
        else if (a.nextConn >= 0) { a.onConn = true; a.id = a.nextConn; }
        else { this.respawn(a, player.p); break; }
      }
      // lane change to overtake a slow leader on multi-lane edges
      if (!a.onConn && a.laneChangeT <= 0 && gap < 30 && a.v < a.v0 * 0.7 && a.kind !== 'bus') {
        const l = this.net.lanes[a.id];
        const alt = this.net.lanes.find((o) => o.edge === l.edge && o.dir === l.dir && Math.abs(o.index - l.index) === 1);
        if (alt && a.s < l.len - 40) {
          const altP = polyAt(alt.pts, a.s).p;
          const free = this.agents.every((o) => o === a || o.pos.distanceTo(altP) > 14) && altP.distanceTo(player.p) > 10;
          if (free) { a.prevLateral = (alt.index - l.index) * 3.4; a.laneChangeT = 3; a.id = alt.id; a.nextConn = this.pickConn(alt); }
        }
      }
      if (a.laneChangeT > 0) a.laneChangeT -= dt;
      // pose
      const { p, d } = polyAt(this.path(a), a.s);
      const look = polyAt(this.path(a), Math.min(this.pathLen(a), a.s + 2.5));
      const dir = look.p.clone().sub(p);
      if (dir.lengthSq() > 1e-4) a.dir.copy(dir.normalize()); else a.dir.copy(d);
      const lat = a.laneChangeT > 0 ? a.prevLateral * (a.laneChangeT / 3) ** 2 : 0;
      const right = new THREE.Vector3(-a.dir.z, 0, a.dir.x);
      a.pos.copy(p).addScaledVector(right, -lat);
      const yaw = Math.atan2(a.dir.x, a.dir.z);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      a.body.setNextKinematicTranslation({ x: a.pos.x, y: 0, z: a.pos.z });
      a.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      // indicators: on turn connectors and the last 35 m before a turn, or while changing lanes
      const turn = a.onConn ? this.net.connectors[a.id].turn : a.nextConn >= 0 && remaining < 35 ? this.net.connectors[a.nextConn].turn : 'S';
      a.blink = a.laneChangeT > 0 ? (a.prevLateral > 0 ? 1 : -1) : turn === 'L' ? -1 : turn === 'R' ? 1 : 0;
    }
  }

  /** Visual update every frame. */
  update(dt: number, playerPos: THREE.Vector3) {
    void dt;
    const blinkOn = Math.floor(this.t / 0.375) % 2 === 0;
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1), Z = new THREE.Vector3(0, 0, 0);
    let taxi = 0;
    for (const a of this.agents) {
      const t = a.body.translation(), r = a.body.rotation();
      P.set(t.x, t.y, t.z); Q.set(r.x, r.y, r.z, r.w);
      const near = P.distanceToSquared(playerPos) < 380 * 380;
      const brake = a.stopT > 0 ? 1 : this.night ? 0.35 : 0, sig = (a.blink !== 0 || a.hazard > 0) && blinkOn ? 1 : 0, head = this.night ? 1 : 0;
      if (a.obj) {
        a.obj.position.copy(P); a.obj.quaternion.copy(Q); a.obj.visible = near;
        for (const m of a.mats.brake) m.emissiveIntensity = brake * 5;
        for (const m of a.mats.signal) m.emissiveIntensity = sig * 5;
        continue;
      }
      M.compose(P, Q, near ? S : Z);
      this.cars.set(a.slot, M);
      this.cars.lamps(a.slot, head, brake, sig);
      if (a.kind === 'taxi') { const tm = new THREE.Matrix4().compose(new THREE.Vector3(0, 1.23, -0.35).applyQuaternion(Q).add(P), Q, near ? S : Z); this.taxiSigns.setMatrixAt(taxi++, tm); }
    }
    this.taxiSigns.count = taxi; this.taxiSigns.instanceMatrix.needsUpdate = true;
    this.cars.commit();
  }

  /** Player hit an agent: it stops with hazards on. */
  onHit(collider: RAPIER_NS.Collider) {
    const a = this.agents.find((x) => x.body.handle === collider.parent()?.handle);
    if (a) { a.hazard = 8; a.v = 0; }
    return !!a;
  }
  nearest(p: THREE.Vector3, n: number) { return [...this.agents].sort((a, b) => a.pos.distanceToSquared(p) - b.pos.distanceToSquared(p)).slice(0, n); }
  get connectorsUsed(): Connector[] { return []; }
}
