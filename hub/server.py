"""Offline telemetry hub. Only a reviewer can send validated targets to the log."""
import asyncio
import json
import math
import time
from pathlib import Path
from typing import Protocol
from uuid import uuid4

from websockets.asyncio.server import broadcast, serve
from websockets.exceptions import ConnectionClosed

TWIN = Path(__file__).resolve().parent.parent / "twin"
JOINTS = json.loads((TWIN / "config.json").read_text())["joints"]
GRIP = JOINTS[6]
INPUTS = ("teleop", "camera", "state", "policy")
ASSETS = {
    "index.html", "style.css", "config.json", "app.js", "arm.js", "history.js",
    "data.js", "live.js", "vendor/three.module.js", "vendor/three.core.js",
}
TYPES = {".html": "text/html", ".css": "text/css", ".json": "application/json",
         ".js": "text/javascript"}


class Bridge(Protocol):
    def record(self, target: dict) -> None: ...


class DryRunBridge:
    def record(self, target):
        print("DryRunBridge", json.dumps(target, allow_nan=False), flush=True)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def number(value):
    require(type(value) in (int, float) and math.isfinite(value), "invalid number")
    return value


def angle(index, value):
    spec = JOINTS[index]
    require(spec["min"] <= number(value) <= spec["max"], f"joint {index + 1} out of range")
    return value


def pose(data):
    joints = data.get("joints")
    require(isinstance(joints, list) and len(joints) == 6, "expected six joints")
    for index, value in enumerate(joints):
        angle(index, value)
    grip = number(data.get("gripper"))
    require(0 <= grip <= 1, "gripper out of range")
    return dict(t=number(data.get("t")), joints=joints, gripper=grip)


def target(data):
    require(isinstance(data, dict) and data.get("type") == "target", "expected target")
    require(type(data.get("seq")) is int, "invalid seq")
    return dict(type="target", seq=data["seq"], **pose(data))


def state_pair(data):
    joints = data.get("joints")
    span = GRIP["closedRad"] - GRIP["openRad"]
    if isinstance(joints, dict):
        require(data.get("type", "state") == "state", "expected state")
        require(set(joints) == set("1234567"), "expected IDs 1 to 7")
        values = [angle(i, joints[str(i + 1)]) for i in range(7)]
        grip = (GRIP["closedRad"] - values[6]) / span
        team = dict(type="state", t=number(data.get("t")), joints=values[:6],
                    gripper=max(0, min(1, grip)), enabled=False, fault=None)
    else:
        require(data.get("type") == "state" and type(data.get("enabled")) is bool
                and "fault" in data and (data["fault"] is None or isinstance(data["fault"], str)),
                "invalid team state")
        team = dict(type="state", enabled=data["enabled"], fault=data["fault"], **pose(data))
        joints = {str(i + 1): value for i, value in enumerate(team["joints"])}
        joints["7"] = GRIP["closedRad"] - span * team["gripper"]
    return dict(type="state", team=team, motor=dict(t=team["t"], joints=joints))


def parse(raw):
    require(isinstance(raw, str), "expected text")
    try:
        data = json.loads(raw)
        # Also reject non-finite values in nested camera and controller metadata.
        json.dumps(data, allow_nan=False).encode()
    except (ValueError, RecursionError):
        raise ValueError("invalid JSON") from None
    require(isinstance(data, dict), "expected JSON object")
    return data


