import {proposal,upgrade,verdict} from './agentPolicy.ts'

export const formats=['업무 보고서','의사결정안','실행 계획','검증 체크리스트','메일 초안','개발 변경안']
const sections=['요약·근거·위험·다음 행동','대안·비교 기준·권고·의사결정 필요 사항','단계·책임·의존성·산출물·완료 시험','전제·재현 절차·예상 결과·복구','제목·본문·수신자 확인 항목','변경 대상·패치 제안·시험·복귀 절차']
export function delivery(goal:string,format:string,cap:number){
 const index=formats.indexOf(format)
 if(index<0||!goal.trim()||goal.length>4000)throw Error('목표와 결과물 확인 필요')
 const request=[format+' 작성. '+sections[index]+'.','제공된 사실만 사용하세요. 실행이나 전송은 하지 마세요. 필수 자료나 결정이 부족하면 ASK와 질문을 남기세요.','목표 및 제공 자료',goal].join('\n')
 const vote=' 수치마다 같은 줄에 [출처: 자료명@개정]과 단위를 명시하세요. 첫 줄에 READY(진행), REVISE(교정), ASK(자료 또는 결정 필요) 중 하나를 쓰고 다음 줄부터 근거와 본문을 작성하세요.'
 const plan=structuredClone(proposal(request,'문서 작성자',true,true,true,cap,true,false))
 plan.tasks[0].prompt+=vote
 plan.tasks[1].role='위험 검토자'
 plan.tasks[3].host='claude'
 plan.tasks[1].prompt='독립적으로 누락 자료와 오류를 점검하고 대안을 제시하세요.\n'+request+vote
 plan.tasks[2].prompt='결과물은 '+format+'입니다. 상충한 필수 사실이나 ASK가 있으면 ASK로 보류하세요. ACCEPT의 reason에는 완성한 본문 전체, REVISE에는 교정할 전체 초안과 수정 지시를 넣으세요. '+plan.tasks[2].prompt
 plan.tasks[2].prompt='필수 항목 '+sections[index]+'. REVISE 사유에 형식과 필수 항목 및 보완 시 READY 또는 ASK를 첫 줄에 쓰라는 지침을 포함하세요. '+plan.tasks[2].prompt
 const out=upgrade(plan)
 return {...out,schema:'studio.delivery/1',minimum:'7.0.0'}
}

type Answer={id:string,status:string,output?:string}
export function needsAnswer(text:string){
 const body=text.trim().replace(/^READY\r?\n/,'').trim()
 return !body||/^(?:READY|ASK|REVISE)\b/i.test(body)||(!body.includes('\n')&&/[?？]$/.test(body))
}
export function resultFile(status:string,answers:Answer[]){
 if(status!=='succeeded'||!Array.isArray(answers))return
 const output=(id:string)=>answers.find(a=>a.id===id&&a.status==='succeeded')?.output||''
 const summary=output('summary')
 if(!output('design')||!output('risks'))return
 const review=verdict(summary)
 const text=review==='ACCEPT'?JSON.parse(summary).reason as string:review==='REVISE'?output('repair'):''
 if(!text.trim()||review==='REVISE'&&needsAnswer(text))return
 const body=text.replace(/^READY\r?\n/,'').trim()
 const unsupported=body.split('\n').some(line=>/\d/.test(line)&&! /\[출처:\s*[^@\]]+@[^\]]+\]/.test(line))
 return {label:review==='REVISE'?'수정 초안 · 재검토 필요':'검토 결과',warning:unsupported?'수치 출처 확인 필요':'',text:body}
}
