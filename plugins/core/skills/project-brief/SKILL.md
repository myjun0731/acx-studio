---
name: project-brief
description: 낯선 저장소의 작업 범위와 검증 명령을 정리할 때 사용한다.
metadata:
  hosts: [claude, codex]
---

# project-brief

1. git status와 현재 브랜치를 확인한다. 적용되는 AGENTS.md, README, 빌드 설정과 CI에서 실행 명령을 찾는다.
2. 진입점에서 변경할 함수까지 호출 경로를 추적한다. 기존 수정 파일과 겹치는 부분을 표시한다.
3. 목표, 제외 범위, 근거 파일, 가장 작은 재현 명령, 완료 조건을 한 화면에 정리한다. 실행하지 않은 명령은 후보로 표시한다.
