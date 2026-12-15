// In-headset 3D sim for the Quest (WebXR immersive-ar, three.js).
// One page does both jobs:
//   1. sender  : streams controller / hand poses to teleop/server.py (same "pose" messages as teleop/web/index.html)
//   2. 3D sim  : life-size reBot B601-DM overlaid on the real robot, driven by the server's "viz" message
//                (commanded target -> local IK, so it reacts without the Dream-1 latency), plus a 3D dashboard:
//                joint dials, clutch / gripper rings, target marker, TCP trail, status beacons, wrist-camera panel.
// Robot content lives under robotRoot, whose matrix is the robot base pose in WebXR space (viz.base), so all
// children use the robot base frame: +x forward, +y left, +z up, metres.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeArm, ik, fk, tcpPose, topDown } from './kin.js';
import { makeCan, CAN } from './can.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const TELEOP = params.get('teleop') || `${location.hostname}:8000`;
const TABLE_Z = -0.045;
const JOINT_SPEED = 2.5;   // rad/s cap, like a servo loop
const CYAN = 0x38bdf8, GREEN = 0x4ade80, AMBER = 0xfbbf24, RED = 0xf87171, GREY = 0x8b97a7, ORANGE = 0xff9a3c;

const lines = { ws: 'teleop: idle (connects on Enter AR)', xr: 'xr: checking', rate: '' };
const render2d = () => { $('status').textContent = Object.values(lines).filter(Boolean).join('\n'); };

// ---------- renderer & scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(1, 3, 2);
scene.add(sun);

// desktop preview (no headset): orbit camera and a dark backdrop
const camDesk = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.01, 30);
camDesk.position.set(0.9, 1.35, 0.55);
const orbit = new OrbitControls(camDesk, renderer.domElement);
orbit.target.set(0, 0.85, -0.2);
orbit.update();
scene.background = new THREE.Color(0x0b0e13);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camDesk.aspect = innerWidth / innerHeight; camDesk.updateProjectionMatrix();
});

const robotRoot = new THREE.Group();
robotRoot.matrixAutoUpdate = false;
scene.add(robotRoot);

// default base pose = the server's default (home gripper 0.4 m ahead of the start point, 1 m up)
const xrVec = v => new THREE.Vector3(-v[1], v[2], -v[0]);   // robot base -> WebXR
const BASE_Q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xrVec([1, 0, 0]), xrVec([0, 1, 0]), xrVec([0, 0, 1])));
const basePos = new THREE.Vector3(0, 1, -0.4).sub(xrVec([0.25, 0, 0.2]));
const baseQuat = BASE_Q.clone();
const setBase = () => { robotRoot.matrix.compose(basePos, baseQuat, new THREE.Vector3(1, 1, 1)); robotRoot.matrixWorldNeedsUpdate = true; };
setBase();

// ---------- helpers ----------
const glow = (color, opacity = 0.9) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
function arcMesh(radius, tube, arc, color, opacity) {
  return new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 8, Math.max(8, Math.round(64 * arc / (2 * Math.PI))), arc), glow(color, opacity));
}
function label(text, { size = 0.022, color = '#e6edf5', bg = 'rgba(11,14,19,0.72)' } = {}) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 96;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  spr.scale.set(size * 512 / 96, size, 1);
  spr.userData.set = (t, col = color) => {
    if (spr.userData.text === t + col) return;
    spr.userData.text = t + col;
    const g = c.getContext('2d');
    g.clearRect(0, 0, 512, 96);
    g.fillStyle = bg; g.beginPath(); g.roundRect(4, 8, 504, 80, 40); g.fill();
    g.font = '600 44px ui-monospace, Menlo, monospace'; g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t, 256, 50);
    tex.needsUpdate = true;
  };
  spr.userData.set(text);
  return spr;
}

// ---------- robot ----------
const kinJson = await (await fetch('assets/rebot.joints.json')).json();
const arm = makeArm(kinJson);
const body = kinJson.bodies[0];
const LINK_NODES = ['link1', 'link2', 'link3', 'link4', 'link5', 'gripper'];
const rowMajor = a => { const m = new THREE.Matrix4(); m.set(...a); return m; };
const ORIG = LINK_NODES.map((_, i) => rowMajor(body.joints[`joint${i + 1}`].origin));
const SIGN = LINK_NODES.map((_, i) => body.joints[`joint${i + 1}`].sign ?? 1);
const tipsDef = body.groups.find(g => g.name === 'gripper').joints.map(j => ({ o: rowMajor(j.origin), a: j.a, b: j.b }));

