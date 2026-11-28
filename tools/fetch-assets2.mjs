// Second batch: parked covered car + lighter trees (Poly Haven CC0), extra ground
// textures (CC0), urban HDRI (CC0), and two rigged Mixamo-sourced humans that ship
// with the three.js examples (Soldier, Michelle). See CREDITS.md for the license note.
import fs from 'node:fs';
import path from 'node:path';
const RAW = 'raw-assets';
const credits = JSON.parse(fs.readFileSync(path.join(RAW, 'credits.json'), 'utf8'));
const have = new Set(credits.map((c) => c.asset));
async function get(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url, { headers: { 'User-Agent': 'nativ-asset-fetch' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}
const json = async (u) => (await fetch(u, { headers: { 'User-Agent': 'nativ-asset-fetch' } })).json();
const add = (c) => { if (!have.has(c.asset)) { credits.push(c); have.add(c.asset); } };
for (const id of ['covered_car', 'island_tree_01', 'shrub_01']) {
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  const g = f.gltf['1k'].gltf, dir = path.join(RAW, 'ph', id);
  await get(g.url, path.join(dir, path.basename(g.url)));
  for (const [rel, info] of Object.entries(g.include || {})) await get(info.url, path.join(dir, rel));
  add({ asset: id, kind: 'model', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
  console.log('model', id);
}
for (const id of ['gravel_concrete_03', 'coast_sand_01', 'red_brick_03', 'aerial_grass_rock', 'bark_brown_02', 'metal_plate', 'leather_red_03']) {
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  const dir = path.join(RAW, 'tex', id);
  const pick = (k) => f[k]?.['1k']?.jpg?.url || f[k]?.['1k']?.png?.url;
  let n = 0;
  for (const [k, name] of [['Diffuse', 'diff'], ['nor_gl', 'nor'], ['Rough', 'rough'], ['AO', 'ao']]) { const u = pick(k); if (u) { await get(u, path.join(dir, `${name}.jpg`)); n++; } }
  if (n) add({ asset: id, kind: 'texture', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
  console.log('texture', id, n);
}
{
  const id = 'potsdamer_platz';
  const f = await json(`https://api.polyhaven.com/files/${id}`);
  await get(f.hdri['1k'].hdr.url, path.join(RAW, 'hdri', `${id}_1k.hdr`));
  add({ asset: id, kind: 'hdri', source: `https://polyhaven.com/a/${id}`, license: 'CC0 1.0', author: 'Poly Haven' });
}
for (const n of ['Soldier', 'Michelle']) {
  await get(`https://raw.githubusercontent.com/mrdoob/three.js/r170/examples/models/gltf/${n}.glb`, path.join(RAW, 'people', `${n}.glb`));
  add({ asset: n, kind: 'rigged human (pedestrian)', source: `https://github.com/mrdoob/three.js/tree/r170/examples/models/gltf/${n}.glb`, license: 'Mixamo (Adobe) character, redistributed in the three.js examples; Mixamo content is royalty-free for use inside games. Replace with your own Mixamo export before a commercial release.', author: 'Adobe Mixamo / three.js examples' });
  console.log('person', n);
}
fs.writeFileSync(path.join(RAW, 'credits.json'), JSON.stringify(credits, null, 2));
