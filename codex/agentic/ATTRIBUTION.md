# 출처 (Attribution)

이 플러그인의 스킬은 외부 MIT 라이선스 프로젝트에서 선별 내재화했다.

## 에이전트 평가·보안·벤치마크
- agent-security-hardening, benchmark-optimization-loop — 출처 ECC (https://github.com/affaan-m/ECC), MIT, © 2026 Affaan Mustafa
- agent-architecture-audit — 출처 oh-my-agent-check (ECC 경유 재배포), MIT

## 멀티에이전트·병렬·자율 루프
- parallel-execution-optimizer, agentic-os, loop-design-check, continuous-agent-loop,
  iterative-retrieval, cost-aware-llm-pipeline — 출처 ECC, MIT
- blueprint — 출처 community (ECC 경유 재배포), MIT

각 스킬의 SKILL.md frontmatter에 origin/license를 보존했다. 재배포 시 본 표기와 이 파일 끝의 MIT 원문을 유지할 것.
origin이 `ECC`·`ECC-community`·`community`·`oh-my-agent-check`인 스킬은 모두 ECC 저장소에 실린 사본에서 가져왔고,
ECC의 MIT 라이선스(아래 원문) 조건으로 재배포한다. origin이 `personal`인 스킬은 act 작성물이다(MIT).
mcp-builder(Apache-2.0)는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 따로 적는다.

## 4차 추가 (에이전트 하네스·디버깅)
agent-harness-construction, agent-introspection-debugging — 출처 ECC, MIT

## 5차 추가 (ECC 내재화 W3, 0.4.0)
agentic-engineering, ai-first-engineering, agent-eval, eval-harness, recursive-decision-ledger, regex-vs-llm-structured-text,
token-budget-advisor, data-scraper-agent, agent-payment-x402, santa-method — 출처 ECC@`4adeee6`, MIT
- 원 기여자: santa-method — Ronald Skelton (RapportScore.ai). token-budget-advisor·data-scraper-agent·agent-payment-x402 — origin `community`.
- 변경: agent-eval·eval-harness·recursive-decision-ledger — 스킬 frontmatter의 무의미한 `tools:` 삭제. agent-eval·eval-harness·token-budget-advisor·data-scraper-agent·agent-payment-x402 본문은 그 뒤 7차에서 더 고쳤다(아래).
  santa-method — 연동 표의 `Verification Loop` → `verification-before-completion`(dev-toolkit), ECC 전용 `Continuous Learning v2` 행 삭제, `Strategic Compact` → 일반 "Context compaction".
  token-budget-advisor — `context-budget`(W4 예정) 링크를 빼고 그 스킬이 쓰던 추정식만 남김.

## 6차 추가 (ECC 내재화 W4, 0.4.0에 포함)
agent-runtime-gateway-smoke-test, agent-self-evaluation, autonomous-loops, context-budget, council, council-multi-model, dev-team,
dmux-workflows, dynamic-workflow-mode, enterprise-agent-ops, gan-style-harness, hookify-rules, prompt-caching-strategy,
ralphinho-rfc-pipeline, rules-distill, skill-comply, skill-host-compat, team-agent-orchestration, team-builder — 출처 ECC@`4adeee6`, MIT
- 원 기여자: dev-team·team-builder — origin `community`, gan-style-harness — `ECC-community`.
- ECC 런타임 제거: autonomous-loops의 NanoClaw REPL 섹션(표·목차 포함), dmux-workflows의 ECC Helper 섹션, gan-style-harness의 `/project:gan-*` 커맨드·`gan-harness.sh` 실행 경로(수동 `claude -p` 루프만 남김), dynamic-workflow-mode의 ECC2 문장, team-agent-orchestration의 Hermes, skill-host-compat의 ECC 저장소 검증 스크립트(수동 점검 절차로 대체).
- hookify-rules: 공식 `hookify` 플러그인 필요를 맨 위에 명시하고, ECC 전용 런타임 설명을 빼고 커맨드를 공식 플러그인 이름(`/hookify:list` 등)에 맞췄다.
- **skill-comply 보안 수정**: 시나리오 에이전트(`claude -p`)에 호스트 환경변수 전체와 무제한 Bash를 넘기던 것을, 허용목록 환경변수와 범위를 좁힌 Bash 규칙(+ curl·wget·ssh·WebFetch 등 차단)으로 바꿨다. 원본에 있던 셋업 명령 검사의 빈틈 2개도 막았다 — `tar --file=host:archive`(원격 셸 실행) 형태를 거부하고, `npm install`은 sandbox에 `.npmrc`·`.yarnrc` 등이 있거나, `package.json`에 레지스트리 버전이 아닌 의존성(git·URL·file·`user/repo`·workspaces)이 있거나, lockfile의 `resolved`가 공식 레지스트리가 아니면 거부한다. npm은 호스트의 `GIT_*`·`npm_config_*` 없이, git을 실행할 수 없는 환경으로 돌린다. SKILL.md에 보안 주의를 추가하고 테스트 데이터의 `tdd-workflow`를 `test-driven-development`로, 테스트 환경변수 `ECC_*`를 `SKILL_COMPLY_*`로 바꿨다.
- council-multi-model: 스크립트 경로를 `${CLAUDE_PLUGIN_ROOT}` 기준으로, 임시 폴더 접두어 `ecc-council-review-` → `council-review-`. 명시적 동의가 있을 때만 OpenAI Codex로 내용을 보내는 동작은 원본 그대로다. 스크립트가 Windows에서도 셸 없이 실제 `codex.exe`를 찾아 실행하도록(`CODEX_BIN`, `PATH`의 `codex.exe`, npm 패키지에 든 네이티브 바이너리 순) 고쳤고, SKILL.md에 이 동작과 Codex 버전 고정(`0.146.0`) 설명을 더했다.
- 그 외 공통: `verification-loop`·`tdd-workflow` → dev-toolkit 이름, ECC 에이전트·커맨드 참조를 act 에이전트나 일반 지시로, 최상위 `origin`·`tools:` 키 정리.
- 제외: plan-canvas(ECC 캔버스 런타임 필요). roundhouse-x402는 제외 확정(실제 자금 결제 안내).

## 7차 변경 (2.1.0, Claude 전용 전환·검증)
ECC@`4adeee6` 원본과 diff로 대조한 결과다. 원본과 SKILL.md가 같은 스킬: agentic-engineering, ai-first-engineering, enterprise-agent-ops, ralphinho-rfc-pipeline. 나머지는 스킬별로 아래에 적었다(`tools:`·`origin` 정리만 한 것은 생략).

**Claude Code / Claude API용으로 재설계**
- agent-eval — Aider·Codex 등 코딩 에이전트 비교 CLI(`agent-eval` YAML 태스크)를 Claude Code 구성(모델·effort·플러그인·스킬·CLAUDE.md 변형) 비교로 다시 썼다. (a) `claude plugin eval`(케이스·그레이더·ablation) 경로와 (b) `claude -p --output-format json` 기반 헤드리스 하네스(파이썬 스크립트, worktree 격리) 경로.
- data-scraper-agent — Gemini Flash(무료 티어·모델 폴백 체인)를 Claude API(`anthropic` SDK, `claude-haiku-5-5`, 프롬프트 캐싱·구조화 출력·SDK 재시도, 선택 Message Batches)로 바꿨다. 스크랩 텍스트를 `<scraped_items>` 데이터 블록에 넣고 꺾쇠를 이스케이프하는 프롬프트 주입 방어, 비용표 교체.
- skill-host-compat — Codex/Cursor용 ECC 스킬 린트를 Claude Code 호환성 점검(프론트매터 키·이름·목록 길이·치환·위치/우선순위·호출 플래그·`context: fork`·플러그인 네임스페이스)으로 재설계. 관련 스킬은 "(core 플러그인이 설치돼 있으면)" 조건부.
- context-budget — Codex `/status` 라우팅을 빼고 Claude Code `/context`·`/usage`·`/skill-doctor`·상태 줄 `context_window` 필드로 라우팅.
- dmux-workflows — 하네스 혼합(Codex·OpenCode) 패턴을 Claude Code 세션 전용으로, dmux와 Claude Code 기본 병렬(worktree 세션·worktree 서브에이전트·백그라운드 세션) 비교 표 추가, ECC Helper 섹션 삭제.
- team-agent-orchestration — Codex·Hermes 소유자 예시를 Claude Code 이름 있는 서브에이전트·agent teams·worktree 세션으로, "카드 → Claude Code" 매핑 표 추가.
- gan-style-harness — `/project:gan-*`·`gan-harness.sh`를 빼고 수동 `claude -p` 루프로(planner·evaluator 파일, 권한 플래그, dev 서버는 스크립트가 띄움).
- team-builder — `claude agents` 탐색을 `.claude/agents/`·`~/.claude/agents/`·플러그인 `agents/` 글롭으로, frontmatter `name`/`description` 우선.
- agentic-os — 존재하지 않는 `--cwd`·`--command` 플래그를 `claude -p` + 스케줄러 작업 디렉터리로, `.claude/mcp.json` → `.mcp.json`, 헤드리스 권한 사전 승인 안내.
- dynamic-workflow-mode — Claude Code 내장 dynamic workflows(`Workflow` 도구)와 구분하는 문단 추가, ECC2 문장을 일반 체크포인트 안내로.

**agent-payment-x402**
- MCP 서버를 실행 파일이 없는 `agentwallet-sdk`에서 `agentpay-mcp@4.3.0`(npx `-y`, 고정 버전)으로 바꿨다. 도구 이름을 4.3.0 등록명(`get_balances`·`send_payment`·`x402_pay`·`check_budget`·`get_transaction_history`, 정책은 오케스트레이터 전용 `set_spend_policy`)으로 맞췄다.
- 예산 사전 점검을 `check_spending` 숫자 비교에서 `check_budget`의 문자열 `remainingInPeriod`를 `BigInt`(wei)로 비교하는 fail-closed 코드로 바꿨다.
- OKX 판매자 가이드 URL을 `master` 브랜치로, Python 판매자 가이드(`python/x402/SELLER.md`) 행 추가, Python 판매자 결정 행을 그 가이드로.
- MCP 설정의 `AGENT_PRIVATE_KEY`·`AGENT_WALLET_ADDRESS`를 `${VAR}` 환경변수 확장으로(커밋되는 `.mcp.json`에 비밀 리터럴 금지).
- `security-review` 참조를 "(security 플러그인이 설치돼 있으면) `security:security-review`"로.

**ECC 흐름·명령 제거, 다른 플러그인 참조는 조건부로**
- agent-harness-construction — ECC `scripts/work-items.js`·`ECC_SESSION_ID` 검증 흐름을 일반 결정적 산출물 검사 예시로.
- agent-introspection-debugging — `verification-loop` → "(dev-toolkit 플러그인이 설치돼 있으면) `qa:verification-before-completion`", `continuous-learning-v2` 줄은 일반 지시("Record the failure pattern in project notes…")로 교체, `workspace-surface-audit` 삭제, 제목 "Integration with ECC" → "Integration with other skills", "narrower ECC skill" → "narrower skill".
- agent-runtime-gateway-smoke-test — curl에 `--connect-timeout 5 --max-time 15`와 타임아웃(`000`) 판정 문장, `hermes-imports` 삭제, `verification-loop` → 조건부 `qa:verification-before-completion`.
- agent-architecture-audit — `security-review/scan` → 조건부 `security:security-review`·`security:security-scan`, `autonomous-agent-harness` 삭제, `tools:` 삭제.
- agent-security-hardening — `security-review`·`security-scan`을 조건부 `security:` 참조로, 보이지 않는 이슈를 가리키던 "the issue-defined hard maximum" → "a hard maximum".
- benchmark-optimization-loop — ECC 저장소 링크를 스킬 이름으로, `benchmark`를 조건부 `qa:benchmark`로, `benchmark-methodology` 삭제.
- agent-self-evaluation — `origin` → `metadata.origin`, 평가 스크립트를 `${CLAUDE_SKILL_DIR}` 경로로, 훅 예시를 Claude Code settings 형식(`hookSpecificOutput.additionalContext`, `if`)으로, `evaluate.py`에 UTF-8 입출력·디렉터리/읽기 오류 처리·TTY 입력 거부, 예시 수치(단어 수·요약·VERDICT)와 httpx 재시도 설명 정정.
- autonomous-loops — NanoClaw REPL 삭제와 번호·목차 재정렬, `claude -p` 단계에 쓰기 권한 플래그, `references/infinite-command.md` 추가(act 작성).
- blueprint — ECC 설치 안내를 act 설치 안내로, 커맨드 `/agentic:blueprint`, `references/plan-template.md`·`review-checklist.md`·`plan-mutation.md` 추가(act 작성).
- continuous-agent-loop — `plankton-code-quality`를 조건부 `dev-toolkit:` 참조로, `/quality-gate`·`nanoclaw-repl`·`/harness-audit`를 일반 지시로, autonomous-loops 섹션 안내.
- council·dev-team — `planner`·`architect`·`code-reviewer`·`knowledge-ops`·`/save-session`·`/epic-*` 등을 조건부 `dev-toolkit:`·`sdlc:` 참조나 일반 지시로.
- council-multi-model — 6차 기록 외에, ECC 회귀 테스트 안내 삭제.
- cost-aware-llm-pipeline — 모델 ID·가격표를 현행 모델(Haiku 5.5·Sonnet 5.5·Opus 5.5 등)로, 퇴역 모델 표기, 캐싱 최소 길이 안내 정정.
- eval-harness — 없는 `/eval` 명령과 ECC `scripts/lib/eval-harness/` 섹션을 수동 절차로, Jest 30 `--testPathPatterns`.
- hookify-rules — 6차 기록 외에, `warn`/`block` 동작 설명을 공식 플러그인 동작(사용자 메시지·stop 차단)에 맞춤.
- iterative-retrieval — 의사코드가 두 번째 사이클 결과를 버리던 순서 오류와 예시 수치 정정, ECC 참조 삭제.
- loop-design-check·parallel-execution-optimizer·recursive-decision-ledger — 설명 한 줄·`tools:` 정리.
- prompt-caching-strategy — 금액 표기를 USD로, ECC 테스트 실행·`prompt-optimizer` 참조 삭제.
- regex-vs-llm-structured-text — 한 DOTALL 정규식이 다음 문항을 삼키던 파서를 문항 블록 단위 파싱으로.
- rules-distill — 스크립트 경로를 `${CLAUDE_PLUGIN_ROOT}`로, 결과를 `${CLAUDE_PLUGIN_DATA}`에, 플러그인 skills 디렉터리 인자, 스크립트에 jq 확인·CRLF 처리·정렬 보존·중복 스캔 방지.
- santa-method — 6차 기록 외에, `.format()` 중괄호 이스케이프·반환값 형태·최대 반복 상한 등 예시 코드 버그 수정.
- skill-comply — 6차 기록 외에, `tests/test_run.py`·`tests/test_setup_command_split.py` 추가(act 작성).
- token-budget-advisor — 정확도 문구를 출처 측정치로 한정, 스페인어 예시·오타·원 저장소 링크 정정.

## 8차 추가 (에이전트 설계 기법, 0.5.0)
blackboard-coordination, lats-tree-search — act 작성, MIT. agent-harness-construction(CodeAct·점진적 공개·관찰 마스킹 절),
parallel-execution-optimizer(LLMCompiler·투기적 실행 절), continuous-agent-loop(관찰 마스킹 참조 1줄)에 act 작성 본문을 더했다(원본 ECC, MIT).
아래 논문의 개념을 참고해 본문을 새로 썼다. 원문 문장·그림·코드는 옮기지 않았다.
- CodeAct — Wang et al., "Executable Code Actions Elicit Better LLM Agents", ICML 2024, arXiv:2402.01030
- LLMCompiler — Kim et al., "An LLM Compiler for Parallel Function Calling", ICML 2024, arXiv:2312.04511
- 블랙보드 — Han, "Exploring Advanced LLM Multi-Agent Systems Based on Blackboard Architecture", arXiv:2507.01701;
  "LLM-based Multi-Agent Blackboard System for Information Discovery in Data Science", arXiv:2510.01285
- LATS — Zhou et al., "Language Agent Tree Search Unifies Reasoning, Acting, and Planning in Language Models", ICML 2024, arXiv:2310.04406
- 관찰 마스킹 — Lindenbauer et al., "The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management", arXiv:2508.21433
- 투기적 도구 실행·점진적 공개 — 특정 출처의 내용을 옮기지 않은 일반 설계 원칙으로 작성했다.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): agent-architecture-audit, agent-harness-construction, agent-payment-x402, agentic-os, blueprint, context-budget, council-multi-model, data-scraper-agent, dev-team, enterprise-agent-ops, eval-harness, hookify-rules, loop-design-check, parallel-execution-optimizer, ralphinho-rfc-pipeline, recursive-decision-ledger, regex-vs-llm-structured-text, santa-method, skill-comply, team-agent-orchestration, team-builder, token-budget-advisor.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: agent-payment-x402, autonomous-loops, data-scraper-agent.
16KB가 넘는 references를 주제별로 나눴다(문장 수정 없음): agent-payment-x402 `upstream-x402.md` → 구매자·판매자 2개, data-scraper-agent `implementation.md` → 단계별 3개.

