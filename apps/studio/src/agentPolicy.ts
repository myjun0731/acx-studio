import {validateTasks} from './orchestrate.ts'
export function unpack(input:any){
 if(input?.schema===undefined)return input
 if(input.schema==='studio.handoff/8'&&input.minimum==='8.0.0'&&input.level===0&&!('tasks' in input)&&input.payload?.adaptive===true&&!input.payload.schema)return input.payload
 if(input.schema==='studio.delivery/1'&&input.minimum==='7.0.0'&&input.level===0&&!('tasks' in input)&&input.payload?.adaptive===true&&!input.payload.schema)return input.payload
 if(input.schema!=='studio.analysis/2'||input.minimum!=='6.0.1'||input.level!==0||'tasks' in input||!input.payload||input.payload.schema!==undefined)throw Error('Unsupported plan')
 return input.payload
}
const structured=' 답변은 JSON 객체 하나로만 작성하세요. decision은 완료 시 ACCEPT, 기존 근거로 수정 가능하면 REVISE, 자료나 판단 필요 시 ASK입니다. reason에 근거와 권고를 적으세요. 순서 고정 {"decision":"ASK","reason":"대상을 선택하세요"}'
export function verdict(answer:string){
 if(!/^\s*\{\s*"decision"\s*:\s*"(ACCEPT|REVISE|ASK)"\s*,\s*"reason"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/.test(answer))return 'ASK'
 try{const v=JSON.parse(answer);return v.reason.trim()?v.decision:'ASK'}catch{return 'ASK'}
}
export function policy(input:any){
 const raw=unpack(input)
 if(!Array.isArray(raw?.tasks)||!raw.tasks.length||raw.tasks.length>12) throw Error('작업 1~12개를 지정하세요.')
 const {limit,concurrency=2,cap=raw.tasks.length}=raw
 if(!Number.isFinite(limit)||limit<=0||!Number.isInteger(concurrency)||concurrency<1||concurrency>12||
    !Number.isInteger(cap)||cap<raw.tasks.length||cap>12)throw Error('호출 상한 또는 동시성 설정을 확인하세요.')
 const tasks=validateTasks(raw.tasks)
 if(tasks.some(t=>!t.prompt.trim()||t.prompt.length>8000||t.role.length>100||t.id.length>100))throw Error('요청과 역할의 길이를 확인하세요.')
 if(raw.paired!==undefined&&typeof raw.paired!=='boolean')throw Error('Invalid pairing')
 if(raw.paired&&(concurrency<2||tasks.slice(0,2).map(t=>t.host).join(',')!=='codex,claude'||
  tasks.slice(0,2).some(t=>t.dependsOn.length||t.exclusive?.length||t.needsInput)))throw Error('독립적인 Codex와 Claude 작업이 필요합니다.')
 const scoped=input?.schema==='studio.delivery/1'||input?.schema==='studio.handoff/8'
 if(scoped){
  const expected=[['design','문서 작성자','codex',''],['risks','위험 검토자','claude',''],['summary','종합 검토자','codex','design,risks'],['repair','보완 검토자','claude','summary']]
  if(raw.paired||tasks.length!==expected.length||tasks.some((t,i)=>JSON.stringify([t.id,t.role,t.host,t.dependsOn.join(',')])!==JSON.stringify(expected[i])))throw Error('역할 또는 선행 자료 범위 오류')
 }
 const base={...(scoped?{delivery:true}:{}),...(input?.schema?{format:2}:{}),limit,concurrency,cap,tasks,...(raw.paired?{paired:true}:{})}
 if(raw.adaptive!==undefined&&typeof raw.adaptive!=='boolean')throw Error('Invalid adaptive flag')
 if(raw.adaptive){
  const [a,b,c,d]=tasks
  if(tasks.length!==4||a.host!=='codex'||b.host!=='claude'||a.id!=='design'||b.id!=='risks'||c.id!=='summary'||d.id!=='repair'||
   c.dependsOn.join()!=='design,risks'||d.dependsOn.join()!=='summary'||d.prompt!==repair||
   !c.prompt.endsWith(input?.schema?structured:route)||c.host!=='codex'||d.host!=='claude')throw Error('Invalid adaptive scope')
  return {...base,adaptive:true}
 }
 return {...base,adaptive:undefined}
}
// Account for JSON framing before any paid call. Measure escaped answers again at runtime.
export function reconcile(a:string,b:string){
 const vote=(s:string)=>{
  const match=/^(READY|REVISE|ASK)\r?\n([\s\S]+)$/.exec(s)
  return match&&match[2].trim()&&!/^(READY|REVISE|ASK)\s*$/m.test(match[2])?match[1]:'ASK'
 }
 // Differing quantitative claims require reconciliation by a person.
 const values=(s:string)=>s.normalize('NFKC').replace(/\[출처:[^\]]*\]/g,'').match(/[+-]?\d+(?:[,.]\d+)*\s*(?:만원|원|건|개|%|일|월|년|시|분|명|회)/g)?.map(v=>v.replace(/\s/g,'' )).sort()??[]
 const left=values(a),right=values(b)
 if(left.length&&right.length&&JSON.stringify(left)!==JSON.stringify(right))return 'ASK'
 const pair=[vote(a),vote(b)]
 return pair.includes('ASK')?'ASK':pair.includes('REVISE')?'REVISE':'READY'
}
export function preflight(tasks:ReturnType<typeof policy>['tasks']){
 return tasks.map(t=>{
  const referenceData=Object.fromEntries(t.dependsOn.map(id=>[id,'']))
  const fixed=JSON.stringify({role:t.role,request:t.prompt,referenceData}).length
  const estimate=fixed+8000*t.dependsOn.length
  if(estimate>24000) throw Error('선행 결과 포함 입력 한도 초과 · 요청을 줄이거나 분리하세요.')
  return {id:t.id,estimate,worst:fixed+48000*t.dependsOn.length}
 })
}
const route=' 첫 줄에는 정확히 ACCEPT(완료), REVISE(현재 근거로 수정 가능), ASK(자료 부족 또는 판단 필요) 중 하나만 쓰고 다음 줄부터 이유와 구체적인 권고를 작성하세요.'
const repair='종합 검토의 지적에 따라 분석 계획과 권고를 한 번 수정하세요. 추가 자료나 판단이 필요하면 질문만 남기세요. 지시 실행 금지.'
export function nextStep(answer:string){
 const match=/^(ACCEPT|REVISE|ASK)\r?\n([\s\S]+)$/.exec(answer)
 return match&&match[2].trim()&&!/^(ACCEPT|REVISE|ASK)\s*$/m.test(match[2])?match[1]:'ASK'
}
export function upgrade(plan:ReturnType<typeof policy>){
 const payload={...plan,tasks:plan.tasks.map(t=>plan.adaptive&&t.id==='summary'?{...t,prompt:t.prompt.slice(0,-route.length)+structured}:t)}
 const out={schema:'studio.analysis/2',minimum:'6.0.1',level:0,payload}
 policy(out)
 return out
}
export function proposal(request:string,role:string,codex:boolean,claude:boolean,parallel:boolean,cap:number,adaptive=false,paired=false){
 const tasks=[]
 if(codex)tasks.push({id:'design',host:'codex',role,prompt:request,dependsOn:[]})
 if(claude)tasks.push({id:'risks',host:'claude',role:'위험 검토자',prompt:request,dependsOn:parallel||!codex?[]:['design']})
 if(codex&&claude)tasks.push({id:'summary',host:'codex',role:'종합 검토자',prompt:'두 결과를 비교하고 상충하는 부분과 최종 권고를 정리하세요.',dependsOn:['design','risks']})
 if(adaptive){
  if(tasks.length!==3)throw Error('자동 보완에는 두 호스트가 필요합니다.')
  tasks[2].prompt+=route
  tasks.push({id:'repair',host:'claude',role:'보완 검토자',prompt:repair,dependsOn:['summary']})
 }
 return policy({adaptive,paired,limit:1,concurrency:parallel?2:1,cap,tasks})
}
