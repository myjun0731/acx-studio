# 제3자 고지 (Third-party notices)

core의 훅·상태줄·setup·메모리 커맨드는 직접 작성했다. 아래 스킬만 외부에서 가져왔다.

## ECC (Everything Claude Code)
- 출처: https://github.com/affaan-m/ECC
- 가져온 커밋: `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` (v2.2.3)
- 라이선스: MIT (아래 원문)

### 가져온 파일 (0.2.0)
- `skills/config-gc`, `skills/skill-stocktake`(scripts 포함), `skills/skill-scout`, `skills/mcp-dependency-review`

### dev-toolkit에서 옮겨 온 파일 (0.5.10, 같은 커밋)
- `skills/terminal-opener`(dev-toolkit 0.11.0에 추가) — 변경 내용은 dev-toolkit ATTRIBUTION.md 6차 추가
- `skills/config-health`: `SKILL.md`와 `scripts/` 4개(ECC 저장소 루트 `scripts/config-health.py`·`config_health_*.py`, dev-toolkit 0.12.1) — dev-toolkit ATTRIBUTION.md
- dev-toolkit에서 고친 내용은 그대로 가져왔다:
  - `terminal-opener/SKILL.md`, `terminal-opener/scripts/open-terminal.js`: act에 없는 ECC 스킬·명령 참조를 빼거나 act 이름으로 바꿈
  - `config-health/SKILL.md`, `config-health/scripts/config-health.py`·`config_health_paths.py`·`config_health_scan.py`를 고쳤다. `config_health_constants.py`는 원본 그대로다.
  - 뺀 파일: `skills/terminal-opener/agents/openai.yaml`(Codex 메타).
- core로 옮긴 뒤 고친 내용(3.1.0, ADR-047):
  - `config-health/scripts/config_health_paths.py`: Windows에서 Git Bash 경로(`/c/...`, `/cygdrive/c/...`)로 적힌 훅 스크립트를 `C:/...`로 바꿔 읽는 `msys_to_native` 추가(있는 스크립트를 없다고 보던 문제).
  - `config-health/SKILL.md`: Python 3 실행 안내(`python3`, Windows는 `python`·`py -3`, Store 스텁 주의)와, 실제로 실행되는 인터프리터를 고르는 `sh -c` 훅 예시로 바꿈.

### 변경한 내용
- `skills/skill-stocktake/SKILL.md`
  - 스크립트 경로 `~/.claude/skills/skill-stocktake/scripts/` → `<skill-base-dir>/scripts/` (플러그인 안에서는 원래 경로가 없음)
  - 결과 캐시 `~/.claude/skills/skill-stocktake/results.json` → `<config folder>/managed/skill-stocktake/results.json` (플러그인 업데이트 때 지워지지 않게). `<config folder>`는 `CLAUDE_CONFIG_DIR`가 있으면 그 폴더, 없으면 `~/.claude`다. 전역 스킬 폴더와 `observations.jsonl` 경로도 같은 기준을 따른다
  - 위 내용을 알리는 안내 한 줄 추가
  - 커맨드 이름을 `/core:skill-stocktake`로, 이 사본이 평가하지 않는 "commands" 언급 삭제
  - Retire 예시의 `continuous-learning-v2` → `memory-curator`
- `skills/skill-stocktake/scripts/scan.sh`·`quick-diff.sh`: bash 5.2+에서 `~` 치환이 깨지던 경로 표시를 고치고, 홈 폴더에서 실행해 프로젝트 스킬 폴더와 전역 스킬 폴더가 같으면 한 번만 처리한다. 두 스크립트에 jq·node 확인을 추가하고, `scan.sh`의 프로세스 치환 `<(...)`을 표준입력 파이프로 바꿨다(Windows jq.exe). 최종 결과 조립에서 스킬 목록을 `--argjson` 대신 표준입력으로 넘긴다(스킬이 많을 때 인자 길이 한계). `scan.sh`의 frontmatter 읽기가 CRLF 줄끝 파일도 처리한다. 두 스크립트가 전역 스킬 폴더를 `CLAUDE_CONFIG_DIR` 기준으로 찾는다. `save-results.sh`: 처음 실행할 때 결과 캐시 폴더를 만든다.
- `skills/config-gc/SKILL.md`: 스킬 끄기를 `skillOverrides` `"off"`로 안내하고, 권한 항목 정리 예시를 사용자 범위 `~/.claude/settings.json`과 프로젝트 `.claude/settings.local.json`을 구분해 다루도록, `date -Iseconds`를 이식성 있는 형식으로 고쳤다. 관련 스킬 목록을 act 기준으로 정리(`workspace-surface-audit` → `skill-scout`, `configure-ecc`·`continuous-learning` 삭제, `security-review` → `security:security-review`(security 플러그인이 설치된 경우)), 와일드카드 검사에 bare `Bash` 추가. 3.1.0(ADR-047)에서 훅 검사 예시를 다시 고쳐 `CLAUDE_CONFIG_DIR`·`~/.claude`의 `settings.json`·`settings.local.json`, 현재 프로젝트 `.claude/settings*.json`, 플러그인 `hooks/hooks.json`, 같은 폴더의 다른 훅 스크립트까지 찾고, 결과를 `NO-REFERENCE-FOUND`(후보일 뿐 증거가 아님)로 표시하며, 프로젝트별로 grep에 추가하라던 안내 줄은 그 설명 문단으로 대신했다. 권한 항목 삭제 예시는 항목마다 시각이 붙은 백업을 만들고, 임시 파일에 쓴 뒤 성공할 때만 바꿔 끼우며, `jq`가 없으면 Python(`python3`, Windows는 `python`·`py -3`)으로 처리하고 둘 다 없으면 아무것도 바꾸지 않는다.
- `skills/skill-scout/SKILL.md`: 예시 표의 ECC 전용 스킬 이름(`article-writing`·`content-engine`)을 일반 이름으로 바꾸고 "Local ECC" → "Local", 관련 목록에서 `agent-sort`(act 미보유) 삭제, `search-first` → `research:search-first`(research가 설치된 경우). 3.1.0(ADR-047)에서 로컬 검색을 `CLAUDE_CONFIG_DIR` 기준으로 바꾸고, 로컬 폴더 마켓플레이스의 스킬이 있는 `plugins/cache`도 찾으며(같은 플러그인의 예전 버전이 겹치면 `installed_plugins.json`의 `installPath` 쪽을 보고), 설명 검색을 `SKILL.md`로 좁혔다.
- `skills/mcp-dependency-review/SKILL.md`: 관련 스킬 `mcp-server-patterns` → `agentic:mcp-builder`(agentic이 설치된 경우), `security-review`·`security-scan` → `security:security-review`·`security:security-scan`(security 플러그인이 설치된 경우).

### 원본 라이선스

```
MIT License

Copyright (c) 2026 Affaan Mustafa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
