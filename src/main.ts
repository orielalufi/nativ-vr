// NATIV 3.0 — REALISM EDITION / MADE BY ALUFI — WebXR entry point.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';
import { clone as skClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Progress, loadGLTF, loadJSON, fontsReady, errors as loadErrors } from './core/assets';
import { loadSettings, loadSave, kvSet, QUALITY, type Settings, type Save } from './core/settings';
import { t } from './core/loc';
import { Vehicle } from './vehicle/vehicle';
import { Gear, Power } from './vehicle/vehicleState';
import { Cockpit } from './vehicle/cockpit';
import { City } from './world/city';
import { Lighting } from './world/lighting';
import { GLOBAL } from './world/materials';
import { Mirrors, interiorMirror, type MirrorDef } from './fx/mirrors';
import { Weather } from './fx/rain';
import { Traffic } from './traffic/traffic';
import { Pedestrians } from './traffic/pedestrians';
import { XRControls, type Side } from './xr/controls';
import { AudioEngine } from './audio/audio';
import { NativeAudioPlayer, PlaybackStateManager, ExternalMediaLauncher, type Station } from './media/media';
import { Infotainment, type Destination } from './ui/infotainment';
import { Panel, grid, Splash, splashSound, buildShowroom } from './ui/panels';
import { Rules, Game, LESSONS, type ModeId } from './core/game';
import type { Connector } from './world/roads';

const FIXED = 1 / 120;
type AppState = 'loading' | 'menu' | 'drive' | 'paused';
const stats = { fps: 0, frameMs: 0, xrFps: 0, supportedFrameRates: [] as number[], targetFrameRate: 0, drawCalls: 0, triangles: 0, physicsSteps: 0, state: 'loading', heightfield: '', errors: [] as string[], log: [] as string[] };
(window as unknown as { __nativ: unknown }).__nativ = { stats };
const log = (s: string) => { stats.log.push(`${(performance.now() / 1000).toFixed(2)} ${s}`); console.log('[nativ]', s); };
window.addEventListener('error', (e) => stats.errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => stats.errors.push(String((e as PromiseRejectionEvent).reason)));

const msgEl = document.getElementById('msg')!, hudEl = document.getElementById('hud')!, helpEl = document.getElementById('help')!;
function htmlMsg(s: string, ms = 2600) { msgEl.textContent = s; msgEl.style.display = 'block'; clearTimeout((htmlMsg as unknown as { t: number }).t); (htmlMsg as unknown as { t: number }).t = window.setTimeout(() => { msgEl.style.display = 'none'; }, ms); }

