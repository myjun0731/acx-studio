# sdlc

- `studio` — ACX Studio 대시보드 자동 실행, 프로젝트 인식, 최근 목록 관리와 개발 작업 등록을 지원합니다.

ACX Studio 2.2.0

SDLC 파이프라인: 분석→설계→구현→테스트→리뷰→완료 보고서를 동적 워크플로로 연계. 분석·설계는 사용자 지정 품질에 도달할 때까지 심사·보강 반복, 이후 단계는 Claude 자동 호출

## 스킬

회고용 `retro`는 읽기 전용으로 설계했다. 도구 제한은 호스트별로 적용 방식이 다르다(the tool restriction is advisory). 강제적인 쓰기 차단이 필요한 경우 읽기 전용 환경에서 실행한다.

- [acx-doctor](skills/acx-doctor/SKILL.md)
- [acx-run](skills/acx-run/SKILL.md)
- [brownfield-retrospective](skills/brownfield-retrospective/SKILL.md)
- [opensource-pipeline](skills/opensource-pipeline/SKILL.md)
- [orch-add-feature](skills/orch-add-feature/SKILL.md)
- [orch-build-mvp](skills/orch-build-mvp/SKILL.md)
- [orch-change-feature](skills/orch-change-feature/SKILL.md)
- [orch-fix-defect](skills/orch-fix-defect/SKILL.md)
- [orch-pipeline](skills/orch-pipeline/SKILL.md)
- [orch-refine-code](skills/orch-refine-code/SKILL.md)
- [pipeline](skills/pipeline/SKILL.md)
- [retro](skills/retro/SKILL.md)
- [story-lifecycle](skills/story-lifecycle/SKILL.md)

## 워크플로

- [analyze](workflows/analyze.js)
- [deliver](workflows/deliver.js)
- [design](workflows/design.js)
- [implement](workflows/implement.js)
- [report](workflows/report.js)
- [review](workflows/review.js)
- [test](workflows/test.js)