const gltf = await new GLTFLoader().loadAsync('assets/rebot.glb');
const GLTF_NAMES = [];
gltf.scene.traverse(o => {   // three.js strips '/' from names: keep the original glTF names by traversal order
  const a = gltf.parser.associations.get(o);
  GLTF_NAMES.push(a && a.nodes !== undefined ? gltf.parser.json.nodes[a.nodes].name : null);
});
function bindArm(root, material) {
  const byName = {};
  let i = 0;
  root.traverse(o => { const n = GLTF_NAMES[i++]; if (n) byName[n] = o; });
  if (byName.root) { byName.root.matrix.identity(); byName.root.matrixAutoUpdate = false; }
  const base = byName['rebot_0/base'];
  base.matrix.identity(); base.matrixAutoUpdate = false;
  if (byName['rebot_1/base']) byName['rebot_1/base'].visible = false;
  const L = LINK_NODES.map(n => byName[`rebot_0/${n}`]);
  const T = ['tip_left', 'tip_right'].map(n => byName[`rebot_0/${n}`]);
  for (const o of [...L, ...T]) o.matrixAutoUpdate = false;
  root.traverse(o => {
    if (!o.isMesh) return;
    if (material) { o.material = material; o.renderOrder = 2; return; }
    const c = o.material.color, lum = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
    if (lum > 0.5) o.material = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, metalness: 0.35, roughness: 0.35 });
    else if (c.g > c.b * 1.6 && c.g > 0.2) o.material = new THREE.MeshStandardMaterial({ color: 0xb6e33c, roughness: 0.45, emissive: 0x1d2a00 });
    else o.material = new THREE.MeshStandardMaterial({ color: 0x1b1f26, metalness: 0.3, roughness: 0.55 });
  });
  return { root, base, L, T };
}
const solid = bindArm(gltf.scene, null);
robotRoot.add(solid.root);
const ghostRoot = gltf.scene.clone(true);
const ghost = bindArm(ghostRoot, new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.3, depthWrite: false }));
ghostRoot.visible = false;
robotRoot.add(ghostRoot);

const tmp = new THREE.Matrix4();
function poseArm(set, qq, g) {
  for (let i = 0; i < 6; i++) set.L[i].matrix.copy(ORIG[i]).multiply(tmp.makeRotationZ(qq[i] * SIGN[i]));
  tipsDef.forEach((T, k) => set.T[k].matrix.copy(T.o).multiply(tmp.makeTranslation(0, 0, T.a + g * (T.b - T.a))));
}

// target rotation: viz quat is relative to "gripper down, fingers along y" = topDown(0) in kin.js
const qm = new THREE.Matrix4();
function targetR(quat) {
  qm.makeRotationFromQuaternion(new THREE.Quaternion(...quat));
  const e = qm.elements, c0 = [e[0], e[1], e[2]], c1 = [e[4], e[5], e[6]], c2 = [e[8], e[9], e[10]];
  return [c1, c0.map(v => -v), c2];
}
const HOME = { pos: [0.25, 0, 0.2], quat: [0, 0, 0, 1] };
// sim home: top-down at (0.24, 0, 0.12), wrist roll centred (well inside every joint range)
let q = ik(arm, [0, -1.47, -1.27, 1.37, 0, 0], [0.24, 0, 0.12], topDown(-Math.PI / 2), { iters: 80 }).q;
let qCmd = q.slice(), qReal = q.slice(), grip = 1, ikErr = 0;

// ---------- 3D dashboard ----------
const hud = new THREE.Group();
robotRoot.add(hud);

// floor rings on the table plane (reach envelope, 10 cm steps)
for (let r = 0.1; r <= 0.4001; r += 0.1) {
  const m = new THREE.Mesh(new THREE.RingGeometry(r - 0.0015, r + 0.0015, 96), glow(CYAN, r > 0.39 ? 0.55 : 0.18));
  m.position.z = TABLE_Z + 0.001; hud.add(m);
}
const fan = new THREE.Mesh(new THREE.RingGeometry(0.02, 0.4, 64, 1, -Math.PI / 2, Math.PI), glow(CYAN, 0.05));
fan.position.z = TABLE_Z + 0.0005; hud.add(fan);

// joint dials: range arc + live needle at every joint axis
const dials = [];
for (let i = 0; i < 6; i++) {
  const frame = new THREE.Group();
  frame.matrixAutoUpdate = false; frame.matrix.copy(ORIG[i]);
  solid.L[i].parent.add(frame);
  const a = SIGN[i] * arm.lo[i], b = SIGN[i] * arm.hi[i], lo = Math.min(a, b), span = Math.abs(b - a);
  const R = i >= 4 ? 0.032 : 0.05;
  const rng = arcMesh(R, 0.0016, Math.min(span, 2 * Math.PI), GREY, 0.35);
  rng.rotation.z = lo; frame.add(rng);
  const needle = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.BoxGeometry(R * 1.15, 0.004, 0.004), glow(GREEN, 0.95));
  bar.position.x = R * 0.6; needle.add(bar);
  frame.add(needle);
  dials.push({ needle, bar, lo: arm.lo[i], hi: arm.hi[i] });
}

// TCP group: clutch ring + gripper arc
const tcpGroup = new THREE.Group(); hud.add(tcpGroup);
const clutchRing = arcMesh(0.045, 0.0025, 2 * Math.PI, GREY, 0.6); tcpGroup.add(clutchRing);
const gripArc = arcMesh(0.056, 0.004, 2 * Math.PI, GREEN, 0.9); tcpGroup.add(gripArc);
const gripLabel = label('GRIP —', { size: 0.016 }); gripLabel.position.set(0, 0, 0.075); tcpGroup.add(gripLabel);

// commanded target: sphere + crosshair ring + drop line to the table
const target = new THREE.Group(); hud.add(target);
target.add(new THREE.Mesh(new THREE.SphereGeometry(0.008, 16, 12), glow(CYAN, 0.95)));
target.add(arcMesh(0.02, 0.0012, 2 * Math.PI, CYAN, 0.8));
const dropGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const drop = new THREE.Line(dropGeo, new THREE.LineDashedMaterial({ color: CYAN, dashSize: 0.008, gapSize: 0.006, transparent: true, opacity: 0.7 }));
hud.add(drop);
const shadowDot = arcMesh(0.012, 0.0015, 2 * Math.PI, CYAN, 0.6); hud.add(shadowDot);

