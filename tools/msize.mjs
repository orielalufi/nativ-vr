import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import fs from 'node:fs';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
for (const f of fs.readdirSync('public/assets/models').filter((f) => f.endsWith('.glb'))) {
  const doc = await io.read('public/assets/models/' + f);
  const r = doc.getRoot(); const b = getBounds(r.listScenes()[0]);
  const tris = r.listMeshes().reduce((a, m) => a + m.listPrimitives().reduce((s, p) => s + (p.getIndices()?.getCount() ?? 0) / 3, 0), 0);
  console.log(f.padEnd(40), 'size', b.max.map((v, i) => (v - b.min[i]).toFixed(2)).join('x'), 'min', b.min.map(v=>v.toFixed(2)).join(','), 'tris', tris, 'mats', r.listMaterials().length, 'meshes', r.listMeshes().length);
}
