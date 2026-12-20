# ACX Studio 배포 검증

Node 24와 Python 3.12 이상, Git, Chrome이 있는 환경에서 실행한다. 테스트는 임시 프로젝트를 사용한다.

1. 루트에서 `python -B scripts/studio_release.py check`와 `python -B -m unittest discover -s tests`를 실행한다.
2. `node --test "tests/runner/*.test.cjs"`와 `python -B scripts/release_drill.py --plugin sdlc`로 상태 전환과 복구를 확인한다.
3. Windows에서는 Git의 bin을 PATH 앞에 놓고 UTF-8 모드로 `python -X utf8 -B scripts/test_hooks.py --suite studio`를 실행한다. 결과 중 XFAIL과 SKIP은 통과와 구분한다. 심볼릭 링크 검사는 Linux에서도 실행한다.
4. apps/studio에서 `npm ci --ignore-scripts`, `npm run build`, `npm test`를 실행한다. tests 아래 browser.mjs, dashboard.mjs, browser-control.mjs, launcher.mjs를 Node로 실행한다.
5. `node tests/resilience.mjs --cycles 10 --writers 6`으로 승인 경쟁과 중단을 반복한다. 쓰기 경쟁에서 하나만 승인되어야 하며 종료 타이밍에 따라 실제 중단 횟수는 다를 수 있다.
6. 양쪽 CLI 사용이 허용된 경우에만 `node tests/live-cycle.mjs --live`를 실행한다. 공개 예제의 임계값과 테스트 설계를 네 세션에서 확인한다. 검증한 숫자를 고정된 코드 틀에 적용하고 임시 Git 프로젝트에서 실제 테스트와 보고까지 실행한다. 모델이 생성한 임의의 코드를 실행하지 않는다.
7. 깨끗한 커밋에서 루트의 `python -B scripts/studio_release.py pack ../artifacts`로 ZIP을 만든다. 빈 홈과 기존 설치에서 확인하고 배포 후 ZIP, SHA-256 및 REVISION.txt를 재대조한다. 기존 출시 태그와 ZIP은 덮어쓰지 않는다.

## 과거 검사와 현재 검사

기본 훅 검사는 과거 자료까지 포함한다. `--suite historical`은 삭제된 ACT 시점의 도구, 문서, 버전별 스냅샷과 기준 커밋을 요구하는 사례다. ID와 사유는 scripts/hook_tests/historical.json에 보존한다. 해당 자료 없이 실행하면 실패한다. 현재 제품의 실패를 이 목록에 추가해 해결하지 않는다. 새 사례는 기본적으로 studio 검사에 포함한다.
