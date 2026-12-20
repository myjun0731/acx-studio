# 출처 (Attribution)

이 플러그인의 외부 출처 요소는 모두 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)에서 왔다.
`workflows/`의 워크플로는 act 자체 저작물이라 여기 적지 않는다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`(`ECC`)을 보존한다.
- 재배포 시 본 표기와 아래 MIT 원문을 유지할 것.

## ECC

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B3)

아래 요소는 dev-toolkit이 ECC에서 내재화해 두었던 것을 분류 개편 B3 단계에서 이 플러그인으로 옮겼다.
옮기면서 내용은 바꾸지 않았다. 출처·변경 기록은 dev-toolkit의 `ATTRIBUTION.md`·`THIRD_PARTY_NOTICES.md`를 그대로 이어 받는다.

- 스킬: api-design, architecture-decision-records (dev-toolkit 0.2.0에 추가, ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`)
- 스킬: hexagonal-architecture (dev-toolkit 2차 추가, 출처 ECC)
- 스킬: contract-first (dev-toolkit 3차 추가, 출처 ECC)
- 에이전트: architect (dev-toolkit 2차 추가, 출처 ECC)

#### 변경한 내용
- api-design, architecture-decision-records, hexagonal-architecture, contract-first의 `SKILL.md`와 에이전트 architect:
  위 커밋과 비교해 수정했다. act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꾸고,
  바뀐 API·제품명과 예제 코드 오류를 바로잡았다. 자세한 내용은 CHANGELOG.
- 위에 적은 곳 말고는 원본 그대로.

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

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): architecture-decision-records, contract-first, hexagonal-architecture.
