"""Maps one Quest controller to single-arm end-effector commands.

Only two controller inputs are used:
  - THUMBSTICK click (or a press of the side GRIP button) toggles following. While following, the controller's motion since the click
    is sent as a delta (position + rotation) in the robot base frame. Click again to stop; the robot
    holds and the operator can re-center their hand, then click to continue (like lifting a mouse).
  - TRIGGER toggles the gripper: 1st press opens, next press closes, and so on. Until the first
    press no gripper command is sent (gripper = None), so the robot keeps its current gripper state.
    "hold" mode (hold = closed) is still available.
  - A toggles a demo episode (start/stop markers); B sends a stop (backup halt, following off).
  Hand-tracking fallback: fist held = following, pinch = trigger (no A/B).
  There is no e-stop button on the controller: the robot side keeps a physical e-stop.

The robot computer anchors each delta to its own end-effector pose at the start of the clutch
(clutch_id changes), so this side never needs the robot's kinematics. See teleop/PROTOCOL.md.

Frames:
  WebXR local-floor: +x right, +y up, -z forward (direction the operator faced at start).
  Robot base:        +x forward, +y left, +z up.
  The operator is assumed to stand behind the robot facing the same way; use yaw_deg otherwise.
"""

import math
from dataclasses import dataclass, field


# ---------- small quaternion helpers, (x, y, z, w) order like WebXR ----------

def q_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz)


def q_conj(q):
    return (-q[0], -q[1], -q[2], q[3])


def q_norm(q):
    n = math.sqrt(sum(c * c for c in q)) or 1.0
    return tuple(c / n for c in q)


def q_to_rotvec(q):
    """Quaternion -> rotation vector (axis * angle, radians), shortest path."""
    x, y, z, w = q_norm(q)
    if w < 0:
        x, y, z, w = -x, -y, -z, -w
    s = math.sqrt(x * x + y * y + z * z)
    if s < 1e-9:
        return (0.0, 0.0, 0.0)
    angle = 2.0 * math.atan2(s, w)
    return (x / s * angle, y / s * angle, z / s * angle)


def rotvec_to_q(v):
    angle = math.sqrt(sum(c * c for c in v))
    if angle < 1e-9:
        return (0.0, 0.0, 0.0, 1.0)
    s = math.sin(angle / 2) / angle
    return (v[0] * s, v[1] * s, v[2] * s, math.cos(angle / 2))


# ---------- frame change ----------

def yaw_only(rotvec):
    """Keep only the rotation about robot +z (swing-twist decomposition)."""
    x, y, z, w = rotvec_to_q(rotvec)
    n = math.hypot(z, w)
    if n < 1e-9:
        return (0.0, 0.0, 0.0)
    angle = 2.0 * math.atan2(z / n, w / n)
    if angle > math.pi:
        angle -= 2 * math.pi
    elif angle < -math.pi:
        angle += 2 * math.pi
    return (0.0, 0.0, angle)


def xr_to_robot_vec(v, yaw_deg=0.0):
    """WebXR vector -> robot base vector, then rotate about robot +z by yaw_deg."""
    rx, ry, rz = -v[2], -v[0], v[1]
    if yaw_deg:
        c, s = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
        rx, ry = c * rx - s * ry, s * rx + c * ry
    return (rx, ry, rz)


@dataclass
class MapperConfig:
    pos_scale: float = 1.0          # robot metres per controller metre
    rot_scale: float = 1.0          # 0 disables rotation
    rot_mode: str = "yaw"           # "yaw": gripper stays top-down, only turns about +z; "full": 3-axis; "none"
    yaw_deg: float = 0.0            # operator heading relative to robot +x
    max_step_m: float = 0.5         # clamp on |delta position| from the clutch anchor
    engage_on: float = 0.6          # fist (hand tracking) threshold with hysteresis
    engage_off: float = 0.4
    trigger_on: float = 0.6
    trigger_off: float = 0.4
    gripper_mode: str = "toggle"    # "toggle": each press flips (1st press = open); "hold": held = closed


