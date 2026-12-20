import {useEffect,useRef,useState} from 'react'

export const tools=['스킬 추천','MCP 등록','에이전트 배정','실행 기록','자료 · 실험','워크플로','실행 제어','근거 비교']
const destinations=[...tools,'개요','분석','설계','작업','추적성','위키','컨텍스트','실험','맞춤 설정']
const hints=['검색 · 즐겨찾기 · 인계','연결 상태 · 호스트 진단','역할 · 검토자 설정','이력 · 비용 · 성능','자료 모음 · 검토','단계 편집 · 시뮬레이션','승인 · 일시정지 · 재개','문서 버전 · 변경 사항','현재 단계 · 상태','요구사항 문서','설계 문서','작업 계획 · 태스크','실패 테스트 · TC','색인 · 노트','자료 선택 · 예산','모델 결과 · 점수','배치 · 강조색 · 지표']
export const metrics:Record<string,string>={runs:'전체',active:'진행 중',done:'완료',broken:'판독 오류',failedSteps:'누적 실패',calls:'호출',pending:'대기',failed:'호출 실패',knownUSD:'확인 비용',unknownCost:'비용 미상',pendingUSD:'예약 금액'}
const groups=[{title:'작업 도구',from:0,to:7},{title:'화면 이동',from:8,to:12},{title:'자료 · 지식',from:13,to:15},{title:'환경',from:16,to:16}]
const widgets=['요청','실행 통계','원장','비용 상세','키보드 도움말']
const storage='acx.dashboard.1'
const standard={pins:[6,5,0,2],metrics:['runs','active','done','broken','knownUSD','unknownCost'],widgets:[0,1,2,3,4],compact:false,accent:'blue',sidebar:true,sort:'recent',start:0}
type Config=typeof standard
function read(raw:string):Config{
 const o=JSON.parse(raw)
 if(!o||typeof o!=='object')throw Error()
 function list<T>(v:unknown,allowed:T[]){
  if(!Array.isArray(v)||v.some(k=>!allowed.includes(k)))throw Error()
  return [...new Set<T>(v)]
 }
 return {pins:list(o.pins,tools.map((_,i)=>i)),metrics:list(o.metrics,Object.keys(metrics)),widgets:list(o.widgets,standard.widgets),
 compact:o.compact===true,sidebar:o.sidebar!==false,accent:['blue','violet','green'].includes(o.accent)?o.accent:'blue',
 sort:['recent','name','issues'].includes(o.sort)?o.sort:'recent',start:tools[o.start]&&Number.isInteger(o.start)?o.start:0}
}
export function useDashboard(){
 const [config,set]=useState(()=>{try{return read(localStorage.getItem(storage)||'')}catch{return standard}})
 const [saved,mark]=useState(true)
 function change(p:Partial<Config>){
  const next={...config,...p}
  set(next)
  try{localStorage.setItem(storage,JSON.stringify(next));mark(true)}catch{mark(false)}
 }
 return {config,change,saved}
}
const paths=[
'M12 3l2.7 6.3 6.8.6-5.2 4.5 1.6 6.6-5.9-3.5L6.1 21l1.6-6.6-5.2-4.5 6.8-.6Z',
'M9 15l6-6M7 12l-2 2a4 4 0 0 0 6 6l3-3m3-5 2-2a4 4 0 0 0-6-6l-3 3',
'M4 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M10 3a4 4 0 1 0 .01 8A4 4 0 0 0 10 3m7 4a3 3 0 0 1 0 6m1 2q3 0 3 5',
'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2',
'M4 4h6l2 3h9v13H3V4Z',
'M3 3h6v6H3Zm12 12h6v6h-6ZM6 9v7q0 2 2 2h7M9 6h7q2 0 2 2v7',
'M8 5v14l12-7Z',
'M4 4h6v16H4Zm10 0h6v16h-6Z',
'M3 7h5m4 0h9M3 17h10m4 0h4M8 4h4v6H8Zm5 10h4v6h-4Z',
'M10 3a7 7 0 1 0 .01 14A7 7 0 0 0 10 3m5 12 6 6',
'M3 4h18v16H3ZM9 4v16']
export function Icon({id}:{id:number}){
 return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[id]}/></svg>
}
export function DashboardMenu({settings,openTool}:{settings:ReturnType<typeof useDashboard>,openTool:(i:number)=>void}){
 const {config:c,change,saved}=settings
 const modal=useRef<HTMLDialogElement>(null)
 const [prefs,show]=useState(false),[q,search]=useState(''),[error,warn]=useState('')
 function open(edit:boolean){search('');show(edit);warn('');if(!modal.current?.open)modal.current?.showModal();modal.current?.querySelector('.modal-body')?.scrollTo(0,0);requestAnimationFrame(()=>{if(modal.current?.open)modal.current.querySelector<HTMLElement>(edit?'button':'input')?.focus()})}
 useEffect(()=>{
  function key(e:KeyboardEvent){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();open(false)}}
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)
 },[])
 const matches=destinations.map((_,i)=>i).filter(i=>(destinations[i]+hints[i]).toLowerCase().includes(q.trim().toLowerCase()))
 function jump(i:number){if(i===16){open(true);return}modal.current?.close();openTool(i)}
 function options<T extends number|string>(selected:T[],all:T[],label:(x:T)=>string,save:(v:T[])=>void){
  return <div className="pref-list">{[...selected,...all.filter(i=>!selected.includes(i))].map(i=>{
   const index=selected.indexOf(i)
   return <div key={i}><label><input type="checkbox" checked={index>=0} onChange={()=>save(index<0?[...selected,i]:selected.filter(x=>x!==i))}/>{label(i)}</label>
    {index>=0&&<button disabled={!index} aria-label={label(i)+' 앞으로'} onClick={()=>{const v=selected.slice();v.splice(index,1);v.splice(index-1,0,i);save(v)}}>↑</button>}</div>
  })}</div>
 }
 return <>
 <button className="cmd" onClick={()=>open(false)} aria-label="전체 도구 검색"><Icon id={9}/><span>전체 도구</span><kbd>Ctrl K</kbd></button>
 <button onClick={()=>open(true)} aria-label="대시보드 맞춤 설정" title="대시보드 맞춤 설정"><Icon id={8}/><span className="edit-label">맞춤 설정</span></button>
 <dialog className="dash-modal" ref={modal} aria-label={prefs?'맞춤 설정':'전체 도구'} onClick={e=>{if(e.target===e.currentTarget)modal.current?.close()}}>
 <div><div className="modal-title"><h2>{prefs?'대시보드 맞춤 설정':'전체 도구'}</h2><button aria-label="닫기" onClick={()=>modal.current?.close()}>×</button></div>
 <div className="modal-body">
 {!prefs?<><input type="search" aria-label="기능 검색" placeholder="예: 승인, 위키, 비용" value={q} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&matches.length){e.preventDefault();e.stopPropagation();jump(matches[0])}}}/>
 {groups.map(g=>{const items=matches.filter(i=>i>=g.from&&i<=g.to);return items.length>0&&<section className="jump-group" key={g.title} aria-label={g.title}><h3>{g.title}</h3><div className="jump-grid">
 {items.map(i=><button className="jump" key={i} onClick={()=>jump(i)}><Icon id={i<8?i:i<13?7:i===16?8:4}/><b>{destinations[i]}</b><span>{hints[i]}</span></button>)}</div></section>})}
 {!matches.length&&<p>일치하는 도구가 없습니다.</p>}</>:<>
 <p role="status">{saved?'이 브라우저에 자동 저장됩니다. 실행 권한은 변경되지 않습니다.':'저장할 수 없어 현재 화면에만 적용됩니다.'}</p>
 <div className="presets"><button onClick={()=>change({...standard,pins:[6,4,3],widgets:[0,1]})}>간편 구성</button><button onClick={()=>change({...standard,pins:[6,5,2,7,3,1,0,4],metrics:Object.keys(metrics),compact:true})}>개발자 구성</button><button onClick={()=>change(standard)}>기본값 복원</button></div>
 <h3>화면 표시</h3>
 <div className="presets"><label>강조색 <select aria-label="강조색" value={c.accent} onChange={e=>change({accent:e.target.value})}><option value="blue">블루</option><option value="green">그린</option><option value="violet">바이올렛</option></select></label>
 <label><input type="checkbox" checked={c.compact} onChange={e=>change({compact:e.target.checked})}/> 밀도 높게</label>
 <label><input type="checkbox" checked={c.sidebar} onChange={e=>change({sidebar:e.target.checked})}/> 실행 목록 표시</label></div>
 <h3>빠른 실행 · 위쪽 화살표로 순서 변경</h3>
 {options(c.pins,tools.map((_,i)=>i),i=>tools[i],pins=>change({pins}))}
 <label>도구 탭 시작 화면 <select aria-label="도구 탭 시작 화면" value={c.start} onChange={e=>change({start:+e.target.value})}>{tools.map((x,i)=><option key={x} value={i}>{x}</option>)}</select></label>
 <h3>상단 지표</h3>{options(c.metrics,Object.keys(metrics),k=>metrics[k],metrics=>change({metrics}))}
 <h3>개요 및 도움말</h3>
 <div className="presets">{widgets.map((w,i)=><label key={w}><input type="checkbox" checked={c.widgets.includes(i)} onChange={()=>change({widgets:c.widgets.includes(i)?c.widgets.filter(x=>x!==i):[...c.widgets,i]})}/>{w}</label>)}</div>
 <h3>다른 브라우저로 화면 설정 옮기기</h3>
 <div className="presets"><button onClick={()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(c)],{type:'application/json'}));a.download='studio-layout.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}}>설정 내보내기</button>
 <label>가져오기 <input type="file" accept=".json" onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;try{if(f.size>16384)throw Error();change(read(await f.text()));warn('설정을 적용했습니다.')}catch{warn('올바른 설정 파일을 선택하세요.')}}}/></label></div><p role="status">{error}</p>
 </>}</div></div></dialog></>
}
