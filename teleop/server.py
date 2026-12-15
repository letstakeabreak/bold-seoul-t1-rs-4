"""Quest teleop receiver: serves the WebXR page and logs controller poses streamed over a WebSocket.

Run:
    source ~/dream-env/bin/activate
    python teleop/server.py            # serves http://localhost:8000
    adb reverse tcp:8000 tcp:8000      # Quest's localhost:8000 -> this Mac
Then open http://localhost:8000 in the Quest Browser and press "Start AR".

Each session is written to teleop/logs/<timestamp>.jsonl (one message per line, plus t_server):
    "pose"     : raw Quest sample (controller/hand pose and buttons), ~72-90 Hz
    "ee_delta" : command actually sent to the robot computer, --rate Hz (only with --robot)
    "state"    : robot state streamed back by the robot computer (only with --robot)

Robot forwarding (the arm is driven by another computer, see teleop/PROTOCOL.md):
    python teleop/server.py --https --robot ws://<robot-pc-ip>:9000
    python teleop/fake_robot.py        # local stand-in for the robot computer
"""

import argparse
import asyncio
import json
import socket
import ssl
import subprocess
import time
from http import HTTPStatus
from pathlib import Path

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Response

from mapper import HUB_FRAME, ArmMapper, MapperConfig, Viz, hub_sample

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
LOGS = ROOT / "logs"
CERTS = ROOT / "certs"
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css"}


def process_request(connection, request):
    """Serve static files for plain HTTP requests; let /ws upgrade to a WebSocket."""
    if request.path == "/ws":
        return None
    name = "index.html" if request.path in ("/", "") else request.path.lstrip("/").split("?")[0]
    path = (WEB / name).resolve()
    if WEB not in path.parents or not path.is_file():
        return connection.respond(HTTPStatus.NOT_FOUND, "not found\n")
    body = path.read_bytes()
    headers = Headers([
        ("Content-Type", CONTENT_TYPES.get(path.suffix, "application/octet-stream")),
        ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store"),
    ])
    return Response(HTTPStatus.OK, "OK", headers, body)


def fmt(ctrl):
    if not ctrl or not ctrl.get("pos"):
        return "-"
    x, y, z = ctrl["pos"]
    flags = "".join(k[0].upper() for k in ("a", "b") if ctrl.get(k))
    if ctrl.get("stick_click"):
        flags += " STICK"
    if "pressed_ids" in ctrl:
        sx, sy = ctrl.get("thumbstick", [0, 0])
        flags += f" stick=({sx:+.2f},{sy:+.2f}) pressed={ctrl['pressed_ids']} touched={ctrl['touched_ids']}"
    kind = "hand" if ctrl.get("input") == "hand" else "ctrl"
    num = lambda k: ctrl.get(k) if isinstance(ctrl.get(k), (int, float)) else float("nan")
    extra = f" pinch={num('pinch_m') * 100:.1f}cm curl={num('curl_ratio'):.2f}" if kind == "hand" else ""
    return (f"{kind} pos=({x:+.3f},{y:+.3f},{z:+.3f}) trig={num('trigger'):.2f} "
            f"grip={num('grip'):.2f}{extra} {flags}")


