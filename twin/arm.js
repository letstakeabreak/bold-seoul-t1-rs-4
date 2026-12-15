import * as THREE from './vendor/three.module.js';
import { loadCad } from './cad.js';

export function gripperOpening(rad, grip) {
  return THREE.MathUtils.clamp((rad - grip.closedRad) / (grip.openRad - grip.closedRad), 0, 1);
}

export function createArm(canvas, tip, joints) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;
  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 60);
  camera.position.set(4, 3.6, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const sun = new THREE.DirectionalLight(0xfffcf6, 2.15);
  sun.position.set(4, 8, 5);
  const rim = new THREE.DirectionalLight(0xd8eaff, 1.6);
  rim.position.set(-5, 4, -2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb0bed5, 1.85), sun, rim);

  const material = color => new THREE.MeshStandardMaterial({color, metalness:.23, roughness:.48});
  const white = material(0xe7edf5), steel = material(0x94a6bc);
  const dark = material(0x283a52), blue = material(0x0b65df);
  const up = new THREE.Vector3(0, 1, 0);
  function part(parent, geometry, finish, x, y, z = 0) {
    const mesh = new THREE.Mesh(geometry, finish);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  function tube(parent, radius, height, y, finish, top = radius) {
    return part(parent, new THREE.CylinderGeometry(top, radius, height, 48), finish, 0, y);
  }

  // A faint ground reference and contact shadow, both in the model's coordinates.
  const floor = document.createElement('canvas');
  floor.width = floor.height = 1024;
  const ctx = floor.getContext('2d');
  ctx.strokeStyle = '#b9c6d8';
  ctx.lineWidth = 1.2;
  for (let i = 0; i <= 1024; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0); ctx.lineTo(i, 1024);
    ctx.moveTo(0, i); ctx.lineTo(1024, i);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'destination-in';
  const fade = ctx.createRadialGradient(512, 512, 50, 512, 512, 512);
  fade.addColorStop(0, 'rgba(0,0,0,.75)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 1024, 1024);
  ctx.globalCompositeOperation = 'source-over';
  const shadow = ctx.createRadialGradient(508, 512, 25, 508, 512, 125);
  shadow.addColorStop(0, 'rgba(28,50,89,.4)');
  shadow.addColorStop(1, 'rgba(28,50,89,0)');
  ctx.fillStyle = shadow;
  ctx.fillRect(0, 0, 1024, 1024);
  const texture = new THREE.CanvasTexture(floor);
  texture.colorSpace = THREE.SRGBColorSpace;
  const ground = part(scene, new THREE.PlaneGeometry(9, 9),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }), 0, 0);
  ground.rotation.x = -Math.PI / 2;
  const sketch = new THREE.Group();
  scene.add(sketch);
  tube(sketch, .63, .09, .045, dark);
  tube(sketch, .63, .13, .155, white, .55);
  tube(sketch, .43, .07, .255, blue);

  const pivots = [];
  let parent = sketch;
  const axes = joints.map(j => new THREE.Vector3(...j.axis).normalize());
  joints.forEach(({ length }, i) => {
    const joint = new THREE.Group();
    joint.position.y = i ? joints[i - 1].length : .29;
    parent.add(joint);
    pivots.push(joint);
    parent = joint;
    if (i === 6) return;
    if (i === 0 || i === 5) {
      const r = i ? .145 : .38;
      tube(joint, r, length, length / 2, white, r * .86);
      tube(joint, r * .98, .055, length * .25, dark);
      tube(joint, r * .96, .032, length * .39, blue);
      return;
    }
    const r = [0, .32, .27, .206, .169][i];
    tube(joint, r * .68, length, length / 2, white, r * .55);
    tube(joint, r * .67, .055, r * 1.14, steel);
    if (i <= 2) {
      tube(joint, r * .61, .068, length - r * 1.22, blue);
      part(joint, new THREE.BoxGeometry(r * .29, length - r * 3.3, .026),
        steel, 0, length / 2, r * .60).rotation.x = -.023;
    }
    const hub = new THREE.Group();
    joint.add(hub);
    hub.quaternion.setFromUnitVectors(up, axes[i]);
    tube(hub, r, r * 1.7, 0, dark);
    for (const sign of [-1, 1]) {
      tube(hub, r * .89, r * .18, sign * r * .9, white);
      tube(hub, r * .68, r * .07, sign * r, blue);
      tube(hub, r * .39, r * .09, sign * r * 1.04, dark);
      tube(hub, r * .19, r * .1, sign * r * 1.06, steel);
    }
  });
  const grip = joints[6];
  part(parent, new THREE.BoxGeometry(.48, .14, .25), dark, 0, .05);
  const fingers = [-1, 1].map(sign => {
    const finger = new THREE.Group();
    parent.add(finger);
    finger.position.set(sign * .105, .11, 0);
    part(finger, new THREE.BoxGeometry(.078, grip.length * .8, .16), steel, 0, grip.length * .4);
    part(finger, new THREE.BoxGeometry(.105, grip.length * .32, .17),
      dark, -sign * .05, grip.length * .72);
    return finger;
  });
  tip.textContent = grip.name;
  const point = new THREE.Vector3();
  let width, height, cad;
  async function prepareCad() {
    cad = await loadCad();
    cad.root.visible = false;
    scene.add(cad.root);
  }
  function render(values, useCad) {
    if (width !== canvas.clientWidth || height !== canvas.clientHeight) {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      renderer.setSize(width, height, false);
    }
    const opening = gripperOpening(values[6], grip);
    sketch.visible = !useCad;
    if (cad) cad.root.visible = useCad;
    const top = width < 470 ? 110 : 76;
    if (useCad) {
      const { min, max } = cad.pose(values, opening, camera);
      const scale = Math.min((width - 32) / Math.max(3.8, max.x - min.x),
        (height - top - 68) / Math.max(4.2, max.y - min.y));
      const center = (min.x + max.x) / 2;
      camera.left = center - width / (2 * scale);
      camera.right = center + width / (2 * scale);
      camera.bottom = min.y - 68 / scale;
      camera.top = camera.bottom + height / scale;
      point.setFromMatrixPosition(cad.tip.matrixWorld);
    } else {
      drawSketch(values, opening, top);
      point.set(0, grip.length * .45, 0).applyMatrix4(parent.matrixWorld);
    }
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    point.project(camera);
    const labelX = (point.x + 1) * width / 2 + 65;
    const labelY = (1 - point.y) * height / 2;
    tip.hidden = labelX + 55 > width || labelY < top || labelY > height - 68;
    tip.style.left = labelX + 'px';
    tip.style.top = labelY + 'px';
  }
  function drawSketch(values, opening, top) {
    for (let i = 0; i < 6; i++) pivots[i].quaternion.setFromAxisAngle(axes[i], values[i] + (joints[i].offset || 0));
    fingers.forEach((finger, i) => {
      finger.quaternion.setFromAxisAngle(axes[6], (i ? -1 : 1) * opening * .52);
    });
    scene.updateMatrixWorld();
    // Keep a fixed base for normal motion, widening the field only for long reaches.
    const x = width * .37, y = (height - 60) * .88;
    let scale = Math.min((height - top - 60) / 4.3, width / 5.25);
    pivots.forEach((joint, i) => {
      point.setFromMatrixPosition(joint.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      const pad = i === 6 ? grip.length + .22 : .4;
      scale = Math.min(scale, x / Math.max(.01, pad - point.x),
        (width - x) / Math.max(.01, pad + point.x), (y - top) / Math.max(.01, pad + point.y),
        (height - 60 - y) / Math.max(.01, pad - point.y));
    });
    camera.left = -x / scale;
    camera.right = (width - x) / scale;
    camera.top = y / scale;
    camera.bottom = (y - height) / scale;
  }
  return { render, prepareCad };
}
