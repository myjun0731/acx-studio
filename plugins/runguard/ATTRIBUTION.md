# 출처 (Attribution)

runguard의 훅·커맨드·에이전트는 act 자체 저작물이다. 아래 gstack(https://github.com/garrytan/gstack, MIT License) 항목은 개념만 참고했고 코드나 문구는 옮기지 않았다.

- careful, guard → PreToolUse 셸 안전 게이트(`hooks/gate.py`, `hooks/rg_gate.py`, `hooks/rg_shparse.py`)
- runaway-stopper → Stop·SubagentStop 서킷브레이커(`hooks/breaker.py`, `hooks/rg_breaker.py`)
- build-check → 종료 조건 신호 배선(`hooks/rg_signals.py`)
- freeze, unfreeze → 편집 범위 freeze(`hooks/edit.py`, `hooks/rg_freeze.py`, `commands/freeze.md`)

| 개념 | 출처 | 커밋 | 라이선스 | 사용 방식 |
|---|---|---|---|---|
| careful | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |
| guard | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |
| runaway-stopper | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |
| build-check | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |
| freeze | garrytan/gstack | 0b7af8a | MIT | concept reference (no code or text ported) |

Source text was not re-read; re-check at a pinned commit before any text port (Phase 2).