// TCP trail
const TRAIL = 600;
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
trailGeo.setDrawRange(0, 0);
hud.add(new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xa78bfa, transparent: true, opacity: 0.85 })));
let trailLen = 0;

// ---------- obstacles + proximity haptics ----------
// Obstacles come from obstacles.json (robot base frame, metres), re-read every second so a camera / depth
// pipeline can just rewrite that file. Shapes: {"type":"plane","z":..} (horizontal), {"type":"sphere","c":[x,y,z],"r":..},
// {"type":"box","c":[x,y,z],"h":[hx,hy,hz]} (axis-aligned, half sizes). Optional "name".
const PROX = { warn: 0.10, near: 0.05, hit: 0.02 };   // metres
const BODY_R = 0.025;                                    // gripper / wrist radius treated as a ball
let obstacles = [{ type: 'plane', z: TABLE_Z, name: 'table' }];
const obsGroup = new THREE.Group(); hud.add(obsGroup);
const obsMeshes = [];
function buildObstacles() {
  obsGroup.clear(); obsMeshes.length = 0;
  for (const o of obstacles) {
    let m = null;
    if (o.type === 'sphere') { m = new THREE.Mesh(new THREE.SphereGeometry(o.r, 24, 16), glow(GREEN, 0.18)); m.position.fromArray(o.c); }
    else if (o.type === 'box') { m = new THREE.Mesh(new THREE.BoxGeometry(2 * o.h[0], 2 * o.h[1], 2 * o.h[2]), glow(GREEN, 0.18)); m.position.fromArray(o.c); }
    if (m) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: GREEN, transparent: true, opacity: 0.8 }));
      m.add(edges); obsGroup.add(m);
    }
    obsMeshes.push(m);
  }
}
buildObstacles();
// live depth voxels (served by sim/serve.py from the hub depth channel): instanced cubes, updated in place
const MAX_PTS = 600;
const ptsMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false }), MAX_PTS);
ptsMesh.count = 0; ptsMesh.frustumCulled = false; hud.add(ptsMesh);
let depthPts = [], depthR = 0.015, depthInfo = null;
const pm = new THREE.Matrix4(), pc = new THREE.Color();
function setDepth(points) {
  depthPts = points && Array.isArray(points.p) ? points.p.slice(0, MAX_PTS) : [];
  depthR = points && points.r ? points.r : 0.015;
  depthInfo = points ? points.status : null;
  ptsMesh.count = depthPts.length;
  depthPts.forEach((c, i) => {
    pm.makeScale(depthR * 1.8, depthR * 1.8, depthR * 1.8).setPosition(c[0], c[1], c[2]);
    ptsMesh.setMatrixAt(i, pm);
    ptsMesh.setColorAt(i, pc.setHex(GREEN));
  });
  ptsMesh.instanceMatrix.needsUpdate = true;
  if (ptsMesh.instanceColor) ptsMesh.instanceColor.needsUpdate = true;
}
// environment mesh (height map from the depth camera, coloured by the camera RGB)
let envMesh = null, envSig = '';
function setEnvMesh(m) {
  if (!m || !m.nx) { if (envMesh) envMesh.visible = false; return; }
  const sig = `${m.nx}x${m.ny}`;
  if (sig !== envSig) {
    if (envMesh) { hud.remove(envMesh); envMesh.geometry.dispose(); }
    const geo = new THREE.BufferGeometry(), n = m.nx * m.ny, idx = [];
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    for (let i = 0; i < m.nx - 1; i++) for (let j = 0; j < m.ny - 1; j++) {
      const a = i * m.ny + j, b = a + 1, c = a + m.ny, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    geo.setIndex(idx);
    envMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
    envMesh.add(new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0.12 })));
    envMesh.frustumCulled = false; hud.add(envMesh); envSig = sig;
  }
  const pos = envMesh.geometry.attributes.position, col = envMesh.geometry.attributes.color;
  for (let i = 0; i < m.nx; i++) for (let j = 0; j < m.ny; j++) {
    const k = i * m.ny + j, z = m.z[k];
    pos.setXYZ(k, m.x0 + (i + 0.5) * m.cell, m.y0 + (j + 0.5) * m.cell, z == null ? TABLE_Z : z);
    if (z == null) col.setXYZ(k, 0.08, 0.1, 0.14);
    else { pc.setHex(m.c[k]); col.setXYZ(k, pc.r, pc.g, pc.b); }
  }
  pos.needsUpdate = col.needsUpdate = true;
  envMesh.children[0].geometry.dispose();
  envMesh.children[0].geometry = new THREE.WireframeGeometry(envMesh.geometry);
  envMesh.visible = true;
}

// grasp target (e.g. the cider): detected by sim/depth.py, shown as a cylinder asset, NOT an obstacle.
// Close the gripper around it to pick it up in the sim; open to put it down (it drops to the table).
// Once picked up, the sim owns its pose; the live detection stays visible as a faint ring.
const CAN_HOME = [0.27, -0.05];   // where the can sits before the depth camera finds it (?can=0 hides it)
const OBJ = { det: null, pos: params.get('can') === '0' ? null : [CAN_HOME[0], CAN_HOME[1], TABLE_Z], r: CAN.r, h: CAN.h,
  name: CAN.name, held: false, off: null, owned: false, vz: 0 };
