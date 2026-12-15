"""Safe protocol probe: only inactive commands with no gripper action."""
import argparse
import asyncio
import json
import statistics
import time
from websockets.asyncio.client import connect


async def check(url, seconds):
    sent, rtts, fields = {}, [], set()
    async def receive(ws):
        async for raw in ws:
            state = json.loads(raw)
            if state.get("type") == "state":
                fields.update(state)
                start = sent.pop(state.get("seq_applied"), None)
                if start is not None:
                    rtts.append((time.monotonic() - start) * 1000)
    try:
        async with connect(url, open_timeout=3) as ws:
            reader = asyncio.create_task(receive(ws))
            try:
                end, seq = time.monotonic() + seconds, 0
                while time.monotonic() < end:
                    seq += 1
                    sent[seq] = time.monotonic()
                    await ws.send(json.dumps(dict(type="ee_delta", seq=seq, t=time.time(),
                        engaged=False, clutch_id=0, dpos=[0, 0, 0],
                        drot=[0, 0, 0], gripper=None)))
                    await asyncio.sleep(1 / 30)
                await asyncio.sleep(0.5)
            finally:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
        print(f"state fields: {sorted(fields)}")
        print(f"missing required fields: {sorted({'joints', 'gripper'} - fields)}")
        print(f"missing optional fields: {sorted({'t', 'seq_applied', 'ee_pos', 'ee_quat', 'enabled', 'fault'} - fields)}")
        if rtts:
            print(f"states matched={len(rtts)} RTT ms min/mean/max={min(rtts):.1f}/{statistics.mean(rtts):.1f}/{max(rtts):.1f}")
        else:
            print("No matching state received")
        return bool(rtts) and {'joints', 'gripper'} <= fields
    except (OSError, TimeoutError) as exc:
        print(f"Connection failed: {exc}")
        return False


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="ws://HOST:9000")
    parser.add_argument("--seconds", type=float, default=3)
    args = parser.parse_args()
    raise SystemExit(0 if asyncio.run(check(args.url, args.seconds)) else 1)
