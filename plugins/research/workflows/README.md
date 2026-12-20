# research 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/research:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('research:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/research:codebase-map` | Partitions the target into sub-areas, has parallel readers summarize the structure of each area, then an architect integrates them into a single architecture map |
| `/research:impact-analysis` | Sweeps the change scope from four angles (calls, data, UI, modules) to find and verify the affected areas, then combines them into a regression test plan |
| `/research:onboard-pack` | Module onboarding pack (read-only): runs the codebase-map and sql-db-audit workflows and synthesizes the structure map and DB quality into one onboarding document |
<!-- /gen:wf-table -->
