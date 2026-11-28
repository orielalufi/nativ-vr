// Unit tests for pure game logic (run: npm test). Rendering, WebXR and audio
// are covered by the browser tests in tests/BROWSER_TESTS.md.
import * as THREE from 'three';
import { VehicleState, Gear, Power } from '../src/vehicle/vehicleState';
import { Powertrain, SPEC_DEFAULT } from '../src/vehicle/powertrain';
import { buildNeotHahof, right } from '../src/world/roads';
import { Signal } from '../src/world/city';
import { DamageModel } from '../src/vehicle/damage';
import { SteeringWheel } from '../src/xr/controls';
import { grid } from '../src/ui/panels';
import { QUALITY, DEFAULT_SETTINGS } from '../src/core/settings';

let pass = 0, fail = 0;
const results: string[] = [];
function test(name: string, fn: () => void) {
  try { fn(); pass++; results.push(`  ✓ ${name}`); } catch (e) { fail++; results.push(`  ✗ ${name}\n      ${(e as Error).message}`); }
}
function ok(c: unknown, msg: string) { if (!c) throw new Error(msg); }
const near = (a: number, b: number, eps: number, msg: string) => ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

// ---------- VehicleState ----------
test('start button without brake only cycles accessory power', () => {
  const s = new VehicleState();
  const r = s.pressStart(0, 0);
  ok(s.power === Power.ACC && r.reason === 'press_brake_to_start', `power=${s.power} reason=${r.reason}`);
});
test('brake + start in P starts the engine', () => { const s = new VehicleState(); s.pressStart(1, 0); ok(s.running, 'not running'); });
test('leaving P requires the brake', () => { const s = new VehicleState(); s.pressStart(1, 0); ok(!s.requestGear(Gear.D, 0, 0).ok, 'shifted without brake'); ok(s.requestGear(Gear.D, 0, 1).ok, 'could not shift with brake'); });
test('reverse refused while moving forward', () => { const s = new VehicleState(); s.pressStart(1, 0); s.requestGear(Gear.D, 0, 1); ok(s.requestGear(Gear.R, 20, 1).reason === 'stop_before_reverse', 'reverse allowed at 20 km/h'); });
test('engine cannot be switched off while driving', () => { const s = new VehicleState(); s.pressStart(1, 0); ok(s.pressStart(0, 40).reason === 'cannot_off_moving', 'switched off at speed'); });
test('indicator auto-cancels after the wheel returns', () => {
  const s = new VehicleState(); s.pressStart(1, 0); s.setIndicator(1);
  s.update(0.1, 120); ok(s.indicator === 1, 'cancelled too early'); s.update(0.1, 10); ok(s.indicator === 0, 'did not cancel');
});
test('door cannot open above walking speed', () => { const s = new VehicleState(); ok(!s.setDoor(true, 20).ok, 'door opened at 20 km/h'); });

// ---------- Powertrain ----------
test('creep torque at standstill in D, cancelled by firm brake', () => {
  const s = new VehicleState(); s.pressStart(1, 0); s.requestGear(Gear.D, 0, 1);
  const p = new Powertrain(SPEC_DEFAULT, s);
  for (let i = 0; i < 60; i++) p.update(1 / 60, 0, 0, 0);
  ok(p.update(1 / 60, 0, 0, 0) > 100, 'no creep');
  ok(p.update(1 / 60, 0, 0.8, 0) <= 1e-6, 'creep not cancelled by brake');
});
test('engine braking when coasting above creep speed', () => {
  const s = new VehicleState(); s.pressStart(1, 0); s.requestGear(Gear.D, 0, 1);
  const p = new Powertrain(SPEC_DEFAULT, s);
  for (let i = 0; i < 120; i++) p.update(1 / 60, 0, 0, 20);
  ok(p.update(1 / 60, 0, 0, 20) < 0, 'no engine braking');
});
test('neutral transmits no torque', () => { const s = new VehicleState(); s.pressStart(1, 0); s.requestGear(Gear.N, 0, 1); ok(new Powertrain(SPEC_DEFAULT, s).update(1 / 60, 1, 0, 0) === 0, 'torque in N'); });
test('family-car performance: 1.6 L class peak torque', () => { const peak = Math.max(...SPEC_DEFAULT.torqueCurve.map((c) => c[1])); ok(peak <= 260, `peak ${peak} N·m`); });

