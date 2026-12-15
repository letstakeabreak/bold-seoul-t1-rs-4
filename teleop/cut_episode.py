"""Cut demo episodes out of a teleop session log into hub-format JSONL files.

A session log (teleop/logs/<timestamp>.jsonl) holds every message the server sent to the hub as
{"type": "hub_tx", "msg": {...}}. An episode is everything from {"type":"episode","state":"start"} to the
matching {"type":"episode","state":"end"} (both markers included), exactly as the hub received it.

    python teleop/cut_episode.py teleop/logs/20261215-133511.jsonl            # every episode -> episodes/
    python teleop/cut_episode.py LOG --index -1                                 # only the last episode
    python teleop/cut_episode.py LOG --by-clutch                                # no A markers: one file per clutch segment
    python teleop/cut_episode.py --latest                                       # newest log in teleop/logs
"""

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOGS = ROOT / "logs"


def hub_messages(path):
    with open(path) as f:
        for line in f:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("type") == "hub_tx" and isinstance(row.get("msg"), dict):
                yield row["msg"]


def by_markers(msgs):
    out, cur = [], None
    # markers: standalone {"type":"episode"} events, or the "event" tag on teleop samples (what the hub keeps)
    for m in msgs:
        start = m.get("type") == "episode" and m.get("state") == "start"
        end = m.get("type") == "episode" and m.get("state") in ("end", "stop")   # "stop" = logs before the fix
        if m.get("event") == "episode_start" and cur is None:
            start = True
        if m.get("event") == "episode_end" and cur is not None:
            end = True
        if start and cur is None:
            cur = [m]
        elif cur is not None:
            cur.append(m)
            if end:
                out.append(cur)
                cur = None
    return out


def by_clutch(msgs):
    out, cur = [], None
    for m in msgs:
        if m.get("type") != "teleop":
            continue
        if m.get("clutch"):
            if cur is None or cur[-1].get("clutch_id") != m.get("clutch_id"):
                cur = []
                out.append(cur)
            cur.append(m)
        else:
            cur = None
    return [seg for seg in out if len(seg) >= 15]   # drop blips shorter than 0.5 s at 30 Hz


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("log", nargs="?", help="session log (default with --latest: newest in teleop/logs)")
    ap.add_argument("--latest", action="store_true")
    ap.add_argument("--index", type=int, help="only this episode (0 = first, -1 = last)")
    ap.add_argument("--by-clutch", action="store_true", help="cut by clutch segments instead of A markers")
    ap.add_argument("--out", default=str(ROOT / "episodes"))
    a = ap.parse_args()

    if a.latest or not a.log:
        logs = sorted((p for p in LOGS.glob("*.jsonl") if p.stat().st_size), key=lambda p: p.stat().st_mtime)
        log = logs[-1]
    else:
        log = Path(a.log)
    msgs = list(hub_messages(log))
    eps = by_clutch(msgs) if a.by_clutch else by_markers(msgs)
    print(f"{log.name}: {len(msgs)} hub messages, {len(eps)} {'clutch segments' if a.by_clutch else 'episodes'}")
    if not eps:
        print("nothing to cut (press A to start and A again to end a demo, or use --by-clutch)")
        return
    if a.index is not None:
        eps = [eps[a.index]]
    out = Path(a.out)
    out.mkdir(exist_ok=True)
    for k, ep in enumerate(eps):
        samples = [m for m in ep if m.get("type") == "teleop"]
        dur = samples[-1]["t"] - samples[0]["t"] if len(samples) > 1 else 0.0
        name = out / f"{log.stem}_{'clutch' if a.by_clutch else 'ep'}{k}.jsonl"
        with open(name, "w") as f:
            for m in ep:
                f.write(json.dumps(m, separators=(",", ":")) + "\n")
        print(f"  {name}  {len(ep)} lines, {len(samples)} samples, {dur:.1f} s")


if __name__ == "__main__":
    main()
