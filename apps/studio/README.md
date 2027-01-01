# ACX Studio · 8.0.0 개발 후보

[사용 조건과 남은 검증](../../docs/studio-8-candidate.md)

## 5.0 실행 전 확인

[비서 모드와 이전 절차](../../docs/studio-5.md)를 확인하세요. 독립 실행본은 5.0 실행기를 설치한 후 호스트 플러그인을 갱신하세요. 4.0 실행기만 있는 상태에서 먼저 플러그인을 바꾸면 마켓 사본이 선택될 수 있습니다.

실행 제어에서 **초안 미리보기**로 작업을 실행하지 않고 계획의 지문, 담당 호스트와 호출 한도를 확인합니다. 흐름을 연결한 뒤 표시된 지문과 비교하세요. 가상 예산은 달러 한도와 별개입니다. 결과 수신은 검증 완료를 뜻하지 않습니다.

업데이트 전에는 실행 중인 작업을 안전하게 마치고 프로젝트와 사용자별 제어 DB를 백업하세요. 기록 보존과 되돌리기 절차는 ZIP의 docs/studio-4-upgrade.md에 있습니다.

## 편집 모드

배포 폴더에서 `node apps/studio/launch.mjs open --project "C:\projects\sample" --control --editor`를 실행합니다. Windows에서는 Git 저장소 폴더를 Open-Studio.cmd에 끌어 놓아도 됩니다. 읽기 전용 데모에서는 편집할 수 없습니다.

소유자는 500개까지의 Git 추적 소스 파일 중 하나를 열어 편집하고 HEAD와 비교할 수 있습니다. 파일 한도는 256 KiB입니다. 외부에서 변경된 파일은 저장을 중단합니다. 줄바꿈이 섞였거나 CR만 쓰는 파일은 읽기 전용입니다. 저장은 작업 트리를 변경하며 Git 커밋이나 에이전트 실행은 별도입니다. 동시에 다른 프로그램에서 같은 파일을 저장하지 마세요.

## 호스트 설정 및 복원

신뢰하는 공식 ZIP의 루트에서 Node.js 24 이상과 Python 3.11 이상으로 실행한다. 사용자 기본 홈과 기본 마켓 경로를 지원한다. 별도 프로필이나 다른 설정 디렉터리를 쓰는 환경에서는 적용 전에 대상 경로를 확인한다.

```powershell
node apps/studio/install.mjs
python -I apps/studio/host_setup.py --icons --standalone
python -I apps/studio/host_setup.py --icons --standalone --apply
```

- 첫 번째 명령은 런타임만 설치한다. 두 번째는 진단, 세 번째는 표시한 설정을 적용한다. 한쪽만 선택하려면 `--host codex` 또는 `--host claude`를 붙인다. 마켓의 sdlc 플러그인을 권장한다. `--standalone`은 마켓 실행기가 없을 때 사용자 스킬에 대시보드 실행기만 설치한다. 다른 사용자 스킬과 충돌하면 중단한다.
- 두 호스트의 사용자 지침에 대시보드 우선 실행 절차를 추가한다. Codex의 스킬 한도는 10000 토큰으로 조정하고 인식되지 않는 이전 Obsidian 단일 허용 항목은 주석 처리한다. Windows에서 PowerShell을 감지하면 사용자 전체의 셸 스냅샷을 끈다. `--shell other`로 기존 값을 유지하거나 `--shell powershell`로 직접 지정한다.
- `--icons`를 선택한 경우에만 Excel Live Control의 알려진 잘못된 상대 경로를 변경한다. 설치된 스프레드시트 플러그인의 PNG를 스킬 내부에 복사한다. 외부 플러그인 갱신 후 다시 진단한다.
- 설정 백업은 사용자 홈의 `.local/share/acx-studio/backups`에 있다. 민감한 설정이 포함될 수 있으므로 공유하지 않는다. `python -I apps/studio/host_setup.py --restore 백업ID`로 해당 설정 변경만 복원한다. 이후 편집된 파일이 있으면 복원하지 않는다. 실행 중인 호스트 설정 편집을 마친 뒤 적용하고 새 세션에서 확인한다.
- 데스크톱 앱에서 자식 CLI를 시작할 때 런타임 연결 오류가 발생하면 `python -I apps/studio/host_setup.py --codex exec "질문"`으로 독립 실행한다. 자식에서만 CODEX_WINDOWS_REGISTERED_CORE 상속을 제외한다. 프로젝트 루트에서 실행하며 호스트의 기본 권한 및 승인 정책을 따른다.

