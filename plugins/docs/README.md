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
