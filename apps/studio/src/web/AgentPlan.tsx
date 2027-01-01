import {useState} from 'react'

import {proposal} from '../agentPolicy'
import {orchestrate} from '../orchestrate'

export default function AgentPlan({assistant=false}:{assistant?:boolean}){
 const [codex,c]=useState(true),[claude,a]=useState(true),[cap,b]=useState(3)
 const [dry,d]=useState('')
 const [request,setRequest]=useState('')
 const [role,setRole]=useState('설계자')
 const [parallel,setParallel]=useState(true)
 const tasks=[
  {id:'design',host:'codex',role,prompt:request,dependsOn:[]},
  {id:'risks',host:'claude',role:'위험 검토자',prompt:request,dependsOn:parallel?[]:['design']},
  {id:'summary',host:'codex',role:'종합 검토자',prompt:'두 결과를 비교하고 상충하는 부분과 최종 권고를 정리하세요.',dependsOn:['design','risks']}
 ]
 let plan=JSON.stringify({limit:1,concurrency:parallel?2:1,tasks},null,2),warning=''
 if(assistant){
  try{plan=JSON.stringify(proposal(request,role,codex,claude,parallel,cap),null,2)}
  catch(e){warning=(e as Error).message;plan=''}
 }
 return <details>
  <summary>에이전트 작업 계획</summary>
  <p>입력한 요청과 선행 결과만 전달됩니다. 파일을 내려받은 뒤 내용을 검토하세요.</p>
  <label>Codex 역할 <input value={role} maxLength={32} onChange={e=>setRole(e.target.value)}/></label>
  <label><input type="checkbox" checked={parallel} onChange={e=>setParallel(e.target.checked)}/> Claude와 병렬 검토</label>
  <p><label>검토 요청 <textarea maxLength={4000} value={request} onChange={e=>setRequest(e.target.value)}/></label></p>
  {assistant&&<div className="acx-a">
   <label><input type="checkbox" checked={codex} onChange={e=>c(e.target.checked)}/> Codex</label>
   <label><input type="checkbox" checked={claude} onChange={e=>a(e.target.checked)}/> Claude Code</label>
   <label>호출 상한 <input type="number" min={1} max={12} value={cap} onChange={e=>b(e.target.valueAsNumber)}/></label>
   <p>{warning||'읽기 전용 분석 · 각 작업의 모든 선행 결과가 해당 호스트에 전달됩니다.'}</p>
   {plan&&<><ol>{JSON.parse(plan).tasks.map((t:any)=><li key={t.id}>{t.dependsOn.join(' + ')||'시작'} → {t.id} · {t.host} · {t.role}<p>{t.prompt}</p></li>)}</ol>
    <button onClick={async()=>{const p=JSON.parse(plan);const result=await orchestrate(p.tasks,async()=> 'dry run',{concurrency:p.concurrency});if(result.status==='succeeded')d(plan)}}>전송 없이 모의 실행</button>
    {dry===plan&&<p>모의 실행 통과 · 외부 전송 0건</p>}</>}
  </div>}
  {plan&&request.trim()&&(role.trim()||!codex)&&<a download="plan.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(plan)}>계획 내려받기</a>}
  <p><code>node apps/studio/src/agents.mjs plan.json</code>으로 점검 후 실제 전송하려면 <code>--send</code>를 추가하세요. 구독 사용량이 소모됩니다.</p>
 </details>
}