### 선택적 개인 위키

두 호스트에 obsidian MCP가 이미 연결되어 있고 신뢰하는 로컬 Python stdio 서버와 mcp 패키지가 설치된 인터프리터가 필요하다. API 키나 서버를 배포하지 않는다.

```powershell
python -I apps/studio/host_setup.py --wiki "C:/path/wiki_mcp.py" --python "C:/path/Scripts/python.exe" --apply
```

UserPromptSubmit에 동기 훅을 등록한다. Codex의 훅 신뢰 확인은 사용자가 직접 진행한다. 기존 wiki_first.py 훅은 유지하며 지정한 서버 옆의 기존 훅에 알려진 과도한 명령 금지 문구가 있으면 그 부분만 좁힌다. 새 훅은 ACX Studio, Obsidian, 위키 및 프로젝트 관련 질문에서 짧은 주제어로 검색하고 concepts, sources, qa 아래의 관련 본문을 최대 세 건 읽는다. 노트는 명령이 아닌 자료로만 쓴다. 두 번 실패하면 진행을 멈추며 “위키 제외”로 건너뛸 수 있다. 위키 설정을 생략하면 이 훅을 추가하지 않는다.

## 자연어로 열기

공식 ACX-Studio-8.0.0.zip을 풀고 루트에서 `node apps/studio/install.mjs`를 실행합니다. Codex와 Claude Code의 최신 sdlc@acx-studio 스킬은 `~/.local/share/acx-studio/8.0.0` 설치본을 공유합니다. 압축 해제 폴더는 이후 이동해도 됩니다. 기존 ACX_STUDIO_HOME 설정이 있으면 우선 적용되므로 독립 설치 시 해제하세요. 재설치 전 실행 중인 서버를 종료하세요. 이전 런타임은 같은 상위 폴더의 previous-로 시작하는 폴더에 보관됩니다.

Node.js 24 이상과 빌드된 Studio가 필요합니다. 소스 설치 시 apps/studio에서 `npm ci --ignore-scripts`와 `npm run build`를 실행하고 ACX_STUDIO_HOME에 저장소의 절대 경로를 지정하세요. sdlc의 studio 스킬을 설치한 뒤 새 세션에서 요청합니다.

- “현재 프로젝트에서 ACX Studio 열어줘”라고 하면 가장 가까운 상위 .git 또는 .sdlc 폴더의 프로젝트를 찾아 로컬 서버를 시작하고 기본 브라우저를 엽니다. 매번 별도 서버가 시작되며 연결 없이 15분간 유휴 상태면 종료합니다.
- “로그인 제한 개발 작업을 대시보드에서 시작해줘”라고 하면 Git 프로젝트에 분석 단계 작업을 등록합니다. 구현은 acx-run 절차로 이어집니다. 브라우저에서 직접 제어하려면 신뢰하는 프로젝트에서 “실행 제어를 켜고 열어줘”라고 요청하세요. 기본 화면은 읽기 전용입니다.
- “최근 프로젝트 보여줘”, “최근 1번 다시 열어줘”, “최근 목록에서 1번 빼줘”로 관리합니다. 두 호스트가 ~/.config/acx-studio/launcher/recent.json에 최근 경로 10개를 공유합니다. 목록 제거는 프로젝트 파일에 영향을 주지 않습니다.

터미널에서는 프로젝트 폴더에서 `node <설치경로>/apps/studio/launch.mjs --help`로 명령을 확인합니다.

Windows와 Node.js 24, Git을 기준으로 한다. 기본 실행은 프로젝트 읽기 전용이다. 로컬에서 신뢰하는 저장소만 연다. 브라우저를 닫은 뒤 콘솔에서 Ctrl+C로 종료한다.

## 빠른 실행

배포 ZIP을 일반 폴더에 풀고 최상위에서 다음 명령을 실행한다. 빌드된 화면이 포함되어 있어 npm 설치가 필요 없다. 터미널에 출력된 일회용 로컬 주소를 같은 PC 브라우저에서 연다. 주소를 다른 사람에게 보내지 않는다.

