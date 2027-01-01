import {useState} from 'react'
export default function Integration(){
 const [ids,edit]=useState(''),[view,set]=useState<any>(),[busy,lock]=useState(false),[error,fail]=useState('')
 async function run(action:string){
  if(action!=='status'&&!confirm(action==='test'?'검토한 후보의 Node 테스트 코드를 로컬에서 실행할까요?':
   action==='merge'?'현재 브랜치를 검증한 커밋으로 이동할까요?':action==='cleanup'?'후보 작업 트리를 정리할까요?':'별도 통합 후보를 생성할까요?'))return
  lock(true);fail('')
  try{
   const response=await fetch('/v1/assistant/integrate',{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},
    body:JSON.stringify({ids:ids.split(',').map(t=>t.trim()),action,token:action==='merge'?view?.approval:view?.head||''})})
   const data=await response.json()
   if(!response.ok)throw Error()
   set(data)
  }catch{set(null);fail('결과를 확인할 수 없습니다. 재실행 전에 상태를 조회하세요.')}
  finally{lock(false)}
 }
 return <details className="acx-a"><summary>Git 통합 센터</summary>
 <p>신뢰하는 저장소 전용 · 작업 브랜치의 커밋을 별도 트리에서 검사합니다.</p>
 <input disabled={busy} aria-label="통합할 작업 ID" placeholder="a,b" value={ids} onChange={e=>{edit(e.target.value);set(null)}}/>
 {Object.entries({prepare:'후보 준비',status:'상태 조회',test:'후보 시험',merge:'통합 승인',cleanup:'후보 정리'}).map(([key,label])=>
 <button key={key} disabled={busy||!ids||(['cleanup','test'].includes(key)&&!view?.head)||(key==='merge'&&!view?.approval)} onClick={()=>run(key)}>{label}</button>)}
 <p role="status">{busy?'진행 중…':error||view?.merged&&'통합 완료 '+view.merged||view?.removed&&'정리 완료'||view?.approval&&'시험 통과 · '+view.approval||view?.head}</p>
 {view?.changes&&<pre>{view.changes}</pre>}</details>
}
