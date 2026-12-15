"""Maps one Quest controller to single-arm end-effector commands.

Only two controller inputs are used:
  - THUMBSTICK click (or a press of the side GRIP button) toggles following. While following, the controller's motion since the click
    is sent as a delta (position + rotation) in the robot base frame. Click again to stop; the robot
    holds and the operator can re-center their hand, then click to continue (like lifting a mouse).
  - TRIGGER toggles the gripper: 1st press opens, next press closes, and so on. Until the first
    press no gripper command is sent (gripper = None), so the robot keeps its current gripper state.
    "hold" mode (hold = closed) is still available.
  Hand-tracking fallback: fist held = following, pinch = trigger.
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
            self._last_input = kind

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