class RobotLink:
    """Keeps a WebSocket to the robot computer and sends the newest command at a fixed rate.

    While a Quest session is open, every sent command and every received robot state is also
    written to that session's log (self.log), so one file holds the whole episode.
    """

    def __init__(self, url, rate_hz):
        self.url, self.period = url, 1.0 / rate_hz
        self.latest = None
        self.urgent = []          # e-stops etc., never dropped
        self.seq = 0
        self.connected = False
        self.last_state = None
        self.log = None           # file handle of the current Quest session log
        self.state_count = 0
        self.last_pose = time.monotonic()
        self.pending = {}
        self.rtts = []
        self.coalesced = 0
        self.expired = 0
        self.dirty = False
        self.telemetry = "RTT=-"
        self.last_report = time.monotonic()

    def release(self):
        MAPPER.engaged = False
        MAPPER._stick_down = True
        self.push([dict(type="ee_delta", engaged=False, clutch_id=MAPPER.clutch_id,
                        dpos=[0, 0, 0], drot=[0, 0, 0], gripper=None)])

    def report(self):
        now = time.time()
        for seq, sent in list(self.pending.items()):
            if now - sent > 5:
                del self.pending[seq]
                self.expired += 1
        avg = sum(self.rtts) / len(self.rtts) if self.rtts else None
        peak = max(self.rtts) if self.rtts else None
        record = dict(type="link_telemetry", t_server=now, rtt_ms=avg,
                      rtt_max_ms=peak, coalesced=self.coalesced,
                      unacked=len(self.pending), expired=self.expired,
                      queue=len(self.urgent) + int(self.dirty))
        self.telemetry = (f"RTT={avg:.1f}ms" if avg is not None else "RTT=-") + f" unacked={len(self.pending)} coalesced={self.coalesced} expired={self.expired} queue={record['queue']}"
        print("[robot] " + self.telemetry + (" WARNING RTT > 100 ms" if peak is not None and peak > 100 else ""))
        if self.log is not None:
            self.log.write(json.dumps(record) + "\n")
        self.rtts.clear()

    def push(self, msgs):
        for m in msgs:
            if m["type"] == "ee_delta":
                if self.dirty:
                    self.coalesced += 1
                self.latest = m
                self.dirty = True
            else:
                self.urgent.append(m)

    async def run(self):
        while True:
            try:
                async with connect(self.url, open_timeout=3) as ws:
                    self.release()
                    self.pending.clear()
                    self.last_state = None
                    self.connected = True
                    print(f"[robot] connected {self.url}")
                    reader = asyncio.create_task(self._read(ws))
                    try:
                        while True:
                            if time.monotonic() - self.last_pose > 0.3 and MAPPER.engaged:
                                self.release()
                                print("[robot] Quest pose watchdog: following off")
                            if time.monotonic() - self.last_report >= 1:
                                self.report()
                                self.last_report = time.monotonic()
                            if reader.done():
                                await reader
                                raise ConnectionError("robot reader closed")
                            while self.urgent:
                                await self._send(ws, self.urgent.pop(0))
                            if self.latest is not None:
                                if self.tags:
                                    await self._send(ws, {**self.latest, "event": self.tags.pop(0)})
                                else:
                                    await self._send(ws, self.latest)
                                self.dirty = False
                            await asyncio.sleep(self.period)
                    finally:
                        reader.cancel()
                        await asyncio.gather(reader, return_exceptions=True)
            except Exception as e:  # reconnect on any link error
                if self.connected:
                    print(f"[robot] disconnected: {e!r}")
                self.connected = False
                await asyncio.sleep(1.0)

    async def _send(self, ws, msg):
        self.seq += 1
        out = {**msg, "seq": self.seq, "t": time.time()}
        self.pending[self.seq] = out["t"]
        await ws.send(json.dumps(out))
        if self.log is not None:
            self.log.write(json.dumps({**out, "t_server": out["t"]}) + "\n")

    async def _read(self, ws):
        async for raw in ws:
            try:
                state = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(state, dict) or state.get("type") != "state":
                continue
            sent = self.pending.pop(state.get("seq_applied"), None)
            if sent is not None:
                self.rtts.append((time.time() - sent) * 1000)
            self.last_state = state
            self.state_count += 1
            if self.log is not None:
                self.log.write(json.dumps({**state, "t_server": time.time()}) + "\n")


