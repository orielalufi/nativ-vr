import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const re = new RegExp(process.argv[3]);
for (const n of doc.getRoot().listNodes()) if (re.test(n.getName()) && n.getMesh()) {
  const b = getBounds(n); const f = (a) => a.map((v) => v.toFixed(2)).join(',');
  const mats = n.getMesh().listPrimitives().map(p => p.getMaterial()?.getName()).join('/');
  console.log(n.getName().padEnd(28), 'min', f(b.min), 'max', f(b.max), mats);
}
