# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- accessibility, design-system, frontend-a11y, frontend-patterns, i18n-sync, make-interfaces-feel-better,
  motion-foundations, motion-patterns, motion-advanced, nextjs-turbopack, nuxt4-patterns, ui-to-vue, vite-patterns, vue-patterns, angular-developer(+ references)
- 원 기여자: frontend-a11y, i18n-sync, make-interfaces-feel-better, ui-to-vue — origin `community`. motion-* — author `jeff`.
- **angular-developer**: ECC가 Angular 공식 저장소의 `skills/dev-skills/angular-developer`(https://github.com/angular/angular, MIT, Copyright (c) 2010-2026 Google LLC)를 가져온 것. 원문 라이선스는 THIRD_PARTY_NOTICES.md.

### 변경한 내용
- angular-developer: 관련 스킬 `tdd-workflow` → `test-driven-development`(dev-toolkit).
- vue-patterns: 최상위 `origin:` → `metadata.origin`.
- motion-foundations·motion-patterns·motion-advanced: 최상위 `tags`·`category`·`author` → `metadata` 아래로, `metadata.origin: ECC` 추가.

## W4 추가 (0.1.0에 포함)
- react-patterns, react-performance, react-testing, react-native-patterns, seo, frontend-design-direction(+ scripts), yoruba-localization-testing(+ examples)
- **react-performance**: Vercel Labs `react-best-practices`(https://github.com/vercel-labs/agent-skills, MIT, © Vercel)를 각색한 것 — 스킬 본문의 출처·라이선스 표기를 그대로 둔다.
- frontend-design-direction: 원본 기여 PR(ECC #1659, UIZZE 연동 #2814) 표기를 유지했다. "ECC-specific" 표현을 일반 설명으로 바꿨다. 선택 기능으로 유료·인증형 UIZZE MCP 안내가 있다(사용자 동의 전제).
- 변경: ECC 규칙 파일(`rules/react/` 등) 링크 삭제, `react-build-resolver`·`/build-fix` → dev-toolkit `build-error-resolver`, `/react-*` 커맨드·`tdd-guide`·`seo-specialist` 삭제, `tdd-workflow` → `test-driven-development`, yoruba 예제 실행 경로를 `${CLAUDE_PLUGIN_ROOT}` 기준으로, 최상위 `origin` → `metadata`.
- 제외: ui-canvas(ECC 캔버스 런타임 필요).

## 에이전트 (ECC 내재화, 0.2.0)
react-build-resolver — 출처 ECC@`4adeee6`(`agents/`), MIT
- 각 파일의 "Prompt Defense Baseline"(간접 프롬프트 주입 방어) 섹션은 그대로 둔다.
- "MUST BE USED when a React build fails." → "Use when a React build fails.", 관련 항목의 ECC 규칙 파일·`/react-build`·`/react-review` 커맨드를 지우고 act 위치(`react-reviewer`와 스킬 모두 web-frontend, 3.0.0 재분류 전에는 `react-reviewer`가 dev-toolkit에 있었다)로 고쳤다. 순수 TypeScript 오류는 없는 `typescript-build-resolver` 대신 dev-toolkit `build-error-resolver`로 넘기고, Bun 감지를 `bun.lock`·`bun.lockb`·`bunfig.toml` 중 하나만 있어도 되게, Tailwind 점검을 v4(`@tailwindcss/postcss`·`@import "tailwindcss"`)와 v3로 나눴다.

## dev-toolkit에서 옮겨 옴 (3.0.0 재분류 B2)
dev-toolkit에서 그대로 옮긴 요소다. 파일 내용은 옮기기 전과 같고, 출처·변경 기록은 dev-toolkit `ATTRIBUTION.md`·`THIRD_PARTY_NOTICES.md`에 있던 것을 아래로 가져왔다.

### 에이전트: react-reviewer, vue-reviewer
- 출처 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa). dev-toolkit 최초 내재화분(리뷰어 에이전트)이다.
- 각 파일의 frontmatter 메타데이터와 "Prompt Defense Baseline" 섹션을 보존했다.
- ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`과 비교하면 두 파일 모두 바뀌었다. act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꾼 것이다.

### 스킬: web-artifacts-builder
- 출처 Anthropic Agent Skills(https://github.com/anthropics/skills), 커밋 `e4bb5d960d87126ff3b3a8af1a104b7db67560ba`.
- 라이선스: Apache License 2.0. 원문은 스킬 폴더의 `LICENSE.txt`이며 그대로 둔다.
- 변경(Apache-2.0 §4(b)에 따른 고지 — 아래 파일은 원본에서 수정됐다): `SKILL.md`, `scripts/init-artifact.sh`,
  `scripts/bundle-artifact.sh`. 나머지 파일(`LICENSE.txt`, `scripts/shadcn-components.tar.gz`)은 원본 그대로다.
- 재배포 시 `LICENSE.txt`와 이 변경 고지를 유지할 것.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): accessibility, angular-developer, design-system, frontend-a11y, motion-advanced, motion-foundations, motion-patterns, nextjs-turbopack, react-build-resolver, react-native-patterns, vue-patterns, vue-reviewer.
16KB가 넘는 references를 주제별로 나눴다(문장 수정 없음): angular-developer `signal-forms.md` → 핵심·고급 규칙·전체 예제 3개.