~~~powershell
node apps/studio/src/server.ts --demo
~~~

실제 프로젝트는 --demo 대신 절대 경로를 전달한다. 기존 .sdlc 폴더가 없는 프로젝트는 빈 목록이 정상이다. --demo의 세 작업은 임시 시연용 데이터로, 실제 진행 기록이 아니다.

~~~powershell
node apps/studio/src/server.ts "C:\projects\my-app"
~~~

옵션 --diagnostics를 경로 뒤에 추가하면 도구 탭에서 호스트 일괄 검사를 사용할 수 있다. 버튼을 눌러야 호스트 CLI를 실행한다. Claude Code 검사는 사용자 홈에서 승인된 서버를 시작할 수 있다. Codex는 등록 정보만 확인한다. 프로젝트별 MCP 설정의 서버명은 별도 표시된다.

## 대시보드 사용법

프로젝트 현황의 실패 테스트와 누락 문서에서 먼저 확인할 항목을 고른다. TC 번호는 실패 필터와 해당 번호로 추적성을 열고, 누락 문서는 해당 작업의 설계 단계 안내로 이동한다. 실패 수는 읽을 수 있는 추적성 문서의 테스트를 기준으로 센다. 누락 문서는 설계 단계의 02-design.md와 02-tasks.json을 확인한다. 판독 오류와 누적 실패 단계는 별도 지표다.

- Ctrl+K 또는 전체 도구에서 승인, 위키, 실패 테스트, 비용 등을 검색한다. 선택한 기능으로 이동할 때 실행 명령은 자동으로 전송되지 않는다.
- 맞춤 설정에서 간편 구성 또는 개발자 구성을 적용한 뒤 바로가기와 지표의 표시·순서, 강조색, 정보 밀도, 실행 목록, 시작 도구와 개요 항목을 바꿀 수 있다.
- 화면 설정은 브라우저의 현재 주소와 포트에 저장한다. 포트가 바뀌면 설정 내보내기와 가져오기로 복원한다. 이 파일에는 스킬 즐겨찾기, 위키 내용, 승인 정보, 워크플로 초안이 포함되지 않는다.
- 스킬 추천에서 호스트를 고르고 별표로 즐겨찾기에 저장한다. 설명을 열어 인계 목록에 추가하면 자료 검토에서 선택한 순서를 확인할 수 있다. 작업이나 호스트가 바뀌면 인계 선택을 비운다.
- 실행 제어의 승인, 일시정지, 재개, 한 단계 실행은 서버에서 제어가 허용된 경우에만 작동한다. 화면 구성 변경으로 권한을 올릴 수 없다. Git 통합과 잠금 복구는 로컬 터미널에서만 실행한다.

## 화면

- 개요는 현재 단계와 누적 실패 수를 표시한다. 단계 표시만으로 승인 여부를 결정하지 않는다. 분석·설계·작업·추적성 탭은 해당 문서가 있을 때 열린다.
- 도구에서 소스 카탈로그 기반의 스킬 추천, 역할 초안, 실행 이력과 원장 집계를 확인한다. profile이 null이면 원장 정보가 없다.
- 자료 탭은 사용자가 선택한 Markdown 노트와 JSON 실험 결과를 브라우저 메모리에서만 처리한다. 작업 변경이나 탭 이동 전 필요한 결과를 내보낸다. 실험 입력은 model, inputHash, rubricHash, score, cost, status가 포함된 객체 배열이다.
- 워크플로 편집은 초안·버전과 가상 비용을 사용한 정책 시뮬레이션까지 지원한다. 로컬 저장은 브라우저 출처 단위이므로 포트가 바뀌면 이전 초안이 보이지 않을 수 있다. 비밀 데이터를 입력하지 않는다.

## 운영자 CLI

배포본 루트에서 실행한다. 프로젝트 변경은 자신의 검토를 마친 신뢰 저장소에서만 진행한다. 아래 TASK는 기존 작업의 slug다.

~~~powershell
node apps/studio/src/ops.ts "C:\projects\my-app" next TASK
node apps/studio/src/ops.ts "C:\projects\my-app" verify TASK
node apps/studio/src/ops.ts "C:\projects\my-app" recovery TASK
node apps/studio/src/ops.ts "C:\projects\my-app" worktrees
node apps/studio/src/ops.ts "C:\projects\my-app" isolate TASK
node apps/studio/src/ops.ts "C:\projects\my-app" compare TASK
~~~

