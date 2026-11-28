// Weather + surface FX.
//  * Rain streaks around the head; fragments inside the car's cabin box are
//    discarded (no rain inside the car).
//  * Windshield drops: procedural drops in windshield space that re-form over
//    time and are cleared exactly where the wiper blade has swept (a small
//    "last wiped" time texture rasterised from the blade's real sweep angle).
//    At speed, drops run up the glass. Impact cracks share the same layer.
//  * Wheel spray on wet roads, tyre marks from lateral slip.
import * as THREE from 'three';
import { GLOBAL } from '../world/materials';
import type { Vehicle } from '../vehicle/vehicle';

const WT_W = 128, WT_H = 64;
export const WIPER_PIVOT = new THREE.Vector2(0.7, 1.44); // car-local (x, z)
const WIPER_R = [0.12, 1.32];

export class Weather {
  rain: THREE.LineSegments;
  rainMat: THREE.ShaderMaterial;
  glass!: THREE.Mesh;
  glassMat!: THREE.ShaderMaterial;
  wipeTex: THREE.DataTexture;
  private wipeData = new Float32Array(WT_W * WT_H);
  private lastWiper = 0;
  intensity = 0;
  private target = 0;
  spray: THREE.Points;
  private sprayP: { p: THREE.Vector3; v: THREE.Vector3; life: number }[] = [];
  skid: THREE.Mesh;
  private skidN = 0;
  private lastSkid: (THREE.Vector3 | null)[] = [null, null, null, null];
  static SKID_MAX = 600;

