"""Resolve one pending ID, once."""
import argparse

from client import DEFAULT_URL, request

parser = argparse.ArgumentParser()
parser.add_argument("id")
parser.add_argument("--hub", default=DEFAULT_URL)
parser.add_argument("--reject", action="store_true")
args = parser.parse_args()
request(args.hub, "review", dict(type="reject" if args.reject else "approve", id=args.id))
