# docs

ACX Studio 1.0.0

문서 역할 플러그인: 문서 거버넌스, 결정 맥락(ADR 작성은 arch), 지식 관리, 모듈 거버넌스, 성장 기록, 코드 투어를 맡는다

## 스킬

- [code-tour](skills/code-tour/SKILL.md)
- [context-and-decisions](skills/context-and-decisions/SKILL.md)
- [docs-governance](skills/docs-governance/SKILL.md)
- [growth-log](skills/growth-log/SKILL.md)
- [knowledge-ops](skills/knowledge-ops/SKILL.md)
- [living-docs-governance](skills/living-docs-governance/SKILL.md)
- [module-governance](skills/module-governance/SKILL.md)
- [wiki-ask](skills/wiki-ask/SKILL.md)
- [wiki-ingest](skills/wiki-ingest/SKILL.md)
- [wiki-link](skills/wiki-link/SKILL.md)
- [wiki-setup](skills/wiki-setup/SKILL.md)

## 문서 모드

Codex와 Claude Code에서 wiki-setup에 “이 프로젝트의 문서 모드를 local로 설정해 줘”라고 요청한다. wiki-ask, wiki-ingest, wiki-link가 같은 설정을 사용한다.

| 모드 | 읽기 | 기본 저장 위치 |
|---|---|---|
| auto (기본) | 연결된 Obsidian MCP → 로컬 볼트 → 프로젝트 순으로 첫 사용 가능 위치 | 선택한 위치 |
| local | 프로젝트 docs/ | docs/ |
| wiki | MCP 또는 로컬 볼트 | 연결이 없으면 중단 후 설정 안내 |
| hybrid | 프로젝트와 사용 가능한 위키 | docs/에 저장하고 요청한 내용만 위키에도 반영 |

개인 위키가 없어도 프로젝트 루트에서 다음 명령으로 시작할 수 있다. TOOL은 플러그인의 skills/wiki-setup/scripts/docs_mode.py 절대 경로다. Python 3.9 이상을 사용한다.

```sh
python -X utf8 TOOL set local
python -X utf8 TOOL init
echo "First note" | python -X utf8 TOOL add welcome
python -X utf8 TOOL search First
python -X utf8 TOOL check
```

일회성 --mode, 환경변수 ACX_DOCS_MODE, 프로젝트 .acx-docs-mode, auto 순으로 적용한다. set은 프로젝트 설정만 바꾼다. 도구는 기존 동명 문서를 덮어쓰지 않는다. check는 프로젝트 안의 상대 .md 링크를 검사한다. status와 검색은 폴더를 생성하지 않는다.

MCP 연결과 위키 편집은 호스트 스킬이 담당한다. 스크립트 단독 실행은 파일 기반이며 --mcp-ready는 호스트가 실제 연결을 확인한 경우에만 전달한다. 별도 설치한 전역 훅은 스킬 실행 전에 동작하므로 local 모드로도 해제되지 않는다.

## Hybrid 이중 저장과 지속 동기화

사용자가 두 위치에 저장을 요청하고 같은 PC의 개인 볼트가 연결된 경우, 아래 절차를 개별 쓰기보다 우선한다. 프로젝트 docs/와 볼트 루트의 같은 이름 .md 한 쌍만 처리한다. 기존 노트나 다른 경로를 임의로 연결하지 않는다.

- Hybrid로 설정하고 UTF-8 본문을 표준입력으로 `python -X utf8 TOOL pair save "제목"`에 보낸다. 제목은 확장자 없이 한글·영문·숫자·공백·하이픈·밑줄만 쓴다. 새 문서 두 개를 생성하거나 연결되어 변경되지 않은 쌍을 갱신한다. 실패하면 이번 변경을 역순으로 되돌린다. 복구 미완료나 양쪽 수정 충돌은 보고하고 자동 덮어쓰지 않는다.
- 기존 두 문서의 내용이 동일하고 연결을 요청받으면 `pair link "제목"`으로 등록한다. 연결만으로 백그라운드 감시가 시작되지는 않는다.
- 동기화 요청은 `pair sync "제목"`으로 한 번 반영한다. 지속 동기화를 요청하면 `pair watch "제목" --interval 2`를 실행한다. 감시 중 한쪽의 변경이 연속 두 검사에서 같을 때 상대편에 반영한다. 프로세스가 실행 중인 동안만 동작한다. Ctrl+C 또는 --cycles 횟수로 종료한다. `pair detach "제목"`은 연결 정보만 지운다.
- 명령은 모두 위 TOOL 뒤에 붙인다. 삭제는 전파하지 않는다. 누락이나 양쪽 수정 시 감시가 중단되므로 두 사본을 확인한다. 단일 편집자의 순차 저장을 지원한다. 프로세스 강제 종료, 전원 장애, 외부 프로그램과 같은 순간의 쓰기까지 원자성을 보장하지 않는다. 해시만 사용자 홈 .config/acx-studio/hybrid에 기록한다.
- 파일 볼트가 없고 MCP만 연결된 경우 자동 복구·감시를 지원하지 않는다고 알린다. 이 기능을 요청했을 때 별도 쓰기로 대체하지 않는다. 전역 조회 훅은 별도 설정이다.
