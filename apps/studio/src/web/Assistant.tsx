import {useState} from 'react'
import {inbox,triage} from '../assistant'
import type {Run} from './workspaceData'
import './assistant.css'
export default function Assistant({runs,run,jump,live}:{runs:Run[],run?:Run|null,jump:(slug:string)=>void,live:boolean}){
 const [open,show]=useState(false)
 const [goal,set]=useState('')
 const queue=inbox(runs)
 const result=triage(goal,run?.slug)
 return <section className="acx-a">
  <button className="acx-trigger" aria-expanded={open} onClick={()=>show(!open)}>{open?'비서 접기':'업무 비서 열기'} · 확인할 작업 {queue.length}</button>
  {open&&<div className="acx-surface">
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
   {view.notes.map((n:any,i:number)=><p style={{whiteSpace:'pre-wrap'}} key={i}>{n.summary}</p>)}
   <details><summary>프로젝트 감사 기록</summary>{view.audit.map((a:any,i:number)=><div key={i}>{a.stamp} · {a.action} · {a.status}</div>)}</details>
  </>}
 </details>
}
