"""Submit a synthetic chunk for review. Never sends an approval."""
import argparse
import time

from client import DEFAULT_URL, request

parser = argparse.ArgumentParser()
parser.add_argument("--hub", default=DEFAULT_URL)
parser.add_argument("--steps", type=int, choices=range(1, 49), default=48, metavar="1..48")
args = parser.parse_args()
start = time.time()
targets = [
    dict(type="target", seq=i, t=start + i / 20,
         joints=[i / 100, 0.2, -1.1, -0.5, 0.3, 0.2], gripper=0.5)
    for i in range(args.steps)
]
request(args.hub, "policy", dict(type="chunk", targets=targets))