@dataclass
class ArmMapper:
    cfg: MapperConfig = field(default_factory=MapperConfig)
    engaged: bool = False
    clutch_id: int = 0
    gripper: float | None = None    # 1 = open, 0 = closed, None = no command yet
    _trig_down: bool = False
    _stick_down: bool = False
    _last_input: str | None = None
    recording: bool = False         # demo episode in progress (A toggles)
    _a_down: bool = False
    _b_down: bool = False
    _anchor_pos: tuple | None = None
    _anchor_quat: tuple | None = None

    def update(self, ctrl):
        """Feed one controller sample (dict from the WebXR page). Returns a list of messages to send."""
        out = []
        if not ctrl:
            if self.engaged:
                self.engaged = False
            return out

        # Switching controller <-> hand: stop following and require a release before the next press,
        # so the switch itself never toggles the gripper or following.
        kind = ctrl.get("input")
        if kind != self._last_input:
            self.engaged = False
            self._trig_down = self._stick_down = True
            self._a_down = self._b_down = True
            self._last_input = kind

        # B -> stop (backup halt): following off, robot side should stop immediately
        b = bool(ctrl.get("b"))
        if b and not self._b_down:
            self.engaged = False
            out.append({"type": "stop"})
        self._b_down = b

        # A -> demo episode start / stop (cuts one demo out of the stream)
        a = bool(ctrl.get("a"))
        if a and not self._a_down:
            self.recording = not self.recording
            out.append({"type": "episode", "state": "start" if self.recording else "stop"})
        self._a_down = a

        # Trigger -> gripper
        trig = float(ctrl.get("trigger") or 0.0)
        down = trig >= self.cfg.trigger_on if not self._trig_down else trig > self.cfg.trigger_off
        if self.cfg.gripper_mode == "toggle":
            if down and not self._trig_down:
                self.gripper = 1.0 if self.gripper is None or self.gripper < 0.5 else 0.0
        else:
            self.gripper = 0.0 if down else 1.0
        self._trig_down = down

        # Thumbstick click toggles following (hand tracking: fist held)
        tracked = bool(ctrl.get("tracked", True) and ctrl.get("pos") and ctrl.get("quat"))
        if ctrl.get("input") == "hand":
            grip = float(ctrl.get("grip") or 0.0)
            want = grip >= self.cfg.engage_on if not self.engaged else grip > self.cfg.engage_off
        else:
            # thumbstick click, or a full press of the side grip button, both toggle
            g = float(ctrl.get("grip") or 0.0)
            stick = bool(ctrl.get("stick_click")) or g >= (self.cfg.engage_off if self._stick_down else self.cfg.engage_on)
            want = (not self.engaged) if (stick and not self._stick_down) else self.engaged
            self._stick_down = stick
        if want and tracked and not self.engaged:
            self.engaged = True
            self.clutch_id += 1
            self._anchor_pos = tuple(ctrl["pos"])
            self._anchor_quat = q_norm(tuple(ctrl["quat"]))
        elif (not want or not tracked) and self.engaged:
            self.engaged = False

        msg = {"type": "ee_delta", "engaged": self.engaged, "clutch_id": self.clutch_id,
               "dpos": [0.0, 0.0, 0.0], "drot": [0.0, 0.0, 0.0], "gripper": self.gripper}
        if self.engaged:
            d = [(c - a) * self.cfg.pos_scale for c, a in zip(ctrl["pos"], self._anchor_pos)]
            dpos = xr_to_robot_vec(d, self.cfg.yaw_deg)
            n = math.sqrt(sum(c * c for c in dpos))
            if n > self.cfg.max_step_m:
                dpos = tuple(c * self.cfg.max_step_m / n for c in dpos)
            # world-frame delta rotation: q_now * q_anchor^-1
            dq = q_mul(q_norm(tuple(ctrl["quat"])), q_conj(self._anchor_quat))
            rv = q_to_rotvec(dq)
            drot = xr_to_robot_vec([c * self.cfg.rot_scale for c in rv], self.cfg.yaw_deg)
            if self.cfg.rot_mode == "yaw":
                drot = yaw_only(drot)
            elif self.cfg.rot_mode == "none":
                drot = (0.0, 0.0, 0.0)
            msg["dpos"] = [round(c, 4) for c in dpos]
            msg["drot"] = [round(c, 4) for c in drot]
        out.append(msg)
        return out


# ---------- robot frame -> WebXR frame (for the AR overlay) ----------

def robot_to_xr_vec(v, yaw_deg=0.0):
    """Inverse of xr_to_robot_vec."""
    rx, ry, rz = v
    if yaw_deg:
        c, s = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
        rx, ry = c * rx + s * ry, -s * rx + c * ry
    return (-ry, rz, -rx)


