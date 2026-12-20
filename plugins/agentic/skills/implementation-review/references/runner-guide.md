# implementation-review — 실행기 사용 안내

SKILL.md에서 옮긴 세부 절이다(본문 크기 상한, ADR-046). 스크립트는 이 스킬의 `scripts/`에 있다.

## 복수 세션 실행

같은 저장소의 동일한 커밋을 가리키는 서로 다른 Git 연결 작업 트리를 준비한다. 실행 폴더는 세션이 유지되는 위치로 고정한다. 각 실행마다 별도 폴더에 request.json을 두고 이 스킬의 scripts/dispatch.cjs를 호출한다. Node.js 24와 로그인된 Claude CLI가 필요하다.

~~~powershell
node $runner run $request
node $runner status $request
node $runner decide $request $decision
~~~

$runner는 dispatch.cjs의 절대 경로다. $request와 $decision은 JSON 파일 경로다. run만 Claude를 호출한다. status와 decide는 로컬에서 처리한다.

~~~json
{
  "budget": 1200,
  "attempts": 3,
  "limit": 2,
  "tasks": [
    {
      "id": "sample",
      "tree": "C:/path/to/linked/checkout",
      "tokens": 500,
      "reads": [],
      "writes": ["cases/sample.json"],
      "dependsOn": [],
      "prompt": "Return a JSON object with a single key total equal to 20 plus 22.",
      "check": {"type":"json","expected":{"total":42}}
    }
  ]
}
~~~

- tasks에 작업별로 다른 tree를 배정한다. limit은 동시 작업 수로 1~5, attempts는 최초 호출 포함 작업별 최대 1~5회다. budget과 tokens는 계획용 추정량으로 실제 비용을 제한하지 않는다.
- reads와 writes는 충돌 계획용 상대 경로다. 도구를 비활성화한 Claude CLI에 prompt와 출력 경로, 승인된 선행 제안의 전체 내용과 재작업 근거를 전달한다. 요청에 필요한 코드만 직접 포함하고 외부 전달이 허용된 자료만 사용한다. 저장소 전체를 자동으로 읽거나 수정하지 않는다.
- 작업당 제안 파일은 하나다. check.type은 text 또는 json이다. expected는 전체 값 비교, includes는 원문에 존재해야 하는 문자열 배열이다. 적어도 하나가 필요하다. 조건 불일치 시 같은 세션에서 자동 재시도한다. 생성된 코드를 자동 실행하지 않는다.
- report.json은 요청 옆에 기록된다. 각 작업의 history에서 file과 sha256을 확인하고 실제 의도와 반례를 별도로 검토한다. 파일은 작업 트리의 .agt-proposals 아래에 보관한다. 이 폴더와 로컬 요청, 판정, 보고서 파일은 커밋하지 않는다.
- 판정 형식은 {"task":"sample","sha256":"실제 해시","pass":true,"evidence":"실제 검증 근거"}이다. 반려 시 pass를 false로 두고 evidence에 수정 조건을 쓴다. decide 다음에 run으로 재개하면 반려된 건을 다시 요청한다. 한 단계의 모든 작업이 승인된 뒤에만 다음 단계가 열린다.
- interrupted는 CLI 오류 등으로 중단된 상태다. 원인을 해결한 뒤 같은 폴더에서 run으로 남은 횟수 안에서 새 세션을 시작한다. 강제 종료로 .dispatch.lock이 남으면 기록된 PID와 실행 상태를 확인하고 실행이 끝난 경우에만 잠금 파일을 따로 옮긴다. blocked는 한도 도달이다. 다른 요청이나 기준 커밋은 새 폴더를 사용한다.
- 종료 코드 0은 명령 처리 성공이다. 완료 여부는 summary.complete로 판단한다. 1은 입력 또는 실행 오류, 2는 차단 또는 중단이다. 승인도 병합이나 파일 적용을 수행하지 않는다. SDLC에 판정을 입력할 때는 적용본과 검토 대상의 해시를 다시 확인한다.
- 기본 설정은 로컬 훅을 유지한다. 훅 호환성 문제를 확인했을 때만 run의 마지막 인수로 --skip-hooks를 지정한다. 해당 호출의 모든 훅이 꺼진다.

