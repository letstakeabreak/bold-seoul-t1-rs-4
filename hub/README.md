# 팀 허브 실행 안내

허브는 네 채널의 입력을 디지털 트윈과 구독자에게 중계합니다. 사람이 승인한 목표값은 서버 터미널에만 기록합니다. 하드웨어에 연결하는 브리지는 없습니다.

## 서버 실행

이 맥의 프로젝트 최상위 폴더에서 다음 한 줄을 실행합니다.

```sh
hub/.venv/bin/python hub/server.py
```

[트윈](http://127.0.0.1:8800/)과 [채널 상태](http://127.0.0.1:8800/status)는 같은 서버에서 엽니다. WebSocket 주소는 `ws://127.0.0.1:8800/ws`입니다. 종료할 때 서버 터미널에서 Control과 C를 함께 누릅니다. 대기 목록과 마지막 입력은 메모리에만 남으며 서버를 종료하면 사라집니다.

- 서버는 `0.0.0.0:8800`에서 연결을 받습니다. 다른 컴퓨터에서는 127.0.0.1 자리에 허브 맥의 로컬 IP를 넣습니다.
- 현장에서는 팀 전용 핫스팟이나 유선망을 권장합니다. 공용 와이파이는 기기 간 연결을 차단할 수 있습니다. 채널 선언만으로 검토 권한을 얻을 수 있으므로 신뢰하는 팀 기기만 연결합니다. 인터넷에 포트를 공개하지 않습니다.
- 준비된 환경은 Python 3.12와 websockets 17.4를 사용합니다. 실행할 때 인터넷이 필요하지 않습니다. 다른 기기에서 새로 설치하려면 Python 3.12와 해당 기기에 맞는 패키지를 미리 준비합니다. uv 캐시에 패키지가 있으면 아래 두 줄로 설치합니다.

```sh
uv venv --offline --python 3.12 hub/.venv
uv pip install --offline --python hub/.venv/bin/python -r hub/requirements.txt
```

## 승인과 거부 시험

서버를 켠 채 다른 터미널에서 프로젝트 최상위 폴더를 엽니다.

```sh
hub/.venv/bin/python hub/tools/fake_policy.py --steps 2
```

응답의 `id`를 복사합니다. 이때 상태 페이지의 `pending`은 1이고 서버에는 목표값이 찍히지 않습니다. 아래 명령의 ID를 복사한 값으로 바꿔 승인합니다.

```sh
hub/.venv/bin/python hub/tools/approve.py 복사한ID
```

서버에 `DryRunBridge` 두 줄이 찍힙니다. 기록은 순서대로 즉시 출력합니다. 실제 시간에 맞춰 동작을 재생하지 않습니다. 거부 시험은 새 청크를 보낸 뒤 새 ID를 사용합니다.

```sh
hub/.venv/bin/python hub/tools/approve.py 새ID --reject
```

거부한 청크는 기록 없이 사라집니다. 처리한 ID는 다시 쓸 수 없습니다. 두 도구 모두 `--hub`로 WebSocket 주소를 지정할 수 있습니다. 가짜 청크의 기본 길이는 48개입니다.

## 트윈 화면 확인

1. [8800번 트윈](http://127.0.0.1:8800/)을 열고 **실시간 읽기 전용**을 선택합니다. 이 포트에서는 허브를 구독합니다. 기존 8765번 트윈은 계속 `state.json`을 200ms마다 읽습니다.
2. 다른 입력이 없는 시험용 허브에서 아래 코드를 실행합니다. 가짜 상태를 0.2초 간격으로 50회 보냅니다. 별도 수집기는 실행하지 않습니다.
3. 처음 5초 동안 ID 1에 0.100 rad, ID 7에 0.895 rad가 나타나는지 확인합니다. 다음 5초 동안 ID 7이 1.790 rad로 바뀌는지 봅니다. 전송이 끝난 뒤 2초가 지나면 마지막 위치가 흐려지고 연결 없음이 표시됩니다.

```sh
hub/.venv/bin/python - <<'PY'
import json, time
from websockets.sync.client import connect
with connect("ws://127.0.0.1:8800/ws", proxy=None) as ws:
    ws.send('{"channel":"state"}')
    assert json.loads(ws.recv(timeout=2))["type"] == "ready"
    for i in range(50):
        state = dict(type="state", t=time.time(), joints=[0.1,0.2,-1.1,-0.5,0.3,0.2],
                     gripper=0.5 if i < 25 else 0, enabled=False, fault=None)
        ws.send(json.dumps(state))
        assert json.loads(ws.recv(timeout=2))["type"] == "ok"
        time.sleep(0.2)
PY
```

기존 수집기의 선택 옵션은 `--hub ws://127.0.0.1:8800/ws`입니다. 옵션을 쓰는 환경에도 websockets가 있어야 합니다. 파일을 저장한 뒤 일곱 ID가 모두 있는 표본을 별도 스레드에서 전송합니다. 송신이 밀리면 대기 중인 표본을 최신 값으로 교체합니다. 옵션을 생략하면 파일 저장만 합니다.

## 메시지 규격

각 연결의 첫 메시지는 `{"channel":"state"}`처럼 채널 이름을 담습니다. `{"type":"ready","channel":"state"}`를 받은 뒤 한 번에 JSON 객체 하나를 보냅니다. 연결 도중 역할은 바뀌지 않습니다. 시간은 초, 각도는 라디안입니다.

| 채널 | 보내는 메시지 예시 |
| --- | --- |
| teleop | `{"type":"teleop","t":10.1,"buttons":{"grip":true}}` |
| camera | `{"type":"camera","t":10.2,"frame":7,"objects":[{"x":12,"y":23}]}` |
| state, 팀 형식 | `{"type":"state","t":10.3,"joints":[0.1,0.2,-1.1,-0.5,0.3,0.2],"gripper":0.5,"enabled":false,"fault":null}` |
| state, ID 형식 | `{"t":10.4,"joints":{"1":0.1,"2":0.2,"3":-1.1,"4":-0.5,"5":0.3,"6":0.2,"7":1.79}}` |
| policy | `{"type":"chunk","targets":[{"type":"target","seq":1,"t":10.5,"joints":[0.1,0.2,-1.1,-0.5,0.3,0.2],"gripper":0.5}]}` |
| review | `{"type":"approve","id":"발급된ID"}` 또는 `{"type":"reject","id":"발급된ID"}` |
| subscribe | `{"channel":"subscribe"}`를 보낸 뒤 수신만 합니다. |

- teleop에서 단일 `target`을 보내면 한 건짜리 승인 대기로 등록합니다. 일반 컨트롤러 입력과 카메라 메타데이터는 그대로 중계합니다.
- policy는 한 번에 목표값 1개부터 48개까지 받습니다. 하나라도 잘못되면 청크 전체를 거부합니다. 한 메시지는 최대 64 KiB이고 최대 64개 청크가 동시에 대기합니다. 잘못된 입력은 `type:error`로 응답하며 수신 시각을 갱신하지 않습니다.
- 구독자는 처음 접속할 때 최근 2초 이내의 채널별 최신 입력과 대기 중인 모든 청크를 받습니다. 이후에는 새 입력과 검토 결과를 받습니다. `pending`에는 `id`, `channel`, `targets`가 들어갑니다. 검토가 끝나면 같은 ID로 `approved` 또는 `rejected`가 옵니다. 트윈은 미리보기와 관측값을 구분하고 관측값만 그립니다.
- 상태 이벤트의 `type`은 `state`입니다. `team`과 `motor`에 각각 위 두 형식을 담습니다. ID 1부터 6까지의 순서는 팀 규격과 같습니다. ID 7은 열린 위치 0 rad에서 1, 닫힌 위치 1.79 rad에서 0이 됩니다. 1.79 rad를 넘는 표시 범위 안의 값은 팀 형식에서 0으로 제한하고 원래 각도는 보존합니다. ID 형식에 없는 `enabled`와 `fault`는 각각 false와 null을 채웁니다. 실제 장비 상태를 판정한 값으로 사용할 수 없습니다.
- 범위 검사는 `twin/config.json`의 표시 범위를 따릅니다. 이 값은 실제 관절의 안전 한계를 보증하지 않습니다. 표시용 offset은 서버에서 더하지 않습니다.
- `GET /status`는 채널마다 마지막 유효 수신 시각을 유닉스 초로 반환합니다. 처음에는 `last_received`가 null입니다. 수신한 적이 없거나 2초를 넘기면 `connected`가 false이고 `status`는 끊김입니다. 최상위 `pending`은 대기 청크 수입니다.

## 자동 시험

첫 명령은 임시 로컬 포트에서 자체 서버를 엽니다. 두 번째 명령은 별도로 켠 8800번 시험용 허브에 가짜 상태를 보냅니다. 이 맥에서는 Node.js 26.8.2를 사용했습니다.

```sh
(cd hub && .venv/bin/python -B -m unittest discover -s tests -v)
node hub/tests/live.mjs
```
