// B601-DM kinematics for the sim: FK and damped-least-squares IK on the same joint table the 3D model uses
// (rebot.joints.json, converted by Dream Labs from Seeed's B601-DM description). No three.js dependency so it
// can be tested under node.
//
// Frames: robot base frame, z up, metres. Joint i: T_i = ORIG_i * Rz(SIGN_i * q_i). Tool point (TCP) is
// tcp_m along -z of the gripper frame (20 mm behind the fingertips). Joint angles are the DM motor angles.

export function mat4FromRowMajor(a) {            // joints.json stores 4x4 row-major
  const m = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = a[r * 4 + c];
  return m;                                     // column-major, like three.js
}

export function mul(a, b) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = v;
  }
  return o;
}

function rotZ(t) {
  const c = Math.cos(t), s = Math.sin(t);
  return Float64Array.from([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function trans(x, y, z) {
  return Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

export function makeArm(jointsJson) {
  const body = jointsJson.bodies[0];
  const orig = [], sign = [], lo = [], hi = [];
  for (let i = 1; i <= 6; i++) {
    const j = body.joints[`joint${i}`];
    orig.push(mat4FromRowMajor(j.origin));
    sign.push(j.sign ?? 1);
    lo.push(j.lower); hi.push(j.upper);
  }
  const grip = body.groups.find(g => g.name === 'gripper');
  return { orig, sign, lo, hi, tcp: body.tcp_m, tips: grip.joints.map(j => ({ o: mat4FromRowMajor(j.origin), a: j.a, b: j.b })) };
}

// Pose of every link (array of 6 world matrices) and the TCP matrix.
export function fk(arm, q) {
  let T = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const links = [];
  for (let i = 0; i < 6; i++) {
    T = mul(T, mul(arm.orig[i], rotZ(arm.sign[i] * q[i])));
    links.push(T);
  }
  return { links, tcp: mul(T, trans(0, 0, -arm.tcp)) };
}

// Target orientation for a top-down grasp: approach (gripper -z) points down, the jaw (gripper x) along
// (-sin yaw, cos yaw, 0), i.e. yaw 0 = fingers open along robot y.
export function topDown(yaw) {
  const jx = -Math.sin(yaw), jy = Math.cos(yaw);
  // columns: x = jaw, y = z x jaw, z = +z (so -z points down)
  return [[jx, jy, 0], [-jy, jx, 0], [0, 0, 1]];
}

const col = (m, c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];

// Rotation error as a rotation vector: log(R_target * R_current^T), world frame.
function rotErr(Rt, T) {
  const Rc = [col(T, 0), col(T, 1), col(T, 2)];   // columns
  // M = Rt * Rc^T  (Rt given as columns too)
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    let v = 0;
    for (let k = 0; k < 3; k++) v += Rt[k][r] * Rc[k][c];
    M[r][c] = v;
  }
  const tr = M[0][0] + M[1][1] + M[2][2];
  const ang = Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2)));
  const v = [M[2][1] - M[1][2], M[0][2] - M[2][0], M[1][0] - M[0][1]];
  if (ang < 1e-6) return [v[0] / 2, v[1] / 2, v[2] / 2];
  if (Math.PI - ang < 1e-3) {                     // near 180 deg: pick the axis from the diagonal
    const ax = [Math.sqrt(Math.max(0, (M[0][0] + 1) / 2)), Math.sqrt(Math.max(0, (M[1][1] + 1) / 2)), Math.sqrt(Math.max(0, (M[2][2] + 1) / 2))];
    return ax.map(a => a * ang);
  }
  const s = ang / (2 * Math.sin(ang));
  return v.map(x => x * s);
}

function solve6(A, b) {                           // Gaussian elimination, A 6x6, b 6
  const n = 6, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// Damped least squares from q0 toward (pos, R). Returns {q, posErr (m), angErr (rad)}.
export function ik(arm, q0, pos, R, { iters = 30, lambda = 0.02, wRot = 0.35, maxStep = 0.15 } = {}) {
  let q = q0.slice();
  const err = qq => {
    const { tcp } = fk(arm, qq);
    const p = col(tcp, 3);
    const e = [pos[0] - p[0], pos[1] - p[1], pos[2] - p[2], ...rotErr(R, tcp).map(x => x * wRot)];
    return e;
  };
  let e = err(q);
  for (let it = 0; it < iters; it++) {
    const norm = Math.hypot(...e.slice(0, 3)) + Math.hypot(...e.slice(3)) / wRot * 0.02;
    if (norm < 2e-4) break;
    const J = [[], [], [], [], [], []];           // 6 x 6, numeric
    const h = 1e-5;
    for (let j = 0; j < 6; j++) {
      const qq = q.slice(); qq[j] += h;
      const e2 = err(qq);
      for (let r = 0; r < 6; r++) J[r][j] = (e[r] - e2[r]) / h;   // d(pose)/dq = -d(err)/dq
    }
    // (J^T J + lambda^2 I) dq = J^T e
    const A = [...Array(6)].map((_, i) => [...Array(6)].map((_, k) => {
      let v = 0; for (let r = 0; r < 6; r++) v += J[r][i] * J[r][k];
      return v + (i === k ? lambda * lambda : 0);
    }));
    const b = [...Array(6)].map((_, i) => { let v = 0; for (let r = 0; r < 6; r++) v += J[r][i] * e[r]; return v; });
    const dq = solve6(A, b);
    for (let j = 0; j < 6; j++) {
      q[j] = Math.min(arm.hi[j], Math.max(arm.lo[j], q[j] + Math.max(-maxStep, Math.min(maxStep, dq[j]))));
    }
    e = err(q);
  }
  return { q, posErr: Math.hypot(e[0], e[1], e[2]), angErr: Math.hypot(e[3], e[4], e[5]) / wRot };
}

export function tcpPose(arm, q) {
  const { tcp } = fk(arm, q);
  const p = col(tcp, 3), z = col(tcp, 2), x = col(tcp, 0);
  return { pos: p, approach: z.map(v => -v), jaw: x, yaw: Math.atan2(-x[0], x[1]) };
}
