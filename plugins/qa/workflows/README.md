# qa 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/qa:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('qa:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/qa:test-coverage-boost` | Finds units with test gaps, generates one new test file per source file covering its gap units (existing files are not modified), runs the build once at the end to verify, and reports the results and remaining gaps |
<!-- /gen:wf-table -->
