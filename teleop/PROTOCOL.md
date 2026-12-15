# Teleop → Robot protocol (single arm, B601-DM)

The teleop Mac is the WebSocket **client**. The robot computer runs a WebSocket **server** (default port 9000)
and does IK + motor control. All messages are JSON text frames.

## Teleop → robot

### `ee_delta` (~30 Hz)

```json
{"type": "ee_delta", "seq": 812, "t": 1765771234.12,
 "engaged": true, "clutch_id": 3,
 "dpos": [0.052, -0.010, 0.031],
 "drot": [0.0, 0.0, -0.05],
 "gripper": 0.0}
```

| field | meaning |
|---|---|
| `engaged` | following is on (toggled by THUMBSTICK click). `false` → hold the current pose |
| `clutch_id` | increments every time following is turned on. A new id means: **re-anchor** |
| `dpos` | position delta since the anchor, metres, robot base frame (+x forward, +y left, +z up) |
| `drot` | rotation delta since the anchor, rotation vector (axis × angle, rad), robot base frame. Default `--rot-mode yaw`: always `[0, 0, yaw]` (gripper stays top-down, turns about vertical) |
| `gripper` | `1` = open, `0` = closed, `null` = no command yet → leave the gripper as it is. TRIGGER toggles: 1st press open, next press closed |

Robot side, per message:

```
if engaged:
    if clutch_id != anchor_id:            # new clutch
        anchor_id, P0, R0 = clutch_id, current_ee_pos, current_ee_rot
    target_pos = P0 + dpos
    target_rot = Rot.from_rotvec(drot) * R0   # left-multiply: delta is in the base frame
    joints = ik(target_pos, target_rot)       # clamp joint limits / speed here
else:
    hold current pose
if gripper is not None:
    set_gripper(gripper)
```

`teleop/fake_robot.py` is a runnable reference of this logic.

There is no e-stop message: the controller has no e-stop button. Keep a physical e-stop on the robot side.

## Robot → teleop: `state` (one per received command, ~30 Hz)

Reply with one `state` after applying each `ee_delta`. The teleop Mac writes every `state` into the same
session log as the Quest samples and the commands, so one file holds the whole demo.

```json
{"type": "state", "t": 1765771234.21, "seq_applied": 812,
 "joints": [0.01, -0.52, 1.10, 0.33, 0.00, 0.12],
 "gripper": 1.0,
 "ee_pos": [0.31, -0.02, 0.18], "ee_quat": [0.0, 0.0, 0.26, 0.97],
 "enabled": true, "fault": null}
```

| field | meaning | needed for |
|---|---|---|
| `t` | robot computer clock (s, Unix). The teleop side also stamps `t_server` on arrival | alignment |
| `seq_applied` | `seq` of the `ee_delta` this state follows | latency, command↔state matching |
| `joints` | **measured** joint angles, rad, order `shoulder_pan, shoulder_lift, elbow_flex, wrist_flex, wrist_yaw, wrist_roll` | **dataset state/action** |
| `gripper` | measured gripper, `1` open, `0` closed (normalized) | dataset |
| `ee_pos`, `ee_quat` | FK end-effector pose in the robot base frame (m, xyzw). Convention: identity quaternion = gripper pointing straight down (-z), fingers opening along y | Quest AR overlay, trajectory transform |
| `enabled`, `fault` | torque on, fault string or `null` | safety, shown on the teleop console |

`joints` and `gripper` are required; the rest may be `null` if unavailable.

### Why measured values

The dataset action/state must be what the robot actually did (after IK, limits and speed clamps), not what
the operator commanded. The teleop log keeps both, so they can be compared.

### Session log on the teleop Mac (`teleop/logs/<timestamp>.jsonl`)

One JSON object per line, each with `t_server` (teleop Mac clock):

| `type` | source | rate |
|---|---|---|
| `pose` | Quest controller/hand sample | ~72–90 Hz |
| `ee_delta` | command sent to the robot | `--rate` (30 Hz) |
| `state` | robot reply | one per command |

The two machines' clocks are not synchronized; align by `t_server` (and `seq_applied`), not by `t`.

### Cameras

If the robot computer also records camera frames (overhead / wrist), save them with the robot clock `t` and
include the frame index in `state` as `"frame": {"overhead": 1203}` so frames can be matched to joints.

## Safety rules for the robot side

- Torque stays off until a human enables it on the robot computer with an e-stop at hand.
- No message for 0.3 s → hold position.
- Clamp joint limits, joint speed, and workspace (the teleop side already clamps |dpos| ≤ 0.5 m).
- Start with a small motion scale (`--pos-scale 0.5`) and `--rot-mode none` (position only) for the first test.

## Controller mapping (right controller by default, only two inputs)

| input | action |
|---|---|
| THUMBSTICK click | toggle following: on → arm follows the controller; off → arm holds (re-center your hand, click again) |
| TRIGGER | each press toggles the gripper: 1st press open, next press closed (`--gripper-mode hold` for hold = closed) |

| A (setup only) | AR overlay calibration: hold the controller at the real gripper tip and press A once |

All other buttons are ignored. Hand-tracking fallback: fist held = following, pinch = trigger.

## Quest AR overlay

The teleop server sends a `viz` message back to the Quest page (~30 Hz) and the page draws over passthrough:

- **cyan translucent gripper**: commanded target (grey while following is off)
- **orange gripper**: measured gripper from the robot's `state` (`ee_pos`, `ee_quat`, `gripper`); hidden if the robot sends no `ee_pos`
- **RGB axes**: robot base frame (red +x forward, green +y left, blue +z up)

Before calibration the overlay floats 0.4 m in front of where the session started. Press A with the controller at
the real gripper tip to snap it onto the robot. If the cyan and orange grippers drift apart, the robot is lagging
or clamping the command.

## Sender link telemetry (local log only)

The sender logs one `link_telemetry` record per second while connected:
`t_server`, `rtt_ms` (mean), `rtt_max_ms` (both null without matched replies),
`coalesced` (cumulative unsent poses replaced by newer commands), `unacked`
(commands awaiting matching seq_applied), `expired` (cumulative replies absent
for five seconds), and `queue` (pending latest command plus urgent messages).
Expiration is an observation, not proof of network packet loss. RTT uses local
command-send and state-arrival timestamps, without robot clock synchronization.
No wire fields changed. Pose silence over 0.3 seconds forces following off.
Every robot connection forces following off and requires a fresh operator click.
