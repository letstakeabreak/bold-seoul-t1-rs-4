"""Simulation server: serves sim/web and streams teleop sessions to the browser over /feed.

The sim never talks to the robot or the hub. It reads the teleop session logs (teleop/logs/*.jsonl written by
teleop/server.py) so it cannot interfere with the live link:
  live   : follows the newest log in the --logs folders as it grows (switches when a new session starts)
  replay : plays a chosen log with its original timing (the browser picks it from /api/logs)

Run:
    source ~/dream-env/bin/activate
    python -u sim/serve.py --logs teleop/logs [--logs other/teleop/logs] [--port 8770]
    open http://localhost:8770
    add --xr-port 8771 to serve the in-headset view (xr.html) over https on the LAN
"""

import argparse
import asyncio
import json
import ssl
import sys
import time
from http import HTTPStatus
from pathlib import Path

from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Response

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
sys.path.insert(0, str(ROOT.parent / "teleop"))
from mapper import ArmMapper, mat_to_quat, q_mul, xr_to_robot_vec  # noqa: E402

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
         ".json": "application/json", ".glb": "model/gltf-binary", ".png": "image/png", ".svg": "image/svg+xml"}
LOG_DIRS: list[Path] = []
FRAME_DT = 1 / 30

# WebXR -> robot-aligned frame (+x forward, +y left, +z up) as a quaternion; a camera pose in that frame is
# Q_A * q_xr (the XR camera looks along its -z with +y up, exactly what three.js cameras expect).
Q_A = mat_to_quat([xr_to_robot_vec(e) for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1))])


def all_logs():
    out = []
    for d in LOG_DIRS:
        for p in d.glob("*.jsonl"):
            st = p.stat()
            out.append((st.st_mtime, p, st.st_size))
    out.sort(reverse=True)
    return out


def log_summary(p: Path):
    episodes = stops = n = 0
    t0 = t1 = None
    with p.open() as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            n += 1
            t = r.get("t_server")
            if t is not None:
                t0 = t if t0 is None else t0
                t1 = t
            m = r.get("msg") if r.get("type") == "hub_tx" else r
            if m.get("type") == "episode" and m.get("state") == "start":
                episodes += 1
            if m.get("type") == "stop":
                stops += 1
    return {"lines": n, "episodes": episodes, "stops": stops, "duration": round((t1 or 0) - (t0 or 0), 1)}


def process_request(connection, request):
    path = request.path.split("?")[0]
    if path == "/feed":
        return None
    if path == "/api/logs":
        items = []
        for mtime, p, size in all_logs()[:40]:
            items.append({"name": p.name, "path": str(p), "size": size, "mtime": mtime, **log_summary(p)})
        return _respond(json.dumps(items).encode(), "application/json")
    if path == "/obstacles.json":
        return _respond(json.dumps(obstacles_doc()).encode(), "application/json")
    name = "index.html" if path in ("/", "") else path.lstrip("/")
    f = (WEB / name).resolve()
    if WEB not in f.parents or not f.is_file():
        return connection.respond(HTTPStatus.NOT_FOUND, "not found\n")
    return _respond(f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))


DEPTH = None   # DepthObstacles when --depth-hub is given


def obstacles_doc():
    """Static obstacles (web/obstacles.json) plus live depth voxels from the hub, if any."""
    try:
        doc = json.loads((WEB / "obstacles.json").read_text())
    except (OSError, ValueError):
        doc = {"obstacles": []}
    if DEPTH is not None:
        doc["points"] = DEPTH.snapshot()
    return doc


def _respond(body, ctype):
    headers = Headers([("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store")])
    return Response(HTTPStatus.OK, "OK", headers, body)


class Session:
    """Turns log rows into the sim state. Prefers what was actually sent (hub_tx / ee_delta); falls back to
    re-running the mapper on raw Quest poses for logs recorded without a link."""

    def __init__(self):
        self.mapper = ArmMapper()
        self.has_sent = False
        self.state = {"clutch": False, "clutch_id": 0, "dpos": [0, 0, 0], "drot": [0, 0, 0], "grip": None,
                      "recording": False, "input": None, "head": None, "ctrl": None, "joints": None, "link": None}
        self.events = []
        self.rate_n = 0

    def feed(self, r):
        typ = r.get("type")
        t = r.get("t_server")
        if typ == "pose":
            self.rate_n += 1
            head = r.get("head")
            if head and head.get("pos"):
                self.state["head"] = {"pos": list(xr_to_robot_vec(head["pos"])),
                                      "quat": list(q_mul(Q_A, tuple(head["quat"])))}
            c = r.get("right")
            if c and c.get("pos") and c.get("quat"):
                self.state["ctrl"] = {"pos": list(xr_to_robot_vec(c["pos"])), "quat": list(q_mul(Q_A, tuple(c["quat"])))}
            self.state["input"] = (c or {}).get("input")
            if not self.has_sent:
                for m in self.mapper.update(c):
                    if m["type"] == "ee_delta":
                        self.state.update(clutch=m["engaged"], clutch_id=m["clutch_id"], dpos=m["dpos"], drot=m["drot"],
                                          grip=None if m["gripper"] is None else 1 - m["gripper"],
                                          recording=self.mapper.recording)
                    else:
                        self.events.append({**m, "t": t})
        elif typ == "hub_tx":
            self.has_sent = True
            m = r["msg"]
            if m.get("type") == "teleop":
                self.state.update({k: m.get(k) for k in ("clutch", "clutch_id", "dpos", "drot", "grip", "recording")})
                self.state["link"] = "hub"
            else:
                self.events.append({**m, "t": t})
        elif typ == "ee_delta":
            self.has_sent = True
            g = r.get("gripper")
            self.state.update(clutch=r["engaged"], clutch_id=r["clutch_id"], dpos=r["dpos"], drot=r["drot"],
                              grip=None if g is None else 1 - g)
            self.state["link"] = "robot"
        elif typ in ("episode", "stop"):
            self.events.append({**r, "t": t})
        elif typ == "state" and r.get("joints"):
            self.state["joints"] = r["joints"]

    def frame(self, mode, source, t):
        ev, self.events = self.events, []
        return {"type": "frame", "mode": mode, "source": source, "t": t, **self.state, "events": ev}


