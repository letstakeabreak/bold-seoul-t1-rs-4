"""Offline integration tests. All network endpoints are temporary loopback servers."""
import asyncio
import base64
import io
import json
import sys
import unittest
from contextlib import asynccontextmanager, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from websockets.asyncio.client import connect

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from hub.server import DryRunBridge, Hub

ANGLES = [0.1, 0.2, -1.1, -0.5, 0.3, 0.2]
FRAME = (HERE / "test_frame.jpg").read_bytes()
READ = {"robot_get_state", "robot_get_channel_status", "robot_list_pending",
        "camera_get_latest_image", "twin_get_url"}


async def send(ws, data):
    await ws.send(json.dumps(data))
    return json.loads(await asyncio.wait_for(ws.recv(), 2))


class TestMCP(unittest.IsolatedAsyncioTestCase):
    @asynccontextmanager
    async def session(self):
        self.hub = Hub(DryRunBridge())
        self.frame = FRAME
        self.status = "200 OK"
        with redirect_stdout(io.StringIO()) as self.log:
            async with self.hub.listen("127.0.0.1", 0) as hub, \
                    await asyncio.start_server(self.camera, "127.0.0.1", 0) as camera:
                host = f"127.0.0.1:{hub.sockets[0].getsockname()[1]}"
                self.url = f"ws://{host}/ws"
                self.root = f"http://{host}/"
                camera_port = camera.sockets[0].getsockname()[1]
                params = StdioServerParameters(
                    command=str(HERE / ".venv/bin/python"), args=[str(HERE / "server.py")],
                    env={"HUB_URL": self.url, "PYTHONDONTWRITEBYTECODE": "1",
                         "CAMERA_URL": f"http://127.0.0.1:{camera_port}/latest.jpg"})
                async with stdio_client(params) as streams, ClientSession(*streams) as client:
                    await client.initialize()
                    self.client = client
                    yield

    async def camera(self, reader, writer):
        request = await reader.readuntil(b"\r\n\r\n")
        if not request.startswith(b"GET /latest.jpg "):
            self.status = "404 Not Found"
        writer.write(f"HTTP/1.1 {self.status}\r\nContent-Type: image/jpeg\r\n"
                     f"Content-Length: {len(self.frame)}\r\n\r\n".encode() + self.frame)
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async def call(self, name, **args):
        result = await self.client.call_tool(name, args)
        self.assertFalse(result.isError, result.content)
        return result

    async def publish(self, name, data):
        async with connect(self.url, proxy=None) as ws:
            self.assertEqual((await send(ws, {"channel": name}))["type"], "ready")
            return await send(ws, data)

    async def state(self, angle):
        # Deliberately old source timestamp. Freshness is based on hub reception.
        joints = dict(zip("1234567", ANGLES + [angle]))
        self.assertEqual((await self.publish("state", dict(t=10, joints=joints)))["type"], "ok")
        return joints

    async def test_read_tools_and_camera_errors(self):
        async with self.session():
            tools = {t.name: t for t in (await self.client.list_tools()).tools}
            self.assertEqual(set(tools), READ | {"robot_request_gripper", "robot_stop"})
            for name, tool in tools.items():
                self.assertEqual(tool.annotations.readOnlyHint, name in READ)
                self.assertEqual(len(tool.description.splitlines()), 1)
            self.assertEqual(tools["robot_request_gripper"].inputSchema["properties"]["action"]["enum"],
                             ["open", "close"])
            empty = (await self.call("robot_get_state")).structuredContent
            self.assertTrue(empty["stale"])
            self.assertIsNone(empty["joints"])
            blocked = await self.client.call_tool("robot_request_gripper", {"action": "open"})
            self.assertTrue(blocked.isError)
            self.assertEqual(self.hub.status()["pending"], 0)
            for angle, ratio in [(0, 1), (0.895, 0.5), (1.79, 0), (1.88, 0)]:
                joints = await self.state(angle)
                state = (await self.call("robot_get_state")).structuredContent
                self.assertEqual(state["joints"], joints)
                self.assertAlmostEqual(state["gripper_open_ratio"], ratio)
                self.assertFalse(state["stale"])
                self.assertAlmostEqual(state["received_at"],
                                       self.hub.status()["channels"]["state"]["last_received"], delta=0.1)
            status = (await self.call("robot_get_channel_status")).structuredContent
            self.assertEqual(status["channels"], self.hub.status()["channels"])
            self.assertEqual(status["pending"], 0)
            self.assertEqual((await self.call("robot_list_pending")).structuredContent["pending"], [])
            self.assertEqual((await self.call("twin_get_url")).content[0].text, self.root)
            image = (await self.call("camera_get_latest_image")).content[0]
            self.assertEqual(image.mimeType, "image/jpeg")
            self.assertEqual(base64.b64decode(image.data), FRAME)
            self.frame = FRAME.replace(b"\x00\xb0\x01\x40", b"\x00\xb0\x01\x00", 1)
            self.assertIn("256x176", (await self.call("camera_get_latest_image")).content[0].text)
            self.frame = b"bad data"
            self.assertIn("JPEG", (await self.call("camera_get_latest_image")).content[0].text)
            self.status = "503 Unavailable"
            self.assertIn("503", (await self.call("camera_get_latest_image")).content[0].text)
            await asyncio.sleep(2.1)
            stale = (await self.call("robot_get_state")).structuredContent
            self.assertEqual(stale, {**state, "stale": True})
            rejected = await self.client.call_tool("robot_request_gripper", {"action": "open"})
            self.assertTrue(rejected.isError)
            self.assertEqual(self.hub.status()["pending"], 0)

    async def test_requests_and_stop(self):
        async with self.session():
            await self.publish("state", dict(type="state", t=10, joints=ANGLES,
                                             gripper=0.5, enabled=False, fault=None))
            invalid = await self.client.call_tool("robot_request_gripper", {"action": "approve"})
            self.assertTrue(invalid.isError)
            self.assertEqual(self.hub.status()["pending"], 0)
            for count, action in enumerate(("open", "close"), 1):
                result = (await self.call("robot_request_gripper", action=action)).structuredContent
                self.assertIn("승인 대기 등록, 사람이 승인해야 하며 현재 허브는 기록만 하는 시험용", result["message"])
                self.assertEqual(self.hub.status()["pending"], count)
                self.assertNotIn("DryRunBridge", self.log.getvalue())
                item = self.hub.pending[result["id"]]
                self.assertEqual(item["channel"], "policy")
                self.assertEqual(len(item["targets"]), 1)
                self.assertEqual(item["targets"][0]["joints"], ANGLES)
                self.assertEqual(item["targets"][0]["gripper"], 1 if action == "open" else 0)
                pending = (await self.call("robot_list_pending")).structuredContent["pending"]
                self.assertEqual(pending, [dict(id=k, channel="policy", steps=1) for k in self.hub.pending])
                self.assertEqual((await self.call("robot_get_channel_status")).structuredContent["pending"], count)
            with patch.object(self.hub, "receive", wraps=self.hub.receive) as receive:
                result = (await self.call("robot_stop")).content[0].text
                receive.assert_called_once_with("policy", {"type": "stop"})
            if self.hub.status()["pending"] == 0:
                self.assertIn("정지 요청을 처리했습니다", result)
            else:
                self.assertEqual(self.hub.status()["pending"], 2)
                self.assertIn("처리하지 못했습니다", result)
                self.assertIn("expected chunk", result)

    async def test_replay_at_hub_limit(self):
        async with self.session():
            target = dict(type="target", seq=1, t=10, joints=ANGLES, gripper=0.5)
            async with connect(self.url, proxy=None) as ws:
                await send(ws, dict(channel="policy"))
                for _ in range(64):
                    ack = await send(ws, dict(type="chunk", targets=[target, target]))
                    self.assertEqual(ack["type"], "pending")
            items = (await self.call("robot_list_pending")).structuredContent["pending"]
            self.assertEqual(items, [dict(id=k, channel="policy", steps=2) for k in self.hub.pending])
            self.assertEqual(len(items), 64)
            self.assertNotIn("DryRunBridge", self.log.getvalue())


if __name__ == "__main__":
    unittest.main()
