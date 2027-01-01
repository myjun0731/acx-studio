import {useEffect,useState,useMemo} from 'react'

import {digest8,budget8,checkClaims} from '../facts8'
import {sections,assemble8,checkpoint8} from '../sections8'
import {delivery,formats,resultFile} from '../delivery'
import {classes} from '../profile'
import {proposal,upgrade} from '../agentPolicy'
import {orchestrate} from '../orchestrate'

export default function AgentPlan({assistant=false,slug,initial=""}:{assistant?:boolean,slug?:string,initial?:string}){
 const roles=['총괄 비서','관리자','요구 분석가','설계자','개발자','DB 전문가','UI 전문가','QA 담당자','보안 검토자','독립 검토자','문서 작성자','학습 코치']
 const [codex,c]=useState(true),[claude,a]=useState(true),[cap,b]=useState(3)
 const [format,choose]=useState('')
 const [paired,pair]=useState(false)
 const [structured,structure]=useState(false)
 const [adaptive,adapt]=useState(false)
 const [dry,d]=useState('')
 const [request,setRequest]=useState(initial)
 const [long,write]=useState('')
 const chunks=sections(long)
 const [slot,selectSlot]=useState(-1)
 const [answers,collect]=useState<Record<number,string>>({})
 const [usd,price]=useState('')
 const digest=useMemo(()=>digest8(long,answers,chunks.length),[long,answers,chunks.length])
 const total=budget8(chunks.length,cap,usd)
 const assembled=assemble8(chunks,answers)
 const confirmPlain=()=>confirm('작업 '+(slug||'미선택')+'의 자료를 로컬 평문 파일로 저장할까요? 외부 전송은 없습니다. 저장 위치를 확인하세요.')
 const [scope,setScope]=useState('')
 const context=JSON.stringify([slug,format,long])
 const current=scope===context?slot:-1
 function retain(text:string){
  if(current<0||!chunks[current]||!text.trim()||text.length>8000)return
  collect(old=>({...old,[current]:text}))
 }
 const [role,setRole]=useState('설계자')
 const [parallel,setParallel]=useState(true)
 const tasks=[
  {id:'design',host:'codex',role,prompt:request,dependsOn:[]},
  {id:'risks',host:'claude',role:'위험 검토자',prompt:request,dependsOn:parallel?[]:['design']},
  {id:'summary',host:'codex',role:'종합 검토자',prompt:'두 결과를 비교하고 상충하는 부분과 최종 권고를 정리하세요.',dependsOn:['design','risks']}
 ]
 let plan=JSON.stringify({limit:1,concurrency:parallel?2:1,tasks},null,2),warning=''
 if(assistant){
  try{plan=JSON.stringify(format?delivery(request,format,cap):proposal(request,role,codex,claude,parallel,cap,adaptive,paired&&parallel&&codex&&claude),null,2)}
  catch(e){warning=(e as Error).message;plan=''}
 }
 const download=!format&&structured&&adaptive&&plan?JSON.stringify(upgrade(JSON.parse(plan))):plan
 return <details open={initial?true:undefined}>
  <summary>{initial?'목표 분석 · 전송 전 검토':'에이전트 작업 계획'}</summary>
  <p>입력한 요청과 선행 결과만 전달됩니다. 파일을 내려받은 뒤 내용을 검토하세요.</p>
  <label>Codex 역할 <input list="studio-specialists" disabled={!!format} value={format?'문서 작성자':role} maxLength={32} onChange={e=>setRole(e.target.value)}/></label>
  <datalist id="studio-specialists">{roles.map(r=><option key={r} value={r}/>)}</datalist>
  <p>역할은 분석 관점만 지정합니다. 추가 도구나 파일 권한은 부여되지 않습니다. 의견이 다르면 근거와 재현 결과를 대조하고 판단이 필요한 부분은 보류하세요.</p>
  <label><input type="checkbox" checked={!!format||parallel} disabled={!!format} onChange={e=>setParallel(e.target.checked)}/> {assistant?'Claude와 독립 검토':'Claude와 병렬 검토'}</label>
  {assistant&&<details><summary>긴 자료 분할 · 로컬</summary>
   <textarea aria-label="긴 자료" maxLength={120000} value={long} onChange={e=>{write(e.target.value);collect({});selectSlot(-1);setRequest('');d('')}}/>
   <p>각 부분을 선택해 요청에 복사하세요. 승인과 비용은 계획별로 적용됩니다. 부분 간 근거와 누락을 직접 확인하세요.</p>
   {chunks.map((chunk,i)=><button key={i} onClick={()=>{selectSlot(i);setScope(context);setRequest('부분 '+(i+1)+'/'+chunks.length+'\n'+chunk);d('')}}>부분 {i+1} / {chunks.length} 복사 {answers[i]?'· 기록됨':''}</button>)}
   {current>=0&&<label>부분 {current+1} 검토본<textarea maxLength={8000} value={answers[current]??''} onChange={e=>collect({...answers,[current]:e.target.value})}/></label>}
   <p>검토본 {Object.values(answers).filter(x=>x.trim()).length} / {chunks.length} · 모두 기록하면 순서대로 연결합니다. 사실과 표현의 일관성은 직접 검토하세요.</p>
   {long&&<section><h4>부분별 핵심 문장과 위험 · 로컬 자동 발췌</h4>
    <p>비어 있는 부분 {digest.missing} · 수치 대조 일치 {digest.checked} · 확인 필요 {digest.held}</p>
    <p>원본과 검토본에 같은 기준일·항목·출처를 적으세요. 예시　1월 매출 = 2만원 [출처: 장부@3]</p>
    <pre>{digest.items.join('\n')}</pre>
    <label>호출당 상한 USD <input value={usd} inputMode="decimal" onChange={e=>price(e.target.value)}/></label>
    <p>{total?'각 부분에 현재 호출 상한 적용 시 최대 '+total.calls+'회 · USD '+total.usd:'계획별 예상 상한 미입력'} · 실제 청구는 원장에서 확인</p></section>}
   {assembled&&<a onClick={e=>{if(!confirmPlain())e.preventDefault()}} download="combined.txt" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(assembled)}>연결본 저장 · 평문</a>}
   {long&&slug&&<button onClick={()=>{
    if(!confirmPlain())return
    const value=JSON.stringify({schema:'studio.sections/8',slug,text:long,answers:chunks.map((_,i)=>answers[i]??'')})
    const blob=new Blob([value])
    if(blob.size>4000000)return alert('4MB 초과 · 검토본을 나눠 보관하세요.')
    const a=document.createElement('a')
    a.href=URL.createObjectURL(blob);a.download='sections-checkpoint.json';a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   }}>이어쓰기 저장 · 평문</button>}
   {slug&&<label>이어쓰기 복원<input type="file" accept=".json" onChange={async e=>{
    const f=e.target.files?.[0];e.target.value=''
    if(!f)return
    try{
     if(f.size>4000000)throw Error()
     const prior=checkpoint8(await f.text(),slug)
     if(!confirm('작업 '+slug+'의 현재 분할 원본과 검토본을 교체할까요? 출처와 프로젝트를 직접 확인하세요.'))return
     write(prior.text);collect(prior.answers);selectSlot(-1);setRequest('');d('')
    }catch{alert('복원 파일의 작업 ID, 크기와 형식을 확인하세요.')}
   }}/></label>}
   {long&&<a onClick={e=>{if(!confirmPlain())e.preventDefault()}} download="sections.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(chunks))}>분할 원본 저장 · 평문</a>}
  </details>}
  <p><label>검토 요청 <textarea maxLength={4000} value={request} onChange={e=>{selectSlot(-1);setRequest(e.target.value)}}/></label></p>
  {assistant&&<div className="acx-a">
   <label>목표 결과물 <select value={format} onChange={e=>{choose(e.target.value);collect({});selectSlot(-1);d('');if(e.target.value){c(true);a(true);pair(false);setParallel(true);adapt(true);structure(true);b(Math.max(4,cap||0))}}}><option value="">일반 분석</option>{formats.map(f=><option key={f}>{f}</option>)}</select></label>
   {format&&<p>초안 → 독립 검토 → 종합 → 필요시 한 번 수정합니다. 첫 두 의견 중 질문이나 형식 오류가 있으면 종합 전 보류합니다. 교정 요청과 종합 승인이 충돌하면 보류합니다. 내용의 사실 여부는 직접 확인하세요. 파일 변경이나 발송은 하지 않습니다.</p>}
   <fieldset disabled={!!format}>
   <label><input type="checkbox" checked={codex} onChange={e=>c(e.target.checked)}/> Codex</label>
   <label><input type="checkbox" checked={claude} onChange={e=>a(e.target.checked)}/> Claude Code</label>
   {parallel&&codex&&claude&&<label><input type="checkbox" checked={paired} onChange={e=>pair(e.target.checked)}/> 감독형 동시 전송 · 첫 두 호출을 함께 승인하고 예약합니다. 중지는 다음 단계부터 적용됩니다.</label>}
   <label><input type="checkbox" checked={adaptive} onChange={e=>{adapt(e.target.checked);if(e.target.checked&&cap<4)b(4)}}/> 자동 재계획 · 종합 결과가 REVISE일 때만 Claude에 종합문을 보내 한 번 보완합니다. ASK 또는 형식 오류 시 중지합니다.</label>
   {adaptive&&<label><input type="checkbox" checked={structured} onChange={e=>structure(e.target.checked)}/> 구조화 판정 · 6.0.1 이상 감독형 전용</label>}
   </fieldset><label>호출 상한 <input type="number" min={1} max={12} value={cap} onChange={e=>b(e.target.valueAsNumber)}/></label>
   {codex&&claude&&<p>{parallel?'서로의 답변을 보지 않고 검토 후 종합합니다.':'Claude가 Codex의 초안을 읽고 검토합니다.'}</p>}
   {!(codex&&claude)&&<p>단일 호스트 분석 · 독립 교차 검증 미완료</p>}
   <p>{warning||'읽기 전용 분석 · 각 작업의 모든 선행 결과가 해당 호스트에 전달됩니다.'}</p>
   {plan&&<><ol>{(JSON.parse(download).payload??JSON.parse(plan)).tasks.map((t:any)=><li key={t.id}>{t.dependsOn.join(' + ')||'시작'} → {t.id} · {t.host} · {t.role}<p>{t.prompt}</p></li>)}</ol>
    <button onClick={async()=>{const p=JSON.parse(download).payload??JSON.parse(plan);const result=await orchestrate(p.tasks,async()=> 'dry run',{concurrency:p.concurrency});if(result.status==='succeeded')d(download)}}>전송 없이 모의 실행</button>
    {dry===download&&<><p>모의 실행 통과 · 외부 전송 0건</p>{slug&&<Submit source={request} retain={current>=0?retain:undefined} deliver={!!format} key={slug+download} slug={slug} plan={download}/>}</>}</>}
  </div>}
  {plan&&request.trim()&&(format||role.trim()||!codex)&&<a download="plan.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(download)}>계획 내려받기</a>}
  {adaptive?<p>감독형 전용 · 터미널에서 node apps/studio/src/agents.mjs plan.json --supervised 작업명 으로 검토하고 승인 ID를 마지막에 추가해 실행하세요.</p>:<p><code>node apps/studio/src/agents.mjs plan.json</code>으로 점검 후 실제 전송하려면 <code>--send</code>를 추가하세요. 구독 사용량이 소모됩니다.</p>}
 </details>
}
function Submit({slug,plan,deliver,retain,source}:{source:string,retain?:(text:string)=>void,slug:string,plan:string,deliver:boolean}){
 const [file,save]=useState<ReturnType<typeof resultFile>>()
 const [classification,classify]=useState<string>('미분류')
 const [info,set]=useState<any>()
 const [message,say]=useState('')
 const [busy,lock]=useState(false)
 const [pending,preview]=useState<any>()
 async function relay(action:string,allow?:boolean){
  const res=await fetch('/v1/assistant/analysis',{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},body:JSON.stringify({action,slug,id:info.id,nonce:pending?.nonce,allow})})
  if(!res.ok)throw Error()
  return res.json()
 }
 useEffect(()=>{
  if(!busy||!info)return
  let alive=true
  const timer=setInterval(()=>relay('pending').then(data=>{if(alive)preview(data.preview)}).catch(()=>{if(alive)preview(null)}),1200)
  return ()=>{alive=false;clearInterval(timer)}
 },[busy,info])
 async function action(action:string){
  if(action!=='stop'){lock(true);save(undefined)}
  try{
   const res=await fetch('/v1/assistant/analysis',{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},body:JSON.stringify({action,slug,classification,plan:JSON.parse(plan),id:info?.id})})
   const data=await res.json()
   if(!res.ok){say(data.error);set(null);return}
   if(action==='inspect'){set(data);say('')}
   else if(data.replayed&&data.steps)say([data.status,...data.steps.map((s:any)=>s.step+' · '+s.state)].join('\n'))
   else if(action==='send'&&deliver){
    save(resultFile(data.status,data.answers))
    say((data.status==='waiting'?'판단 필요 · ':'')+(data.answers?.map((r:any)=>r.id+' · '+r.output).join('\n')||data.status))
   }else say(data.answers?.map((r:any)=>r.id+' · '+r.output).join('\n')||data.status)
  }catch{say('결과 미확정 · 원장 확인 필요')}
  finally{if(action!=='stop'){preview(null);lock(false)}}
 }
 return <div><label>요청과 후속 공유 자료의 등급 <select disabled={busy} value={classification} onChange={e=>{classify(e.target.value);set(null);say('')}}>{classes.map(c=><option key={c}>{c}</option>)}</select></label>
 <p>공개 자료인지 직접 확인하세요. 패턴 검사는 모든 민감정보를 판별하지 못합니다. 감독형 분석에서 선행 답변은 생성 후 다시 승인해야 공유됩니다.</p><button disabled={busy||classification!=='공개'} onClick={()=>action('inspect')}>반출 정책 확인</button>
 {info&&<section aria-label="반출 미리보기"><h4>전송 경로와 마스킹된 요청</h4>
 <p>미리보기에서 가린 값도 실제 요청에 남을 수 있습니다. 원본에서 제거하세요. 선행 결과는 생성 전이므로 아래에 ID로 표시됩니다.</p>
 {info.preview.map((t:any)=><details key={t.id} open><summary>{t.host} · {t.role} · {t.id}</summary><pre>{t.request}</pre>공유할 선행 결과 · {t.references.join(', ')||'없음'}</details>)}
 </section>}
 {info&&<p>{slug} · 호출당 최대 USD {info.perCall} · 이번 계획 최대 USD {(info.perCall*info.plan.tasks.length).toFixed(4)} (실비 미확정) · 요청 동시성 {info.plan.concurrency} · 실제 {info.effectiveConcurrency}
 <br/>예상 최대 입력 {Math.max(...info.lengths.map((x:any)=>x.estimate))}자 · 이스케이프 포함 최악 {Math.max(...info.lengths.map((x:any)=>x.worst))}자
 <br/>실제 입력이 24,000자를 넘으면 해당 전송을 중단합니다. 이전 호출 비용은 남습니다.
 <button disabled={busy} onClick={()=>{if(confirm('표시된 요청과 선행 결과를 선택한 외부 호스트에 전송할까요?'))void action('send')}}>전송 승인</button></p>}
 {busy&&pending&&<section><h4>선행 결과 공유 승인 · {pending.host} / {pending.task}</h4>
 <p>아래 요청 본문을 확인하세요. 3분 안에 승인하지 않으면 후속 전송을 중지합니다.</p>
 <pre style={{whiteSpace:'pre-wrap'}}>{pending.prompt}</pre>
 {[true,false].map(ok=><button key={String(ok)} onClick={()=>relay('relay',ok).then(()=>preview(null)).catch(()=>say('승인 만료 또는 변경'))}>{ok?'이번 전송만 승인':'공유 거절'}</button>)}</section>}
 {busy&&<button onClick={()=>action('stop')}>후속 호출 중지</button>}
 {file&&retain&&<button onClick={()=>retain(file.text)}>선택한 부분 검토본으로 기록</button>}
 {file&&<p>요청 원문과 대조 · 수치 확인 필요 {checkClaims(source,file.text).held}줄 · 형식 외 사실은 직접 확인하세요.</p>}
 {file&&<a download="deliverable.txt" href={'data:text/plain;charset=utf-8,'+encodeURIComponent(file.text)}>{file.label} {file.warning} · 평문 저장</a>}
 <p style={{whiteSpace:'pre-wrap'}}>{message}</p></div>
}