## Java 다중 파일 제안

JDK 17 이상과 Claude CLI를 준비한다. 저장소 밖의 새 요청 폴더에 검토자가 작성한 Check.java와 request.json을 둔다. 아래 경로는 실제 절대 경로로 바꾼다. tree는 repo와 HEAD가 같은 별도의 연결된 Git 작업 트리여야 한다.

~~~json
{"repo":"C:/project","tree":"C:/review/project","files":["src/Votes.java","src/Gate.java"],"prompt":"패키지 없는 Votes(boolean review, boolean tests) 레코드와 Gate.ready(Votes)를 구현한다. 두 조건이 모두 참이어야 한다."}
~~~

- node scripts/batch.cjs DIR propose 로 제안한다. DIR은 요청 폴더다. 같은 실행 위치를 유지한다. 새 Java 파일 2~12개만 허용하며 Check.java는 예약된다. 기존 파일 수정은 지원하지 않는다.
- 모든 diff와 Check.java를 검토한 후 node scripts/batch.cjs DIR verify HASH 로 표시된 해시를 승인한다. javac과 java로 Check.main을 실행하고 종료 코드로 판정한다. 실패는 예외나 비정상 종료로 표현한다. 작업 트리는 OS 샌드박스가 아니다. 로컬 권한으로 실행해도 안전한 코드만 승인한다.
- 검증 실패(종료 코드 2) 시 batch.json의 로그와 경로에 민감한 정보가 없는지 확인한다. node scripts/batch.cjs DIR retry HASH 는 최대 4000자의 로그를 같은 세션에 보내며 최초 포함 3회까지 제안한다. 새 해시로 검토와 검증을 반복한다. propose와 retry의 마지막 인수로만 선택적으로 --skip-hooks를 사용한다.
- 검증 성공 후 최종 검토하고 node scripts/batch.cjs DIR integrate HASH 로 원본에 새 파일을 추가한다. 커밋은 별도다. 요청 폴더와 판정 기록은 신뢰할 수 있는 로컬에 보관하고 직접 편집하지 않는다. 실행 오류(종료 코드 1)나 강제 종료 후에는 남은 파일과 .batch.lock의 PID를 확인한다.

## 기존 파일 수정과 병렬 검토

Node.js 24와 Git을 준비한다. 스킬 폴더에서 다음 명령을 실행한다. 각 DIR은 저장소 밖의 별도 요청 폴더다. request.json 예시는 다음과 같다.

~~~json
{"repo":"C:/project","files":["bound.js"],"prompt":"기존 함수의 반환값을 0에서 10 사이로 제한한다."}
~~~

같은 DIR의 Check.js에 다음처럼 독립 테스트를 작성한다.

~~~js
const bound = require('./bound.js');
for (const x of [-1,0,6,10,11]) {
  if (bound(x) !== Math.min(10,Math.max(0,x))) throw Error('input '+x);
}
~~~