const objGroup = new THREE.Group(); objGroup.visible = false; hud.add(objGroup);
const can = makeCan(); objGroup.add(can.group);
const objRing = arcMesh(1, 0.04, 2 * Math.PI, CYAN, 0.9); objGroup.add(objRing);
const objLabel = label('TARGET', { size: 0.018, color: '#86efac' }); objGroup.add(objLabel);
const detRing = arcMesh(1, 0.03, 2 * Math.PI, 0x86efac, 0.35); detRing.visible = false; hud.add(detRing);
window.__obj = { OBJ, update: (...a) => updateObject(...a) };   // debug hook
function setTarget(t) {
  OBJ.det = t || null;
  detRing.visible = !!t && OBJ.owned;
  if (t) { detRing.position.set(t.c[0], t.c[1], TABLE_Z + 0.003); detRing.scale.setScalar(t.r + 0.01); }
  if (!t || OBJ.owned) return;
  OBJ.pos = [t.c[0], t.c[1], TABLE_Z];   // known can size; only the position comes from depth
}
function updateObject(dt, tcpPos, gripNow, engaged) {
  if (!OBJ.pos) { objGroup.visible = false; return; }
  const closed = gripNow < 0.5, wasClosed = OBJ.lastGrip !== undefined && OBJ.lastGrip < 0.5;
  const dxy = Math.hypot(tcpPos[0] - OBJ.pos[0], tcpPos[1] - OBJ.pos[1]);
  const inZ = tcpPos[2] > OBJ.pos[2] - 0.01 && tcpPos[2] < OBJ.pos[2] + OBJ.h + 0.02;
  const graspable = !OBJ.held && dxy < OBJ.r + 0.02 && inZ;
  if (closed && !wasClosed && graspable) {
    OBJ.held = true; OBJ.owned = true;
    OBJ.off = [OBJ.pos[0] - tcpPos[0], OBJ.pos[1] - tcpPos[1], OBJ.pos[2] - tcpPos[2]];
    pulse('right', 1.0, 90);
  } else if (OBJ.held && !closed) {
    OBJ.held = false; OBJ.vz = 0; pulse('right', 0.4, 40);
  }
  if (OBJ.held) {
    OBJ.pos = OBJ.off.map((v, i) => tcpPos[i] + v);
    if (OBJ.pos[2] < TABLE_Z) OBJ.pos[2] = TABLE_Z;
  } else if (OBJ.pos[2] > TABLE_Z) {   // released: fall to the table
    OBJ.vz -= 9.8 * dt; OBJ.pos[2] = Math.max(TABLE_Z, OBJ.pos[2] + OBJ.vz * dt);
  }
  OBJ.lastGrip = gripNow;
  objGroup.visible = true;
  objGroup.position.set(OBJ.pos[0], OBJ.pos[1], OBJ.pos[2]);
  objRing.scale.setScalar(OBJ.r + 0.012); objRing.position.z = 0.003;
  const ringCol = OBJ.held ? CYAN : graspable ? GREEN : 0x86efac;
  objRing.material.color.setHex(ringCol); objRing.material.opacity = graspable || OBJ.held ? 0.95 : 0.5;
  can.highlight(graspable && !OBJ.held);
  objLabel.position.set(0, 0, OBJ.h + 0.035);
  const nm = (OBJ.name || 'object').toUpperCase();
  objLabel.userData.set(OBJ.held ? `HOLDING ${nm}` : graspable ? `${nm} · close grip` : `TARGET ${nm}`, OBJ.held ? '#7dd3fc' : '#86efac');
}

let obsSig = '';
async function pollObstacles() {
  try {
    const r = await fetch('obstacles.json', { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json();
      const list = Array.isArray(j) ? j : j.obstacles;
      const sig = JSON.stringify(list);
      if (Array.isArray(list) && sig !== obsSig) { obsSig = sig; obstacles = list; buildObstacles(); }
      setDepth(j.points);
      setEnvMesh(j.points && j.points.mesh); setTarget(j.points && j.points.target);
    }
  } catch (e) { /* keep the last good data */ }
}
pollObstacles(); setInterval(pollObstacles, 250);

function closest(o, p) {   // closest point on obstacle o to p, and signed distance
  if (o.type === 'plane') return { q: [p[0], p[1], o.z], d: p[2] - o.z };
  if (o.type === 'sphere') {
    const v = [p[0] - o.c[0], p[1] - o.c[1], p[2] - o.c[2]], n = Math.hypot(...v) || 1e-9;
    return { q: v.map((x, i) => o.c[i] + x * o.r / n), d: n - o.r };
  }
  if (o.type === 'box') {
    const q = p.map((x, i) => Math.min(o.c[i] + o.h[i], Math.max(o.c[i] - o.h[i], x)));
    const out = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (out > 0) return { q, d: out };
    const inside = Math.min(...p.map((x, i) => o.h[i] - Math.abs(x - o.c[i])));
    return { q: p, d: -inside };
  }
  return { q: p, d: Infinity };
}

// proximity visuals: line + distance label to the nearest obstacle, warning halo on the gripper
const proxGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const proxLine = new THREE.Line(proxGeo, new THREE.LineBasicMaterial({ color: AMBER, transparent: true, opacity: 0.95 }));
hud.add(proxLine);
const proxLabel = label('', { size: 0.018 }); hud.add(proxLabel);
const proxHalo = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), glow(AMBER, 0.12)); hud.add(proxHalo);
const proxSpot = arcMesh(0.02, 0.002, 2 * Math.PI, AMBER, 0.9); hud.add(proxSpot);
let proxState = { d: Infinity, level: 0 }, lastBuzz = 0;

