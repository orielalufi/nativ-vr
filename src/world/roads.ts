// Road network of the fictional city נאות החוף: nodes, edges, right-hand
// lanes, intersection connectors (incl. a counter-clockwise roundabout),
// spatial lookup and lane-graph routing (GPS, traffic AI, recovery).
import * as THREE from 'three';

export type NodeKind = 'cross' | 'round' | 'end';
export interface RNode { id: number; x: number; z: number; kind: NodeKind; signal: boolean; radius: number; edges: number[] }
export interface REdge { id: number; a: number; b: number; lanesF: number; lanesB: number; laneW: number; median: number; speed: number; name: string; kind: 'urban' | 'highway' | 'alley' }
export interface Lane { id: number; edge: number; dir: 1 | -1; index: number; from: number; to: number; pts: THREE.Vector3[]; len: number; speed: number; next: number[] }
export interface Connector { id: number; node: number; from: number; to: number; pts: THREE.Vector3[]; len: number; turn: 'S' | 'L' | 'R'; axis: number }

const V = (x: number, z: number) => new THREE.Vector3(x, 0, z);
export const right = (d: THREE.Vector3) => new THREE.Vector3(-d.z, 0, d.x);

export class RoadNetwork {
  nodes: RNode[] = [];
  edges: REdge[] = [];
  lanes: Lane[] = [];
  connectors: Connector[] = [];
  /** lane or connector "segments" for nearest queries: [kind 0 lane / 1 conn, id] */
  private grid = new Map<string, [number, number, number][]>();
  static CELL = 20;

  node(x: number, z: number, kind: NodeKind = 'cross', signal = false): number {
    const id = this.nodes.length;
    this.nodes.push({ id, x, z, kind, signal, radius: 0, edges: [] });
    return id;
  }
  edge(a: number, b: number, o: Partial<REdge> & { name: string }): number {
    const id = this.edges.length;
    this.edges.push({ id, a, b, lanesF: 1, lanesB: 1, laneW: 3.4, median: 0, speed: 50, kind: 'urban', ...o });
    this.nodes[a].edges.push(id);
    this.nodes[b].edges.push(id);
    return id;
  }
  halfWidth(e: REdge) { return e.median / 2 + Math.max(e.lanesF, e.lanesB) * e.laneW; }
  dirOf(e: REdge) { const a = this.nodes[e.a], b = this.nodes[e.b]; return V(b.x - a.x, b.z - a.z).normalize(); }

  /** Build lanes + connectors after all nodes/edges exist. */
  build() {
    for (const n of this.nodes) {
      if (n.kind === 'round') { n.radius = 19; continue; }
      let r = 0;
      for (const ei of n.edges) r = Math.max(r, this.halfWidth(this.edges[ei]));
      n.radius = n.edges.length > 1 ? r + 3.2 : 0;
    }
    for (const e of this.edges) {
      const a = this.nodes[e.a], b = this.nodes[e.b], d = this.dirOf(e);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const mk = (dir: 1 | -1, i: number) => {
        const from = dir === 1 ? a : b, to = dir === 1 ? b : a, dd = dir === 1 ? d : d.clone().negate();
        const off = right(dd).multiplyScalar(e.median / 2 + (i + 0.5) * e.laneW);
        const p0 = V(from.x, from.z).addScaledVector(dd, from.radius).add(off);
        const p1 = V(to.x, to.z).addScaledVector(dd, -to.radius).add(off);
        const n = Math.max(2, Math.ceil((len - from.radius - to.radius) / 10) + 1);
        const pts: THREE.Vector3[] = [];
        for (let k = 0; k < n; k++) pts.push(p0.clone().lerp(p1, k / (n - 1)));
        this.lanes.push({ id: this.lanes.length, edge: e.id, dir, index: i, from: from.id, to: to.id, pts, len: p0.distanceTo(p1), speed: e.speed, next: [] });
      };
      for (let i = 0; i < e.lanesF; i++) mk(1, i);
      for (let i = 0; i < e.lanesB; i++) mk(-1, i);
    }
    for (const n of this.nodes) this.buildConnectors(n);
    for (const c of this.connectors) this.lanes[c.from].next.push(c.id);
    this.index();
  }