async function main() {
  // Development-only WebXR emulation (Meta IWER, MIT) for automated tests: ?emulate=quest3
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('emulate') === 'quest3') {
    const { XRDevice, metaQuest3 } = await import('iwer');
    const dev = new XRDevice(metaQuest3);
    dev.installRuntime({ forceInstall: true });
    dev.position.set(0, 1.2, 0);
    (window as unknown as { __nativ: Record<string, unknown> }).__nativ.xrDevice = dev;
    log('IWER Meta Quest 3 emulation installed');
  }
  // ---------- renderer ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  document.body.appendChild(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.03, 900);
  window.addEventListener('resize', () => { camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix(); renderer.setSize(window.innerWidth, window.innerHeight); });

  const settings: Settings = await loadSettings();
  const save: Save = await loadSave();
  const q = QUALITY[settings.quality];
  renderer.xr.setFramebufferScaleFactor(q.scale);

  // ---------- splash (real stages) ----------
  const splash = new Splash();
  const splashCam = new THREE.PerspectiveCamera(70, camera.aspect, 0.05, 50);
  splash.scene.add(splashCam);
  let appState: AppState = 'loading';
  const progress = new Progress();
  progress.listeners.push((p) => splash.progress(p));
  let splashDt = 0, lastT = performance.now();
  renderer.setAnimationLoop(() => {
    if (appState !== 'loading') return;
    const now = performance.now(); splashDt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
    splash.update(splashDt);
    splashCam.aspect = camera.aspect; splashCam.updateProjectionMatrix();
    renderer.render(splash.scene, renderer.xr.isPresenting ? camera : splashCam);
  });
  await fontsReady();
  { const img = new Image(); img.onload = () => splash.setLogo(img); img.src = import.meta.env.BASE_URL + 'brand/NATIV_ALUFI_LOGO_TRANSPARENT.svg'; }
  progress.stage('load_car');
  const audio = new AudioEngine();
  document.addEventListener('pointerdown', () => { audio.resume(); }, { once: false });
  try { splashSound(audio.ctx); } catch { /* audio needs a gesture on some browsers */ }

  // VR entry button (outside VR only) + desktop mode
  const vrBtn = VRButton.createButton(renderer, { optionalFeatures: ['hand-tracking', 'local-floor', 'layers'] });
  // the three.js button is kept off-screen; our Hebrew button forwards the user's click to it
  let xrSupported = false;
  try { xrSupported = !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-vr'))); } catch { xrSupported = false; }

  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED;
  const eventQueue = new RAPIER.EventQueue(true);

  const [carG, handL, handR, lod] = await Promise.all([
    loadGLTF('assets/models/car_concept.glb', progress), loadGLTF('assets/models/hand_left.glb', progress), loadGLTF('assets/models/hand_right.glb', progress), loadGLTF('assets/models/car_lod.glb', progress),
  ]);
  progress.stage('load_city');
  const scene = new THREE.Scene();
  const glb: Record<string, GLTF> = {};
  const props: [string, string][] = [['lamp', 'street_lamp_01'], ['hydrant', 'fire_hydrant'], ['bench', 'painted_wooden_bench'], ['ubox', 'utility_box_01'], ['manhole', 'water_manhole_cover'], ['facade', 'modular_urban_apartments_facade'], ['covered', 'covered_car']];
  await Promise.all(props.map(async ([k, f]) => { try { glb[k] = await loadGLTF(`assets/models/${f}.glb`, progress); } catch { log('missing ' + f); } }));
  glb.carlod = lod;
  const lighting = new Lighting(scene, renderer, q.lights);

  const lightP = lighting.load(progress);
  const city = new City();
  await city.build(RAPIER, world, glb, progress);
  stats.heightfield = city.heightfieldCheck;
  log('heightfield ' + city.heightfieldCheck);
  scene.add(city.group);
  await lightP;
  lighting.setLamps(city.lampHeads);

  // ---------- vehicle ----------
  const displayCar = skClone(carG.scene); // showroom copy, taken before the cockpit is attached
  const car = new Vehicle(RAPIER, world);
  scene.add(car.root);
  car.init(carG.scene, city.spawn.p, city.spawn.yaw);
  car.setPaint(settings.paint);
  car.state.energy = Math.max(0.3, car.state.energy);
  interiorMirror(car.model, new THREE.Vector3(0, 0.962, 0.88));
  const cabinLight = new THREE.PointLight(0xcfe8ff, 0.35, 1.8, 1.5); cabinLight.position.set(0, 1.0, 0.55); car.model.add(cabinLight);
  const dashGlow = new THREE.PointLight(0x7fd8ff, 0.25, 1.2, 1.5); dashGlow.position.set(0, 0.72, 1.1); car.model.add(dashGlow);
  progress.stage('load_traffic');
  const [soldier, michelle] = await Promise.all([loadGLTF('assets/models/person_soldier.glb', progress), loadGLTF('assets/models/person_michelle.glb', progress)]);
  const traffic = new Traffic(RAPIER, world, city.net, city);
  traffic.build(lod, settings.quality === 'smooth' ? 10 : settings.quality === 'balanced' ? 16 : 26, city.spawn.p, 2);
  scene.add(traffic.group);
  const peds = new Pedestrians(city);
  peds.build(soldier, michelle, settings.quality === 'smooth' ? 8 : settings.quality === 'balanced' ? 12 : 18);
  scene.add(peds.group);

  progress.stage('load_drive');
  progress.add(1);
  await audio.load(progress);
  const stationsP = loadJSON<{ stations: Station[] }>('audio/radio.json', progress);
  const pb = new PlaybackStateManager(); await pb.load();
  const player = new NativeAudioPlayer(audio, pb);
  player.setStations((await stationsP).stations);
  const cockpit = new Cockpit(car);
  const mirrorDefs: MirrorDef[] = [];
  car.model.updateMatrixWorld(true);
  for (const [id, name] of [['mirrorL', 'BodyDoorLMirror'], ['mirrorR', 'BodyDoorRMirror']] as const) {
    const m = car.model.getObjectByName(name) as THREE.Mesh | undefined;
    if (!m) continue;
    const box = new THREE.Box3().setFromObject(m);
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const local = car.model.worldToLocal(c.clone());
    const toEye = cockpit.eye.clone().sub(local); toEye.y = 0; toEye.normalize();
    const parent = m.parent!;
    mirrorDefs.push({ id, center: parent.worldToLocal(c.clone()).add(new THREE.Vector3(0, 0, -size.z * 0.1)), normal: toEye.clone().transformDirection(new THREE.Matrix4().copy(parent.matrixWorld).invert().premultiply(car.model.matrixWorld)), up: new THREE.Vector3(0, 1, 0), w: Math.max(size.x, 0.18) * 0.92, h: size.y * 0.85, parent });
    (m.material as THREE.MeshStandardMaterial).color?.set(0x111111);
  }
  mirrorDefs.push({ id: 'mirrorC', center: new THREE.Vector3(0, 0.962, 0.864), normal: new THREE.Vector3(0, -0.15, -1).normalize(), up: new THREE.Vector3(0, 1, 0), w: 0.22, h: 0.058, parent: car.model });
  const mirrors = new Mirrors(mirrorDefs, q.mirrorRes, car.model);
  mirrors.every = q.mirrorEvery;
  for (const m of mirrorDefs) mirrors.setAdjust(m.id, settings[m.id]);
  car.mirrorBroken = (side) => { for (const m of mirrors.list) if (m.def.id === (side === 'l' ? 'mirrorL' : 'mirrorR')) m.quad.visible = false; if (side === null) for (const m of mirrors.list) m.quad.visible = true; };
  const weather = new Weather(scene, car);
  const rules = new Rules(car, city);
  const game = new Game(car, city, rules, scene);
  const controls = new XRControls(renderer, camera, car, { left: handL, right: handR }, settings);
  controls.eye.copy(cockpit.eye);
  controls.recenter();

  // infotainment + media
  let paused = false;
  const launcher = new ExternalMediaLauncher({
    pauseGame: () => { paused = true; },
    endXR: async () => { const s = renderer.xr.getSession(); if (s) await s.end(); },
    showMessage: (k) => showMessage(t(k)),
    player,
  });
  const info = new Infotainment(car, city, player, launcher, settings, mirrors.reverseRT.texture);
  cockpit.screenMesh.material = info.material;
  const dests: Destination[] = [
    { name: 'חוף הים', p: new THREE.Vector3(0, 0, 180) }, { name: 'קניון החוף', p: new THREE.Vector3(45, 0, -5) },
    { name: 'תחנת דלק', p: new THREE.Vector3(240, 0, 0) }, { name: 'מגרש תרגול', p: new THREE.Vector3(-180, 0, -60) }, { name: 'כיכר ויצמן', p: new THREE.Vector3(-90, 0, 70) },
  ];
  info.destinations = dests;
  info.damageReport = () => car.damage.report();
  let navConns: Connector[] = [];
  const routeTo = (d: Destination | null) => {
    info.routeDest = d; info.route = []; info.nextInstr = '';
    if (!d) return;
    const a = city.net.nearest(car.position, true), b = city.net.nearest(d.p, true);
    if (!a || !b) return;
    const r = city.net.route(a.id, b.id);
    if (!r) { info.nextInstr = 'לא נמצא מסלול'; return; }
    for (let i = 0; i < r.lanes.length; i++) { info.route.push(...city.net.lanes[r.lanes[i]].pts); if (r.conns[i] !== undefined) info.route.push(...city.net.connectors[r.conns[i]].pts); }
    navConns = r.conns.map((c) => city.net.connectors[c]);
    audio.play('nav_chime', 0.5);
  };
  info.onNavigate = routeTo;
  info.onRecenter = () => controls.recenter();
  const applySettings = (s: Settings, first = false) => {
    lighting.set(s.timeOfDay, city.nightMats, s.weather === 'rain');
    weather.set(s.weather === 'rain');
    traffic.night = s.timeOfDay === 'night';
    const qq = QUALITY[s.quality];
    mirrors.every = qq.mirrorEvery; mirrors.setResolution(qq.mirrorRes);
    lighting.sun.shadow.mapSize.set(qq.shadow, qq.shadow); lighting.sun.shadow.map?.dispose(); lighting.sun.shadow.map = null;
    camera.far = qq.drawDist; camera.updateProjectionMatrix();
    for (const m of mirrorDefs) mirrors.setAdjust(m.id, s[m.id]);
    controls.setHandsMaterial(s.handsSkin);
    if (!first) { controls.recenter(); void kvSet('settings', s); }
    info.dirty = true;
  };
  info.onSettings = (s) => applySettings(s);
  cockpit.onMedia = (cmd) => { if (cmd === 'vol_up') player.volume(0.1); else if (cmd === 'vol_down') player.volume(-0.1); else if (cmd === 'next') player.next(1); else if (cmd === 'prev') player.next(-1); };
  applySettings(settings, true);

  // spatial UI: mission HUD + message strip in the car
  const hud = new Panel(0.4, 0.085, 1000);
  hud.mesh.position.set(0, 0.86, 1.32); car.model.add(hud.mesh);
  car.model.updateMatrixWorld(true); hud.mesh.lookAt(car.model.localToWorld(cockpit.eye.clone()));
  let hudLast = '';
  function showMessage(s: string) {
    cockpit.flash(s); info.flash(s);
    if (!renderer.xr.isPresenting) htmlMsg(s);
  }
  cockpit.message = (k) => showMessage(t(k));
  rules.onViolation = (v) => { showMessage((v.serious ? '⚠ ' : '') + v.text); if (v.serious) controls.haptic('left', 0.8, 120); };
  peds.onHit = () => { rules.add('ped_hit'); };
  car.onImpact = (force, p, other) => {
    if (force > 9000) { audio.play('crash', Math.min(1, force / 60000), p); controls.haptic('left', Math.min(1, force / 40000), 80); controls.haptic('right', Math.min(1, force / 40000), 80); }
    if (traffic.onHit(other) && force > 9000) rules.add('collision');
  };
  // state-change sounds
  car.state.onChange((field, value) => {
    const a: Record<string, string> = { gear: 'gear', belt: 'belt', doorDriverOpen: 'door', hazards: 'click', lights: 'click', wipers: 'wiper', parkingBrake: 'click', cruise: 'click' };
    if (field === 'power' && value === Power.RUNNING) audio.play('start_ice', 0.8);
    else if (field === 'horn') audio.setHorn(!!value);
    else if (a[field]) audio.play(a[field], 0.6);
    info.dirty = true;
  });

  // ---------- menus (3D showroom) ----------
  const showroom = buildShowroom();
  displayCar.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; if ((m.material as THREE.Material).name?.startsWith('Paint 1')) { m.material = (m.material as THREE.MeshStandardMaterial).clone(); (m.material as THREE.MeshStandardMaterial).color.set(settings.paint); } } });
  showroom.turntable.add(displayCar);
  showroom.scene.environment = lighting.envs.get('sunset') ?? null;
  showroom.scene.environmentIntensity = 0.6;
  const menuRig = new THREE.Group(); menuRig.position.set(-0.6, 1.2, 6.4); menuRig.rotation.y = -0.1; showroom.scene.add(menuRig);
  const menu = new Panel(1.3, 0.8);
  menu.mesh.position.set(0.72, 0.02, -1.55); menu.mesh.rotation.y = 0.32; menuRig.add(menu.mesh);
  const pause = new Panel(1.0, 0.72);
  let menuPage = 'main';
  const PAINTS: [string, number][] = [['לבן פנינה', 0xf3f3f1], ['שחור', 0x16181b], ['אפור', 0x8f969c], ['כחול', 0x24508f], ['אדום', 0x9b1d1d], ['כסף', 0xc4c8cc]];
  const setMenu = (page: string) => {
    menuPage = page;
    if (page === 'main') menu.set(t('title'), grid([
      { id: 'start', label: t('menu_start'), sub: 'נסיעה מהירה ברחוב הראשי', accent: true }, { id: 'free', label: t('menu_free'), sub: 'כל העיר פתוחה' }, { id: 'lessons', label: t('menu_lessons'), sub: `${save.lessonsDone.length}/${LESSONS.length} הושלמו` },
      { id: 'test', label: t('menu_test'), sub: 'סימולציה לתרגול' }, { id: 'more', label: 'אתגרים', sub: 'חניה · מתקדם · חירום' }, { id: 'garage', label: t('menu_garage'), sub: 'תיקון וצבע' }, { id: 'settings', label: t('menu_settings'), sub: 'היגוי · איכות · נוחות' },
    ], 3, 0.3, 0.95), `${t('subtitle')} · NATIV 3.0 — REALISM EDITION · ${t('made_by')}`);
    if (page === 'lessons') menu.set(t('menu_lessons'), grid([...LESSONS.map((l, i) => ({ id: 'lesson' + i, label: l.title.split('—')[1]?.trim() ?? l.title, sub: save.lessonsDone.includes(l.id) ? 'הושלם ✓' : `שיעור ${i + 1}` })), { id: 'main', label: 'חזרה' }], 3, 0.3, 0.95));
    if (page === 'more') menu.set('אתגרים', grid([{ id: 'parking', label: 'אתגר חניה', sub: 'חניון הקניון' }, { id: 'advanced', label: 'נהיגה מתקדמת', sub: 'גבעות · לילה · גשם' }, { id: 'emergency', label: 'תרחישי חירום', sub: 'בלימה ותגובה' }, { id: 'main', label: 'חזרה' }], 2, 0.3, 0.95));
    if (page === 'garage') menu.set(t('menu_garage'), grid([{ id: 'repair', label: t('rec_repair'), sub: car.damage.total() > 0.01 ? `נזק ${Math.round(car.damage.total() * 100)}%` : 'הרכב תקין' }, ...PAINTS.map(([n], i) => ({ id: 'paint' + i, label: n })), { id: 'main', label: 'חזרה' }], 4, 0.3, 0.95));
    if (page === 'settings') menu.set(t('menu_settings'), grid([
      { id: 'set_sim', label: 'מצב סימולטור', sub: 'אחיזה בהגה', accent: settings.steerMode === 'sim' }, { id: 'set_comfort', label: 'מצב נוח', sub: 'ג׳ויסטיק והדקים', accent: settings.steerMode === 'comfort' },
      { id: 'set_q', label: `איכות: ${{ smooth: 'חלק', balanced: 'מאוזן', ultra: 'אולטרה' }[settings.quality]}`, sub: 'חלק / מאוזן / אולטרה' },
      { id: 'set_tod', label: `זמן: ${{ day: 'יום', sunset: 'שקיעה', night: 'לילה' }[settings.timeOfDay]}` }, { id: 'set_rain', label: settings.weather === 'rain' ? 'גשם: פועל' : 'גשם: כבוי' },
      { id: 'set_vig', label: settings.vignette ? 'מסגור נוחות: פועל' : 'מסגור נוחות: כבוי' }, { id: 'set_hz', label: `קצב רענון יעד: ${settings.targetHz}`, sub: 'יוחל בכניסה ל־VR' }, { id: 'main', label: 'חזרה' },
    ], 4, 0.3, 0.95));
  };
  const startMode = (mode: ModeId, lesson = 0) => {
    car.teleport(mode === 'advanced' ? new THREE.Vector3(-330, 0, -150) : mode === 'garage' ? city.garage.p : city.spawn.p, mode === 'advanced' ? -Math.PI / 2 : mode === 'garage' ? city.garage.yaw : city.spawn.yaw);
    if (mode === 'advanced') { settings.timeOfDay = 'night'; settings.weather = 'rain'; applySettings(settings, true); }
    game.start(mode, lesson);
    if (mode === 'test') routeTo(dests[0]);
    if (mode === 'parking') routeTo({ name: 'חניון', p: game.parkTarget?.c ?? dests[1].p });
    appState = 'drive'; paused = false;
    controls.triggerGate = true;
    controls.recenter();
    audio.start(); audio.resume();
    stats.state = 'drive:' + mode;
    log('start mode ' + mode);
  };
  menu.onClick = (id) => {
    audio.play('click', 0.5);
    if (id === 'start' || id === 'free') return startMode('free');
    if (id === 'test' || id === 'parking' || id === 'advanced' || id === 'emergency') return startMode(id);
    if (id.startsWith('lesson')) return startMode('lesson', Number(id.slice(6)));
    if (id === 'repair') { car.damage.repair(); showMessage(t('repaired')); }
    if (id.startsWith('paint')) { const c = PAINTS[Number(id.slice(5))][1]; settings.paint = c; car.setPaint(c); displayCar.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; if (m?.name?.startsWith('Paint 1')) m.color.set(c); }); void kvSet('settings', settings); }
    if (id === 'set_sim' || id === 'set_comfort') { settings.steerMode = id === 'set_sim' ? 'sim' : 'comfort'; }
    if (id === 'set_q') settings.quality = settings.quality === 'smooth' ? 'balanced' : settings.quality === 'balanced' ? 'ultra' : 'smooth';
    if (id === 'set_tod') settings.timeOfDay = settings.timeOfDay === 'day' ? 'sunset' : settings.timeOfDay === 'sunset' ? 'night' : 'day';
    if (id === 'set_rain') settings.weather = settings.weather === 'rain' ? 'clear' : 'rain';
    if (id === 'set_vig') settings.vignette = !settings.vignette;
    if (id === 'set_hz') settings.targetHz = settings.targetHz === 72 ? 90 : settings.targetHz === 90 ? 120 : 72;
    if (id.startsWith('set_')) { applySettings(settings); }
    setMenu(['lessons', 'more', 'garage', 'settings', 'main'].includes(id) ? id : menuPage);
  };
  const setPause = (page: 'pause' | 'recover') => {
    if (page === 'pause') pause.set(t('paused'), grid([{ id: 'resume', label: t('menu_resume'), accent: true }, { id: 'recover', label: t('menu_recover') }, { id: 'recenter', label: 'מירכוז תנוחה' }, { id: 'menu', label: 'תפריט ראשי' }], 2, 0.3, 0.95));
    else pause.set(t('rec_title'), grid([{ id: 'rec_road', label: t('rec_road'), accent: true }, { id: 'rec_repair', label: t('rec_repair') }, { id: 'rec_retry', label: t('rec_retry') }, { id: 'rec_last', label: t('rec_last') }, { id: 'rec_garage', label: t('rec_garage') }, { id: 'resume', label: t('rec_close') }], 3, 0.3, 0.95));
  };
  // fade sphere for teleports (comfort: no visible camera motion)
  const fade = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false }));
  fade.renderOrder = 100; camera.add(fade);
  let fadeT = 0, fadeAction: (() => void) | null = null;
  const withFade = (fn: () => void) => { fadeT = 0.0001; fadeAction = fn; };
  const safeRoadPoint = (from: THREE.Vector3) => {
    const n = city.net.nearest(from, true);
    if (!n) return { p: city.spawn.p.clone(), yaw: city.spawn.yaw };
    const lane = city.net.lanes[n.id];
    const s = Math.max(4, Math.min(lane.len - 8, lane.pts[0].distanceTo(n.point)));
    const at = city.net.laneAt(lane, s);
    return { p: at.p, yaw: Math.atan2(at.d.x, at.d.z) };
  };
  pause.onClick = (id) => {
    audio.play('click', 0.5);
    const resume = () => { appState = 'drive'; pause.mesh.removeFromParent(); controls.triggerGate = true; };
    if (id === 'resume') return resume();
    if (id === 'recover') return setPause('recover');
    if (id === 'recenter') { controls.recenter(); return resume(); }
    if (id === 'menu') { pause.mesh.removeFromParent(); appState = 'menu'; setMenu('main'); return; }
    if (id === 'rec_road') withFade(() => { const s = safeRoadPoint(car.position); car.teleport(s.p, s.yaw); });
    if (id === 'rec_repair') { car.damage.repair(); showMessage(t('repaired')); }
    if (id === 'rec_retry') withFade(() => startMode(game.mode, Math.max(0, LESSONS.indexOf(game.lesson ?? LESSONS[0]))));
    if (id === 'rec_last') withFade(() => car.teleport(game.checkpoint.p, game.checkpoint.yaw));
    if (id === 'rec_garage') withFade(() => { car.teleport(city.garage.p, city.garage.yaw); car.damage.repair(); });
    resume();
  };
  setMenu('main');
  // test/debug hook (read by the browser test script; no secrets)
  Object.assign((window as unknown as { __nativ: object }).__nativ, { settings, applySettings, car, controls, camera, cockpit, info, game, rules, traffic, peds, city, startMode, scene, renderer, mirrors, weather, pause, setPause, menu });

  // ---------- desktop input ----------
  const keys = new Set<string>();
  let chase = false, yaw = 0, pitch = 0, dragging = false;
  window.addEventListener('keydown', (e) => {
    keys.add(e.code); audio.resume();
    if (appState !== 'drive' && appState !== 'paused') return;
    const st = car.state, kmh = car.kmh, br = car.controls.brake;
    const res = (r: { reason: string }) => { if (r.reason) showMessage(t(r.reason)); };
    switch (e.code) {
      case 'KeyE': res(st.pressStart(br, kmh, 'key')); break;
      case 'KeyG': { const order = [Gear.P, Gear.R, Gear.N, Gear.D]; const i = order.indexOf(st.gear); res(st.requestGear(order[(i + (e.shiftKey ? 3 : 1)) % 4], kmh, br, 'key')); break; }
      case 'Comma': res(st.setIndicator(st.indicator === -1 ? 0 : -1, 'key')); break;
      case 'Period': res(st.setIndicator(st.indicator === 1 ? 0 : 1, 'key')); break;
      case 'KeyH': st.setHorn(true, 'key'); break;
      case 'KeyL': res(st.cycleLights('key')); break;
      case 'KeyK': res(st.setWipers((st.wipers + 1) % 4, 'key')); break;
      case 'KeyB': st.setBelt(!st.belt, 'key'); break;
      case 'KeyO': res(st.setDoor(!st.doorDriverOpen, kmh, 'key')); break;
      case 'KeyP': res(st.setParkingBrake(!st.parkingBrake, 'key')); break;
      case 'KeyX': st.toggleHazards('key'); break;
      case 'KeyM': player.toggle(); break;
      case 'KeyC': chase = !chase; break;
      case 'KeyR': controls.recenter(); break;
      case 'Escape': if (appState === 'drive') { appState = 'paused'; setPause('pause'); } else { appState = 'drive'; pause.mesh.removeFromParent(); } break;
    }
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); if (e.code === 'KeyH') car.state.setHorn(false, 'key'); });
  renderer.domElement.addEventListener('pointerdown', (e) => { dragging = true; (renderer.domElement as HTMLElement).setPointerCapture(e.pointerId); downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => { dragging = false; if (Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 5) clickAt(e.clientX, e.clientY); });
  renderer.domElement.addEventListener('pointermove', (e) => { if (dragging && !renderer.xr.isPresenting) { yaw -= e.movementX * 0.004; pitch = THREE.MathUtils.clamp(pitch - e.movementY * 0.004, -1.2, 1.2); } hoverAt(e.clientX, e.clientY); });
  let downAt = [0, 0];
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  /** Shared picking for ray (XR) and mouse (desktop): panels, infotainment, cockpit controls. */
  const pick = (origin: THREE.Vector3, dir: THREE.Vector3, click: boolean): boolean => {
    raycaster.set(origin, dir); raycaster.far = 6;
    const panels: THREE.Object3D[] = [];
    if (appState === 'menu') panels.push(menu.mesh);
    if (appState === 'paused') panels.push(pause.mesh);
    if (panels.length) {
      const h = raycaster.intersectObjects(panels, false)[0];
      for (const p of panels) (p.userData.panel as Panel).setHover('');
      if (h && h.uv) { const pnl = h.object.userData.panel as Panel; const b = pnl.hit(h.uv); pnl.setHover(b?.id ?? ''); if (b && click) pnl.onClick(b.id); return true; }
      return false;
    }
    if (appState !== 'drive') return false;
    const hs = raycaster.intersectObject(cockpit.screenMesh, false)[0];
    if (hs && hs.uv) { if (click) { info.tap(hs.uv.x, hs.uv.y); audio.play('click', 0.3); } return true; }
    let best: { it: (typeof cockpit.items)[number]; d: number } | null = null;
    for (const { obj, it } of cockpit.pickTargets()) {
      const c = obj.getWorldPosition(new THREE.Vector3());
      const along = c.clone().sub(origin).dot(dir);
      if (along < 0 || along > 2) continue;
      const dist = origin.clone().addScaledVector(dir, along).distanceTo(c);
      if (dist < Math.max(0.03, it.radius * 0.8) && (!best || along < best.d)) best = { it, d: along };
    }
    if (best) { if (click) cockpit.activate(best.it); return true; }
    return false;
  };
  const rayFromMouse = (x: number, y: number) => { ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1); raycaster.setFromCamera(ndc, renderer.xr.isPresenting ? camera : activeCam()); return raycaster.ray; };
  const clickAt = (x: number, y: number) => { const r = rayFromMouse(x, y); pick(r.origin.clone(), r.direction.clone(), true); };
  const hoverAt = (x: number, y: number) => { if (appState === 'menu' || appState === 'paused') { const r = rayFromMouse(x, y); pick(r.origin.clone(), r.direction.clone(), false); } };
  controls.rayHit = (o, d, click) => pick(o, d, click);
  controls.onButton = (side: Side, b: number) => {
    const st = car.state, kmh = car.kmh, br = car.controls.brake;
    const res = (r: { reason: string }) => { if (r.reason) showMessage(t(r.reason)); };
    if (side === 'left' && b === 3) { if (appState === 'drive') { appState = 'paused'; setPause('pause'); } else if (appState === 'paused') { appState = 'drive'; pause.mesh.removeFromParent(); } }
    if (appState !== 'drive') return;
    if (side === 'right' && b === 3) st.setHorn(true, 'stick');
    if (side === 'left' && b === 4) res(st.setIndicator(st.indicator === -1 ? 0 : -1, 'button'));
    if (side === 'left' && b === 5) res(st.setIndicator(st.indicator === 1 ? 0 : 1, 'button'));
    if (side === 'right' && (b === 4 || b === 5)) { const order = [Gear.P, Gear.R, Gear.N, Gear.D]; const i = order.indexOf(st.gear); res(st.requestGear(order[(i + (b === 4 ? 1 : 3)) % 4], kmh, br, 'button')); }
  };
  const chaseCam = new THREE.PerspectiveCamera(65, camera.aspect, 0.05, 900);
  const activeCam = () => (chase && !renderer.xr.isPresenting ? chaseCam : camera);

  // desktop overlay buttons (outside VR only)
  const buttons: [string, string, () => void, boolean][] = [];
  if (xrSupported) buttons.push([t('enter_vr'), 'primary', () => { audio.resume(); vrBtn.click(); }, true]);
  buttons.push([t('desktop'), xrSupported ? '' : 'primary', () => { audio.resume(); hudEl.style.display = 'none'; }, false]);
  const drawHud = () => {
    hudEl.innerHTML = '';
    for (const [label, cls, fn] of buttons) { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; hudEl.appendChild(b); }
    if (!xrSupported) { const s = document.createElement('div'); s.style.cssText = 'align-self:center;font-size:14px;opacity:.75'; s.textContent = t('vr_unsupported'); hudEl.appendChild(s); }
  };
  helpEl.innerHTML = 'מקשים: W/S גז ובלם · A/D הגה · E התנעה · G הילוך · P בלם חניה · B חגורה · , . מחוונים · L אורות · K מגבים · H צופר · O דלת · M מוזיקה · C מצלמה · R מירכוז · Esc השהיה · גרירת עכבר להסתכלות · לחיצה על כפתורים ברכב ובמסך';

  // XR session lifecycle: refresh-rate negotiation (measured, never assumed)
  renderer.xr.addEventListener('sessionstart', async () => {
    const s = renderer.xr.getSession()!;
    hudEl.style.display = 'none';
    audio.resume();
    renderer.xr.setFoveation(QUALITY[settings.quality].fov);
    const rates = Array.from((s as unknown as { supportedFrameRates?: Float32Array }).supportedFrameRates ?? []);
    stats.supportedFrameRates = rates;
    const want = rates.includes(settings.targetHz) ? settings.targetHz : rates.includes(90) ? 90 : rates.includes(72) ? 72 : 0;
    if (want && (s as unknown as { updateTargetFrameRate?: (r: number) => Promise<void> }).updateTargetFrameRate) {
      try { await (s as unknown as { updateTargetFrameRate: (r: number) => Promise<void> }).updateTargetFrameRate(want); stats.targetFrameRate = want; log(`target frame rate ${want} (supported ${rates.join(',')})`); } catch (e) { log('updateTargetFrameRate failed ' + e); }
    } else log('supportedFrameRates not exposed by this browser');
    s.addEventListener('visibilitychange', () => { if (s.visibilityState !== 'visible' && appState === 'drive') { appState = 'paused'; setPause('pause'); } });
  });
  renderer.xr.addEventListener('sessionend', () => { hudEl.style.display = 'flex'; if (paused) { buttons[0] && (buttons[0][0] = 'חזרה לנתיב — ' + t('enter_vr')); drawHud(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && appState === 'drive') { appState = 'paused'; setPause('pause'); player.pb.save(); } else if (!document.hidden && paused) { paused = false; if (pb.state.playing) player.play(true); } });

  // ---------- warm-up + start ----------
  progress.tick(progress.current);
  renderer.compile(scene, camera);
  renderer.compile(showroom.scene, camera);
  log(`ready; load errors: ${loadErrors.length}`);
  stats.errors.push(...loadErrors);
  while (!splash.introDone) await new Promise((r) => setTimeout(r, 50));
  appState = 'menu';
  stats.state = 'menu';
  drawHud();
  hudEl.style.display = 'flex';
  // ---------- frame loop ----------
  let acc = 0, last = performance.now(), fpsN = 0, fpsT = 0, xrFrames = 0, xrT0 = 0;
  const clock = { t: 0 };
  const vig = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.6, 48), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0, depthTest: false }));
  vig.position.z = -0.15; vig.renderOrder = 99; camera.add(vig);
  let stuckT = 0;
  let forcedDt = 0;
  const frameFn = (time: number, frame?: XRFrame) => {
    const now = performance.now();
    const dt = forcedDt || Math.min(0.05, (now - last) / 1000); last = now;
    clock.t += dt; GLOBAL.uTime.value = clock.t;
    fpsN++; fpsT += dt; if (fpsT >= 1) { stats.fps = fpsN / fpsT; stats.frameMs = (fpsT / fpsN) * 1000; fpsN = 0; fpsT = 0; }
    if (frame) { if (!xrT0) xrT0 = time; xrFrames++; if (time - xrT0 > 2000) { stats.xrFps = (xrFrames * 1000) / (time - xrT0); xrFrames = 0; xrT0 = time; } }
    const hasPose = !frame || !!frame.getViewerPose(renderer.xr.getReferenceSpace()!);
    if (fadeT > 0) {
      fadeT += dt;
      (fade.material as THREE.MeshBasicMaterial).opacity = fadeT < 0.35 ? fadeT / 0.35 : Math.max(0, 1 - (fadeT - 0.55) / 0.35);
      if (fadeT >= 0.35 && fadeAction) { fadeAction(); fadeAction = null; }
      if (fadeT > 0.9) { fadeT = 0; (fade.material as THREE.MeshBasicMaterial).opacity = 0; }
    }
    if (appState === 'menu') {
      showroom.turntable.rotation.y += dt * 0.25;
      if (renderer.xr.isPresenting) { controls.mountTo(menuRig); controls.update(dt, 0, hasPose); }
      else { controls.mountTo(menuRig); camera.position.set(0, 0, 0); camera.rotation.set(-0.1 + pitch * 0.3, yaw * 0.3, 0, 'YXZ'); }
      renderer.render(showroom.scene, camera);
      return;
    }
    if (camera.parent !== controls.rig) { controls.mountTo(controls.rig); controls.recenter(); }
    // ---- input ----
    const driving = appState === 'drive' && !paused;
    if (!renderer.xr.isPresenting) {
      const gp = navigator.getGamepads?.()[0];
      const steerKey = (keys.has('KeyA') || keys.has('ArrowLeft') ? -1 : 0) + (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
      controls.stickSteer = gp && Math.abs(gp.axes[0]) > 0.08 ? gp.axes[0] : steerKey * 0.65;
      controls.throttle = Math.max(keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0, gp?.buttons[7]?.value ?? 0);
      controls.brake = Math.max(keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0, gp?.buttons[6]?.value ?? 0);
      controls.handbrake = keys.has('Space') ? 1 : 0;
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
    }
    controls.update(dt, car.kmh, hasPose);
    for (const m of controls.messages.splice(0)) showMessage(t(m));
    car.controls.steerDeg = controls.wheel.angle;
    car.controls.throttle = driving ? controls.throttle : 0;
    car.controls.brake = driving ? controls.brake : 1;
    car.controls.handbrake = controls.handbrake;
    // ---- fixed-step physics with interpolation ----
    if (driving) {
      acc += dt;
      const carDir = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
      while (acc >= FIXED) {
        car.step(FIXED, (c, p) => (c && city.surfaceOfCollider.get(c.handle) !== 'asphalt' ? city.surfaceOfCollider.get(c.handle) ?? 'asphalt' : p ? city.surfaceAt(p.x, p.z) : 'asphalt'));
        traffic.step(FIXED, { p: car.position, dir: carDir, v: Math.max(0, car.speedMs), braking: car.controls.brake > 0.1 }, (p, d, r) => peds.obstacle(p, d, r));
        world.step(eventQueue);
        car.handleContacts(eventQueue);
        acc -= FIXED; stats.physicsSteps++;
      }
      if (car.state.windowDriver !== (audio as unknown as { lastWin?: number }).lastWin) { audio.setWindowOpen(car.state.windowDriver); (audio as unknown as { lastWin?: number }).lastWin = car.state.windowDriver; }
      // stuck detection -> offer recovery
      if (car.isStuck() || (controls.throttle > 0.5 && Math.abs(car.kmh) < 0.5 && car.state.running && car.state.gear !== Gear.P && car.state.gear !== Gear.N)) stuckT += dt; else stuckT = 0;
      if (stuckT > 4) { stuckT = 0; appState = 'paused'; setPause('recover'); }
    }
    car.render(driving ? acc / FIXED : 1, dt);
    // ---- world ----
    const head = camera.getWorldPosition(new THREE.Vector3());
    city.update(dt);
    traffic.update(dt, car.position);
    peds.update(dt, { p: car.position, dir: new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion), kmh: car.kmh, horn: car.state.horn }, (p, r) => traffic.agents.some((a) => a.pos.distanceTo(p) < r && a.v > 1));
    lighting.update(dt, car.position);
    weather.update(dt, head, settings.timeOfDay === 'night', () => false);
    if (driving) { rules.update(dt); game.update(dt); }
    // ---- cockpit / ui ----
    const warnings = car.damage.warnings();
    cockpit.update(dt, renderer.xr.isPresenting ? controls.cockpitHands() : [], warnings);
    if (car.state.windowDriver > 0 && cockpit.windowHeld) audio.play('window', 0.02);
    info.update(dt, warnings);
    if (navConns.length) {
      const next = navConns.find((c) => c.pts[0].distanceTo(car.position) < 150 && c.pts[0].clone().sub(car.position).dot(new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion)) > 0);
      const d = next ? Math.round(next.pts[0].distanceTo(car.position) / 10) * 10 : 0;
      const instr = next ? (next.turn === 'S' ? `המשיכו ישר ${d} מ׳` : `בעוד ${d} מ׳ פנו ${next.turn === 'R' ? 'ימינה' : 'שמאלה'}`) : info.routeDest ? 'הגעתם ליעד' : '';
      if (instr !== info.nextInstr) { info.nextInstr = instr; info.dirty = true; }
    }
    const hudKey = game.hudText + game.hudSub + (info.nextInstr || '');
    if (hudKey !== hudLast) { hudLast = hudKey; hud.set(game.hudText || info.nextInstr || '', [], game.hudText ? game.hudSub : ''); hud.mesh.visible = !!(game.hudText || info.nextInstr); }
    const l = car.root.localToWorld(new THREE.Vector3(0.85, 0.6, 0.5)), r = car.root.localToWorld(new THREE.Vector3(-0.85, 0.6, 0.5));
    player.placeSpeakers(l, r);
    audio.update({ rpm: car.powertrain.rpm, load: car.controls.throttle, running: car.state.running, kmh: Math.abs(car.kmh), slip: car.slip, blink: car.state.blinkOn(), blinkActive: car.state.indicator !== 0 || car.state.hazards, head: camera, wet: GLOBAL.uWet.value });
    audio.setRain(weather.intensity);
    // comfort vignette (optional): stronger with yaw rate
    if (settings.vignette && renderer.xr.isPresenting) { const w = Math.abs(car.body.angvel().y); (vig.material as THREE.MeshBasicMaterial).opacity = Math.min(0.85, Math.max(0, w - 0.25) * 1.2); } else (vig.material as THREE.MeshBasicMaterial).opacity = 0;
    if (appState === 'paused') {
      if (!pause.mesh.parent) { car.model.add(pause.mesh); }
      pause.mesh.position.set(0, 1.0, 0.85);
      pause.mesh.lookAt(car.model.localToWorld(cockpit.eye.clone()));
    }
    // ---- mirrors + render ----
    mirrors.render(renderer, scene, head, car.state.gear === Gear.R && car.state.electrics);
    if (chase && !renderer.xr.isPresenting) {
      const back = new THREE.Vector3(0, 2.2, -6.5).applyQuaternion(car.quaternion).add(car.position);
      chaseCam.position.lerp(back, Math.min(1, dt * 4)); chaseCam.lookAt(car.position.clone().add(new THREE.Vector3(0, 1, 0)));
      chaseCam.aspect = camera.aspect; chaseCam.updateProjectionMatrix();
    }
    renderer.render(scene, activeCam());
    stats.drawCalls = renderer.info.render.calls; stats.triangles = renderer.info.render.triangles;
  };
  renderer.setAnimationLoop(frameFn);
  // deterministic stepping for automated browser tests (background tabs get no animation frames)
  Object.assign((window as unknown as { __nativ: object }).__nativ, {
    tick: (n = 1, dt = 1 / 60) => { forcedDt = dt; for (let i = 0; i < n; i++) frameFn(performance.now()); forcedDt = 0; },
    state: () => appState,
    keys,
  });
}

main().catch((e) => { stats.errors.push(String(e?.stack ?? e)); console.error(e); htmlMsg('שגיאה בטעינה: ' + (e?.message ?? e), 60000); });
