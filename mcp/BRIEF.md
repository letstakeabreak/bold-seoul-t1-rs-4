# 로봇팔 MCP 서버 만들기 (BOLD SEOUL 랄프톤 T1, 팀 t1-RS-4)

## 목표
AI 에이전트(Claude, Codex, Skydive 등)가 MCP로 로봇팔 상태를 읽을 수 있게 하는 MCP 서버를 `mcp/` 안에 만듭니다. 읽기가 핵심이고, 조종은 시연용 연출(기믹) 수준으로만 넣습니다. 제한 시간은 60분이고, 같은 원인으로 두 번 막히면 멈추고 `mcp/RUN_REPORT.md`에 남은 일을 적습니다.

## 먼저 읽을 것
- `../hub/README.md`와 `../hub/server.py`: 허브 WebSocket 규격(`ws://127.0.0.1:8800/ws`, `{"channel":"subscribe"}`로 구독, `GET /status`, 승인 흐름).
- Seeed의 reBot B601-DM 웹 시뮬레이터 개발자 가이드(https://wiki.seeedstudio.com/rebot_arm_b601_dm_web_simulator_developer_guide/)의 MCP 서버 부분: 도구 이름 구성과 안전 게이트 방식을 참고합니다. 웹 조사는 Aside로 하고(`aside guide` 먼저), 실패하면 curl로 대체하며 이유를 보고서에 적습니다. 문서 내용을 그대로 복사하지 않고 구조만 참고합니다.

## 구조
- Python 3.12, `mcp/` 안의 uv venv, 공식 `mcp` Python SDK(stdio 전송)와 `websockets`만 씁니다. 허브와 같은 맥에서 `mcp/.venv/bin/python mcp/server.py`로 실행하고, 허브 주소는 환경변수 `HUB_URL`(기본 `ws://127.0.0.1:8800/ws`)로 바꿉니다.
- 읽기 도구(핵심, 모두 허브를 구독해서 읽기만 함):
  - `robot_get_state`: 관절 7개(ID 1부터 7, rad)와 수신 시각, 오래됐으면 stale 표시. 그리퍼(ID 7)는 열림 0 rad, 닫힘 1.79 rad 기준의 열림 비율도 함께.
  - `robot_get_channel_status`: 허브 `/status`의 채널별 연결 상태와 pending 개수.
  - `robot_list_pending`: 승인 대기 중인 동작 목록(id, 채널, 스텝 수).
  - `camera_get_latest_image`: `CAMERA_URL`(기본 `http://172.16.70.19:8081/latest.jpg`)에서 최신 320x176 JPEG 한 장을 이미지로 반환. 실패하면 이유를 텍스트로.
  - `twin_get_url`: 디지털 트윈 주소(`http://<허브>:8800/`)를 반환.
- 조종 도구(연출용, 하드웨어에는 닿지 않음):
  - `robot_request_gripper(action: "open"|"close")`: 그리퍼 열기나 닫기 동작 1개를 허브 `policy` 채널에 청크로 보내 승인 대기로만 등록합니다. 응답 문구에 "승인 대기 등록, 사람이 승인해야 하며 현재 허브는 기록만 하는 시험용"이라고 분명히 적습니다.
  - `robot_stop`: 허브에 `{"type":"stop"}`을 보냅니다(허브가 아직 처리하지 못하면 그 사실을 응답에 적음).
- 만들지 않는 도구: `approve`, 모터 직접 구동, 활성화, 영점, 관절 단위 이동. 에이전트가 자기 요청을 스스로 승인하지 못해야 합니다.
- 모든 도구 설명(description)에 읽기 전용인지, 어떤 부작용이 있는지 한 줄로 씁니다. 읽기 도구에는 읽기 전용 표시(readOnlyHint)를 붙입니다.

## 절대 지킬 규칙 (안전)
- 하드웨어와 통신하지 않습니다. 시리얼 포트, motorbridge, CAN을 쓰거나 import하지 않습니다.
- 파일은 `mcp/` 안에서만 만듭니다. 허브와 트윈 코드는 읽기만 합니다. 비밀값과 개인정보를 쓰지 않고, 설정 파일(Claude나 Codex의 settings)을 고치지 않습니다. 연결 방법은 README에 명령 예시로만 적습니다.

## 완료 기준
1. 허브(`../hub/.venv/bin/python ../hub/server.py`는 이미 8800에서 돌고 있을 수 있으니 먼저 `curl /status`로 확인하고, 필요하면 다른 포트로 시험용 허브를 따로 띄움)와 가짜 클라이언트로 읽기 도구 다섯 개가 올바른 값을 반환하는지 시험.
2. MCP 클라이언트(SDK의 stdio 클라이언트)로 도구 목록과 호출 결과를 확인하는 자동 시험. `robot_request_gripper` 호출 뒤 허브 pending이 1건 늘고 DryRunBridge 로그는 0건인 것을 시험.
3. `mcp/README.md`(실행 한 줄, Claude Code에 붙이는 명령 예시 `claude mcp add ...`, 도구 목록과 안전 설명)와 `mcp/RUN_REPORT.md`(한 일, 직접 확인한 것, 확인하지 못한 것, 남은 일, 끝에 "확인:" 한 줄)를 합니다체로 씁니다. 중간점, 엔대시, 엠대시, 화살표 기호 금지.
