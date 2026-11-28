// Asset loading with REAL progress: every request reports bytes/count to the
// stage tracker shown on the splash. Nothing waits on a timer.
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';

export const BASE = import.meta.env.BASE_URL;
export const url = (p: string) => BASE + p;

export class Progress {
  stages: { key: string; total: number; done: number }[] = [];
  listeners: ((p: Progress) => void)[] = [];
  current = 0;
  stage(key: string) { this.stages.push({ key, total: 0, done: 0 }); this.current = this.stages.length - 1; this.emit(); return this.current; }
  add(n = 1) { this.stages[this.current].total += n; this.emit(); }
  tick(stage: number) { this.stages[stage].done++; this.emit(); }
  fraction(i: number) { const s = this.stages[i]; return s.total ? s.done / s.total : 0; }
  emit() { for (const l of this.listeners) l(this); }
}

const manager = new THREE.LoadingManager();
const gltf = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
const tex = new THREE.TextureLoader(manager);
const rgbe = new RGBELoader(manager);
const cache = new Map<string, Promise<unknown>>();
export const errors: string[] = [];

function track<T>(p: Progress | null, key: string, make: () => Promise<T>): Promise<T> {
  if (cache.has(key)) return cache.get(key) as Promise<T>;
  let stage = -1;
  if (p) { stage = p.current; p.add(); }
  const pr = make().then((v) => { if (p) p.tick(stage); return v; }, (e) => { errors.push(`${key}: ${e?.message ?? e}`); if (p) p.tick(stage); throw e; });
  cache.set(key, pr);
  return pr;
}

export function loadGLTF(path: string, p: Progress | null = null): Promise<GLTF> {
  return track(p, path, () => gltf.loadAsync(url(path)));
}
export function loadTex(path: string, p: Progress | null, srgb = false, repeat = true): Promise<THREE.Texture> {
  return track(p, path, async () => {
    const t = await tex.loadAsync(url(path));
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  });
}
export function loadHDR(path: string, p: Progress | null): Promise<THREE.DataTexture> {
  return track(p, path, async () => { const t = await rgbe.loadAsync(url(path)); t.mapping = THREE.EquirectangularReflectionMapping; return t; });
}
export function loadJSON<T>(path: string, p: Progress | null): Promise<T> {
  return track(p, path, async () => { const r = await fetch(url(path)); if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<T>; });
}
export function loadAudio(ctx: AudioContext, path: string, p: Progress | null): Promise<AudioBuffer> {
  return track(p, path, async () => { const r = await fetch(url(path)); if (!r.ok) throw new Error(String(r.status)); return ctx.decodeAudioData(await r.arrayBuffer()); });
}
/** Wait for the Heebo font before any canvas text is drawn (Hebrew panels). */
export async function fontsReady() {
  try { await document.fonts.load('700 40px Heebo'); await document.fonts.load('400 40px Heebo'); } catch { /* fallback font */ }
}
