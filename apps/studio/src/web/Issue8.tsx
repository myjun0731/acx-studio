import {useState} from 'react'
import {mock8} from '../issue8'
export function Issue8(){
 const [sandbox]=useState(mock8)
 const [raw,set]=useState('{"id":"demo-1","title":"로그인 확인","revision":1}')
 const [body,edit]=useState('')
 const [note,say]=useState('')
 const [token,hold]=useState('')
 function clear(){sandbox.cancel();hold('');say('')}
 function act(){
  try{
   if(token){
    const local=sandbox.consume(token,raw,body)
    hold('');say('모의 댓글 기록 · 이 화면에만 표시됨 '+local)
   }else{
    const t=sandbox.preview(raw,body)
    hold(t.id);say('60초 내 확인 · '+t.snapshot)
   }
  }catch{clear();say('이슈 ID, 제목, 개정 번호와 댓글 또는 만료 시각을 확인하세요.')}
 }
 return <details style={{maxWidth:'100%',overflowWrap:'anywhere'}} onToggle={e=>{if(!e.currentTarget.open)clear()}}>
 <summary>이슈 검토 연습 · 오프라인</summary>
 <p>모바일 화면 검토용 모의 이슈입니다. 실제 권한이나 외부 전송은 없습니다. 합성 자료만 사용하세요.</p>
 <label>이슈 JSON<textarea value={raw} maxLength={16384} onChange={e=>{clear();set(e.target.value)}}/></label>
 <label>댓글 초안<textarea value={body} maxLength={1500} onChange={e=>{clear();edit(e.target.value)}}/></label>
 <p role="status">{note}</p>
 <button onClick={act}>{token?'모의 승인':'변경 내용 검토'}</button>
 <button onClick={()=>{clear();edit('');set('')}}>철회 및 비우기</button>
 </details>
}
