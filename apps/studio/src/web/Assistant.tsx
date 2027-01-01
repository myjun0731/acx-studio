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
  </div>}
 </section>
}
