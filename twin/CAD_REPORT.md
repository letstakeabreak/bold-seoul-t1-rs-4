# reBot B601-DM 공개 설계와 디지털 트윈 반영 결과

2026년 12월 15일 한국 시간에 조사하고 검증했습니다. 아래 모든 웹 자료의 접속일은 2026년 12월 15일입니다. 작업은 12시 31분에 시작했으며 제한 시각은 14시 1분, 대회 제출 마감은 15시 30분입니다.

**Seeed Studio의 B601-DM 전용 설계를 트윈에 반영했습니다.** 모의 데이터로 열면 모델을 읽은 뒤 CAD가 나타납니다. 3D 팔 뷰 아래에서 기존 도식으로 바꿀 수 있습니다. 두 방식은 관절 값 7개와 위치 기록을 공유합니다. 실물과 통신하지 않았으며 실물 자세를 검증한 결과로 해석할 수 없습니다.

## 팀이 지정한 DM 모델을 확인했습니다

팀의 PROJECT_PLAN.md에는 B601-DM과 Damiao 모터가 적혀 있습니다. [Seeed 공식 저장소](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/README.md)는 외관이 같은 DM과 RS를 구분합니다. [공식 시작 안내](https://wiki.seeedstudio.com/rebot_b601_dm_getting_started/)의 1번부터 3번은 J4340P, 4번부터 7번은 J4310입니다. [공식 DM 설정](https://github.com/Seeed-Projects/reBotArm_control_py/blob/cf6b3e140e48bf709357dde32f867ddd7910a022/config/rebotarm_dm.yaml)은 앞 여섯 관절과 그리퍼를 구분합니다. 팀의 4340, 4340 v20, 4310 표기는 그대로 뒀습니다. 1번부터 3번의 세부 형식까지 같은지는 실물 표찰과 대조하지 못했습니다.

| 자료 | 직접 확인한 내용 | 적용 |
|---|---|---|
| [DM 기구 자료](https://github.com/Seeed-Projects/reBot-DevArm/tree/f7835f22f1e3aba0a5dda17765b379435bc1df50/hardware/reBot_B601_DM) | 전체 조립 STEP 파일 reBot_B601_DM_v1.1_20260625.step의 경로와 크기 34,840,241바이트 | 용량 제한을 넘고 별도 관절 분리가 필요해 제외했습니다. STEP 본체를 열지는 않았습니다. |
| [DM 설명서](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/Rebot_Arm_description/DM/README.md), [원본 URDF](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/Rebot_Arm_description/DM/urdf/ReBot_Arm_DM.urdf) | 회전 관절 6개, 고정 연결 1개, 서로 반대로 움직이는 손가락 2개 | 부모와 자식 연결, 원점, 회전, 축과 재질을 읽었습니다. |
| [DM STL](https://github.com/Seeed-Projects/reBot-DevArm/tree/f7835f22f1e3aba0a5dda17765b379435bc1df50/Rebot_Arm_description/DM/meshes) | visual 30개와 shared 4개가 URDF의 모든 시각 형상에 해당합니다. | 34개 모두 변환했습니다. 충돌용 형상은 제외했습니다. |

## 상업 이용과 재배포 조건을 확인했습니다

[공식 저작권 및 이용 조건](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/README.md#-license)은 하드웨어 설계의 저작권자를 Seeed Studio Co., Ltd.로 표시합니다. 2026년 5월 11일에 비상업 조건에서 CERN-OHL-W-2.0으로 바뀌었다고 명시합니다. 해당 표는 상업 이용, 수정과 재배포를 허용합니다. 펌웨어의 Apache-2.0을 설계 파일에 적용하지 않았습니다.

[CERN-OHL-W-2.0 원문 제3.1조](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/LICENSE)에서 인용합니다.

> You may copy and Convey verbatim copies of Covered Source, in any medium, provided You retain all Notices.

설계 라이선스상 공모전 시연을 제외하는 조항은 없습니다. 제3.2조, 제3.3조와 제4.1조에 따라 수정일과 내용을 고지하고, 수정 설계에 같은 라이선스를 적용했습니다. 원본과 변환 스크립트, 전문을 함께 제공합니다. 수령인에게 수정 원본을 직접 주지 않는 배포 방식이라면 수정 원본을 받을 수 있는 위치도 고지해야 합니다. 공식 저장소 링크만으로 이 팀의 변경본을 받을 수는 없습니다. 이는 설계 자료의 이용 조건에 대한 판단입니다. 대회 접수나 외부 배포는 하지 않았습니다.

[출처 및 변경 고지](models/ATTRIBUTION.md), [라이선스 전문](models/LICENSE.txt), [변환에 사용한 원본](models/DM-source.zip), [변환 스크립트](models/convert.py)를 동봉했습니다. 화면용 dm.bin은 7,769,472바이트이며 models 전체는 14,671,240바이트입니다. 30 MB 안에 들어와 삼각형 430,912개를 모두 유지했습니다.

## 영점에서 접힌 자세를 유지합니다

아래 좌표는 부모 링크 기준의 원점 이동량입니다. 단위는 m이며, 회전은 URDF의 roll, pitch, yaw 순서로 적었습니다. 각 관절의 축은 이 회전을 적용한 뒤의 로컬 축입니다. 링크 길이 정보는 한 숫자 대신 원점 사이의 세 좌표로 들어 있습니다.

| 입력 | 관절 | 원점 x, y, z | 회전 rad | 축과 범위 |
|---|---|---|---|---|
| 1 | joint1 | -0.00008416, 0, 0.08465 | 0, 0, 0 | +Z, -2.8부터 2.8 rad |
| 2 | joint2 | 0.020084, 0.031625, 0.05555 | -1.5708, 0, 0 | -Z, -3.14부터 0 rad |
| 3 | joint3 | -0.264, 0, 0 | 0, 0, 0 | +Z, -3.14부터 0 rad |
| 4 | joint4 | 0.2426, -0.054, -0.001625 | 0, 0, 0 | +Z, -1.87부터 1.57 rad |
| 5 | joint5 | 0.078308, -0.0375, -0.03 | -1.5708, 0, 0 | +Z, -1.57부터 1.57 rad |
| 6 | joint6 | 0.028008, 0, 0.04 | 0, 1.5708, 0 | +Z, -3.14부터 3.14 rad |
| 고정 | end_joint | 0, 0, 0.15539 | 0, -1.5708, 3.1415 | 손가락 기준점 |
| 7 | finger_left, finger_right | 각각 0, 0, 0 | 0, 0, 0 | Y축, 왼쪽 0부터 0.05 m, 오른쪽 0부터 -0.05 m |

모든 회전 입력이 0이면 3번 원점은 2번에서 x축으로 264 mm 뒤에 있습니다. 4번은 다시 242.6 mm 앞으로 돌아옵니다. [공식 예제](https://github.com/Seeed-Projects/reBotArm_control_py/blob/cf6b3e140e48bf709357dde32f867ddd7910a022/example/7_arm_ik_control.py#L61-L63)와 [순기구학 계산](https://github.com/Seeed-Projects/reBotArm_control_py/blob/cf6b3e140e48bf709357dde32f867ddd7910a022/reBotArm_control_py/kinematics/forward_kinematics.py#L76-L77)에서도 팔의 여섯 각도를 전달합니다. 코드는 원문만 읽었습니다. CAD는 이 각도를 그대로 쓰고 도식은 config.json의 2번 +1.5708과 3번 -3.1416 rad를 유지합니다. 기존 2번 모의 각도가 공식 상한 0을 넘어 모의 값만 -1.48부터 -1.00 rad 사이로 옮겼습니다. 실시간 입력은 변경하지 않았습니다.

7번은 팀 설정의 0 rad에서 열리고 1.79 rad에서 닫힙니다. 이 사이를 선형으로 환산했습니다. 손가락 한쪽의 이동량은 이 버전의 URDF에서 최대 50 mm입니다. 1.886 rad 재생 구간에서도 닫힘을 넘지 않도록 표시합니다. 실제 개구 폭을 측정한 값은 아닙니다.

## 직접 실행한 검사

- 원본 36개를 Git 트리의 각 blob 해시와 대조했습니다. 원본 묶음으로 다시 변환한 dm.bin과 dm.json의 SHA-256이 각각 처음과 같았습니다.
- twin에서 `node --test qa/cad.test.mjs`를 실행해 5건이 통과했습니다. 형상과 잘린 파일 거부, 접힌 영점, 여섯 축의 부호, 그리퍼 4개 입력, 모의 자세 300개를 검사했습니다.
- `python3 -m http.server 18765 --bind 127.0.0.1`로 열었습니다. 일반 Chrome에서 기본 주소의 실제 CAD, 그리퍼, 모의 값과 기록을 봤습니다. 헤드리스 Chrome은 실행하지 않았습니다.
- 첫 자동 검사는 준비가 끝나기 전에 버튼을 읽어 18개 항목이 실패했습니다. 준비 상태를 기다리도록 고친 뒤 Safari에서 [화면 검사 페이지](qa/check-cad.html)를 실행했습니다. 1440px, 768px, 375px에서 CAD, 도식, 재생 전환과 카드 7개를 확인했습니다. 375px에서 빈 모델 응답을 넣자 도식으로 돌아왔습니다. 검사 페이지가 수집한 console.error, 실행 오류, 처리되지 않은 비동기 오류 및 검사 실패는 합계 0건입니다.
- 검사 서버 기록에 state.json 요청은 없습니다. 자동 아이콘 요청 등도 포함한 전체 서버 로그에는 HTTP 오류 응답 5건이 있어 모든 네트워크 요청이 성공했다고 판정하지 않습니다. 최종 경로에서 기본 주소와 앱, 모델, 검사 페이지, 보고서를 포함한 18개 경로를 따로 요청했습니다. 18개 모두 HTTP 200이었고 응답 본문은 각각 로컬 파일과 일치했습니다. 검사 서버는 종료했습니다.

## 조사 도구와 확인하지 못한 범위

도구마다 같은 페이지는 한 번만 셌습니다. 두 조사에서 같은 자료를 열었을 수 있어 두 행을 합산하지 않습니다.

| 조사 | Aside | GitHub CLI | curl | 별도 웹 원문 대조 |
|---|---|---|---|---|
| 모델과 권리 | 0쪽 | 검색과 트리, 문서 및 코드 10건, 별도 STL 34개 | 2쪽 성공, 2쪽 차단 | 5쪽 |
| 독립 모델 대조 | 0쪽 | 14건 | 2쪽 성공, 1쪽 차단 | 0쪽 |

`aside guide` 후 `aside exec`에서 키체인 인증 오류 -25291이 발생했습니다. GitHub CLI로 공식 저장소를 먼저 확인하고 GitHub 밖의 문서는 curl로 열었습니다. [시작 안내](https://wiki.seeedstudio.com/rebot_b601_dm_getting_started/), [시뮬레이션 안내](https://wiki.seeedstudio.com/rebot_arm_b601_dm_pinocchio_meshcat/), [Hugging Face 검색](https://huggingface.co/api/models?search=rebot%20b601)을 확인했습니다. 별도 웹 대조는 저장소, DM 폴더, 라이선스 페이지와 원문, 시작 안내를 대상으로 했습니다.

- 확인 못 함. [제품 묶음](https://www.seeedstudio.com/reBot-Arm-B601-DM-Bundle.html), [조립 키트](https://www.seeedstudio.com/reBot-Arm-B601-DM-Assembled-Kit-with-Power-Supply-Bundle.html), [Printables 검색](https://www.printables.com/search/models?q=reBot%20B601-DM)은 HTTP 403으로 본문을 읽을 수 없었습니다. 적용 근거는 공식 저장소와 위키입니다.
- 확인 못 함. 실제 장비의 조립 편차, 영점과 손가락 이동량은 하드웨어 통신 금지 범위에 해당하며 같은 시점의 실물 사진과 각도 자료로도 대조하지 못했습니다.
- 확인 못 함. 일반 Chrome의 개발자 도구 콘솔을 별도로 판독하지 못했습니다. 다른 세션이 창을 전환했고 Safari 검사 뒤에도 창 변경으로 입력이 두 번 중단돼 조작을 멈췄습니다. 위 0건은 Safari에서 수집한 결과입니다.

## 남은 일과 사람이 확인하는 방법

1. twin에서 `python3 -m http.server 8765 --bind 127.0.0.1`을 실행합니다. 일반 브라우저에서 [기본 화면](http://127.0.0.1:8765/)을 열고 모의 데이터에 둡니다. 장치 프로그램을 실행할 필요가 없습니다.
2. 개발자 도구의 콘솔을 열고 새로고침합니다. B601-DM CAD와 도식을 바꿀 때 관절 값 7개와 기록이 이어지는지, 오류가 없는지 봅니다. ID 7 시험 기록 재생 중에는 닫힘을 유지하고, 종료하면 손가락이 다시 벌어지는지 확인합니다.
3. [화면 검사](http://127.0.0.1:8765/qa/check-cad.html)에서 네 줄의 검사 결과와 Errors 0을 확인합니다. 실물과의 정밀 대조는 같은 시각의 기존 사진과 관절 기록이 있을 때 별도로 진행합니다.

확인: B601-DM CAD와 도식 전환을 반영했습니다. Node.js 5건을 통과했고 Safari 검사 오류는 0건입니다. 하드웨어 통신과 외부 업로드는 하지 않았습니다.
