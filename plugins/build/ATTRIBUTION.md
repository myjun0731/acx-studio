# 출처 (Attribution)

이 플러그인의 외부 출처 요소는 세 곳에서 왔다. 모두 분류 개편 B4 단계에서 dev-toolkit에서 이 플러그인으로 옮겼고,
옮기면서 내용은 바꾸지 않았다. 출처·변경 기록은 dev-toolkit의 `ATTRIBUTION.md`·`THIRD_PARTY_NOTICES.md`를 그대로
이어 받는다(AC-010-2).

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다.
- 재배포 시 본 표기와 아래 라이선스 원문(Superpowers는 각 스킬 폴더의 `LICENSE`)을 유지할 것.

## ECC

- 출처: https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa
- 비교 기준 커밋: `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` (v2.2.3)

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- 스킬 (dev-toolkit 0.2.0): inherit-legacy-style(origin `community`), git-workflow
- 스킬 (dev-toolkit 3차 추가): backend-patterns
- 에이전트 (dev-toolkit 3차 추가): build-error-resolver — Node/TS 빌드용. Java 빌드는 lang-toolkit의 java-build-resolver가 맡는다.
- 스킬 (dev-toolkit 6차 추가, ECC 내재화 W2, 0.11.0): coding-standards, error-handling, content-hash-cache-pattern,
  latency-critical-systems
- 스킬 (dev-toolkit 7차 추가, ECC 내재화 W5, 0.11.0에 포함): api-connector-builder(origin `ECC direct-port adaptation`),
  mailtrap-email-integration

#### 변경한 내용

위 커밋과 비교해 아래 파일을 수정했다. act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꾸고, 바뀐 API·제품명과
예제 코드 오류를 바로잡았다. 자세한 내용은 CHANGELOG.

- inherit-legacy-style, git-workflow, backend-patterns의 `SKILL.md`, 에이전트 build-error-resolver.
- coding-standards — ECC 규칙 파일 안내 삭제, `frontend-patterns`를 web-frontend 플러그인 조건부 안내로,
  "narrower ECC skill" → "narrower skill".
- error-handling — Go 예시를 pgx v5(`QueryRow(...).Scan`, `pgx.ErrNoRows`)로, fetch 재시도 예시가 HTTP 오류 상태를
  `AppError`로 바꿔 5xx도 재시도하게.
- content-hash-cache-pattern — 캐시 파일 이름에 `EXTRACTOR_VERSION`을 넣어 추출기가 바뀌면 무효화되게,
  읽기 오류(`OSError`·`TypeError`)도 캐시 미스로.
- latency-critical-systems — 스킬 frontmatter에 무의미한 `tools:` 삭제.
- api-connector-builder — `mcp-server-patterns` → `mcp-builder`, `github-ops` 삭제.
- mailtrap-email-integration — 최상위 `origin` → `metadata`.
- 외부 의존이 있는 스킬(api-connector-builder, mailtrap-email-integration)은 제목 아래에 `> **Requires:**` 줄로 필요한
  MCP·API 키·도구를 적었다.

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

## Superpowers

- 출처: https://github.com/obra/superpowers, 커밋 `22f0b463e7a5e579904dd6211a520321035526f7` (dev-toolkit 0.4.0에 추가)
- 라이선스: MIT, Copyright (c) 2025 Jesse Vincent. 원문은 각 스킬 폴더의 `LICENSE`에 있다.

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- 스킬: finishing-a-development-branch, systematic-debugging, using-git-worktrees

#### 변경한 내용

- 다른 스킬을 가리키는 원본의 Superpowers 접두사 표기를 act 플러그인 접두사로 바꿨다. 원본의 writing-skills 참조는
  act에 없어서 공식 `skill-creator:skill-creator`로 바꿨다.
- systematic-debugging의 `find-polluter.sh`를 고쳤다(테스트 파일 찾기, 테스트마다 실행 전후 상태 비교).
- 위 커밋과 비교해 수정한 파일: `finishing-a-development-branch/SKILL.md`, `systematic-debugging/SKILL.md`·
  `condition-based-waiting.md`·`defense-in-depth.md`·`root-cause-tracing.md`·`find-polluter.sh`,
  `using-git-worktrees/SKILL.md`. `systematic-debugging/condition-based-waiting-example.ts`는 원본 그대로다.

## wshobson/agents

- 출처: https://github.com/wshobson/agents, 커밋 `34e50fee32114afd9475f25d81492712f08cb71c` (2026-11-23, dev-toolkit 0.10.0에 추가)
- 라이선스: MIT, Copyright (c) 2024 Seth Hobson (아래 원문)

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- 에이전트: legacy-modernizer — 원본 `framework-migration` 플러그인의 변형을 가져왔다.

#### 변경한 내용

- 에이전트 `name:`에서 원본의 플러그인 접두사를 뺐다(`framework-migration-legacy-modernizer` → `legacy-modernizer`).
  본문은 원본 그대로다.

### 원본 라이선스

```
MIT License

Copyright (c) 2024 Seth Hobson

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

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): git-workflow, inherit-legacy-style, latency-critical-systems.
