# reBot Arm B601-DM 하드웨어 설계 출처

Hardware Design © 2026 Seeed Studio Co., Ltd.

SPDX-License-Identifier: CERN-OHL-W-2.0

원본은 [Seeed-Projects/reBot-DevArm](https://github.com/Seeed-Projects/reBot-DevArm/tree/f7835f22f1e3aba0a5dda17765b379435bc1df50) 커밋 `f7835f22f1e3aba0a5dda17765b379435bc1df50`입니다. 2026년 12월 15일에 확인했습니다.

- [하드웨어 저작권과 조건](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/README.md#-license), [라이선스 원문](https://github.com/Seeed-Projects/reBot-DevArm/blob/f7835f22f1e3aba0a5dda17765b379435bc1df50/LICENSE), [동봉한 원문](LICENSE.txt)
- [기구 설계 원본과 STEP](https://github.com/Seeed-Projects/reBot-DevArm/tree/f7835f22f1e3aba0a5dda17765b379435bc1df50/hardware/reBot_B601_DM)
- [DM의 URDF 및 STL 전체](https://github.com/Seeed-Projects/reBot-DevArm/tree/f7835f22f1e3aba0a5dda17765b379435bc1df50/Rebot_Arm_description/DM), [화면 변환에 사용한 원본 묶음](DM-source.zip)

## 변경 고지와 재현 방법

2026년 12월 15일에 트윈 제작팀이 DM의 시각 형상 STL 34개에서 같은 좌표를 공유하도록 정점과 삼각형 인덱스를 정리해 `dm.bin`을 만들었습니다. URDF의 관절 위치, 회전, 축, 한계, 부품 연결과 색을 `dm.json`에 옮겼습니다. 변환한 설계 자료에도 CERN-OHL-W-2.0을 적용합니다. 원본 삼각형과 관절 치수는 유지했습니다. 충돌 형상과 동역학 정보는 화면용 파일에 넣지 않았습니다.

`DM-source.zip`에는 수정하지 않은 URDF, 시각 형상에 쓰인 visual 30개와 shared 4개, 원본 LICENSE가 있습니다. 별도 URDF 사본은 대조용입니다. 전체 시뮬레이션에 필요한 충돌용 파일은 위 DM 전체 링크에서 제공합니다. 이 폴더의 `convert.py`는 Python 3 표준 라이브러리로 실행됩니다. twin에서 `python3 models/convert.py`를 실행하면 인터넷 없이 두 파일을 다시 만듭니다. `cad.js`에서 three.js의 BufferGeometry로 읽습니다.

배포할 때는 원본 묶음과 변환 스크립트, 이 고지, 라이선스 전문, 수정한 자료를 함께 전달합니다. 수령인이 수정 원본을 받지 못하는 방식으로 제품을 배포할 때는 제3.2조, 제3.3조와 제4.1조의 원본 제공 및 위치 고지 조건을 충족해야 합니다. 위 공식 저장소는 원설계의 위치입니다. 이 트윈의 변경본을 게시한 곳은 아닙니다. 원설계와 변환본은 보증 없이 제공됩니다. Seeed Studio와 CERN의 후원이나 승인을 뜻하지 않습니다.
