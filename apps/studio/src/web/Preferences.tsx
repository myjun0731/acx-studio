import {useState} from 'react'
export function Preferences({scope,change}:{scope:string,change:(s:string)=>void}){
 const [rows,set]=useState<any[]>([])
 const [message,say]=useState('')
 async function report(){
  try{
   const r=await fetch('/v1/assistant/hosts',{headers:{'X-Studio':'control'}})
   if(!r.ok)throw Error()
   set(await r.json());say('기본 캐시 경로 기준 · 활성화 여부는 별도 확인이 필요합니다.')
  }catch{say('설치 상태를 확인할 수 없습니다.')}
 }
 return <details><summary>비서 선호와 호스트 진단</summary>
 <p>이 작업의 제안 방식만 변경합니다. 권한과 예산은 바뀌지 않습니다.</p>
 {['다음에도 이렇게','이번만','먼저 물어보기','다시 제안하지 않기','기억 삭제'].map(label=>
  <button key={label} onClick={()=>{
   try{
    if(label==='기억 삭제')localStorage.removeItem(scope)
    else if(label!=='이번만')localStorage.setItem(scope,JSON.stringify({label,at:Date.now()}))
    change(label==='기억 삭제'?'':label)
    say('이 브라우저에 적용했습니다.')
   }catch{say('저장 실패')}
  }}>{label}</button>)}
 <p><button onClick={report}>플러그인 버전 확인</button></p>
 <p role="status">{message}</p>
 {rows.length>0&&<div style={{overflow:'auto'}}><table><thead><tr><th>플러그인</th><th>배포본</th><th>Claude</th><th>Codex</th></tr></thead>
 <tbody>{rows.map(r=><tr key={r.name}><td>{r.name}</td><td>{r.expected}</td><td>{r.claude}</td><td>{r.codex}</td></tr>)}</tbody></table></div>}
 </details>
}
export function preference(scope:string){
 try{
  const entry=JSON.parse(localStorage.getItem(scope)||'null')
  if(entry&&Date.now()-entry.at<30*86400000&&typeof entry.label==='string')return entry.label
  localStorage.removeItem(scope)
 }catch{}
 return ''
}
