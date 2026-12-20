# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- pytorch-patterns, ml-adoption-playbook, recsys-pipeline-architect, bengali-nlp
- 원 기여자: recsys-pipeline-architect — origin `community`, 원본 https://github.com/mturac/recsys-pipeline-architect(2026-11-29 확인 시 저장소가 삭제돼 404). xAI For You 알고리즘(Apache-2.0)의 패턴을 독립 재구현한 것으로 원 코드를 포함하지 않는다고 스킬에 명시돼 있다.

### 변경한 내용
- ml-adoption-playbook: `mle-workflow`(W4 예정) 참조를 일반 지시("Production ML workflow")로, 최상위 `origin:` → `metadata.origin`. `fastapi-patterns`·`django-patterns`는 "lang-toolkit 플러그인이 설치돼 있으면" 조건과 `lang-toolkit:` 이름으로.
- bengali-nlp: 관련 목록에서 `prompt-optimizer`(ECC 종속, 제외) 삭제. NFC 설명에 ড় ঢ় য় 주석 한 줄을 추가하고, NFC 예시 주석 한 줄을 고쳤다(조합 제외 문자라 NFC/NFD 모두 기본 글자 + 누크타 U+09BC로 남는다). grapheme 예시의 설치 안내를 `regex>=2026.11.15`로 고정하고 이유 주석 한 줄을 더했다(그 전 릴리스는 GB9c가 없거나(2024.6.22 이전) 깨져(2026.11.6~2026.11.9) ক্ষ를 둘로 나눈다). 관련 스킬 두 개는 "플러그인이 설치돼 있으면" 조건과 `agentic:`·`dev-toolkit:` 이름으로.
- pytorch-patterns: 재현성 예시에 `torch.use_deterministic_algorithms(True)`(와 `CUBLAS_WORKSPACE_CONFIG`·DataLoader 워커 시드 안내) 추가, `zero_grad(set_to_none=True)`를 PyTorch 2.0부터 기본값인 `zero_grad()`로, `@torch.no_grad()` 주석을 정확하게(순수 추론은 `torch.inference_mode()`) 고쳤다.
- recsys-pipeline-architect: 삭제된 원 저장소의 링크·설치 안내·부속 자료 목록을 "원 저장소 삭제(404), 이 사본만으로 완결" 안내로 바꿨다. 7번 원칙(부수 효과는 막지 않는다)에 오류 처리(고루틴 panic 복구, 기다리지 않는 promise의 `.catch()`, `asyncio.create_task` 참조 유지)를 덧붙였다.

## W4 추가 (0.1.0에 포함)
- mle-workflow — ECC 설치 프로필·"ECC SWE workflows" 표현 삭제, ECC 에이전트(`mle-reviewer`·`performance-optimizer`)는 일반 지시로, 공식 플러그인 에이전트는 "설치돼 있으면", act에 없는 스킬(repo-scan·github-ops·strategic-compact 등)은 act 스킬(codebase-onboarding·git-workflow)로 바꾸거나 삭제, `tdd-workflow`·`verification-loop` → dev-toolkit 이름. Related Skills 목록은 다른 act 플러그인 스킬을 "설치돼 있으면" 조건과 `<플러그인>:<이름>`으로 적었다.

## 에이전트 (ECC 내재화, 0.2.0)
pytorch-build-resolver — 출처 ECC@`4adeee6`(`agents/`), MIT
- 각 파일의 "Prompt Defense Baseline"(간접 프롬프트 주입 방어) 섹션은 그대로 둔다.
- 본문 세 곳을 현재 PyTorch에 맞게 고쳤다: 오류 문구(`Trying to backward through the graph a second time`), 그래디언트 체크포인트(`torch.utils.checkpoint.checkpoint(..., use_reentrant=False)`, Hugging Face 모델은 `model.gradient_checkpointing_enable()`), 혼합 정밀도(`torch.autocast("cuda", ...)`). 나머지는 원본 그대로.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): ml-adoption-playbook, recsys-pipeline-architect.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: mle-workflow.
