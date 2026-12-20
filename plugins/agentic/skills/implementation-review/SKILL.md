---
name: implementation-review
description: GPT가 Claude Code의 구현안을 독립 검토하고 재작업을 지시할 때 사용한다.
metadata:
  hosts: [claude, codex]
---

# implementation-review

1. 작업 번호, 수정 가능 경로, 금지 범위, 인터페이스와 완료 조건을 명시한다. 외부 전달은 사용자가 승인한 범위로 제한한다. 연결이 없으면 전달용 요청문을 제공한다.
2. 구현자의 설명을 보기 전에 반례와 예상 결과를 고정한다. 실제 diff에서 사용자 변경 덮어쓰기와 계약 위반을 확인한다.
3. 독립 실행 결과가 다르면 입력, 실제값, 기대값, 관련 줄을 돌려준다. 같은 실패가 반복되면 원인 가설을 바꾼다. 미실행 항목을 분리해 판정한다.

## 실행기 사용

복수 세션 실행, Java 다중 파일 제안, 기존 파일 수정과 병렬 검토, 통합 실행, 프로젝트 검증과 복구, 호출 예산과 재작업, 승인과 큐 관리, 품질 평가, 템플릿별 독립 검증의 세부 절차는 [references/runner-guide.md](references/runner-guide.md)에 있다. 실행 스크립트는 `scripts/`에 있다. acx에서는 이 스크립트들이 M3a에 sdlc 실행기(`acx job` 등)로 옮겨진다.
