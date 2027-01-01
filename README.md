# ACX Studio

**8.0.0 개발 후보** · [검증 범위와 제약](docs/studio-8-candidate.md) · Windows · Node.js 24 · Git

Claude Code와 Codex가 함께 쓰는 로컬 개발 환경입니다. 저장소별 요구사항, 설계, 작업, 테스트 증거와 에이전트 인계를 한 화면에서 확인할 수 있습니다.

대시보드 상단에서 실패 테스트와 누락 문서로 바로 이동하고, Ctrl+K로 필요한 기능을 찾을 수 있습니다. 맞춤 설정에서 빠른 실행, 지표, 색상과 정보 밀도를 선택하세요.

프로젝트별 원격 팀 세션과 개발 도구는 선택 기능입니다. [설정과 사용 범위](apps/studio/README.md)를 먼저 확인하세요.

[5.0 비서 모드와 운영 안내](docs/studio-5.md) · [4.0 업그레이드·복구 안내](docs/studio-4-upgrade.md) · [변경 기록](CHANGELOG.md)

## 시작하기

[변경 기록](CHANGELOG.md) · [검증 절차](docs/studio-validation.md) · [설치 및 운영](apps/studio/README.md)

### 로컬 IDE

배포 ZIP을 풀고 신뢰하는 Git 프로젝트의 최상위 폴더를 `Open-Studio.cmd` 위에 놓으세요. 편집 및 실행 제어를 허용하는지 확인한 후 기본 브라우저를 엽니다. 프로젝트 경로를 명시해 직접 실행할 수도 있습니다.

```powershell
node apps/studio/launch.mjs open --project "C:\projects\sample" --control --editor
```

왼쪽 파일 목록에서 코드를 열고 **HEAD 비교**로 변경 내용을 확인한 뒤 Ctrl+S로 작업 파일을 저장합니다. 프로젝트 현황에서 새 작업을 등록하고 워크플로와 실행 제어를 열어 분석부터 보고까지 진행합니다. 편집에는 모델 구독이 필요하지 않습니다. 에이전트 호출에는 해당 호스트 설치와 로그인이 필요합니다.

기본 실행은 읽기 전용입니다. `--control`은 실행 제어를 허용하고 `--editor`는 소유자에게 소스 쓰기 권한도 부여합니다. Git에 커밋된 허용 형식의 UTF-8 파일만 지원하며 목록은 500개, 파일은 256 KiB로 제한됩니다. 저장 전 변경 충돌을 검사합니다. 외부 편집기와 동시에 저장하지 마세요. 파일 교체 시 별도 ACL이나 확장 속성은 유지되지 않을 수 있습니다.

### 데모

릴리스 ZIP에서 Start-Demo.cmd를 열면 예제 작업이 준비됩니다. 터미널에 표시된 일회용 주소를 같은 PC 브라우저에서 여세요. 소스 체크아웃에서는 아래 명령으로 화면을 빌드합니다.

```powershell
cd apps/studio
npm ci --ignore-scripts
npm run build
npm start -- --demo
```

실제 프로젝트를 읽기 전용으로 열려면 --demo 대신 Git 루트의 절대 경로를 입력합니다. 신뢰하는 프로젝트에서만 --control로 승인과 실행을 활성화하세요.

## 기능

| 작업 | 제공 기능 |
|---|---|
| 진행 확인 | 실시간 대시보드, 요구사항·테스트 추적, 개정 비교 |
| 작업 준비 | 호스트별 스킬 추천, 컨텍스트 묶음 검증, 위키 색인 |
| 실행 관리 | 역할 배정, 워크플로 편집, 분석·설계 승인, 중단·재개 |
| 병렬 개발 | Git 작업 트리 분리, 충돌 확인, 회귀 검사와 승인 병합 |
| 품질 관리 | 실행 이력, Git 복구 후보, 비용 비교, 모델 실험과 MCP 진단 |

세션에 위임한 작업은 해당 호스트에서 처리합니다. 외부 전송은 저장소 정책과 명시적 동의가 필요합니다. 실행 권한과 실제 비용 한도는 시뮬레이션 설정과 구분됩니다.

[실행 및 운영 가이드](apps/studio/README.md) · [플러그인 목록](.claude-plugin/marketplace.json) · [라이선스](LICENSE) · [출처](NOTICE.md)

마켓 식별자는 `acx-studio`입니다. Claude Code는 `claude plugin marketplace add myjun0731/acx-studio` 후 `claude plugin install allinone@acx-studio`로 설치합니다. Codex는 `codex plugin marketplace add https://github.com/myjun0731/acx-studio.git` 후 필요한 플러그인을 `codex plugin add core@acx-studio`처럼 추가합니다.

기존 `acx`와 등록 및 캐시 경로가 분리됩니다. 스킬 이름이 같은 플러그인은 한쪽만 활성화하세요. 프로젝트 작업 상태와 기존 위키 설정은 유지됩니다.

선택형 개인 위키 훅은 양쪽 호스트의 재설치나 로컬 IDE의 소스 편집처럼 프로젝트명을 생략한 요청도 인식합니다. 사전 조회는 제목 관련도를 기준으로 중복을 제거한 뒤 최대 3건만 읽습니다. 개인정보·API 키 등 민감한 제목을 제외하지만 본문을 검사하거나 다른 도구의 접근을 제한하지는 않습니다. 조회를 원하지 않으면 요청에 ‘위키 제외’를 명시하세요. 별도로 관리하는 사용자 훅은 재설치 시 유지됩니다.
