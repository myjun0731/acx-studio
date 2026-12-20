---
name: wiki-setup
description: Hybrid 이중 저장, 자동 롤백, 지속 양방향 동기화 및 연결 해제. Auto, Local, Wiki, Hybrid 문서 모드 설정·확인 및 프로젝트 docs 초기화. 개인 LLM 위키(옵시디언 볼트, git 저장소)를 이 PC에서 찾거나 받아 연결한다. 위키 볼트가 없다는 말이 나오거나, 새 PC에서 위키를 처음 쓸 때, 볼트 위치·원격 저장소를 바꿀 때 쓴다.
argument-hint: "[볼트 경로] [원격 저장소 URL 또는 owner/name]"
metadata:
  hosts: [claude, codex]
---

# 위키 연결

`wiki-ask`·`wiki-ingest`·`wiki-link`가 쓰는 볼트를 이 PC에 준비한다. 위키 내용은 볼트 안에 있고, 이 플러그인에는 사용법만 있다.

## 문서 모드 (기존 볼트 절차보다 우선)

프로젝트 루트에서 이 플러그인의 `skills/wiki-setup/scripts/docs_mode.py`를 사용한다. 현재 SKILL.md 기준 `../wiki-setup/scripts/docs_mode.py`다. 아래의 TOOL은 이 파일의 절대 경로로 바꾼다.

1. 모드 변경 요청이면 `python -X utf8 TOOL set auto|local|wiki|hybrid` 중 하나를 실행한다. 프로젝트의 .acx-docs-mode에 저장한다. 일회성 --mode, ACX_DOCS_MODE, 프로젝트 설정, auto 순서로 우선한다. 확인은 `python -X utf8 TOOL status`. wiki가 없어 종료 코드 2여도 mode를 확인한다.
2. local이면 개인 위키와 MCP를 조회하지 않는다. 다른 모드는 호스트에 obsidian이 등록된 경우에만 obsidian_get_file_contents로 meta/index.md를 읽어 확인한다. 성공하면 `python -X utf8 TOOL --mcp-ready status`로 다시 판정한다. 도구가 없거나 실패하면 최초 결과를 사용한다. 이후 명령에도 같은 옵션을 유지한다.
3. sources의 모든 위치를 조회하고 출처를 구분한다. auto는 MCP → 유효한 파일 볼트 → docs/ 순이다. hybrid는 프로젝트와 위키를 함께 검색하고 충돌 시 둘 다 표시한다. 위키가 없으면 로컬만 사용했다고 알린다. wiki 전용에서 둘 다 없으면 연결 방법과 local 전환을 안내하고 임의 저장하지 않는다. 명시적 볼트 연결 요청은 wiki-setup의 기존 절차로 진행한다.
4. local 소스는 현재 프로젝트 docs/다. 초기화 요청은 `python -X utf8 TOOL init`, 질의는 `python -X utf8 TOOL search "핵심어"`로 관련 문서를 찾아 본문과 경로·줄을 확인한다. 없으면 근거 없음을 알린다. 저장 요청은 정리한 본문을 UTF-8 표준입력으로 `python -X utf8 TOOL add "제목"`에 전달한다. 기존 문서는 덮어쓰지 말고 요청 범위만 편집한다. 링크 검사는 `python -X utf8 TOOL check`로 상대 .md 링크를 점검하고 앵커와 위키링크는 별도 확인한다. 읽기만 할 때 폴더를 만들지 않는다.
5. obsidian 소스는 MCP 검색·본문 읽기로 처리한다. 저장·링크 작업은 볼트 CLAUDE.md와 목차를 MCP로 읽고 해당 규칙을 적용해 요청한 변경만 쓰고 재조회한다. 파일 경로나 Git 작업을 가정하지 않는다. vault 소스에만 아래 파일 볼트 절차를 적용한다. Git이 없으면 원격 단계는 생략한다. hybrid 쓰기는 기본 local이며 명시적으로 요청한 자료만 위키에도 보낸다. 부분 실패를 알리고 자동 재전송하지 않는다. 로컬만으로 완료했으면 아래 절차를 실행하지 않는다.

## Hybrid 이중 저장과 지속 동기화

사용자가 두 위치에 저장을 요청하고 같은 PC의 개인 볼트가 연결된 경우, 아래 절차를 개별 쓰기보다 우선한다. 프로젝트 docs/와 볼트 루트의 같은 이름 .md 한 쌍만 처리한다. 기존 노트나 다른 경로를 임의로 연결하지 않는다.