## 결함 조치 (2026-12)
- benchmark-optimization-loop, prompt-caching-strategy — 설명을 300자 이하로 줄였다(트리거 문구 유지).
- token-budget-advisor — 설명에서 빠졌던 트리거 문구('brief answer', 'save tokens', 'answer at 50%')를 되살렸다.
- autonomous-loops·continuous-agent-loop — 패턴 결정 트리를 autonomous-loops 하나로 모으고, 호환용 표기를 없앴다.
- ralphinho-rfc-pipeline — 단위 필드·티어를 autonomous-loops `references/ralphinho-dag.md`(정본)에 맞추고 요약으로 바꿨다.
- agent-harness-construction — 관찰 마스킹의 캐시 영향 설명 정정, CodeAct의 Claude Code 문장을 샌드박스 전제에 맞게 고쳤다.
- agent-payment-x402, data-scraper-agent — 본문 일부를 문장 수정 없이 `references/`로 옮겨 12KB 아래로 맞췄다.
- council-multi-model — Codex 인증은 `codex login`이 필요하다는 안내를 더했다.
- rules-distill — 인벤토리를 jq 명령줄 인자 대신 stdin으로 넘긴다.
- skill-comply — npm 셋업 격리 강화(init의 .npmrc 거부, 허용목록 env), Windows npm.cmd 실행, 완료되지 않은 셋업 명령(실행하지 않았거나 실패한 명령) 보고("Incomplete setup"),
  셸 내장 셋업 명령(`cd`·`pushd`·`popd`)을 실행하지 않고 보고서의 "Setup working directory"에 따로 적음(모든 셋업 명령은 샌드박스 루트에서 돈다),
  프록시·CA 환경변수 전달, 생성기·분류기 `claude -p`를 도구 없이 임시 디렉터리에서 실행. 단위 테스트를 함께 고쳤다(act 작성).
- 그 밖에 dev-toolkit 조건 표기를 실제 대상 플러그인 이름으로, 다른 플러그인 참조에 설치 조건을 붙였다.

## 원본 라이선스 (ECC)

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
