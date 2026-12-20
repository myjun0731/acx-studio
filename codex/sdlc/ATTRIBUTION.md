# 출처 (Attribution)

sdlc의 워크플로·`pipeline` 스킬은 act 자체 저작물이다. 아래 스킬만 ECC(https://github.com/affaan-m/ECC, MIT License,
© 2026 Affaan Mustafa) 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 내재화했다. 원본 라이선스는 THIRD_PARTY_NOTICES.md.

## ECC 내재화 W4 (0.5.0에 포함)
- orch-pipeline, orch-add-feature, orch-change-feature, orch-fix-defect, orch-refine-code, orch-build-mvp — ECC의 Research→Plan→TDD→Review→Commit 엔진을 act sdlc 단계(analyze·design·implement·test·review·report)에 매핑해 다시 썼다. ECC 에이전트·커맨드(planner·tdd-guide·gan-*·`/build-fix`·`/gan-build` 등)는 dev-toolkit 에이전트, `test-driven-development`, agentic `gan-style-harness`(있으면)로 바꿨다. act는 자동 커밋하지 않으므로 Commit 단계는 `sdlc:report`+게이트로 바꿨다.
- brownfield-retrospective, story-lifecycle(+ `scripts/ledger.js`), opensource-pipeline.
- **opensource-pipeline**: ECC 에이전트 `opensource-forker`·`opensource-sanitizer`·`opensource-packager`(ECC@`4adeee6`, MIT)의 본문을 `references/{forker,sanitizer,packager}-protocol.md`로 가져왔다. act에는 이 에이전트가 없어 각 단계를 `general-purpose` 서브에이전트로 돌리고, 프롬프트가 해당 프로토콜 파일을 먼저 읽게 했다. 에이전트 frontmatter(tools·model)는 뺐다.
- 스크립트: story-lifecycle `ledger.js` — argv 실행·O_EXCL/O_NOFOLLOW는 원본 그대로. 바꾼 곳은 한 군데로, `apply` 입력 파일 앞의 UTF-8 BOM을 지우는 한 줄을 넣었다(Windows PowerShell 5.1이 쓴 JSON도 읽도록).
- 그 외 공통: `tdd-workflow`·`verification-loop` → dev-toolkit 이름, ECC 전용 스킬(project-flow-ops·unified-memory·github-ops 등)·커맨드(`/epic-*`·`/plan-prd`·`/save-session`) 참조 삭제, 공식 플러그인 이름은 "설치돼 있으면"으로.

위 항목의 dev-toolkit은 당시 이름이다. 3.0.0 재분류 뒤에는 역할 플러그인(build·qa·security 등)에 나뉘어 있고, 스킬 본문의 안내도 그 접두어로 고쳤다.

## 다른 플러그인으로 옮긴 스킬 (3.0.0 재분류)
아래 스킬은 출처 항목과 함께 옮겼다. 출처와 변경 내역은 받는 플러그인의 ATTRIBUTION.md에 있다.

- docs: context-and-decisions(Matt Pocock domain-modeling 각색 포함), docs-governance(+ scripts 3), growth-log, module-governance
- research: issue-review, product-capability(+ 템플릿), search-first
- review: production-audit(ECC 내재화 W3, 0.5.0)

## gstack 개념 참고 (0.7.0)
`retro` 스킬과 `pipeline/hitl-gate.md`는 act 자체 저작물이다. gstack(https://github.com/garrytan/gstack, MIT License)의 아래 항목은 개념만 참고했고 코드나 문구는 옮기지 않았다. 그래서 THIRD_PARTY_NOTICES.md에 추가할 원문이 없다.

- retro → 회고 스킬(`skills/retro/SKILL.md`)
- plan-eng-review, office-hours → HITL 게이트 질문 형식(`skills/pipeline/hitl-gate.md`)

| 개념 | 출처 | 커밋 | 라이선스 | 사용 방식 |
|---|---|---|---|---|
| retro | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |
| plan-eng-review, office-hours (gate concept) | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): brownfield-retrospective, opensource-pipeline, orch-build-mvp, orch-pipeline, retro, story-lifecycle.