class HubLink:
    """Team hub link: ws://HOST:8800/ws, first {"channel":"teleop"}, wait for "ready", then one JSON per message.

    Sends the newest "teleop" sample at a fixed rate (default 30 Hz) and events ("episode", "stop") as they
    happen, never dropped. t is monotonic seconds (always increasing). Every sent and received message is
    written to the current Quest session log as hub_tx / hub_rx.
    """

    MAX_BYTES = 64 * 1024

    def __init__(self, url, rate_hz):
        self.url, self.period = url, 1.0 / rate_hz
        self.latest = None
        self.events = []
        self.tags = []   # event names to attach to the next teleop samples
        self.seq = 0
        self.connected = False
        self.ready = False
        self.log = None
        self.last_pose = time.monotonic()
        self.sent = 0
        self.received = 0
        self.last_rx = None
        self.rx_status = "-"

    def push(self, sample, events):
        self.latest = sample
        self.events.extend(events)
        # The hub's teleop channel currently accepts only type "teleop", so also tag the next sample with the
        # event (e.g. "episode_start", "episode_end", "stop"); the standalone event messages are still sent.
        for ev in events:
            self.tags.append(f"episode_{ev['state']}" if ev["type"] == "episode" else ev["type"])

    def release(self):
        """Following off (used on connect and by the watchdog) so the arm can never jump."""
        MAPPER.engaged = False
        MAPPER._stick_down = True
        if self.latest is not None:
            self.latest = {**self.latest, "clutch": False, "dpos": [0.0, 0.0, 0.0], "drot": [0.0, 0.0, 0.0]}

    async def run(self):
        while True:
            try:
                async with connect(self.url, open_timeout=3, max_size=2**20) as ws:
                    await ws.send(json.dumps({"channel": "teleop"}))
                    await self._wait_ready(ws)
                    self.release()
                    self.connected = self.ready = True
                    print(f"[hub] connected and ready {self.url}")
                    reader = asyncio.create_task(self._read(ws))
                    try:
                        while True:
                            if time.monotonic() - self.last_pose > 0.3 and MAPPER.engaged:
                                self.release()
                                print("[hub] Quest pose watchdog: clutch off")
                            if reader.done():
                                await reader
                                raise ConnectionError("hub reader closed")
                            while self.events:
                                await self._send(ws, self.events.pop(0))
                            if self.latest is not None:
                                if self.tags:
                                    await self._send(ws, {**self.latest, "event": self.tags.pop(0)})
                                else:
                                    await self._send(ws, self.latest)
                            await asyncio.sleep(self.period)
                    finally:
                        reader.cancel()
                        await asyncio.gather(reader, return_exceptions=True)
            except Exception as e:  # reconnect on any link error
                if self.connected or self.ready:
                    print(f"[hub] disconnected: {e!r}")
                self.connected = self.ready = False
                await asyncio.sleep(1.0)

    async def _wait_ready(self, ws):
        async with asyncio.timeout(5):
            while True:
                raw = await ws.recv()
                self._log_rx(raw)
                try:
                    m = json.loads(raw)
                except ValueError:
                    m = raw
                if (isinstance(m, dict) and "ready" in (m.get("type"), m.get("status"), m.get("state"), m.get("event"))) \
                        or (isinstance(m, str) and "ready" in m.lower()):
                    return

    async def _send(self, ws, msg):
        self.seq += 1
        out = {**msg, "seq": self.seq, "t": round(time.monotonic(), 4), "t_unix": round(time.time(), 4)}
        raw = json.dumps(out)
        if len(raw.encode()) > self.MAX_BYTES:
            print(f"[hub] dropped oversize message ({len(raw)} bytes)")
            return
        await ws.send(raw)
        self.sent += 1
        if self.log is not None:
            self.log.write(json.dumps({"type": "hub_tx", "t_server": time.time(), "msg": out}) + "\n")

    async def _read(self, ws):
        async for raw in ws:
            self._log_rx(raw)

    def _log_rx(self, raw):
        self.received += 1
        try:
            parsed = json.loads(raw)
        except (ValueError, TypeError):
            parsed = None
        if isinstance(parsed, dict):
            self.rx_status = str(parsed.get("type", parsed.get("status", "json")))[:80]
            if parsed.get("error") or self.rx_status == "error":
                print(f"[hub] error: {str(parsed)[:300]}")
        self.last_rx = raw if isinstance(raw, str) else repr(raw)
        if self.log is not None:
            self.log.write(json.dumps({"type": "hub_rx", "t_server": time.time(), "raw": self.last_rx}) + "\n")