  constructor(private scene: THREE.Scene, private car: Vehicle) {
    const N = 3500;
    const pos = new Float32Array(N * 2 * 3), seed = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, r = 1.2 + Math.sqrt(Math.random()) * 24;
      const x = Math.cos(a) * r, z = Math.sin(a) * r, y = Math.random() * 18;
      pos.set([x, y, z, x, y, z], i * 6);
      seed[i * 2] = 0; seed[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('endp', new THREE.BufferAttribute(seed, 1));
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: { uTime: GLOBAL.uTime, uCenter: { value: new THREE.Vector3() }, uCarInv: { value: new THREE.Matrix4() }, uAmt: { value: 0 }, uWind: { value: new THREE.Vector3(0.8, 0, 0.3) } },
      vertexShader: `uniform float uTime; uniform vec3 uCenter; uniform mat4 uCarInv; uniform vec3 uWind; attribute float endp; varying float vInside; varying float vEnd;
        void main(){ vec3 p = position; float sp = 9.0 + fract(p.x * 13.1) * 3.0;
          p.y = mod(p.y - uTime * sp, 18.0) - 4.0;
          vec3 w = p + uCenter; w.xz += uWind.xz * (p.y * 0.08);
          w -= vec3(uWind.x, -1.0, uWind.z) * 0.035 * sp * endp; // streak length along motion
          vec3 lc = (uCarInv * vec4(w, 1.0)).xyz;
          vInside = step(abs(lc.x), 0.95) * step(lc.y, 1.18) * step(-1.6, lc.z) * step(lc.z, 1.7);
          vEnd = endp;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: `uniform float uAmt; varying float vInside; varying float vEnd;
        void main(){ if (vInside > 0.5) discard; gl_FragColor = vec4(0.72, 0.78, 0.85, 0.11 * uAmt * (0.3 + vEnd)); }`,
      transparent: true, depthWrite: false,
    });
    this.rain = new THREE.LineSegments(g, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
    this.wipeTex = new THREE.DataTexture(this.wipeData, WT_W, WT_H, THREE.RedFormat, THREE.FloatType);
    this.wipeTex.magFilter = this.wipeTex.minFilter = THREE.LinearFilter;
    this.wipeTex.needsUpdate = true;
    this.buildGlass();
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(400 * 3), 3));
    this.spray = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xcfd8de, size: 0.35, transparent: true, opacity: 0.18, depthWrite: false }));
    this.spray.frustumCulled = false; scene.add(this.spray);
    const kg = new THREE.BufferGeometry(); kg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Weather.SKID_MAX * 6 * 3), 3));
    this.skid = new THREE.Mesh(kg, new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.9, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
    this.skid.frustumCulled = false; scene.add(this.skid);
  }

  private buildGlass() {
    const src = this.car.windshield;
    if (!src) return;
    this.glassMat = new THREE.ShaderMaterial({
      uniforms: { uTime: GLOBAL.uTime, uWipe: { value: this.wipeTex }, uAmt: { value: 0 }, uSpeed: { value: 0 }, uNight: { value: 0 }, uCrack: { value: 0 }, uCrackP: { value: new THREE.Vector2(0, 1) }, envMap: { value: null } },
      vertexShader: `varying vec3 vL; varying vec3 vN; varying vec3 vV;
        void main(){ vL = position; vec4 wp = modelMatrix * vec4(position, 1.0); vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: `uniform float uTime; uniform sampler2D uWipe; uniform float uAmt; uniform float uSpeed; uniform float uNight; uniform float uCrack; uniform vec2 uCrackP;
        varying vec3 vL; varying vec3 vN; varying vec3 vV;
        float h1(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        vec4 drops(vec2 q, float cell, float seedOff){
          vec2 g = q / cell; vec2 id = floor(g); vec2 f = fract(g) - 0.5;
          float r = h1(id + seedOff);
          if (uAmt < 0.01 || r > 0.42 * uAmt) return vec4(0.0);
          float period = 2.0 + h1(id + 7.0 + seedOff) * 7.0, off = h1(id + 3.0 + seedOff) * period;
          float appear = floor((uTime + off) / period) * period - off;
          vec2 uv = vec2((q.x + 0.9) / 1.8, (q.y - 0.05) / 1.65);
          float wiped = texture2D(uWipe, uv).r;
          if (appear < wiped) return vec4(0.0);
          float age = uTime - appear;
          vec2 c = (vec2(h1(id + 1.3), h1(id + 2.7)) - 0.5) * 0.5;
          c.y -= min(age * uSpeed * 0.04, 0.45); // air flow pushes drops up the glass (toward -z)
          float size = (0.12 + 0.16 * h1(id + 5.1)) * min(1.0, age * 2.0 + 0.3);
          vec2 d = (f - c) / size; float l = dot(d, d);
          if (l > 1.0) return vec4(0.0);
          vec3 n = normalize(vec3(d * 0.9, sqrt(1.0 - min(l, 1.0))));
          return vec4(n, 1.0);
        }
        void main(){
          vec2 q = vL.xz;
          vec4 a = drops(q, 0.022, 0.0); vec4 b = drops(q * 1.37 + 0.11, 0.014, 11.0);
          vec4 d = a.w > 0.0 ? a : b;
          float spec = 0.0, alpha = 0.0; vec3 col = vec3(0.0);
          if (d.w > 0.0) {
            float fres = pow(1.0 - d.z, 2.0);
            spec = pow(max(0.0, dot(normalize(d.xyz), normalize(vec3(0.3, 0.5, 0.8)))), 24.0);
            col = mix(vec3(0.05, 0.06, 0.07), vec3(0.75, 0.8, 0.85), fres) + spec * (0.6 + uNight * 1.4) * vec3(1.0, 0.85, 0.65);
            alpha = 0.35 + fres * 0.45;
          }
          if (uCrack > 0.0) {
            vec2 p = q - uCrackP; float rr = length(p), an = atan(p.y, p.x);
            float rays = smoothstep(0.035, 0.0, abs(sin(an * 7.0 + h1(vec2(floor(rr * 9.0))) * 2.0)) * rr * 6.0) * step(rr, 0.5 * uCrack);
            float rings = smoothstep(0.004, 0.0, abs(fract(rr * 9.0) - 0.5) * 0.12) * step(rr, 0.35 * uCrack) * step(0.5, h1(vec2(floor(an * 3.0), floor(rr * 9.0))));
            float k = max(rays, rings);
            col = mix(col, vec3(0.85), k); alpha = max(alpha, k * 0.8);
          }
          if (alpha <= 0.01) discard;
          gl_FragColor = vec4(col, alpha);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1,
    });
    const m = new THREE.Mesh(src.geometry, this.glassMat);
    m.position.copy(src.position); m.quaternion.copy(src.quaternion); m.scale.copy(src.scale);
    m.renderOrder = 5;
    src.parent!.add(m);
    this.glass = m;
  }

  set(rain: boolean) { this.target = rain ? 1 : 0; }

  /** Rasterise the blade sweep between the previous and current angle into the wipe-time texture. */
  private wipe(a0: number, a1: number, time: number) {
    if (Math.abs(a1 - a0) < 1e-4) return;
    const lo = Math.min(a0, a1) - 0.02, hi = Math.max(a0, a1) + 0.02;
    for (let j = 0; j < WT_H; j++) for (let i = 0; i < WT_W; i++) {
      const x = -0.9 + (i + 0.5) / WT_W * 1.8, z = 0.05 + (j + 0.5) / WT_H * 1.65;
      const dx = x - WIPER_PIVOT.x, dz = z - WIPER_PIVOT.y, r = Math.hypot(dx, dz);
      if (r < WIPER_R[0] || r > WIPER_R[1]) continue;
      const ang = Math.atan2(-dz, -dx); // 0 = blade at rest (pointing -x), grows toward -z (up the glass)
      if (ang >= lo && ang <= hi) this.wipeData[j * WT_W + i] = time;
    }
    this.wipeTex.needsUpdate = true;
  }

  update(dt: number, head: THREE.Vector3, night: boolean, surfaceWet: (p: THREE.Vector3) => boolean) {
    this.intensity += (this.target - this.intensity) * Math.min(1, dt * 0.25);
    GLOBAL.uWet.value = THREE.MathUtils.clamp(GLOBAL.uWet.value + (this.target - GLOBAL.uWet.value) * dt * 0.05, 0, 1);
    GLOBAL.uRainRate.value = this.intensity;
    this.car.wetness = GLOBAL.uWet.value;
    this.rain.visible = this.intensity > 0.02;
    this.rainMat.uniforms.uAmt.value = this.intensity;
    this.rainMat.uniforms.uCenter.value.copy(head);
    this.car.root.updateMatrixWorld();
    this.rainMat.uniforms.uCarInv.value.copy(this.car.root.matrixWorld).invert();
    const t = GLOBAL.uTime.value;
    if (this.glassMat) {
      this.glassMat.uniforms.uAmt.value = this.intensity;
      this.glassMat.uniforms.uSpeed.value = Math.max(0, this.car.kmh) / 3.6;
      this.glassMat.uniforms.uNight.value = night ? 1 : 0;
      this.glassMat.uniforms.uCrack.value = this.car.damage.windshield;
      this.glassMat.uniforms.uCrackP.value.set(this.car.damage.crackPoint.x, this.car.damage.crackPoint.z);
      const a = this.car.wiperAngle;
      this.wipe(this.lastWiper, a, t);
      this.lastWiper = a;
    }
    // spray behind wheels
    const pos = this.spray.geometry.getAttribute('position') as THREE.BufferAttribute;
    const kmh = Math.abs(this.car.kmh);
    if (GLOBAL.uWet.value > 0.3 && kmh > 25) {
      for (const [x, z] of [[0.98, -1.5], [-0.98, -1.5], [0.98, 1.2], [-0.98, 1.2]]) {
        if (Math.random() > dt * 60 * GLOBAL.uWet.value) continue;
        const p = this.car.root.localToWorld(new THREE.Vector3(x, 0.15, z));
        const back = new THREE.Vector3(0, 0, -1).applyQuaternion(this.car.quaternion).multiplyScalar(kmh / 3.6 * 0.25);
        this.sprayP.push({ p, v: back.add(new THREE.Vector3((Math.random() - 0.5) * 1.5, 1 + Math.random() * 1.5, (Math.random() - 0.5) * 1.5)), life: 0.7 });
      }
    }
    this.sprayP = this.sprayP.filter((s) => (s.life -= dt) > 0).slice(-400);
    for (let i = 0; i < 400; i++) { const s = this.sprayP[i]; if (s) { s.v.y -= 6 * dt; s.p.addScaledVector(s.v, dt); pos.setXYZ(i, s.p.x, s.p.y, s.p.z); } else pos.setXYZ(i, 0, -50, 0); }
    pos.needsUpdate = true;
    // tyre marks (lateral slip on asphalt)
    const vc = this.car.vc;
    for (let i = 0; i < 4; i++) {
      const cp = vc.wheelContactPoint(i);
      const slipping = this.car.slip > 0.7 && vc.wheelIsInContact(i) && cp && !surfaceWet(new THREE.Vector3(cp.x, 0, cp.z));
      if (!slipping || !cp) { this.lastSkid[i] = null; continue; }
      const p = new THREE.Vector3(cp.x, cp.y + 0.012, cp.z);
      const last = this.lastSkid[i];
      if (last && last.distanceTo(p) > 0.25) { this.addSkid(last, p); this.lastSkid[i] = p; }
      else if (!last) this.lastSkid[i] = p;
    }
    void surfaceWet;
  }
  private addSkid(a: THREE.Vector3, b: THREE.Vector3) {
    const d = b.clone().sub(a).normalize(), r = new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(0.11);
    const k = this.skidN++ % Weather.SKID_MAX, P = this.skid.geometry.getAttribute('position') as THREE.BufferAttribute;
    const v = [a.clone().sub(r), a.clone().add(r), b.clone().add(r), a.clone().sub(r), b.clone().add(r), b.clone().sub(r)];
    v.forEach((p, i) => P.setXYZ(k * 6 + i, p.x, p.y, p.z));
    P.needsUpdate = true;
  }
}
