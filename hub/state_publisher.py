"""Optional latest-only state output. The file writer never waits on the hub."""
import json
import sys
import time
from queue import Empty, Queue
from threading import Thread

from websockets.exceptions import WebSocketException
from websockets.sync.client import connect


class StatePublisher:
    def __init__(self, url):
        self.url = url
        self.queue = Queue(maxsize=1)
        self.thread = Thread(target=self._run, daemon=True)
        self.thread.start()

    def publish(self, sample):
        # One producer. Replace queued data when the socket falls behind.
        try:
            self.queue.get_nowait()
        except Empty:
            pass
        self.queue.put_nowait(sample)

    def close(self):
        self.publish(None)
        self.thread.join(timeout=2)

    def _run(self):
        while (sample := self.queue.get()) is not None:
            try:
                with connect(self.url, proxy=None, open_timeout=1, close_timeout=0.3) as ws:
                    ws.send('{"channel":"state"}')
                    if json.loads(ws.recv(timeout=1)).get("type") != "ready":
                        raise ValueError("channel unavailable")
                    while sample is not None:
                        ws.send(json.dumps(sample, allow_nan=False))
                        if json.loads(ws.recv(timeout=1)).get("type") != "ok":
                            raise ValueError("invalid state")
                        sample = self.queue.get()
                    return
            except (OSError, WebSocketException, ValueError) as exc:
                print(f"Hub state unavailable ({type(exc).__name__})", file=sys.stderr)
                time.sleep(0.5)
