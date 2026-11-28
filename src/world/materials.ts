// PBR ground/wall materials (Poly Haven CC0 sets) with:
//  * anti-tiling: a second, rotated + rescaled sample blended by low-frequency
//    world-space noise, plus macro brightness variation;
//  * wetness: darker albedo, low roughness, puddles (noise mask) and animated
//    rain ripples in puddles, all driven by one global uniform.
import * as THREE from 'three';
import { loadTex, Progress } from '../core/assets';

export const GLOBAL = { uWet: { value: 0 }, uTime: { value: 0 }, uRainRate: { value: 0 } };

const NOISE = /* glsl */ `
float nHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vNoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(nHash(i),nHash(i+vec2(1,0)),u.x), mix(nHash(i+vec2(0,1)),nHash(i+vec2(1,1)),u.x), u.y); }
float fbm(vec2 p){ return vNoise(p)*0.55 + vNoise(p*2.1+3.1)*0.3 + vNoise(p*4.3+7.7)*0.15; }
`;

export interface PbrOpts { antiTile?: boolean; wettable?: boolean; puddles?: boolean; tint?: number; roughMul?: number; normalScale?: number; repeat?: number }

export function patchMaterial(m: THREE.MeshStandardMaterial, o: PbrOpts) {
  const at = o.antiTile ?? true, wet = o.wettable ?? false, pud = o.puddles ?? false;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWet = GLOBAL.uWet;
    sh.uniforms.uTime = GLOBAL.uTime;
    sh.uniforms.uRainRate = GLOBAL.uRainRate;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 nwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          nwp = instanceMatrix * nwp;
        #endif
        vWPos = (modelMatrix * nwp).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWPos;\nuniform float uWet; uniform float uTime; uniform float uRainRate;\n${NOISE}`)
      .replace('#include <map_fragment>', at ? `
        #ifdef USE_MAP
          vec2 uvA = vMapUv;
          float ca = 0.8660254, sa = 0.5;
          vec2 uvB = mat2(ca, -sa, sa, ca) * vMapUv * 0.73 + vec2(0.37, 0.11);
          float blendN = smoothstep(0.35, 0.65, fbm(vWPos.xz * 0.045));
          vec4 sampledDiffuseColor = mix(texture2D(map, uvA), texture2D(map, uvB), blendN);
          float macro = 0.86 + 0.28 * fbm(vWPos.xz * 0.012 + 11.0);
          sampledDiffuseColor.rgb *= macro;
          diffuseColor *= sampledDiffuseColor;
        #endif` : '#include <map_fragment>')
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float wetAmt = 0.0; float puddle = 0.0;
        ${wet ? `
          wetAmt = uWet;
          ${pud ? 'puddle = smoothstep(0.62, 0.70, fbm(vWPos.xz * 0.09 + 5.3)) * smoothstep(0.2, 0.9, uWet);' : ''}
          diffuseColor.rgb *= mix(1.0, 0.62, wetAmt) * mix(1.0, 0.8, puddle);
          roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.38, wetAmt);
          roughnessFactor = mix(roughnessFactor, 0.035, puddle);` : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        ${pud ? `
        if (puddle > 0.01 && uRainRate > 0.0) {
          // expanding ring ripples from rain hits on standing water
          vec2 cell = floor(vWPos.xz * 3.0); vec2 f = fract(vWPos.xz * 3.0) - 0.5;
          float ph = fract(uTime * 1.3 + nHash(cell) * 7.0);
          float r = length(f - (vec2(nHash(cell + 1.7), nHash(cell + 4.1)) - 0.5) * 0.4);
          float ring = sin((r - ph * 0.45) * 60.0) * smoothstep(0.45, 0.0, r) * (1.0 - ph);
          normal = normalize(normal + vec3(ring * 0.12 * puddle * uRainRate, 0.0, ring * 0.12 * puddle * uRainRate));
        }
        normal = normalize(mix(normal, vec3(normal.x * 0.2, normal.y, normal.z * 0.2), puddle));` : ''}`);
  };
  m.customProgramCacheKey = () => `nativ-${at}-${wet}-${pud}`;
}

const sets = new Map<string, Promise<THREE.MeshStandardMaterial>>();
/** Loads a PBR set from public/assets/tex/{id}_{diff,nor,rough,ao}.webp. repeat = metres per tile. */
export function pbr(id: string, p: Progress | null, o: PbrOpts = {}): Promise<THREE.MeshStandardMaterial> {
  const key = id + JSON.stringify(o);
  if (sets.has(key)) return sets.get(key)!;
  const pr = (async () => {
    const [d, n, r] = await Promise.all([
      loadTex(`assets/tex/${id}_diff.webp`, p, true), loadTex(`assets/tex/${id}_nor.webp`, p), loadTex(`assets/tex/${id}_rough.webp`, p),
    ]);
    const m = new THREE.MeshStandardMaterial({ map: d, normalMap: n, roughnessMap: r, roughness: o.roughMul ?? 1, metalness: 0 });
    m.normalScale.setScalar(o.normalScale ?? 1);
    if (o.tint !== undefined) m.color.set(o.tint);
    m.name = id;
    patchMaterial(m, o);
    return m;
  })();
  sets.set(key, pr);
  return pr;
}

/** Canvas texture helper (Hebrew, RTL). */
export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  g.direction = 'rtl';
  draw(g);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Road paint: retro-reflective white/yellow with slight wear (noise-driven alpha). */
export function paintMaterial(color: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, transparent: true });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWet = GLOBAL.uWet;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vWPos;\nuniform float uWet;\n${NOISE}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float wear = fbm(vWPos.xz * 1.7);
        diffuseColor.a *= smoothstep(0.18, 0.42, wear) * 0.95;
        diffuseColor.rgb *= 0.85 + 0.15 * fbm(vWPos.xz * 6.0);
        roughnessFactor = mix(roughnessFactor, 0.18, uWet);`);
  };
  m.customProgramCacheKey = () => 'nativ-paint';
  return m;
}
