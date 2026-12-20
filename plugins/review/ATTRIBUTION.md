# 출처 (Attribution)

이 플러그인의 외부 출처 요소는 모두 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 왔다. 분류 개편 B4 단계에서 dev-toolkit과 sdlc에서 이 플러그인으로
옮겼고, 옮기면서 내용은 바꾸지 않았다. 출처·변경 기록은 보내는 플러그인의 고지를 그대로 이어 받는다(AC-010-2).
`workflows/`의 워크플로 2개는 act 자체 저작물이라 여기 적지 않는다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다.
- 재배포 시 본 표기와 아래 MIT 원문을 유지할 것.

## dev-toolkit에서 옮겨 온 요소 (분류 개편 B4)

### 0.3.0에 내재화한 스킬
- conventional-commit-review — 원본 그대로.

### 7차 추가 (ECC 내재화 W5 — 외부 MCP·API 필요)
- codehealth-mcp — origin `community`. ECC MCP 템플릿·`ECC_DISABLED_MCPS`·"Pairing with ECC" 표를 일반 안내로 바꾸고,
  `verification-loop`·`tdd-workflow`·`/quality-gate`를 act 이름으로 바꿨다.
- plankton-code-quality — origin `community`(Plankton 원작 @alxfazio 표기 유지). "Pairing with ECC"·"ECC v1.8 Additions"
  (`ECC_HOOK_PROFILE` 등)를 걷어내고, act `core`의 Prettier 훅과 충돌할 수 있다는 안내로 바꿨다.
- 외부 의존이 있는 스킬은 제목 아래에 `> **Requires:**` 줄로 필요한 MCP·도구를 적었다.

## sdlc에서 옮겨 온 요소 (분류 개편 B4)

### ECC 내재화 W3 (sdlc 0.5.0)
- production-audit — origin `community`. 관련 스킬 `tdd-workflow`·`verification-loop`를
  `test-driven-development`·`verification-before-completion`으로 바꿨다.

## 원본 라이선스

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
