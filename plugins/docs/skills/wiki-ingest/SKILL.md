---
name: wiki-ingest
description: 파일·URL·위키 inbox를 읽어 개인 LLM 위키(옵시디언 볼트)에 source·concept 노트를 만들거나 갱신한다. 어느 프로젝트 폴더에서든 쓴다. 사용자가 문서나 웹 페이지를 "위키에 넣어 줘", "위키에 정리해 줘"라고 하거나 /docs:wiki-ingest를 부를 때 쓴다.
argument-hint: "[파일 경로 | URL | 비우면 위키 00-inbox 전체]"
metadata:
  hosts: [claude, codex]
---

# 위키에 원천 넣기

대상: $ARGUMENTS (비어 있으면 `<볼트>/00-inbox/`의 모든 파일. 상대 경로는 지금 작업 폴더 기준으로 푼다)

## 볼트 찾기

볼트 경로는 `ACX_WIKI_DIR` → `~/.config/act/wiki.json`의 `vault` → `~/wiki` 순서로 정한다. 그 폴더에 `CLAUDE.md`와 `meta/index.md`가 없으면 멈추고 `wiki-setup` 스킬로 연결하라고 안내한다. 노트는 모두 볼트 아래에 쓴다.

## 절차

1. `<볼트>/CLAUDE.md`를 읽고 그 규칙(폴더·템플릿·태그·링크·금지 사항)을 따른다.
2. `git -C <볼트> fetch --quiet origin`으로 원격 정보를 먼저 받아 온다(노트는 바꾸지 않는다). 네트워크가 안 되면 그 사실을 알리고 마지막으로 받아 둔 정보로 계속한다. 그다음 `git -C <볼트> status -sb`로 원격보다 뒤처졌는지 본다. 뒤처졌으면 노트를 고치기 전에 멈추고 pull을 권한다(사용자가 원할 때만 `git -C <볼트> pull --ff-only`). 다른 PC의 변경과 충돌하지 않게 하려는 것이다.
3. 대상마다 원천 종류를 정한다.
   - 볼트 밖 파일: 복사하지 않는다. source 노트 `path`에 절대 경로, `source_mtime`에 수정 시각을 적는다.
   - inbox 메모: 원문을 `<볼트>/raw/notes/`로 옮기고 source 노트에서 `[[...]]`로 링크한다.
   - URL: 페이지를 읽고 `<볼트>/raw/web/`에 URL·가져온 날짜만 적은 기록을 만든다. 본문은 통째로 옮기지 않고 자기 말로 요약한다.
   - 지금 작업 폴더가 회사·고객 저장소처럼 밖으로 내보내면 안 되는 자료라면, 위키 원격 저장소로 올라갈 수 있으니 옮겨도 되는지 먼저 사용자에게 묻는다.
4. 같은 원천의 source 노트가 이미 있으면 새로 만들지 말고 갱신한다(`path`·`url`로 찾는다).
5. `<볼트>/meta/templates/source.md` 형식으로 source 노트를 쓴다.
6. 원천의 개념·결정마다 기존 concept 노트를 보강하거나, 없으면 `<볼트>/meta/templates/concept.md`로 새로 만든다. 근거 절 번호를 적는다.
7. `<볼트>/meta/index.md`에 새 노트를 등록하고 `<볼트>/meta/log.md` 맨 위에 기록한다.
8. `python <볼트>/meta/tools/check_links.py`로 문제 0건을 확인하고, 만든·바꾼 노트 목록을 보고한다. 커밋·푸시는 사용자가 말할 때만 한다.