function proximity(qq, extra) {
  const { links, tcp } = fk(arm, qq);
  const pts = [[tcp[12], tcp[13], tcp[14]], [links[5][12], links[5][13], links[5][14]], [links[4][12], links[4][13], links[4][14]]];
  if (extra) pts.push(extra);
  let best = { d: Infinity };
  obstacles.forEach((o, k) => {
    for (const p of pts) {
      const c = closest(o, p), d = c.d - BODY_R;
      if (d < best.d) best = { d, p, q: c.q, k };
    }
  });
  depthPts.forEach((c, i) => {   // voxel centres as small balls
    for (const p of pts) {
      const d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - depthR - BODY_R;
      if (d < best.d) best = { d, p, q: c, k: -1, i };
    }
  });
  return best;
}
function updateProximity(qq, engaged) {
  const target = viz && viz.engaged ? simTarget : null;
  const b = proximity(qq, target);
  const level = b.d < PROX.hit ? 3 : b.d < PROX.near ? 2 : b.d < PROX.warn ? 1 : 0;
  proxState = { d: b.d, level, name: b.k === -1 ? 'depth' : b.k !== undefined ? (obstacles[b.k].name || obstacles[b.k].type) : '' };
  if (depthPts.length) {   // tint the depth voxels by their own gap to the gripper tip
    const tip = fk(arm, qq).tcp;
    depthPts.forEach((c, i) => {
      const d = Math.hypot(tip[12] - c[0], tip[13] - c[1], tip[14] - c[2]) - depthR - BODY_R;
      ptsMesh.setColorAt(i, pc.setHex(d < PROX.hit ? RED : d < PROX.near ? 0xfb923c : d < PROX.warn ? AMBER : GREEN));
    });
    if (ptsMesh.instanceColor) ptsMesh.instanceColor.needsUpdate = true;
  }
  const col = [GREEN, AMBER, 0xfb923c, RED][level];
  obsMeshes.forEach((m, k) => {
    if (!m) return;
    const near = k === b.k ? col : GREEN;
    m.material.color.setHex(near); m.material.opacity = k === b.k && level ? 0.32 : 0.15;
    m.children[0].material.color.setHex(near);
  });
  const show = level > 0;
  proxLine.visible = proxLabel.visible = proxHalo.visible = proxSpot.visible = show;
  if (show) {
    proxGeo.attributes.position.setXYZ(0, ...b.p); proxGeo.attributes.position.setXYZ(1, ...b.q); proxGeo.attributes.position.needsUpdate = true;
    proxLine.material.color.setHex(col);
    proxLabel.position.set((b.p[0] + b.q[0]) / 2, (b.p[1] + b.q[1]) / 2, (b.p[2] + b.q[2]) / 2 + 0.03);
    proxLabel.userData.set(`${proxState.name} ${Math.max(0, b.d * 100).toFixed(1)} cm`, '#' + col.toString(16).padStart(6, '0'));
    proxHalo.position.fromArray(b.p); proxHalo.scale.setScalar(BODY_R + 0.015 + 0.01 * level);
    proxHalo.material.color.setHex(col); proxHalo.material.opacity = 0.08 + 0.08 * level;
    proxSpot.position.fromArray(b.q); proxSpot.material.color.setHex(col);
    const ob = b.k >= 0 ? obstacles[b.k] : { type: 'points' };
    proxSpot.rotation.set(0, 0, 0);
    if (ob && ob.type !== 'plane') proxSpot.lookAt(proxSpot.parent.localToWorld(new THREE.Vector3(...b.p)));
  }
  // haptics: only while following (clutch on); stronger and faster as the gap closes
  const now = performance.now();
  if (engaged && level > 0) {
    const [period, strength, ms] = [[0, 0, 0], [260, 0.25, 30], [120, 0.6, 45], [60, 1.0, 60]][level];
    if (now - lastBuzz >= period) { pulse('right', strength, ms); lastBuzz = now; }
  }
}

// status beacons (billboard, right side of the robot)
const beacons = new THREE.Group(); beacons.position.set(0.05, -0.3, 0.28); hud.add(beacons);
const title = label('reBot B601-DM · SIM', { size: 0.02, color: '#7dd3fc' }); title.position.set(0, 0.1, 0); beacons.add(title);
const BEACONS = ['LINK', 'CLUTCH', 'GRIP', 'ALIGN', 'NEAR', 'DEPTH'].map((name, k) => {
  const g = new THREE.Group(); g.position.set(0, 0.055 - k * 0.035, 0);   // billboard: layout in local x/y
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.008, 20, 14), glow(GREY, 0.95));
  orb.position.x = -0.075;
  const halo = arcMesh(0.013, 0.0012, 2 * Math.PI, GREY, 0.5); halo.position.copy(orb.position);
  const lab = label(name, { size: 0.02 }); lab.position.x = 0.01;
  g.add(orb, halo, lab); beacons.add(g);
  return { orb, halo, lab, name };
});
const setBeacon = (k, color, text) => {
  BEACONS[k].orb.material.color.setHex(color); BEACONS[k].halo.material.color.setHex(color);
  BEACONS[k].lab.userData.set(text, '#' + color.toString(16).padStart(6, '0'));
};

