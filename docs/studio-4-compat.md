# ACX Studio 4.0.0 개발·출시 계획

**계획안 · 구현 전**　|　기준 [v3.0.0-r2 · d3be07c](https://github.com/myjun0731/acx-studio/tree/d3be07c2f831fad00cee1af4cf8c1736bc7db2bc)　|　목표 4.0.0

## 1. 제품 목표와 범위

기존 사용자가 같은 명령과 권한으로 프로젝트를 열고, 진행 중인 작업을 그대로 이어 가며, 중단 원인과 다음 행동을 화면에서 판단할 수 있게 한다. 기존 기능 삭제, 강제 데이터 변환, 외부 전송 범위 확대, 자동 승인, 실행 단계 추가는 이번 계획에서 제외한다. 아래 일정과 신규 화면은 제안이며 구현 착수와 배포는 별도 결정이다.

| 사용자 상황 | 4.0에서 제공할 변화 | 완료 판정 |
|---|---|---|
| 실행 전 비용·권한이 불명확함 | 기존 시뮬레이션에서 다음 단계, 담당 호스트, 승인 여부, 남은 횟수·가상 예산·실제 비용 제한, 차단 이유를 함께 표시 | 미리보기 전후 프로젝트·실행 기록·외부 호출 수 변화 0. 실행 직전 다시 검증 |
| 실패·거부·대기를 구분하기 어려움 | 작업 상세에 원인, 마지막 확정 단계, 근거와 허용된 다음 행동을 표시 | 대기 중 재실행 방지. 정책 거부는 충족 조건 안내. 민감한 원문 노출 0 |
| 중단 뒤 다른 호스트에서 이어받음 | 인계 화면에 작업·개정·단계·호스트·결과 수신 상태를 표시하고 복구 전후 차이를 제시 | 양방향 전환에서 완료한 단계 재실행 0. 잘못된 결과는 격리하고 원본 보존 |
| 업데이트 뒤 설정이 바뀔까 우려됨 | 설치 전 양쪽 호스트별 런타임·스킬·설정 차이와 복원 가능 여부를 표시 | 진단만으로 설정 변경 0. 부분 설치 실패 후 기존 진입점과 사용자 수정 유지 |

## 2. 기존 기능 보존 명세

아래는 기능군별 최소 검수 목록이다. 1주차에 실제 메뉴·단축키·CLI 옵션·HTTP 경로·이벤트·권한·플러그인별 스킬을 개별 행으로 펼친다. 각 행에 기준 동작, 입력, 기대 출력, 금지된 부작용, 양쪽 호스트 적용 여부, 테스트 ID와 증거 경로를 기록한다. 미분류 항목이 있으면 개발 단계로 넘어가지 않는다. 신규 기능은 별도 열에 기록한다.

| ID | 유지할 동작과 경계 | 기존 검사 또는 추가할 비교 시나리오 |
|---|---|---|
| F01 | 자연어 실행, 상위 프로젝트 탐색, 기본 브라우저 연결, 분석만 등록, 최근 10개 공유·제거·복구, 유휴 종료, 데모 | launcher.mjs, recent.test.mjs. 두 호스트에서 등록 1회와 구현 0회 확인 |
| F02 | 현행 대시보드 디자인·상태 우선순위, Ctrl+K, 빠른 실행·색상·밀도·위젯, 실패 테스트와 누락 문서 이동 | dashboard.mjs, browser.mjs. 기존 주소·화면 폭·키보드 경로 비교 |
| F03 | 문서·추적·근거 비교, 체크포인트, 버전 이력, 비용·사용량, 캐시, SSE 재연결 | observer, reconnect, checkpoints 검사. 역순 응답과 손상된 문서에서도 나머지 작업 조회 |
| F04 | 분석→설계→구현→테스트→리뷰→보고→완료, 승인·반려·재검토, 반복·되감기, 품질·테스트 게이트 | runner의 contract, state, transitions, gate. 기존 실패도 동일하게 차단 |
| F05 | 작업 생성·계획 연결·일시정지·재개·승인·검증·복구·단계 실행·계속·체크포인트·미확정 처리 | control, browser-control, resilience. 중복 요청·낡은 화면·동시 승인 중 한 번만 반영 |
| F06 | 워크플로 편집·시뮬레이션, 역할·계획 고정, L0 거부, L1/2 단일, L3 이상 계속, L4 별도 작업 트리, 24시간 한도 | 각 실행 수준의 허용·거부 쌍과 변경 후 재연결 검증 |
| F07 | 역할별 병렬 분석·의존성·실패 전파, 세션 인계, 외부 작업 적용·롤백, 실험·프로파일·진단 | orchestrate, experiments, probes, runner job/cross. 병렬 순서가 달라도 결과 중복 0 |
| F08 | RunGuard, 정책·마스킹·반출 동의, 가상 예산과 실제 달러 한도, 파일·링크 경계 | export-policy, hooks studio, controls. 거부 시 외부 호출·쓰기 0 |
| F09 | 소유자 선택형 편집, 파일 트리·탭 초안·검색·강조·HEAD 비교·저장 충돌 | browser-editor, editor. 같은 origin에서 초안 유지, 다른 사용자의 수정 덮어쓰기 0 |
| F10 | 별도 선택형 개발 도구, Git 상태·비교, 고정 테스트, TypeScript 진단·LSP, 출력·시간 제한 | dev-access, devtools, devtools-web. 종료 후 테스트용 자식 프로세스 0 |
| F11 | 로컬·원격 프로젝트별 역할, 로컬 소유자, mTLS, 일회용 초대 24시간·세션 8시간, 권한 회수 | team, team-session, remote. 인증서·프로젝트 불일치 거부, 회수 즉시 스트림 종료 |
| F12 | 서버 상태·지연·오류·메모리·정적 캐시, 대량 프로젝트 탐색, 장애 복구 | metrics, load.mjs, server, writer-recovery. 동일 부하에서 기준 비교 |
| F13 | 선택형 개인 지식 연동의 제외 표현, 순위·부분 재시도·중복 방지, 기존 사용자 설정 | 합성 자료와 모의 응답으로만 검증. 제외 요청 시 조회 0건. 실제 볼트 사용 금지 |
| F14 | 원본 플러그인 24개·스킬 262개, Codex 21개·222개, 전용 훅·워크플로·오버레이·명령·에이전트 | 개수와 함께 이름·경로·호스트·호출 방법·결과 비교. 기존 전용 기능의 지원 범위 유지 |
| F15 | 마켓·독립 실행기, Windows 시작 파일, 호스트별 진단·적용·백업·복원, 기존 설정 및 하위 경로 | host_setup_test.py, launcher, release_drill. 빈 홈·기존 홈·부분 갱신·사용자 수정 충돌 |
| F16 | 운영자 CLI의 작업 트리 격리, 체크포인트 저장·분기·복구, 통합 준비·검사·승인·정리, 작성 잠금 회수 | integration, operations, writer-recovery. 원래 트리 불변, 승인 지문 불일치 거부, 정리는 별도 요청 |
| F17 | 스킬·MCP 목록, 즐겨찾기·인계 선택·호스트 필터, 도구 탭 순서, 원장·토큰·스킬 통계 | 기존 저장 키와 링크 복원. 비용 미상은 0으로 합산하지 않음 |


## Baseline contract

Reference d3be07c, CI run 52676999747. Rows inherit the expectations and prohibited effects of their F group. Compare public inputs in isolated projects. Preserve CLI codes 0/1/2/3 (success/error/refusal/wait), v1 JSON, snapshot SSE and state/1. A 300 s timeout may leave a 30 min command running. Never retry uncertain writes. Stop all writers and back up before opening the database, including on downgrade. Test 3→4→3→4 with new work preserved. No change to consent, budget or command checks.