- node scripts/patch.cjs propose DIR 로 시작한다. DIR을 최대 다섯 개 나열하면 대상 경로 중복을 먼저 검사하고 별도 Claude 세션으로 병렬 요청한다. 한 작업은 동일 확장자의 UTF-8 파일 1~12개다. 현재 미커밋 내용까지 대상 파일 전체와 prompt가 전송된다. 외부 전송 가능한 파일만 지정한다. 신뢰하는 요청 폴더에 원본과 제안이 patch.json으로 저장된다.
- node scripts/patch.cjs status DIR 로 diff와 HASH를 확인한다. 병렬 작업 일부가 실패하면 성공한 폴더는 status로 조회한다. 해시마다 전체 변경과 반례를 사람이거나 GPT가 검토한다.
- node scripts/patch.cjs verify DIR HASH 로 임시 폴더에서 지정 소스와 테스트만 실행한다. 로컬 권한으로 실행되므로 OS 격리가 필요한 코드는 실행하지 않는다. .js, .cjs, .mjs, .ts는 Node 구문 검사와 실행, .py는 Python 3 컴파일과 실행, .java는 JDK 컴파일과 실행을 수행한다. 테스트명은 Check에 같은 확장자를 붙인다. TypeScript는 Node가 직접 실행하는 문법만 지원하며 정적 타입 검사는 별도다. 프로젝트 의존성은 복사하지 않는다.
- 실패 시 종료 코드 2와 로그를 확인한다. 수동 반려는 DIR의 feedback.txt에 반례를 쓰고 node scripts/patch.cjs reject DIR HASH 로 기록한다. 로그나 반례를 전송해도 되는지 검토한 뒤 node scripts/patch.cjs retry DIR HASH 로 같은 세션에 재요청하고 새 해시를 검증한다. 최초 포함 3회까지 가능하다. propose와 retry에만 마지막 인수로 --skip-hooks를 선택할 수 있다.
- node scripts/patch.cjs integrate DIR HASH 로 통과한 제안을 적용한다. 제안 단위로 적용하며 HEAD나 원본이 달라지면 중단한다. node scripts/patch.cjs rollback DIR HASH 로 같은 HEAD에서 되돌린다. 별도 편집이 감지된 파일은 덮어쓰지 않는다. 새 디렉터리는 남을 수 있다.
- 실행 중 다른 편집을 피한다. 강제 종료 후에는 요청 폴더의 .patch.lock과 저장소의 .agt-patch.lock에 적힌 PID가 종료됐는지 확인한 뒤 남은 잠금을 옮긴다. status에서 applying이면 integrate 또는 rollback, reverting이면 rollback으로 재개한다. 충돌은 먼저 수동 검토한다.

## 통합 실행

스킬 폴더에서 node scripts/flow.cjs DIR 명령 하나로 현재 실행 가능한 묶음의 제안을 요청한다. 기본 동작은 run이다. 별도 승인이 필요한 단계에서 멈춘다. 기존 파일 수정 절의 실행 환경, 테스트 제약과 외부 전송 주의사항도 적용한다.

- 준비 단계에서 저장소와 서로 포함되지 않는 신뢰하는 새 DIR에 goal.json을 작성한다. 예시는 {"repo":"C:/project","goal":"bound.js에 0부터 10까지 입력값을 제한하는 CommonJS 함수를 구현한다","limit":2,"budget":5000}이다.
- node scripts/flow.cjs DIR split 으로 Claude에 목표와 추정 예산을 보내 flow.json 초안을 만든다. 직접 작성해도 된다. 예시는 아래와 같다. plan 명령으로 순서와 토큰 추정치를 확인한다. budget은 계획상 합계만 제한한다. limit은 동시 요청 수로 1~5다.
- GPT가 대상 경로, 프롬프트, 의존성과 외부 전송 범위를 검토한다. 각 작업에 DIR/작업ID.확장자 형식의 독립 테스트를 작성한다. 예시의 DIR/clamp.js에는 앞 절의 Check.js 내용을 넣는다. 첫 run 전에 계획을 확정한다. 이후 HEAD, 테스트 또는 계획을 변경하려면 새 DIR을 사용한다.
- run은 현재 묶음에서 제안이 없는 작업만 요청한다. 목표, 작업 지시, 대상 원본과 명시한 직접 선행 작업의 적용 소스가 전달된다. 개별 검증에서는 직접 및 간접 선행 작업의 적용 소스를 임시 폴더에 함께 배치한다. Java는 Java 파일만 함께 컴파일한다. 패키지 설치는 수행하지 않는다.
- node scripts/flow.cjs DIR show ID 로 검토한다. 이후 같은 명령에서 show ID를 verify ID HASH 로 바꿔 검증한다. 통과한 제안만 최종 검토 후 integrate ID HASH 로 적용한다. 묶음 전체가 적용되면 다시 run을 실행한다. 커밋은 전체 완료 후 별도로 한다.
- 반례를 DIR/job-ID/feedback.txt에 적고 reject ID HASH 로 반려한다. 반려 또는 검증 실패 후 외부로 보낼 근거를 확인하고 retry ID HASH 로 같은 세션에 재요청한다. 새 해시를 다시 검토한다. split, run, retry의 마지막 인수로만 선택적으로 --skip-hooks를 사용한다.
- status로 dashboard.json을 갱신한다. done은 적용된 수다. knownUSD는 CLI가 금액을 보고한 호출의 합계로 실제 청구액과 다를 수 있다. unknownCalls는 금액 미확인 호출 수다. usage.jsonl에 분해 요청을 포함한 호출 이력이 남는다. 개별 시도는 job-ID/patch.json에 저장된다. 요청 폴더는 공유하거나 커밋하지 않는다.
- 후속 묶음에 제안이 생기기 전에는 rollback ID HASH 로 복구할 수 있다. 중단 시 기존 잠금 지침을 DIR/.flow.lock에도 적용한다. 일부 요청 실패 시 status로 확인하고 run으로 누락분만 재요청한다.

