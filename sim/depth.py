"""Depth point cloud -> obstacle points for the sim (hub `depth` channel, spec: quest/BRIEF_V2.md, specs/F1).

Subscribes to the hub (`{"channel":"subscribe"}`) and reads:
  binary frames : 4-byte little-endian JSON length, JSON header {"type":"depth","frame_id":"camera","unit":"mm",..},
                  then per point int16 x,y,z (mm, camera frame) + uint8 r,g,b  (9 bytes per point)
  text "state"  : real robot joints, used to drop points on the robot itself
Points go to the robot base frame with a calibration file (base_T_camera, 4x4 row-major, metres), are cropped to
the work area above the table, self-filtered against the real arm, and voxelised. Nothing is sent anywhere.
"""

import asyncio
import json
import math
import struct
import time
from pathlib import Path

from websockets.asyncio.client import connect

ROOT = Path(__file__).resolve().parent
TABLE_Z = -0.045
VOXEL = 0.03                                   # m
MIN_PTS = 3                                    # points per voxel to count (drops speckle)
MAX_VOX = 600
CROP = ((-0.15, 0.55), (-0.5, 0.5), (TABLE_Z + 0.012, 0.45))   # x, y, z in the base frame
SELF_R = 0.06                                  # drop points within this distance of the real arm's links
CELL = 0.02                                    # environment height-map cell (m)
OBJ_MIN_H, OBJ_MAX_FOOT = 0.03, 0.14           # target object: at least 3 cm tall, footprint under 14 cm


