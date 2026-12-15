"""Fake hub that only feeds subscribers with synthetic depth frames (hub depth-channel format) for testing.

Scene in the robot base frame: table plane, a box, a green cider can (grasp target), and a ball sliding left/right. A camera 0.8 m above
(0.3, 0, 0) looks straight down; points are sent in that camera frame (x right, y down, z forward, mm).
The matching calibration is sim/depth_calib.fake.json.

    python sim/depth_fake.py --port 8898
    python sim/serve.py --xr-port 8771 --depth-hub ws://127.0.0.1:8898/ws --depth-calib sim/depth_calib.fake.json
"""

import argparse
import asyncio
import json
import math
import struct
import time

from websockets.asyncio.server import serve

TABLE_Z = -0.045
CAM_T = (0.3, 0.0, 0.8)
CAM_AXES = ((0, -1, 0), (-1, 0, 0), (0, 0, -1))   # camera x, y, z expressed in the base frame


def to_cam(p):
    d = [p[i] - CAM_T[i] for i in range(3)]
    return [sum(a[i] * d[i] for i in range(3)) for a in CAM_AXES]


def scene(t):
    pts = []
    for i in range(0, 56, 1):          # table, 1 cm grid
        for j in range(-45, 46, 1):
            pts.append(((i / 100.0, j / 100.0, TABLE_Z), (200, 200, 200)))
    bx, by, bh = 0.32, 0.18, 0.09      # box top, 8 x 8 cm, 9 cm tall
    for i in range(-4, 5):
        for j in range(-4, 5):
            pts.append(((bx + i / 100.0, by + j / 100.0, TABLE_Z + bh), (170, 130, 90)))   # cardboard box
    kx, ky, kr, kh = 0.27, -0.02, 0.033, 0.12   # cider can (green), the grasp target
    for i in range(-7, 8):
        for j in range(-7, 8):
            x, y = i / 200.0, j / 200.0
            if x * x + y * y < kr * kr:
                pts.append(((kx + x, ky + y, TABLE_Z + kh), (40, 170, 70)))
    for a in range(0, 360, 15):        # a ring of side points (a top-down camera sees a little of the rim)
        for zz in range(2, int(kh * 100), 2):
            pts.append(((kx + kr * math.cos(math.radians(a)), ky + kr * math.sin(math.radians(a)), TABLE_Z + zz / 100.0), (30, 140, 60)))
    cx, cy, r = 0.36, -0.22 + 0.08 * math.sin(t * 0.6), 0.035   # ball, upper hemisphere
    for i in range(-7, 8):
        for j in range(-7, 8):
            x, y = i / 200.0, j / 200.0
            if x * x + y * y < r * r:
                pts.append(((cx + x, cy + y, TABLE_Z + r + math.sqrt(r * r - x * x - y * y)), (230, 70, 70)))
    return pts


def frame(n, t):
    pts = scene(t)
    header = json.dumps({"type": "depth", "t": time.time(), "frame": n, "count": len(pts), "unit": "mm",
                         "frame_id": "camera"}).encode()
    body = bytearray()
    for p, rgb in pts:
        c = to_cam(p)
        body += struct.pack("<hhhBBB", *(int(round(v * 1000)) for v in c), *rgb)
    return struct.pack("<I", len(header)) + header + bytes(body)


async def handler(ws):
    first = json.loads(await ws.recv())
    await ws.send(json.dumps({"type": "ready", "channel": first.get("channel")}))
    if first.get("channel") != "subscribe":
        return
    n, t0 = 0, time.time()
    while True:
        n += 1
        await ws.send(frame(n, time.time() - t0))
        await ws.send(json.dumps({"type": "state", "team": {"t": time.time(), "joints": [0, 0, 0, 0, 0, 0]}}))
        await asyncio.sleep(0.2)


async def main(port):
    async with serve(handler, "127.0.0.1", port, max_size=2 ** 20):
        print(f"fake depth hub: ws://127.0.0.1:{port}/ws")
        await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8898)
    asyncio.run(main(ap.parse_args().port))
