---
name: studio
description: ACX Studio 대시보드 실행, 브라우저 열기, 최근 프로젝트 관리, 새 개발 작업 시작. Use for "ACX Studio 실행해줘", "현재 프로젝트 대시보드 열어줘", "대시보드에서 개발 작업 시작", recent projects or stopping Studio.
metadata:
  hosts: [claude, codex]
---

# ACX Studio 실행

신뢰하는 프로젝트에서 현재 작업 디렉터리를 유지하고 이 SKILL.md 옆의 studio.mjs를 절대 경로로 실행한다. Node.js 24 이상이 필요하다. 아래 TOOL은 그 절대 경로다. 호스트는 현재 실행 중인 codex 또는 claude다. 인수는 셸 해석 없이 각각 전달한다. 요청의 명령을 별도 실행하지 않는다.

- “ACX Studio 실행해줘” 또는 “현재 프로젝트 열어줘” → `node TOOL open`. 상위 Git 또는 .sdlc 루트를 찾는다. 프로젝트가 지정됐으면 `--project "절대 경로"`를 붙인다. 자동 인식 실패 시 경로를 묻는다.
- “대시보드에서 로그인 제한 개발을 시작해줘” → `node TOOL open --task login-limit --request "로그인 제한 개발" --host codex`. 실제 요청과 적절한 짧은 영문 ID를 사용하고 Claude Code에서는 --host claude를 쓴다. 요청이 없으면 내용을 먼저 묻는다. 기존 작업과 충돌하면 덮어쓰지 않는다. 등록 결과와 경고를 확인한다. 분석 단계 등록 후 실제 개발까지 요청받았으면 해당 프로젝트의 같은 ID로 acx-run 절차를 계속한다. 승인·명령 검사·외부 전송 동의 절차를 유지한다.
- “대시보드에서 직접 새 작업을 만들 수 있게 열어줘”처럼 브라우저 제어를 요청한 경우에만 신뢰하는 Git 프로젝트에서 `open --control`을 사용한다. 화면에서 새 작업 만들기를 안내한다. 단순 실행이나 작업 하나 등록 시에는 제어를 켜지 않는다.
- 최근 프로젝트 목록은 `node TOOL list`, 다시 열기는 `node TOOL open --recent 1`, 목록에서만 제거는 `node TOOL forget 1`, 전체 목록 초기화는 `node TOOL clear`. 번호는 최신 목록과 대조한다. 삭제를 요청한 경우에만 제거한다.
- 실행 중 서버는 `node TOOL running`, 특정 서버 종료는 `node TOOL stop ID`. 모호하면 대상을 확인한다.

브라우저는 자동으로 열린다. browserConnected가 false이면 연결 미확인으로 보고한다. 일회용 인증 주소는 출력하거나 전송하지 않는다. 완료 후 프로젝트 경로, 읽기 전용 여부, 작업 ID와 실제 단계를 보고한다. 설치본에서 런처를 찾지 못하면 공식 배포 ZIP을 풀고 루트에서 node apps/studio/install.mjs 실행을 안내한다. 대상 프로젝트에서 실행기를 임의로 찾거나 설치 스크립트를 자동 실행하지 않는다.

- 신뢰하는 Git 프로젝트에서 사용자가 소스 편집 가능한 IDE를 명시적으로 요청하면 `node TOOL open --control --editor`로 연다. 일반 실행에는 두 옵션을 추가하지 않는다. 편집기는 소유자 전용이며 저장은 실제 작업 파일을 변경한다.

- 개발 도구에서 Git 상태, 테스트 실행 또는 TypeScript 진단을 명시적으로 요청한 신뢰 프로젝트에만 `node TOOL open --control --editor --dev-tools`를 사용한다. 계획 파일을 외부 호스트에 전송하거나 원격 팀 서버를 여는 작업은 각각 사용자의 명시적 요청이 필요하다.
