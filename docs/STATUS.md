# NATIV 3.0 — REALISM EDITION / MADE BY ALUFI — status (2026-11-28)

WebXR rebuild of "נתיב — ישראל על ההגה". Stack: three.js 0.170 + Rapier 0.14 (vehicle controller) + TypeScript + Vite, static site, no APK.

**Published: https://orielalufi.github.io/nativ-vr/** (GitHub Pages, repo https://github.com/orielalufi/nativ-vr; every push to main runs the 24 tests, builds and redeploys). Verified 2026-11-28 in Chromium: 62 resources, 0 failed, 0 console errors, menu → drive, engine start with brake, D, car moves. The first deploy showed a car-paint shader compile error (shared material patched 8×) — fixed in the second deploy.

## How it was tested
| Test | Where | Result |
|---|---|---|
| `npm test` — 24 unit tests (vehicle state rules, powertrain, right-hand lanes, routing, roundabout direction, Israeli signal sequence, damage locality, steering math, RTL layout) | Node | 24/24 pass. The suite caught and fixed 2 dead-end lanes. |
| `tsc --noEmit`, `vite build` | Node | clean |
| Production build served by `vite preview`: load to menu, start drive | built-in browser (Chromium) | 0 failed requests, 0 JS errors; menu reached ~1.6 s from cache |
| Scripted drive: brake+start, D, release parking brake, accelerate, steer, brake | browser | engine starts only with brake; creep ≈ 1.8 km/h; steering right turns right; stops to 0; red-light violation recorded |
| WebXR entry with **Meta IWER emulating Quest 3** (`?emulate=quest3`, dev only) | browser | immersive-vr session starts; supportedFrameRates read (emulated 72/80/90/120) and 90 requested; controller ray hovers + trigger-clicks the 3D menu; grabbing the rim with the right controller and sweeping 86° turned the wheel +85.9° (1:1) |
| Screenshots | `docs/screenshots/` | menu showroom, cockpit day, cockpit night rain, exterior night rain, infotainment music, infotainment GPS |

**Not measured: frame rate on a Quest.** The browser pane used for testing runs in the background (throttled), so its FPS numbers are meaningless; no 72/90/120 FPS claim is made. Desktop-browser render cost at the start street (balanced profile): ~540 draw calls, ~2.2 M triangles incl. the shadow pass. That is above a comfortable Quest 2 budget; see NEXT_ACTIONS.

### Needs a real headset (cannot be verified here)
Frame rate and thermals; hand-model alignment on the controllers (poses are computed from the WebXR grip-space convention but not seen on device); hand-tracking feel; haptics; spatial audio in the headset; comfort (vignette, seat calibration); external Spotify/YouTube tab behaviour on Quest Browser and returning to VR.

## Spec coverage
| Area | State |
|---|---|
| WebXR immersive-vr, stereo, 6DoF, both controllers, optional hand tracking, seated, recenter, desktop mode | done (desktop + emulated VR tested) |
| Seat calibration | recenter + seat height/forward settings; wheel-distance setting not yet applied to the wheel |
| Quality car, PBR, clearcoat, Israeli yellow plate, hinged door, mirrors, wipers | done with Khronos **CarConcept** (CC-BY). **Gap:** it is a central-seat sports concept, not the sedan in the reference image; no licensed no-login sedan with a full interior was found (see DECISIONS) |
| Interactive 3D cockpit (start, hazards, lights, EPB, horn, stalks, gear lever P-R-N-D, window, door handle, seat belt, wheel media keys) with mechanical travel | done; touch/grab in VR untested on device |
| Real wheel: 1/2 hands, regrip, hand switching, speed-based self-centering, sensitivity; sim + comfort modes | done; one-hand grab verified in emulation |
| Rigged hands with poses (wheel, lever, button, point, pinch, fist) + hand tracking | done (generic-hand MIT); on-device check pending |
| Physics: 4-wheel ray-cast vehicle, suspension, grip per surface + wetness, torque curve, 6-speed auto, creep, engine braking, reverse, handbrake, ABS-like modulation, fixed 120 Hz + interpolation | done; ESP not modelled separately |
| Local damage: dents, scratches along contact path, lights per side, mirror fold/detach, windshield cracks, smoke, engine/steering warnings, garage repair | done |
| Recovery menu (Hebrew) with safe road point + fade | done |
| Pedestrians: rigged, walk/wait/look/cross on signals, horn & danger reactions, non-graphic hit reaction logged as serious | done (2 licensed Mixamo characters) |
| Traffic AI: lanes, signals, yielding, roundabout, distance keeping, overtaking/lane change, indicators, brake lights, taxis, buses, no pop-in | done; trucks not included |
| City נאות החוף: avenue, neighbourhoods, mall, parking, gas station, bus stops, roundabout, signals, industry, beach, sea, hills trail, highway | done; alleys not built |
| Materials & lighting: PBR + anti-tiling, day/sunset/night HDRI, working street lights (nearest-lamp pool), car lights | done |
| Weather: rain, windshield drops cleared by the wiper sweep, 3 wiper speeds, wet road + puddles + ripples, spray, grip change, no rain in the cabin | done |
| 3 live adjustable mirrors + reverse camera with steering-following guides | done |
| Hebrew infotainment: home, music, GPS, car, mirrors, settings, day/night, reverse camera | done |
| Music: native player (stations, playlists, now playing, volume, mute, next/prev), open Spotify / YouTube Music / YouTube externally with pause + state restore; YouTube embed intentionally not enabled | done |
| Audio: engine synth, tyres, wind, rain, horn, chimes, spatial one-shots, window open/closed street filter | done |
| Modes: quick start, free drive, 5 lessons, simulated test, parking challenge, advanced (hills, night rain), emergency, garage | done (emergency scenario is basic) |
| Spatial Hebrew UI, 3D showroom menu, cinematic splash with real load stages | done |
| Comfort: no forced motion, optional vignette, pause, safe stop on tracking loss, trigger-release gate, haptics | done |
| Performance: profiles חלק/מאוזן/אולטרה, refresh-rate negotiation, instancing + chunk culling, merged statics, LOD proxies, foveation | done; still too heavy for Quest 2 (see above). KTX2 not used (WebP) |
