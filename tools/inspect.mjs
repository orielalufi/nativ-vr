import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const root = doc.getRoot();
const want = /Wheel(Front|Rear)[LR]$|SteeringWheel01|SteeringBase|DoorL(Color1)?$|BodyDoorLColor1|PedalAccel$|PedalBrake$|SeatsColor1|Windshield$|License|Mirror$|Headlights|Taillights|BodyHood$/;
function walk(n, m, depth) {
  const t = n.getTranslation(), name = n.getName();
  const world = n.getWorldMatrix();
  if (want.test(name || '')) console.log(name, 'local', t.map(v=>v.toFixed(3)).join(','), 'world', [world[12],world[13],world[14]].map(v=>v.toFixed(3)).join(','), 'rot', n.getRotation().map(v=>v.toFixed(2)).join(','));
  for (const c of n.listChildren()) walk(c, m, depth+1);
}
for (const s of root.listScenes()) for (const n of s.listChildren()) walk(n, null, 0);
// bbox
import { getBounds } from '@gltf-transform/core';
console.log('bounds', JSON.stringify(getBounds(root.listScenes()[0])));
