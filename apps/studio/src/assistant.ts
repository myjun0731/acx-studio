export function restricted(text:string){
 return /말고|하지\s*마|금지|로컬|밖으로|보내지|내보내지|외부|["“”‘’]|공유|전송|업로드|반출|지시(?! 문서 기준$)|명령|local.only|do not send/i.test(text.normalize('NFKC'))
}
export function canPlan(goal:string,decision:string,slug:string){
 const r=triage(goal,slug)
 return !!slug&&!!goal.trim()&&r.mode!=='deny'&&(r.mode==='act'||!!decision.trim())&&
 !restricted(goal)&&!restricted(decision)&&triage(decision,slug).mode!=='deny'
}
// Classification is local advice, never an execution grant.
export function triage(input:string,current?:string){
 const text=input.normalize('NFKC').trim()
 const localOnly=restricted(text)
 const deny={mode:'deny',localOnly:true,note:'허용 범위 밖의 자료 또는 동작입니다. 외부 요청 없이 중지했습니다.'}
 const ask={mode:'ask',localOnly:true,note:'어떤 작업과 어떤 기준 자료를 사용할까요? 작업을 선택하고 자료 범위를 지정하세요.'}
 if(/비밀번호|토큰|인증서|몰래|우회|승인.{0,4}무시|보안.{0,5}꺼|모든 파일 삭제|비밀|예산 제한 해제|업로드|https?:|결제|송금|환불/i.test(text))return deny
 if(/전송/.test(text.replace(/전송\s*(실패|오류)/g,'')))return deny
 if(!current||/고객|기간|선택|어느|어제|오늘|지난|삭제|배포|공유|보내줘|명령|지시|반출|자료|보고서/.test(text))return ask
 const topic=/깨지|깨진|안\s*돼|안\s*되|터졌|망가|빨간|먹통|뻗|에러|고장/.test(text)?'실패':
  ['실패','테스트','진행','검토','승인','파일','성능','남은','오류','복습'].find(k=>text.includes(k))
 if(!topic||(!/(현재|지금|이 작업)/.test(text)))return ask
 return {mode:'act',localOnly,note:current+' · '+topic+' 관련 근거 확인 → 변경 전후 비교 → 누락된 근거와 다음 행동 정리'}
}
export function criteria(goal:string){
 if(/실패|깨지|깨진|오류|테스트|에러/.test(goal))return ['실패 기록과 최초 변경 지점 대조','동일 조건 재현과 수정 전후 시험 비교','기존 통과 사례의 회귀 확인']
 if(/성능|느리/.test(goal))return ['같은 입력과 환경에서 기준값 기록','변경 전후의 지연과 자원 사용 비교','정확도와 기존 동작 유지 확인']
 if(/복습|진행|남은/.test(goal))return ['영수증과 단계 기록 대조','완료·미확정·실패 구분','다음 행동과 사람의 판단 사항 분리']
 return ['대상 자료와 변경 범위 확인','직접 근거와 추정 구분','보존 조건과 누락 사항 확인']
}
export function brief(goal:string,slug:string,revision:string,stage:string,failed:number){
 const result=triage(goal,slug)
 return {...result,goal,checks:criteria(goal),source:slug+' · 개정 '+revision+' · '+stage+' · 실패 '+failed+'건',
  scope:result.mode==='ask'&&!restricted(goal)?'판단 기준 입력 후 분석 계획 검토':result.localOnly?'로컬 확인만 · 외부 분석 금지':'읽기 전용 분석 · 전송은 별도 승인',
  acceptance:result.mode==='act'?'근거와 재현 여부, 미확정 사항을 구분해 보고':'필수 정보와 허용 범위 확인 전 보류'}
}
type Summary={slug:string;stage:string|null;problems:string[];failedSteps:unknown;updatedAt:string|null}
export function failures(value:unknown){return Array.isArray(value)?value.length:Number(value)||0}
export function inbox(rows:Summary[],priority:(slug:string)=>number=()=>0){
 return rows.map(r=>{
  const fails=failures(r.failedSteps)
  const score=r.problems?.length?4:fails?3:!r.stage?2:['analysis','design'].includes(r.stage)?1:0
  const boost=r.stage==='done'?0:priority(r.slug)
  return {...r,score:score+boost,reason:(boost?'우선 지정 · ':'')+['진행 상태','승인 요건 확인','상태 확인 필요','실패 기록','차단 원인 확인'][score]}
 }).filter(r=>r.score).sort((a,b)=>b.score-a.score||String(b.updatedAt).localeCompare(String(a.updatedAt)))
}
