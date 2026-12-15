# Teleop Sim (reBot B601-DM)

Browser 3D view of what the Quest operator is commanding, without waiting for the real arm.
The sim follows the same hub samples the teleop server sends (`dpos`, `drot`, `grip`, `clutch_id`)
and solves IK locally, so it reacts in real time while Dream-1 lags.

## Run

```bash
pip install websockets
python sim/serve.py                     # tails the newest log in teleop/logs
python sim/serve.py --logs teleop/logs --logs /other/teleop/logs
```

Open http://localhost:8770

- **LIVE**: follows the newest `teleop/logs/*.jsonl` being written by `teleop/server.py`.
- **Replay**: pick a session in the timeline footer, choose a speed.

## In-headset 3D (Quest)

```bash
python sim/serve.py --xr-port 8771 --certs teleop/certs
```

Open `https://<mac-ip>:8771` in the Quest browser, press Enter AR. This page also sends the controller poses to
`teleop/server.py` (wss://<mac-ip>:8000/ws, override with `?teleop=host:port`), so use it instead of the plain
Quest page. Life-size arm on the robot base (left X aligns it), joint dials, clutch / gripper rings, target
marker, TCP trail, status beacons, haptic ticks on clutch / gripper changes.
Wrist-camera panel is off by default (add `?wrist` to the URL to show it). The https port serves static files only.

## Views

| View | What it shows |
|---|---|
| 3rd person | Orbit camera. ISO / FRONT / TOP / SIDE / FOLLOW presets. |
| Operator | Quest head pose from the log (the operator's point of view). |
| Wrist | Camera mounted on the gripper. |

Dashboard: joint angles vs limits, gripper, tool point, clutch-relative command, IK status, motion scale.
Timeline: last 20 s of TCP x/y/z, clutch bands, episode and gripper events.

Orange translucent arm = real robot state, shown only when the feed carries `joints`.

## Files

- `serve.py`: static server + `/feed` websocket + `/api/logs`. Binds 127.0.0.1 only.
- `web/kin.js`: FK and damped least squares IK for B601-DM (no three.js dependency).
- `web/app.js`: scene, views, dashboard.
- `web/assets/`: `rebot.glb`, `rebot.joints.json`, `b601_dm.urdf` from the Dream / Seeed reBot description (CERN-OHL-W-2.0, see NOTICE).
- `web/vendor/`: three.js r187 (MIT).

The sim never sends anything to the hub or the robot.
