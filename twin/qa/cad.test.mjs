import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from '../vendor/three.module.js';
import { createCad } from '../cad.js';
import { gripperOpening } from '../arm.js';
import { mockValues } from '../data.js';

const file = name => readFileSync(new URL('../' + name, import.meta.url));
const model = JSON.parse(file('models/dm.json'));
const { joints } = JSON.parse(file('config.json'));
const bytes = file('models/dm.bin');
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const camera = new THREE.OrthographicCamera();
const cad = createCad(model, buffer);
const link = name => cad.root.getObjectByName(name);
const zero = Array(7).fill(0);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' != ' + b);
const position = name => cad.root.worldToLocal(link(name).getWorldPosition(new THREE.Vector3()));

test('34 visuals, finite metre coordinates and complete indexed triangles', () => {
  let count = 0, faces = 0;
  cad.root.traverse(mesh => {
    if (!mesh.isMesh) return;
    const { index, attributes: { position } } = mesh.geometry;
    assert.ok(index.array.every(i => i < position.count));
    assert.ok(position.array.every(x => Number.isFinite(x) && Math.abs(x) < .4));
    count++;
    faces += index.count / 3;
  });
  assert.equal(count, 34);
  assert.equal(faces, 430912);
  assert.throws(() => createCad(model, buffer.slice(0, -4)), /Incomplete/);
});

test('zero folds back at the elbow without the sketch offsets', () => {
  assert.equal(joints[1].offset, 1.5708);
  assert.equal(joints[2].offset, -3.1416);
  cad.pose(zero, 0, camera);
  close(position('link2').z, .1402);
  close(position('link3').x - position('link2').x, -.264);
  close(position('link4').x - position('link3').x, .2426);
  close(position('link4').z - position('link3').z, .054);
  close(position('link6').distanceTo(position('end_link')), .15539);
});

test('each ID rotates only its own local pivot, including negative Z at ID 2', () => {
  for (let i = 0; i < 6; i++) {
    const q = [...zero];
    q[i] = -.2;
    cad.pose(q, 0, camera);
    for (let j = 0; j < 6; j++) {
      const rotation = link('link' + (j + 1)).quaternion;
      close(rotation.z, Math.sin(q[j] / 2) * (j === 1 ? -1 : 1));
    }
    if (i === 1) assert.ok(position('link3').z > .19);
  }
});

test('ID 7 open, halfway, closed and replay overshoot drive opposing sliders', () => {
  for (const [rad, travel] of [[0,.05],[.895,.025],[1.79,0],[1.886,0]]) {
    cad.pose(zero, gripperOpening(rad, joints[6]), camera);
    close(link('finger_left_link').position.y, travel);
    close(link('finger_right_link').position.y, -travel);
  }
});

test('300 mock poses stay inside the six DM angular ranges', () => {
  for (let i = 0; i < 300; i++) {
    const q = mockValues(i / 10, false);
    model.joints.slice(0, 6).forEach(({ range: [min, max] }, j) =>
      assert.ok(q[j] >= min && q[j] <= max));
    const box = cad.pose(q, gripperOpening(q[6], joints[6]), camera);
    assert.ok(!box.isEmpty() && Number.isFinite(box.max.length()));
  }
});
