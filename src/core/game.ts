// Rules engine + modes. The test is a SIMULATION for practice only — it is not
// an official licence test.
import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import type { City } from '../world/city';
import { Gear } from '../vehicle/vehicleState';

export interface Violation { key: string; text: string; serious: boolean; points: number; t: number }
const V: Record<string, [string, boolean, number]> = {
  red_light: ['מעבר ברמזור אדום', true, 30], speeding: ['מהירות מעל המותר', false, 8], belt: ['נסיעה ללא חגורה', false, 10],
  ped_hit: ['פגיעה בהולך רגל — טעות חמורה', true, 100], collision: ['התנגשות', true, 25], sidewalk: ['עלייה על המדרכה', false, 10],
  wrong_way: ['נסיעה נגד כיוון התנועה', true, 40], no_signal: ['פנייה ללא איתות', false, 6], yield_ped: ['אי מתן זכות קדימה להולך רגל', true, 30],
  stop_sign: ['אי עצירה מלאה בתמרור עצור', false, 12],
};

export class Rules {
  log: Violation[] = [];
  time = 0;
  private speedT = 0; private walkT = 0; private wrongT = 0; private beltWarned = 0;
  private lastSigLine = new Map<number, number>();
  private nodeEntry: { node: number; heading: number; signal: number; minSpeed: number } | null = null;
  private recentSignal = 0; private lastSignalDir = 0;
  onViolation: (v: Violation) => void = () => {};
  constructor(private car: Vehicle, private city: City) {}
  add(key: string) {
    const [text, serious, points] = V[key];
    const last = [...this.log].reverse().find((v) => v.key === key);
    if (last && this.time - last.t < 6) return;
    const v = { key, text, serious, points, t: this.time };
    this.log.push(v); this.onViolation(v);
  }
  reset() { this.log = []; }
  score() { return Math.max(0, 100 - this.log.reduce((a, v) => a + v.points, 0)); }

  update(dt: number) {
    this.time += dt;
    const c = this.car, p = c.position, kmh = c.kmh;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(c.quaternion);
    const near = this.city.net.nearest(p, true);
    const lane = near && near.kind === 0 && near.dist < 4 ? this.city.net.lanes[near.id] : null;
    if (c.state.indicator !== 0) { this.recentSignal = this.time; this.lastSignalDir = c.state.indicator; }
    // speeding: >5 km/h over the posted limit for 2 s
    if (lane && kmh > lane.speed + 5) { this.speedT += dt; if (this.speedT > 2) this.add('speeding'); } else this.speedT = 0;
    if (!c.state.belt && kmh > 8) { this.beltWarned += dt; if (this.beltWarned > 4) this.add('belt'); } else this.beltWarned = 0;
    if (this.city.surfaceAt(p.x, p.z) === 'sidewalk' && Math.abs(kmh) > 3) { this.walkT += dt; if (this.walkT > 0.6) this.add('sidewalk'); } else this.walkT = 0;
    if (lane && near && kmh > 8 && near.dir.dot(fwd) < -0.6) {
      this.wrongT += dt; if (this.wrongT > 1.5) this.add('wrong_way');
    } else this.wrongT = 0;
    // red light: crossing the stop line (lane end) while the signal shows red
    if (lane && kmh > 3) {
      const node = this.city.net.nodes[lane.to];
      const sig = this.city.signals.get(node.id);
      const end = lane.pts[lane.pts.length - 1];
      const toEnd = end.clone().sub(p).dot(near!.dir);
      const prev = this.lastSigLine.get(lane.id);
      if (sig && prev !== undefined && prev > 0 && toEnd <= 0) {
        const axis = Math.abs(near!.dir.x) > Math.abs(near!.dir.z) ? 0 : 1;
        const st = sig.state(axis);
        if (st === 'R' || st === 'RY') this.add('red_light');
      }
      this.lastSigLine.set(lane.id, toEnd);
    }
    // turns without indicator + stop signs: measured across each junction box
    let inNode: number | null = null;
    for (const n of this.city.net.nodes) if (n.radius > 0 && Math.abs(p.x - n.x) < n.radius && Math.abs(p.z - n.z) < n.radius) { inNode = n.id; break; }
    const heading = Math.atan2(fwd.x, fwd.z);
    if (inNode !== null && !this.nodeEntry) this.nodeEntry = { node: inNode, heading, signal: this.time - this.recentSignal < 4 ? this.lastSignalDir : 0, minSpeed: kmh };
    if (this.nodeEntry && inNode === this.nodeEntry.node) this.nodeEntry.minSpeed = Math.min(this.nodeEntry.minSpeed, kmh);
    if (this.nodeEntry && inNode === null) {
      let d = heading - this.nodeEntry.heading; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
      const turned = Math.abs(d) > 1.0;
      const node = this.city.net.nodes[this.nodeEntry.node];
      if (turned && node.kind !== 'round' && this.nodeEntry.signal === 0) this.add('no_signal');
      this.nodeEntry = null;
    }
  }
}

