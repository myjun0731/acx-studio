import {useEffect,useState} from 'react'

type Card={decision:string;source:string;until:string;revision:string}
function vault(){
 return new Promise<IDBDatabase>((resolve,reject)=>{
  const r=indexedDB.open('acx-decisions',1)
  r.onupgradeneeded=()=>r.result.createObjectStore('notes')
  r.onsuccess=()=>resolve(r.result)
  r.onerror=()=>reject(r.error)
 })
}
async function entry(key:string,mode:'get'|'delete'|'put',value?:unknown){
 const db=await vault()
 try{
  return await new Promise<any>((resolve,reject)=>{
   const tx=db.transaction('notes',mode==='get'?'readonly':'readwrite')
   const table=tx.objectStore('notes')
   const op=mode==='put'?table.put(value,key):mode==='get'?table.get(key):table.delete(key)
   tx.oncomplete=()=>resolve(op.result)
   tx.onabort=()=>reject(tx.error)
  })
 }finally{db.close()}
}
const bytes=(s:string)=>new TextEncoder().encode(s)
async function write(key:string,card:Card){
 const secret=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const body=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(key)},secret,bytes(JSON.stringify(card)))
 await entry(key,'put',{iv,body,secret})
}
async function read(key:string):Promise<Card|undefined>{
 const row=await entry(key,'get')
 if(!row)return
 const body=await crypto.subtle.decrypt({name:'AES-GCM',iv:row.iv,additionalData:bytes(key)},row.secret,row.body)
 return JSON.parse(new TextDecoder().decode(body))
}
export function Decision({scope,revision,use}:{scope:string,revision:string,use:(value:string)=>void}){
 const key=scope+'.confirmed'
 const [text,set]=useState(''),[source,cite]=useState(''),[note,say]=useState('')
 const [card,save]=useState<Card>()
 const [busy,lock]=useState(true)
 useEffect(()=>{
  let alive=true
  read(key).then(async v=>{
   if(!alive||!v)return
   if(Date.parse(v.until)<=Date.now()){await entry(key,'delete');return}
   save(v);set(v.decision);cite(v.source)
  }).catch(()=>say('이 브라우저에서 기억을 열 수 없습니다.')).finally(()=>{if(alive)lock(false)})
  return ()=>{alive=false}
 },[key])
 async function update(remove:boolean){
  lock(true)
  try{
   if(remove){await entry(key,'delete');save(undefined);set('');cite('');say('삭제했습니다.');return}
   const next={decision:text,source,until:new Date(Date.now()+90*86400000).toISOString(),revision}
   await write(key,next);save(next);say('사용자가 확인한 기준을 저장했습니다.')
  }catch{say('변경하지 못했습니다. 브라우저 저장 권한을 확인하세요.')}
  finally{lock(false)}
 }
 const valid=card&&revision!==''&&card.revision===revision&&Date.parse(card.until)>Date.now()
 return <details><summary>판단 기준 기억 · 이 작업만</summary>
 <p>이 브라우저에 90일 보관합니다. 키도 같은 브라우저에 저장됩니다. 기밀 원문이나 비밀번호를 기록하지 마세요.</p>
 <label>확정한 판단<textarea disabled={busy} value={text} maxLength={500} onChange={e=>set(e.target.value)}/></label>
 <label>근거와 적용 조건<input disabled={busy} value={source} maxLength={220} onChange={e=>cite(e.target.value)}/></label>
 <button disabled={busy||!text.trim()||!source.trim()||!revision} onClick={()=>update(false)}>확인 후 저장</button>
 <button disabled={busy} onClick={()=>update(true)}>판단 기록 삭제</button>
 {card&&<p>{valid?'저장된 기준 · '+card.decision+' · '+card.source:'개정 변경 또는 만료 · 재확인 필요'}
 <button disabled={!valid||busy} onClick={()=>{if(Date.parse(card.until)>Date.now())use(card.decision+' ('+card.source+')')}}>목표 검토에 복사</button></p>}
 <p role="status">{note}</p></details>
}
