# sdlc 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/sdlc:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('sdlc:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/sdlc:analyze` | SDLC analysis phase: parallel investigation → write the analysis document → judge-panel scoring → keep revising until the user-specified quality (target score, per-criterion floor, must-have items) is reached |
| `/sdlc:deliver` | SDLC automatic segment chaining: runs implement → test → review (re-cycling test(verify)·review while unresolved) → report in one go, following the gate rules |
| `/sdlc:design` | SDLC design phase: approaches from different angles → write the design document → judge-panel scoring → keep revising until the user-specified quality is reached → extract the implementation task list (02-tasks.json) |
| `/sdlc:implement` | SDLC implementation phase: split the design document's task list into batches (waves) by dependency order with no file conflicts and implement them in parallel → build verification and fixes → implementation record (03-implementation.md) |
| `/sdlc:report` | SDLC completion phase: gather the analysis, design, implementation, test, and review artifacts and quality history and write the final report (REPORT.md) including a requirement traceability matrix |
| `/sdlc:review` | SDLC review phase: review the changes along 4 generic dimensions (design conformance, correctness, performance, maintainability) plus an always-on security lane and type-specific specialist reviewers → refutation check for each finding → fix confirmed critical/high/medium → re-run tests → 05-review.md |
| `/sdlc:test` | SDLC test phase: write tests from the design document's test strategy (AC→TC) → run → fix failure causes → re-run, repeating until passing or the limit is reached → 04-test.md |
<!-- /gen:wf-table -->
