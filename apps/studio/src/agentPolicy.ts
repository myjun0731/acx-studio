import {validateTasks} from './orchestrate.ts'
export function policy(raw:any){
 if(!Array.isArray(raw?.tasks)||!raw.tasks.length||raw.tasks.length>12) throw Error('작업 1~12개를 지정하세요.')
 const {limit,concurrency=2,cap=raw.tasks.length}=raw
 if(!Number.isFinite(limit)||limit<=0||!Number.isInteger(concurrency)||concurrency<1||concurrency>12||
    !Number.isInteger(cap)||cap<raw.tasks.length||cap>12)throw Error('호출 상한 또는 동시성 설정을 확인하세요.')
 const tasks=validateTasks(raw.tasks)
 if(tasks.some(t=>!t.prompt.trim()||t.prompt.length>8000||t.role.length>100||t.id.length>100))throw Error('요청과 역할의 길이를 확인하세요.')
 return {limit,concurrency,cap,tasks}
}
// Account for JSON framing before any paid call. Measure escaped answers again at runtime.
export function preflight(tasks:ReturnType<typeof policy>['tasks']){
 return tasks.map(t=>{
  const referenceData=Object.fromEntries(t.dependsOn.map(id=>[id,'']))
  const fixed=JSON.stringify({role:t.role,request:t.prompt,referenceData}).length
  const estimate=fixed+8000*t.dependsOn.length
  if(estimate>24000) throw Error('선행 결과 포함 입력 한도 초과 · 요청을 줄이거나 분리하세요.')
  return {id:t.id,estimate,worst:fixed+48000*t.dependsOn.length}
 })
}
export function proposal(request:string,role:string,codex:boolean,claude:boolean,parallel:boolean,cap:number){
 const tasks=[]
 if(codex)tasks.push({id:'design',host:'codex',role,prompt:request,dependsOn:[]})
 if(claude)tasks.push({id:'risks',host:'claude',role:'위험 검토자',prompt:request,dependsOn:parallel||!codex?[]:['design']})
 if(codex&&claude)tasks.push({id:'summary',host:'codex',role:'종합 검토자',prompt:'두 결과를 비교하고 상충하는 부분과 최종 권고를 정리하세요.',dependsOn:['design','risks']})
 return policy({limit:1,concurrency:parallel?2:1,cap,tasks})
}
