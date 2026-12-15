// Procedural drink-can asset (Narangd-cider-style 350 ml can) for the grasp demo.
// Built in the robot base frame convention: z up, base of the can at z = 0, metres.
// No external files: the label is drawn on a canvas (plain text, not the real logo artwork).
import * as THREE from 'three';

export const CAN = { r: 0.033, h: 0.122, name: 'CIDER' };   // 66 mm x 122 mm

function labelTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const g = c.getContext('2d');
  // body: fresh green to light lime, top to bottom
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#0f8f3c'); grad.addColorStop(0.55, '#2fbf55'); grad.addColorStop(1, '#bde86a');
  g.fillStyle = grad; g.fillRect(0, 0, 1024, 512);
  // white wave band
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.beginPath(); g.moveTo(0, 300);
  for (let x = 0; x <= 1024; x += 16) g.lineTo(x, 300 + 18 * Math.sin(x / 1024 * 4 * Math.PI));
  g.lineTo(1024, 360); for (let x = 1024; x >= 0; x -= 16) g.lineTo(x, 360 + 14 * Math.sin(x / 1024 * 4 * Math.PI + 1)); g.closePath(); g.fill();
  // bubbles
  g.fillStyle = 'rgba(255,255,255,0.35)';
  for (let i = 0; i < 60; i++) { const x = (i * 157) % 1024, y = 40 + (i * 89) % 230, r = 4 + (i * 7) % 12; g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fill(); }
  // text, twice around the can so one side always faces the viewer
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const cx of [256, 768]) {
    g.fillStyle = '#ffffff'; g.font = '800 92px "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    g.fillText('나랑드', cx, 150);
    g.font = '800 64px "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'; g.fillText('사이다', cx, 232);
    g.fillStyle = '#0f6b2f'; g.font = '700 30px ui-sans-serif, sans-serif'; g.fillText('ZERO · 350ml', cx, 332);
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

// returns { group, highlight(on) }
export function makeCan({ r = CAN.r, h = CAN.h } = {}) {
  const group = new THREE.Group();
  const up = m => { m.rotation.x = Math.PI / 2; return m; };            // three cylinders are y-up; robot frame is z-up
  const metal = new THREE.MeshStandardMaterial({ color: 0xd9dee5, metalness: 0.85, roughness: 0.28 });
  const bodyMat = new THREE.MeshStandardMaterial({ map: labelTexture(), metalness: 0.35, roughness: 0.35 });
  const neck = 0.012, foot = 0.006;
  // label body
  const body = up(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h - neck - foot, 48, 1, true), bodyMat));
  body.position.z = foot + (h - neck - foot) / 2; group.add(body);
  // tapered neck and foot (metal)
  const neckM = up(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.84, r, neck, 48, 1, true), metal));
  neckM.position.z = h - neck / 2; group.add(neckM);
  const footM = up(new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.8, foot, 48, 1, true), metal));
  footM.position.z = foot / 2; group.add(footM);
  // lid, rim and pull tab
  const lid = new THREE.Mesh(new THREE.CircleGeometry(r * 0.84, 48), metal); lid.position.z = h - 0.002; group.add(lid);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(r * 0.84, 0.0018, 8, 48), metal); rim.position.z = h; group.add(rim);
  const tab = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.01, 0.0015), metal); tab.position.set(0.004, 0, h - 0.001); group.add(tab);
  const bottom = new THREE.Mesh(new THREE.CircleGeometry(r * 0.8, 32), metal); bottom.rotation.x = Math.PI; group.add(bottom);
  const highlight = on => { bodyMat.emissive.setHex(on ? 0x0b3d1c : 0x000000); };
  return { group, highlight, r, h };
}