// wrist camera + floating panel (left side of the robot)
const camWrist = new THREE.PerspectiveCamera(75, 4 / 3, 0.005, 5);
const wristMount = new THREE.Object3D();
wristMount.position.set(0.045, 0, -0.035); wristMount.rotation.z = Math.PI / 2;
solid.L[5].add(wristMount); wristMount.add(camWrist);
const rt = new THREE.WebGLRenderTarget(384, 288, { colorSpace: THREE.SRGBColorSpace });
const SHOW_WRIST = new URLSearchParams(location.search).has('wrist');   // wrist panel off by default (?wrist to show)
const panel = new THREE.Group(); panel.position.set(0.05, 0.32, 0.3); panel.visible = SHOW_WRIST; hud.add(panel);
const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.15), new THREE.MeshBasicMaterial({ map: rt.texture }));
const frameM = new THREE.Mesh(new THREE.PlaneGeometry(0.212, 0.162), glow(CYAN, 0.35)); frameM.position.z = -0.001;
const wl = label('WRIST CAM', { size: 0.016, color: '#7dd3fc' }); wl.position.set(0, 0.095, 0);
panel.add(frameM, screen, wl);

const billboards = [panel, beacons];
const camPos = new THREE.Vector3();

// ---------- teleop link (same messages as teleop/web/index.html) ----------
let ws = null, viz = null, vizAt = 0, sent = 0, lastRateT = performance.now();
function connect() {
  ws = new WebSocket(`wss://${TELEOP}/ws`);
  ws.onopen = () => { lines.ws = `teleop: connected wss://${TELEOP}`; render2d(); };
  ws.onclose = () => { lines.ws = `teleop: disconnected, retrying (open https://${TELEOP} once to accept the certificate)`; render2d(); setTimeout(connect, 1000); };
  ws.onerror = () => {};
  ws.onmessage = ev => { try { const m = JSON.parse(ev.data); if (m.type === 'viz') { viz = m; vizAt = performance.now(); } } catch (e) {} };
}
const round = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n;
function readController(source, frame, refSpace) {
  const space = source.gripSpace || source.targetRaySpace;
  const pose = space ? frame.getPose(space, refSpace) : null;
  const gp = source.gamepad;
  const btn = i => (gp && gp.buttons[i]) ? round(gp.buttons[i].value, 3) : 0;
  const pressed = i => !!(gp && gp.buttons[i] && gp.buttons[i].pressed);
  return {
    input: 'controller', tracked: !!pose && !pose.emulatedPosition,
    pos: pose ? [round(pose.transform.position.x), round(pose.transform.position.y), round(pose.transform.position.z)] : null,
    quat: pose ? [round(pose.transform.orientation.x), round(pose.transform.orientation.y),
                  round(pose.transform.orientation.z), round(pose.transform.orientation.w)] : null,
    trigger: btn(0), grip: btn(1),
    thumbstick: gp && gp.axes.length >= 4 ? [round(gp.axes[2], 3), round(gp.axes[3], 3)] : [0, 0],
    a: pressed(4), b: pressed(5), stick_click: pressed(3),
    pressed_ids: gp ? gp.buttons.flatMap((b, i) => b.pressed ? [i] : []) : [],
    touched_ids: gp ? gp.buttons.flatMap((b, i) => b.touched ? [i] : []) : [],
  };
}
const PINCH_OPEN_M = 0.08, PINCH_CLOSED_M = 0.015, CURL_OPEN_RATIO = 1.9, CURL_FIST_RATIO = 1.1;
const clamp01 = v => Math.min(1, Math.max(0, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const LOST_HAND = { input: 'hand', tracked: false, pos: null, quat: null, trigger: 0, grip: 0, thumbstick: [0, 0], a: false, b: false, stick_click: false };
function readHand(source, frame, refSpace) {
  const joint = name => { const s = source.hand.get(name); const p = s ? frame.getJointPose(s, refSpace) : null; return p ? p.transform : null; };
  const wrist = joint('wrist'), thumb = joint('thumb-tip'), index = joint('index-finger-tip'), knuckle = joint('middle-finger-phalanx-proximal');
  const tips = ['middle-finger-tip', 'ring-finger-tip', 'pinky-finger-tip'].map(joint);
  if (!wrist || !thumb || !index || !knuckle || tips.some(t => !t)) return LOST_HAND;
  const pinchM = dist(thumb.position, index.position), palm = dist(wrist.position, knuckle.position);
  const curlRatio = tips.reduce((s, t) => s + dist(t.position, wrist.position), 0) / tips.length / palm;
  if (!(palm > 0.02) || !Number.isFinite(curlRatio)) return LOST_HAND;
  const p = wrist.position, o = wrist.orientation;
  return {
    input: 'hand', tracked: true, pos: [round(p.x), round(p.y), round(p.z)], quat: [round(o.x), round(o.y), round(o.z), round(o.w)],
    trigger: round(clamp01((PINCH_OPEN_M - pinchM) / (PINCH_OPEN_M - PINCH_CLOSED_M)), 3),
    grip: round(clamp01((CURL_OPEN_RATIO - curlRatio) / (CURL_OPEN_RATIO - CURL_FIST_RATIO)), 3),
    pinch_m: round(pinchM, 4), curl_ratio: round(curlRatio, 3), thumbstick: [0, 0], a: false, b: false, stick_click: false,
  };
}
function sendPose(frame, t) {
  const refSpace = renderer.xr.getReferenceSpace();
  const session = renderer.xr.getSession();
  if (!frame || !refSpace || !session) return;
  const msg = { type: 'pose', t_client: t, right: null, left: null };
  const head = frame.getViewerPose(refSpace);
  if (head) {
    const p = head.transform.position, o = head.transform.orientation;
    msg.head = { pos: [round(p.x), round(p.y), round(p.z)], quat: [round(o.x), round(o.y), round(o.z), round(o.w)] };
  }
  for (const s of session.inputSources) {
    if (s.handedness === 'right' || s.handedness === 'left') msg[s.handedness] = s.hand ? readHand(s, frame, refSpace) : readController(s, frame, refSpace);
  }
  if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(msg)); sent++; }
}
function pulse(hand, strength, ms) {
  const s = renderer.xr.getSession();
  if (!s) return;
  for (const src of s.inputSources) {
    const h = src.gamepad && src.gamepad.hapticActuators && src.gamepad.hapticActuators[0];
    if (src.handedness === hand && h) h.pulse(strength, ms).catch(() => {});
  }
}