def mat_to_quat(cols):
    """Rotation matrix given by its 3 columns -> quaternion (x, y, z, w)."""
    (m00, m10, m20), (m01, m11, m21), (m02, m12, m22) = cols
    tr = m00 + m11 + m22
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        return q_norm(((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s))
    if m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2
        return q_norm((0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s))
    if m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2
        return q_norm(((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s))
    s = math.sqrt(1.0 + m22 - m00 - m11) * 2
    return q_norm(((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s))


def robot_base_quat_xr(yaw_deg=0.0):
    """Orientation of the robot base frame expressed in WebXR coordinates."""
    return mat_to_quat([robot_to_xr_vec(e, yaw_deg) for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1))])


HOME_POS = (0.25, 0.0, 0.20)     # placeholder EE pose when no robot state is available
HOME_QUAT = (0.0, 0.0, 0.0, 1.0)  # identity = gripper pointing down (-z), fingers along y


class Viz:
    """Tracks what the AR overlay should show, all in the robot base frame.

    target : where the operator is commanding the gripper (ghost). Anchored to the robot's measured EE
             at the start of each clutch, so it matches what the robot bridge computes.
    actual : measured EE from the robot's state message (None until the robot reports ee_pos).
    base   : robot base pose in WebXR space; set by calibrate() (controller held at the real gripper tip).
    """

    def __init__(self, yaw_deg=0.0):
        self.yaw_deg = yaw_deg
        self.base_quat = robot_base_quat_xr(yaw_deg)
        self.target_pos, self.target_quat = HOME_POS, HOME_QUAT
        self.gripper = None
        self.engaged = False
        self._anchor = None  # (clutch_id, pos, quat)
        self.calibrated = False
        # default: put the home gripper 0.4 m in front of the start point, 1.0 m above the floor
        self.base_pos = self._offset_for((0.0, 1.0, -0.4), HOME_POS)

    def _offset_for(self, xr_point, robot_point):
        r = robot_to_xr_vec(robot_point, self.yaw_deg)
        return tuple(a - b for a, b in zip(xr_point, r))

    def update(self, cmd, state):
        """cmd: last ee_delta from the mapper (or None). state: last robot state (or None)."""
        if cmd is None:
            return
        self.engaged = cmd["engaged"]
        if cmd["gripper"] is not None:
            self.gripper = cmd["gripper"]
        if not self.engaged:
            self._anchor = None
            return
        if self._anchor is None or self._anchor[0] != cmd["clutch_id"]:
            pos, quat = self.target_pos, self.target_quat
            if state and state.get("ee_pos") and state.get("ee_quat"):
                pos, quat = tuple(state["ee_pos"]), tuple(state["ee_quat"])
            self._anchor = (cmd["clutch_id"], pos, quat)
        _, p0, q0 = self._anchor
        self.target_pos = tuple(a + d for a, d in zip(p0, cmd["dpos"]))
        self.target_quat = q_norm(q_mul(rotvec_to_q(cmd["drot"]), q0))

    def calibrate(self, ctrl_pos, state):
        """Operator holds the controller at the real gripper tip: align the overlay to it."""
        ref = tuple(state["ee_pos"]) if state and state.get("ee_pos") else self.target_pos
        self.base_pos = self._offset_for(ctrl_pos, ref)
        self.calibrated = True

    def message(self, state, robot_status):
        actual = None
        if state and state.get("ee_pos") and state.get("ee_quat"):
            actual = {"pos": list(state["ee_pos"]), "quat": list(state["ee_quat"]),
                      "gripper": state.get("gripper")}
        r = lambda v: [round(c, 4) for c in v]
        return {"type": "viz", "engaged": self.engaged, "robot": robot_status, "calibrated": self.calibrated,
                "base": {"pos": r(self.base_pos), "quat": r(self.base_quat)},
                "target": {"pos": r(self.target_pos), "quat": r(self.target_quat), "gripper": self.gripper},
                "actual": actual}


# ---------- hub sample (teleop hub at ws://HOST:8800/ws, channel "teleop") ----------

HUB_FRAME = ("Quest local-floor origin (floor point under the headset at session start), "
             "+x forward (direction faced at start), +y left, +z up, metres; quat xyzw; "
             "pos/quat absolute, dpos/drot relative to the clutch-on instant")


def _clean(v):
    return [round(c, 4) + 0.0 for c in v]  # + 0.0 turns -0.0 into 0.0


def hub_sample(ctrl, cmd, mapper, yaw_deg=0.0):
    """One teleop sample for the hub, all in the robot-aligned frame described by HUB_FRAME.

    grip = gripper closure 0 (open) .. 1 (closed); None until the first trigger press (leave the gripper as is).
    """
    tracked = bool(ctrl and ctrl.get("tracked", True) and ctrl.get("pos") and ctrl.get("quat"))
    pos = quat = None
    if tracked:
        pos = _clean(xr_to_robot_vec(ctrl["pos"], yaw_deg))
        q = ctrl["quat"]
        quat = _clean((*xr_to_robot_vec(q[:3], yaw_deg), q[3]))
    g = mapper.gripper
    return {
        "type": "teleop",
        "input": (ctrl or {}).get("input"),        # "controller" | "hand" | None (not tracked)
        "tracked": tracked,
        "pos": pos,
        "quat": quat,
        "clutch": bool(cmd and cmd["engaged"]),
        "clutch_id": mapper.clutch_id,
        "dpos": _clean(cmd["dpos"]) if cmd else [0.0, 0.0, 0.0],
        "drot": _clean(cmd["drot"]) if cmd else [0.0, 0.0, 0.0],
        "grip": None if g is None else round(1.0 - g, 3),
        "recording": mapper.recording,
    }
