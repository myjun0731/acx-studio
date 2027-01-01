import {useState} from 'react'
import {LessonLink} from './LessonLink'
import {forms,journal,lessons} from '../review7'
import type {Run} from './workspaceData'
export function ReviewBook({runs}:{runs:Run[]}){
 const [form,select]=useState(0),[idea,pick]=useState(0),[trial,set]=useState(false),[active,apply]=useState<number|null>(null)
 const [open,show]=useState(false)
 const report=open?journal(runs,form):''
 return <details onToggle={e=>show(e.currentTarget.open)}><summary>업무 복습과 교훈</summary>
 <label>서식 <select value={form} onChange={e=>select(Number(e.target.value))}>{forms.map((f,i)=><option key={f} value={i}>{f}</option>)}</select></label>
 <p>작업 ID와 갱신 시각이 포함된 평문입니다. 저장 위치를 확인하세요.</p>
 <pre>{report}</pre>
 <a download="review.md" href={'data:text/markdown;charset=utf-8,'+encodeURIComponent(report)}>복습 기록 저장</a>
 <p>공유하기 전에는 현재 화면에만 적용할 복습 순서 · 권한과 실행 정책은 유지됩니다.</p>
 <select aria-label="교훈 후보" value={idea} onChange={e=>{pick(Number(e.target.value));set(false)}}>{lessons.map((l,i)=><option key={l} value={i}>{l}</option>)}</select>
 <button onClick={()=>set(true)}>미리보기</button>
 {trial&&<p>{lessons[idea]} <button onClick={()=>{apply(idea);set(false)}}>추천 변경 확인</button></p>}
 <p>추천 · {active===null?'최근 변경 먼저 확인':lessons[active]}</p>
 {active!==null&&<button onClick={()=>apply(null)}>교훈 취소</button>}
 <LessonLink apply={apply} active={active}/>
 </details>
}
