// Teleop sim: B601-DM (Seeed meshes via Dream's rebot.glb) driven by the teleop stream from sim/serve.py.
// One renderer, three scissored viewports (3rd person, operator head, wrist), a dashboard and a timeline.
// World frame = robot base frame: +x forward, +y left, +z up, metres.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { makeArm, ik, topDown, tcpPose } from './kin.js';

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const $ = id => document.getElementById(id);
const DEG = 180 / Math.PI;

// Where the robot base sits in the Quest frame. Placed per session from the first head pose: the operator
// stands HEAD_TO_BASE behind/above the base, facing +x like the robot.
const BASE_IN_QUEST = new THREE.Vector3(0.45, 0.0, 0.78);
const HEAD_TO_BASE = new THREE.Vector3(0.5, 0.0, -0.5);
let basePlaced = false;
const TABLE_Z = -0.045;           // table top in the base frame (base_link is 45 mm above the plate)
const JOINT_SPEED = 2.5;          // rad/s cap on the sim arm, like a real servo loop

// ---------- renderer & scene ----------
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setScissorTest(true);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.fog = new THREE.Fog(0x0c0f14, 3.5, 9);

const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(0.9, -0.8, 1.8);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -0.8, right: 0.8, top: 0.8, bottom: -0.8, near: 0.1, far: 5 });
key.shadow.bias = -0.0004;
key.shadow.radius = 4;
scene.add(key, new THREE.HemisphereLight(0xcfe4ff, 0x1a1f28, 0.55));

// floor + table
const floorZ = TABLE_Z - 0.75;
const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 64), new THREE.MeshStandardMaterial({ color: 0x10141b, roughness: 0.95 }));
floor.position.z = floorZ;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(8, 80, 0x2a3442, 0x1a212b);
grid.rotation.x = Math.PI / 2;
grid.position.z = floorZ + 0.001;
grid.material.transparent = true; grid.material.opacity = 0.6;
scene.add(grid);

const table = new THREE.Group();
const top = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 0.03),
  new THREE.MeshPhysicalMaterial({ color: 0xe9e4da, roughness: 0.55, clearcoat: 0.3, clearcoatRoughness: 0.4 }));
top.position.set(0.25, 0, TABLE_Z - 0.015);
top.receiveShadow = true; top.castShadow = true;
table.add(top);
const legMat = new THREE.MeshStandardMaterial({ color: 0x2b313b, metalness: 0.6, roughness: 0.4 });
for (const [x, y] of [[-0.27, -0.42], [-0.27, 0.42], [0.77, -0.42], [0.77, 0.42]]) {
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.72, 16), legMat);
  leg.rotation.x = Math.PI / 2; leg.position.set(x, y, TABLE_Z - 0.03 - 0.36); leg.castShadow = true;
  table.add(leg);
}
// table grid marks (10 cm) to read distances in the views
const marks = new THREE.GridHelper(0.9, 9, 0xc8c2b6, 0xd6d0c4);
marks.rotation.x = Math.PI / 2; marks.position.set(0.3, 0, TABLE_Z + 0.0006);
marks.material.transparent = true; marks.material.opacity = 0.55;
table.add(marks);
scene.add(table);

