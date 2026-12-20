# 출처 (Attribution)

이 플러그인의 요소는 모두 분류 개편 B3 단계에서 `dev-toolkit`과 `sdlc`에서 옮겨 왔다. 옮기면서 내용은 바꾸지 않았다.
출처·변경 기록은 보내는 플러그인의 `ATTRIBUTION.md`·`THIRD_PARTY_NOTICES.md`에 적혀 있던 것을 이 파일이 이어 받는다(AC-010-2).

외부 출처는 두 곳이다. ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)와,
ECC가 각색한 Matt Pocock의 skills(https://github.com/mattpocock/skills, MIT License, © 2026 Matt Pocock)다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다.
- 재배포 시 본 표기와 아래 라이선스 원문을 유지할 것.

## ECC

ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 내재화한 요소다.

### dev-toolkit에서 옮겨 온 요소

| 요소 | 종류 | dev-toolkit 내재화 시점 |
|---|---|---|
| code-tour | 스킬 | 6차 추가(ECC 내재화 W2, 0.11.0) |
| knowledge-ops | 스킬 | 7차 추가(ECC 내재화 W5, 0.11.0) |
| living-docs-governance | 스킬 | 5차 추가(문서) |
| doc-updater | 에이전트 | 5차 추가(문서) |

#### 변경한 내용
- code-tour: 관련 목록에서 `council`(act 미보유)을 삭제했다.
- knowledge-ops: 외부 의존이 있어 제목 아래에 `> **Requires:**` 줄로 필요한 MCP·API·도구를 적었다.
- living-docs-governance, doc-updater: act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꿨다. 자세한 내용은 CHANGELOG.
- 분류 개편 때 호출명의 플러그인 접두사가 바뀌었다(`dev-toolkit:<이름>` → `docs:<이름>`). 옛 이름과 새 이름은 [README](README.md#옮겨-온-요소)의 표에 있다.

### sdlc에서 옮겨 온 요소

sdlc의 ECC 내재화 W4(0.5.0)에서 들어온 요소다.

| 요소 | 종류 | 동봉 파일 |
|---|---|---|
| growth-log | 스킬 | 없음 |
| module-governance | 스킬 | 없음(감사 스크립트는 docs-governance 것을 쓴다) |
| docs-governance | 스킬 | `references/artifact-role-contract.md`, `scripts/audit-docs.py`·`markdown_links.py`·`module_audit.py` |
| context-and-decisions | 스킬 | `LICENSE`, `references/source.md`, `templates/context.example.md` |

#### 변경한 내용
- 공통: `tdd-workflow`·`verification-loop` → act 이름, ECC 전용 스킬(project-flow-ops·unified-memory·github-ops 등)·커맨드(`/epic-*`·`/plan-prd`·`/save-session`) 참조 삭제, 공식 플러그인 이름은 "설치돼 있으면"으로.
- growth-log: delivery-gate 훅 섹션을 삭제했다.
- docs-governance `scripts/audit-docs.py`: 감사 대상 저장소의 git 설정이 헬퍼를 실행하지 못하게 `-c core.fsmonitor=false --no-pager`, 한국어 Windows 콘솔에서 죽던 출력 인코딩을 `errors="replace"`로 바꿨다. 모듈 지침 역할을 `AGENTS.md` → `CLAUDE.md`로 바꾸고(루트에서 헌법 파일과 같으면 한 번만 보고), 같은 파일·링크를 두 번 검사하지 않게, `--root`가 하위 폴더여도 `git show HEAD:./<경로>`로 읽게, `python -I`로 실행해도 같은 폴더의 헬퍼 모듈을 찾게 고쳤다.
- docs-governance `scripts/module_audit.py`: 모듈 지침 파일을 `AGENTS.md` → 중첩 `CLAUDE.md`로, 루트 지침(`CLAUDE.md`·`.claude/CLAUDE.md`)은 모듈 근거로 세지 않게 했다. `scripts/markdown_links.py`는 옮겨 올 때는 그대로 두었고, 이후 결함 조치로 고쳤다(아래 '결함 조치 (2026-12)').
- module-governance·docs-governance의 스크립트 호출은 `${CLAUDE_PLUGIN_ROOT}/skills/docs-governance/scripts/audit-docs.py`다. 두 스킬이 같은 플러그인으로 함께 옮겨 와서 경로는 그대로 맞는다.
- 분류 개편 때 호출명의 플러그인 접두사가 바뀌었다(`sdlc:<이름>` → `docs:<이름>`).

## 결함 조치 (2026-12)
- docs-governance `scripts/markdown_links.py`(위 기록 이후 변경, 원본 대비 다시 씀): 인라인 링크 꼬리(대상·제목·`)`)를 CommonMark 규칙대로 한 번에 훑는 스캔 하나로 링크를 찾고 제목을 대상과 가른다(`<...>` 대상, 괄호 깊이 32까지, 백슬래시 이스케이프, 공백 틈마다 줄바꿈 하나). 각 줄은 CommonMark처럼 그 줄을 담은 인용문·목록 항목을 거쳐 읽는다. 인용문은 `>`가 있는 줄에서, 목록 항목은 내용 열까지 들여쓴 줄이나 빈 줄에서 이어지고, 컨테이너 표시와 그 들여쓰기는 같은 길이의 공백으로 지운다. 그래서 인용문 안, 목록 항목 안 인용문(`- > ...` 다음 줄 `  > ...`)에서 다음 줄로 넘어간 링크도 찾는다. 문단 경계(빈 줄, 제목·목록·구분선·setext 밑줄, 컨테이너가 새로 열리거나 게으른 이어짐 없이 닫히는 줄)를 넘는 링크는 없고, 문단 밖에서 컨테이너보다 네 칸 더 들여쓴 줄(들여쓴 코드 블록)의 링크는 세지 않는다. 블록 구조는 인라인 코드·HTML 주석을 지우기 전 텍스트로 판정한다. 제목이 잘못되어 링크가 안 되는 후보 안의 링크는 따로 찾는다. 인라인 코드·HTML 주석 안의 링크는 세지 않는다. 참조 정의는 bisect로 찾아 입력 크기에 선형으로 동작한다.
- docs-governance `scripts/audit-docs.py`: git 출력을 UTF-8(`errors="replace"`)로 읽어 한국어 Windows 로캘에서 출력이 비지 않게 했다.

## Matt Pocock skills (context-and-decisions)

**context-and-decisions**는 Matt Pocock의 domain-modeling 스킬(https://github.com/mattpocock/skills @ `c55ee460`, MIT, © 2026 Matt Pocock)을
ECC가 각색한 것이다. 원 라이선스는 `skills/context-and-decisions/LICENSE`, 원본 정보는 `skills/context-and-decisions/references/source.md`에 그대로 둔다.

## 원본 라이선스 (ECC)

```
MIT License

Copyright (c) 2026 Affaan Mustafa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): code-tour, docs-governance, growth-log, living-docs-governance.