export type ModeId = 'free' | 'lesson' | 'test' | 'parking' | 'advanced' | 'emergency' | 'garage';
export interface Step { text: string; done: (c: Vehicle, g: Game) => boolean }
export interface Lesson { id: string; title: string; steps: Step[] }

export const LESSONS: Lesson[] = [
  { id: 'basics', title: 'שיעור 1 — הכרת הרכב', steps: [
    { text: 'חגרו את חגורת הבטיחות (אחזו ברצועה ומשכו אל האבזם)', done: (c) => c.state.belt },
    { text: 'לחצו על הבלם ואז על כפתור ההתנעה', done: (c) => c.state.running },
    { text: 'החזיקו בלם, העבירו את הבורר ל־D', done: (c) => c.state.gear === Gear.D },
    { text: 'שחררו את בלם החניה (P)', done: (c) => !c.state.parkingBrake },
    { text: 'סעו לאט קדימה 50 מטר', done: (_c, g) => g.distance > 50 },
    { text: 'עצרו עצירה מלאה', done: (c, g) => g.distance > 50 && Math.abs(c.kmh) < 0.5 },
  ] },
  { id: 'turns', title: 'שיעור 2 — איתות ופניות', steps: [
    { text: 'אתתו ימינה לפני הצומת הבא', done: (c) => c.state.indicator === 1 },
    { text: 'פנו ימינה בצומת', done: (_c, g) => g.turnsRight > 0 },
    { text: 'אתתו שמאלה ופנו שמאלה', done: (_c, g) => g.turnsLeft > 0 },
  ] },
  { id: 'lights', title: 'שיעור 3 — רמזורים ומעברי חציה', steps: [
    { text: 'סעו לאורך שדרות הים ועברו שני רמזורים לפי החוק', done: (_c, g) => g.signalsPassed >= 2 },
    { text: 'תנו זכות קדימה להולכי רגל במעבר חציה', done: (_c, g) => g.distance > 400 },
  ] },
  { id: 'round', title: 'שיעור 4 — כיכר', steps: [
    { text: 'נווטו לכיכר ברחוב ויצמן (במסך הניווט)', done: (c) => c.position.distanceTo(new THREE.Vector3(-90, 0, 90)) < 30 },
    { text: 'היכנסו לכיכר, תנו זכות קדימה לתנועה בכיכר וצאו ביציאה השנייה', done: (c, g) => g.roundaboutsDone > 0 },
  ] },
  { id: 'park', title: 'שיעור 5 — חניה', steps: [
    { text: 'סעו לחניון הקניון', done: (c) => c.position.x > 0 && c.position.x < 90 && c.position.z < 0 && c.position.z > -90 },
    { text: 'החנו בחניה המסומנת והעבירו ל־P', done: (_c, g) => g.parkedOk },
  ] },
];

