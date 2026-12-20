---
name: wiki-link
description: 프로젝트 docs와 개인 위키의 문서 모드를 지원한다. 개인 LLM 위키(옵시디언 볼트)의 끊긴 링크·고아 노트·빠진 연결·목차 누락을 점검하고 고친다. 어느 프로젝트 폴더에서든 쓴다. 사용자가 위키 링크 점검·정리를 부탁하거나 /docs:wiki-link를 부를 때 쓴다.
argument-hint: "[노트 이름 | 비우면 전체]"
metadata:
  hosts: [claude, codex]
---

# 위키 링크 점검

대상: $ARGUMENTS (비어 있으면 볼트 전체)

## 문서 모드 (기존 볼트 절차보다 우선)

프로젝트 루트에서 이 플러그인의 `skills/wiki-setup/scripts/docs_mode.py`를 사용한다. 현재 SKILL.md 기준 `../wiki-setup/scripts/docs_mode.py`다. 아래의 TOOL은 이 파일의 절대 경로로 바꾼다.

1. 모드 변경 요청이면 `python -X utf8 TOOL set auto|local|wiki|hybrid` 중 하나를 실행한다. 프로젝트의 .acx-docs-mode에 저장한다. 일회성 --mode, ACX_DOCS_MODE, 프로젝트 설정, auto 순서로 우선한다. 확인은 `python -X utf8 TOOL status`. wiki가 없어 종료 코드 2여도 mode를 확인한다.
2. local이면 개인 위키와 MCP를 조회하지 않는다. 다른 모드는 호스트에 obsidian이 등록된 경우에만 obsidian_get_file_contents로 meta/index.md를 읽어 확인한다. 성공하면 `python -X utf8 TOOL --mcp-ready status`로 다시 판정한다. 도구가 없거나 실패하면 최초 결과를 사용한다. 이후 명령에도 같은 옵션을 유지한다.
3. sources의 모든 위치를 조회하고 출처를 구분한다. auto는 MCP → 유효한 파일 볼트 → docs/ 순이다. hybrid는 프로젝트와 위키를 함께 검색하고 충돌 시 둘 다 표시한다. 위키가 없으면 로컬만 사용했다고 알린다. wiki 전용에서 둘 다 없으면 연결 방법과 local 전환을 안내하고 임의 저장하지 않는다. 명시적 볼트 연결 요청은 wiki-setup의 기존 절차로 진행한다.
4. local 소스는 현재 프로젝트 docs/다. 초기화 요청은 `python -X utf8 TOOL init`, 질의는 `python -X utf8 TOOL search "핵심어"`로 관련 문서를 찾아 본문과 경로·줄을 확인한다. 없으면 근거 없음을 알린다. 저장 요청은 정리한 본문을 UTF-8 표준입력으로 `python -X utf8 TOOL add "제목"`에 전달한다. 기존 문서는 덮어쓰지 말고 요청 범위만 편집한다. 링크 검사는 `python -X utf8 TOOL check`로 상대 .md 링크를 점검하고 앵커와 위키링크는 별도 확인한다. 읽기만 할 때 폴더를 만들지 않는다.
5. obsidian 소스는 MCP 검색·본문 읽기로 처리한다. 저장·링크 작업은 볼트 CLAUDE.md와 목차를 MCP로 읽고 해당 규칙을 적용해 요청한 변경만 쓰고 재조회한다. 파일 경로나 Git 작업을 가정하지 않는다. vault 소스에만 아래 파일 볼트 절차를 적용한다. Git이 없으면 원격 단계는 생략한다. hybrid 쓰기는 기본 local이며 명시적으로 요청한 자료만 위키에도 보낸다. 부분 실패를 알리고 자동 재전송하지 않는다. 로컬만으로 완료했으면 아래 절차를 실행하지 않는다.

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