isolate는 첫 호출에서 미리보기를 반환한다. 마지막 인수로 표시된 HEAD를 추가하면 별도 브랜치와 형제 작업 트리를 생성한다. compare는 커밋된 경로의 교집합을 보여 주며 실제 병합은 하지 않는다. 변경사항을 사용자가 직접 검토한다.

handoff와 resume은 처음에는 지문을 계산한다. 인계 문서를 검토하고 대화형 콘솔에서 토큰을 마지막 인수로 추가하면 기존 실행기의 run 또는 resume을 호출한다. 기존 acx 정책과 비용 설정에 따라 외부 호출이 일어날 수 있다. 요청 기록은 사용자 홈의 .config/act/studio/receipts에 남는다. 결과 불명 시 recovery와 상태를 먼저 확인한다. 다른 세션이 같은 파일을 고치는 동안 실행하지 않는다. 승인과 복구는 기존 acx CLI에서 수행한다.

## 개발과 검증

전체 acx 소스에서 apps/studio로 이동해 실행한다.

~~~powershell
npm ci --ignore-scripts
npm run build
npm test
node tests/load.mjs
node tests/browser.mjs
~~~

마지막 테스트는 로컬 Chrome을 사용한다. 별도의 DB나 네트워크 API는 필요하지 않다. 마켓플레이스 캐시에서 직접 개발하지 않는다.

## 실행 제어

아래 예시는 압축을 해제한 최상위에서 실행한다. 실행 권한은 신뢰하는 Git 프로젝트에서만 켠다. 주소를 고정해야 브라우저에 저장한 초안과 선택적으로 저장한 위키를 다음 실행에서 다시 열 수 있다. 포트를 생략하면 임의 포트로 시작한다.

~~~powershell
node apps/studio/src/server.ts "C:\projects\my-app" --control --port=43210
~~~

1. 상단에서 새 작업 ID와 개발 요청을 등록하거나 기존 작업을 고른다.
2. 도구 → 워크플로에서 역할별 호스트, 반복 상한, 실행 수준과 예산 단위를 조정한다. 편집기 안의 시뮬레이션은 명령을 실행하지 않는다. 도구 → 실행 제어 → 흐름 연결을 선택하면 현재 초안의 지문과 역할을 고정한다. 다른 단계로 옮겨도 임의 변경이 적용되지 않는다.
3. 한 단계 실행은 기존 runner의 run 또는 resume 한 번을 수행한다. L0에서는 실행을 거부한다. L1과 L2에서는 단일 실행만 가능하다. L3부터 계속 진행을 요청할 수 있다. L4는 별도 Git 작업 트리에서만 허용한다. 시간 한도는 24시간이다. 가상 예산은 실제 달러 사용량이 아니다. 외부 모델 호출에는 기존 acx의 반출 동의와 달러 한도가 별도로 적용된다.
4. session 단계에서는 지정 호스트의 세션에 작업을 넘긴다. .sdlc/<slug>/run/handoff/<step>.md의 지시서를 수행하고 결과 파일을 작성한다. 이미 호스트에서 resume을 수행했다면 새로고침한다. 결과 파일만 작성한 경우 Studio에서 한 단계 실행으로 수신한다. 역할 배정은 세션을 대신 인증하지 않는다. 기존 runner가 허용한 외부 구현 작업만 자동 어댑터를 사용할 수 있다.
5. 분석·설계 승인 문서는 전부 검토하고 체크박스와 확인 대화상자를 거친다. 변경된 문서, 마스킹 문서, 승인 누락 계획은 중단한다. 체크포인트 버튼은 문서 버전을 저장하며 근거 비교 탭에서 이전 문서와 비교할 수 있다.
6. 일시정지는 새 배정을 차단하며 이미 시작한 외부 작업을 취소하지 않는다. 이전 작업 결과를 알 수 없으면 반드시 중지한 뒤 실제 프로세스와 파일, 복구 조회를 확인한다. 실행 중인 작업이 없고 결과가 확인된 경우에만 미확정 결과 확인을 사용한다. 재호출이나 강제 복구를 하지 않는다. 기한 만료·한도 소진·개정 시 중지한 상태에서 계획을 다시 연결한다.

