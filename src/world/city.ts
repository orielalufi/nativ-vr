// Builds the fictional Israeli city נאות החוף from the road network: road
// surfaces, raised sidewalks with painted curbs (red-white / blue-white /
// yellow-white), Israeli markings, buildings by district, props, signals,
// signs, beach, sea, highway and hills. Static geometry is merged per
// material; repeated props are instanced. Colliders are created in Rapier and
// tagged with a surface type used for tyre grip.
import * as THREE from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoadNetwork, buildNeotHahof, right, type REdge } from './roads';
import { pbr, paintMaterial, canvasTex, GLOBAL, patchMaterial } from './materials';
import { instanceGLB, M, TrafficLightKit, busShelter, makeTreeGeometry, makePalmGeometry, solarHeaterGeometry, fuelPump, metal, buildCarProxy, CarInstances } from './props';
import { sign } from './signs';
import type { Progress } from '../core/assets';

type R = typeof RAPIER_NS;
export type Surface = 'asphalt' | 'sidewalk' | 'gravel' | 'dirt' | 'curb' | 'sand' | 'marking';
const SURF_CODES: Surface[] = ['dirt', 'asphalt', 'sidewalk', 'gravel', 'sand', 'curb', 'marking'];

export type SignalState = 'G' | 'FG' | 'Y' | 'R' | 'RY';
export class Signal {
  t = 0;
  heads: { axis: number; lenses: THREE.Mesh[] }[] = [];
  peds: { axis: number; r: THREE.Mesh; g: THREE.Mesh }[] = [];
  constructor(public node: number, offset: number) { this.t = offset; }
  static CYCLE = 56;
  state(axis: number): SignalState {
    const tt = (this.t + (axis ? 28 : 0)) % Signal.CYCLE;
    return tt < 2 ? 'RY' : tt < 20 ? 'G' : tt < 23 ? 'FG' : tt < 26 ? 'Y' : 'R';
  }
  /** Pedestrians crossing a road of `axis` walk while the OTHER axis has green. */
  pedWalk(axis: number) { const s = this.state(1 - axis); return s === 'G' || s === 'FG'; }
  update(dt: number) {
    this.t = (this.t + dt) % Signal.CYCLE;
    const blink = Math.floor(this.t * 2) % 2 === 0;
    for (const h of this.heads) {
      const s = this.state(h.axis);
      const on = [s === 'R' || s === 'RY', s === 'Y' || s === 'RY', s === 'G' || (s === 'FG' && blink)];
      h.lenses.forEach((l, i) => { (l.material as THREE.MeshStandardMaterial).emissiveIntensity = on[i] ? 6 : 0.02; });
    }
    for (const p of this.peds) {
      const walk = this.pedWalk(p.axis);
      const flashing = walk && this.state(1 - p.axis) === 'FG';
      (p.g.material as THREE.MeshStandardMaterial).emissiveIntensity = walk && (!flashing || blink) ? 4 : 0.02;
      (p.r.material as THREE.MeshStandardMaterial).emissiveIntensity = walk ? 0.02 : 4;
    }
  }
}

export interface Crosswalk { a: THREE.Vector3; b: THREE.Vector3; node: number; axis: number; edge: number }
interface Rect { x0: number; z0: number; x1: number; z1: number }

class Batch {
  map = new Map<THREE.Material, THREE.BufferGeometry[]>();
  add(m: THREE.Material, g: THREE.BufferGeometry) {
    if (!this.map.has(m)) this.map.set(m, []);
    const ng = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(ng.attributes)) if (!['position', 'normal', 'uv'].includes(k)) ng.deleteAttribute(k);
    this.map.get(m)!.push(ng);
  }
  flush(parent: THREE.Object3D, shadowCast = false) {
    for (const [m, gs] of this.map) {
      const merged = mergeGeometries(gs);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, m);
      mesh.receiveShadow = true;
      mesh.castShadow = shadowCast;
      mesh.matrixAutoUpdate = false;
      mesh.userData.keep = true;
      parent.add(mesh);
    }
    this.map.clear();
  }
}

