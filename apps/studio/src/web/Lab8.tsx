import {useState} from 'react'
type Preview={ticket:string,revision:number,target:string,text:string,until:number}
type Row={id:string,title:string,revision:number,comments:string[]}
export function Lab8(){
 const [issue,set]=useState<Row>(),[ticket,show]=useState<Preview>()
 const [busy,lock]=useState(false),[note,say]=useState(''),[text,edit]=useState(''),[pin,code]=useState('')
 const [last,remember]=useState('')
 async function send(action:string){
  if(busy)return
  lock(true);code('')
  const id=action==='receipt'?last:ticket?.ticket
  if(action==='approve'&&id)remember(id)
  try{
   const response=await fetch('/v1/assistant/lab8',{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},body:JSON.stringify({action,id,revision:issue?.revision,text:action==='preview'?text:undefined,code:action==='approve'?pin:undefined})})
   if(!response.ok)throw Error()
   const data=await response.json()
   show(undefined)
   if(action==='read'){set(data);say('시험 서버 조회 완료')}
   if(action==='preview'){show(data);say('내용과 목적지를 확인하세요.')}
   if(action==='cancel')say('취소했습니다.')
   if(data.confirmed){set(undefined);edit('');say('댓글 기록 확인 · 개정 '+data.confirmed)}
   if(data.closed){remember('');set(undefined);edit('');say('서버 재시작 전까지 연결이 해제되었습니다.')}
  }catch{show(undefined);set(undefined);say('확인 실패 · 시험 서버 설정, 접근 권한과 코드를 확인하세요. 전송 후에는 영수증부터 확인하세요.')}
  finally{lock(false)}
 }
 return <details style={{overflowWrap:'anywhere'}} onToggle={e=>{if(!e.currentTarget.open)code('')}}>
 <summary>로컬 이슈 서버 · 시험용</summary>
 <p>합성 댓글만 사용하세요. 이 서버의 메모리에만 기록됩니다. 승인 전 60초 안에 시험 코드를 다시 입력하세요.</p>
 <fieldset disabled={busy}>
 <button onClick={()=>send('read')}>시험 이슈 조회</button>
 {issue&&<><p>{issue.id} · {issue.title} · 개정 {issue.revision}</p>
 {issue.comments.map((c,i)=><p key={i}>{c}</p>)}
 <label>시험 댓글<textarea maxLength={500} value={text} disabled={!!ticket} onChange={e=>edit(e.target.value)}/></label>
 <button disabled={!text.trim()||!!ticket} onClick={()=>send('preview')}>시험 댓글 검토</button></>}
 {ticket&&<section><p>{ticket.target} @{ticket.revision} · {ticket.text}</p>
 <label>시험 확인 코드<input type="password" autoComplete="off" value={pin} onChange={e=>code(e.target.value)}/></label>
 <button disabled={!pin} onClick={()=>send('approve')}>시험 서버에 한 번 기록</button>
 <button onClick={()=>send('cancel')}>검토 취소</button></section>}
 {last&&<button onClick={()=>send('receipt')}>마지막 영수증 확인</button>}
 <button onClick={()=>{if(confirm('시험 기록을 지우고 이 서버의 모든 시험 연결을 해제할까요?'))void send('revoke')}}>시험 연결 회수</button>
 </fieldset><p role="status">{note}</p></details>
}
