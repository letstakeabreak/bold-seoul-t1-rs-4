"""Read the team hub and submit single-step gripper previews over MCP stdio."""
import asyncio
import json
import os
import time
from contextlib import asynccontextmanager
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from typing import Literal
from urllib.parse import urlsplit

from mcp.server.fastmcp import FastMCP, Image
from mcp.types import ToolAnnotations
from websockets.asyncio.client import connect

HUB_URL = os.environ.get("HUB_URL", "ws://127.0.0.1:8800/ws")
CAMERA_URL = os.environ.get("CAMERA_URL", "http://172.16.70.19:8081/latest.jpg")
hub = urlsplit(HUB_URL)
ROOT = {"ws": "http", "wss": "https"}[hub.scheme] + "://" + hub.netloc + "/"
TIMEOUT = 3
FRESH_SECONDS = 2
READ = ToolAnnotations(readOnlyHint=True)
server = FastMCP("robot-arm", log_level="WARNING")
last_state = None


def get_bytes(url):
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("HTTP 또는 HTTPS 주소가 필요합니다.")
    connection = HTTPSConnection if parts.scheme == "https" else HTTPConnection
    client = connection(parts.hostname, parts.port, timeout=TIMEOUT)
    try:
        client.request("GET", parts._replace(scheme="", netloc="", fragment="").geturl() or "/")
        response = client.getresponse()
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        data = response.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError("응답이 1 MiB를 넘습니다.")
        return data
    finally:
        client.close()


@asynccontextmanager
async def channel(name):
    async with asyncio.timeout(TIMEOUT):
        async with connect(HUB_URL, proxy=None, max_queue=128, close_timeout=1) as ws:
            await ws.send(json.dumps({"channel": name}))
            reply = json.loads(await ws.recv())
            if reply.get("type") != "ready" or reply.get("channel") != name:
                raise ValueError("허브에서 채널 연결을 거절했습니다.")
            yield ws


async def snapshot():
    # The hub queues the replay immediately after ready. Pong follows those
    # frames, so drain the queue without waiting for the next live sample.
    events = []
    async with channel("subscribe") as ws:
        replay_time = time.time()
        pong = await ws.ping()
        await pong
        try:
            async with asyncio.timeout(0):
                while True:
                    event = json.loads(await ws.recv())
                    if event["type"] == "state":
                        event.setdefault("received_at", replay_time - event.get("age", 0))
                    events.append(event)
        except TimeoutError:
            pass
    return events


@server.tool(annotations=READ)
async def robot_get_state() -> dict[str, object]:
    """읽기 전용입니다. 관절 7개의 각도(rad), 그리퍼 열림 비율, 수신 시각과 stale 여부를 조회합니다."""
    global last_state
    latest = None
    for event in await snapshot():
        if event["type"] == "state":
            latest = event
    if latest is None:
        return {**(last_state or dict(joints=None, gripper_open_ratio=None, received_at=None)),
                "stale": True}
    joints = latest["motor"]["joints"]
    received = latest["received_at"]
    last_state = dict(joints=joints, gripper_open_ratio=max(0, min(1, 1 - joints["7"] / 1.79)),
                      received_at=received)
    return {**last_state, "stale": time.time() - received > FRESH_SECONDS}


@server.tool(annotations=READ)
async def robot_get_channel_status() -> dict[str, object]:
    """읽기 전용입니다. 허브의 채널별 연결 상태와 승인 대기 건수를 조회합니다."""
    return json.loads(await asyncio.to_thread(get_bytes, ROOT + "status"))


@server.tool(annotations=READ)
async def robot_list_pending() -> dict[str, object]:
    """읽기 전용입니다. 승인 대기 동작의 ID, 채널과 스텝 수만 조회합니다."""
    pending = {}
    for event in await snapshot():
        kind = event["type"]
        if kind == "pending":
            key = event["id"]
            pending[key] = dict(id=key, channel=event["channel"], steps=len(event["targets"]))
        elif kind in ("approved", "rejected"):
            pending.pop(event["id"], None)
        elif kind in ("stopped", "stop", "alert"):
            pending.clear()
    return {"pending": list(pending.values())}