// task props: three colour bowls and six rolled gloves
const COLORS = { red: 0xe5484d, green: 0x30b56b, blue: 0x3b82f6 };
const bowlProfile = [];
for (let i = 0; i <= 12; i++) { const a = i / 12 * Math.PI / 2; bowlProfile.push(new THREE.Vector2(0.02 + 0.055 * Math.sin(a), 0.045 * (1 - Math.cos(a)))); }
[['red', 0.42, 0.2], ['green', 0.45, 0.0], ['blue', 0.42, -0.2]].forEach(([c, x, y]) => {
  const bowl = new THREE.Mesh(new THREE.LatheGeometry(bowlProfile, 48),
    new THREE.MeshPhysicalMaterial({ color: COLORS[c], roughness: 0.35, clearcoat: 0.6, side: THREE.DoubleSide }));
  bowl.rotation.x = Math.PI / 2; bowl.position.set(x, y, TABLE_Z); bowl.castShadow = bowl.receiveShadow = true;
  scene.add(bowl);
});
[['red', 0.22, 0.12, 0.4], ['red', 0.3, -0.05, -0.3], ['green', 0.25, 0.25, 1.1], ['green', 0.18, -0.2, 0.2], ['blue', 0.32, 0.1, -0.8], ['blue', 0.2, 0.02, 1.4]]
  .forEach(([c, x, y, yaw]) => {
    const glove = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.05, 6, 16),
      new THREE.MeshStandardMaterial({ color: COLORS[c], roughness: 0.85 }));
    glove.rotation.set(0, 0, yaw); glove.rotateX(Math.PI / 2); glove.rotateZ(Math.PI / 2);
    glove.position.set(x, y, TABLE_Z + 0.018); glove.castShadow = true;
    scene.add(glove);
  });

// command target marker (cyan): ring + approach line
const targetMarker = new THREE.Group();
const tMat = new THREE.MeshBasicMaterial({ color: 0x39d0ff, transparent: true, opacity: 0.85, depthTest: false });
const ring = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0025, 8, 40), tMat); targetMarker.add(ring);
const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.004, 0.004), tMat); targetMarker.add(jaw);
const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0015, 0.0015, 0.08, 8), tMat);
stem.rotation.x = Math.PI / 2; stem.position.z = 0.04; targetMarker.add(stem);
targetMarker.renderOrder = 10; targetMarker.traverse(o => { o.renderOrder = 10; });
scene.add(targetMarker);

// TCP path trail
const TRAIL_N = 900;
const trailPos = new Float32Array(TRAIL_N * 3), trailCol = new Float32Array(TRAIL_N * 3);
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 }));
trail.frustumCulled = false;
scene.add(trail);
let trailLen = 0;
function pushTrail(p, clutch) {
  if (trailLen === TRAIL_N) { trailPos.copyWithin(0, 3); trailCol.copyWithin(0, 3); trailLen--; }
  trailPos.set([p.x, p.y, p.z], trailLen * 3);
  const c = clutch ? [0.71, 0.55, 1.0] : [0.35, 0.38, 0.45];
  trailCol.set(c, trailLen * 3);
  trailLen++;
  trailGeo.setDrawRange(0, trailLen);
  trailGeo.attributes.position.needsUpdate = trailGeo.attributes.color.needsUpdate = true;
}

// operator marker (head + controller) for the 3rd-person view
const operator = new THREE.Group();
const headMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.17, 0.08), new THREE.MeshStandardMaterial({ color: 0xf2f4f7, roughness: 0.4 }));
headMesh.position.z = 0;  // camera-local: box centred on the eyes
const visor = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.15, 0.012), new THREE.MeshStandardMaterial({ color: 0x0b0e13, roughness: 0.2, metalness: 0.5 }));
visor.position.set(0, 0, -0.045);
const headRig = new THREE.Group(); headRig.add(headMesh, visor);
operator.add(headRig);
const ctrlMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.07, 6, 12), new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.5 }));
operator.add(ctrlMesh);
operator.visible = false;
scene.add(operator);

// ---------- cameras & viewports ----------
const camMain = new THREE.PerspectiveCamera(40, 1, 0.01, 30);
camMain.position.set(1.35, -1.05, 0.85);
const controls = new OrbitControls(camMain, $('viewMain'));
controls.target.set(0.22, 0, 0.08);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.update();

const camHead = new THREE.PerspectiveCamera(80, 1, 0.02, 20);
camHead.position.set(-0.45, 0, 0.85);
camHead.lookAt(0.3, 0, 0);
const camWrist = new THREE.PerspectiveCamera(78, 1, 0.005, 10);

