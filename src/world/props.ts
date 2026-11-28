// Street furniture. Licensed GLB props are instanced (one draw call per
// sub-mesh); items with no licensed source (traffic lights, bus shelters,
// fuel pumps, solar water heaters, trees, palms) are modelled here in code
// with PBR materials and real detail (visors, lenses, frames, leaves).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { canvasTex } from './materials';

/** Instance every mesh of a GLB scene at the given transforms, split into spatial
 * chunks (default 120 m) so each chunk is frustum-culled on its own. */
export function instanceGLB(src: THREE.Object3D, mats: THREE.Matrix4[], opts: { shadow?: boolean; scale?: number; chunk?: number } = {}): THREE.Group {
  const g = new THREE.Group();
  if (!mats.length) return g;
  src.updateMatrixWorld(true);
  const s = new THREE.Matrix4().makeScale(opts.scale ?? 1, opts.scale ?? 1, opts.scale ?? 1);
  const C = opts.chunk ?? 120;
  const cells = new Map<string, THREE.Matrix4[]>();
  const v = new THREE.Vector3();
  for (const M of mats) { v.setFromMatrixPosition(M); const k = `${Math.floor(v.x / C)},${Math.floor(v.z / C)}`; if (!cells.has(k)) cells.set(k, []); cells.get(k)!.push(M); }
  src.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const local = new THREE.Matrix4().multiplyMatrices(s, m.matrixWorld);
    for (const list of cells.values()) {
      const im = new THREE.InstancedMesh(m.geometry, m.material, list.length);
      list.forEach((M, i) => im.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(M, local)));
      im.castShadow = opts.shadow ?? true;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      g.add(im);
    }
  });
  return g;
}

/** Distant-car proxy built from the LOD car: interior, rims and engine bay are
 * dropped (not visible behind glass at distance), opaque parts are merged with
 * material colours baked into vertex colours. Returns geometries per role so
 * many cars can be drawn with a handful of instanced draw calls. */
export interface CarProxy { body: THREE.BufferGeometry; paint: THREE.BufferGeometry; glass: THREE.BufferGeometry; head: THREE.BufferGeometry; brake: THREE.BufferGeometry; signal: THREE.BufferGeometry }
const DROP = /^(Interior|Floormat|Mechanical|Engine|Hardware|Rim|Disc|Brake$|Dashboard|Panel Sides|Mirror)/;
export function buildCarProxy(src: THREE.Object3D): CarProxy {
  src.updateMatrixWorld(true);
  const parts: Record<keyof CarProxy, THREE.BufferGeometry[]> = { body: [], paint: [], glass: [], head: [], brake: [], signal: [] };
  src.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = m.material as THREE.MeshStandardMaterial;
    const name = mat.name ?? '';
    if (DROP.test(name)) return;
    const role: keyof CarProxy = name.startsWith('Paint 1') ? 'paint' : name === 'Glass' ? 'glass' : name === 'Headlight' ? 'head' : name === 'Brakelight' ? 'brake' : name === 'Signallight' ? 'signal' : 'body';
    let g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    g = g.index ? g.toNonIndexed() : g;
    const pos = g.getAttribute('position');
    const P = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3);
    for (let i = 0; i < pos.count; i++) P.setXYZ(i, pos.getX(i), pos.getY(i), pos.getZ(i));
    const out = new THREE.BufferGeometry(); out.setAttribute('position', P); out.computeVertexNormals();
    if (role === 'body') {
      const c = (mat.color ?? new THREE.Color(0.2, 0.2, 0.2)).clone();
      if (/Tire/.test(name)) c.setRGB(0.04, 0.04, 0.04);
      const col = new Float32Array(pos.count * 3); for (let i = 0; i < pos.count; i++) col.set([c.r, c.g, c.b], i * 3);
      out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    parts[role].push(out);
  });
  const merge = (l: THREE.BufferGeometry[]) => (l.length ? mergeGeometries(l)! : new THREE.BufferGeometry());
  return { body: merge(parts.body), paint: merge(parts.paint), glass: merge(parts.glass), head: merge(parts.head), brake: merge(parts.brake), signal: merge(parts.signal) };
}
export const proxyMats = {
  body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2 }),
  paint: new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1116, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.85, envMapIntensity: 1.3 }),
  lamp: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
};
/** Instanced set of proxy cars (6 draw calls for any number of cars). */
export class CarInstances {
  meshes: Record<keyof CarProxy, THREE.InstancedMesh>;
  group = new THREE.Group();
  constructor(proxy: CarProxy, public count: number) {
    const mk = (k: keyof CarProxy, mat: THREE.Material) => { const im = new THREE.InstancedMesh(proxy[k], mat, count); im.castShadow = k === 'body' || k === 'paint'; im.receiveShadow = true; im.frustumCulled = false; this.group.add(im); return im; };
    this.meshes = { body: mk('body', proxyMats.body), paint: mk('paint', proxyMats.paint), glass: mk('glass', proxyMats.glass), head: mk('head', proxyMats.lamp), brake: mk('brake', proxyMats.lamp), signal: mk('signal', proxyMats.lamp) };
    for (const k of ['paint', 'head', 'brake', 'signal'] as const) { for (let i = 0; i < count; i++) this.meshes[k].setColorAt(i, new THREE.Color(0xffffff)); }
  }
  set(i: number, m: THREE.Matrix4) { for (const im of Object.values(this.meshes)) im.setMatrixAt(i, m); }
  paint(i: number, c: number) { this.meshes.paint.setColorAt(i, new THREE.Color(c)); }
  lamps(i: number, head: number, brake: number, signal: number) {
    this.meshes.head.setColorAt(i, new THREE.Color(0xfff4dc).multiplyScalar(0.15 + head * 2.2));
    this.meshes.brake.setColorAt(i, new THREE.Color(0xff1a10).multiplyScalar(0.12 + brake * 2.5));
    this.meshes.signal.setColorAt(i, new THREE.Color(0xff8a00).multiplyScalar(0.08 + signal * 2.5));
  }
  commit() { for (const im of Object.values(this.meshes)) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; } }
}

