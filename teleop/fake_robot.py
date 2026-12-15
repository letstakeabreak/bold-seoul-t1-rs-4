"""Stand-in for the robot computer: accepts ee_delta commands and prints the resulting EE target.

Run:  python teleop/fake_robot.py [--port 9000]
It shows exactly what the real robot bridge should compute (see teleop/PROTOCOL.md) without any hardware,
and streams a "state" message back for every command, like the real bridge should.
"joints" here is a placeholder (no kinematics): the real bridge sends measured joint angles.
"""

import argparse
import asyncio
import json
import time

from websockets.asyncio.server import serve

from mapper import q_mul, q_norm, rotvec_to_q

HOME_POS = (0.25, 0.0, 0.20)          # placeholder EE pose in robot base frame (m)
HOME_QUAT = (0.0, 0.0, 0.0, 1.0)


async def handler(ws):
    ee_pos, ee_quat = HOME_POS, HOME_QUAT
    anchor = None                     # (clutch_id, pos0, quat0)
    last_print, n = time.monotonic(), 0
    gripper = None
    print(f"[connected] {ws.remote_address}")
    async for raw in ws:
        m = json.loads(raw)
        n += 1
        if m["type"] == "estop":
            print("!!! ESTOP received -> would disable torque")
            anchor = None
            continue
        if m["type"] != "ee_delta":
            continue
        if m["gripper"] is not None:
            gripper = m["gripper"]
        if m["engaged"]:
            if anchor is None or anchor[0] != m["clutch_id"]:
                anchor = (m["clutch_id"], ee_pos, ee_quat)       # anchor to the current EE pose
            _, p0, q0 = anchor
            ee_pos = tuple(a + d for a, d in zip(p0, m["dpos"]))
            ee_quat = q_norm(q_mul(rotvec_to_q(m["drot"]), q0))   # delta applied in the base frame
        else:
            anchor = None                                         # hold
        now = time.monotonic()
        if now - last_print >= 0.5:
            state = "ENGAGED" if m["engaged"] else "hold"
            print(f"{n / (now - last_print):5.1f} Hz {state:7s} ee=({ee_pos[0]:+.3f},{ee_pos[1]:+.3f},"
                  f"{ee_pos[2]:+.3f}) quat=({', '.join(f'{c:+.2f}' for c in ee_quat)}) "
                  f"gripper={'unchanged' if m['gripper'] is None else ('closed' if m['gripper'] < 0.5 else 'open')}")
            last_print, n = now, 0
        await ws.send(json.dumps({"type": "state", "t": time.time(), "seq_applied": m["seq"],
                                  "joints": [0.0] * 6, "gripper": gripper,
                                  "ee_pos": ee_pos, "ee_quat": ee_quat, "enabled": True, "fault": None}))


async def main(port):
    async with serve(handler, "0.0.0.0", port):
        print(f"fake robot listening on ws://0.0.0.0:{port}")
        await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=9000)
    asyncio.run(main(parser.parse_args().port))