  private buildConnectors(n: RNode) {
    const inc = this.lanes.filter((l) => l.to === n.id);
    const out = this.lanes.filter((l) => l.from === n.id);
    for (const li of inc) { if (!this.connect(n, li, out, true)) this.connect(n, li, out, false); }
  }
  /** Adds connectors from lane li; with `strict`, lane discipline applies. Returns how many were added. */
  private connect(n: RNode, li: Lane, out: Lane[], strict: boolean): number {
    let added = 0;
    for (const lo of out) {
      if (li.edge === lo.edge && n.edges.length > 1) continue; // no U-turns
      const din = li.pts[li.pts.length - 1].clone().sub(li.pts[li.pts.length - 2]).normalize();
      const dout = lo.pts[1].clone().sub(lo.pts[0]).normalize();
      const cross = din.x * dout.z - din.z * dout.x; // >0: right turn (x east, z south)
      const dot = din.dot(dout);
      const turn: 'S' | 'L' | 'R' = dot > 0.7 ? 'S' : cross > 0 ? 'R' : 'L';
      const eIn = this.edges[li.edge], eOut = this.edges[lo.edge];
      const nIn = li.dir === 1 ? eIn.lanesF : eIn.lanesB, nOut = lo.dir === 1 ? eOut.lanesF : eOut.lanesB;
      // lane discipline: right turns from the rightmost lane into the rightmost lane, left from the leftmost
      if (n.kind !== 'round' && strict) {
        if (turn === 'R' && (li.index !== 0 || lo.index !== 0)) continue;
        if (turn === 'L' && (li.index !== nIn - 1 || lo.index !== nOut - 1)) continue;
        if (turn === 'S' && Math.min(li.index, nOut - 1) !== lo.index) continue;
      } else if (n.kind === 'round' && strict && (li.index !== 0 || lo.index !== 0)) continue;
      const p0 = li.pts[li.pts.length - 1], p3 = lo.pts[0];
      let pts: THREE.Vector3[];
      if (n.kind === 'round') pts = this.roundPath(n, p0, p3, din, dout);
      else {
        const k = p0.distanceTo(p3) * 0.45;
        const c1 = p0.clone().addScaledVector(din, k), c2 = p3.clone().addScaledVector(dout, -k);
        const curve = new THREE.CubicBezierCurve3(p0, c1, c2, p3);
        pts = curve.getPoints(turn === 'S' ? 2 : 10);
      }
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
      const axis = Math.abs(din.x) > Math.abs(din.z) ? 0 : 1;
      this.connectors.push({ id: this.connectors.length, node: n.id, from: li.id, to: lo.id, pts, len, turn, axis });
      added++;
    }
    return added;
  }

  /** Counter-clockwise (right-hand traffic) circulation around the island. */
  private roundPath(n: RNode, p0: THREE.Vector3, p3: THREE.Vector3, din: THREE.Vector3, dout: THREE.Vector3) {
    const R = 13.2, c = V(n.x, n.z);
    const ang = (p: THREE.Vector3) => Math.atan2(p.z - c.z, p.x - c.x);
    const entry = p0.clone().addScaledVector(din, 3);
    let a0 = ang(entry) - 0.35, a1 = ang(p3.clone().addScaledVector(dout, -3)) + 0.35;
    // theta must DECREASE (see derivation in docs/DECISIONS.md)
    while (a1 > a0) a1 -= Math.PI * 2;
    if (a0 - a1 < 0.4) a1 -= Math.PI * 2;
    const pts = [p0.clone()];
    const steps = Math.max(4, Math.ceil((a0 - a1) / 0.2));
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (a1 - a0) * (i / steps);
      pts.push(V(c.x + Math.cos(a) * R, c.z + Math.sin(a) * R));
    }
    pts.push(p3.clone());
    return pts;
  }

  private key(x: number, z: number) { return `${Math.floor(x / RoadNetwork.CELL)},${Math.floor(z / RoadNetwork.CELL)}`; }
  private index() {
    const add = (kind: number, id: number, pts: THREE.Vector3[]) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const n = Math.ceil(a.distanceTo(b) / (RoadNetwork.CELL / 2)) + 1;
        const seen = new Set<string>();
        for (let k = 0; k <= n; k++) {
          const p = a.clone().lerp(b, k / n);
          for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
            const key = this.key(p.x + dx * 6, p.z + dz * 6);
            if (seen.has(key)) continue;
            seen.add(key);
            if (!this.grid.has(key)) this.grid.set(key, []);
            this.grid.get(key)!.push([kind, id, i]);
          }
        }
      }
    };
    for (const l of this.lanes) add(0, l.id, l.pts);
    for (const c of this.connectors) add(1, c.id, c.pts);
  }

  /** Nearest lane (kind 0) or connector (kind 1) point, with travel direction. */
  nearest(p: THREE.Vector3, lanesOnly = false) {
    const list = this.grid.get(this.key(p.x, p.z)) ?? [];
    let best: { kind: number; id: number; seg: number; t: number; dist: number; point: THREE.Vector3; dir: THREE.Vector3 } | null = null;
    for (const [kind, id, seg] of list) {
      if (lanesOnly && kind) continue;
      const pts = kind ? this.connectors[id].pts : this.lanes[id].pts;
      const a = pts[seg], b = pts[seg + 1];
      const ab = b.clone().sub(a), L2 = ab.lengthSq() || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.z - a.z) * ab.z) / L2));
      const q = a.clone().addScaledVector(ab, t);
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (!best || d < best.dist) best = { kind, id, seg, t, dist: d, point: q, dir: ab.normalize() };
    }
    return best;
  }

  /** Shortest path over lanes+connectors (Dijkstra), returns polyline + manoeuvre list. */
  route(fromLane: number, toLane: number) {
    const dist = new Map<number, number>([[fromLane, 0]]);
    const prev = new Map<number, [number, number]>();
    const open = new Set<number>([fromLane]);
    while (open.size) {
      let cur = -1, cd = Infinity;
      for (const l of open) { const d = dist.get(l)!; if (d < cd) { cd = d; cur = l; } }
      open.delete(cur);
      if (cur === toLane) break;
      for (const ci of this.lanes[cur].next) {
        const c = this.connectors[ci];
        const nd = cd + this.lanes[cur].len + c.len + (c.turn === 'S' ? 0 : 8);
        if (nd < (dist.get(c.to) ?? Infinity)) { dist.set(c.to, nd); prev.set(c.to, [cur, ci]); open.add(c.to); }
      }
    }
    if (!dist.has(toLane)) return null;
    const lanes: number[] = [toLane], conns: number[] = [];
    let k = toLane;
    while (prev.has(k)) { const [pl, ci] = prev.get(k)!; conns.unshift(ci); lanes.unshift(pl); k = pl; }
    return { lanes, conns };
  }

  laneAt(lane: Lane, s: number): { p: THREE.Vector3; d: THREE.Vector3 } {
    return polyAt(lane.pts, s);
  }
}