export const M = (x: number, y: number, z: number, yaw = 0, s = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(s, s, s));

export const metal = new THREE.MeshStandardMaterial({ color: 0x6d7276, metalness: 0.85, roughness: 0.42, name: 'galvanised' });
export const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1b1d1f, metalness: 0.6, roughness: 0.5, name: 'darkmetal' });
export const glass = new THREE.MeshPhysicalMaterial({ color: 0xbfd6dc, metalness: 0, roughness: 0.05, transmission: 0, transparent: true, opacity: 0.28, envMapIntensity: 1.4, name: 'shelterglass' });

/** Signal head with three lenses + visors. State is applied by setting emissive intensities. */
export class TrafficLightKit {
  housing = new RoundedBoxGeometry(0.34, 0.98, 0.26, 3, 0.05);
  lens = new THREE.CircleGeometry(0.105, 24);
  visor: THREE.BufferGeometry;
  backplate = new RoundedBoxGeometry(0.56, 1.22, 0.03, 2, 0.02);
  pole = new THREE.CylinderGeometry(0.08, 0.1, 4.2, 14);
  arm = new THREE.CylinderGeometry(0.06, 0.06, 1, 10);
  lensMats = {
    r: new THREE.MeshStandardMaterial({ color: 0x220303, emissive: 0xff2a14, emissiveIntensity: 0, roughness: 0.18 }),
    y: new THREE.MeshStandardMaterial({ color: 0x221303, emissive: 0xffa300, emissiveIntensity: 0, roughness: 0.18 }),
    g: new THREE.MeshStandardMaterial({ color: 0x03200e, emissive: 0x19ff9a, emissiveIntensity: 0, roughness: 0.18 }),
    pr: new THREE.MeshStandardMaterial({ color: 0x1a0303, emissive: 0xff2a14, emissiveIntensity: 0, roughness: 0.3 }),
    pg: new THREE.MeshStandardMaterial({ color: 0x031a08, emissive: 0x19ff9a, emissiveIntensity: 0, roughness: 0.3 }),
  };
  housingMat = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.55, metalness: 0.2 });
  constructor() {
    const v = new THREE.CylinderGeometry(0.13, 0.13, 0.22, 20, 1, true, -Math.PI / 2, Math.PI);
    v.rotateX(Math.PI / 2);
    v.translate(0, 0, 0.11);
    this.visor = v;
    const icon = (walk: boolean) => canvasTex(128, 128, (g) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128);
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(64, 22, 11, 0, 7); g.fill();
      g.lineCap = 'round'; g.strokeStyle = '#fff'; g.lineWidth = 13;
      g.beginPath();
      if (walk) { g.moveTo(64, 38); g.lineTo(58, 74); g.lineTo(40, 112); g.moveTo(58, 74); g.lineTo(80, 110); g.moveTo(62, 44); g.lineTo(84, 66); g.moveTo(62, 44); g.lineTo(40, 64); }
      else { g.moveTo(64, 38); g.lineTo(64, 78); g.lineTo(52, 114); g.moveTo(64, 78); g.lineTo(76, 114); g.moveTo(64, 44); g.lineTo(46, 80); g.moveTo(64, 44); g.lineTo(82, 80); }
      g.stroke();
    });
    this.lensMats.pr.emissiveMap = icon(false);
    this.lensMats.pg.emissiveMap = icon(true);
  }
  /** Per (node, axis) lens materials so every junction shows its own state. */
  axisMats() { return { r: this.lensMats.r.clone(), y: this.lensMats.y.clone(), g: this.lensMats.g.clone(), pr: this.lensMats.pr.clone(), pg: this.lensMats.pg.clone() }; }
  /** Vehicle head facing `yaw` (the approach direction looks at its lenses). */
  head(parent: THREE.Object3D, x: number, y: number, z: number, yaw: number, mats = this.lensMats) {
    const h = new THREE.Group();
    h.position.set(x, y, z);
    h.rotation.y = yaw;
    h.add(new THREE.Mesh(this.housing, this.housingMat));
    const bp = new THREE.Mesh(this.backplate, this.housingMat);
    bp.position.z = -0.15;
    h.add(bp);
    const list: THREE.Mesh[] = [];
    (['r', 'y', 'g'] as const).forEach((k, i) => {
      const l = new THREE.Mesh(this.lens, mats[k]);
      l.position.set(0, 0.3 - i * 0.3, 0.131);
      const vz = new THREE.Mesh(this.visor, this.housingMat);
      vz.position.copy(l.position);
      h.add(l, vz);
      list.push(l);
    });
    h.traverse((o) => { o.castShadow = true; });
    parent.add(h);
    return list;
  }
  pedHead(parent: THREE.Object3D, x: number, y: number, z: number, yaw: number, mats = this.lensMats) {
    const h = new THREE.Group();
    h.position.set(x, y, z);
    h.rotation.y = yaw;
    const box = new THREE.Mesh(new RoundedBoxGeometry(0.3, 0.62, 0.2, 2, 0.04), this.housingMat);
    h.add(box);
    const r = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), mats.pr);
    r.position.set(0, 0.14, 0.101);
    const g = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), mats.pg);
    g.position.set(0, -0.14, 0.101);
    h.add(r, g);
    parent.add(h);
    return [r, g];
  }
}

