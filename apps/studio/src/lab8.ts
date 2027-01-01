import {randomUUID,timingSafeEqual} from 'node:crypto'
// Volatile synthetic service. No external network adapter or project files.
export function lab8(secret:string,clock=Date.now){
 if(secret.trim().length<20||Buffer.byteLength(secret)>128)throw Error('시험용 확인 코드 길이 오류')
 const pin=Buffer.from(secret)
 const issue={id:'LAB-1',title:'합성 로그인 점검',revision:1,comments:[] as string[]}
 let closed=false,bad=0
 const pending=new Map<string,{actor:string,revision:number,text:string,until:number}>()
 const completed=new Map<string,{actor:string,revision:number}>()
 function revoke(){closed=true;pending.clear();completed.clear();issue.comments.length=0}
 return (actor:string,input:any)=>{
  if(closed||!actor)throw Error('연결 해제됨')
  const now=clock()
  for(const [key,t] of pending)if(t.until<=now)pending.delete(key)
  const {action,id,revision,text,code}=input
  if(action==='read')return structuredClone(issue)
  if(action==='preview'){
   if(revision!==issue.revision||typeof text!=='string'||!text.trim()||text.length>500||pending.size>=16||issue.comments.length>=100)throw Error('새로고침 필요')
   const key=randomUUID()
   pending.set(key,{actor,revision,text,until:now+60000})
   return {ticket:key,revision,text,target:issue.id,until:now+60000}
  }
  if(action==='revoke'){revoke();return {closed:true}}
  if(action==='receipt'){
   const item=completed.get(id)
   if(item?.actor!==actor)throw Error('기록 없음')
   return {confirmed:item.revision}
  }
  const row=pending.get(id)
  if(!row||row.actor!==actor||row.revision!==issue.revision)throw Error('변경 또는 만료')
  pending.delete(id)
  if(action==='cancel')return {cancelled:true}
  const supplied=Buffer.from(typeof code==='string'?code:'')
  if(action!=='approve'||supplied.length!==pin.length||!timingSafeEqual(pin,supplied)){
   if(++bad>=5)revoke()
   throw Error('재인증 실패')
  }
  bad=0
  issue.comments.push(row.text)
  completed.set(id,{actor,revision:++issue.revision})
  pending.clear()
  return {confirmed:issue.revision}
 }
}
