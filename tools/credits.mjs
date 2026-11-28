// Writes CREDITS.md from raw-assets/credits.json, listing only assets that ship in public/.
import fs from 'node:fs';
const all = JSON.parse(fs.readFileSync('raw-assets/credits.json', 'utf8'));
const shipped = new Set([...fs.readdirSync('public/assets/models'), ...fs.readdirSync('public/assets/tex'), ...fs.readdirSync('public/assets/hdri')].map((f) => f.replace(/\.(glb|hdr|webp)$/, '').replace(/_(diff|nor|rough|ao)$/, '').replace(/_1k$/, '')));
const alias = { CarConcept: 'car_concept', Soldier: 'person_soldier', Michelle: 'person_michelle', 'generic-hand-left': 'hand_left', 'generic-hand-right': 'hand_right' };
const used = all.filter((c) => shipped.has(c.asset) || shipped.has(alias[c.asset] ?? '') || /hand/i.test(c.asset));
const rows = used.map((c) => `| ${c.asset} | ${c.kind} | ${c.author} | ${c.license} | ${c.source} |`).join('\n');
fs.writeFileSync('CREDITS.md', `# NATIV 3.0 — REALISM EDITION / MADE BY ALUFI — Credits & licences

All third-party assets below were downloaded from their public, no-login sources by \`tools/fetch-assets.mjs\` / \`tools/fetch-assets2.mjs\` and optimised by \`tools/build-assets.sh\`. Nothing paid or login-gated is included.

| Asset | Type | Author | Licence | Source |
|---|---|---|---|---|
${rows}

## Made in code for this project (no third-party art)
City layout, roads, markings, curbs, buildings & facade atlases, Hebrew signs and shopfronts, traffic lights (Israeli sequence), bus shelters, fuel station, trees/palms (procedural), solar water heaters, city bus, cockpit controls (buttons, stalks, gear selector, belt), instrument cluster, infotainment UI, rain/windshield/wiper shaders, splash, showroom, menus. Splash sound and engine/tyre/wind sounds are synthesised at runtime.

## Fonts, audio, libraries
- Heebo font — SIL Open Font License 1.1 (\`public/fonts/HEEBO_OFL.txt\`).
- Radio stations and SFX (\`public/audio\`) — carried over from the Nativ Godot build in this workspace (\`../nativ\`); see that project's credits for their origin.
- three.js (MIT), @dimforge/rapier3d-compat (Apache-2.0), Vite (MIT), gltf-transform (MIT), sharp (Apache-2.0), @webxr-input-profiles/assets (MIT).
- iwer — Immersive Web Emulation Runtime by Meta (MIT) — development/testing only, not included in the production build.

## Notes
- The CarConcept model is CC-BY 4.0: attribution above is required wherever the game is published. Its logos/trademarks are excluded by the licence.
- The two pedestrian characters are Adobe Mixamo characters redistributed in the three.js examples. Mixamo content may be used inside games; for a commercial release, re-download them from your own Mixamo account.
`);
console.log('credits rows', used.length);
