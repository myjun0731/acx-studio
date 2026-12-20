# 출처 (Attribution)

이 파일은 두 가지를 기록한다. 첫째, 분류 개편 B4 단계에서 dev-toolkit에서 이 플러그인으로 옮겨 온 외부 출처 요소다.
옮기면서 내용은 바꾸지 않았고, 출처·변경 기록은 dev-toolkit의 `ATTRIBUTION.md`·`THIRD_PARTY_NOTICES.md`를 그대로 이어
받는다(AC-010-2). 둘째, [README](README.md#설치)의 설치 안내에 이름을 적은 외부 플러그인의 출처다.

- `docs/`의 안내 문서 3개와 `workflows/`의 워크플로 1개는 act 자체 저작물이라 여기 적지 않는다.
- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다.
- 재배포 시 본 표기와 아래 라이선스 원문(Superpowers와 pypict-claude-skill은 각 스킬 폴더의 `LICENSE`)을 유지할 것.

## ECC

- 출처: https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa
- 비교 기준 커밋: `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` (v2.2.3)

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- QA 스킬 (dev-toolkit 첫 내재화): browser-qa, ai-regression-testing, test-collaboration, windows-desktop-e2e
- 스킬 (dev-toolkit 0.2.0, 같은 커밋): module-regression, click-path-audit, e2e-testing
- 커맨드 (dev-toolkit 0.3.0): test-coverage (`commands/test-coverage.md`)
- 스킬 (dev-toolkit 4차 추가): benchmark

#### 변경한 내용

위 커밋과 비교해 아래 파일을 수정했다. 주로 act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꾸고, 바뀐
API·제품명과 예제 코드 오류를 바로잡았다. 자세한 내용은 CHANGELOG.

- 스킬 `SKILL.md`: browser-qa, ai-regression-testing, test-collaboration, windows-desktop-e2e, module-regression,
  click-path-audit, e2e-testing, benchmark.
- 스킬의 다른 파일: `module-regression/templates/REGRESSION.example.md`.
- 커맨드: `commands/test-coverage.md`.
- click-path-audit에 있던 Superpowers 접두사 표기를 act 플러그인 접두사로 바꿨다.
- `test-collaboration/templates/`는 원본 그대로다.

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

- 스킬: test-driven-development, verification-before-completion

#### 변경한 내용

- 다른 스킬을 가리키는 원본의 Superpowers 접두사 표기를 act 플러그인 접두사로 바꿨다.
- 위 커밋과 비교해 수정한 파일: `test-driven-development/SKILL.md`·`writing-good-tests.md`.
  `verification-before-completion/SKILL.md`는 원본 그대로다.

## pypict-claude-skill

- 출처: https://github.com/omkamal/pypict-claude-skill, 커밋 `fbda212bca79dfa7611be12527b102c89cc8faeb` (dev-toolkit 0.4.0에 추가)
- 라이선스: MIT, Omar Kamal Hosney. 원문은 `skills/pypict/LICENSE`에 있다.

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- 스킬: pypict (`SKILL.md`, `scripts/`, `references/`, `examples/`)

#### 변경한 내용

- `SKILL.md`, `scripts/pict_helper.py`·`scripts/README.md`, `references/examples.md`·`references/pict_syntax.md`,
  `examples/README.md`·`examples/atm-test-plan.md`·`examples/gearbox-test-plan.md`를 수정했다(예: 예시 통계·시험 표를
  실제 모델 기준으로 다시 계산, `pict_helper.py` 인코딩·종료 코드 수정). 자세한 내용은 CHANGELOG.

## wshobson/agents

- 출처: https://github.com/wshobson/agents, 커밋 `34e50fee32114afd9475f25d81492712f08cb71c` (2026-11-23, dev-toolkit 0.10.0에 추가)
- 라이선스: MIT, Copyright (c) 2024 Seth Hobson (아래 원문)

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

- 에이전트: test-automator — 원본 `unit-testing` 플러그인의 변형을 가져왔다.

#### 변경한 내용

- 에이전트 `name:`에서 원본의 플러그인 접두사를 뺐다(`unit-testing-test-automator` → `test-automator`).
- 본문의 제품명·버전을 갱신하고, 원본에 있던 없는 "TDD orchestrator" 참조를 `test-driven-development` 스킬로 바꿨다.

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

## 설치 안내에 이름을 적은 외부 플러그인

외부 코드·문구를 옮기지 않았다(고지 대상 아님, 설치 안내의 이름 기록).

| 이름 | 출처 | 커밋 | 라이선스 | 사용 방식 |
|---|---|---|---|---|
| qa-web-e2e, qa-visual-regression, qa-accessibility | testland | 3f673f05 | not confirmed (S2-06 unrunnable) | install guide only (no code or text ported) |

License files of the three plugins were not checked (S2-06). Confirm the source and license before installing them, and before any port.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): ai-regression-testing, benchmark, browser-qa, click-path-audit, pypict, test-collaboration.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: windows-desktop-e2e.
