import json

from websockets.sync.client import connect

DEFAULT_URL = "ws://127.0.0.1:8800/ws"


def request(url, channel, data):
    with connect(url, proxy=None, open_timeout=3, close_timeout=1) as ws:
        ws.send(json.dumps({"channel": channel}))
        if json.loads(ws.recv(timeout=3)).get("type") != "ready":
            raise SystemExit("Channel unavailable")
        ws.send(json.dumps(data, allow_nan=False))
        reply = json.loads(ws.recv(timeout=3))
        if reply["type"] == "error":
            raise SystemExit(reply["error"])
        print(json.dumps(reply))
