---
name: wiki-link
description: 개인 LLM 위키(옵시디언 볼트)의 끊긴 링크·고아 노트·빠진 연결·목차 누락을 점검하고 고친다. 어느 프로젝트 폴더에서든 쓴다. 사용자가 위키 링크 점검·정리를 부탁하거나 /docs:wiki-link를 부를 때 쓴다.
argument-hint: "[노트 이름 | 비우면 전체]"
metadata:
  hosts: [claude, codex]
---

# 위키 링크 점검

대상: $ARGUMENTS (비어 있으면 볼트 전체)

## 볼트 찾기

볼트 경로는 `ACX_WIKI_DIR` → `~/.config/act/wiki.json`의 `vault` → `~/wiki` 순서로 정한다. 그 폴더에 `CLAUDE.md`와 `meta/index.md`가 없으면 멈추고 `wiki-setup` 스킬로 연결하라고 안내한다.

## 절차

1. `<볼트>/CLAUDE.md`를 읽고 그 규칙을 따른다.
2. `git -C <볼트> fetch --quiet origin`으로 원격 정보를 먼저 받아 온다(노트는 바꾸지 않는다). 네트워크가 안 되면 그 사실을 알리고 마지막으로 받아 둔 정보로 계속한다. 그다음 `git -C <볼트> status -sb`로 원격보다 뒤처졌는지 본다. 뒤처졌으면 노트를 고치기 전에 멈추고 pull을 권한다(사용자가 원할 때만 `git -C <볼트> pull --ff-only`). 다른 PC의 변경과 충돌하지 않게 하려는 것이다.
3. `python <볼트>/meta/tools/check_links.py`를 돌린다.
4. 끊긴 링크: 이름 오타면 고치고, 정말 필요한 노트면 원천 근거가 있을 때만 만든다. 근거가 없으면 링크를 평문으로 바꾼다.
5. 고아 노트: 내용상 이어질 노트의 `## 관련`에 링크를 단다.
6. index 누락: `<볼트>/meta/index.md`에 등록한다.
7. 빠진 연결: concept 노트끼리 본문에서 서로의 개념을 언급하는데 링크가 없으면 `## 관련`에 추가한다. 억지로 잇지 않는다.
8. 다시 검사해 문제 0건을 확인하고 `<볼트>/meta/log.md`에 기록한 뒤, 바꾼 내용을 보고한다.