// ---------- per-frame update ----------
let clutchAnchor = null, simTarget = null;
const quatYaw = qq => 2 * Math.atan2(qq[2], qq[3]);   // yaw of a top-down target quat (drot is yaw-only)
function clampWorkspace(p) {   // keep the sim target where the arm can reach it top-down
  // measured with kin.js: top-down reachable for r 0.15..0.36 m and z up to ~0.15 m (0.12 near the ends)
  const r = Math.hypot(p[0], p[1]), rc = Math.min(0.36, Math.max(0.15, r)), k = r > 1e-6 ? rc / r : 1;
  const zMax = rc < 0.18 || rc > 0.33 ? 0.12 : 0.15;
  return [r > 1e-6 ? p[0] * k : 0.15, p[1] * k, Math.min(zMax, Math.max(TABLE_Z + 0.015, p[2]))];
}
let lastT = performance.now(), wasEngaged = false, lastGrip = null, frameNo = 0;
const v3 = new THREE.Vector3();

function update(dt) {
  const live = viz && performance.now() - vizAt < 1000;
  if (viz) {
    basePos.fromArray(viz.base.pos); baseQuat.fromArray(viz.base.quat); setBase();
    const tg = viz.target;
    // The server's target keeps accumulating across clutches (it has no robot state to re-anchor to), so use
    // only its motion during this clutch: anchor to the sim tool point at clutch-on, add the delta, clamp to
    // the reachable workspace. Same idea as the robot side re-anchoring to the measured pose.
    if (viz.engaged) {
      if (!clutchAnchor) {
        const tp0 = tcpPose(arm, q);
        clutchAnchor = { pos0: tg.pos.slice(), yaw0: quatYaw(tg.quat), simPos: tp0.pos, simYaw: tp0.yaw };
      }
      const a = clutchAnchor;
      simTarget = clampWorkspace(a.simPos.map((v, i) => v + tg.pos[i] - a.pos0[i]));
      const sol = ik(arm, qCmd, simTarget, topDown(a.simYaw + quatYaw(tg.quat) - a.yaw0), { iters: 10 });
      qCmd = sol.q; ikErr = sol.posErr;
    } else {
      clutchAnchor = null; ikErr = 0;
      simTarget = tcpPose(arm, q).pos;
    }
    if (tg.gripper !== null && tg.gripper !== undefined) grip = tg.gripper;
    target.position.fromArray(simTarget);
    if (viz.actual) {
      qReal = ik(arm, qReal, viz.actual.pos, targetR(viz.actual.quat), { iters: 10 }).q;
      ghostRoot.visible = true; poseArm(ghost, qReal, viz.actual.gripper ?? grip);
    } else ghostRoot.visible = false;
    if (viz.engaged !== wasEngaged) { pulse('right', viz.engaged ? 0.8 : 0.4, viz.engaged ? 60 : 30); wasEngaged = viz.engaged; }
    if (lastGrip !== null && grip !== lastGrip) pulse('right', 0.5, 25);
    lastGrip = grip;
  }
  const step = JOINT_SPEED * dt;
  for (let i = 0; i < 6; i++) q[i] += Math.max(-step, Math.min(step, qCmd[i] - q[i]));
  poseArm(solid, q, grip);

  // dials
  dials.forEach((d, i) => {
    d.needle.rotation.z = SIGN[i] * q[i];
    const m = Math.min(q[i] - d.lo, d.hi - q[i]);
    d.bar.material.color.setHex(m < 0.15 ? RED : m < 0.4 ? AMBER : GREEN);
  });

  // tcp rings, target marker, trail
  const tp = tcpPose(arm, q);
  tcpGroup.position.fromArray(tp.pos);
  const engaged = !!(viz && viz.engaged);
  clutchRing.material.color.setHex(engaged ? CYAN : GREY);
  clutchRing.material.opacity = engaged ? 0.95 : 0.45;
  clutchRing.rotation.z += dt * (engaged ? 2.5 : 0.4);
  if (gripArc.userData.g !== grip) {
    gripArc.userData.g = grip;
    gripArc.geometry.dispose();
    gripArc.geometry = new THREE.TorusGeometry(0.056, 0.004, 8, 48, Math.max(0.05, grip * 2 * Math.PI));
  }
  gripLabel.userData.set(viz && viz.target.gripper == null ? 'GRIP —' : `GRIP ${Math.round(grip * 100)}%`);
  const t = target.position;
  dropGeo.attributes.position.setXYZ(0, t.x, t.y, t.z); dropGeo.attributes.position.setXYZ(1, t.x, t.y, TABLE_Z);
  dropGeo.attributes.position.needsUpdate = true; drop.computeLineDistances();
  shadowDot.position.set(t.x, t.y, TABLE_Z + 0.002);
  target.visible = drop.visible = shadowDot.visible = engaged;
  if (engaged) {
    const arr = trailGeo.attributes.position.array;
    if (trailLen === TRAIL) arr.copyWithin(0, 3); else trailLen++;
    arr.set(tp.pos, (trailLen - 1) * 3);
    trailGeo.setDrawRange(0, trailLen); trailGeo.attributes.position.needsUpdate = true;
  }

  updateObject(dt, tp.pos, grip, engaged);
  updateProximity(q, engaged);

  // beacons
  setBeacon(0, live ? GREEN : ws && ws.readyState === WebSocket.OPEN ? AMBER : RED, live ? `LINK ${viz.robot || 'ok'}`.slice(0, 18) : 'LINK —');
  setBeacon(1, engaged ? CYAN : GREY, engaged ? 'CLUTCH ON' : 'CLUTCH off');
  setBeacon(2, grip > 0.5 ? GREEN : AMBER, viz && viz.target.gripper == null ? 'GRIP —' : grip > 0.5 ? 'GRIP OPEN' : 'GRIP CLOSED');
  setBeacon(3, viz && viz.calibrated ? GREEN : AMBER, viz && viz.calibrated ? 'ALIGNED' : 'ALIGN: left X');
  setBeacon(4, [GREEN, AMBER, 0xfb923c, RED][proxState.level], proxState.level ? `NEAR ${Math.max(0, proxState.d * 100).toFixed(0)}cm` : 'CLEAR');
  const di = depthInfo;
  setBeacon(5, di && di.connected && di.calibrated && depthPts.length ? GREEN : di && di.connected ? AMBER : GREY,
    !di ? 'DEPTH off' : !di.connected ? 'DEPTH no hub' : !di.calibrated ? 'DEPTH no calib' : di.frames && depthPts.length ? `DEPTH ${depthPts.length} vox` : 'DEPTH waiting');
  title.userData.set(ikErr > 0.005 ? `IK out of reach ${(ikErr * 1000).toFixed(0)} mm` : 'reBot B601-DM · SIM', ikErr > 0.005 ? '#fbbf24' : '#7dd3fc');
}

