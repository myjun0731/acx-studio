# 출처 (Attribution)

이 플러그인의 외부 출처 요소는 모두 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 왔다. 분류 개편 B3 단계에서 dev-toolkit과 sdlc에서 이 플러그인으로
옮겼고, 옮기면서 내용은 바꾸지 않았다. 출처·변경 기록은 보내는 플러그인의 고지를 그대로 이어 받는다(AC-010-2).
`workflows/`의 워크플로 3개는 act 자체 저작물이라 여기 적지 않는다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다.
- 재배포 시 본 표기와 아래 MIT 원문을 유지할 것.

## dev-toolkit에서 옮겨 온 요소 (분류 개편 B3)

### 0.2.0~0.3.0에 내재화한 스킬
- change-impact — 원본 그대로.
- intent-driven-development — 위 커밋과 비교해 수정했다(act에 없는 ECC 스킬·훅·명령 참조 정리, 바뀐 API·제품명과 예제 오류 정정). 자세한 내용은 CHANGELOG.

### 4차 추가 (분석)
- codebase-onboarding — 원본 그대로.

### 5차 추가 (문서)
- documentation-lookup — 위 커밋과 비교해 수정했다(act에 없는 ECC 스킬·훅·명령 참조 정리, 바뀐 API·제품명과 예제 오류 정정). 자세한 내용은 CHANGELOG.

### 7차 추가 (ECC 내재화 W5 — 외부 MCP·API 필요)
- web-research-mcp — ECC `deep-research`를 이름만 바꿔 넣었다(다른 `deep-research` 스킬과 충돌 방지).
- exa-search — 관련 스킬을 `web-research-mcp`로 바꾸고, act에 없는 `market-research` 참조를 지웠다.
- jira-integration — 위 커밋과 비교해 수정했다(act에 없는 ECC 스킬·훅·명령 참조 정리, 바뀐 API·제품명과 예제 오류 정정). 자세한 내용은 CHANGELOG.
- 외부 의존이 있는 스킬은 제목 아래에 `> **Requires:**` 줄로 필요한 MCP·API 키·도구를 적었다.

## sdlc에서 옮겨 온 요소 (분류 개편 B3)

### ECC 내재화 W3 (sdlc 0.5.0)
- search-first — ECC `researcher`·`planner` 에이전트(act에 없음)를 general-purpose 조사 서브에이전트와 일반 계획 단계로,
  스킬·MCP 확인 위치를 Claude Code 기준(`~/.claude/skills`·`.claude/skills`·`/plugin`, `~/.claude.json`·`.mcp.json`·
  `claude mcp list`)으로 바꿨다. 재시도 예시를 정정했다(httpx는 연결 실패만 재시도하므로 상태 코드 재시도는 tenacity).
  나머지는 원본 그대로.

### ECC 내재화 W4 (sdlc 0.5.0에 포함)
- issue-review — ECC 전용 스킬·커맨드 참조를 지우고 `tdd-workflow`·`verification-loop`를 act 이름으로 바꿨다.
- product-capability — ECC 저장소 `docs/examples/`에만 있던 템플릿을 `templates/product-capability-template.md`로 함께
  넣었다(ECC, MIT).

## 원본 라이선스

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
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): intent-driven-development, issue-review, search-first, web-research-mcp.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: intent-driven-development, issue-review.
