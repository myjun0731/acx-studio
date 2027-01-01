import type {Run} from './web/workspaceData'
export const forms=['일간','주간','월간','완료','장애','기술 학습','설계 결정','반복 업무','개선']
const questions=['내일 무엇을 확인할까요?','이번 주 막힌 단계는?','다음 달 줄일 반복 업무는?','완료 근거를 재현할 수 있나요?','처음 실패한 조건은?','어떤 기술을 다시 실습할까요?','어떤 대안을 비교했나요?','어느 단계가 반복되나요?','어떤 시험으로 개선을 확인할까요?']
export const lessons=['시험 근거 먼저 확인','미결정 자료 먼저 확인','실패 조건 먼저 재현']
export function journal(rows:Run[],form:number,now=new Date()){
 if(!Number.isInteger(form)||!forms[form])throw Error('서식 확인')
 const start=new Date(now)
 start.setHours(0,0,0,0)
 if(form===1)start.setDate(start.getDate()-(start.getDay()+6)%7)
 if(form===2)start.setDate(1)
 const lines=['# '+forms[form]+' 복습', '기준 '+now.toLocaleString()+' · '+Intl.DateTimeFormat().resolvedOptions().timeZone+' / 기록 UTC · 현재 작업의 최종 갱신 기준']
 const seen=new Set<string>()
 for(const r of rows){
  const at=Date.parse(r.updatedAt||'')
  if(form<3&&(!Number.isFinite(at)||at<+start||at>+now)||form===3&&r.stage!=='done'||form===4&&!(Number(r.failedSteps)>0||r.problems?.length))continue
  if(!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(r.slug)||seen.has(r.slug))continue
  seen.add(r.slug)
  const rev=/^\d+$/.test(String(r.revision))?r.revision:'?'
  const stage=/^[a-z-]+$/.test(r.stage||'')?r.stage:'미상'
  lines.push('- '+r.slug+' @'+rev+' · '+stage+' · 실패 '+(Number.isSafeInteger(r.failedSteps)?r.failedSteps:'미상')+' · '+(Number.isFinite(at)?new Date(at).toISOString():'시각 미상'))
 }
 if(!seen.size)lines.push('해당 근거 없음')
 return [...lines,'## 직접 기록','목표 / 변경 / 시험 / 원인 가설 / 해결 / 미결정 / 다음 행동',questions[form]].join('\n')
}
