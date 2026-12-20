# review 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/review:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('review:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/review:pre-merge-gate` | Pre-merge/pre-release quality gate: runs the review-changes, sql-db-audit and impact-analysis workflows in sequence and synthesizes one GO/NO-GO verdict |
| `/review:review-changes` | Classifies changed code by type, fans the review out to specialist reviewer agents, adversarially verifies each finding, then merges everything into a single report ordered by severity |
<!-- /gen:wf-table -->