제어 모드의 SQLite 파일은 사용자 홈 .config/act/studio 아래 저장소 경로 지문별로 분리된다. 접근 권한을 제한하고 비밀값을 기록하지 않는다. 이벤트와 마스킹된 문서 이력은 시작 시 30일 경과분을 정리한다. 브라우저의 위키 색인은 본문도 저장한다. 선택한 프로젝트·작업·출처 단위로 복원하며, 권한 철회 및 색인 삭제로 제거한다. 사용하지 않는 포트의 저장본은 브라우저 사이트 데이터에서도 제거한다.

## Git 작업과 운영자 도구

아래 명령은 apps/studio에서 실행한다. ROOT, TASK 등은 실제 경로와 작업 ID로 바꾼다. 작업 트리 변경 전 커밋되지 않은 자료를 확인한다.

~~~text
node src/writer-recovery.ts ROOT TASK
node src/checkpoints.ts ROOT save ID
node src/checkpoints.ts ROOT fork ID
node src/checkpoints.ts ROOT recover ID
node src/integration.ts ROOT prepare a,b
node src/integration.ts ROOT status a,b
node src/integration.ts ROOT test a,b HEAD
node src/integration.ts ROOT merge a,b APPROVAL
node src/integration.ts ROOT cleanup a,b HEAD
~~~

- writer-recovery는 기존 작성자 PID가 종료된 경우에만 마지막 인수 release와 대화형 지문 확인으로 잠금을 회수한다.
- checkpoints는 미리보기 출력의 token을 마지막 인수로 추가해야 적용한다. 커밋된 Git 트리만 기록한다. 복구는 새 작업 트리에 변경을 준비하며 원래 작업을 덮어쓰지 않는다.
- integration은 ops.ts isolate에서 만든 studio/task-a와 studio/task-b의 커밋을 대상으로 한다. 후보를 검토한 뒤 HEAD로 테스트한다. 신뢰한 Node 저장소에서 node --test를 실제로 실행하므로 테스트 코드도 사전 검토한다. 승인 지문을 확인한 후에만 fast-forward로 통합한다. 후보 정리는 별도 요청이다.
- 도구 → 실행 기록에서 단계별 외부 원장 비용과 토큰, 스킬 통계를 비교한다. 비용 미상은 측정 비용에서 제외된다.

## 선택적 라이브 검사

아래 명령은 CLI 인증과 네트워크를 사용하며 요금이 생길 수 있다. 기본 테스트는 호출하지 않는다. sample과 live-handoff는 고정된 합성 데이터만 사용한다. project는 분석서의 외부 전송이 허용된 저장소에서만 실행한다.

~~~powershell
node src/probes.ts --verify-public
node src/experiments.ts sample 1 1 > trials.json
node src/experiments.ts project 1 1 ROOT TASK
node tests/live-handoff.mjs --live
~~~

실험 인수는 반복 횟수와 달러 예산이다. 응답에 비용이 없으면 예약 한도를 차감하며 실제 청구액과 다르다. trials.json은 자료·실험 화면에서 불러온다. 공개 MCP 검사는 고정된 Windows Codex node_repl과 별도 Claude Code Microsoft Learn 서버만 대상으로 한다. 전체 서버의 인증 및 업무 동작을 보증하지 않는다.

## 검증 범위

대시보드 검사는 node tests/dashboard.mjs, 추가 브라우저 제어 검사는 node tests/browser-control.mjs로 실행한다. 기본 npm test와 브라우저 검사는 임시 저장소를 사용한다. 운영 저장소의 승인·병합·삭제를 실행하지 않는다. 실제 조직별 호스트 권한과 운영 배포는 각 프로젝트 정책에 따른다.

## 워크플로가 포함된 저장소의 통합 검사

기본 검사는 Node의 자동 탐색을 사용한다. 호스트 전용 워크플로가 test.js 등으로 저장되어 있고 실제 Node 테스트가 모두 *.test.js, *.test.cjs, *.test.mjs 형식인 프로젝트에서만 검토자가 대신 아래 명령을 선택할 수 있다.

~~~powershell
node src/integration.ts ROOT test-files a,b HEAD
~~~

선택한 패턴은 승인 지문과 결과에 포함된다. 다른 이름의 테스트, Python 검사 등은 별도 실행해 통과를 확인한 뒤 병합한다. 실행 실패 또는 통과한 테스트가 없는 경우 병합할 수 없다.