class Hub:
    def __init__(self, bridge: Bridge):
        self.bridge = bridge
        self.subscribers = set()
        self.pending = {}
        self.latest = {}
        self.received = {}

    def status(self):
        now = time.monotonic()
        channels = {}
        for name in INPUTS:
            wall, tick = self.received.get(name, (None, None))
            connected = tick is not None and now - tick <= 2
            channels[name] = dict(last_received=wall, connected=connected,
                                  status="수신 중" if connected else "끊김")
        return dict(channels=channels, pending=len(self.pending))

    def receive(self, channel, data):
        kind = data.get("type")
        if channel == "review":
            key = data.get("id")
            require(kind in ("approve", "reject"), "expected approve or reject")
            require(isinstance(key, str) and key in self.pending, "unknown pending id")
            item = self.pending.pop(key)
            if kind == "approve":
                for value in item["targets"]:
                    self.bridge.record(value)
            event = dict(type="approved" if kind == "approve" else "rejected", id=key)
        else:
            require(channel in INPUTS, "read only")
            if channel == "policy" or (channel == "teleop" and kind == "target"):
                if channel == "policy":
                    require(kind == "chunk", "expected chunk")
                    items = data.get("targets")
                else:
                    items = [data]
                require(isinstance(items, list) and 1 <= len(items) <= 48, "expected 1 to 48 targets")
                require(len(self.pending) < 64, "pending full")
                event = dict(type="pending", id=uuid4().hex, channel=channel,
                             targets=[target(item) for item in items])
                self.pending[event["id"]] = event
            elif channel == "state":
                event = state_pair(data)
            else:
                require(kind == channel, "wrong message type")
                number(data.get("t"))
                event = data
            self.received[channel] = (time.time(), time.monotonic())
            if event["type"] != "pending":
                self.latest[channel] = event
        broadcast(self.subscribers, json.dumps(event))
        if event["type"] == "pending":
            return dict(type="pending", id=event["id"], count=len(event["targets"]))
        return event if channel == "review" else dict(type="ok", channel=channel)

    async def handle(self, ws):
        channel = None
        try:
            async for raw in ws:
                try:
                    data = parse(raw)
                    if channel is None:
                        name = data.get("channel")
                        require(name in (*INPUTS, "subscribe", "review"), "unknown channel")
                        channel = name
                        await ws.send(json.dumps(dict(type="ready", channel=name)))
                        if name == "subscribe":
                            self.subscribers.add(ws)
                            for source, event in self.latest.items():
                                age = time.monotonic() - self.received[source][1]
                                if age <= 2:
                                    broadcast([ws], json.dumps({**event, "age": age}))
                            for event in self.pending.values():
                                broadcast([ws], json.dumps(event))
                        continue
                    reply = self.receive(channel, data)
                except (ValueError, OverflowError) as exc:
                    reply = dict(type="error", error=str(exc))
                await ws.send(json.dumps(reply))
        except ConnectionClosed:
            pass
        finally:
            self.subscribers.discard(ws)

    def http(self, ws, request):
        path = request.path.partition("?")[0]
        if request.headers.get("Upgrade", "").lower() == "websocket":
            if path not in ("/", "/ws"):
                return ws.respond(404, "Not found")
            origin = request.headers.get("Origin")
            if origin and origin != "http://" + request.headers["Host"]:
                return ws.respond(403, "Invalid origin")
            return None
        asset = "index.html" if path == "/" else path.removeprefix("/")
        if path == "/status":
            body, mime = json.dumps(self.status(), ensure_ascii=False), "application/json"
        elif asset in {"quest/", "quest/index.html", "quest/style.css", "quest/app.js", "quest/review.js", "quest/xr.js", "quest/cad.js"}: body, mime = (TWIN.parent / {"quest/": "quest/index.html", "quest/cad.js": "twin/cad.js"}.get(asset, asset)).read_text(), TYPES.get(Path(asset).suffix, "text/html")
        elif asset in ASSETS:
            file = TWIN / asset
            body, mime = file.read_text(), TYPES[file.suffix]
        else:
            return ws.respond(404, "Not found")
        response = ws.respond(200, body)
        del response.headers["Content-Type"]
        response.headers["Content-Type"] = mime + "; charset=utf-8"
        response.headers["Cache-Control"] = "no-store"
        return response

    def listen(self, host="0.0.0.0", port=8800):
        return serve(self.handle, host, port, process_request=self.http, max_size=65536)


async def main():
    async with Hub(DryRunBridge()).listen() as server:
        print("Dry run only. http://127.0.0.1:8800/  ws://127.0.0.1:8800/ws", flush=True)
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
