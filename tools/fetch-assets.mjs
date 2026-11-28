// Downloads licensed source assets into raw-assets/ and writes CREDITS data.
// Sources: Poly Haven (CC0, models/textures/HDRIs), Khronos glTF-Sample-Assets
// CarConcept (CC-BY 4.0), WebXR Input Profiles hands (MIT, from npm).
// Usage: node tools/fetch-assets.mjs
import fs from 'node:fs';
import path from 'node:path';

const RAW = 'raw-assets';
const credits = [];

const MODELS = [
  'street_lamp_01', 'modular_urban_apartments_facade', 'rollershutter_window_01', 'water_manhole_cover',
  'fire_hydrant', 'utility_box_01', 'jacaranda_tree', 'planter_box_01', 'painted_wooden_bench',
  'concrete_road_barrier_02', 'shrub_03',
];
const TEXTURES = ['asphalt_02', 'checkered_pavement_tiles', 'concrete_floor_01', 'beige_wall_001', 'brushed_concrete'];
const HDRIS = ['kloofendal_48d_partly_cloudy_puresky', 'venice_sunset', 'moonless_golf'];

async function get(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url, { headers: { 'User-Agent': 'nativ-asset-fetch' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}
async function json(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'nativ-asset-fetch' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

for (const id of MODELS) {
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  const g = f.gltf['1k'].gltf;
  const dir = path.join(RAW, 'ph', id);
  await get(g.url, path.join(dir, path.basename(g.url)));
  for (const [rel, info] of Object.entries(g.include || {})) await get(info.url, path.join(dir, rel));
  credits.push({ asset: id, kind: 'model', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
  console.log('model', id);
}
for (const id of TEXTURES) {
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  const dir = path.join(RAW, 'tex', id);
  const pick = (k) => f[k]?.['1k']?.jpg?.url || f[k]?.['1k']?.png?.url;
  for (const [k, name] of [['Diffuse', 'diff'], ['nor_gl', 'nor'], ['Rough', 'rough'], ['AO', 'ao']]) {
    const u = pick(k);
    if (u) await get(u, path.join(dir, `${name}.jpg`));
  }
  credits.push({ asset: id, kind: 'texture', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
  console.log('texture', id);
}
for (const id of HDRIS) {
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  await get(f.hdri['1k'].hdr.url, path.join(RAW, 'hdri', `${id}_1k.hdr`));
  credits.push({ asset: id, kind: 'hdri', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
  console.log('hdri', id);
}
await get('https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/glTF-Binary/CarConcept.glb', path.join(RAW, 'car', 'CarConcept.glb'));
credits.push({ asset: 'CarConcept', kind: 'vehicle model (exterior + interior)', source: 'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept', license: 'CC-BY 4.0 (logos/trademarks excluded)', author: 'Khronos Group / Eric Chadwick (optimization), from a CC0 model by "Unity Fan" on Sketchfab' });
for (const side of ['left', 'right']) {
  fs.mkdirSync(path.join(RAW, 'hands'), { recursive: true });
  fs.copyFileSync(`node_modules/@webxr-input-profiles/assets/dist/profiles/generic-hand/${side}.glb`, path.join(RAW, 'hands', `${side}.glb`));
}
credits.push({ asset: 'generic-hand left/right', kind: 'rigged hand models', source: 'https://github.com/immersive-web/webxr-input-profiles', license: 'MIT', author: 'Amazon / W3C Immersive Web' });
fs.writeFileSync(path.join(RAW, 'credits.json'), JSON.stringify(credits, null, 2));
console.log('done', credits.length);