export class Game {
  mode: ModeId = 'free';
  lesson: Lesson | null = null;
  step = 0;
  distance = 0; turnsLeft = 0; turnsRight = 0; signalsPassed = 0; roundaboutsDone = 0; parkedOk = false;
  testActive = false; testTime = 0;
  parkTarget: { c: THREE.Vector3; yaw: number; id: number } | null = null;
  parkMarker: THREE.Mesh;
  lastPos = new THREE.Vector3();
  checkpoint = { p: new THREE.Vector3(), yaw: 0 };
  scenarioT = 0;
  hudText = ''; hudSub = '';
  private lastHeading = 0; private inRound = false;
  constructor(public car: Vehicle, public city: City, public rules: Rules, scene: THREE.Scene) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.4, 4, 1).rotateX(-Math.PI / 2).rotateY(Math.PI / 4).scale(1, 1, 2.1), new THREE.MeshBasicMaterial({ color: 0x45c6c1, transparent: true, opacity: 0.8 }));
    ring.visible = false; scene.add(ring); this.parkMarker = ring;
  }
  start(mode: ModeId, lessonIdx = 0) {
    this.mode = mode; this.step = 0; this.distance = 0; this.turnsLeft = this.turnsRight = this.signalsPassed = this.roundaboutsDone = 0; this.parkedOk = false;
    this.rules.reset(); this.testActive = mode === 'test'; this.testTime = 0; this.scenarioT = 0;
    this.lesson = mode === 'lesson' ? LESSONS[lessonIdx % LESSONS.length] : mode === 'parking' ? LESSONS[4] : null;
    this.parkMarker.visible = false; this.parkTarget = null;
    if (mode === 'parking' || (mode === 'lesson' && this.lesson?.id === 'park')) {
      const bays = this.city.parkingBays.filter((b) => b.id < 100);
      const occupied = (b: { c: THREE.Vector3 }) => this.city.parked.some((m) => new THREE.Vector3().setFromMatrixPosition(m).distanceTo(b.c) < 1.5);
      this.parkTarget = bays.find((b) => !occupied(b)) ?? bays[0];
      this.parkMarker.position.set(this.parkTarget.c.x, 0.03, this.parkTarget.c.z);
      this.parkMarker.visible = true;
    }
    this.lastPos.copy(this.car.position);
    this.checkpoint = { p: this.car.position.clone(), yaw: 0 };
  }
  update(dt: number) {
    const c = this.car;
    this.distance += c.position.distanceTo(this.lastPos) * (Math.abs(c.kmh) > 0.5 ? 1 : 0);
    this.lastPos.copy(c.position);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(c.quaternion);
    const h = Math.atan2(fwd.x, fwd.z);
    let d = h - this.lastHeading; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
    this.lastHeading = h;
    this.accTurn += d; this.accT += dt;
    if (this.accT > 4) { if (this.accTurn < -1.2) this.turnsRight++; else if (this.accTurn > 1.2) this.turnsLeft++; this.accTurn = 0; this.accT = 0; }
    const rp = new THREE.Vector3(-90, 0, 90), dr = c.position.distanceTo(rp);
    if (dr < 20) this.inRound = true; else if (this.inRound && dr > 26) { this.inRound = false; this.roundaboutsDone++; }
    if (this.parkTarget) {
      const pd = new THREE.Vector2(c.position.x - this.parkTarget.c.x, c.position.z - this.parkTarget.c.z).length();
      const ang = Math.abs(Math.sin(h - this.parkTarget.yaw));
      this.parkedOk = pd < 0.55 && ang < 0.14 && Math.abs(c.kmh) < 0.3 && c.state.gear === Gear.P;
      (this.parkMarker.material as THREE.MeshBasicMaterial).color.set(this.parkedOk ? 0x2fe36b : pd < 2 ? 0xffd21a : 0x45c6c1);
    }
    if (Math.abs(c.kmh) > 5 && c.isStuck() === false) { this.checkpointT += dt; if (this.checkpointT > 5) { this.checkpointT = 0; const n = this.city.net.nearest(c.position, true); if (n && n.dist < 2) this.checkpoint = { p: n.point.clone(), yaw: Math.atan2(n.dir.x, n.dir.z) }; } }
    // HUD text
    if (this.lesson) {
      const s = this.lesson.steps[this.step];
      if (s && s.done(c, this)) { this.step++; this.onStep?.(); }
      const cur = this.lesson.steps[this.step];
      this.hudText = cur ? cur.text : 'כל הכבוד! השיעור הושלם';
      this.hudSub = `${this.lesson.title} · שלב ${Math.min(this.step + 1, this.lesson.steps.length)}/${this.lesson.steps.length}`;
    } else if (this.mode === 'test') {
      this.testTime += dt;
      const serious = this.rules.log.some((v) => v.serious);
      this.hudText = this.testTime < 420 ? `טסט (סימולציה) · ניקוד ${this.rules.score()} · ${Math.floor(this.testTime / 60)}:${String(Math.floor(this.testTime % 60)).padStart(2, '0')}` : serious || this.rules.score() < 85 ? 'הטסט הסתיים — לא עברתם (סימולציה)' : 'עברתם את טסט הסימולציה!';
      this.hudSub = 'סעו לפי הוראות הניווט · תרגול בלבד, לא טסט רשמי';
    } else if (this.mode === 'emergency') {
      this.scenarioT += dt;
      this.hudText = this.scenarioT < 6 ? 'תרחיש חירום: שמרו מרחק ותהיו מוכנים לבלום' : 'בלמו! מכשול לפניכם';
      this.hudSub = 'נהיגה מתקדמת · תרחישי חירום';
    } else if (this.mode === 'advanced') { this.hudText = 'נהיגת שטח בגבעות — לילה וגשם'; this.hudSub = 'שמרו על מהירות נמוכה בירידות'; }
    else { this.hudText = ''; this.hudSub = ''; }
  }
  private accTurn = 0; private accT = 0; private checkpointT = 0;
  onStep?: () => void;
}