HUB: HubLink | None = None
ROBOT: RobotLink | None = None
MAPPER = ArmMapper()
VIZ = Viz()
ARM_HAND = "right"
VIZ_PERIOD = 1 / 30


def robot_status():
    if HUB is not None:
        if not HUB.ready:
            return " | hub: offline"
        m = HUB.latest or {}
        rec = " REC" if m.get("recording") else ""
        return (f" | hub: {'CLUTCH#' + str(m.get('clutch_id')) if m.get('clutch') else 'idle'} grip={m.get('grip')}"
                f"{rec} sent={HUB.sent} rx={HUB.received} reply={HUB.rx_status}")
    if ROBOT is None:
        return ""
    if not ROBOT.connected:
        return " | robot: offline"
    m = ROBOT.latest or {}
    eng = f"ENGAGED#{m.get('clutch_id')}" if m.get("engaged") else "idle"
    dp = m.get("dpos", [0, 0, 0])
    g = m.get("gripper")
    grip = "-" if g is None else ("closed" if g < 0.5 else "open")
    st = ROBOT.last_state or {}
    fault = f" fault={st['fault']}" if st.get("fault") else ""
    joints = " joints=on" if st.get("joints") else ""
    return f" | robot: {eng} d=({dp[0]:+.3f},{dp[1]:+.3f},{dp[2]:+.3f}) grip={grip}{joints}{fault} {ROBOT.telemetry}"


async def handler(websocket):
    LOGS.mkdir(exist_ok=True)
    log_path = LOGS / f"{time.strftime('%Y%m%d-%H%M%S')}.jsonl"
    print(f"[connected] {websocket.remote_address} -> logging to {log_path.relative_to(ROOT.parent)}")
    count, last_print, last_viz, a_down = 0, time.monotonic(), 0.0, False
    with log_path.open("w") as log:
        if ROBOT is not None:
            ROBOT.log = log
        if HUB is not None:
            HUB.log = log
        try:
            async for raw in websocket:
                msg = json.loads(raw)
                msg["t_server"] = time.time()
                log.write(json.dumps(msg) + "\n")
                if msg.get("type") == "pose":
                    if ROBOT is not None:
                        ROBOT.last_pose = time.monotonic()
                    ctrl = msg.get(ARM_HAND)
                    out = MAPPER.update(ctrl)
                    cmd = out[-1] if out and out[-1]["type"] == "ee_delta" else None
                    events = [m for m in out if m["type"] != "ee_delta"]
                    for ev in events:
                        print(f"[event] {ev}")
                    if ROBOT is not None:
                        ROBOT.push(out)
                    if HUB is not None:
                        HUB.last_pose = time.monotonic()
                        HUB.push(hub_sample(ctrl, cmd, MAPPER, MAPPER.cfg.yaw_deg), events)
                    state = ROBOT.last_state if ROBOT is not None else None
                    VIZ.update(cmd, state)
                    # Left X (setup only): left controller held at the real gripper tip -> align the AR overlay
                    lctrl = msg.get("left" if ARM_HAND == "right" else "right")
                    a = bool(lctrl and lctrl.get("input") == "controller" and lctrl.get("a") and lctrl.get("pos"))
                    if a and not a_down:
                        VIZ.calibrate(lctrl["pos"], state)
                        print(f"[viz] calibrated: robot base at {VIZ.base_pos} (WebXR)")
                    a_down = a
                    if time.monotonic() - last_viz >= VIZ_PERIOD:
                        last_viz = time.monotonic()
                        status = ("none" if ROBOT is None and HUB is None else
                                  "online" if (ROBOT and ROBOT.connected) or (HUB and HUB.ready) else "offline")
                        await websocket.send(json.dumps(VIZ.message(state, status)))
                count += 1
                now = time.monotonic()
                if now - last_print >= 0.5:
                    rate = count / (now - last_print)
                    print(f"{rate:5.1f} Hz | R {fmt(msg.get('right'))} | L {fmt(msg.get('left'))}{robot_status()}")
                    count, last_print = 0, now
        except ConnectionClosed:
            pass  # Quest browser closed or slept; not an error
        finally:
            if ROBOT is not None:  # Quest gone -> release the clutch so the robot holds
                ROBOT.release()
                if ROBOT.log is log:
                    ROBOT.log = None
            if HUB is not None:  # Quest gone -> clutch off so the robot holds
                HUB.release()
                if HUB.log is log:
                    HUB.log = None
            print(f"[disconnected] saved {log_path.relative_to(ROOT.parent)}")