~~~json
{"repo":"C:/project","goal":"입력 범위 제한","limit":2,"budget":5000,"tasks":[{"id":"clamp","files":["bound.js"],"prompt":"0에서 10으로 값을 제한하는 CommonJS 함수를 내보낸다.","tokens":1000,"dependsOn":[]}]}
~~~

## 프로젝트 검증과 복구

- node scripts/flow.cjs DIR inspect 로 flow.json의 repo에서 Git 추적 파일의 최상위 구조, 소스 확장자별 수량과 주요 빌드 설정 파일 경로를 확인한다. 자동으로 프로젝트 명령을 실행하거나 외부로 전송하지 않는다.
- 첫 run 전에 flow.json 최상위에 commands를 추가한다. 예를 들어 [["node","--check","src/index.js"],["node","--test","test/index.test.js"]]처럼 실제 실행 파일과 인수 배열로 작성한다. Windows의 셸 전용 명령과 배치 파일은 직접 실행하지 않는다.
- status 결과에서 commands, 적용 파일과 저장소의 실제 테스트 코드를 검토한다. 모든 작업을 적용한 뒤 node scripts/flow.cjs DIR project APPROVAL 로 실행한다. APPROVAL은 dashboard.approval 값이다. 이 값은 계획, 기준 커밋과 작업 상태에 연결되며 저장소의 다른 파일을 고정하지 않는다. 프로젝트 명령은 실제 저장소에서 로컬 권한으로 실행되므로 신뢰하는 명령만 사용한다.
- 최대 12개 명령을 순차 실행하며 명령당 120초, 출력 버퍼 2 MiB를 적용한다. 첫 실패에서 멈추며 종료 코드 2를 반환한다. integration.json의 로그와 dashboard.html의 마지막 결과를 확인한다. 프로젝트 파일이 바뀌면 재실행한다. 로그와 비용은 로컬에만 보관한다.
- node scripts/flow.cjs DIR rollback-all APPROVAL 로 기록된 변경을 역순 복구한다. 대상 내용이 다르면 중단한다. 일괄 복구는 원자적이지 않다. 중단되면 status로 새 승인 값을 확인하고 남은 복구를 재개한다. 별도 편집과 빌드 산출물은 복구 범위 밖이다. 선행 소스가 달라진 경우 새 요청 폴더에서 다시 검토한다.

## 호출 예산과 재작업

