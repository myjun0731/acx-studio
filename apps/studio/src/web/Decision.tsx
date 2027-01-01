import {useEffect,useState} from 'react'

import {type Card,labels,openCard,seal,train} from '../memory'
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
export function Decision({scope,revision,use,task,goal}:{goal:string,task:string,scope:string,revision:string,use:(value:string)=>void}){
 const key=scope+'.confirmed'
 const [text,set]=useState(''),[source,cite]=useState(''),[note,say]=useState('')
 const [card,save]=useState<Card>()
 const [pass,password]=useState(''),[pair,pairing]=useState(''),[example,teach]=useState(''),[label,choose]=useState(labels[0])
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
   if(remove){await entry(key,'delete');save(undefined);set('');cite('');teach('');password('');say('삭제했습니다.');return}
   const next={examples:valid?card.examples:[],decision:text,source,until:new Date(Date.now()+90*86400000).toISOString(),revision}
   await write(key,next);save(next);say('사용자가 확인한 기준을 저장했습니다.')
  }catch{say('변경하지 못했습니다. 브라우저 저장 권한을 확인하세요.')}
  finally{lock(false)}
 }
 const valid=card&&revision!==''&&card.revision===revision&&Date.parse(card.until)>Date.now()
 const examples=valid?card.examples??[]:[]
 const suggestion=valid&&train(examples)(goal)
 async function transfer(file?:File,next?:Card){
  lock(true)
  try{
   const id=JSON.stringify([pair.trim(),task])
   if(file){
    next=await openCard(file,pass,id,revision)
    if(!confirm('같은 프로젝트와 작업인지 확인하세요. 현재 기준과 학습 예시를 교체합니다.\n'+task+' · '+revision+'\n'+next.decision+'\n'+next.source+'\n'+JSON.stringify(next.examples)))return
   }
   if(next){
    if(Date.parse(next.until)<=Date.now()||JSON.stringify(await read(key))!==JSON.stringify(card))throw Error()
    await write(key,next);save(next);set(next.decision);cite(next.source);teach('');say('저장하고 로컬 분류기를 다시 학습했습니다.')
   }else if(valid&&Date.parse(card.until)>Date.now()){
    const link=document.createElement('a')
    link.href=URL.createObjectURL(await seal(card,pass,id));link.download='decision.acx';link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    say('저장된 판단과 예시를 암호화했습니다.')
   }
  }catch{say('암호, 연결 이름, 작업명, 개정, 만료 또는 다른 탭의 변경을 확인하세요.')}
  finally{lock(false);password('')}
 }
 return <>{suggestion&&<p>내 예시 기반 추천 · {suggestion} · 자동 적용 없음</p>}<details><summary>판단 기준 기억 · 이 작업만</summary>
 <p>포트가 바뀌면 이전 기록이 보이지 않습니다. 닫기 전에 아래 암호화 파일로 내보내고 새 창에서 가져오세요. 이 브라우저에 90일 보관합니다. 키도 같은 브라우저에 저장됩니다. 기밀 원문이나 비밀번호를 기록하지 마세요.</p>
 <label>확정한 판단<textarea disabled={busy} value={text} maxLength={500} onChange={e=>set(e.target.value)}/></label>
 <label>근거와 적용 조건<input disabled={busy} value={source} maxLength={220} onChange={e=>cite(e.target.value)}/></label>
 <button disabled={busy||!text.trim()||!source.trim()||!revision} onClick={()=>update(false)}>확인 후 저장</button>
 <button disabled={busy} onClick={()=>update(true)}>판단 기록 삭제</button>
 {card&&<p>{valid?'저장된 기준 · '+card.decision+' · '+card.source:'개정 변경 또는 만료 · 재확인 필요'}
 <button disabled={!valid||busy} onClick={()=>{if(Date.parse(card.until)>Date.now())use(card.decision+' ('+card.source+')')}}>목표 검토에 복사</button></p>}
 {valid&&<fieldset disabled={busy||text!==card.decision||source!==card.source}><legend>로컬 의도 분류기 · 확인한 예시 {examples.length}/30</legend>
 <input placeholder="민감하지 않은 표현" maxLength={120} value={example} onChange={e=>teach(e.target.value)}/>
 <select value={label} onChange={e=>choose(e.target.value)}>{labels.map(x=><option key={x}>{x}</option>)}</select>
 <button disabled={examples.length>=30||example.trim().length<2} onClick={()=>transfer(undefined,{...card,examples:[...examples,{text:example,label}]})}>예시 확인 및 재학습</button>
 {examples.map((x,i)=><p key={i}>{x.text} → {x.label} <button onClick={()=>transfer(undefined,{...card,examples:examples.filter((_,j)=>j!==i)})}>예시 삭제</button></p>)}</fieldset>}
 <fieldset disabled={busy}><legend>기기 간 수동 동기화 · 저장한 판단과 예시</legend>
 <p>프로젝트마다 고유한 연결 이름과 긴 암호를 사용하세요. 다른 기기에서 같은 이름과 암호로 파일을 여세요.</p>
 <input placeholder="연결 이름" value={pair} onChange={e=>pairing(e.target.value)}/>
 <input type="password" autoComplete="new-password" placeholder="암호 16자 이상" value={pass} onChange={e=>password(e.target.value)}/>
 <button disabled={!valid||!pair.trim()||pass.trim().length<16} onClick={()=>transfer()}>암호화 파일 저장</button>
 <label>가져와 비교<input type="file" accept=".acx" disabled={!pair.trim()||pass.trim().length<16||!revision} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void transfer(f)}}/></label></fieldset>
 <p role="status">{note}</p></details></>
}
