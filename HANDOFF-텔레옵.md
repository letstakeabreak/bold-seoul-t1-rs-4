# HANDOFF: Quest 텔레옵 (팀 t1-RS-4)

작성: 2026-12-15 오후, 텔레옵 담당. 브랜치 `teleop-link`.

## 한 줄 요약

Quest 3 컨트롤러 입력을 맥의 `teleop/server.py`가 받아 허브 `ws://172.16.71.53:8800/ws`의 teleop 채널로 30Hz 전송합니다. 로봇을 직접 움직이지 않습니다.

## 흐름

```
Quest 3 브라우저 (WebXR)  --wss-->  맥 teleop/server.py (8000)  --ws-->  허브 (8800, channel teleop)
        └─ sim/web/xr.html: 헤드셋 안 3D 시뮬 + 입력 전송
```

## 실행

```bash
cd teleop
python -u server.py --https --hub ws://172.16.71.53:8800/ws     # 허브 IP가 바뀌면 여기만 수정
python -u sim/serve.py --xr-port 8771 --certs teleop/certs        # 저장소 루트에서, 헤드셋 3D 시뮬 페이지
```

- Quest 브라우저: `https://<맥IP>:8771` (3D 시뮬 + 전송) 또는 `https://<맥IP>:8000` (기본 페이지). 인증서 경고는 "계속"을 누릅니다.
- Enter AR을 누르면 전송이 시작됩니다. 맥 데스크톱 시뮬은 `http://localhost:8770`입니다.

## 허브 규격 (요청 사항 대응)

| 항목 | 값 |
|---|---|
| 접속 | `{"channel":"teleop"}` 전송 → `{"type":"ready"}` 수신 후 JSON 1개씩. 메시지 최대 약 300B (64KB 초과는 보내지 않음) |
| 좌표 | Quest local-floor 원점(시작 시 헤드셋 아래 바닥), +x 앞(시작 시 바라본 방향), +y 왼쪽, +z 위, 미터, 쿼터니언 xyzw |
| 절대/상대 | `pos`/`quat`는 절대값, `dpos`/`drot`는 클러치 켠 순간 기준 이동량(`drot`은 기본 yaw만) |
| 그립 | `grip` 0 열림 .. 1 닫힘, 첫 트리거 전에는 `null` |
| 클러치 | `clutch` true/false, `clutch_id`는 클러치를 켤 때마다 1씩 증가 |
| 입력 구분 | `input` = `"controller"` 또는 `"hand"`, `tracked` = 추적 여부 |
| 시간 | `t` 단조 증가 초(맥 monotonic), `t_unix` 벽시계 초, `seq` 일련번호 |
| 빈도 | 30Hz 고정 (실측 29.2Hz). 이벤트는 즉시 전송하고 버리지 않음 |
| 시연 구간 | A 버튼: `{"type":"episode","state":"start"}` / `{"type":"episode","state":"end"}` |
| 정지 | B 버튼: `{"type":"stop"}` (클러치도 함께 끔) |
| 이벤트 표시 | 허브 teleop 채널이 지금은 type `teleop`만 받으므로, 이벤트 직후 샘플에 `"event": "episode_start"`, `"episode_end"`, `"stop"`도 붙입니다. 단독 메시지도 그대로 보냅니다(F8 반영 후 정식 처리) |

## 버튼

| 버튼 | 동작 |
|---|---|
| 썸스틱 누르기 (또는 옆 그립) | 클러치 켜기/끄기 |
| 트리거 | 그리퍼 열기/닫기 토글 |
| A | 시연 시작/끝 |
| B | 정지 |
| 왼손 X | AR 오버레이 위치 맞추기 (전송 안 함) |
| 핸드 트래킹 | 주먹 = 클러치, 엄지-검지 집기 = 그리퍼 |

## 실제 샘플 (2026-12-15 13:1x, 컨트롤러)

```json
{"type":"teleop","input":"controller","tracked":true,"pos":[0.3482,0.0958,0.3301],"quat":[-0.4826,-0.1779,-0.0336,0.8569],"clutch":false,"clutch_id":11,"dpos":[0.0,0.0,0.0],"drot":[0.0,0.0,0.0],"grip":0.0,"recording":false,"seq":29463,"t":130876.7659,"t_unix":1797308114.9257}
{"type":"teleop","input":"controller","tracked":true,"pos":[0.1403,-0.3268,0.9175],"quat":[-0.3383,-0.027,-0.1831,0.9227],"clutch":true,"clutch_id":21,"dpos":[-0.012,-0.4995,0.0183],"drot":[0.0,0.0,-0.9628],"grip":0.0,"recording":false,"seq":32799,"t":130991.822,"t_unix":1797308229.9841}
{"type":"episode","state":"start","seq":121,"t":4.75,"t_unix":1797305748.45}
{"type":"episode","state":"end","seq":380,"t":15.2,"t_unix":1797305758.9}
{"type":"stop","seq":381,"t":15.3,"t_unix":1797305759.0}
```

## 시연 1회 잘라내기

```bash
python teleop/cut_episode.py --latest                 # A로 표시한 구간 -> teleop/episodes/<log>_ep0.jsonl
python teleop/cut_episode.py LOG --by-clutch          # A 표시가 없을 때 클러치 구간별로
```

허브가 받은 메시지 그대로(start부터 end까지)를 한 줄에 하나씩 저장합니다.

## 완료 확인 상태

- [x] 실제 허브 접속, ready/ok 응답 수신
- [x] 30Hz 전송, 클러치·그립·입력 구분·시간 필드
- [x] episode start/end, stop 이벤트 (가짜 허브 테스트, end 표기 수정 후 실제 허브 미확인)
- [x] 허브 `/status`에서 teleop "수신 중" 확인 (13:47 직접 조회)
- [ ] 실제 허브 로그에서 stop 수신 확인 (허브 담당자)
- [ ] 시연 1회 JSONL 전달

## 막힌 점, 주의

- 허브 IP는 네트워크가 바뀌면 달라집니다. 12:54~13:05 사이 허브 응답이 끊긴 적이 있으며, 서버는 자동으로 다시 접속합니다.
- Quest USB 연결이 자주 끊겨 Wi-Fi 주소(`https://<맥IP>:8000`, `:8771`)를 씁니다.
- 핸드 트래킹에서는 주먹을 쥐면 클러치가 켜집니다. 시연 중이 아니면 컨트롤러를 내려놓지 말고 쥐고 있거나 B로 정지합니다.
- 클러치는 허브 쪽 비상정지 준비 확인 후에만 켭니다. 로봇, 모터, USB 어댑터에는 접근하지 않습니다.
- 로그(`teleop/logs`)와 인증서(`teleop/certs`)는 저장소에 올리지 않습니다.
