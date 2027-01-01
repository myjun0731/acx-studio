import {useMemo,useState} from 'react'
import type {Run} from './workspaceData'
import {failures} from '../assistant'

export function Desk({runs,jump,live,agents}:{runs:Run[],jump:(id:string)=>void,live:boolean,agents:boolean}){
 const [tab,select]=useState('오늘')
 const [page,move]=useState(0)
 const recent=useMemo(()=>[...runs].sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||'')),[runs])
 const decisions=recent.filter(r=>r.stage==='design'||r.stage==='analysis'||r.problems?.length)
 const done=recent.filter(r=>r.stage==='done')
 const tabs:Record<string,Run[]>={'오늘':recent.filter(r=>r.stage!=='done'),'판단 후보':decisions,'완료':done,'활동':recent}
 const pages=Math.max(1,Math.ceil(tabs[tab].length/25))
 const current=Math.min(page,pages-1)
 return <section aria-label="비서 홈" className="v7-desk">
 <header><b>업무 브리핑</b>　{agents?'승인 후 분석 가능':'로컬 조회'} · {live?'연결됨':'마지막 기록'}</header>
 <nav aria-label="업무 보기">{Object.entries(tabs).map(([key,items])=>
  <button key={key} aria-pressed={tab===key} onClick={()=>{select(key);move(0)}}>{key} <b>{items.length}</b></button>)}</nav>
 {tab==='판단 후보'&&<small>단계와 상태에 따른 추천입니다. 실제 승인 여부는 실행 제어에서 확인하세요.</small>}
 <div className="acx-list">{tabs[tab].slice(current*25,current*25+25).map(r=><button key={r.slug} disabled={!live} onClick={()=>jump(r.slug)}>
 <b>{r.slug}</b> · {r.stage||'미확정'} · 실패 기록 {failures(r.failedSteps)}건
 <br/><small>{r.problems?.length?'상태 확인 필요':r.updatedAt||'시간 미상'}</small>
 </button>)}</div>
 {pages>1&&<nav aria-label="업무 페이지"><button disabled={!current} onClick={()=>move(current-1)}>이전</button> {current+1} / {pages} <button disabled={current===pages-1} onClick={()=>move(current+1)}>다음</button></nav>}
 {!tabs[tab].length&&<p>{runs.length?'해당하는 작업이 없습니다.':'첫 목표를 입력해 보세요. 실행 전에 대상과 기준을 검토할 수 있습니다.'}</p>}
 </section>
}
