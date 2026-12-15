// The timestamps between the three observed positions are illustrative.
export function mockValues(seconds, replay) {
  const t = seconds;
  const phase = (t % 6) / 6;
  return [
    .46 * Math.sin(t * .59 + .75),
    -1.24 + .24 * Math.sin(t * .87), // DM joint2 rotates within [-3.14, 0].
    -1.36 + .29 * Math.sin(t * .74 + .4),
    -.94 + .3 * Math.sin(t * 1.04 + .6),
    .38 * Math.sin(t * 1.16 + 2.8),
    .88 * Math.sin(t * .71 + 1.6),
    replay ? 1.790 + .096 * (1 - Math.cos(phase * 2 * Math.PI)) / 2
      : .895 * (1 - Math.cos(t * 1.22 + 1.05))
  ];
}

export function decodeState(data, grip) {
  if (!Number.isFinite(data?.t)) return null;
  const { joints, gripper } = data;
  let values;
  if (Array.isArray(joints)) {
    if (data.type !== 'state' || joints.length !== 6 ||
        !Number.isFinite(gripper) || gripper < 0 || gripper > 1 ||
        typeof data.enabled !== 'boolean' || !(data.fault === null || typeof data.fault === 'string')) return null;
    values = [...joints, grip.closedRad + (grip.openRad - grip.closedRad) * gripper];
  } else {
    values = Array.from({ length: 7 }, (_, i) => joints?.[i + 1]);
  }
  if (!values.every(Number.isFinite)) return null;
  if (values[6] < grip.min || values[6] > grip.max || values[6] >= 1.97) return { outside: true };
  return { t: data.t, values };
}