def parse_frame(buf):
    n = struct.unpack_from("<I", buf, 0)[0]
    header = json.loads(buf[4:4 + n])
    body = memoryview(buf)[4 + n:]
    count = min(int(header.get("count", len(body) // 9)), len(body) // 9)
    pts = [struct.unpack_from("<hhhBBB", body, 9 * i) for i in range(count)]
    return header, pts


def mat_row_major(a):
    return [a[0:4], a[4:8], a[8:12], a[12:16]]


def matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def rot_z(t):
    c, s = math.cos(t), math.sin(t)
    return [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]


class ArmFK:
    """Link origins of the B601-DM from rebot.joints.json (same model as kin.js)."""

    def __init__(self, path=ROOT / "web" / "assets" / "rebot.joints.json"):
        body = json.loads(Path(path).read_text())["bodies"][0]
        self.orig = [mat_row_major(body["joints"][f"joint{i}"]["origin"]) for i in range(1, 7)]
        self.sign = [body["joints"][f"joint{i}"].get("sign", 1) for i in range(1, 7)]
        self.tcp = body["tcp_m"]

    def points(self, q):
        T = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
        out = [(0.0, 0.0, 0.0)]
        for i in range(6):
            T = matmul(T, matmul(self.orig[i], rot_z(self.sign[i] * q[i])))
            out.append((T[0][3], T[1][3], T[2][3]))
        out.append(tuple(T[r][3] - T[r][2] * self.tcp for r in range(3)))
        return out


def seg_dist(p, a, b):
    ab = [b[i] - a[i] for i in range(3)]
    ap = [p[i] - a[i] for i in range(3)]
    L = sum(x * x for x in ab)
    t = 0.0 if L < 1e-12 else max(0.0, min(1.0, sum(ap[i] * ab[i] for i in range(3)) / L))
    return math.dist(p, [a[i] + t * ab[i] for i in range(3)])


class DepthObstacles:
    def __init__(self, url, calib_path):
        self.url = url
        self.calib_path = Path(calib_path) if calib_path else None
        self.fk = ArmFK()
        self.joints = None
        self.voxels = []
        self.mesh = None
        self.target = None
        self.status = {"connected": False, "frames": 0, "points": 0, "voxels": 0, "calibrated": False,
                       "last": None, "error": None}

    def calib(self):
        if not self.calib_path or not self.calib_path.is_file():
            return None
        try:
            return mat_row_major(json.loads(self.calib_path.read_text())["base_T_camera"])
        except (ValueError, KeyError, TypeError):
            return None

    def process(self, pts_mm):
        M = self.calib()
        self.status["calibrated"] = M is not None
        if M is None:
            self.voxels, self.mesh, self.target = [], None, None
            return
        arm = self.fk.points(self.joints) if self.joints else None
        segs = list(zip(arm[:-1], arm[1:])) if arm else []
        (x0, x1), (y0, y1), (z0, z1) = CROP
        nx, ny = int(round((x1 - x0) / CELL)), int(round((y1 - y0) / CELL))
        hz = [None] * (nx * ny)                    # height map: max z per cell, with its colour
        hc = [0] * (nx * ny)
        above = []                                 # points above the table (obstacle / object candidates)
        for x, y, z, r, g, b in pts_mm:
            if x == 0 and y == 0 and z == 0:
                continue
            cx, cy, cz = x / 1000.0, y / 1000.0, z / 1000.0
            px = M[0][0] * cx + M[0][1] * cy + M[0][2] * cz + M[0][3]
            py = M[1][0] * cx + M[1][1] * cy + M[1][2] * cz + M[1][3]
            pz = M[2][0] * cx + M[2][1] * cy + M[2][2] * cz + M[2][3]
            if not (x0 < px < x1 and y0 < py < y1 and TABLE_Z - 0.03 < pz < z1):
                continue
            k = int((px - x0) / CELL) * ny + int((py - y0) / CELL)
            if 0 <= k < nx * ny and (hz[k] is None or pz > hz[k]):
                hz[k], hc[k] = pz, (r << 16) | (g << 8) | b
            if pz > z0:
                above.append((px, py, pz, r, g, b))
        # voxels, dropping the real arm
        grid = {}
        for p in above:
            k = (int(p[0] // VOXEL), int(p[1] // VOXEL), int(p[2] // VOXEL))
            e = grid.setdefault(k, [0, 0, 0, 0])
            e[0] += 1; e[1] += p[3]; e[2] += p[4]; e[3] += p[5]
        vox = {}
        for k, (n, r, g, b) in grid.items():
            if n < MIN_PTS:
                continue
            c = tuple((k[i] + 0.5) * VOXEL for i in range(3))
            if segs and min(seg_dist(c, a, b_) for a, b_ in segs) < SELF_R:
                continue
            vox[k] = (n, c, (r / n, g / n, b / n))
        # target object: connected voxel cluster that looks most like a green drink (cider), else the most compact one
        self.target = self.find_target(vox)
        tgt = self.target
        keep = []
        for k, (n, c, _) in vox.items():
            if tgt and math.hypot(c[0] - tgt["c"][0], c[1] - tgt["c"][1]) < tgt["r"] + VOXEL:
                continue                           # the target is not an obstacle
            keep.append((n, c))
        keep.sort(reverse=True)
        self.voxels = [[round(v, 3) for v in c] for _, c in keep[:MAX_VOX]]
        if tgt:                                    # flatten the target out of the environment mesh
            for i in range(nx):
                for j in range(ny):
                    k = i * ny + j
                    if hz[k] is not None and math.hypot(x0 + (i + .5) * CELL - tgt["c"][0], y0 + (j + .5) * CELL - tgt["c"][1]) < tgt["r"] + CELL:
                        hz[k] = TABLE_Z
        self.mesh = {"x0": x0, "y0": y0, "cell": CELL, "nx": nx, "ny": ny,
                     "z": [None if v is None else round(v, 3) for v in hz], "c": hc}

    def find_target(self, vox):
        seen, best = set(), None
        for k0 in vox:
            if k0 in seen:
                continue
            comp, stack = [], [k0]
            seen.add(k0)
            while stack:
                k = stack.pop()
                comp.append(k)
                for d in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)):
                    nb = (k[0] + d[0], k[1] + d[1], k[2] + d[2])
                    if nb in vox and nb not in seen:
                        seen.add(nb); stack.append(nb)
            cs = [vox[k][1] for k in comp]
            xs, ys, zs = [c[0] for c in cs], [c[1] for c in cs], [c[2] for c in cs]
            foot = max(max(xs) - min(xs), max(ys) - min(ys)) + VOXEL
            top = max(zs) + VOXEL / 2
            if foot > OBJ_MAX_FOOT or top - TABLE_Z < OBJ_MIN_H:
                continue
            n = sum(vox[k][0] for k in comp)
            r = sum(vox[k][2][0] * vox[k][0] for k in comp) / n
            g = sum(vox[k][2][1] * vox[k][0] for k in comp) / n
            b = sum(vox[k][2][2] * vox[k][0] for k in comp) / n
            green = g - max(r, b)                  # cider bottles / cans are green
            score = green + 0.2 * n / (foot / VOXEL) ** 2
            if best is None or score > best[0]:
                cx, cy = sorted(xs)[len(xs) // 2], sorted(ys)[len(ys) // 2]
                best = (score, {"name": "cider" if green > 15 else "object", "c": [round(cx, 3), round(cy, 3)],
                                "r": round(min(0.05, max(0.025, foot / 2 - 0.005)), 3),
                                "h": round(top - TABLE_Z, 3), "rgb": [int(r), int(g), int(b)]})
        return best[1] if best else None

    def snapshot(self):
        age = time.time() - self.status["last"] if self.status["last"] else None
        fresh = age is not None and age < 1.5
        return {"r": VOXEL / 2, "p": self.voxels if fresh else [], "age": None if age is None else round(age, 2),
                "mesh": self.mesh if fresh else None, "target": self.target if fresh else None,
                "status": {**self.status, "voxels": len(self.voxels) if fresh else 0}}

    async def run(self):
        while True:
            try:
                async with connect(self.url, open_timeout=3, max_size=2 ** 20) as ws:
                    await ws.send(json.dumps({"channel": "subscribe"}))
                    self.status.update(connected=True, error=None)
                    async for m in ws:
                        if isinstance(m, (bytes, bytearray)):
                            header, pts = parse_frame(m)
                            if header.get("type") != "depth":
                                continue
                            self.process(pts)
                            self.status.update(frames=self.status["frames"] + 1, points=len(pts), last=time.time())
                        else:
                            try:
                                d = json.loads(m)
                            except ValueError:
                                continue
                            if d.get("type") == "state":
                                j = (d.get("team") or d).get("joints")
                                if isinstance(j, list) and len(j) == 6:
                                    self.joints = j
            except Exception as e:  # reconnect on any link error
                self.status.update(connected=False, error=repr(e)[:120])
            await asyncio.sleep(2)
