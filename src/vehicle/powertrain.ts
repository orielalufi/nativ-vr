// Engine + automatic transmission with torque converter, creep and engine
// braking (port of the tested Godot Powertrain). Output: axle torque (N·m),
// + pushes the car forward. Design values for a FICTIONAL car.
import { VehicleState } from './vehicleState';

export interface PowertrainSpec {
  idleRpm: number; redlineRpm: number; stallSpeedRpm: number;
  torqueCurve: [number, number][]; gearRatios: number[]; upshiftKmh: number[];
  finalDrive: number; reverseRatio: number; tcMultiplier: number; driveEff: number;
  creepKmh: number; creepAxle: number; engineBrakeAxle: number; wheelRadius: number;
}

export const SPEC_DEFAULT: PowertrainSpec = {
  idleRpm: 780, redlineRpm: 6600, stallSpeedRpm: 2400,
  torqueCurve: [[800, 165], [2000, 225], [4500, 250], [6600, 200]], // ~1.6 L family car (0-100 km/h ≈ 10 s)
  gearRatios: [3.9, 2.4, 1.6, 1.2, 0.95, 0.78], upshiftKmh: [18, 34, 52, 72, 95],
  finalDrive: 3.6, reverseRatio: 3.3, tcMultiplier: 1.9, driveEff: 0.9,
  creepKmh: 6.5, creepAxle: 650, engineBrakeAxle: 220, wheelRadius: 0.384,
};

export class Powertrain {
  rpm = 0;
  gearIndex = 1;
  lastAxle = 0;
  private shiftT = 0;
  constructor(public spec: PowertrainSpec, public state: VehicleState) {}

  maxTorque(rpm: number): number {
    const c = this.spec.torqueCurve;
    if (rpm <= c[0][0]) return c[0][1];
    for (let i = 1; i < c.length; i++) {
      if (rpm <= c[i][0]) {
        const t = (rpm - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
        return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t;
      }
    }
    return c[c.length - 1][1] * 0.5;
  }
  ratio(): number {
    const d = this.state.driveDirection();
    if (d === 0) return 0;
    if (d < 0) return this.spec.reverseRatio;
    return this.spec.gearRatios[Math.min(this.gearIndex - 1, this.spec.gearRatios.length - 1)];
  }

  update(dt: number, throttleIn: number, brake: number, speedMs: number): number {
    const s = this.spec, st = this.state;
    let throttle = Math.max(0, Math.min(1, throttleIn));
    if (st.cruise && st.running) throttle = Math.max(throttle, Math.min(0.8, Math.max(0, (st.cruiseKmh - speedMs * 3.6) * 0.15)));
    const wheelRpm = (speedMs / s.wheelRadius) * 60 / (Math.PI * 2);
    if (!st.running) { this.rpm = Math.max(0, this.rpm - 3000 * dt); this.lastAxle = 0; return 0; }
    const dir = st.driveDirection();
    if (dir > 0) {
      this.shiftT -= dt;
      const kmh = Math.abs(speedMs) * 3.6, bias = 1 + throttle * 0.6;
      if (this.shiftT <= 0) {
        if (this.gearIndex < s.gearRatios.length && kmh > s.upshiftKmh[this.gearIndex - 1] * bias) { this.gearIndex++; this.shiftT = 0.6; }
        else if (this.gearIndex > 1 && kmh < s.upshiftKmh[this.gearIndex - 2] * bias * 0.75) { this.gearIndex--; this.shiftT = 0.6; }
      }
    } else this.gearIndex = 1;
    const ratio = this.ratio();
    if (ratio === 0) {
      const target = s.idleRpm + throttle * (s.redlineRpm - s.idleRpm) * 0.7;
      this.rpm += Math.sign(target - this.rpm) * Math.min(Math.abs(target - this.rpm), 4000 * dt);
      this.lastAxle = 0;
      return 0;
    }
    const coupled = Math.abs(wheelRpm) * ratio * s.finalDrive;
    const stall = s.idleRpm + throttle * (s.stallSpeedRpm - s.idleRpm);
    const target = Math.min(Math.max(coupled, stall), s.redlineRpm);
    this.rpm += Math.sign(target - this.rpm) * Math.min(Math.abs(target - this.rpm), 6000 * dt);
    const slip = Math.max(0, Math.min(1, 1 - coupled / Math.max(this.rpm, 1)));
    const mult = 1 + slip * (s.tcMultiplier - 1);
    let axle = this.maxTorque(this.rpm) * throttle * mult * ratio * s.finalDrive * s.driveEff;
    let creep = s.creepAxle * Math.max(0, Math.min(1, 1 - Math.abs(speedMs) * 3.6 / s.creepKmh));
    if (brake > 0.05) creep *= brake > 0.5 ? 0 : 1 - brake * 2;
    axle = Math.max(axle, creep);
    if (throttle < 0.02 && Math.abs(speedMs) * 3.6 > s.creepKmh) {
      axle = -s.engineBrakeAxle * Math.max(0.1, Math.min(1, coupled / s.redlineRpm)) * ratio / 3;
    }
    this.lastAxle = axle * dir;
    return this.lastAxle;
  }
}
