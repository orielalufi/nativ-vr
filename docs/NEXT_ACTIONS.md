# Next actions (in order)

1. **Publish** (blocked on one login — `docs/DEPLOY.md`). Then open the URL on the Quest and run `docs/QUEST_CHECKLIST.md`.
2. **Performance to Quest budget** (target 72 Hz on Quest 2 / 90 Hz on Quest 3, measured with the in-game `__nativ.stats.xrFps` and OVR Metrics Tool):
   - merge the player car's static parts by material (157 draw calls today);
   - mirror cameras: render a reduced layer set (no small props/people) and drop to every 3rd frame on חלק;
   - cap building shadow casters to the sun frustum (split merged city meshes into 120 m chunks like the instanced props);
   - KTX2 textures once `toktx` is available.
3. Verify hand alignment on controllers on device; tune `wantWrist` in `src/xr/hands.ts` if needed.
4. Wheel-distance setting → move the steering column; ESP as a separate yaw-rate controller.
5. Content: trucks, alleys in the old town, richer emergency scenarios, lesson voice-over.
6. If a sedan model with interior becomes available under a usable licence, add a node-name map and switch.