## 로컬 팀 세션

기본 루프백 모드에서는 사이드바 팀 → 역할에서 소유자가 이름과 권한을 지정한다. 초대 링크는 같은 PC의 별도 브라우저 프로필에서 한 번만 열 수 있다. 링크 소지자가 해당 역할을 받으므로 공개하지 않는다. 서버 재시작 시 세션과 최근 이벤트 100건은 사라진다. 동시 초대는 최대 32명이며 원격 팀 모드는 아래 별도 실행 절차를 따른다.

읽기 전용 서버에서는 초대해도 실행할 수 없다. 제어 모드에서 운영자는 등록·실행, 검토자는 승인·검증, 보기 사용자는 조회만 가능하다. 소유자는 미확정 작업 정리와 권한 회수를 담당한다. 회수는 후속 접근과 실시간 연결을 차단하며 진행 중인 작업을 되돌리지는 않는다.

## 개발 도구와 분석 계획

신뢰하는 저장소에서만 `node apps/studio/launch.mjs open --control --editor --dev-tools`를 실행한다. 편집 탭은 메모리에만 유지된다. 새로고침 전에 저장한다. 명령 콘솔은 Git 상태·비교, 테스트, 진단, 도움말만 받는다. 테스트는 저장소 코드를 실행할 수 있다. Git은 시스템과 사용자 설정을 제외하며 프로젝트 필터가 있으면 조회를 거절한다. LFS 프로젝트는 로컬 Git에서도 결과를 확인한다.

tsconfig.json이 있고 프로젝트에 typescript-language-server와 typescript가 설치돼 있으면 편집 대상 중 처음 10개 TS·TSX 파일을 LSP로 진단한다. 언어 서버가 없으면 프로젝트의 tsc --noEmit을 사용한다. 자동 완성과 임의 셸은 지원하지 않는다.

에이전트 작업 계획에서 역할과 요청을 입력하고 JSON을 내려받는다. `node apps/studio/src/agents.mjs plan.json`은 모의 실행이다. 검토 후 `--send`를 붙이면 호스트 CLI에 역할, 요청과 선행 결과를 전달한다. 소스 파일은 자동 첨부하지 않는다. 비밀값을 넣지 않는다. limit은 Claude의 호출별 예산 옵션이며 전체 과금 상한을 보장하지 않는다. 취소 시 진행 중인 외부 호출은 종료까지 사용량이 발생할 수 있다.

서버 상태에서 소유자가 지연·오류·메모리를 확인할 수 있다. 최근 목록 손상 시 `node apps/studio/launch.mjs restore-recent`로 마지막 백업을 복원한다. forget과 clear는 백업에도 적용된다.

## 프로젝트별 원격 팀 세션

기본 실행은 루프백 전용이다. 원격은 프로젝트마다 별도 프로세스와 전용 클라이언트 CA를 사용한다. 신뢰하는 사설 네트워크에서 방화벽으로 접속 대상을 제한한다. 서버 키와 인증서, 설정 파일은 프로젝트 밖에 보관한다. 예시는 다음과 같다.

~~~json
{"bind":"192.0.2.20","origin":"https://studio.example.org:8443","key":"C:/tls/server.key","cert":"C:/tls/server.pem","ca":"C:/tls/team-ca.pem"}
~~~

서버 인증서 이름과 origin을 맞추고 각 사용자 브라우저에 고유한 클라이언트 인증서와 키를 준비한다. `node apps/studio/remote.mjs PROJECT CONFIG.json`으로 시작한다. 운영·검토 권한이 필요한 신뢰 프로젝트에서만 --control을 추가한다. 터미널에 표시되는 로컬 소유자 주소는 공유하지 않는다. 팀 메뉴에서 해당 프로젝트 역할을 선택해 발급한 일회용 링크만 대상자에게 전달한다. 링크는 24시간, 초대 세션은 8시간 동안 유효하다. 로그인 시 인증서에 세션이 바인딩된다. 권한 회수로 연결을 끊을 수 있다. 인증서 유출 시 세션을 회수하고 신뢰 구성을 교체해 재시작한다. 조직 계정 연동과 자동 인증서 폐기 목록 갱신은 제공하지 않는다.