def lan_ip():
    """Best-effort LAN address of this Mac (no packets are sent)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def ssl_context():
    """Self-signed certificate for Wi-Fi mode (WebXR needs a secure origin off localhost)."""
    cert, key = CERTS / "cert.pem", CERTS / "key.pem"
    if not cert.exists():
        CERTS.mkdir(exist_ok=True)
        ip = lan_ip()
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30",
            "-keyout", str(key), "-out", str(cert), "-subj", "/CN=quest-teleop",
            "-addext", f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost",
        ], check=True, capture_output=True)
        print(f"created self-signed cert for {ip} in {CERTS.relative_to(ROOT.parent)}")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    return ctx


async def main(port, https):
    robot_task = asyncio.create_task(ROBOT.run()) if ROBOT is not None else None  # noqa: F841 keep a reference
    hub_task = asyncio.create_task(HUB.run()) if HUB is not None else None  # noqa: F841 keep a reference
    if https:
        # Wi-Fi mode: listen on all interfaces, TLS on, no adb needed.
        async with serve(handler, "0.0.0.0", port, process_request=process_request, max_size=2**20,
                         ssl=ssl_context()):
            print(f"serving https://{lan_ip()}:{port}  (open this in the Quest Browser, accept the cert warning)")
            await asyncio.get_running_loop().create_future()
    else:
        # USB mode: localhost only, reached from the Quest through adb reverse.
        async with serve(handler, "127.0.0.1", port, process_request=process_request, max_size=2**20):
            print(f"serving http://localhost:{port}  (run: adb reverse tcp:{port} tcp:{port})")
            await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--https", action="store_true", help="Wi-Fi mode with a self-signed cert (no adb)")
    parser.add_argument("--robot", help="robot computer WebSocket, e.g. ws://192.168.0.20:9000")
    parser.add_argument("--hub", help="team hub WebSocket, e.g. ws://172.16.71.53:8800/ws (channel teleop)")
    parser.add_argument("--hand", choices=["right", "left"], default="right", help="controller that drives the arm")
    parser.add_argument("--rate", type=float, default=30.0, help="command rate to the robot (Hz)")
    parser.add_argument("--pos-scale", type=float, default=1.0)
    parser.add_argument("--rot-scale", type=float, default=1.0)
    parser.add_argument("--rot-mode", choices=["yaw", "full", "none"], default="yaw",
                        help="yaw: gripper stays top-down and only turns about vertical (default)")
    parser.add_argument("--yaw-deg", type=float, default=0.0, help="operator heading vs robot +x")
    parser.add_argument("--gripper-mode", choices=["toggle", "hold"], default="toggle")
    args = parser.parse_args()
    ARM_HAND = args.hand
    MAPPER = ArmMapper(MapperConfig(pos_scale=args.pos_scale, rot_scale=args.rot_scale, rot_mode=args.rot_mode,
                                    yaw_deg=args.yaw_deg, gripper_mode=args.gripper_mode))
    VIZ = Viz(args.yaw_deg)
    if args.robot:
        ROBOT = RobotLink(args.robot, args.rate)
    if args.hub:
        HUB = HubLink(args.hub, args.rate)
        print(f"[hub] frame: {HUB_FRAME}")
    asyncio.run(main(args.port, args.https))
