import {useState} from 'react'

export default function AgentPlan(){
 const [request,setRequest]=useState('')
 const [role,setRole]=useState('설계자')
 const [parallel,setParallel]=useState(true)
 const tasks=[
  {id:'design',host:'codex',role,prompt:request,dependsOn:[]},
  {id:'risks',host:'claude',role:'위험 검토자',prompt:request,dependsOn:parallel?[]:['design']},
  {id:'summary',host:'codex',role:'종합 검토자',prompt:'두 결과를 비교하고 상충하는 부분과 최종 권고를 정리하세요.',dependsOn:['design','risks']}
 ]
 const plan=JSON.stringify({limit:1,concurrency:parallel?2:1,tasks},null,2)
 return <details>
  <summary>에이전트 작업 계획</summary>
  <p>입력한 요청과 선행 결과만 전달됩니다. 파일을 내려받은 뒤 내용을 검토하세요.</p>
  <label>Codex 역할 <input value={role} maxLength={32} onChange={e=>setRole(e.target.value)}/></label>
  <label><input type="checkbox" checked={parallel} onChange={e=>setParallel(e.target.checked)}/> Claude와 병렬 검토</label>
  <p><label>검토 요청 <textarea maxLength={4000} value={request} onChange={e=>setRequest(e.target.value)}/></label></p>
  {request.trim()&&role.trim()&&<a download="plan.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(plan)}>계획 내려받기</a>}
  <p><code>node apps/studio/src/agents.mjs plan.json</code>으로 점검 후 실제 전송하려면 <code>--send</code>를 추가하세요. 구독 사용량이 소모됩니다.</p>
 </details>
}
