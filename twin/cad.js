import * as THREE from './vendor/three.module.js';

export async function loadCad() {
  const [description, geometry] = await Promise.all([
    fetch('./models/dm.json'), fetch('./models/dm.bin')
  ]);
  if (!description.ok || !geometry.ok) throw Error('CAD files unavailable');
  return createCad(await description.json(), await geometry.arrayBuffer());
}

export function createCad(model, buffer) {
  if (model.bytes !== buffer.byteLength || model.parts.length !== 34 || model.joints.length !== 9)
    throw Error('Incomplete B601-DM model');
  const root = new THREE.Group();
  root.name = 'base_link';
  root.rotation.x = -Math.PI / 2; // URDF Z-up to display Y-up.
  root.scale.setScalar(6); // scene units per metre, uniform across all links
  const links = { base_link: root };
  const drives = [];
  for (const joint of model.joints) {
    const home = new THREE.Group();
    home.position.fromArray(joint.xyz);
    home.rotation.set(...joint.rpy, 'ZYX');
    links[joint.parent].add(home);
    const link = new THREE.Group();
    link.name = joint.child;
    links[joint.child] = link;
    home.add(link);
    if (joint.type === 'fixed') continue;
    const axis = new THREE.Vector3(...joint.axis);
    if (joint.type === 'revolute') {
      const index = Number(joint.name.slice(5)) - 1;
      // The DM link frames already fold at zero. The sketch offsets would double-count it.
      drives.push(values => link.quaternion.setFromAxisAngle(axis, values[index]));
    } else {
      const travel = joint.range[0] || joint.range[1];
      drives.push((_, opening) => link.position.copy(axis).multiplyScalar(travel * opening));
    }
  }
  const meshes = model.parts.map(({ link, name, color, offset, vertices, indices }) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buffer, offset, vertices * 3), 3));
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(buffer, offset + vertices * 12, indices), 1));
    geometry.computeBoundingBox();
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setRGB(...color, THREE.SRGBColorSpace),
      roughness: .53, metalness: .18, flatShading: true
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    links[link].add(mesh);
    return mesh;
  });

  // Bound the transformed parts in camera space, including both moving fingers.
  const bounds = new THREE.Box3(), box = new THREE.Box3(), matrix = new THREE.Matrix4();
  function pose(values, opening, camera) {
    drives.forEach(drive => drive(values, opening));
    root.updateMatrixWorld();
    bounds.makeEmpty();
    for (const mesh of meshes) {
      matrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      bounds.union(box.copy(mesh.geometry.boundingBox).applyMatrix4(matrix));
    }
    return bounds;
  }
  return { root, pose, tip: links.end_link };
}
