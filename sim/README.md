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

## Obstacles and haptics (in-headset)

The XR page reads `/obstacles.json` 4 times a second: the static shapes in `web/obstacles.json` (plane / sphere /
box, robot base frame) plus live depth voxels when the server is started with `--depth-hub`.
The nearest gap from the gripper, wrist or command target to any obstacle drives a line + cm label, colour-coded
voxels, a NEAR beacon, and right-controller pulses while the clutch is on (10 / 5 / 2 cm levels).

Depth comes from the hub `depth` channel (format in `quest/BRIEF_V2.md`: 4-byte LE JSON length, header, then
int16 x,y,z mm + uint8 r,g,b per point, camera frame). `sim/depth.py` moves points to the robot base frame with
`base_T_camera` from the calibration file, keeps 3 cm voxels above the table, drops points on the real arm (hub
`state` joints), and serves the voxels. Without a calibration file it shows "DEPTH no calib" and uses nothing.

```bash
python sim/depth_fake.py --port 8898        # synthetic table + box + moving ball, for testing
python sim/serve.py --xr-port 8771 --depth-hub ws://127.0.0.1:8898/ws --depth-calib sim/depth_calib.fake.json
# real hub, once its depth channel is live and the camera is calibrated:
python sim/serve.py --xr-port 8771 --depth-hub ws://172.16.71.53:8800/ws --depth-calib sim/depth_calib.json
```

`sim/depth_calib.json`: `{"base_T_camera": [16 numbers, row-major, metres]}`, camera pose in the robot base frame.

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