- Hybrid로 설정하고 UTF-8 본문을 표준입력으로 `python -X utf8 TOOL pair save "제목"`에 보낸다. 제목은 확장자 없이 한글·영문·숫자·공백·하이픈·밑줄만 쓴다. 새 문서 두 개를 생성하거나 연결되어 변경되지 않은 쌍을 갱신한다. 실패하면 이번 변경을 역순으로 되돌린다. 복구 미완료나 양쪽 수정 충돌은 보고하고 자동 덮어쓰지 않는다.
- 기존 두 문서의 내용이 동일하고 연결을 요청받으면 `pair link "제목"`으로 등록한다. 연결만으로 백그라운드 감시가 시작되지는 않는다.
- 동기화 요청은 `pair sync "제목"`으로 한 번 반영한다. 지속 동기화를 요청하면 `pair watch "제목" --interval 2`를 실행한다. 감시 중 한쪽의 변경이 연속 두 검사에서 같을 때 상대편에 반영한다. 프로세스가 실행 중인 동안만 동작한다. Ctrl+C 또는 --cycles 횟수로 종료한다. `pair detach "제목"`은 연결 정보만 지운다.
- 명령은 모두 위 TOOL 뒤에 붙인다. 삭제는 전파하지 않는다. 누락이나 양쪽 수정 시 감시가 중단되므로 두 사본을 확인한다. 단일 편집자의 순차 저장을 지원한다. 프로세스 강제 종료, 전원 장애, 외부 프로그램과 같은 순간의 쓰기까지 원자성을 보장하지 않는다. 해시만 사용자 홈 .config/acx-studio/hybrid에 기록한다.
- 파일 볼트가 없고 MCP만 연결된 경우 자동 복구·감시를 지원하지 않는다고 알린다. 이 기능을 요청했을 때 별도 쓰기로 대체하지 않는다. 전역 조회 훅은 별도 설정이다.

## 볼트 위치를 정하는 순서

모든 위키 스킬이 같은 순서로 볼트를 찾는다.

1. 환경변수 `ACX_WIKI_DIR`
2. 설정 파일 `~/.config/act/wiki.json`의 `vault` (acx는 사용자 설정을 `~/.config/act/`에 둔다)
3. 기본값 `~/wiki`

설정 파일 형식:

```json
{ "vault": "D:/notes/wiki", "remote": "https://github.com/<owner>/wiki.git" }
```

볼트로 인정하는 조건: 그 폴더에 `CLAUDE.md`와 `meta/index.md`가 있다.

## 절차

1. 인자가 있으면 그 경로·원격을 쓰고, 없으면 위 순서로 볼트 경로를 정한다.
2. **볼트가 이미 있으면**: `git -C <볼트> fetch --quiet origin`으로 원격 정보를 먼저 받아 온다(노트는 바꾸지 않는다). 네트워크가 안 되면 그 사실을 알리고 마지막으로 받아 둔 정보로 계속한다. 그다음 `git -C <볼트> status -sb`로 원격과 비교해 보고한다. 뒤처졌으면 pull을 권한다(사용자가 원할 때만 `git -C <볼트> pull --ff-only`). 설정 파일이 없거나 경로가 다르면 3번처럼 기록한다.
3. **볼트가 없으면**: 받을 원격을 정한다.
   - 인자나 설정 파일의 `remote`가 있으면 그것.
   - 없으면 `gh api user --jq .login`으로 로그인 이름을 얻어 `gh repo view <login>/wiki --json url,visibility`로 있는지 본다. 있으면 후보로 제시한다.
   - 후보가 없으면 사용자에게 원격 URL을 묻는다. 위키를 새로 시작하려는 것이면 받지 말고 그렇게 안내만 한다(볼트 구조는 기존 볼트의 README를 따른다).
   - 받을 원격·볼트 경로를 사용자에게 보여 주고 확인을 받은 뒤 `git clone <원격> <볼트>`.
4. 볼트 경로와 원격을 `~/.config/act/wiki.json`에 쓴다(기존 키는 보존). 비밀값은 넣지 않는다.
5. `python <볼트>/meta/tools/check_links.py`를 돌려 결과 마지막 줄을 보고한다.
6. 마지막으로 다음을 알린다: 볼트 경로, 원격, 옵시디언에서 "Open folder as vault"로 이 폴더를 열면 된다는 것, 사용법은 `<볼트>/README.md`.

## 하지 않는 것

- 사용자 확인 없이 clone·pull·커밋·푸시하지 않는다.
- 원격 저장소를 새로 만들거나 공개로 바꾸지 않는다.