/** Bus shelter: steel frame, glass back + sides, bench, lit ad panel, roof. */
export function busShelter(name: string): THREE.Group {
  const g = new THREE.Group();
  const post = new THREE.BoxGeometry(0.08, 2.5, 0.08);
  for (const [x, z] of [[-1.9, -0.7], [1.9, -0.7], [-1.9, 0.7], [1.9, 0.7]]) { const p = new THREE.Mesh(post, darkMetal); p.position.set(x, 1.25, z); g.add(p); }
  const roof = new THREE.Mesh(new RoundedBoxGeometry(4.2, 0.12, 1.9, 2, 0.04), darkMetal); roof.position.set(0, 2.55, 0); g.add(roof);
  const back = new THREE.Mesh(new THREE.BoxGeometry(3.7, 1.9, 0.02), glass); back.position.set(0, 1.35, -0.7); g.add(back);
  const side = new THREE.Mesh(new THREE.BoxGeometry(0.02, 1.9, 1.2), glass); side.position.set(-1.9, 1.35, -0.1); g.add(side);
  const bench = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.06, 0.42), new THREE.MeshStandardMaterial({ color: 0x8c6a46, roughness: 0.6 })); bench.position.set(0.2, 0.48, -0.45); g.add(bench);
  const ad = canvasTex(512, 900, (c) => {
    const grd = c.createLinearGradient(0, 0, 0, 900); grd.addColorStop(0, '#0f3b57'); grd.addColorStop(1, '#45c6c1');
    c.fillStyle = grd; c.fillRect(0, 0, 512, 900);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '700 92px Heebo'; c.fillText('נתיב', 256, 300);
    c.font = '400 44px Heebo'; c.fillText('ישראל על ההגה', 256, 380); c.fillText('נהיגה זהירה', 256, 700); c.fillText('מצילה חיים', 256, 760);
  });
  const adMat = new THREE.MeshStandardMaterial({ map: ad, emissiveMap: ad, emissive: 0xffffff, emissiveIntensity: 0.15, roughness: 0.3 });
  const adPanel = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.9, 0.12), adMat); adPanel.position.set(1.95, 1.3, 0); adPanel.rotation.y = Math.PI / 2; g.add(adPanel);
  adPanel.userData.nightEmissive = 1.2;
  const sign = canvasTex(512, 160, (c) => { c.fillStyle = '#f2c400'; c.fillRect(0, 0, 512, 160); c.fillStyle = '#111'; c.textAlign = 'center'; c.font = '700 64px Heebo'; c.fillText('תחנה: ' + name, 256, 104); });
  const s = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 0.03), new THREE.MeshStandardMaterial({ map: sign, roughness: 0.5 })); s.position.set(-0.8, 2.85, 0.6); g.add(s);
  g.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
  return g;
}

