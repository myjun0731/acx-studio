# arch 워크플로

이 플러그인의 동적 워크플로. 설치하면 `/arch:<이름>` 커맨드가 되고 다른 워크플로에서 `workflow('arch:<이름>', args)`로 부를 수 있다.

아래 표는 생성물이다(`python scripts/gen_taxonomy.py --write --target wf_readme`). 표 밖의 글은 손으로 고친다.

<!-- gen:wf-table -->
| 커맨드 | 하는 일 |
|---|---|
| `/arch:design-approaches` | Generates N approaches to a design problem from different angles, has a judging panel score them per criterion, then synthesizes a design (+ decision record) centered on the best approach while grafting in the strengths of the others |
<!-- /gen:wf-table -->