function renderWrist() {
  const vis = [panel.visible, hud.visible];
  panel.visible = false;
  const xrOn = renderer.xr.enabled;
  renderer.xr.enabled = false;
  const prev = renderer.getRenderTarget();
  const bg = scene.background; scene.background = new THREE.Color(0x0b0e13);
  renderer.setRenderTarget(rt);
  renderer.render(scene, camWrist);
  renderer.setRenderTarget(prev);
  scene.background = bg;
  renderer.xr.enabled = xrOn;
  panel.visible = vis[0];
}

renderer.setAnimationLoop((time, frame) => {
  const now = performance.now(), dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (frame) sendPose(frame, time);
  update(dt);
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camDesk;
  cam.getWorldPosition(camPos);
  for (const b of billboards) b.lookAt(camPos);
  if (SHOW_WRIST && frameNo++ % 2 === 0) renderWrist();
  renderer.render(scene, camDesk);
  if (now - lastRateT > 1000) {
    lines.rate = `send ${sent} Hz | viz ${viz ? (now - vizAt < 1000 ? 'live' : 'stale') : 'none'}`;
    sent = 0; lastRateT = now; render2d();
  }
});

// ---------- enter AR ----------
async function enterAR() {
  const session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] });
  scene.background = null;
  await renderer.xr.setSession(session);
  if (!ws) connect();
  lines.xr = 'xr: immersive-ar'; render2d();
  session.addEventListener('end', () => { scene.background = new THREE.Color(0x0b0e13); lines.xr = 'xr: ended'; render2d(); });
}
(async () => {
  if (!navigator.xr) { lines.xr = 'xr: WebXR not available (desktop preview only)'; render2d(); return; }
  const ok = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
  $('ar').disabled = !ok;
  $('ar').onclick = () => enterAR().catch(e => { lines.xr = 'xr error: ' + e; render2d(); });
  lines.xr = `xr: ${ok ? 'ready' : 'immersive-ar not supported (desktop preview)'}`; render2d();
})();
render2d();
window.__sim = { renderer, scene, robotRoot, camPos, basePos, get viz() { return viz; }, get q() { return q; } };
