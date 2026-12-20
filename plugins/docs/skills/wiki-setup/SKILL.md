---
name: wiki-setup
description: 개인 LLM 위키(옵시디언 볼트, git 저장소)를 이 PC에서 찾거나 받아 연결한다. 위키 볼트가 없다는 말이 나오거나, 새 PC에서 위키를 처음 쓸 때, 볼트 위치·원격 저장소를 바꿀 때 쓴다.
argument-hint: "[볼트 경로] [원격 저장소 URL 또는 owner/name]"
metadata:
  hosts: [claude, codex]
---

# 위키 연결

`wiki-ask`·`wiki-ingest`·`wiki-link`가 쓰는 볼트를 이 PC에 준비한다. 위키 내용은 볼트 안에 있고, 이 플러그인에는 사용법만 있다.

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
