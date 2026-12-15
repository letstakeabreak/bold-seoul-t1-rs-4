# Team hub mode

Activate: `source ~/dream-env/bin/activate`.
From the teleop folder:
```sh
python -u server.py --https --hub ws://172.16.71.53:8800/ws
adb reverse tcp:8000 tcp:8000
```
Open https://localhost:8000 on Quest via USB, accept the certificate warning,
then Start AR. Wi-Fi: open the HTTPS LAN URL printed by the server.
Only clutch after the hub owner confirms robot readiness with a physical e-stop.
Thumbstick/side grip toggles clutch; trigger toggles gripper; A toggles episode
recording; B sends stop and releases clutch. Start with --pos-scale 0.5 --rot-mode none.

Handshake: send {"channel":"teleop"}, receive {"type":"ready","channel":"teleop"}.
The live hub replies {"type":"ok","channel":"teleop"}; these replies have no sequence
or robot state. Console reply shows the latest response type; full responses are
logged as hub_rx. Frame and sample JSON are in PROTOCOL.md.

# Quest trajectory sender

Activate the environment: `source ~/dream-env/bin/activate`.

USB mode:
```sh
adb reverse tcp:8000 tcp:8000
python -u teleop/server.py --robot ws://172.16.71.53:9000 --pos-scale 0.5 --rot-mode none
```
Open http://localhost:8000 in Quest Browser and select Start AR.

Wi-Fi mode (same Wi-Fi):
```sh
python -u teleop/server.py --https --robot ws://172.16.71.53:9000 --pos-scale 0.5 --rot-mode none
```
Open the printed HTTPS address in Quest Browser and accept the certificate warning.
Thumbstick click or side grip toggles following. Trigger toggles gripper (first press opens).
Pose silence over 0.3 seconds stops following. Reconnection stops following; release the button and click again.
Keep a physical e-stop available and begin with the first-test flags above.

Local test in separate terminals:
```sh
python -u teleop/fake_robot.py --port 19001
python -u teleop/server.py --port 18001 --robot ws://127.0.0.1:19001 --pos-scale 0.5 --rot-mode none
python -u teleop/check_robot_link.py ws://127.0.0.1:19001
```
Safe connectivity probe: `python -u teleop/check_robot_link.py ws://172.16.71.53:9000`.
This sends only engaged=false, zero deltas and gripper=null.

Give the robot teammate PROTOCOL.md. Robot-side implementation hint: Dream Labs ships
dream_ik with the B601-DM URDF, embodiment "seeed_faas". ChunkIK takes DM motor
angles. Motorbridge uses Motor.send_pos_vel. Gripper motor 7 opens at 0.0 rad
and closes at 1.79 rad. The receiving bridge owns IK, limits and motor safety.

Console telemetry reports RTT per second and warns above 100 ms. Session JSONL logs
include poses, commands, states and link telemetry. Never commit logs or certificates.
