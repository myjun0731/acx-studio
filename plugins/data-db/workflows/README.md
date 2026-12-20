# data-db 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/data-db:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('data-db:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/data-db:db-diff` | Deterministically computes the structural differences between the canonical schema snapshots (contracts) of two or more DBs, has an agent classify migration severity and dialect traps, then merges them into a severity-ordered migration report + ADR. Optionally also compares data profiles via a value-free aggregate contract. A read-only workflow that never connects to a DB directly. |
| `/data-db:migration-readiness` | Migration readiness assessment (read-only): runs the migration-verify, impact-analysis and db-diff workflows in sequence and synthesizes one readiness report |
| `/data-db:migration-verify` | Collects migration units (version upgrade, DB dialect switch, legacy modernization), verifies them along the approach/risk, equivalence, migration trap, rollback/zero-downtime and test gap dimensions, then after one completeness top-up round merges them into a report |
| `/data-db:sql-db-audit` | Collects SQL, MyBatis mappers and migration/DDL, audits them along the correctness, 5-dialect consistency, PG migration trap, optimization and schema design dimensions, verifies each finding, then merges them into a report ordered by severity |
<!-- /gen:wf-table -->
