import * as THREE from '../twin/vendor/three.module.js';

const width = 1400, height = 788;
const buttons = {
  approve: [1120, 341, 218, 68],
  reject: [1120, 425, 218, 68],
  stop: [36, 648, 1328, 104]
};

export function actionAt(x, y) {
  for (const [name, [left, top, w, h]] of Object.entries(buttons)) {
    if (x >= left && x < left + w && y >= top && y < top + h) return name;
  }
  return null;
}

function drawPanel(ctx, ui, hover, pressed, progress) {
  const text = id => ui.el(id).textContent;
  const live = document.body.classList.contains('live');
  function box(x, y, w, h, radius, fill, edge) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    if (edge) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = edge;
      ctx.stroke();
    }
  }
  function label(value, x, y, size = 22, color = '#f3f6fb', align = 'left', max = 680) {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.font = '600 ' + size + 'px Inter, Pretendard, sans-serif';
    ctx.fillText(value, x, y, max);
  }
  const muted = '#b5bfcd';
  ctx.clearRect(0, 0, width, height);
  for (const [x, w] of [[36,716], [780,287], [1095,269]]) {
    box(x, 62, w, 558, 28, 'rgba(39,43,51,.95)', '#48515f');
  }
  label('로봇팔 디지털 트윈', 62, 106, 30);
  label(text('delay'), 62, 144, 21, muted);
  label(text('status'), 720, 106, 24, live ? '#6be9aa' : muted, 'right');
  box(62, 175, 664, 419, 20, '#1c1f26');
  const arm = ui.arm();
  if (arm) {
    const scale = Math.min(664 / arm.width, 419 / arm.height);
    const w = arm.width * scale, h = arm.height * scale;
    ctx.globalAlpha = live ? 1 : .5;
    ctx.drawImage(arm, 394 - w/2, 384 - h/2, w, h);
    ctx.globalAlpha = 1;
  } else label(text('empty'), 394, 385, 23, muted, 'center');
  label('관절 7개', 805, 102, 26);
  ui.cards.forEach(({value, bar}, i) => {
    const y = 130 + i * 66;
    box(802, y, 242, 56, 14, '#30343e');
    label('ID ' + (i+1), 818, y+23, 20);
    label(value.textContent, 1028, y+27, 20, live ? '#fff' : muted, 'right');
    box(818, y+41, 115, 5, 2, '#515a68');
    box(818, y+41, 1.15 * parseFloat(bar.style.width), 5, 2, '#4d95ff');
  });
  label('동작 승인', 1120, 102, 26);
  label(text('count'), 1120, 143, 21, muted);
  box(1120, 175, 218, 140, 18, '#1c1f26', '#48515f');
  label(text('preview'), 1229, 235, 21, '#fff', 'center', 200);
  label(text('detail'), 1229, 274, 18, muted, 'center', 200);
  label(text('feedback'), 1229, 542, 19, muted, 'center', 222);
  for (const [name, rect] of Object.entries(buttons)) {
    const disabled = ui.el(name).disabled;
    const colors = { approve: '#0064e0', reject: '#444c59', stop: '#48181d' };
    const edge = name === 'stop' ? '#ff4c48' : undefined;
    box(...rect, 32, disabled ? '#343943' : colors[name], edge);
    if (!disabled && hover.has(name)) box(...rect, 32, pressed.has(name) ? '#ffffff50' : '#ffffff20', '#fff');
  }
  label('승인 1초 누르기', 1247, 375, 20, ui.el('approve').disabled ? muted : '#fff', 'center');
  if (progress > 0) {
    ctx.beginPath();
    ctx.arc(1150, 375, 15, -Math.PI/2, 2*Math.PI*progress-Math.PI/2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
  label('거부', 1229, 459, 23, ui.el('reject').disabled ? muted : '#fff', 'center');
  label('정지', 86, 700, 36);
  label(text('stopText'), 224, 700, 25, '#fff', 'left', 1080);
}

async function present(session, ui) {
  const renderer = new THREE.WebGLRenderer({ alpha: true });
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.68, 1.68 * height / width),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }));
  const dots = [0,1].map(() => {
    const dot = new THREE.Mesh(new THREE.CircleGeometry(.009, 24), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    panel.add(dot);
    return dot;
  });
  scene.add(panel);
  const ray = new THREE.Raycaster(), held = new Map();
  let placed = false, lastDraw = -Infinity;
  function aim(frame, source, dot) {
    if (!placed || session.visibilityState !== 'visible') return null;
    const pose = frame.getPose(source.targetRaySpace, renderer.xr.getReferenceSpace());
    if (!pose) return null;
    const { position, orientation } = pose.transform;
    ray.ray.origin.copy(position);
    ray.ray.direction.set(0,0,-1).applyQuaternion(orientation);
    const hit = ray.intersectObject(panel, false)[0];
    if (!hit) return null;
    if (dot) {
      dot.visible = true;
      dot.position.copy(panel.worldToLocal(hit.point));
      dot.position.z = .003;
    }
    return actionAt(hit.uv.x * width, (1 - hit.uv.y) * height);
  }
  function release(source) {
    held.delete(source);
    ui.cancel(source);
  }
  session.addEventListener('selectstart', ({ frame, inputSource }) => {
    const action = aim(frame, inputSource);
    if (action && !ui.el(action).disabled && !held.has(inputSource)) {
      held.set(inputSource, action);
      ui.press(action, inputSource);
    }
  });
  session.addEventListener('selectend', e => release(e.inputSource));
  session.addEventListener('inputsourceschange', e => { for (const source of e.removed) release(source); });
  session.addEventListener('visibilitychange', () => { held.clear(); ui.cancel(); });
  session.addEventListener('end', () => {
    renderer.setAnimationLoop(null);
    for (const mesh of [panel, ...dots]) { mesh.geometry.dispose(); mesh.material.dispose(); }
    texture.dispose();
    renderer.dispose();
    ui.setActive(false);
  }, { once: true });
  ui.setActive(true);
  await renderer.xr.setSession(session);
  renderer.setAnimationLoop((time, frame) => {
    if (!frame) return;
    if (!placed) {
      const pose = frame.getViewerPose(renderer.xr.getReferenceSpace());
      if (!pose) return;
      panel.quaternion.copy(pose.transform.orientation);
      panel.position.copy(pose.transform.position);
      panel.translateZ(-1.2);
      panel.updateMatrixWorld();
      placed = true;
    }
    const hover = new Set();
    dots.forEach(dot => { dot.visible = false; });
    let i = 0;
    for (const source of session.inputSources) {
      const action = aim(frame, source, dots[i++]);
      if (action) hover.add(action);
      if (held.has(source) && action !== held.get(source)) release(source);
    }
    const fraction = ui.progress();
    if (time - lastDraw >= 33) {
      drawPanel(ctx, ui, hover, new Set(held.values()), fraction);
      texture.needsUpdate = true;
      lastDraw = time;
    }
    renderer.render(scene, camera);
  });
}

export async function setupXR(ui) {
  const button = ui.el('xr');
  if (!window.isSecureContext || !navigator.xr) return;
  try {
    if (!await navigator.xr.isSessionSupported('immersive-vr')) return;
  } catch { return; }
  button.hidden = false;
  button.onclick = async () => {
    button.disabled = true;
    let session;
    try {
      session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['hand-tracking'] });
      session.addEventListener('end', () => { button.disabled = false; }, { once: true });
      await present(session, ui);
    } catch (error) {
      if (session) await session.end().catch(() => {});
      ui.setActive(false);
      button.disabled = false;
      button.textContent = error.name === 'NotAllowedError' ? 'VR 권한 필요' : 'VR 다시 열기';
    }
  };
}