예산을 적용하려면 저장소 루트에서 node agt.cjs init DIR REPO "목표"를 실행하고 첫 split 전에 goal.json에 아래 policy 필드를 추가한다. 직접 계획을 만들 때는 첫 run 전에 flow.json에 추가한다. 기존 budget은 여전히 계획용 토큰 추정치다. ask는 즉시 분해를 시작하므로 한도가 필요할 때는 init을 사용한다.

~~~json
{
  "policy": {
    "totalUSD": 1.20,
    "perCallUSD": 0.15,
    "models": {"simple":"haiku","standard":"sonnet","complex":"opus"},
    "retry":"auto",
    "freshAtUSD":0.10,
    "context":"compact"
  }
}
~~~

- 예시 금액은 사용자가 바꿀 수 있다. 두 한도는 함께 지정한다. 호출 전 perCallUSD 전액을 먼저 배정하고 Claude CLI에도 --max-budget-usd로 전달한다. 잔액이 부족하면 해당 호출을 시작하지 않는다. 병렬 작업 일부만 시작될 수 있으므로 status와 costs를 확인한다. 보고액이 없거나 도중에 중단되면 배정액을 유지한다. 보고액 합계는 실제 결제액과 다를 수 있으며 초과 청구 방지를 보장하지 않는다.
- 분해 결과에서 작업별 difficulty를 검토한다. simple, standard, complex 중 하나이며 생략하면 standard다. 분해 호출도 standard를 사용한다. 모델 매핑이 없으면 CLI 기본 설정을 따른다.
- retry는 resume, fresh, auto 중 하나다. auto는 현재 세션의 누적 보고액과 미확인 배정액이 freshAtUSD 이상일 때 새 세션을 만든다. 새 세션에는 원본, 기존 제안, 작업 내용과 반례가 전달된다. compact는 같은 세션에서 재시도할 때 파일명과 피드백 및 응답 형식만 전송한다. 정책을 생략하면 별도 달러 한도 없이 기존 세션과 전체 요청을 사용한다.
- 테스트 실패 로그에 로컬 경로나 불필요한 정보가 있으면 job-ID/feedback.txt에 검토한 반례만 적고 reject DIR ID HASH로 대체한 뒤 retry DIR ID HASH로 재요청한다. 이전 검증 기록은 로컬에 남는다.
- node agt.cjs costs DIR은 usage.jsonl에서 호출별 마지막 상태를 읽는다. 같은 callId의 예약과 완료를 중복 합산하지 않는다. 과거 기록에는 모델 및 토큰 정보가 없을 수 있다. 비용 정책은 flow.cjs를 통한 요청에만 적용된다.

## 승인과 큐 관리

루트 CLI를 사용하는 경우 node agt.cjs ACTION DIR 순서로 실행한다. 스킬 폴더에서 직접 실행할 경우 node scripts/flow.cjs DIR ACTION 순서다.

- flow.json의 reviewRequired를 true로 설정하거나 초기 요청에서 --review를 사용한다. 계획 확정 전에 brief로 변경 허용 경로, 작업 순서, 세션, 검증 파일 준비 상태를 확인한다. brief.md는 명령을 실행할 때마다 갱신되는 로컬 기록이다. 실패 로그와 검토 근거가 포함될 수 있으므로 원본 코드를 포함한 요청 폴더를 외부로 전송하지 않는다.
- hold ID는 해당 작업의 신규 제안, 재요청, 승인과 적용을 보류한다. release ID로 재개 가능 상태로 바꾼 뒤 run 또는 retry를 별도로 호출한다. 다른 작업의 동시 실행을 유지하고, 보류 작업이 속한 묶음을 완료하기 전까지 다음 묶음을 열지 않는다. 이미 실행 중인 프로세스는 중지하지 않는다. 모든 검증 파일은 첫 run 전에 준비한다.
- show ID에서 전체 변경을 검토하고 verify ID HASH로 검증한다. 구현자의 주장과 별개로 경계값과 실패 조건을 시험한다. 반례가 있으면 기존 reject와 retry를 사용한다. 승인할 때는 요청 폴더의 job-ID/review.json에 아래처럼 현재 해시와 확인한 근거를 기록한다.