// ---------- Road network ----------
const net = buildNeotHahof();
test('network builds lanes and connectors', () => ok(net.lanes.length > 100 && net.connectors.length > 200, `${net.lanes.length} lanes, ${net.connectors.length} connectors`));
test('right-hand traffic: lanes sit to the right of their direction', () => {
  for (const l of net.lanes) {
    const e = net.edges[l.edge], a = net.nodes[e.a], b = net.nodes[e.b];
    const centre = new THREE.Vector3((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
    const mid = l.pts[Math.floor(l.pts.length / 2)];
    const d = l.pts[l.pts.length - 1].clone().sub(l.pts[0]).normalize();
    const side = mid.clone().sub(centre).dot(right(d));
    if (side <= 0) throw new Error(`lane ${l.id} on ${e.name} is left of its direction`);
  }
});
test('every lane that ends at a junction has a way on', () => {
  const dead = net.lanes.filter((l) => !l.next.length && net.nodes[l.to].kind !== 'end');
  ok(dead.length === 0, `${dead.length} dead-end lanes`);
});
test('GPS route exists from the avenue to the beach promenade', () => {
  const from = net.lanes.find((l) => net.edges[l.edge].name === 'שדרות הים')!;
  const to = net.lanes.find((l) => net.edges[l.edge].name === 'טיילת החוף')!;
  const r = net.route(from.id, to.id);
  ok(!!r && r.lanes.length > 1, 'no route');
});
test('roundabout circulates counter-clockwise (right-hand traffic)', () => {
  const n = net.nodes.find((x) => x.kind === 'round')!;
  const c = net.connectors.filter((k) => k.node === n.id && k.pts.length > 6);
  ok(c.length > 0, 'no roundabout connectors');
  for (const k of c) {
    let turn = 0;
    for (let i = 2; i < k.pts.length - 2; i++) {
      const a = k.pts[i - 1].clone().sub(new THREE.Vector3(n.x, 0, n.z)), b = k.pts[i].clone().sub(new THREE.Vector3(n.x, 0, n.z));
      turn += Math.atan2(a.x * b.z - a.z * b.x, a.dot(b));
    }
    ok(turn < 0, `connector ${k.id} turns ${turn.toFixed(2)} (expected decreasing angle)`);
  }
});
test('right-turn connectors bend to the right', () => {
  for (const k of net.connectors.filter((c) => c.turn === 'R')) {
    const d0 = k.pts[1].clone().sub(k.pts[0]), d1 = k.pts[k.pts.length - 1].clone().sub(k.pts[k.pts.length - 2]);
    ok(d0.x * d1.z - d0.z * d1.x > 0, `connector ${k.id}`);
  }
});

// ---------- Israeli signal sequence ----------
test('signal sequence: red+amber -> green -> flashing green -> amber -> red', () => {
  const s = new Signal(0, 0);
  const at = (t: number) => { s.t = t; return s.state(0); };
  ok(at(1) === 'RY' && at(10) === 'G' && at(21) === 'FG' && at(24) === 'Y' && at(30) === 'R', `${at(1)} ${at(10)} ${at(21)} ${at(24)} ${at(30)}`);
});
test('crossing axes are never green together', () => {
  const s = new Signal(0, 0);
  for (let t = 0; t < Signal.CYCLE; t += 0.25) { s.t = t; const a = s.state(0), b = s.state(1); ok(!((a === 'G' || a === 'FG') && (b === 'G' || b === 'FG')), `both green at ${t}`); }
});
test('pedestrians cross a road only while that road has red', () => {
  const s = new Signal(0, 0);
  for (let t = 0; t < Signal.CYCLE; t += 0.25) { s.t = t; if (s.pedWalk(0)) ok(s.state(0) === 'R', `walk while axis-0 is ${s.state(0)} at ${t}`); }
});

// ---------- damage locality ----------
test('damage zones follow the contact side', () => {
  const z = (x: number, y: number, zz: number) => DamageModel.prototype.zoneOf.call(null, new THREE.Vector3(x, y, zz));
  ok(z(0.8, 0.5, 2.0) === 'fl' && z(-0.8, 0.5, 2.0) === 'fr' && z(0.9, 0.5, 0) === 'l' && z(-0.9, 0.5, 0) === 'r' && z(0, 0.6, -1.9) === 'b', 'zone mismatch');
});

// ---------- steering geometry ----------
test('steering wheel angle measurement (clockwise from 12 o\'clock)', () => {
  const pivot = new THREE.Object3D(); pivot.position.set(0, 0.65, 0.93);
  const model = new THREE.Object3D(); model.add(pivot); model.updateMatrixWorld(true);
  const w = new SteeringWheel({ steeringPivot: pivot, model } as never);
  const at = (ang: number) => w.measure(model.localToWorld(w.center.clone().addScaledVector(w.u, Math.cos(ang) * w.radius).addScaledVector(w.v, Math.sin(ang) * w.radius)));
  near(at(0).phi, 0, 1e-6, '12 o\'clock'); near(at(Math.PI / 2).phi, Math.PI / 2, 1e-6, '3 o\'clock'); near(at(1).rimDist, 0, 1e-6, 'rim distance');
  // 3 o'clock must be on the driver's right (-X in car space; the driver faces +Z)
  ok(w.v.x < -0.9, `3 o'clock direction ${w.v.toArray()}`);
});

// ---------- UI ----------
test('menu grid is laid out right-to-left', () => { const g = grid([{ id: 'a', label: 'א' }, { id: 'b', label: 'ב' }], 2); ok(g[0].x > g[1].x, 'first item is not on the right'); });
test('quality profiles and 90 Hz default target', () => { ok(['smooth', 'balanced', 'ultra'].every((k) => k in QUALITY), 'profiles'); ok(DEFAULT_SETTINGS.targetHz === 90, 'target'); });

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
