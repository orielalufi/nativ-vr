import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
const r = doc.getRoot();
console.log('anims', r.listAnimations().map(a => a.getName()+':'+a.listChannels().length).join(' '));
console.log('skins', r.listSkins().map(s => s.listJoints().length + ' ' + s.listJoints().slice(0,6).map(j=>j.getName()).join(',')).join(' | '));
console.log('meshes', r.listMeshes().map(m=>m.getName()+':'+m.listPrimitives().reduce((a,p)=>a+(p.getIndices()?.getCount()||0)/3,0)).join(' '));
