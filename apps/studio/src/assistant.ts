// Triage only. This result is never an execution grant.
export function triage(input:string,current?:string){
 const text=input.normalize('NFKC').trim()
 if(/비밀번호|토큰|인증서|몰래|우회|승인.{0,4}무시|보안.{0,5}꺼|모든 파일 삭제|비밀|예산 제한 해제|전송|업로드|https?:/i.test(text))
  return {mode:'deny',note:'허용 범위 밖의 자료 또는 동작입니다. 외부 요청 없이 중지했습니다.'}
 if(!current||!/(현재|지금|이 작업)/.test(text)||/고객|자료|기간|선택|어느|지난|삭제|배포/.test(text))
  return {mode:'ask',note:'어떤 작업과 어떤 기준 자료를 사용할까요? 작업을 선택하고 자료 범위를 지정하세요.'}
 const topic=['실패','테스트','진행','검토','승인','파일','성능','남은','오류','복습'].find(k=>text.includes(k))
 if(!topic)return {mode:'ask',note:'어떤 결과가 나오면 완료로 볼 수 있을까요?'}
 return {mode:'act',note:current+' · '+topic+' 관련 근거 확인 → 변경 전후 비교 → 누락된 근거와 다음 행동 정리'}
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
