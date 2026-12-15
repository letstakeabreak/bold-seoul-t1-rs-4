"""reBot 위치 읽기 전용 수집기. 상태 요청과 수신만 하고 구동 명령은 보내지 않습니다.
사용: rebot 환경에서 python reader.py  (twin 폴더에 state.json을 0.2초마다 갱신)
"""
import argparse, json, os, sys, time
from motorbridge import Controller

parser = argparse.ArgumentParser()
parser.add_argument("port", nargs="?", default="/dev/cu.usbmodem00000000050C1")
parser.add_argument("--hub", help="Optional WebSocket URL for a copy of each complete state")
args = parser.parse_args()
PORT = args.port
MODELS = {1: "4340", 2: "4340_v20", 3: "4340_v20", 4: "4310", 5: "4310", 6: "4310", 7: "4310"}
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "state.json")

publisher = None
if args.hub:
    sys.path.insert(0, os.path.join(os.path.dirname(OUT), "..", "hub"))
    from state_publisher import StatePublisher
    publisher = StatePublisher(args.hub)

ctrl = Controller.from_dm_serial(PORT, 921600)
motors = {i: ctrl.add_damiao_motor(i, 0x10 + i, m) for i, m in MODELS.items()}
last = {}
try:
    while True:
        for i, m in motors.items():
            m.request_feedback()
        time.sleep(0.05)
        ctrl.poll_feedback_once()
        for i, m in motors.items():
            s = m.get_state()
            if s is not None:
                last[i] = round(s.pos, 4)
        if last:
            sample = {"t": time.time(), "joints": {str(k): v for k, v in last.items()}}
            tmp = OUT + ".tmp"
            with open(tmp, "w") as f:
                json.dump(sample, f)
            os.replace(tmp, OUT)
            if publisher and len(last) == 7:
                publisher.publish(sample)
        time.sleep(0.15)
except KeyboardInterrupt:
    pass
finally:
    ctrl.close()
    if publisher:
        publisher.close()
