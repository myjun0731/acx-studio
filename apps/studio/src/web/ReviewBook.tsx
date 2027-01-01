import {useState} from 'react'
import {LessonLink} from './LessonLink'
import {forms,journal,lessons,timeline} from '../review7'
import type {Run} from './workspaceData'
export function ReviewBook({runs}:{runs:Run[]}){
 const [idle,display]=useState('')
 async function readIdle(){
  try{
   const res=await fetch('/v1/assistant/idle',{headers:{'X-Studio':'control'},cache:'no-store'})
   const value=res.ok?await res.json():null
   display(value?.body||'인계 기록이 없거나 자동 복습이 꺼져 있습니다.')
  }catch{display('조회 실패')}
 }
 const [form,select]=useState(0),[idea,pick]=useState(0),[trial,set]=useState(false),[active,apply]=useState<number|null>(null)
 const [open,show]=useState(false)
 const [prior,previous]=useState(false)
 const now=new Date()
 if(prior)now.setHours(0,0,0,-1)
 const report=open?prior?timeline(runs,form,now).join('\n'):journal(runs,form,now):''
 return <details onToggle={e=>show(e.currentTarget.open)}><summary>업무 복습과 교훈</summary>
 <button onClick={readIdle}>최근 자동 인계 문서 확인</button>
 {idle&&<><pre>{idle}</pre><button onClick={()=>display('')}>인계 닫기</button></>}
 <label>서식 <select value={form} onChange={e=>select(Number(e.target.value))}>{forms.map((f,i)=><option key={f} value={i}>{f}</option>)}</select></label>
 {runs.some(r=>r.events)&&<label><input type="checkbox" checked={prior} onChange={e=>previous(e.target.checked)}/>어제 마감 시각 기준 · 활동 근거 확인</label>}
 <p>작업 ID와 갱신 시각이 포함된 평문입니다. 저장 위치를 확인하세요.</p>
 <pre>{report}</pre>
 <a download="review.md" href={'data:text/markdown;charset=utf-8,'+encodeURIComponent(report)}>복습 기록 저장</a>
 <p>공유하기 전에는 현재 화면에만 적용할 복습 순서 · 권한과 실행 정책은 유지됩니다.</p>
 <select aria-label="교훈 후보" value={idea} onChange={e=>{pick(Number(e.target.value));set(false)}}>{lessons.map((l,i)=><option key={l} value={i}>{l}</option>)}</select>
 <button onClick={()=>set(true)}>미리보기</button>
 {trial&&<p>{lessons[idea]} <button onClick={()=>{apply(idea);set(false)}}>추천 변경 확인</button></p>}
 <p>추천 · {active===null?'최근 변경 먼저 확인':lessons[active]}</p>
 {active!==null&&<button onClick={()=>apply(null)}>교훈 취소</button>}
 {runs.some(r=>r.events)&&<details><summary>재시험 근거로 복습 순서 제안</summary>
 <pre>{timeline(runs,8).join('\n')}</pre>
 <p>같은 단계의 오류 이후 성공 기록입니다. 동일 원인의 해결 여부를 확인한 뒤 적용하세요. 기억과 권한은 변경되지 않습니다.</p>
 <button disabled={!timeline(runs,8).some(s=>s.startsWith('- '))} onClick={()=>{pick(0);set(true)}}>시험 근거 먼저 확인 제안</button>
 </details>}
 <LessonLink apply={apply} active={active}/>
 </details>
}
