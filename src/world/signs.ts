// Israeli-style road signs drawn on canvas (Hebrew text, RTL). Designs follow
// the common Israeli sign shapes/colours; they are re-drawn, not copied art.
import * as THREE from 'three';
import { canvasTex } from './materials';
import { metal } from './props';

type Kind = 'speed' | 'stop' | 'yield' | 'street' | 'direction' | 'crosswalk' | 'parking' | 'roundabout' | 'noentry';
const texCache = new Map<string, THREE.CanvasTexture>();

function draw(kind: Kind, text: string): THREE.CanvasTexture {
  const key = kind + text;
  if (texCache.has(key)) return texCache.get(key)!;
  let t: THREE.CanvasTexture;
  const circle = (g: CanvasRenderingContext2D, fill: string, ring: string | null, rw = 44) => {
    g.fillStyle = '#fff'; g.beginPath(); g.arc(256, 256, 250, 0, 7); g.fill();
    if (ring) { g.fillStyle = ring; g.beginPath(); g.arc(256, 256, 244, 0, 7); g.fill(); }
    g.fillStyle = fill; g.beginPath(); g.arc(256, 256, 244 - (ring ? rw : 0), 0, 7); g.fill();
  };
  switch (kind) {
    case 'speed': t = canvasTex(512, 512, (g) => { circle(g, '#fff', '#d0121b'); g.fillStyle = '#111'; g.textAlign = 'center'; g.font = '700 220px Heebo'; g.fillText(text, 256, 336); }); break;
    case 'stop': t = canvasTex(512, 512, (g) => {
      g.fillStyle = '#fff'; g.beginPath();
      for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i * Math.PI) / 4; g.lineTo(256 + Math.cos(a) * 252, 256 + Math.sin(a) * 252); }
      g.fill(); g.fillStyle = '#c8101a'; g.beginPath();
      for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i * Math.PI) / 4; g.lineTo(256 + Math.cos(a) * 236, 256 + Math.sin(a) * 236); }
      g.fill();
      // raised hand (Israeli stop sign)
      g.fillStyle = '#fff';
      g.beginPath(); g.roundRect(186, 230, 140, 150, 40); g.fill();
      for (let i = 0; i < 4; i++) { g.beginPath(); g.roundRect(190 + i * 34, 120 + Math.abs(1.5 - i) * 18, 28, 140, 14); g.fill(); }
      g.save(); g.translate(330, 280); g.rotate(-0.6); g.beginPath(); g.roundRect(-14, -70, 28, 90, 14); g.fill(); g.restore();
    }); break;
    case 'yield': t = canvasTex(512, 512, (g) => {
      g.fillStyle = '#fff'; g.beginPath(); g.moveTo(16, 40); g.lineTo(496, 40); g.lineTo(256, 470); g.fill();
      g.strokeStyle = '#d0121b'; g.lineWidth = 46; g.lineJoin = 'round'; g.beginPath(); g.moveTo(52, 62); g.lineTo(460, 62); g.lineTo(256, 428); g.closePath(); g.stroke();
    }); break;
    case 'noentry': t = canvasTex(512, 512, (g) => { circle(g, '#d0121b', null); g.fillStyle = '#fff'; g.fillRect(90, 220, 332, 72); }); break;
    case 'roundabout': t = canvasTex(512, 512, (g) => {
      circle(g, '#1f5fb4', null); g.strokeStyle = '#fff'; g.lineWidth = 34;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3; g.beginPath(); g.arc(256, 256, 120, a + 0.3, a + 1.7); g.stroke();
        const ex = 256 + Math.cos(a + 0.3) * 120, ey = 256 + Math.sin(a + 0.3) * 120;
        g.fillStyle = '#fff'; g.beginPath(); g.arc(ex, ey, 30, 0, 7); g.fill();
      }
    }); break;
    case 'crosswalk': t = canvasTex(512, 512, (g) => {
      g.fillStyle = '#1f5fb4'; g.fillRect(0, 0, 512, 512); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(256, 40); g.lineTo(470, 450); g.lineTo(42, 450); g.fill();
      g.fillStyle = '#111'; for (let i = 0; i < 4; i++) g.fillRect(120 + i * 72, 380, 40, 50);
      g.beginPath(); g.arc(270, 170, 24, 0, 7); g.fill(); g.lineWidth = 22; g.strokeStyle = '#111'; g.lineCap = 'round';
      g.beginPath(); g.moveTo(262, 200); g.lineTo(250, 280); g.lineTo(215, 350); g.moveTo(250, 280); g.lineTo(290, 345); g.moveTo(258, 215); g.lineTo(300, 260); g.moveTo(258, 215); g.lineTo(215, 255); g.stroke();
    }); break;
    case 'parking': t = canvasTex(512, 512, (g) => { g.fillStyle = '#1f5fb4'; g.beginPath(); g.roundRect(8, 8, 496, 496, 40); g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '700 360px Heebo'; g.fillText('P', 256, 392); }); break;
    case 'street': t = canvasTex(1024, 256, (g) => {
      g.fillStyle = '#fff'; g.beginPath(); g.roundRect(0, 0, 1024, 256, 26); g.fill();
      g.fillStyle = '#1b3f8f'; g.beginPath(); g.roundRect(10, 10, 1004, 236, 20); g.fill();
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '700 130px Heebo'; g.fillText(text, 512, 175);
    }); break;
    case 'direction': t = canvasTex(1024, 512, (g) => {
      g.fillStyle = '#fff'; g.beginPath(); g.roundRect(0, 0, 1024, 512, 30); g.fill();
      g.fillStyle = '#0d6b3a'; g.beginPath(); g.roundRect(10, 10, 1004, 492, 24); g.fill();
      g.fillStyle = '#fff'; g.textAlign = 'right'; g.font = '700 96px Heebo';
      text.split('|').forEach((line, i) => { const [label, arrow] = line.split('>'); g.fillText(label, 960, 140 + i * 150); g.font = '700 110px Heebo'; g.textAlign = 'left'; g.fillText(arrow ?? '', 60, 140 + i * 150); g.textAlign = 'right'; g.font = '700 96px Heebo'; });
    }); break;
  }
  texCache.set(key, t!);
  return t!;
}