const VIEWS = {
  iso: [new THREE.Vector3(1.35, -1.05, 0.85), new THREE.Vector3(0.22, 0, 0.08)],
  front: [new THREE.Vector3(1.75, 0, 0.35), new THREE.Vector3(0.22, 0, 0.1)],
  top: [new THREE.Vector3(0.25, 0.0001, 1.9), new THREE.Vector3(0.25, 0, 0)],
  side: [new THREE.Vector3(0.25, -1.8, 0.3), new THREE.Vector3(0.25, 0, 0.1)],
};
let follow = false, viewAnim = null;
document.querySelectorAll('.viewcube button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.viewcube button').forEach(x => x.classList.toggle('on', x === b));
  follow = b.dataset.view === 'follow';
  if (!follow) viewAnim = { from: [camMain.position.clone(), controls.target.clone()], to: VIEWS[b.dataset.view], t: 0 };
});

// ---------- robot ----------
let arm = null, links = [], tips = [], tipsDef = [], wristMount = null, ghost = null;
let q = [0, -1.5, -1.2, 1.3, 0, 0], qCmd = q.slice(), grip = 1;   // grip: 0 closed .. 1 open
let ikInfo = { posErr: 0, angErr: 0 };

const kinJson = await (await fetch('assets/rebot.joints.json')).json();
arm = makeArm(kinJson);
const body = kinJson.bodies[0];
const LINK_NODES = ['link1', 'link2', 'link3', 'link4', 'link5', 'gripper'];

function startPose() {   // top-down above the table, choosing the yaw that keeps the wrist roll centred
  const cands = [Math.PI / 2, -Math.PI / 2, 0].map(y => ik(arm, [0, -1.5, -1.2, 1.3, 0, 0], [0.24, 0, 0.12], topDown(y), { iters: 60 }));
  cands.sort((a, b) => (a.posErr + Math.abs(a.q[5]) * 0.01) - (b.posErr + Math.abs(b.q[5]) * 0.01));
  return cands[0].q;
}

const gltf = await new GLTFLoader().loadAsync('assets/rebot.glb');
// three.js strips '/' from node names, so map objects to their original glTF names (traversal order is
// identical for clones, which is how the real-arm ghost finds its nodes too)
const GLTF_NAMES = [];
gltf.scene.traverse(o => {
  const a = gltf.parser.associations.get(o);
  GLTF_NAMES.push(a && a.nodes !== undefined ? gltf.parser.json.nodes[a.nodes].name : null);
});
function bindArm(root, material) {
  const byName = {};
  let i = 0;
  root.traverse(o => { const n = GLTF_NAMES[i++]; if (n) byName[n] = o; });
  const rootNode = byName['root'];
  if (rootNode) { rootNode.matrix.identity(); rootNode.matrixAutoUpdate = false; }
  const base = byName['rebot_0/base'];
  base.matrix.identity(); base.matrixAutoUpdate = false;
  if (byName['rebot_1/base']) byName['rebot_1/base'].visible = false;
  const L = LINK_NODES.map(n => byName[`rebot_0/${n}`]);
  const T = ['tip_left', 'tip_right'].map(n => byName[`rebot_0/${n}`]);
  for (const o of [...L, ...T]) o.matrixAutoUpdate = false;
  root.traverse(o => {
    if (!o.isMesh) return;
    if (material) { o.material = material; return; }
    const c = o.material.color, lum = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
    if (lum > 0.5) o.material = new THREE.MeshPhysicalMaterial({ color: 0xdfe3e8, metalness: 0.55, roughness: 0.32, clearcoat: 0.4, clearcoatRoughness: 0.3 });
    else if (c.g > c.b * 1.6 && c.g > 0.2) o.material = new THREE.MeshStandardMaterial({ color: 0xb6e33c, metalness: 0.1, roughness: 0.45, emissive: 0x1d2a00 });
    else o.material = new THREE.MeshStandardMaterial({ color: 0x16191f, metalness: 0.35, roughness: 0.55 });
    o.castShadow = o.receiveShadow = true;
  });
  return { root, L, T };
}
const solid = bindArm(gltf.scene, null);
scene.add(solid.root);
links = solid.L; tips = solid.T;
tipsDef = body.groups.find(g => g.name === 'gripper').joints.map(j => ({ o: rowMajor(j.origin), a: j.a, b: j.b }));
// real-arm ghost (only shown when the robot reports joints)
const ghostRoot = gltf.scene.clone(true);
ghost = bindArm(ghostRoot, new THREE.MeshBasicMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.28, depthWrite: false }));
ghostRoot.visible = false;
scene.add(ghostRoot);
// wrist camera rides on the gripper link, looking along the approach (-z of the gripper frame)
wristMount = new THREE.Object3D();
wristMount.position.set(0.045, 0, -0.035);
wristMount.rotation.z = Math.PI / 2;
links[5].add(wristMount);
wristMount.add(camWrist);

