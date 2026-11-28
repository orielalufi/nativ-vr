import { NodeIO } from '@gltf-transform/core';
const io = new NodeIO();
const d = await io.read(process.argv[2]);
for (const n of d.getRoot().listNodes()) { const r=n.getRotation(), t=n.getTranslation(); console.log(n.getName().padEnd(36), 't', t.map(v=>v.toFixed(3)).join(','), 'r', r.map(v=>v.toFixed(2)).join(','), 'p', n.listParents().find(p=>p.propertyType==='Node')?.getName()); }