def jpeg_size(data):
    # Read the frame header without decoding the image or changing its bytes.
    if data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"):
        pos = 2
        while pos + 9 < len(data) and data[pos] == 0xff:
            marker = data[pos + 1]
            length = int.from_bytes(data[pos + 2:pos + 4])
            if length < 2 or pos + 2 + length > len(data):
                break
            if marker in (0xc0, 0xc1, 0xc2):
                return int.from_bytes(data[pos + 7:pos + 9]), int.from_bytes(data[pos + 5:pos + 7])
            pos += 2 + length
    raise ValueError("JPEG 프레임 헤더 또는 끝 표시가 없습니다.")


@server.tool(annotations=READ, structured_output=False)
async def camera_get_latest_image() -> Image | str:
    """읽기 전용입니다. 이미지 서버에서 최신 320x176 JPEG 한 장을 읽고 실패하면 이유를 알려 줍니다."""
    try:
        data = await asyncio.to_thread(get_bytes, CAMERA_URL)
        width, height = jpeg_size(data)
        if (width, height) != (320, 176):
            raise ValueError(f"크기가 {width}x{height}입니다. 320x176 JPEG가 필요합니다.")
        return Image(data=data, format="jpeg")
    except (OSError, HTTPException, ValueError) as exc:
        return f"이미지를 읽지 못했습니다. {exc}"


@server.tool(annotations=READ)
def twin_get_url() -> str:
    """읽기 전용입니다. 허브와 같은 주소와 포트를 쓰는 디지털 트윈의 URL을 반환합니다."""
    return ROOT


async def policy(message, *, received_at=None):
    async with channel("policy") as ws:
        if received_at is not None and time.time() - received_at > FRESH_SECONDS:
            raise ValueError("허브에 연결하는 동안 관절 상태가 오래되어 요청을 등록하지 않았습니다.")
        await ws.send(json.dumps(message))
        return json.loads(await ws.recv())


@server.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False))
async def robot_request_gripper(action: Literal["open", "close"]) -> dict[str, object]:
    """시연용입니다. 그리퍼 열기 또는 닫기 한 건을 허브에 승인 대기로 등록하며 직접 승인하지 않습니다."""
    state = await robot_get_state()
    if state["stale"]:
        raise ValueError("최근 2초 이내의 관절 상태가 없어 요청을 등록하지 않았습니다.")
    target = dict(type="target", seq=1, t=time.time(),
                  joints=[state["joints"][str(i)] for i in range(1, 7)],
                  gripper=1 if action == "open" else 0)
    reply = await policy(dict(type="chunk", targets=[target]), received_at=state["received_at"])
    if reply.get("type") != "pending":
        raise ValueError(reply.get("error", "승인 대기 등록 응답을 받지 못했습니다."))
    return dict(id=reply["id"], action=action,
                message="승인 대기 등록, 사람이 승인해야 하며 현재 허브는 기록만 하는 시험용입니다.")


@server.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True))
async def robot_stop() -> str:
    """허브에 정지를 요청합니다. 지원하는 허브에서는 대기 동작이 취소될 수 있으며 장비 정지를 보장하지 않습니다."""
    reply = await policy({"type": "stop"})
    if reply.get("type") in ("stopped", "stop"):
        return "허브가 정지 요청을 처리했습니다. 실제 장비의 정지 여부는 판단할 수 없습니다."
    if reply.get("type") == "error":
        return f"현재 허브가 정지 요청을 처리하지 못했습니다. {reply.get('error', '')}"
    return "정지를 요청했지만 허브에서 처리 여부를 알려 주지 않았습니다."


if __name__ == "__main__":
    server.run(transport="stdio")
