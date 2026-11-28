// Settings + save game in IndexedDB (falls back to memory if storage is blocked).
export type Quality = 'smooth' | 'balanced' | 'ultra';
export type SteerMode = 'sim' | 'comfort';
export interface Settings {
  quality: Quality; steerMode: SteerMode; steerSensitivity: number; vignette: boolean;
  seatHeight: number; seatForward: number; wheelDistance: number; volume: number; musicVolume: number;
  timeOfDay: 'day' | 'sunset' | 'night'; weather: 'clear' | 'rain'; mirrorL: [number, number]; mirrorR: [number, number]; mirrorC: [number, number];
  handsSkin: 'glove' | 'skin'; paint: number; haptics: boolean; targetHz: number;
}
export interface Save { lessonsDone: string[]; lastPos: [number, number, number, number] | null; bestTest: number; damage: Record<string, number>; odometerKm: number }

export const DEFAULT_SETTINGS: Settings = {
  quality: 'balanced', steerMode: 'sim', steerSensitivity: 1, vignette: false,
  seatHeight: 0, seatForward: 0, wheelDistance: 0, volume: 0.9, musicVolume: 0.6,
  timeOfDay: 'night', weather: 'rain', mirrorL: [0, 0], mirrorR: [0, 0], mirrorC: [0, 0],
  handsSkin: 'glove', paint: 0xf3f3f1, haptics: true, targetHz: 90,
};
export const DEFAULT_SAVE: Save = { lessonsDone: [], lastPos: null, bestTest: 0, damage: {}, odometerKm: 0 };

const DB = 'nativ3', STORE = 'kv';
let dbp: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (!dbp) dbp = new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
const mem = new Map<string, unknown>();
export async function kvGet<T>(k: string): Promise<T | undefined> {
  const d = await db();
  if (!d) return mem.get(k) as T | undefined;
  return new Promise((res) => {
    const q = d.transaction(STORE).objectStore(STORE).get(k);
    q.onsuccess = () => res(q.result as T);
    q.onerror = () => res(undefined);
  });
}
export async function kvSet(k: string, v: unknown): Promise<void> {
  const d = await db();
  if (!d) { mem.set(k, v); return; }
  return new Promise((res) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(v, k);
    tx.oncomplete = () => res();
    tx.onerror = () => res();
  });
}
export async function loadSettings(): Promise<Settings> { return { ...DEFAULT_SETTINGS, ...((await kvGet<Settings>('settings')) ?? {}) }; }
export async function loadSave(): Promise<Save> { return { ...DEFAULT_SAVE, ...((await kvGet<Save>('save')) ?? {}) }; }

export const QUALITY: Record<Quality, { scale: number; shadow: number; mirrorRes: number; mirrorEvery: number; lights: number; fov: number; drawDist: number; msaa: boolean }> = {
  smooth: { scale: 0.85, shadow: 1024, mirrorRes: 192, mirrorEvery: 3, lights: 4, fov: 1, drawDist: 220, msaa: false },
  balanced: { scale: 1.0, shadow: 1024, mirrorRes: 256, mirrorEvery: 2, lights: 6, fov: 1, drawDist: 320, msaa: true },
  ultra: { scale: 1.2, shadow: 2048, mirrorRes: 384, mirrorEvery: 1, lights: 10, fov: 0.5, drawDist: 450, msaa: true },
};