export function polyAt(pts: THREE.Vector3[], s: number) {
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const L = pts[i].distanceTo(pts[i + 1]);
    if (acc + L >= s || i === pts.length - 2) {
      const t = L > 0 ? Math.max(0, Math.min(1, (s - acc) / L)) : 0;
      return { p: pts[i].clone().lerp(pts[i + 1], t), d: pts[i + 1].clone().sub(pts[i]).normalize() };
    }
    acc += L;
  }
  return { p: pts[0].clone(), d: new THREE.Vector3(1, 0, 0) };
}

/** The fictional city layout. */
export function buildNeotHahof(): RoadNetwork {
  const n = new RoadNetwork();
  const X = [-180, -90, 0, 90, 180], Z = [-180, -90, 0, 90, 180];
  const g: number[][] = [];
  for (let i = 0; i < 5; i++) {
    g[i] = [];
    for (let j = 0; j < 5; j++) {
      const round = i === 1 && j === 3;
      const signal = j === 2 && !round; // avenue crossings are signalised
      g[i][j] = n.node(X[i], Z[j], round ? 'round' : 'cross', signal);
    }
  }
  const avW = n.node(-300, 0), avE = n.node(300, 0);
  const hwW = n.node(-520, -330, 'end'), hwJ1 = n.node(-300, -330, 'cross', true), hwJ2 = n.node(180, -330, 'cross', true), hwJ3 = n.node(300, -330, 'cross', true), hwE = n.node(520, -330, 'end');
  const zNames = ['רחוב הרצל', 'רחוב ז׳בוטינסקי', 'שדרות הים', 'רחוב ויצמן', 'טיילת החוף'];
  const xNames = ['רחוב העצמאות', 'רחוב בן יהודה', 'רחוב אלנבי', 'רחוב רוטשילד', 'רחוב הנשיאים'];
  for (let j = 0; j < 5; j++) {
    const av = j === 2;
    const o = av ? { lanesF: 2, lanesB: 2, median: 3.2, speed: 60, name: zNames[j] } : { name: zNames[j], speed: j === 4 ? 40 : 50 };
    if (av) n.edge(avW, g[0][j], o);
    for (let i = 0; i < 4; i++) n.edge(g[i][j], g[i + 1][j], o);
    if (av) n.edge(g[4][j], avE, o);
  }
  for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) n.edge(g[i][j], g[i][j + 1], { name: xNames[i] });
  n.edge(avW, hwJ1, { name: 'דרך הגבעות', speed: 70 });
  n.edge(g[4][0], hwJ2, { name: 'רחוב הנשיאים', speed: 60 });
  n.edge(avE, hwJ3, { name: 'דרך התעשייה', speed: 60 });
  const hw = { lanesF: 2, lanesB: 2, median: 4.5, laneW: 3.6, speed: 90, name: 'כביש 4', kind: 'highway' as const };
  n.edge(hwW, hwJ1, hw); n.edge(hwJ1, hwJ2, hw); n.edge(hwJ2, hwJ3, hw); n.edge(hwJ3, hwE, hw);
  n.build();
  return n;
}
