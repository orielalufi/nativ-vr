import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const out=[];
for (const n of doc.getRoot().listNodes()) { const w=n.getWorldMatrix(); out.push(n.getName()+' '+[w[12],w[13],w[14]].map(v=>v.toFixed(2)).join(',')+(n.getMesh()?' M':'')+' p='+(n.listParents().find(p=>p.propertyType==='Node')?.getName()||'-')); }
console.log(out.join('\n'));
