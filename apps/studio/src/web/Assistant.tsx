import {useState,useRef} from 'react'
import {Preferences,preference} from './Preferences'
import {inbox,triage} from '../assistant'
import type {Run} from './workspaceData'
import './assistant.css'
export default function Assistant({runs,run,jump,live,workspace}:{workspace:string,runs:Run[],run?:Run|null,jump:(slug:string)=>void,live:boolean}){
 const scope='acx.assistant.preference.'+JSON.stringify([workspace,run?.slug])
 const [mode,change]=useState(()=>preference(scope))
 const [open,show]=useState(mode==='다음에도 이렇게')
 const [goal,set]=useState('')
 const queue=inbox(runs)
 const result=triage(goal,run?.slug)
 return <section className="acx-a">
  <button className="acx-trigger" aria-expanded={open} onClick={()=>show(!open)}>{open?'비서 접기':'업무 비서 열기'} · 확인할 작업 {queue.length}</button>
  {open&&<div className="acx-surface">
   <Preferences scope={scope} change={change}/>
   {mode&&<p>현재 선호 · {mode}</p>}
   {live&&queue.length>0&&mode!=='다시 제안하지 않기'&&<p role="status">{mode==='먼저 물어보기'?'이 작업을 검토할까요?':'우선 확인 추천'} · {queue[0].slug} · {queue[0].reason}</p>}
   <div className="acx-cols">
    <div><small>01　목표 정리</small><h3>{run?.slug||'작업을 선택하세요'}</h3>
    <textarea aria-label="업무 목표" maxLength={1500} placeholder="현재 작업의 실패 원인을 찾아줘" value={goal} onChange={e=>set(e.target.value)}/>
    <p role="status">{goal?result.note:'로컬에서 목표를 정리합니다. 자동 등록과 전송은 하지 않습니다.'}</p>
    {goal&&<button onClick={()=>set('')}>입력 지우기</button>}</div>
    <div><small>02　내가 할 일</small><h3>{live?'우선 확인할 작업':'연결 확인 필요 · 마지막 기록'}</h3>
    <div className="acx-list">{queue.map(q=><button key={q.slug} onClick={()=>jump(q.slug)}>
     <b>{q.slug}</b> · {q.reason}<br/><small>{q.stage||'확인 필요'} · {q.updatedAt||'갱신 시각 미상'}</small></button>)}
     {!queue.length&&<p>현재 목록에 추가 확인 항목이 없습니다.</p>}</div></div>
   </div>
   <Portfolio/>
   {run&&<Review slug={run.slug}/>}
   {run&&<History slug={run.slug}/>}
  </div>}
 </section>
}
function History({slug}:{slug:string}){
 const [view,set]=useState<any>()
 async function refresh(){
  try{
   const r=await fetch('/v1/assistant/history/'+encodeURIComponent(slug),{cache:'no-store'})
   set(r.ok?await r.json():null)
  }catch{set(null)}
 }
 return <details onToggle={e=>{if(e.currentTarget.open)void refresh()}}>
  <summary>실행 기록과 일일 복습</summary>
  {view===null?<p>로컬 소유자 실행 제어 모드에서 기록을 확인하세요.</p>:view&&<>
   <button onClick={refresh}>다시 조회</button>
   {view.pending.length>0&&<p>미확정 {view.pending.length}건 · 실행 제어에서 먼저 중지하고 영수증을 대조하세요. 재전송하지 마세요.</p>}
   <div className="acx-list">{view.recent.map((r:any,i:number)=><div key={i}>{r.stamp||'과거 기록'} · {r.action||'동작 미상'} · {r.status}</div>)}</div>
   {view.observations.map((o:any)=><p key={o.reason}>{o.stamp} · {o.reason}</p>)}
   {view.patterns.map((p:any)=><p key={p.action}>7일 복습 · {p.action} 실패 {p.failures}회 · 다음 시도 전 공통 원인을 검토하세요.</p>)}
   {view.notes.map((n:any,i:number)=><p style={{whiteSpace:'pre-wrap'}} key={i}>{n.summary}</p>)}
   <details><summary>프로젝트 감사 기록</summary>{view.audit.map((a:any,i:number)=><div key={i}>{a.stamp} · {a.action} · {a.status}</div>)}</details>
  </>}
 </details>
}
function Review({slug}:{slug:string}){
 const [rows,set]=useState<any[]>([])
 const [msg,say]=useState('로컬 개발 도구 권한이 필요합니다. 원장 확인은 실행 승인과 별개입니다.')
 async function inspect(){
  set([]);say('검토 근거 확인 중…')
  try{
   const res=await fetch('/v1/assistant/review/'+encodeURIComponent(slug),{method:'POST',headers:{'X-Studio':'control'}})
   if(!res.ok)throw Error()
   const data=await res.json()
   set(data);say(data.length?'조회 시점의 검토 범위입니다. 변경 후 다시 확인하세요.':'교차 검토 이력이 없습니다.')
  }catch{say('미검증 · 개발 도구 권한과 Git 상태, 검토 기록을 확인하세요.')}
 }
 const labels:Record<string,string>={single:'단독',unverified:'미검증',stale:'변경 후 만료',partial:'일부 제외',disagree:'의견 불일치',issues:'수정 필요','ledger-confirmed':'원장 응답 확인'}
 return <details><summary>교차 검증 센터</summary>
  <button onClick={inspect}>검토 근거 대조</button><p>{msg}</p>
  {rows.map((r,i)=><p key={i}><b>{labels[r.status]}</b> · {r.current}<br/>{r.host} 중요 지적 {Number.isInteger(r.session)?r.session:'미상'} · {r.peer} {r.verdict}</p>)}
 </details>
}
function Portfolio(){
 const generation=useRef(0)
 const [rows,set]=useState<any[]>([])
 const [msg,say]=useState('')
 async function refresh(){
  const current=++generation.current
  set([]);say('조회 중…')
  async function load(extra=''){
   const res=await fetch('/v1/assistant/projects'+extra,{headers:{'X-Studio':'control'},cache:'no-store'})
   if(!res.ok)throw Error()
   return res.json()
  }
  try{
   const {count}=await load()
   if(current!==generation.current)return
   say(count?'조회 시점의 읽기 전용 요약':'등록된 프로젝트가 없습니다. 시작 시 ACX_LOCAL_PROJECTS에 신뢰하는 로컬 절대 경로의 JSON 배열을 지정하세요.')
   await Promise.all(Array.from({length:count},async(_,i)=>{
    const row=await load('/'+i).catch(()=>null)
    if(current===generation.current)set(prev=>[...prev,{i,row}])
   }))
  }catch{say('조회 권한을 확인하세요.')}
 }
 return <details onToggle={e=>{if(!e.currentTarget.open){generation.current++;set([]);say('')}}}><summary>등록 프로젝트 현황</summary>
  <button disabled={msg==='조회 중…'} onClick={refresh}>요약 조회</button><p>{msg}</p>
  {rows.map(({row:r,i})=><p key={i}>{r?r.name+' · '+r.id.slice(0,8)+' · 진행 '+r.active+' / '+r.total+' · 문제 '+r.issues+' · '+r.at:'프로젝트 '+(i+1)+' · 연결 확인 필요'}</p>)}
 </details>
}