function rowMajor(a) { const m = new THREE.Matrix4(); m.set(...a); return m; }
const ORIG = LINK_NODES.map((_, i) => rowMajor(body.joints[`joint${i + 1}`].origin));
const SIGN = LINK_NODES.map((_, i) => body.joints[`joint${i + 1}`].sign ?? 1);
const tmp = new THREE.Matrix4();
function poseArm(set, qq, g) {
  for (let i = 0; i < 6; i++) set.L[i].matrix.copy(ORIG[i]).multiply(tmp.makeRotationZ(qq[i] * SIGN[i]));
  tipsDef.forEach((T, k) => set.T[k].matrix.copy(T.o).multiply(tmp.makeTranslation(0, 0, T.a + g * (T.b - T.a))));
}

q = startPose(); qCmd = q.slice();

// ---------- teleop state ----------
let feed = null, lastFeedAt = 0, anchor = null, scale = 1;
const events = [];                 // {t (client s), kind, label}
const series = [];                 // {t, x, y, z, clutch}
let mode = 'live';

$('scale').oninput = e => { scale = +e.target.value; $('scaleVal').textContent = scale.toFixed(2); };
$('resetArm').onclick = () => { q = startPose(); qCmd = q.slice(); anchor = null; };
$('clearTrail').onclick = () => { trailLen = 0; trailGeo.setDrawRange(0, 0); };

function applyFeed(f, dt) {
  // anchor the command to the sim arm's tool point at each clutch-on, like the robot side does
  if (f.clutch) {
    if (!anchor || anchor.id !== f.clutch_id) {
      const p = tcpPose(arm, q);
      anchor = { id: f.clutch_id, pos: p.pos, yaw: p.yaw };
    }
    const d = f.dpos || [0, 0, 0], r = f.drot || [0, 0, 0];
    const tgt = [anchor.pos[0] + d[0] * scale, anchor.pos[1] + d[1] * scale, Math.max(TABLE_Z + 0.012, anchor.pos[2] + d[2] * scale)];
    const sol = ik(arm, qCmd, tgt, topDown(anchor.yaw + r[2]), { iters: 10 });
    qCmd = sol.q; ikInfo = { ...sol, target: tgt, yaw: anchor.yaw + r[2] };
  } else {
    anchor = null;
  }
  if (f.grip !== null && f.grip !== undefined) grip = 1 - f.grip;
  // joint-speed limited follow
  const step = JOINT_SPEED * dt;
  for (let i = 0; i < 6; i++) q[i] += Math.max(-step, Math.min(step, qCmd[i] - q[i]));
}

