# ACX Studio

**1.0.1** · Windows · Node.js 24 · Git

Claude Code와 Codex가 함께 쓰는 로컬 개발 환경입니다. 저장소별 요구사항, 설계, 작업, 테스트 증거와 에이전트 인계를 한 화면에서 확인할 수 있습니다.

대시보드 상단에서 실패 테스트와 누락 문서로 바로 이동하고, Ctrl+K로 필요한 기능을 찾을 수 있습니다. 맞춤 설정에서 빠른 실행, 지표, 색상과 정보 밀도를 선택하세요.

## 시작하기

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
