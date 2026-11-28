// Live mirrors. Each mirror is a planar reflector: the driver's head is
// reflected across the (user-adjustable) mirror plane and an off-axis frustum
// is fitted to the glass rectangle (generalised perspective projection), so
// the image changes correctly as the head moves. Rendered into small render
// targets with XR temporarily disabled; the quality profile sets the
// resolution and how many mirrors refresh per frame. Plus the reverse camera.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export interface MirrorDef { id: 'mirrorL' | 'mirrorC' | 'mirrorR'; center: THREE.Vector3; normal: THREE.Vector3; up: THREE.Vector3; w: number; h: number; parent: THREE.Object3D }

class Mirror {
  rt: THREE.WebGLRenderTarget;
  cam = new THREE.PerspectiveCamera();
  quad: THREE.Mesh;
  adjust: [number, number] = [0, 0];
  constructor(public def: MirrorDef, res: number) {
    this.rt = new THREE.WebGLRenderTarget(res, Math.round(res * def.h / def.w), { samples: 0, type: THREE.HalfFloatType });
    this.rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: this.rt.texture }, aspect: { value: def.w / def.h } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform sampler2D map; uniform float aspect; varying vec2 vUv;
        void main(){ vec2 p = (vUv - 0.5) * vec2(aspect, 1.0); vec2 q = abs(p) - vec2(aspect * 0.5 - 0.18, 0.32);
          float d = length(max(q, 0.0)) - 0.18; if (d > 0.0) discard;
          vec3 c = texture2D(map, vec2(1.0 - vUv.x, vUv.y)).rgb * 0.92;
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(def.w, def.h), mat);
    def.parent.add(this.quad);
    this.place();
  }
  place() {
    const d = this.def;
    const n = d.normal.clone().applyAxisAngle(d.up, this.adjust[0]);
    const right = new THREE.Vector3().crossVectors(d.up, n).normalize();
    n.applyAxisAngle(right, this.adjust[1]);
    this.quad.position.copy(d.center).addScaledVector(n, 0.002);
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), n.clone().negate(), d.up);
    this.quad.quaternion.setFromRotationMatrix(m);
  }
  /** Off-axis reflected camera for eye position `eyeW` (world). */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, eyeW: THREE.Vector3) {
    this.quad.updateMatrixWorld();
    const mw = this.quad.matrixWorld;
    const c = new THREE.Vector3().setFromMatrixPosition(mw);
    const xa = new THREE.Vector3().setFromMatrixColumn(mw, 0).normalize();
    const ya = new THREE.Vector3().setFromMatrixColumn(mw, 1).normalize();
    const n = new THREE.Vector3().setFromMatrixColumn(mw, 2).normalize(); // faces the driver
    // reflect the eye through the mirror plane
    const dist = eyeW.clone().sub(c).dot(n);
    const pe = eyeW.clone().addScaledVector(n, -2 * dist);
    const hw = this.def.w / 2, hh = this.def.h / 2;
    // Kooima screen basis seen from the reflected eye (behind the glass): vn points to pe,
    // so vr = -xa keeps it right-handed; that flip is undone by sampling 1-u in the shader.
    const vr = xa.clone().negate(), vu = ya, vn = n.clone().negate();
    const pa = c.clone().addScaledVector(vr, -hw).addScaledVector(vu, -hh);
    const pb = c.clone().addScaledVector(vr, hw).addScaledVector(vu, -hh);
    const pc = c.clone().addScaledVector(vr, -hw).addScaledVector(vu, hh);
    const va = pa.clone().sub(pe), vb = pb.clone().sub(pe), vc = pc.clone().sub(pe);
    const d = -va.dot(vn);
    if (d <= 0.001) return;
    const near = Math.max(0.05, d), far = 160;
    const l = (vr.dot(va) * near) / d, r = (vr.dot(vb) * near) / d, b = (vu.dot(va) * near) / d, t = (vu.dot(vc) * near) / d;
    this.cam.projectionMatrix.makePerspective(l, r, t, b, near, far);
    this.cam.projectionMatrixInverse.copy(this.cam.projectionMatrix).invert();
    this.cam.matrixWorld.makeBasis(vr, vu, vn).setPosition(pe);
    this.cam.matrixWorldInverse.copy(this.cam.matrixWorld).invert();
    this.cam.matrixAutoUpdate = false;
    this.cam.matrixWorldAutoUpdate = false;
    this.quad.visible = false;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, this.cam);
    this.quad.visible = true;
  }
}

export class Mirrors {
  list: Mirror[] = [];
  reverseRT: THREE.WebGLRenderTarget;
  reverseCam = new THREE.PerspectiveCamera(118, 1.69, 0.05, 80);
  private frame = 0;
  every = 2;
  constructor(defs: MirrorDef[], res: number, carModel: THREE.Object3D) {
    for (const d of defs) this.list.push(new Mirror(d, res));
    this.reverseRT = new THREE.WebGLRenderTarget(384, 228, { type: THREE.HalfFloatType });
    this.reverseCam.position.set(0, 0.92, -1.92);
    this.reverseCam.rotation.set(-0.35, 0, 0, 'YXZ'); // camera -Z = car rear
    carModel.add(this.reverseCam);
  }
  setAdjust(id: string, v: [number, number]) { const m = this.list.find((m) => m.def.id === id); if (m) { m.adjust = v; m.place(); } }
  setResolution(res: number) { for (const m of this.list) m.rt.setSize(res, Math.round(res * m.def.h / m.def.w)); }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, eyeW: THREE.Vector3, reverse: boolean) {
    const xr = renderer.xr.enabled, shadow = renderer.shadowMap.autoUpdate, prevRT = renderer.getRenderTarget();
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    this.frame++;
    this.list.forEach((m, i) => { if ((this.frame + i) % this.every === 0) m.render(renderer, scene, eyeW); });
    if (reverse && this.frame % 2 === 0) { renderer.setRenderTarget(this.reverseRT); renderer.clear(); renderer.render(scene, this.reverseCam); }
    renderer.xr.enabled = xr;
    renderer.shadowMap.autoUpdate = shadow;
    renderer.setRenderTarget(prevRT);
  }
}

/** Interior rear-view mirror housing at the top of the windscreen (the car has none). */
export function interiorMirror(parent: THREE.Object3D, pos: THREE.Vector3) {
  const g = new THREE.Group();
  const housing = new THREE.Mesh(new RoundedBoxGeometry(0.25, 0.075, 0.03, 3, 0.012), new THREE.MeshStandardMaterial({ color: 0x151617, roughness: 0.4 }));
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.07, 10), new THREE.MeshStandardMaterial({ color: 0x151617, roughness: 0.4 }));
  stem.position.set(0, 0.05, 0.02);
  g.add(housing, stem);
  g.position.copy(pos);
  parent.add(g);
  return g;
}
