// Time of day: HDRI sky + image-based lighting (Poly Haven CC0), a sun with a
// shadow frustum that follows the player, and at night a fixed-size pool of
// real spot lights re-assigned to the street lamps nearest the car (constant
// light count = no shader recompiles). Far lamps show emissive heads + light
// pools on the ground.
import * as THREE from 'three';
import { loadHDR, Progress } from '../core/assets';

export type TimeOfDay = 'day' | 'sunset' | 'night';
const HDRI: Record<TimeOfDay, string> = {
  day: 'assets/hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr',
  sunset: 'assets/hdri/venice_sunset_1k.hdr',
  night: 'assets/hdri/moonless_golf_1k.hdr',
};

export class Lighting {
  sun = new THREE.DirectionalLight(0xffffff, 3);
  hemi = new THREE.HemisphereLight(0xbfd8ff, 0x3b3226, 0.3);
  pool: THREE.SpotLight[] = [];
  envs = new Map<TimeOfDay, THREE.Texture>();
  backgrounds = new Map<TimeOfDay, THREE.Texture>();
  tod: TimeOfDay = 'day';
  lampGlow!: THREE.InstancedMesh;
  lampHeadMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffd9a0, emissiveIntensity: 0 });
  poolMat = new THREE.MeshBasicMaterial({ color: 0xffc98a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
  private lamps: THREE.Vector3[] = [];
  private assignT = 0;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer, poolSize: number) {
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    const c = this.sun.shadow.camera;
    c.left = -45; c.right = 45; c.top = 45; c.bottom = -45; c.near = 1; c.far = 220;
    scene.add(this.sun, this.sun.target, this.hemi);
    for (let i = 0; i < poolSize; i++) {
      const s = new THREE.SpotLight(0xffd29a, 0, 28, 1.05, 0.6, 1.4);
      s.castShadow = false;
      scene.add(s, s.target);
      this.pool.push(s);
    }
  }

  async load(p: Progress) {
    const pm = new THREE.PMREMGenerator(this.renderer);
    for (const k of Object.keys(HDRI) as TimeOfDay[]) {
      const hdr = await loadHDR(HDRI[k], p);
      this.backgrounds.set(k, hdr);
      this.envs.set(k, pm.fromEquirectangular(hdr).texture);
    }
    pm.dispose();
  }

  setLamps(heads: THREE.Vector3[]) {
    this.lamps = heads;
    const geo = new THREE.SphereGeometry(0.22, 10, 8);
    this.lampGlow = new THREE.InstancedMesh(geo, this.lampHeadMat, heads.length);
    const pg = new THREE.CircleGeometry(5.5, 24); pg.rotateX(-Math.PI / 2);
    const pools = new THREE.InstancedMesh(pg, this.poolMat, heads.length);
    heads.forEach((h, i) => {
      this.lampGlow.setMatrixAt(i, new THREE.Matrix4().makeTranslation(h.x, h.y, h.z));
      pools.setMatrixAt(i, new THREE.Matrix4().makeTranslation(h.x, 0.17, h.z));
    });
    pools.renderOrder = 2;
    this.scene.add(this.lampGlow, pools);
  }

  set(tod: TimeOfDay, nightMats: { m: THREE.MeshStandardMaterial; day: number; night: number }[], rain: boolean) {
    this.tod = tod;
    this.scene.background = this.backgrounds.get(tod) ?? null;
    this.scene.environment = this.envs.get(tod) ?? null;
    const night = tod === 'night';
    this.scene.backgroundIntensity = night ? 0.35 : rain ? 0.55 : 1;
    this.scene.environmentIntensity = night ? 0.22 : tod === 'sunset' ? 0.7 : rain ? 0.6 : 1;
    this.sun.intensity = night ? 0.06 : tod === "sunset" ? 1.6 : rain ? 0.9 : 2.8;
    this.sun.castShadow = !night; // moonlight shadows are invisible; skip the whole shadow pass at night
    this.sun.color.set(night ? 0x8fa6d6 : tod === 'sunset' ? 0xffb37a : 0xfff4e6);
    this.hemi.intensity = night ? 0.06 : rain ? 0.35 : 0.25;
    this.lampHeadMat.emissiveIntensity = night ? 6 : tod === 'sunset' ? 2 : 0;
    this.poolMat.opacity = night ? 0.16 : 0;
    for (const n of nightMats) n.m.emissiveIntensity = night ? n.night : tod === 'sunset' ? (n.day + n.night) * 0.4 : n.day;
    this.renderer.toneMappingExposure = night ? 1.25 : tod === 'sunset' ? 1.0 : 0.95;
  }

  /** Called every frame with the car position. */
  update(dt: number, focus: THREE.Vector3) {
    const dir = this.tod === 'sunset' ? new THREE.Vector3(-0.7, 0.25, -0.65) : new THREE.Vector3(-0.45, 0.8, -0.35);
    this.sun.position.copy(focus).addScaledVector(dir.normalize(), 120);
    this.sun.target.position.copy(focus);
    // keep the shadow map texel grid stable while moving (no shimmering)
    const texel = 90 / this.sun.shadow.mapSize.x;
    this.sun.target.position.x = Math.round(this.sun.target.position.x / texel) * texel;
    this.sun.target.position.z = Math.round(this.sun.target.position.z / texel) * texel;
    if (this.tod === 'day') { for (const s of this.pool) s.intensity = 0; return; }
    this.assignT -= dt;
    if (this.assignT > 0) return;
    this.assignT = 0.3;
    const near = this.lamps.map((p, i) => [p.distanceToSquared(focus), i]).sort((a, b) => a[0] - b[0]);
    this.pool.forEach((s, k) => {
      const e = near[k];
      if (!e) { s.intensity = 0; return; }
      const h = this.lamps[e[1]];
      s.position.copy(h);
      s.target.position.set(h.x, 0, h.z);
      s.intensity = this.tod === 'night' ? 60 : 15;
    });
  }
}