async def stream_live(ws):
    path, f, sess = None, None, Session()
    last_rate_t, rate = time.monotonic(), 0.0
    try:
        while True:
            newest = all_logs()
            if newest and newest[0][1] != path:
                if f:
                    f.close()
                path = newest[0][1]
                f = path.open()
                sess = Session()
                for line in f:                      # catch up on the session so far (mapper state, toggles)
                    _feed_line(sess, line)
                sess.events = []
                await ws.send(json.dumps({"type": "session", "mode": "live", "source": path.name}))
            if f:
                for line in f:
                    _feed_line(sess, line)
            now = time.monotonic()
            if now - last_rate_t >= 1:
                rate, sess.rate_n, last_rate_t = sess.rate_n / (now - last_rate_t), 0, now
            fr = sess.frame("live", path.name if path else None, time.time())
            fr["quest_hz"] = round(rate, 1)
            fr["age"] = round(time.time() - path.stat().st_mtime, 2) if path else None
            await ws.send(json.dumps(fr))
            await asyncio.sleep(FRAME_DT)
    finally:
        if f:
            f.close()


async def stream_replay(ws, path: Path, speed: float):
    rows = []
    with path.open() as f:
        for line in f:
            try:
                rows.append(json.loads(line))
            except ValueError:
                pass
    rows = [r for r in rows if r.get("t_server") is not None]
    if not rows:
        return
    await ws.send(json.dumps({"type": "session", "mode": "replay", "source": path.name,
                              "duration": rows[-1]["t_server"] - rows[0]["t_server"]}))
    while True:
        sess, t0, start, i = Session(), rows[0]["t_server"], time.monotonic(), 0
        while i < len(rows):
            now_log = t0 + (time.monotonic() - start) * speed
            while i < len(rows) and rows[i]["t_server"] <= now_log:
                sess.feed(rows[i])
                i += 1
            fr = sess.frame("replay", path.name, now_log - t0)
            await ws.send(json.dumps(fr))
            await asyncio.sleep(FRAME_DT)
        await ws.send(json.dumps({"type": "replay_end"}))
        await asyncio.sleep(1.5)


def _feed_line(sess, line):
    try:
        sess.feed(json.loads(line))
    except (ValueError, KeyError, TypeError):
        pass


async def handler(ws):
    task = asyncio.create_task(stream_live(ws))
    try:
        async for raw in ws:
            try:
                cmd = json.loads(raw)
            except ValueError:
                continue
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if cmd.get("cmd") == "replay":
                p = Path(cmd["path"]).resolve()
                if not any(d.resolve() in p.parents for d in LOG_DIRS):
                    continue
                task = asyncio.create_task(stream_replay(ws, p, float(cmd.get("speed", 1.0))))
            else:
                task = asyncio.create_task(stream_live(ws))
    except ConnectionClosed:
        pass
    finally:
        task.cancel()


def static_only(connection, request):
    """LAN https port for the Quest: static files only (no logs API, no feed)."""
    path = request.path.split("?")[0]
    if path == "/feed" or path.startswith("/api/"):
        return connection.respond(HTTPStatus.NOT_FOUND, "not found\n")
    if path in ("/", ""):
        request.path = "/xr.html"
    return process_request(connection, request)


async def main(port, xr_port, certs):
    if DEPTH is not None:
        asyncio.get_running_loop().create_task(DEPTH.run())
        print(f"depth: subscribing {DEPTH.url}  calib: {DEPTH.calib_path}")
    async with serve(handler, "127.0.0.1", port, process_request=process_request):
        print(f"sim: http://localhost:{port}   logs: {', '.join(str(d) for d in LOG_DIRS)}")
        if xr_port:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(certs / "cert.pem", certs / "key.pem")
            xr = await serve(handler, "0.0.0.0", xr_port, process_request=static_only, ssl=ctx)
            print(f"xr:  https://<this-mac-ip>:{xr_port}/xr.html  (Quest browser)")
        await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--logs", action="append", help="teleop log folder (repeatable); default teleop/logs")
    ap.add_argument("--xr-port", type=int, default=0, help="also serve xr.html over https on the LAN (e.g. 8771)")
    ap.add_argument("--certs", default=str(ROOT.parent / "teleop" / "certs"), help="folder with cert.pem/key.pem")
    ap.add_argument("--depth-hub", help="hub WebSocket to read the depth channel from, e.g. ws://172.16.71.53:8800/ws")
    ap.add_argument("--depth-calib", default=str(ROOT / "depth_calib.json"),
                    help="base_T_camera (4x4 row-major, metres) for the depth camera")
    a = ap.parse_args()
    if a.depth_hub:
        from depth import DepthObstacles
        DEPTH = DepthObstacles(a.depth_hub, a.depth_calib)
    LOG_DIRS = [Path(p).expanduser().resolve() for p in (a.logs or [str(ROOT.parent / "teleop" / "logs")])]
    asyncio.run(main(a.port, a.xr_port, Path(a.certs).expanduser()))