/** Leaf card atlas drawn procedurally (no external texture needed). */
function leafTexture(flower: boolean) {
  return canvasTex(512, 512, (g) => {
    g.clearRect(0, 0, 512, 512);
    for (let i = 0; i < 140; i++) {
      const x = 40 + Math.random() * 432, y = 40 + Math.random() * 432, r = 14 + Math.random() * 20, a = Math.random() * Math.PI * 2;
      const purple = flower && Math.random() < 0.55;
      const h = purple ? 268 + Math.random() * 18 : 95 + Math.random() * 30, l = purple ? 58 + Math.random() * 12 : 22 + Math.random() * 18;
      g.save(); g.translate(x, y); g.rotate(a);
      g.fillStyle = `hsl(${h} ${purple ? 55 : 45}% ${l}%)`;
      g.beginPath(); g.ellipse(0, 0, r, r * (purple ? 0.8 : 0.42), 0, 0, 7); g.fill();
      if (!purple) { g.strokeStyle = 'rgba(255,255,255,0.12)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.stroke(); }
      g.restore();
    }
  });
}

/** Street tree (jacaranda-like canopy with purple bloom) as one merged geometry, ~2.4k triangles. */
export function makeTreeGeometry(seed: number, flower: boolean, barkMat: THREE.Material) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const trunk: THREE.BufferGeometry[] = [];
  const leaves: THREE.BufferGeometry[] = [];
  const branch = (from: THREE.Vector3, dir: THREE.Vector3, len: number, r: number, depth: number) => {
    const to = from.clone().addScaledVector(dir, len);
    const curve = new THREE.QuadraticBezierCurve3(from, from.clone().addScaledVector(dir, len * 0.5).add(new THREE.Vector3((rnd() - 0.5) * 0.4, 0, (rnd() - 0.5) * 0.4)), to);
    trunk.push(new THREE.TubeGeometry(curve, 3, r, depth < 2 ? 6 : 4, false));
    if (depth >= 3) {
      for (let k = 0; k < 5; k++) {
        const card = new THREE.PlaneGeometry(1.7, 1.7);
        card.rotateY(rnd() * Math.PI); card.rotateX((rnd() - 0.5) * 1.2);
        card.translate(to.x + (rnd() - 0.5) * 1.2, to.y + (rnd() - 0.3) * 0.9, to.z + (rnd() - 0.5) * 1.2);
        leaves.push(card);
      }
      return;
    }
    const n = depth === 0 ? 3 : 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, tilt = 0.5 + rnd() * 0.5;
      const nd = new THREE.Vector3(Math.cos(a) * tilt, 1, Math.sin(a) * tilt).normalize().lerp(dir, 0.3).normalize();
      branch(to, nd, len * (0.62 + rnd() * 0.15), r * 0.62, depth + 1);
    }
  };
  branch(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0), 2.6, 0.17, 0);
  const tg = mergeGeometries(trunk.map((g) => g.toNonIndexed()));
  const lg = mergeGeometries(leaves.map((g) => g.toNonIndexed()));
  const leafMat = new THREE.MeshStandardMaterial({ map: leafTexture(flower), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75 });
  return { trunk: tg, leaves: lg, barkMat, leafMat };
}

