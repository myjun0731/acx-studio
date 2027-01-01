import {useEffect,useRef,useState} from 'react'
import {conflict8,lessonIssue,rotateLesson,encode,decode,selectLesson,type Lesson} from '../lesson7'
import {lessons} from '../review7'

type Props={apply:(value:number|null)=>void,active:number|null}
export function LessonLink({apply,active}:Props){
 const [pass,password]=useState(''),[link,name]=useState(''),[device,set]=useState('A')
 const [note,say]=useState(''),[connected,show]=useState(false),[busy,lock]=useState(false)
 const session=useRef<{dir:any,secret:string,key:string,head?:Lesson}|undefined>(undefined)
 const [branches,compare]=useState<Lesson[]>([])
 const alive=useRef(true)
 const running=useRef(false)
 function disconnect(){session.current=undefined;show(false);say('연결 해제 · 공유 폴더 파일은 유지됩니다.')}
 useEffect(()=>{
  alive.current=true
  const timer=setInterval(()=>{if(session.current&&!running.current)void sync(false)},30000)
  return ()=>{alive.current=false;session.current=undefined;clearInterval(timer)}
 },[])
 async function sync(write:boolean,initial=false){
  const s=session.current
  if(!s||running.current)return
  running.current=true;lock(true)
  try{
   const rows:Lesson[]=[]
   for await(const [filename,h] of s.dir.entries()){
    if(!/^lesson-[a-f0-9-]{36}\.acx$/.test(filename))continue
    if(rows.length>=32)throw Error('limit')
    rows.push(await decode(await h.getFile(),s.secret,s.key))
   }
   const tips=conflict8(rows)
   if(tips.length>1&&s===session.current){
    disconnect();compare(tips);say('동시 변경 · 원본 파일을 보존했습니다. 선택한 값을 새 이름과 암호로 내보내세요.');return
   }
   const head=selectLesson(rows)
   if(s!==session.current)return
   if(s.head&&!rows.some(r=>JSON.stringify(r)===JSON.stringify(s.head)))throw Error('changed')
   if(JSON.stringify(head)!==JSON.stringify(s.head)){
    if(write)throw Error('changed')
    if(head){
     if(initial&&!confirm('현재 추천을 다음 값으로 교체할까요? '+(head.value===null?'기본값':lessons[head.value])))return disconnect()
     apply(head.value)
    }
    s.head=head
   }
   if(write){
    if(rows.length>=32)throw Error('limit')
    const row={device,seq:(head?.seq||0)+1,previous:head?head.device+'-'+head.seq:'',value:active,at:Date.now()}
    const content=await encode(row,s.secret,s.key)
    if(s!==session.current)return
    const file=await s.dir.getFileHandle('lesson-'+crypto.randomUUID()+'.acx',{create:true})
    const stream=await file.createWritable()
    try{await stream.write(content);await stream.close()}catch(e){await stream.abort().catch(()=>{});throw e}
    if(JSON.stringify(await decode(await file.getFile(),s.secret,s.key))!==JSON.stringify(row))throw Error()
    s.head=row
   }
   if(alive.current)say('동기화 확인 · 기록 '+(s.head?.seq||0))
  }catch(error){
   if(alive.current){disconnect();say('동기화 보류 · '+lessonIssue(error))}
  }finally{running.current=false;if(alive.current)lock(false)}
 }
 async function rotate(){
  if(connected||busy)return
  lock(true)
  try{
   const blob=await rotateLesson(active,pass,link,device)
   const a=document.createElement('a')
   a.download='lesson-'+crypto.randomUUID()+'.acx'
   a.href=URL.createObjectURL(blob)
   a.click()
   setTimeout(()=>URL.revokeObjectURL(a.href),30000)
   say('검증한 새 첫 기록입니다. 빈 전용 폴더에 이 파일만 옮긴 뒤 새 이름과 암호로 다시 연결하세요.')
  }catch(e){say(lessonIssue(e))}finally{lock(false);password('')}
 }
 async function connect(){
  compare([])
  try{
   const dir=await (window as any).showDirectoryPicker({mode:'readwrite'})
   if(!alive.current)return
   session.current={dir,secret:pass,key:link.trim()}
   password('');show(true);await sync(false,true)
  }catch{say('이 브라우저의 폴더 선택 권한을 확인하세요.')}
 }
 return <details><summary>암호화 교훈 동기화 · 시험 기능</summary>
 <p>두 기기의 전용 동기화 폴더와 같은 연결 이름·암호가 필요합니다. 신뢰한 폴더에서 추천 순서만 공유합니다. 연결 중 30초마다 새 기록을 자동 적용합니다. 두 기기의 동시 수정은 보류합니다. 최대 32개, 첫 기록 후 90일 이내 새 폴더로 교체하세요.</p>
 {branches.length>0&&<section><h4>충돌 비교 · 자동 덮어쓰기 없음</h4>
 {branches.map(r=><button key={r.device+'-'+r.seq} disabled={busy||Date.now()-r.at>=90*86400000} onClick={()=>{
  if(Date.now()-r.at>=90*86400000)return
  apply(r.value);compare([]);name('');password('');say('이 화면에 적용했습니다. 새 묶음으로 저장하세요.')
 }}>{r.device} #{r.seq} · {new Date(r.at).toLocaleString()} · {r.value===null?'기본값 복원':lessons[r.value]}</button>)}
 <button onClick={()=>compare([])}>보류</button></section>}
 <fieldset disabled={connected||busy}>
 <label>교훈 연결 <input value={link} onChange={e=>name(e.target.value)}/></label>
 <label>교훈 암호 <input autoComplete="off" type="password" value={pass} onChange={e=>password(e.target.value)}/></label>
 <label>기기 <select value={device} onChange={e=>set(e.target.value)}><option>A</option><option>B</option></select></label>
 <button disabled={!link.trim()||pass.trim().length<16} onClick={connect}>전용 폴더 선택 및 연결</button>
 <p>32건 또는 만료 전에 연결 해제 후 새 이름과 새 암호를 입력하세요. 현재 추천만 이전합니다. 기존 사본은 이전 암호로 계속 열립니다. 기존 기기의 폴더 권한은 별도 회수하세요.</p>
 <button disabled={!link.trim()||pass.trim().length<16} onClick={rotate}>현재 추천으로 새 암호화 묶음 저장</button>
 </fieldset>
 {connected&&<><button disabled={busy} onClick={()=>sync(true)}>{active===null?'기본값 복원 공유':'현재 추천 공유'}</button>
 <button disabled={busy} onClick={disconnect}>연결 해제</button></>}
 <p>{note}</p></details>
}