// ---------- feed ----------
let ws = null;
function connect() {
  ws = new WebSocket(`ws://${location.host}/feed`);
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'session') {
      mode = m.mode; $('source').textContent = `${m.mode.toUpperCase()} · ${m.source}`;
      series.length = 0; events.length = 0; anchor = null; basePlaced = false;
      return;
    }
    if (m.type !== 'frame') return;
    const now = performance.now() / 1000;
    for (const e of m.events || []) {
      const label = e.type === 'episode' ? `EP ${e.state.toUpperCase()}` : e.type.toUpperCase();
      events.push({ t: now, kind: e.type === 'episode' ? e.state : e.type, label });
    }
    if (feed && feed.grip !== m.grip && m.grip !== null && m.grip !== undefined && feed.grip !== undefined) {
      events.push({ t: now, kind: 'grip', label: m.grip > 0.5 ? 'CLOSE' : 'OPEN' });
    }
    feed = m; lastFeedAt = now;
  };
  ws.onclose = () => setTimeout(connect, 1000);
}
connect();

async function loadLogs() {
  const items = await (await fetch('/api/logs')).json();
  const sel = $('logSel');
  sel.innerHTML = '<option value="">replay a session…</option>' + items.map(it => {
    const d = new Date(it.mtime * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<option value="${it.path}">${d} · ${it.duration}s · ${it.episodes} ep · ${it.name}</option>`;
  }).join('');
}
loadLogs(); setInterval(loadLogs, 10000);
$('logSel').onchange = e => {
  if (!e.target.value) return;
  ws.send(JSON.stringify({ cmd: 'replay', path: e.target.value, speed: +$('speed').value }));
  $('btnLive').classList.remove('on');
};
$('btnLive').onclick = () => { ws.send(JSON.stringify({ cmd: 'live' })); $('btnLive').classList.add('on'); $('logSel').value = ''; };

// ---------- dashboard ----------
const NAMES = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6'];
$('joints').innerHTML = NAMES.map((n, i) => `
  <div class="joint" id="j${i}"><span class="name">${n}</span>
    <div class="track"><div class="zero"></div><div class="jbar"></div><div class="knob"></div><div class="ghost"></div></div>
    <span class="val">—</span></div>`).join('');
function frac(i, v) { return (v - arm.lo[i]) / (arm.hi[i] - arm.lo[i]); }
for (let i = 0; i < 6; i++) $(`j${i}`).querySelector('.zero').style.left = `${frac(i, 0) * 100}%`;

function chip(id, text, cls) { const el = $(id); el.textContent = text; el.className = 'chip' + (id === 'chipRec' ? ' rec' : '') + (cls ? ' ' + cls : ''); }
const mm = v => (v * 1000).toFixed(0);
function updateDash(now) {
  const f = feed, stale = !f || now - lastFeedAt > 1.0;
  chip('chipMode', mode === 'replay' ? 'REPLAY' : 'LIVE', mode === 'replay' ? 'warn' : 'ok');
  chip('chipQuest', stale ? 'QUEST —' : (mode === 'live' ? `QUEST ${f.quest_hz ?? 0} Hz` : 'QUEST log'),
    stale ? 'bad' : (mode === 'live' && f.age > 1.0 ? 'warn' : 'ok'));
  chip('chipLink', f && f.link ? `LINK ${f.link.toUpperCase()}` : 'LINK —', f && f.link ? 'ok' : '');
  chip('chipInput', f && f.input ? `INPUT ${f.input.toUpperCase()}` : 'INPUT —', '');
  chip('chipClutch', f && f.clutch ? `CLUTCH #${f.clutch_id}` : 'CLUTCH', f && f.clutch ? 'on' : '');
  chip('chipGrip', f && f.grip != null ? (f.grip > 0.5 ? 'GRIP CLOSED' : 'GRIP OPEN') : 'GRIP —', '');
  chip('chipRec', 'REC', f && f.recording ? 'on' : '');

  for (let i = 0; i < 6; i++) {
    const row = $(`j${i}`), fr = frac(i, q[i]), z = frac(i, 0);
    row.querySelector('.knob').style.left = `${fr * 100}%`;
    const bar = row.querySelector(".jbar");
    bar.style.left = `${Math.min(fr, z) * 100}%`; bar.style.width = `${Math.abs(fr - z) * 100}%`;
    row.querySelector('.val').textContent = `${(q[i] * DEG).toFixed(1)}°`;
    row.classList.toggle('limit', fr < 0.02 || fr > 0.98);
    const gh = row.querySelector('.ghost');
    if (f && f.joints) { gh.style.display = 'block'; gh.style.left = `${frac(i, f.joints[i]) * 100}%`; } else gh.style.display = 'none';
  }
  $('gripFill').style.width = `${grip * 100}%`;
  $('gripVal').textContent = `${grip > 0.5 ? 'OPEN' : 'CLOSED'} · ${(grip * 100).toFixed(0)}%`;
  const p = tcpPose(arm, q);
  $('tcpX').textContent = mm(p.pos[0]); $('tcpY').textContent = mm(p.pos[1]); $('tcpZ').textContent = mm(p.pos[2]);
  $('tcpYaw').textContent = `${(p.yaw * DEG).toFixed(0)}°`;
  const d = f?.dpos || [0, 0, 0];
  $('dX').textContent = mm(d[0]); $('dY').textContent = mm(d[1]); $('dZ').textContent = mm(d[2]);
  $('dYaw').textContent = `${((f?.drot?.[2] || 0) * DEG).toFixed(0)}°`;
  const reach = ikInfo.posErr < 0.005 && ikInfo.angErr < 0.05;
  $('ikState').textContent = f && f.clutch ? (reach ? 'IK OK' : 'OUT OF REACH') : 'IK IDLE';
  $('ikState').className = 'pill ' + (f && f.clutch ? (reach ? 'ok' : 'warn') : '');
  $('ikErr').textContent = f && f.clutch ? `${(ikInfo.posErr * 1000).toFixed(1)} mm · ${(ikInfo.angErr * DEG).toFixed(1)}°` : '—';
}

// ---------- timeline ----------
const tl = $('tl'), tctx = tl.getContext('2d');
const WINDOW = 20;
function drawTimeline(now) {
  const w = tl.clientWidth, h = tl.clientHeight, dpr = devicePixelRatio;
  if (tl.width !== w * dpr) { tl.width = w * dpr; tl.height = h * dpr; }
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  tctx.clearRect(0, 0, w, h);
  const x = t => w - (now - t) / WINDOW * w;
  // clutch bands
  tctx.fillStyle = 'rgba(57,208,255,.08)';
  let start = null;
  for (const s of series) { if (s.clutch && start === null) start = s.t; if (!s.clutch && start !== null) { tctx.fillRect(x(start), 0, x(s.t) - x(start), h); start = null; } }
  if (start !== null) tctx.fillRect(x(start), 0, w - x(start), h);
  // grid
  tctx.strokeStyle = 'rgba(255,255,255,.06)'; tctx.lineWidth = 1;
  for (let s = 0; s <= WINDOW; s += 5) { tctx.beginPath(); tctx.moveTo(x(now - s), 0); tctx.lineTo(x(now - s), h); tctx.stroke(); }
  tctx.fillStyle = '#5d6676'; tctx.font = '10px ui-monospace, Menlo, monospace';
  for (let s = 5; s <= WINDOW; s += 5) tctx.fillText(`-${s}s`, x(now - s) + 3, h - 4);
  // traces (TCP x/y/z around their mean, ±15 cm)
  const keys = [['x', '#ff7a85'], ['y', '#5ee6a0'], ['z', '#6aa8ff']];
  const mid = h / 2, k = h / 0.3;
  for (const [kk, c] of keys) {
    tctx.strokeStyle = c; tctx.lineWidth = 1.6; tctx.beginPath();
    const base = series.length ? series[series.length - 1][kk] : 0;
    series.forEach((s, i) => { const yy = mid - (s[kk] - base) * k; i ? tctx.lineTo(x(s.t), yy) : tctx.moveTo(x(s.t), yy); });
    tctx.stroke();
  }
  // legend
  keys.forEach(([kk, c], i) => { tctx.fillStyle = c; tctx.fillText(`tcp ${kk}`, 8 + i * 56, 12); });
  // events
  const EC = { start: '#3ee38f', stop: '#ff5d6c', grip: '#ffb547' };
  for (const e of events) {
    if (now - e.t > WINDOW) continue;
    const xx = x(e.t), c = EC[e.kind] || '#ff5d6c';
    tctx.strokeStyle = c; tctx.lineWidth = 2; tctx.beginPath(); tctx.moveTo(xx, 16); tctx.lineTo(xx, h - 14); tctx.stroke();
    tctx.fillStyle = c; tctx.font = '600 10px ui-monospace, Menlo, monospace';
    tctx.fillText(e.label, Math.min(xx + 4, w - 70), 26);
  }
}

// ---------- render loop ----------
const clock = new THREE.Clock();
const v3 = new THREE.Vector3(), q4 = new THREE.Quaternion();
function viewport(el, cam) {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  const y = innerHeight - r.bottom;
  renderer.setViewport(r.left, y, r.width, r.height);
  renderer.setScissor(r.left, y, r.width, r.height);
  cam.aspect = r.width / r.height; cam.updateProjectionMatrix();
  renderer.render(scene, cam);
}

function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05), now = performance.now() / 1000;
  if (feed) applyFeed(feed, dt);
  poseArm(solid, q, grip);
  if (feed && feed.joints) { ghostRoot.visible = true; poseArm(ghost, feed.joints, grip); } else ghostRoot.visible = false;

  const p = tcpPose(arm, q);
  pushTrail(v3.set(...p.pos), feed && feed.clutch);
  series.push({ t: now, x: p.pos[0], y: p.pos[1], z: p.pos[2], clutch: !!(feed && feed.clutch) });
  while (series.length && now - series[0].t > WINDOW + 1) series.shift();
  while (events.length && now - events[0].t > WINDOW + 1) events.shift();

  if (feed && feed.clutch && ikInfo.target) {
    targetMarker.visible = true;
    targetMarker.position.set(...ikInfo.target);
    targetMarker.rotation.set(0, 0, ikInfo.yaw);
  } else targetMarker.visible = false;

  // operator head / controller
  if (feed && feed.head) {
    if (!basePlaced) { BASE_IN_QUEST.set(...feed.head.pos).add(HEAD_TO_BASE); basePlaced = true; }
    operator.visible = true; $('headNoData').style.display = 'none';
    camHead.position.set(...feed.head.pos).sub(BASE_IN_QUEST);
    camHead.quaternion.set(...feed.head.quat);
    headRig.position.copy(camHead.position); headRig.quaternion.copy(camHead.quaternion);
    if (feed.ctrl) { ctrlMesh.position.set(...feed.ctrl.pos).sub(BASE_IN_QUEST); ctrlMesh.quaternion.set(...feed.ctrl.quat); ctrlMesh.rotateX(Math.PI / 2); }
  }

  // camera presets / follow
  if (viewAnim) {
    viewAnim.t = Math.min(1, viewAnim.t + dt * 2.5);
    const e = 1 - Math.pow(1 - viewAnim.t, 3);
    camMain.position.lerpVectors(viewAnim.from[0], viewAnim.to[0], e);
    controls.target.lerpVectors(viewAnim.from[1], viewAnim.to[1], e);
    if (viewAnim.t >= 1) viewAnim = null;
  }
  if (follow) controls.target.lerp(v3.set(...p.pos), 0.08);
  controls.update();

  renderer.setScissor(0, 0, innerWidth, innerHeight);
  renderer.setClearColor(0x000000, 0); renderer.clear();
  headRig.visible = true;
  viewport($('viewMain'), camMain);
  headRig.visible = false;                         // do not render the headset inside its own camera
  viewport($('viewHead'), camHead);
  viewport($('viewWrist'), camWrist);
  headRig.visible = true;

  updateDash(now);
  drawTimeline(now);
}

function resize() { renderer.setSize(innerWidth, innerHeight, false); }
addEventListener('resize', resize); resize();
frame();