/** Date palm: segmented trunk + 14 drooping fronds. */
export function makePalmGeometry(barkMat: THREE.Material) {
  const trunk = new THREE.CylinderGeometry(0.22, 0.32, 7.5, 10, 12);
  trunk.translate(0, 3.75, 0);
  const pos = trunk.getAttribute('position');
  for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); const ring = 1 + 0.06 * Math.abs(Math.sin(y * 5)); pos.setX(i, pos.getX(i) * ring); pos.setZ(i, pos.getZ(i) * ring); }
  trunk.computeVertexNormals();
  const fronds: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 14; i++) {
    const f = new THREE.PlaneGeometry(0.9, 3.6, 1, 6);
    const p = f.getAttribute('position');
    for (let k = 0; k < p.count; k++) { const y = p.getY(k) + 1.8; p.setY(k, y); p.setZ(k, -0.09 * y * y); }
    f.rotateX(-Math.PI / 2 + 0.5);
    f.rotateY((i / 14) * Math.PI * 2);
    f.translate(0, 7.5, 0);
    fronds.push(f);
  }
  const tex = canvasTex(256, 512, (g) => {
    g.clearRect(0, 0, 256, 512);
    g.strokeStyle = '#4b5d24'; g.lineWidth = 6; g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 512); g.stroke();
    for (let y = 10; y < 500; y += 9) {
      const w = 120 * Math.sin((y / 512) * Math.PI) + 10;
      g.strokeStyle = `hsl(${80 + Math.random() * 20} 45% ${24 + Math.random() * 12}%)`; g.lineWidth = 4;
      g.beginPath(); g.moveTo(128, y); g.lineTo(128 - w, y + 30); g.moveTo(128, y); g.lineTo(128 + w, y + 30); g.stroke();
    }
  });
  const frondMat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.7 });
  return { trunk, fronds: mergeGeometries(fronds), barkMat, frondMat };
}

/** Rooftop solar water heater (דוד שמש): tilted panel + horizontal tank on a frame. */
export function solarHeaterGeometry(): { geo: THREE.BufferGeometry; mat: THREE.Material }[] {
  const panel = new THREE.BoxGeometry(1.0, 0.06, 2.0); panel.rotateX(-0.6); panel.translate(0, 0.75, 0.2);
  const tank = new THREE.CylinderGeometry(0.28, 0.28, 1.4, 16); tank.rotateZ(Math.PI / 2); tank.translate(0, 1.35, -0.55);
  const frame = new THREE.BoxGeometry(1.1, 0.05, 0.05); frame.translate(0, 0.1, 0);
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x14233a, metalness: 0.5, roughness: 0.15 });
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xd9dbd6, metalness: 0.3, roughness: 0.45 });
  return [{ geo: panel, mat: panelMat }, { geo: tank, mat: tankMat }, { geo: frame, mat: metal }];
}

/** Fuel pump island. */
export function fuelPump(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(0.9, 1.9, 0.5, 2, 0.06), new THREE.MeshStandardMaterial({ color: 0xeeeeea, roughness: 0.35 }));
  body.position.y = 0.95 + 0.2;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.25, 0.52), new THREE.MeshStandardMaterial({ color: 0x0b6e4f, roughness: 0.4 }));
  stripe.position.y = 1.75;
  const scr = canvasTex(256, 128, (c) => { c.fillStyle = '#031'; c.fillRect(0, 0, 256, 128); c.fillStyle = '#7f7'; c.font = '700 40px Heebo'; c.textAlign = 'center'; c.fillText('95  ₪7.29', 128, 78); });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.25), new THREE.MeshStandardMaterial({ map: scr, emissiveMap: scr, emissive: 0xffffff, emissiveIntensity: 0.8 }));
  screen.position.set(0, 1.35, 0.255);
  const island = new THREE.Mesh(new RoundedBoxGeometry(1.4, 0.2, 3.2, 2, 0.05), new THREE.MeshStandardMaterial({ color: 0xbfbfbf, roughness: 0.8 }));
  island.position.y = 0.1;
  g.add(body, stripe, screen, island);
  g.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
  return g;
}