/** Horizontal rectangle with world-space UVs (tile metres). */
function hRect(x0: number, z0: number, x1: number, z1: number, y: number, tile: number) {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  g.rotateX(-Math.PI / 2);
  g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
  worldUV(g, tile);
  return g;
}
function worldUV(g: THREE.BufferGeometry, tile: number) {
  const p = g.getAttribute('position'), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / tile; uv[i * 2 + 1] = p.getZ(i) / tile; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
/** Oriented strip on the ground along a→b with half-width hw (UV: u across, v along, metres/tile). */
function strip(a: THREE.Vector3, b: THREE.Vector3, hw: number, y: number, tile: number, worldTile = true) {
  const d = b.clone().sub(a), L = d.length(); d.normalize();
  const r = right(d).multiplyScalar(hw);
  const pts = [a.clone().sub(r), a.clone().add(r), b.clone().add(r), b.clone().sub(r)];
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array([pts[0].x, y, pts[0].z, pts[1].x, y, pts[1].z, pts[2].x, y, pts[2].z, pts[0].x, y, pts[0].z, pts[2].x, y, pts[2].z, pts[3].x, y, pts[3].z]);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  // winding so the normal faces +Y
  const n = new THREE.Vector3().crossVectors(pts[1].clone().sub(pts[0]), pts[2].clone().sub(pts[0]));
  if (n.y < 0) { const p = g.getAttribute('position').array as Float32Array; for (const i of [1, 4]) { const j = i === 1 ? 2 : 5; for (let k = 0; k < 3; k++) { const t = p[i * 3 + k]; p[i * 3 + k] = p[j * 3 + k]; p[j * 3 + k] = t; } } }
  g.computeVertexNormals();
  if (worldTile) worldUV(g, tile);
  else {
    const uv = new Float32Array(12), P = g.getAttribute('position');
    for (let i = 0; i < 6; i++) { const v = new THREE.Vector3(P.getX(i), 0, P.getZ(i)).sub(a); uv[i * 2] = v.dot(right(d).normalize()) / tile; uv[i * 2 + 1] = v.dot(d) / tile; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  void L;
  return g;
}
/** Vertical wall quad from a to b (outward normal = right of a→b), UV in metres / (tu, tv). */
function wall(a: THREE.Vector3, b: THREE.Vector3, y0: number, y1: number, tu: number, tv: number, u0 = 0, v0 = 0) {
  const L = a.distanceTo(b);
  const g = new THREE.BufferGeometry();
  const P = [a.x, y0, a.z, b.x, y0, b.z, b.x, y1, b.z, a.x, y0, a.z, b.x, y1, b.z, a.x, y1, a.z];
  const U = [u0, v0, u0 + L / tu, v0, u0 + L / tu, v0 + (y1 - y0) / tv, u0, v0, u0 + L / tu, v0 + (y1 - y0) / tv, u0, v0 + (y1 - y0) / tv];
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.computeVertexNormals();
  // ensure outward = right(a->b)
  const n = new THREE.Vector3(g.getAttribute('normal').getX(0), 0, g.getAttribute('normal').getZ(0));
  if (n.dot(right(b.clone().sub(a).normalize())) < 0) {
    const p = g.getAttribute('position').array as Float32Array, u = g.getAttribute('uv').array as Float32Array;
    for (const [i, j] of [[1, 2], [4, 5]]) { for (let k = 0; k < 3; k++) { const t = p[i * 3 + k]; p[i * 3 + k] = p[j * 3 + k]; p[j * 3 + k] = t; } for (let k = 0; k < 2; k++) { const t = u[i * 2 + k]; u[i * 2 + k] = u[j * 2 + k]; u[j * 2 + k] = t; } }
    g.computeVertexNormals();
  }
  return g;
}
const V = (x: number, z: number) => new THREE.Vector3(x, 0, z);

/** Facade atlas: 4 floors x 4 modules (3.2 m x 3.1 m each) with rollershutter windows, sills, AC units, balconies. */
function facadeTextures(style: 'stone' | 'white' | 'grey', seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const base = style === 'stone' ? '#d8c7a4' : style === 'white' ? '#eeeae2' : '#b9b6ae';
  const lit: boolean[] = [];
  const map = canvasTex(1024, 1024, (g) => {
    g.fillStyle = base; g.fillRect(0, 0, 1024, 1024);
    // stone courses / plaster noise
    for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '0,0,0' : '255,255,255'},${rnd() * 0.05})`; g.fillRect(rnd() * 1024, rnd() * 1024, 2 + rnd() * 40, 1 + rnd() * 6); }
    if (style === 'stone') { g.strokeStyle = 'rgba(90,70,40,0.22)'; g.lineWidth = 1.5; for (let y = 0; y < 1024; y += 21) { g.beginPath(); g.moveTo(0, y); g.lineTo(1024, y); g.stroke(); for (let x = (y / 21) % 2 ? 0 : 34; x < 1024; x += 68) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 21); g.stroke(); } } }
    for (let f = 0; f < 4; f++) for (let m = 0; m < 4; m++) {
      const x = m * 256, y = f * 256, balcony = style === 'white' ? m % 2 === 0 : rnd() < 0.3;
      const wx = x + 58, wy = y + 52, ww = 140, wh = 132;
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(wx - 6, wy - 6, ww + 12, wh + 12); // reveal shadow
      const shut = 0.15 + rnd() * 0.75;
      const glassGrad = g.createLinearGradient(wx, wy, wx + ww, wy + wh); glassGrad.addColorStop(0, '#2c3a44'); glassGrad.addColorStop(1, '#101820');
      g.fillStyle = glassGrad; g.fillRect(wx, wy, ww, wh);
      g.fillStyle = style === 'grey' ? '#8f8c86' : '#c9c2b4';
      g.fillRect(wx, wy, ww, wh * shut);
      g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1; for (let k = wy + 4; k < wy + wh * shut; k += 6) { g.beginPath(); g.moveTo(wx, k); g.lineTo(wx + ww, k); g.stroke(); }
      g.fillStyle = '#e8e4dc'; g.fillRect(wx - 10, wy + wh + 2, ww + 20, 10); // sill
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(wx - 10, wy + wh + 12, ww + 20, 6);
      if (balcony) { g.fillStyle = style === 'white' ? '#f6f4ef' : '#cfc6b3'; g.fillRect(x + 10, y + 196, 236, 44); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + 10, y + 240, 236, 8); }
      if (rnd() < 0.35) { g.fillStyle = '#e9e9e6'; g.fillRect(wx + ww + 16, wy + wh - 60, 44, 36); g.fillStyle = '#9a9a96'; for (let k = 0; k < 5; k++) g.fillRect(wx + ww + 20, wy + wh - 56 + k * 7, 36, 2); }
      lit.push(rnd() < 0.38);
      (lit as unknown as { shut: number[] }).shut = [...((lit as unknown as { shut?: number[] }).shut ?? []), shut];
    }
  });
  const shut = (lit as unknown as { shut: number[] }).shut;
  const emissive = canvasTex(512, 512, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, 512, 512);
    for (let f = 0; f < 4; f++) for (let m = 0; m < 4; m++) {
      const i = f * 4 + m; if (!lit[i]) continue;
      const warm = rnd() < 0.7;
      g.fillStyle = warm ? `hsl(${32 + rnd() * 12} 85% ${48 + rnd() * 12}%)` : `hsl(205 40% ${60 + rnd() * 10}%)`;
      const wx = (m * 256 + 58) / 2, wy = (f * 256 + 52) / 2, ww = 70, wh = 66;
      g.fillRect(wx, wy + wh * shut[i], ww, wh * (1 - shut[i]));
    }
  });
  map.wrapS = map.wrapT = emissive.wrapS = emissive.wrapT = THREE.RepeatWrapping;
  return { map, emissive };
}

function shopfrontTexture(names: string[]) {
  const t = canvasTex(1024, 256, (g) => {
    g.fillStyle = '#2b2b2b'; g.fillRect(0, 0, 1024, 256);
    names.forEach((n, i) => {
      const x = i * 256;
      const hue = (i * 83 + n.length * 37) % 360;
      g.fillStyle = `hsl(${hue} 55% 34%)`; g.fillRect(x + 6, 8, 244, 58);
      g.fillStyle = '#fff'; g.font = '700 40px Heebo'; g.textAlign = 'center'; g.fillText(n, x + 128, 52);
      const grd = g.createLinearGradient(0, 74, 0, 250); grd.addColorStop(0, '#5b6a70'); grd.addColorStop(1, '#1c2428');
      g.fillStyle = grd; g.fillRect(x + 14, 76, 228, 172);
      g.fillStyle = '#9aa'; g.fillRect(x + 126, 76, 4, 172);
      g.fillStyle = 'rgba(255,240,200,0.25)'; for (let k = 0; k < 4; k++) g.fillRect(x + 30 + k * 52, 170 + (k % 2) * 20, 30, 60);
    });
  });
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

const SHOPS = ['קפה ים', 'פיצה נאות', 'מכולת', 'בית מרקחת', 'פלאפל', 'סלולר', 'מאפייה', 'בנק החוף', 'ספרים', 'פרחים', 'שווארמה', 'אופטיקה'];

export class City {
  group = new THREE.Group();
  net: RoadNetwork = buildNeotHahof();
  signals = new Map<number, Signal>();
  lampHeads: THREE.Vector3[] = [];
  crosswalks: Crosswalk[] = [];
  pedLoops: THREE.Vector3[][] = [];
  parkingBays: { c: THREE.Vector3; yaw: number; id: number }[] = [];
  nightMats: { m: THREE.MeshStandardMaterial; day: number; night: number }[] = [];
  surfaceOfCollider = new Map<number, Surface>();
  spawn = { p: new THREE.Vector3(), yaw: 0 };
  schoolLot: Rect = { x0: -292, z0: -172, x1: -204, z1: -24 };
  gasLot: Rect = { x0: 200, z0: -62, x1: 292, z1: -10 };
  mallLot: Rect = { x0: 0, z0: -90, x1: 90, z1: 0 };
  garage = { p: new THREE.Vector3(250, 0, -36), yaw: Math.PI / 2 };
  private grid = new Uint8Array(600 * 450);
  private R!: R;
  private world!: RAPIER_NS.World;
  private trees: THREE.Matrix4[] = [];
  private palms: THREE.Matrix4[] = [];
  private lamps: THREE.Matrix4[] = [];
  private props: Record<string, THREE.Matrix4[]> = {};
  parked: THREE.Matrix4[] = [];
  heightfieldCheck = '';
  covered: THREE.Matrix4[] = [];

  /** 2 m surface raster covering x[-600,600] z[-450,450]. */
  surfaceAt(x: number, z: number): Surface {
    const i = Math.floor((x + 600) / 2), j = Math.floor((z + 450) / 2);
    if (i < 0 || j < 0 || i >= 600 || j >= 450) return 'dirt';
    return SURF_CODES[this.grid[j * 600 + i]];
  }
  private paint(r: Rect, s: Surface) {
    const code = SURF_CODES.indexOf(s);
    for (let z = Math.floor((Math.min(r.z0, r.z1) + 450) / 2); z <= Math.floor((Math.max(r.z0, r.z1) + 450) / 2); z++)
      for (let x = Math.floor((Math.min(r.x0, r.x1) + 600) / 2); x <= Math.floor((Math.max(r.x0, r.x1) + 600) / 2); x++)
        if (x >= 0 && z >= 0 && x < 600 && z < 450) this.grid[z * 600 + x] = code;
  }
  private box(x: number, y: number, z: number, hx: number, hy: number, hz: number, surf: Surface, yaw = 0) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const c = this.world.createCollider(this.R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation(q).setFriction(0.9));
    this.surfaceOfCollider.set(c.handle, surf);
    return c;
  }
  private pole(x: number, z: number, r = 0.14, h = 3) {
    const c = this.world.createCollider(this.R.ColliderDesc.cylinder(h / 2, r).setTranslation(x, h / 2, z));
    this.surfaceOfCollider.set(c.handle, 'curb');
  }

  async build(RAPIER: R, world: RAPIER_NS.World, glb: Record<string, GLTF>, p: Progress) {
    this.R = RAPIER; this.world = world;
    p.add(5); // five geometry build phases below report as progress ticks
    const [asphalt, pave, ground, sand, gravel, concrete, bark, brick] = await Promise.all([
      pbr('asphalt_02', p, { wettable: true, puddles: true }),
      pbr('checkered_pavement_tiles', p, { wettable: true }),
      pbr('aerial_grass_rock', p, {}),
      pbr('coast_sand_01', p, {}),
      pbr('gravel_concrete_03', p, { wettable: true }),
      pbr('concrete_floor_01', p, { wettable: true }),
      pbr('bark_brown_02', p, { antiTile: false }),
      pbr('red_brick_03', p, {}),
    ]);
    const roofMat = await pbr('brushed_concrete', p, {});
    const B = new Batch();
    const net = this.net;
    const hw = (e: REdge) => net.halfWidth(e) + 0.35;

    // ground (dry Mediterranean scrub), with Rapier ground collider
    B.add(ground, hRect(-700, -520, 700, 196, -0.03, 9));
    this.box(0, -0.5, 0, 800, 0.5, 600, 'asphalt');
    // beach + sea
    B.add(sand, hRect(-700, 196, 700, 330, -0.02, 6));
    this.paint({ x0: -600, z0: 196, x1: 600, z1: 450 }, 'sand');

    // roads
    for (const e of net.edges) {
      const a = net.nodes[e.a], b = net.nodes[e.b];
      const w = hw(e);
      B.add(asphalt, strip(V(a.x, a.z), V(b.x, b.z), w, 0.0, 5));
      const d = V(b.x - a.x, b.z - a.z).normalize(), r = right(d);
      const n = Math.ceil(V(b.x - a.x, b.z - a.z).length() / 2);
      for (let k = 0; k <= n; k++) {
        const c = V(a.x, a.z).lerp(V(b.x, b.z), k / n);
        const ex = Math.abs(r.x) * w + 1, ez = Math.abs(r.z) * w + 1;
        this.paint({ x0: c.x - ex, z0: c.z - ez, x1: c.x + ex, z1: c.z + ez }, 'asphalt');
        if (e.kind === 'highway') {
          for (const sgn of [-1, 1]) { const sc = c.clone().addScaledVector(r, sgn * (w + 1.6)); this.paint({ x0: sc.x - 1.4, z0: sc.z - 1.4, x1: sc.x + 1.4, z1: sc.z + 1.4 }, 'gravel'); }
        }
      }
      if (e.kind === 'highway') for (const sgn of [-1, 1]) B.add(gravel, strip(V(a.x, a.z).addScaledVector(r, sgn * (w + 1.6)), V(b.x, b.z).addScaledVector(r, sgn * (w + 1.6)), 1.6, -0.005, 4));
    }
    for (const n of net.nodes) {
      if (n.kind === 'round') {
        const ring = new THREE.CircleGeometry(19.5, 48); ring.rotateX(-Math.PI / 2); ring.translate(n.x, 0.001, n.z); worldUV(ring, 5);
        B.add(asphalt, ring);
        this.paint({ x0: n.x - 19, z0: n.z - 19, x1: n.x + 19, z1: n.z + 19 }, 'asphalt');
      } else if (n.radius > 0) B.add(asphalt, hRect(n.x - n.radius, n.z - n.radius, n.x + n.radius, n.z + n.radius, 0.001, 5));
    }
    p.tick(p.current);

    // lots at road level
    for (const [r, s] of [[this.schoolLot, 'asphalt'], [this.gasLot, 'asphalt']] as [Rect, Surface][]) { B.add(asphalt, hRect(r.x0, r.z0, r.x1, r.z1, 0.0005, 5)); this.paint(r, s); }

    // raised blocks with curbs
    const X = [-180, -90, 0, 90, 180], Z = [-180, -90, 0, 90, 180];
    const curbMats = this.curbMaterials();
    const edgeW = (i: number, j: number, horiz: boolean) => {
      // half-width of the road along grid line i (vertical) or j (horizontal)
      const e = net.edges.find((e) => { const a = net.nodes[e.a], b = net.nodes[e.b]; return horiz ? a.z === Z[j] && b.z === Z[j] : a.x === X[i] && b.x === X[i]; });
      return e ? hw(e) : 4;
    };
    const blocks: { r: Rect; i: number; j: number }[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const r = { x0: X[i] + edgeW(i, 0, false), x1: X[i + 1] - edgeW(i + 1, 0, false), z0: Z[j] + edgeW(0, j, true), z1: Z[j + 1] - edgeW(0, j + 1, true) };
      blocks.push({ r, i, j });
    }
    // outer frontage strips (sidewalks beside roads outside the 4x4 grid)
    const outer: Rect[] = [
      { x0: -300 + 4, z0: 8.8, x1: -180 - 3.75, z1: 14 }, { x0: 180 + 3.75, z0: 8.8, x1: 300 - 4, z1: 14 },
      { x0: -300 + 4, z0: -14, x1: -180 - 3.75, z1: -8.8 },
      { x0: -186, z0: 183.75, x1: 186, z1: 196 }, // beach promenade
    ];
    for (const b of blocks) {
      const lot = b.i === 2 && b.j === 1; // commercial parking lot: road level, open
      if (lot) { this.mallParking(B, b.r, asphalt, curbMats.plain); continue; }
      this.raisedBlock(B, b.r, pave, curbMats, b.i, b.j);
    }
    for (const r of outer) this.raisedBlock(B, r, pave, curbMats, -1, -1);
    p.tick(p.current);

    // avenue median (raised, planted) + highway barriers
    for (const e of net.edges) {
      const a = net.nodes[e.a], b = net.nodes[e.b], d = V(b.x - a.x, b.z - a.z).normalize();
      const A = V(a.x, a.z).addScaledVector(d, a.radius + 1), Bp = V(b.x, b.z).addScaledVector(d, -(b.radius + 1));
      if (e.median > 0 && e.kind !== 'highway') {
        B.add(pave, strip(A, Bp, e.median / 2 - 0.1, 0.16, 1.2));
        const L = A.distanceTo(Bp), mid = A.clone().lerp(Bp, 0.5);
        this.box(mid.x, 0.08, mid.z, Math.abs(d.x) * L / 2 + Math.abs(d.z) * e.median / 2, 0.08, Math.abs(d.z) * L / 2 + Math.abs(d.x) * e.median / 2, 'curb');
        for (const sgn of [-1, 1]) {
          const off = right(d).multiplyScalar(sgn * (e.median / 2 - 0.1));
          B.add(curbMats.plain, wall(sgn > 0 ? A.clone().add(off) : Bp.clone().add(off), sgn > 0 ? Bp.clone().add(off) : A.clone().add(off), 0, 0.16, 1, 1));
        }
        for (let s = 8; s < L - 4; s += 16) { const c = A.clone().addScaledVector(d, s); this.trees.push(M(c.x, 0.16, c.z, s * 1.3)); this.pole(c.x, c.z, 0.2); }
      }
      if (e.kind === 'highway') this.barrier(B, A, Bp, concrete);
    }
    p.tick(p.current);

    this.markings(B);
    this.buildings(B, blocks, roofMat, brick, glb);
    p.tick(p.current);
    this.furniture(glb);
    this.landmarks(B, glb, concrete);
    this.beachAndSea(B);
    this.hills(B, ground, gravel);
    B.flush(this.group);
    this.vegetation(bark);
    this.instanceAll(glb);
    this.mergeStatic();
    p.tick(p.current);

    // spawn: avenue, east-bound right lane near the start of the detailed block
    const lane = net.lanes.find((l) => net.edges[l.edge].name === 'שדרות הים' && l.dir === 1 && l.index === 0 && net.nodes[l.from].x === -90)!;
    const sp = net.laneAt(lane, 14);
    this.spawn.p.copy(sp.p);
    this.spawn.yaw = Math.atan2(sp.d.x, sp.d.z);
  }

  private curbMaterials() {
    const mk = (a: string, b: string) => {
      const t = canvasTex(256, 32, (g) => { g.fillStyle = a; g.fillRect(0, 0, 128, 32); g.fillStyle = b; g.fillRect(128, 0, 128, 32); for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`; g.fillRect(Math.random() * 256, Math.random() * 32, 3, 2); } });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.8 });
      patchMaterial(m, { antiTile: false, wettable: true });
      return m;
    };
    const plain = new THREE.MeshStandardMaterial({ color: 0xa9a59c, roughness: 0.9 });
    patchMaterial(plain, { antiTile: false, wettable: true });
    return { plain, redWhite: mk('#c3222a', '#eeeeea'), blueWhite: mk('#1f56a8', '#eeeeea'), yellowWhite: mk('#e7b800', '#eeeeea') };
  }

  /** Raised pavement block (top 0.15 m) with painted curbs; red-white within 12 m of corners. */
  private raisedBlock(B: Batch, r: Rect, pave: THREE.Material, cm: ReturnType<City['curbMaterials']>, i: number, j: number) {
    const H = 0.15;
    B.add(pave, hRect(r.x0, r.z0, r.x1, r.z1, H, 1.2));
    this.box((r.x0 + r.x1) / 2, H / 2, (r.z0 + r.z1) / 2, (r.x1 - r.x0) / 2, H / 2, (r.z1 - r.z0) / 2, 'sidewalk');
    this.paint(r, 'sidewalk');
    const c = [V(r.x0, r.z0), V(r.x1, r.z0), V(r.x1, r.z1), V(r.x0, r.z1)];
    for (let k = 0; k < 4; k++) {
      // outward normal must point away from the block: walk the perimeter so right(a->b) is outward
      const a = c[(k + 1) % 4], b = c[k];
      const L = a.distanceTo(b), d = b.clone().sub(a).normalize();
      const seg = (s0: number, s1: number, m: THREE.Material) => { if (s1 - s0 > 0.05) B.add(m, wall(a.clone().addScaledVector(d, s0), a.clone().addScaledVector(d, s1), 0, H, 0.5, 1)); };
      const corner = Math.min(12, L / 3);
      const mid = (i + j + k) % 3 === 0 ? cm.blueWhite : cm.plain;
      seg(0, corner, cm.redWhite); seg(corner, L - corner, mid); seg(L - corner, L, cm.redWhite);
    }
    // pedestrian loop 1.8 m inside the curb
    const inset = 1.8;
    this.pedLoops.push([V(r.x0 + inset, r.z0 + inset), V(r.x1 - inset, r.z0 + inset), V(r.x1 - inset, r.z1 - inset), V(r.x0 + inset, r.z1 - inset)]);
    // lamps along the curb every 28 m, facing the road
    for (let k = 0; k < 4; k++) {
      const a = c[k], b = c[(k + 1) % 4], L = a.distanceTo(b), d = b.clone().sub(a).normalize();
      const out = right(d).negate(); // towards the road for this winding
      for (let s = 10; s < L - 6; s += 28) {
        const q = a.clone().addScaledVector(d, s).addScaledVector(out, -0.7);
        const yaw = Math.atan2(out.x, out.z);
        this.lamps.push(M(q.x, H, q.z, yaw, 1.5));
        this.lampHeads.push(new THREE.Vector3(q.x, 5.6, q.z).addScaledVector(out, 0.45));
        this.pole(q.x, q.z, 0.12, 5);
        if (i >= 0 && (s / 28) % 2 < 1 && (i + j) % 2 === 0) { const tq = q.clone().addScaledVector(d, 14); if (s + 14 < L - 6) { this.trees.push(M(tq.x, H, tq.z, s, 0.8)); this.pole(tq.x, tq.z, 0.16); } }
        if ((s / 28 + k) % 4 === 1) (this.props.hydrant ??= []).push(M(q.x + d.x * 3, H, q.z + d.z * 3, yaw + Math.PI));
        if ((s / 28 + k + i) % 5 === 2) (this.props.bench ??= []).push(M(q.x + d.x * 6 - out.x * 1.2, H, q.z + d.z * 6 - out.z * 1.2, yaw + Math.PI));
        if ((s / 28 + j) % 6 === 3) (this.props.ubox ??= []).push(M(q.x - d.x * 4 - out.x * 1.5, H, q.z - d.z * 4 - out.z * 1.5, yaw));
      }
    }
  }

  private mallParking(B: Batch, r: Rect, asphalt: THREE.Material, plain: THREE.Material) {
    B.add(asphalt, hRect(r.x0, r.z0, r.x1, r.z1, 0.0005, 5));
    this.paint(r, 'asphalt');
    const white = paintMaterial(0xf2f2ee);
    let id = 1;
    for (let row = 0; row < 3; row++) {
      const z = r.z0 + 14 + row * 24;
      for (let x = r.x0 + 10; x < r.x1 - 10; x += 2.6) {
        B.add(white, strip(V(x, z - 2.6), V(x, z + 2.6), 0.06, 0.012, 1));
        this.parkingBays.push({ c: V(x + 1.3, z), yaw: 0, id: id++ });
        if ((x * 7 + row * 13) % 5 < 0.9) this.parked.push(M(x + 1.3, 0, z, (row % 2) * Math.PI + (Math.random() - 0.5) * 0.03));
      }
    }
    this.parkingBays.forEach((b, i) => { if (i % 2 === 0) { void plain; } });
  }

  private barrier(B: Batch, a: THREE.Vector3, b: THREE.Vector3, mat: THREE.Material) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.3, 0); shape.lineTo(-0.24, 0.08); shape.lineTo(-0.09, 0.33); shape.lineTo(-0.075, 0.81); shape.lineTo(0.075, 0.81); shape.lineTo(0.09, 0.33); shape.lineTo(0.24, 0.08); shape.lineTo(0.3, 0);
    const L = a.distanceTo(b);
    const g = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false, steps: 1 });
    const d = b.clone().sub(a).normalize();
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.atan2(d.x, d.z)));
    g.translate(a.x, 0, a.z);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.5, uv.getY(i) * 0.5);
    B.add(mat, g);
    const mid = a.clone().lerp(b, 0.5);
    this.box(mid.x, 0.42, mid.z, 0.25, 0.42, L / 2, 'curb', Math.atan2(d.x, d.z));
  }

  private markings(B: Batch) {
    const white = paintMaterial(0xf4f4f0), yellow = paintMaterial(0xf0b400);
    const net = this.net;
    for (const e of net.edges) {
      const a = net.nodes[e.a], b = net.nodes[e.b], d = V(b.x - a.x, b.z - a.z).normalize(), r = right(d);
      const A = V(a.x, a.z).addScaledVector(d, a.radius), Bp = V(b.x, b.z).addScaledVector(d, -b.radius);
      const L = A.distanceTo(Bp);
      const dash = e.kind === 'highway' ? [3, 9] : [2.5, 5];
      const line = (off: number, mat: THREE.Material, dashed: boolean, w = 0.12, s0 = 0, s1 = L) => {
        if (!dashed) { B.add(mat, strip(A.clone().addScaledVector(d, s0).addScaledVector(r, off), A.clone().addScaledVector(d, s1).addScaledVector(r, off), w / 2, 0.012, 1)); return; }
        for (let s = s0; s < s1 - dash[0]; s += dash[0] + dash[1]) B.add(mat, strip(A.clone().addScaledVector(d, s).addScaledVector(r, off), A.clone().addScaledVector(d, s + dash[0]).addScaledVector(r, off), w / 2, 0.012, 1));
      };
      if (e.median === 0) {
        // two-way: dashed centre, solid in the 18 m before each junction
        line(0, white, true, 0.12, 18, L - 18);
        line(0, white, false, 0.12, 0, Math.min(18, L / 2)); line(0, white, false, 0.12, Math.max(L - 18, L / 2), L);
      } else {
        for (const sgn of [-1, 1]) {
          for (let k = 1; k < e.lanesF; k++) line(sgn * (e.median / 2 + k * e.laneW), white, true);
          if (e.kind === 'highway') { line(sgn * (e.median / 2 + 0.25), yellow, false, 0.15); line(sgn * (e.median / 2 + e.lanesF * e.laneW + 0.2), white, false, 0.15); }
        }
      }
      // crosswalks + stop lines at urban junction ends
      for (const [node, s, toward] of [[a, 0, -1], [b, L, 1]] as [typeof a, number, number][]) {
        if (node.kind === 'end' || e.kind === 'highway' || node.edges.length < 2) continue;
        const sc = s - toward * 2.2; // crosswalk centre just outside the junction box
        const width = net.halfWidth(e);
        for (let o = -width + 0.4; o < width - 0.3; o += 1.0) {
          const c = A.clone().addScaledVector(d, sc).addScaledVector(r, o);
          B.add(white, strip(c.clone().addScaledVector(d, -1.5), c.clone().addScaledVector(d, 1.5), 0.25, 0.013, 1));
        }
        const axis = Math.abs(d.x) > Math.abs(d.z) ? 0 : 1;
        this.crosswalks.push({ a: A.clone().addScaledVector(d, sc).addScaledVector(r, -width - 1.5), b: A.clone().addScaledVector(d, sc).addScaledVector(r, width + 1.5), node: node.id, axis, edge: e.id });
        // stop line across the approaching half (approach lanes are on the right of travel direction toward node)
        const sl = s - toward * 4.6;
        const half = toward > 0 ? 1 : -1; // traffic arriving at b travels +d: its lanes are at +r
        const w0 = e.median / 2, w1 = e.median / 2 + (toward > 0 ? e.lanesF : e.lanesB) * e.laneW;
        B.add(white, strip(A.clone().addScaledVector(d, sl).addScaledVector(r, half * w0), A.clone().addScaledVector(d, sl).addScaledVector(r, half * w1), 0.22, 0.013, 1, false));
        void w1;
      }
      // manholes in lanes
      for (let s = 20; s < L - 10; s += 94) { const c = A.clone().addScaledVector(d, s).addScaledVector(r, e.median / 2 + e.laneW * 0.5); (this.props.manhole ??= []).push(M(c.x, 0.0, c.z, s)); }
    }
    // roundabout island + ring markings
    for (const n of net.nodes) if (n.kind === 'round') {
      const isl = new THREE.CylinderGeometry(8, 8.3, 0.3, 40); isl.translate(n.x, 0.15, n.z);
      B.add(new THREE.MeshStandardMaterial({ color: 0x5c7a3a, roughness: 0.95 }), isl);
      const c = this.world.createCollider(this.R.ColliderDesc.cylinder(0.15, 8.2).setTranslation(n.x, 0.15, n.z));
      this.surfaceOfCollider.set(c.handle, 'curb');
      const curbRing = new THREE.TorusGeometry(8.3, 0.16, 6, 48); curbRing.rotateX(Math.PI / 2); curbRing.translate(n.x, 0.12, n.z);
      B.add(this.curbMaterials().redWhite, curbRing);
      this.palms.push(M(n.x, 0.3, n.z, 0, 1.1), M(n.x + 3, 0.3, n.z - 2, 1, 0.9), M(n.x - 2.5, 0.3, n.z + 2.5, 2, 1));
    }
  }

  private buildings(B: Batch, blocks: { r: Rect; i: number; j: number }[], roofMat: THREE.Material, brick: THREE.Material, glb: Record<string, GLTF>) {
    const styles = (['stone', 'white', 'grey'] as const).map((s, i) => {
      const { map, emissive } = facadeTextures(s, 1234 + i * 77);
      const m = new THREE.MeshStandardMaterial({ map, emissiveMap: emissive, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.85, name: 'facade_' + s });
      this.nightMats.push({ m, day: 0, night: 1.1 });
      return m;
    });
    const shopMats = [0, 1, 2].map((k) => {
      const t = shopfrontTexture(SHOPS.slice(k * 4, k * 4 + 4));
      const m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.05, roughness: 0.35, metalness: 0.1 });
      this.nightMats.push({ m, day: 0.05, night: 0.9 });
      return m;
    });
    const heater = solarHeaterGeometry();
    const heaterM: THREE.Matrix4[] = [];
    const H0 = 0.15;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const heroFacade = glb.facade?.scene;
    let heroUsed = 0;
    const building = (a: THREE.Vector3, b: THREE.Vector3, depth: number, floors: number, style: number, shops: boolean) => {
      // a->b is the street frontage; right(a->b) points to the street
      const d = b.clone().sub(a).normalize(), out = right(d), inn = out.clone().negate();
      const c = [a, b, b.clone().addScaledVector(inn, depth), a.clone().addScaledVector(inn, depth)];
      const top = H0 + (shops ? 4.2 : 0) + floors * 3.1;
      const u0 = Math.floor(rnd() * 4) * 0.25;
      for (let k = 0; k < 4; k++) {
        const p0 = c[k], p1 = c[(k + 1) % 4];
        if (shops && k === 0) {
          B.add(shopMats[Math.floor(rnd() * 3)], wall(p0, p1, H0, H0 + 4.2, 25.6, 4.2, u0));
          B.add(styles[style], wall(p0, p1, H0 + 4.2, top, 12.8, 12.4, u0));
        } else B.add(styles[style], wall(p0, p1, H0, top, 12.8, 12.4, u0, k * 0.25));
        B.add(roofMat, wall(p0, p1, top, top + 0.9, 3, 3)); // parapet
      }
      const roof = new THREE.BufferGeometry().setFromPoints([c[0], c[1], c[2], c[0], c[2], c[3]].map((v) => new THREE.Vector3(v.x, top + 0.02, v.z)));
      roof.computeVertexNormals();
      if (roof.getAttribute('normal').getY(0) < 0) roof.setFromPoints([c[0], c[2], c[1], c[0], c[3], c[2]].map((v) => new THREE.Vector3(v.x, top + 0.02, v.z)));
      worldUV(roof, 4); roof.computeVertexNormals();
      B.add(roofMat, roof);
      const mid = a.clone().lerp(c[2], 0.5), L = a.distanceTo(b);
      this.box(mid.x, top / 2, mid.z, L / 2, top / 2, depth / 2, 'curb', Math.atan2(d.x, d.z) - Math.PI / 2);
      for (let k = 0; k < Math.floor(L / 7); k++) {
        const q = a.clone().addScaledVector(d, 3 + k * 7).addScaledVector(inn, depth * 0.5 + (k % 2) * 2.5);
        heaterM.push(M(q.x, top, q.z, Math.atan2(out.x, out.z)));
      }
    };
    for (const bl of blocks) {
      const { r, i, j } = bl;
      if (i === 2 && j === 1) continue; // parking lot
      const inset = 3.2;
      const R2 = { x0: r.x0 + inset, x1: r.x1 - inset, z0: r.z0 + inset, z1: r.z1 - inset };
      const mall = i === 1 && j === 1;
      const industrial = i === 0 && j === 0;
      if (mall) { this.mall(B, R2, brick); continue; }
      const frontOnAvenue = (j === 1 || j === 2);
      // four frontages, walked so right() faces the street
      const sides: [THREE.Vector3, THREE.Vector3, boolean][] = [
        [V(R2.x0, R2.z0), V(R2.x1, R2.z0), j === 2], // south frontage (z0) faces -z: walking +x, right = +z? -> use corrected below
        [V(R2.x1, R2.z0), V(R2.x1, R2.z1), false],
        [V(R2.x1, R2.z1), V(R2.x0, R2.z1), j === 1],
        [V(R2.x0, R2.z1), V(R2.x0, R2.z0), false],
      ];
      for (const [a0, b0, onAv] of sides) {
        // walking a0->b0 counter-clockwise; right() of that points INTO the block, so swap
        const A = b0, Bp = a0;
        const L = A.distanceTo(Bp), d = Bp.clone().sub(A).normalize();
        let s = 0;
        while (s < L - 8) {
          const w = Math.min(L - s, 16 + rnd() * 12);
          const p0 = A.clone().addScaledVector(d, s + 0.5), p1 = A.clone().addScaledVector(d, s + w - 0.5);
          const floors = industrial ? 2 : frontOnAvenue && onAv ? 6 + Math.floor(rnd() * 4) : 3 + Math.floor(rnd() * 5);
          const hero = heroFacade && onAv && heroUsed < 2 && w > 20 && Math.abs(p0.x) < 95 && L > 52 && s === 0;
          if (hero) {
            // licensed detailed facade (Poly Haven) as the frontage of a 51 m building
            const fw = 51.5, q0 = A.clone(), q1 = A.clone().addScaledVector(d, fw);
            const inn = right(d).negate();
            building(q0.clone().addScaledVector(inn, 6.6), q1.clone().addScaledVector(inn, 6.6), 10, 5, 0, false);
            const c = q0.clone().lerp(q1, 0.5), yaw = Math.atan2(right(d).x, right(d).z);
            (this.props.facade ??= []).push(M(c.x, H0 + 2.0, c.z, yaw));
            this.box(c.x, 8.5, c.z, 25.7, 8.5, 3.3, 'curb', yaw);
            heroUsed++;
            s += fw + 1;
            continue;
          }
          building(p0, p1, industrial ? 18 : 12 + rnd() * 3, floors, industrial ? 2 : Math.floor(rnd() * 3), onAv);
          s += w;
        }
      }
    }
    for (const { geo, mat } of heater) { const im = new THREE.InstancedMesh(geo, mat, heaterM.length); heaterM.forEach((m, k) => im.setMatrixAt(k, m)); im.castShadow = true; this.group.add(im); }
  }

  private mall(B: Batch, r: Rect, brick: THREE.Material) {
    const glassTex = canvasTex(512, 512, (g) => {
      const grd = g.createLinearGradient(0, 0, 0, 512); grd.addColorStop(0, '#6f8794'); grd.addColorStop(1, '#22323b');
      g.fillStyle = grd; g.fillRect(0, 0, 512, 512); g.fillStyle = '#c8cdd0';
      for (let x = 0; x <= 512; x += 64) g.fillRect(x - 3, 0, 6, 512);
      for (let y = 0; y <= 512; y += 128) g.fillRect(0, y - 4, 512, 8);
    });
    glassTex.wrapS = glassTex.wrapT = THREE.RepeatWrapping;
    const gm = new THREE.MeshPhysicalMaterial({ map: glassTex, roughness: 0.08, metalness: 0.6, envMapIntensity: 1.5, emissive: 0xfff2d8, emissiveIntensity: 0, emissiveMap: glassTex });
    this.nightMats.push({ m: gm, day: 0, night: 0.25 });
    const c = [V(r.x0, r.z0), V(r.x0, r.z1), V(r.x1, r.z1), V(r.x1, r.z0)];
    for (let k = 0; k < 4; k++) { B.add(k % 2 ? gm : brick, wall(c[k], c[(k + 1) % 4], 0.15, 15, 8, 8)); }
    const roof = hRect(r.x0, r.z0, r.x1, r.z1, 15, 6);
    B.add(brick, roof);
    this.box((r.x0 + r.x1) / 2, 7.5, (r.z0 + r.z1) / 2, (r.x1 - r.x0) / 2, 7.5, (r.z1 - r.z0) / 2, 'curb');
    const signT = canvasTex(1024, 256, (g) => { g.fillStyle = '#0c2f4a'; g.fillRect(0, 0, 1024, 256); g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '700 150px Heebo'; g.fillText('קניון החוף', 512, 185); });
    const sm = new THREE.MeshStandardMaterial({ map: signT, emissiveMap: signT, emissive: 0xffffff, emissiveIntensity: 0.3 });
    this.nightMats.push({ m: sm, day: 0.3, night: 1.6 });
    const s = new THREE.Mesh(new THREE.PlaneGeometry(22, 5.5), sm);
    s.position.set((r.x0 + r.x1) / 2, 11.5, r.z1 + 0.05);
    this.group.add(s);
  }

  private furniture(glb: Record<string, GLTF>) {
    void glb;
    const kit = new TrafficLightKit();
    const net = this.net;
    let off = 0;
    for (const n of net.nodes) {
      if (!n.signal) continue;
      const sig = new Signal(n.id, (off += 13) % Signal.CYCLE);
      this.signals.set(n.id, sig);
      const axisMats = [kit.axisMats(), kit.axisMats()];
      for (const ei of n.edges) {
        const e = net.edges[ei];
        const other = net.nodes[e.a === n.id ? e.b : e.a];
        const din = V(n.x - other.x, n.z - other.z).normalize(); // approach direction
        const r = right(din);
        const axis = Math.abs(din.x) > Math.abs(din.z) ? 0 : 1;
        const w = net.halfWidth(e);
        // near-side pole on the right corner, head facing the approaching driver
        const base = V(n.x, n.z).addScaledVector(din, -(n.radius + 1.2)).addScaledVector(r, w + 1.2);
        const poleM = new THREE.Mesh(kit.pole, metal); poleM.position.set(base.x, 2.1 + 0.15, base.z); this.group.add(poleM);
        this.pole(base.x, base.z, 0.12, 4.2);
        const yaw = Math.atan2(-din.x, -din.z);
        sig.heads.push({ axis, lenses: kit.head(this.group, base.x, 3.6, base.z, yaw, axisMats[axis]) });
        // far-side head (the one drivers watch after the stop line)
        const far = V(n.x, n.z).addScaledVector(din, n.radius + 1.2).addScaledVector(r, w + 1.2);
        const pf = new THREE.Mesh(kit.pole, metal); pf.position.set(far.x, 2.25, far.z); this.group.add(pf);
        this.pole(far.x, far.z, 0.12, 4.2);
        sig.heads.push({ axis, lenses: kit.head(this.group, far.x, 3.6, far.z, yaw, axisMats[axis]) });
        // pedestrian heads facing across the crosswalk
        const ped = V(n.x, n.z).addScaledVector(din, -(n.radius - 2.2)).addScaledVector(r, w + 0.9);
        const [pr, pg] = kit.pedHead(this.group, ped.x, 2.6, ped.z, Math.atan2(-r.x, -r.z), axisMats[axis]);
        sig.peds.push({ axis, r: pr, g: pg });
        const pp = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 10), metal); pp.position.set(ped.x, 1.35, ped.z); this.group.add(pp);
        if (e.name && axis === 0) { const s = sign('street', e.name); s.position.copy(base).addScaledVector(din, -2.5); s.position.y = 0.15; s.rotation.y = yaw; this.group.add(s); }
      }
    }
    // signs on unsignalised approaches + speed limits at edge starts
    for (const e of net.edges) {
      for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
        const A = net.nodes[from], Bn = net.nodes[to];
        const d = V(Bn.x - A.x, Bn.z - A.z).normalize(), r = right(d), w = net.halfWidth(e);
        const L = V(Bn.x - A.x, Bn.z - A.z).length();
        const yaw = Math.atan2(-d.x, -d.z);
        if (L > 40 && A.kind !== 'end') {
          const p = V(A.x, A.z).addScaledVector(d, A.radius + 12).addScaledVector(r, w + 1.4);
          const s = sign('speed', String(e.speed)); s.position.set(p.x, 0.15, p.z); s.rotation.y = yaw; this.group.add(s); this.pole(p.x, p.z, 0.05, 2.6);
        }
        if (!Bn.signal && Bn.kind !== 'end' && Bn.edges.length > 2) {
          const minor = Math.abs(d.z) > Math.abs(d.x) && Bn.kind !== 'round'; // north-south streets yield to east-west
          const p = V(Bn.x, Bn.z).addScaledVector(d, -(Bn.radius + 1.0)).addScaledVector(r, w + 1.2);
          if (Bn.kind === 'round') { const s = sign('yield'); s.position.set(p.x, 0.15, p.z); s.rotation.y = yaw; this.group.add(s); const s2 = sign('roundabout'); s2.position.set(p.x, -0.75, p.z); s2.rotation.y = yaw; this.group.add(s2); }
          else if (minor) { const s = sign(((Bn.x + Bn.z) / 90) % 2 === 0 ? 'stop' : 'yield'); s.position.set(p.x, 0.15, p.z); s.rotation.y = yaw; this.group.add(s); }
          this.pole(p.x, p.z, 0.05, 2.6);
        }
      }
    }
    // direction signs on the avenue
    for (const [x, z, yaw, t] of [[-150, 9.8, -Math.PI / 2, 'חוף הים>→|קניון החוף>←'], [150, -9.8, Math.PI / 2, 'כביש 4>→|חוף הים>←']] as [number, number, number, string][]) {
      const s = sign('direction', t); s.position.set(x, 0.15, z); s.rotation.y = yaw; this.group.add(s); this.pole(x, z, 0.08, 4);
    }
    // bus shelters on the avenue (both directions) and on Weizmann St.
    for (const [x, z, yaw, name] of [[-45, -10.2, 0, 'שדרות הים/אלנבי'], [45, 10.2, Math.PI, 'שדרות הים/רוטשילד'], [-135, 10.2, Math.PI, 'בן יהודה'], [135, -10.2, 0, 'הנשיאים'], [-45, 94.8, Math.PI, 'ויצמן']] as [number, number, number, string][]) {
      const b = busShelter(name); b.position.set(x, 0.15, z); b.rotation.y = yaw; this.group.add(b);
      this.box(x, 1.3, z, 2.1, 1.3, 0.9, 'curb', yaw);
    }
  }

  private landmarks(B: Batch, glb: Record<string, GLTF>, concrete: THREE.Material) {
    void glb;
    // gas station: canopy, pumps, shop, price pylon
    const g = this.gasLot, cx = (g.x0 + g.x1) / 2, cz = (g.z0 + g.z1) / 2;
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.5 });
    const under = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff6e6, emissiveIntensity: 0.4, roughness: 0.4 });
    this.nightMats.push({ m: under, day: 0.4, night: 2.2 });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(26, 0.9, 15), [canopyMat, canopyMat, canopyMat, under, canopyMat, canopyMat]);
    canopy.position.set(cx - 12, 5.6, cz); canopy.castShadow = true; this.group.add(canopy);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(26.1, 0.35, 15.1), new THREE.MeshStandardMaterial({ color: 0x0b6e4f })); stripe.position.set(cx - 12, 5.6, cz); this.group.add(stripe);
    for (const [dx, dz] of [[-10, -5], [10, -5], [-10, 5], [10, 5]]) { const c = new THREE.Mesh(new THREE.BoxGeometry(0.5, 5.2, 0.5), canopyMat); c.position.set(cx - 12 + dx, 2.6, cz + dz); this.group.add(c); this.box(cx - 12 + dx, 2.6, cz + dz, 0.25, 2.6, 0.25, 'curb'); }
    for (const dx of [-6, 6]) { const p = fuelPump(); p.position.set(cx - 12 + dx, 0, cz); this.group.add(p); this.box(cx - 12 + dx, 0.6, cz, 0.7, 0.6, 1.6, 'curb'); }
    this.lampHeads.push(new THREE.Vector3(cx - 18, 5, cz), new THREE.Vector3(cx - 6, 5, cz));
    const shop = new THREE.Mesh(new THREE.BoxGeometry(18, 4.5, 10), new THREE.MeshStandardMaterial({ color: 0xe9e5dc, roughness: 0.8 }));
    shop.position.set(cx + 28, 2.25, cz - 8); shop.castShadow = true; this.group.add(shop); this.box(cx + 28, 2.25, cz - 8, 9, 2.25, 5, 'curb');
    const st = canvasTex(1024, 256, (c) => { c.fillStyle = '#0b6e4f'; c.fillRect(0, 0, 1024, 256); c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '700 120px Heebo'; c.fillText('דלק · חנות נוחות', 512, 170); });
    const sm = new THREE.MeshStandardMaterial({ map: st, emissiveMap: st, emissive: 0xffffff, emissiveIntensity: 0.3 });
    this.nightMats.push({ m: sm, day: 0.3, night: 1.4 });
    const sgn = new THREE.Mesh(new THREE.PlaneGeometry(14, 3.5), sm); sgn.position.set(cx + 28, 3.4, cz - 2.95); sgn.rotation.y = 0; this.group.add(sgn);
    const py = canvasTex(256, 768, (c) => { c.fillStyle = '#0b6e4f'; c.fillRect(0, 0, 256, 768); c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '700 70px Heebo'; c.fillText('דלק', 128, 110); c.fillStyle = '#111'; c.fillRect(20, 170, 216, 560); c.fillStyle = '#ffd21a'; c.font = '700 58px Heebo'; ['95  7.29', 'סולר  7.02', '98  8.11'].forEach((t, i) => c.fillText(t, 128, 280 + i * 160)); });
    const pm = new THREE.MeshStandardMaterial({ map: py, emissiveMap: py, emissive: 0xffffff, emissiveIntensity: 0.4 });
    this.nightMats.push({ m: pm, day: 0.4, night: 1.3 });
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 0.4), [pm, pm, pm, pm, pm, pm]); pylon.position.set(g.x0 + 3, 3, g.z1 - 2); this.group.add(pylon); this.box(g.x0 + 3, 3, g.z1 - 2, 1, 3, 0.2, 'curb');
    // driving-school lot: painted bays, slalom cones are added by the lesson system
    const white = paintMaterial(0xf2f2ee), yellow = paintMaterial(0xf2c400);
    const s = this.schoolLot;
    for (let x = s.x0 + 6; x < s.x0 + 40; x += 2.8) { B.add(white, strip(V(x, s.z0 + 4), V(x, s.z0 + 9.5), 0.06, 0.012, 1)); this.parkingBays.push({ c: V(x + 1.4, s.z0 + 6.8), yaw: 0, id: 100 + this.parkingBays.length }); }
    B.add(yellow, strip(V(s.x0 + 50, s.z0 + 20), V(s.x0 + 50, s.z1 - 10), 0.08, 0.012, 1));
    const schoolSign = canvasTex(1024, 256, (c) => { c.fillStyle = '#e7b800'; c.fillRect(0, 0, 1024, 256); c.fillStyle = '#111'; c.textAlign = 'center'; c.font = '700 110px Heebo'; c.fillText('מגרש תרגול — בית ספר לנהיגה', 512, 165); });
    const ss = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.2), new THREE.MeshStandardMaterial({ map: schoolSign })); ss.position.set(s.x1 + 0.5, 2.8, (s.z0 + s.z1) / 2); ss.rotation.y = Math.PI / 2; this.group.add(ss);
    // industrial warehouses east
    for (let k = 0; k < 4; k++) {
      const z = -110 - k * 52;
      const w = new THREE.Mesh(new THREE.BoxGeometry(46, 9, 34), concrete); w.position.set(250, 4.5, z); w.castShadow = true; w.receiveShadow = true; this.group.add(w);
      this.box(250, 4.5, z, 23, 4.5, 17, 'curb');
      const door = canvasTex(256, 256, (c) => { c.fillStyle = '#7b7f84'; c.fillRect(0, 0, 256, 256); c.fillStyle = '#5d6166'; for (let y = 0; y < 256; y += 12) c.fillRect(0, y, 256, 4); });
      const dm = new THREE.Mesh(new THREE.PlaneGeometry(8, 6), new THREE.MeshStandardMaterial({ map: door, metalness: 0.6, roughness: 0.5 }));
      dm.position.set(226.9, 3, z); dm.rotation.y = -Math.PI / 2; this.group.add(dm);
      this.paint({ x0: 204, z0: z - 26, x1: 296, z1: z + 26 }, 'gravel');
      B.add(concrete, hRect(204, z - 26, 226, z + 26, 0.0004, 4));
    }
  }

  private beachAndSea(B: Batch) {
    void B;
    const water = new THREE.MeshPhysicalMaterial({ color: 0x0d4e63, roughness: 0.06, metalness: 0, envMapIntensity: 1.2, clearcoat: 1, clearcoatRoughness: 0.04 });
    water.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = GLOBAL.uTime;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vWP;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vec4 wp0 = modelMatrix * vec4(position, 1.0);
          transformed.z += 0.0;
          vWP = wp0.xyz;`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vWP;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          float w1 = sin(vWP.x * 0.21 + uTime * 1.1) * cos(vWP.z * 0.17 + uTime * 0.8);
          float w2 = sin(vWP.x * 0.9 - uTime * 1.7 + vWP.z * 0.6);
          normal = normalize(normal + vec3(w1 * 0.08 + w2 * 0.03, 0.0, w2 * 0.05));`);
    };
    const seaGeo = new THREE.PlaneGeometry(1600, 600, 1, 1); seaGeo.rotateX(-Math.PI / 2); seaGeo.translate(0, -0.25, 600);
    const sea = new THREE.Mesh(seaGeo, water); sea.receiveShadow = true; this.group.add(sea);
    // lifeguard tower
    const wood = new THREE.MeshStandardMaterial({ color: 0x9c7a52, roughness: 0.8 });
    const tower = new THREE.Group();
    for (const [x, z] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3, 0.2), wood); l.position.set(x, 1.5, z); tower.add(l); }
    const hut = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.4, 3.2), new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6 })); hut.position.y = 4.2; tower.add(hut);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(2.8, 1.2, 4), new THREE.MeshStandardMaterial({ color: 0x2f6fb1 })); roof.position.y = 6; roof.rotation.y = Math.PI / 4; tower.add(roof);
    tower.position.set(30, 0, 250); this.group.add(tower);
    for (let x = -180; x <= 180; x += 15) { this.palms.push(M(x, 0.15, 190, x)); this.pole(x, 190, 0.3); }
  }

  /** Western hills: height-field terrain with a gravel trail (advanced driving / off-road). */
  private hills(B: Batch, ground: THREE.Material, gravel: THREE.Material) {
    const nx = 41, nz = 81, sx = 260, sz = 520, cx = -470, cz = -150;
    const h = new Float32Array(nx * nz);
    const height = (x: number, z: number) => {
      const edge = Math.min(1, Math.max(0, (-x - 335) / 40));
      return edge * (7 * Math.sin(x * 0.021) * Math.cos(z * 0.017) + 5 * Math.sin(z * 0.035 + 1.3) + 9) ;
    };
    const geo = new THREE.PlaneGeometry(sx, sz, nx - 1, nz - 1); geo.rotateX(-Math.PI / 2); geo.translate(cx, 0, cz);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
    geo.computeVertexNormals(); worldUV(geo, 9);
    B.add(ground, geo);
    // Rapier heightfield: heights indexed (row = x, col = z), column-major
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) h[j * nx + i] = height(cx - sx / 2 + (i / (nx - 1)) * sx, cz - sz / 2 + (j / (nz - 1)) * sz);
    // Parry's row/column convention is checked with ray casts instead of assumed.
    const make = (rowsAlongX: boolean) => {
      const hh = new Float32Array(nx * nz);
      if (rowsAlongX) for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) hh[j * nx + i] = h[j * nx + i];
      else for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) hh[i * nz + j] = h[j * nx + i];
      return this.world.createCollider(rowsAlongX
        ? this.R.ColliderDesc.heightfield(nx - 1, nz - 1, hh, { x: sx, y: 1, z: sz }).setTranslation(cx, 0, cz)
        : this.R.ColliderDesc.heightfield(nz - 1, nx - 1, hh, { x: sx, y: 1, z: sz }).setTranslation(cx, 0, cz));
    };
    const check = (c: RAPIER_NS.Collider) => {
      let err = 0;
      for (const [x, z] of [[-420, -260], [-520, 20], [-380, -40], [-560, -300]]) {
        const hit = c.castRayAndGetNormal(new this.R.Ray({ x, y: 100, z }, { x: 0, y: -1, z: 0 }), 200, true);
        err += hit ? Math.abs(100 - hit.timeOfImpact - height(x, z)) : 99;
      }
      return err;
    };
    let hf = make(false);
    const errA = check(hf);
    if (errA > 0.5) { this.world.removeCollider(hf, false); hf = make(true); this.heightfieldCheck = `rows-along-x err ${check(hf).toFixed(2)} (other ${errA.toFixed(2)})`; }
    else this.heightfieldCheck = `rows-along-z err ${errA.toFixed(2)}`;
    this.surfaceOfCollider.set(hf.handle, 'dirt');
    // trail: a loop of gravel draped on the terrain
    const trail: THREE.Vector3[] = [];
    for (let a = 0; a <= 64; a++) { const t = (a / 64) * Math.PI * 2; trail.push(V(-450 + Math.cos(t) * 90, -150 + Math.sin(t) * 190)); }
    for (let k = 0; k < trail.length - 1; k++) {
      const g = strip(trail[k], trail[k + 1], 2.4, 0, 4);
      const P = g.getAttribute('position'); for (let i = 0; i < P.count; i++) P.setY(i, height(P.getX(i), P.getZ(i)) + 0.06);
      g.computeVertexNormals(); B.add(gravel, g);
    }
    const link = strip(V(-304, -150), V(-360, -150), 3, 0.004, 4); B.add(gravel, link);
    this.paint({ x0: -360, z0: -153, x1: -304, z1: -147 }, 'gravel');
  }

  private vegetation(bark: THREE.Material) {
    const tree = makeTreeGeometry(4242, true, bark);
    const palm = makePalmGeometry(bark);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = true; im.receiveShadow = true; im.computeBoundingSphere();
      this.group.add(im);
    };
    add(tree.trunk, tree.barkMat, this.trees); add(tree.leaves, tree.leafMat, this.trees);
    add(palm.trunk, palm.barkMat, this.palms); add(palm.fronds, palm.frondMat, this.palms);
  }

  private instanceAll(glb: Record<string, GLTF>) {
    const add = (k: string, list: THREE.Matrix4[] | undefined, scale = 1, shadow = true) => { if (glb[k] && list?.length) this.group.add(instanceGLB(glb[k].scene, list, { scale, shadow })); };
    add('lamp', this.lamps, 1, false);
    add('hydrant', this.props.hydrant, 1, false);
    add('bench', this.props.bench, 1, false);
    add('ubox', this.props.ubox, 1, false);
    add('manhole', this.props.manhole, 1, false);
    add('facade', this.props.facade);
    // parked cars: covered cars on Weizmann St. kerb side, LOD cars in the mall lot
    for (let x = -170; x < 170; x += 31) { const z = 90 - 4.9; if (Math.abs(x % 90) > 20) this.covered.push(M(x, 0.15, z, Math.PI / 2)); }
    add('covered', this.covered);
    if (glb.carlod && this.parked.length) {
      const ci = new CarInstances(buildCarProxy(glb.carlod.scene), this.parked.length);
      const paints = [0xf3f3f1, 0x1d1f22, 0x8f969c, 0x2a4f8c, 0x9b1d1d, 0xc9c3b6];
      this.parked.forEach((m, i) => { ci.set(i, m); ci.paint(i, paints[i % paints.length]); ci.lamps(i, 0, 0, 0); });
      ci.commit();
      for (const im of Object.values(ci.meshes)) im.computeBoundingSphere();
      this.group.add(ci.group);
    }
    for (const m of this.covered) { const p = new THREE.Vector3().setFromMatrixPosition(m); this.box(p.x, 0.7, p.z, 2.2, 0.7, 0.9, 'curb'); }
    for (const m of this.parked) { const p = new THREE.Vector3().setFromMatrixPosition(m); this.box(p.x, 0.6, p.z, 1.0, 0.6, 2.2, 'curb'); }
  }

  /** Merge every remaining plain mesh by material (poles, signal housings, signs,
   * shelters...) so the whole city costs a few dozen draw calls. Lens meshes share
   * per-junction materials, so a merged lens mesh still switches per junction. */
  private mergeStatic() {
    this.group.updateMatrixWorld(true);
    const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const remove: THREE.Object3D[] = [];
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as THREE.SkinnedMesh).isSkinnedMesh || m.userData.keep || Array.isArray(m.material)) return;
      let g = m.geometry.clone().applyMatrix4(m.matrixWorld);
      g = g.index ? g.toNonIndexed() : g;
      const pos = g.getAttribute('position');
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', pos);
      if (g.getAttribute('normal')) out.setAttribute('normal', g.getAttribute('normal')); else out.computeVertexNormals();
      out.setAttribute('uv', g.getAttribute('uv') ?? new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
      if (!byMat.has(m.material as THREE.Material)) byMat.set(m.material as THREE.Material, []);
      byMat.get(m.material as THREE.Material)!.push(out);
      remove.push(m);
    });
    for (const o of remove) o.removeFromParent();
    for (const [mat, gs] of byMat) {
      const merged = mergeGeometries(gs);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.keep = true;
      this.group.add(mesh);
    }
  }

  update(dt: number) { for (const s of this.signals.values()) s.update(dt); }
}
