# Decisions (reversible unless noted)

1. **three.js + Rapier, not IWSDK.** One consistent stack; Rapier's DynamicRayCastVehicleController gives suspension, per-wheel friction and ground-object queries. Physics at fixed 1/120 s, visuals interpolated.
2. **Car asset = Khronos CarConcept (CC-BY 4.0).** Best realistic car with a full modelled interior available without an account. It is a central-seat sports concept, so the cockpit differs from the sedan reference image. A licensed sedan (e.g. a CC-BY Sketchfab model) needs the owner's Sketchfab login; the binder looks up parts by node name, so swapping models means adding a name map in `src/vehicle/vehicle.ts`.
3. **Eye point (0, 0.90, 0.52) in car space**, found from renders; the side mirrors of this car sit beside the driver, so they are checked by turning the head.
4. **Interior mirror added** (the concept car has none).
5. **Traffic/parked cars use a merged proxy** of the LOD car (interior, rims and engine bay dropped, colours baked) drawn with 6 instanced draw calls for all cars. Buses are modelled in code (no licensed bus without an account).
6. **Trees and palms are procedural** (Poly Haven trees are 0.3–4 M triangles each — unusable on Quest even after simplification).
7. **YouTube embed not enabled.** An iframe cannot be composited inside an immersive WebXR session on Quest, so it would be neither visible nor stable. Only "פתח YouTube" (external) is offered. No Spotify/YouTube API integration is claimed — they are plain links.
8. **External services:** the tab is opened inside the input event (user activation), music state is saved, the XR session ends cleanly; on return the page offers "חזרה לנתיב" and restores playback.
9. **Hand tracking** drives UI, buttons and grabbing; pedals need controllers (no reliable pinch-as-pedal mapping). Tracking loss cuts throttle and applies gentle braking.
10. **Roundabouts circulate counter-clockwise; signals use the Israeli sequence** (red+amber before green, flashing green before amber). Covered by unit tests.
11. **Textures are WebP**, not KTX2: `toktx`/`basisu` are not installed here. Swap in KTX2 via `gltf-transform etc1s/uastc` when available.
12. **Rapier compat build** inlines its WASM in the JS bundle — no `.wasm` MIME configuration needed on any static host.
13. **Testing in a background browser pane:** animation frames are throttled there, so tests step the loop deterministically through `window.__nativ.tick(n, dt)`; WebXR is exercised with Meta IWER (`?emulate=quest3`, dev builds only).