~~~json
{"hash":"현재 제안의 전체 해시","evidence":"검증 명령과 실제 관찰 결과","counterexample":"확인한 반례와 기대값 및 실제값"}
~~~

- approve ID HASH는 검증을 통과한 현재 제안만 승인한다. 파일 적용은 integrate ID HASH가 수행한다. 롤백하면 이전 승인은 만료된다. 새 제안에도 이전 승인을 재사용할 수 없다. 적용이나 복구가 끝나면 brief를 다시 실행한다.
- 승인 기록은 검토자가 제공한 내용을 신뢰한다. 승인자 신원을 인증하거나 근거의 사실 여부를 자동으로 판단하지 않는다. 원본 기록은 각 job-ID/patch.json과 요청별 queue.json에 남는다. 작업별 보류는 통합 flow 명령에서 관리한다.

## 품질 평가

- flow.json 작업별 priority는 정수 1~3이며 기본값은 2다. 준비된 작업 중 1을 먼저 배정하고 동순위에서는 입력 순서를 유지한다. dependsOn이 우선한다. acceptance에는 검증 가능한 조건을 문자열 배열로 기록한다. 구현 요청과 brief에 반영되며 실제 시험은 검토자가 작성한다.
- quality는 standard, high, strict 중 하나다. 프로젝트 rules.quality보다 낮은 설정은 거부한다. 기준이 있는 작업은 검증과 근거 승인을 모두 요구한다. 품질 기준이 없는 기존 작업은 이전 승인 절차를 유지한다.
- verify 통과 후 GPT 또는 담당 검토자가 실제 변경과 시험 결과를 확인해 job-ID/review.json에 근거, 반례, 정수 점수를 작성한다. 아래 값은 모의 예시다.

~~~json
{
  "hash":"검토한 제안의 전체 해시",
  "evidence":"독립 테스트 입력 4개 통과",
  "counterexample":"무한대는 유한한 양수가 아니다.",
  "scores":{"correctness":100,"regression":90,"maintainability":85},
  "example":{"input":"Infinity","expected":"false","actual":"false"}
}
~~~

저장소 루트에서 node agt.cjs assess DIR ID HASH를 실행한다. 검토자가 부여한 0~100점의 정확성, 회귀 방지, 유지보수성에 각각 50%, 30%, 20%를 적용한다. 출력은 점수와 미달 항목이며 미달 시 종료 코드는 2다. 기대값과 관찰값은 문자열로 정확히 일치해야 한다. 보고된 값의 진실성을 자동 판별하지 않는다.

| 기준 | 최소 가중평균 | 각 항목 최저점 |
|---|---:|---:|
| standard | 75 | 60 |
| high | 85 | 70 |
| strict | 92 | 80 |

평가는 승인과 별도다. approve는 현재 review.json으로 다시 계산하고 통과한 경우에만 승인을 기록한다. 미달하면 반례와 실제 실패 이유를 확인한 뒤 reject와 retry를 사용한다. 새 해시마다 독립 검증과 근거 작성이 필요하다. brief에는 시도별 평가 기록과 반례가 남는다.

## 템플릿별 독립 검증

저장소 루트 CLI의 template으로 만든 작업에는 workflow가 지정된다. feature는 제안만 실행한다. refactor는 원본과 제안이 같은 시험을 통과해야 한다. bugfix는 원본의 특정 결함에만 검토자가 종료 코드 42를 부여하고 제안에서는 0을 요구한다. 원본도 실행되므로 소스와 검증 파일을 먼저 검토한다. 시험 단계 충족률은 품질 점수와 구분한다. 변경 영향 목록에 나타난 소비자의 회귀 여부도 따로 검증한다.
