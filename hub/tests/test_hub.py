import asyncio
import io
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener

from websockets.asyncio.client import connect

from server import ASSETS, DryRunBridge, Hub
from state_publisher import StatePublisher

ROOT = Path(__file__).resolve().parents[1]
TARGET = dict(type="target", seq=1, t=1.1, joints=[0.1, 0.2, -1.1, -0.5, 0.3, 0.2], gripper=0.5)
TEAM = dict(type="state", t=1.1, joints=TARGET["joints"], gripper=0.5, enabled=False, fault=None)
RAW = dict(t=1.1, joints=dict(zip("1234567", [*TEAM["joints"], 1.886])))


async def receive(ws):
    return json.loads(await asyncio.wait_for(ws.recv(), 3))


async def send(ws, data):
    await ws.send(data if isinstance(data, str) else json.dumps(data))
    return await receive(ws)


class HubTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.hub = Hub(DryRunBridge())
        self.server = await self.hub.listen("127.0.0.1", 0)
        port = self.server.sockets[0].getsockname()[1]
        self.url = f"ws://127.0.0.1:{port}/ws"
        self.http = f"http://127.0.0.1:{port}"
        self.log = self.enterContext(redirect_stdout(io.StringIO()))

    async def asyncTearDown(self):
        self.server.close()
        await self.server.wait_closed()

    async def channel(self, name):
        ws = await self.enterAsyncContext(connect(self.url, proxy=None))
        self.assertEqual(await send(ws, dict(channel=name)), dict(type="ready", channel=name))
        return ws

    async def get(self, path):
        def fetch():
            with build_opener(ProxyHandler({})).open(self.http + path, timeout=3) as response:
                return response.read()
        return await asyncio.to_thread(fetch)

    async def status(self):
        return json.loads(await self.get("/status"))

    async def tool(self, name, *args):
        result = await asyncio.to_thread(
            subprocess.run, [sys.executable, "-B", ROOT / "tools" / name, "--hub", self.url, *args],
            capture_output=True, text=True, timeout=6)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    async def test_channels_replay_and_timeout(self):
        sub = await self.channel("subscribe")
        for name, data in [
            ("teleop", dict(type="teleop", t=1, buttons={"grip": True})),
            ("camera", dict(type="camera", t=2, frame=7, objects=[{"x": 1, "y": 2}])),
            ("state", TEAM),
            ("policy", dict(type="chunk", targets=[TARGET])),
        ]:
            ws = await self.channel(name)
            reply = await send(ws, data)
            event = await receive(sub)
            if name == "policy":
                self.assertEqual(event["targets"], [TARGET])
                self.assertEqual(event["id"], reply["id"])
            elif name == "state":
                self.assertEqual(event["team"], TEAM)
                self.assertEqual(event["motor"]["joints"]["7"], 0.895)
            else:
                self.assertEqual(event, data)
        status = await self.status()
        self.assertEqual(status["pending"], 1)
        self.assertTrue(all(c["connected"] for c in status["channels"].values()))
        late = await self.channel("subscribe")
        self.assertEqual([(await receive(late))["type"] for _ in range(4)],
                         ["teleop", "camera", "state", "pending"])
        await asyncio.sleep(2.1)
        self.assertEqual((await send(ws, "{"))["type"], "error")
        after = await self.status()
        for name, info in after["channels"].items():
            self.assertEqual(info["status"], "끊김")
            self.assertFalse(info["connected"])
            self.assertEqual(info["last_received"], status["channels"][name]["last_received"])
        stale = await self.channel("subscribe")
        self.assertEqual((await receive(stale))["type"], "pending")
        self.assertEqual(self.log.getvalue(), "")

    async def test_tools_and_one_time_approval(self):
        sub = await self.channel("subscribe")
        entry = await self.tool("fake_policy.py")
        pending = await receive(sub)
        self.assertEqual(len(pending["targets"]), 48)
        self.assertEqual((await self.status())["pending"], 1)
        self.assertEqual(self.log.getvalue(), "")
        key = entry["id"]
        self.assertEqual((await self.tool("approve.py", key, "--reject"))["type"], "rejected")
        self.assertEqual((await receive(sub))["type"], "rejected")
        review = await self.channel("review")
        self.assertEqual((await send(review, dict(type="approve", id=key)))["type"], "error")
        self.assertEqual((await self.status())["pending"], 0)
        self.assertEqual(self.log.getvalue(), "")

        entry = await self.tool("fake_policy.py")
        pending = await receive(sub)
        self.assertEqual(self.log.getvalue(), "")
        self.assertEqual((await self.tool("approve.py", entry["id"]))["type"], "approved")
        self.assertEqual((await receive(sub))["type"], "approved")
        self.assertEqual((await send(review, dict(type="approve", id=entry["id"])))["type"], "error")
        lines = self.log.getvalue().splitlines()
        self.assertEqual(len(lines), 48)
        self.assertEqual([json.loads(line.removeprefix("DryRunBridge ")) for line in lines],
                         pending["targets"])
        self.assertEqual((await self.status())["pending"], 0)

    async def test_no_bypass(self):
        tel = await self.channel("teleop")
        key = (await send(tel, TARGET))["id"]
        approve = dict(type="approve", id=key)
        for name in ["state", "policy", "camera", "subscribe", "teleop"]:
            ws = await self.channel(name)
            if name == "subscribe":
                preview = await receive(ws)
                self.assertEqual((preview["type"], preview["id"]), ("pending", key))
            self.assertEqual((await send(ws, approve))["type"], "error")
        self.assertEqual((await send(tel, {"channel": "review"}))["type"], "error")
        self.assertEqual(self.log.getvalue(), "")
        reviewers = [await self.channel("review") for _ in range(2)]
        results = await asyncio.gather(*(send(ws, approve) for ws in reviewers))
        self.assertCountEqual([item["type"] for item in results], ["approved", "error"])
        self.assertEqual(len(self.log.getvalue().splitlines()), 1)

    async def test_invalid_inputs_do_not_refresh_or_enqueue(self):
        ws = await self.channel("state")
        for value in ["{", "null", "[]", dict(TEAM, t=float("nan")), dict(TEAM, enabled=1),
                      dict(TEAM, gripper=1.01), dict(TEAM, joints=[0]*5),
                      dict(RAW, joints={**RAW["joints"], "7": 1.90}), dict(RAW, joints={"1": 0})]:
            self.assertEqual((await send(ws, value))["type"], "error")
        policy = await self.channel("policy")
        for value in [dict(TARGET, joints=[0, 1.58, 0, 0, 0, 0]), dict(TARGET, gripper=False),
                      dict(TARGET, seq=1.2), dict(TARGET, type="enable")]:
            reply = await send(policy, dict(type="chunk", targets=[TARGET, value]))
            self.assertEqual(reply["type"], "error")
        status = await self.status()
        self.assertTrue(all(c["last_received"] is None for c in status["channels"].values()))
        self.assertEqual(status["pending"], 0)
        self.assertEqual(self.log.getvalue(), "")
        self.assertEqual((await send(ws, TEAM))["type"], "ok")

    async def test_optional_state_publisher(self):
        sub = await self.channel("subscribe")
        publisher = StatePublisher(self.url)
        try:
            publisher.publish(RAW)
            event = await receive(sub)
            self.assertEqual(event["motor"], RAW)
            self.assertEqual(event["team"], dict(TEAM, gripper=0))
            publisher.publish(dict(RAW, joints={**RAW["joints"], "7": 0}))
            self.assertEqual((await receive(sub))["team"]["gripper"], 1)
        finally:
            await asyncio.to_thread(publisher.close)
        self.assertFalse(publisher.thread.is_alive())

    async def test_static_allowlist(self):
        self.assertEqual(await self.get("/"), await self.get("/index.html"))
        for asset in ASSETS:
            self.assertEqual(await self.get("/" + asset), (ROOT.parent / "twin" / asset).read_bytes())
        for path in ["/reader.py", "/state.json", "/run.log", "/../hub/server.py"]:
            with self.assertRaises(HTTPError) as exc:
                await self.get(path)
            self.assertEqual(exc.exception.code, 404)