const faceMats = new Map<string, THREE.MeshStandardMaterial>();
const backMat = new THREE.MeshStandardMaterial({ color: 0x8d9195, metalness: 0.8, roughness: 0.45 });
const poleGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.6, 10);

/** Sign on a pole. Faces +Z of its local frame (rotate with yaw so the driver sees it). */
export function sign(kind: Kind, text = '', size = 0.75): THREE.Group {
  const g = new THREE.Group();
  const tex = draw(kind, text);
  const wide = kind === 'street' || kind === 'direction';
  const w = wide ? (kind === 'street' ? 1.6 : 2.6) : size, h = wide ? (kind === 'street' ? 0.4 : 1.3) : size;
  if (!faceMats.has(kind + text)) faceMats.set(kind + text, new THREE.MeshStandardMaterial({ map: tex, transparent: !wide, alphaTest: 0.5, roughness: 0.35, metalness: 0.05 }));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), faceMats.get(kind + text)!);
  const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), backMat);
  back.rotation.y = Math.PI;
  const y = kind === 'direction' ? 3.8 : 2.4;
  face.position.y = back.position.y = y;
  face.position.z = 0.03;
  back.position.z = 0.025;
  const pole = new THREE.Mesh(kind === 'direction' ? new THREE.CylinderGeometry(0.07, 0.07, 4.6, 12) : poleGeo, metal);
  pole.position.y = kind === 'direction' ? 2.3 : 1.3;
  g.add(face, back, pole);
  g.traverse((o) => { o.castShadow = true; });
  face.userData.retro = true;
  return g;
}
