// Single source of truth for every cockpit-controlled vehicle system (port of
// the tested Godot VehicleState). Dashboard, sounds, lamps and rules READ it;
// only request*/set* change it, each change is emitted with a source tag.

export enum Power { OFF, ACC, ON, RUNNING }
export enum Gear { P, R, N, D }
export enum Lights { OFF, LOW, HIGH }
export type Result = { ok: boolean; reason: string };

export const GEAR_LABEL = ['חניה', 'לאחור', 'סרק', 'נסיעה'];
export const GEAR_LETTER = ['P', 'R', 'N', 'D'];

type Listener = (field: string, value: unknown, source: string) => void;

export class VehicleState {
  power = Power.OFF;
  gear = Gear.P;
  belt = false;
  doorDriverOpen = false;
  windowDriver = 0; // 0 closed .. 1 open
  windowPassenger = 0;
  parkingBrake = true;
  indicator = 0; // -1 left, 0 off, 1 right
  hazards = false;
  lights = Lights.OFF;
  wipers = 0; // 0 off, 1 interval, 2 normal, 3 fast
  horn = false;
  energy = 0.82;
  cruise = false;
  cruiseKmh = 0;
  private blinkT = 0;
  private cancelArmed = false;
  private listeners: Listener[] = [];
  static readonly BLINK = 0.75;

  onChange(l: Listener) { this.listeners.push(l); }
  private set<K extends keyof this>(field: K, value: this[K], source: string) {
    if (this[field] === value) return;
    this[field] = value;
    for (const l of this.listeners) l(String(field), value, source);
  }
  private ok(): Result { return { ok: true, reason: '' }; }
  private no(reason: string): Result { return { ok: false, reason }; }

  get running() { return this.power === Power.RUNNING; }
  get electrics() { return this.power >= Power.ON; }
  driveDirection(): number { return this.gear === Gear.D ? 1 : this.gear === Gear.R ? -1 : 0; }

  pressStart(brake: number, kmh: number, source = 'button'): Result {
    if (this.power === Power.RUNNING) {
      if (Math.abs(kmh) > 3) return this.no('cannot_off_moving');
      this.set('cruise', false, source);
      this.set('power', Power.OFF, source);
      this.sideEffects(source);
      return this.ok();
    }
    if (brake > 0.3 && (this.gear === Gear.P || this.gear === Gear.N)) {
      if (this.energy <= 0) return this.no('no_energy');
      this.set('power', Power.RUNNING, source);
      this.sideEffects(source);
      return this.ok();
    }
    const next = this.power === Power.OFF ? Power.ACC : this.power === Power.ACC ? Power.ON : Power.OFF;
    this.set('power', next, source);
    this.sideEffects(source);
    return { ok: true, reason: this.gear !== Gear.P && this.gear !== Gear.N ? 'select_park_to_start' : 'press_brake_to_start' };
  }
  private sideEffects(source: string) {
    if (this.power < Power.ON) {
      this.set('indicator', 0, source);
      this.set('lights', Lights.OFF, source);
    }
    if (this.power < Power.ACC) this.set('wipers', 0, source);
  }
  requestGear(target: Gear, kmh: number, brake: number, source = 'selector'): Result {
    if (target === this.gear) return this.ok();
    if (this.power < Power.ON) return this.no('start_first');
    if (this.gear === Gear.P && brake < 0.3) return this.no('press_brake');
    const moving = Math.abs(kmh) > 2 ? Math.sign(kmh) : 0;
    if (target === Gear.P && Math.abs(kmh) > 2) return this.no('stop_before_park');
    if (target === Gear.R && moving > 0) return this.no('stop_before_reverse');
    if (target === Gear.D && moving < 0) return this.no('stop_before_drive');
    this.set('gear', target, source);
    if (target === Gear.P) this.set('cruise', false, source);
    return this.ok();
  }
  setIndicator(dir: number, source = 'stalk'): Result {
    if (dir !== 0 && !this.electrics) return this.no('needs_power');
    this.set('indicator', Math.max(-1, Math.min(1, dir)), source);
    this.cancelArmed = false;
    return this.ok();
  }
  toggleHazards(source = 'hazard') { this.set('hazards', !this.hazards, source); }
  cycleLights(source = 'light_switch'): Result {
    if (!this.electrics) return this.no('needs_power');
    this.set('lights', ((this.lights + 1) % 3) as Lights, source);
    return this.ok();
  }
  setWipers(mode: number, source = 'wiper_stalk'): Result {
    if (mode !== 0 && this.power < Power.ACC) return this.no('needs_acc');
    this.set('wipers', Math.max(0, Math.min(3, mode)), source);
    return this.ok();
  }
  setParkingBrake(on: boolean, source = 'parking_brake'): Result {
    if (!on && this.power < Power.ON) return this.no('start_first');
    this.set('parkingBrake', on, source);
    return this.ok();
  }
  setBelt(on: boolean, source = 'belt') { this.set('belt', on, source); }
  setHorn(on: boolean, source = 'horn') { this.set('horn', on, source); }
  setDoor(open: boolean, kmh: number, source = 'door'): Result {
    if (open && Math.abs(kmh) > 3) return this.no('stop_before_door');
    this.set('doorDriverOpen', open, source);
    return this.ok();
  }
  setWindow(amount: number, source = 'window'): Result {
    if (this.power < Power.ACC) return this.no('needs_acc');
    this.set('windowDriver', Math.max(0, Math.min(1, amount)), source);
    return this.ok();
  }
  requestCruise(on: boolean, kmh: number, source = 'cruise'): Result {
    if (!on) { this.set('cruise', false, source); return this.ok(); }
    if (!this.running || this.driveDirection() !== 1) return this.no('cruise_conditions');
    if (kmh < 30) return this.no('cruise_min_speed');
    this.set('cruiseKmh', Math.round(kmh), source);
    this.set('cruise', true, source);
    return this.ok();
  }
  notifyBrake(brake: number) { if (this.cruise && brake > 0.05) this.set('cruise', false, 'brake'); }

  /** Blinker phase + auto-cancel (arms past 90° wheel in the signalled direction, cancels back inside 30°). */
  update(dt: number, wheelDeg: number) {
    this.blinkT = (this.blinkT + dt) % VehicleState.BLINK;
    if (this.indicator !== 0) {
      const toward = wheelDeg * this.indicator;
      if (toward > 90) this.cancelArmed = true;
      else if (this.cancelArmed && toward < 30) { this.cancelArmed = false; this.set('indicator', 0, 'auto_cancel'); }
    }
  }
  blinkOn() { return this.blinkT < VehicleState.BLINK * 0.5; }
  leftLamp() { return (this.hazards || this.indicator === -1) && this.blinkOn(); }
  rightLamp() { return (this.hazards || this.indicator === 1) && this.blinkOn(); }

  toJSON() { return { energy: this.energy }; }
}
