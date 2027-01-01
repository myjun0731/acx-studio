import Profiler from './Profiler'
import Checks from './Checks'
import Console from './Console'
import Evidence from './Evidence'
import {useState,useEffect,useMemo,useRef} from 'react'
import type {KeyboardEvent as ReactKeyboardEvent} from 'react'
import Lab from './Lab'
import Flow from './flow/Flow'
import './apple.css'

type Host='claude'|'codex'
type Skill={name:string,description:string,hosts:Host[]}
type Inventory={skills:Skill[],mcp:string[],status:string}
type Event={at:string,step:string,status:string,type:string,host:string,gate:string}
type Feedback={skill:string,uses:number,successes:number}
type Scope='all'|'fav'|'picked'

// 탭 순서·이름은 기존과 동일하게 유지한다 (.toolnav button 계약).
import {tools as TOOLS} from './Dashboard'
const SCOPES:[Scope,string][]=[['all','전체'],['fav','즐겨찾기'],['picked','인계 선택']]
const FAV_KEY='acx.tools.fav.v1',HOST_KEY='acx.tools.host.v1',PAGE=30

const clampTool=(n?:number)=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<TOOLS.length?n:0
const load=<T,>(key:string,fallback:T,ok:(v:unknown)=>boolean):T=>{
 try{const v=JSON.parse(localStorage.getItem(key)||'null');return ok(v)?v as T:fallback}catch{return fallback}
}
const save=(key:string,value:unknown)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{/* 저장 불가 환경은 메모리 상태만 사용 */}}

export default function Tools({slug,initialTool,onToolChange,labJump}:{slug:string,labJump?:{tab:"ctx"|"wiki"|"exp"},initialTool?:number,onToolChange?:(n:number)=>void}){
 const [workspace,setWorkspace]=useState('')
 useEffect(()=>{fetch('/v1/workspace').then(r=>r.json()).then(d=>setWorkspace(d.workspaceId||'')).catch(()=>{})},[])
 const draftKey='acx.flow.draft.v2.'+JSON.stringify([workspace,slug])
 const [tab,setTab]=useState(()=>clampTool(initialTool)),[q,query]=useState('')
 const [host,pick]=useState<Host>(()=>load<Host>(HOST_KEY,'codex',v=>v==='codex'||v==='claude'))
 const [info,store]=useState<Inventory>(),[events,record]=useState<Event[]>([]),[usage,stats]=useState(''),[error,fail]=useState('')
 const [chosen,choose]=useState<string[]>([])
 const [favs,setFavs]=useState<string[]>(()=>load<string[]>(FAV_KEY,[],v=>Array.isArray(v)&&v.every(x=>typeof x==='string')))
 const [scope,setScope]=useState<Scope>('all'),[limit,setLimit]=useState(PAGE)
 const navRef=useRef<HTMLElement>(null)

 // 외부 점프: 부모가 initialTool을 바꾸면 해당 도구로 이동한다.
 useEffect(()=>{if(initialTool!==undefined)setTab(clampTool(initialTool))},[initialTool])
 const go=(n:number)=>{setTab(n);onToolChange?.(n)}
 const onNavKey=(e:ReactKeyboardEvent)=>{
  const keys:Record<string,number>={ArrowRight:tab+1,ArrowDown:tab+1,ArrowLeft:tab-1,ArrowUp:tab-1,Home:0,End:TOOLS.length-1}
  if(!(e.key in keys))return
  e.preventDefault()
  const n=(keys[e.key]+TOOLS.length)%TOOLS.length
  go(n);navRef.current?.querySelectorAll('button')[n]?.focus()
 }

 useEffect(()=>choose([]),[slug,host])
 useEffect(()=>save(HOST_KEY,host),[host])
 useEffect(()=>save(FAV_KEY,favs),[favs])
 useEffect(()=>setLimit(PAGE),[q,scope,host,info])
 const team=(()=>{try{return JSON.parse(localStorage.getItem(draftKey)||'{}').roles??{}}catch{return {}}})()
 useEffect(()=>{
  const ac=new AbortController()
  const get=(url:string)=>fetch(url,{signal:ac.signal}).then(r=>{if(!r.ok)throw Error('조회 실패');return r.json()})
  fail('');record([]);stats('')
  get('/v1/workspace').then(store).catch(e=>{if(!ac.signal.aborted)fail(e.message)})
  if(slug)get('/v1/runs/'+slug+'/inspect').then(x=>{record(x.history);stats(JSON.stringify(x.usage,null,2))}).catch(e=>{if(!ac.signal.aborted)fail(e.message)})
  return ()=>ac.abort()
 },[slug,tab])

 const terms=useMemo(()=>q.toLowerCase().split(/\s+/).filter(Boolean),[q])
 const reports:Feedback[]=useMemo(()=>{try{return usage?JSON.parse(usage)?.skills?.skills??[]:[]}catch{return []}},[usage])
 const hostSkills=useMemo(()=>(info?.skills??[]).filter(s=>s.hosts.includes(host)),[info,host])
 const items=useMemo(()=>hostSkills.map(s=>{
  const name=s.name.toLowerCase(),desc=(s.description||'').toLowerCase()
  const score=terms.reduce((n,t)=>n+(name.includes(t)?3:desc.includes(t)?1:0),0)
  const report=reports.find(r=>r.skill===s.name)
  const rate=report&&report.uses>=10?report.successes/report.uses:null
  return {...s,score,report,rate,fav:favs.includes(s.name)}
 }).filter(s=>(!terms.length||s.score)&&(scope==='all'||(scope==='fav'?s.fav:chosen.includes(s.name))))
  // 점수 → 즐겨찾기 → 성공률 → 이름순 (즐겨찾기는 동점 안에서만 앞선다)
  .sort((a,b)=>b.score-a.score||Number(b.fav)-Number(a.fav)||(b.rate??-1)-(a.rate??-1)||a.name.localeCompare(b.name)),
 [hostSkills,terms,reports,favs,scope,chosen])
 const shown=items.slice(0,limit)
 const toggleFav=(n:string)=>setFavs(p=>p.includes(n)?p.filter(x=>x!==n):[...p,n])
 const togglePick=(n:string)=>choose(p=>p.includes(n)?p.filter(x=>x!==n):[...p,n])
 const count=(s:Scope)=>s==='all'?hostSkills.length:s==='fav'?hostSkills.filter(x=>favs.includes(x.name)).length:chosen.length

 return <div className="acx-tools" data-tool={tab}>
 <nav className="toolnav" role="tablist" aria-label="도구" ref={navRef} onKeyDown={onNavKey}>{TOOLS.map((t,i)=><button type="button" role="tab" id={'tool-tab-'+i} aria-selected={tab===i} tabIndex={tab===i?0:-1} className={tab===i?'active':''} key={t} onClick={()=>go(i)}>{t}</button>)}</nav>
 {tab>=6&&<div role="tabpanel" aria-labelledby={'tool-tab-'+tab}>{!slug?<p className="tools-empty">작업을 선택하세요.</p>:tab===6?<Console key={draftKey} slug={slug} draftKey={draftKey}/>:<Evidence key={slug} slug={slug}/>}</div>}
 {error&&<p className="tools-error" role="alert">{error}</p>}
 <div hidden={tab!==0} className="toolcard" role="tabpanel" aria-labelledby="tool-tab-0" aria-busy={!info&&!error}>
  <header className="skill-head"><h2>저장소 스킬 · {items.length}{items.length!==hostSkills.length&&<span className="muted"> / {hostSkills.length}</span>}</h2>
   <select aria-label="호스트" value={host} onChange={e=>pick(e.target.value as Host)}><option value="codex">Codex</option><option value="claude">Claude Code</option></select></header>
  <div className="skill-search"><input type="search" aria-label="스킬 검색" placeholder="키워드 예: spring test" value={q} onChange={e=>query(e.target.value)}/>
   {q&&<button type="button" className="ghost" onClick={()=>query('')}>지우기</button>}</div>
  <div className="skill-scope" role="group" aria-label="목록 필터">{SCOPES.map(([k,label])=><button type="button" key={k} aria-pressed={scope===k} onClick={()=>setScope(k)}>{label}<span>{count(k)}</span></button>)}</div>
  <p className="handoff">인계 순서 · <strong>{chosen.join(' → ')||'선택 없음'}</strong> <button type="button" onClick={()=>go(4)}>자료 검토</button></p>
  <details className="ranking"><summary>추천 기준</summary><p className="muted">호스트 지원 기준 · 이름 일치 3점, 설명 일치 1점 · 동점은 즐겨찾기, 현재 작업에서 10회 이상 보고된 성공률순 · 실제 설치 여부 별도 확인</p></details>
  <p className="sr-only" role="status" aria-live="polite">{items.length}개 스킬 표시</p>
  {!info&&!error&&<p className="tools-empty">스킬 목록을 불러오는 중…</p>}
  {info&&!items.length&&<p className="tools-empty">{scope==='fav'?'즐겨찾기한 스킬이 없습니다. 별 버튼으로 추가하세요.':scope==='picked'?'인계 목록이 비어 있습니다.':'조건에 맞는 스킬이 없습니다.'}</p>}
  <ul className="skill-list">{shown.map(s=><li className="skill-row" key={s.name}>
   <button type="button" className={'star'+(s.fav?' on':'')} aria-pressed={s.fav} aria-label={s.name+' 즐겨찾기'} title="즐겨찾기" onClick={()=>toggleFav(s.name)}>{s.fav?'★':'☆'}</button>
   <details><summary><span className="skill-name">{s.name}</span>
    <span className="skill-meta">{q&&<span className="pill">{s.score}점</span>}{s.report&&<span className="pill">{s.report.successes}/{s.report.uses}{s.rate===null&&' (표본 부족)'}</span>}{chosen.includes(s.name)&&<span className="pill on">✓ 선택됨</span>}</span>
    <span className="skill-desc">{s.description}</span></summary>
    <p className="skill-full">{s.description}</p>
    <button type="button" onClick={()=>togglePick(s.name)}>{chosen.includes(s.name)?'제외':'인계 목록에 추가'}</button></details></li>)}</ul>
  {items.length>shown.length&&<button type="button" className="more" onClick={()=>setLimit(l=>l+PAGE)}>더 보기 · {shown.length}/{items.length}</button>}
 </div>
 {tab===1&&<div className="toolcard" role="tabpanel" aria-labelledby="tool-tab-1"><h2>프로젝트 .mcp.json</h2><p>설정 상태 · {info?.status}</p>{info?.mcp.map(n=><p key={n}>{n} · 연결 미검사</p>)}<Checks/><p>터미널에서도 확인할 수 있습니다. 등록과 인증, 도구 응답은 서로 다릅니다.</p><pre>codex mcp list --json{'\n'}claude mcp list</pre></div>}
 {tab===2&&<div className="toolcard" role="tabpanel" aria-labelledby="tool-tab-2"><h2>워크플로 역할 배정</h2><p>현재 브라우저에 저장된 워크플로 초안입니다. 실행 권한은 부여하지 않습니다.</p>
 {Object.keys(team).map(role=><p key={role}>{role} · {String(team[role])}</p>)}
 {team.developer&&team.developer===team.reviewer&&<p className="warn">동일 호스트 배정 · 독립 검토 확인 필요</p>}
 <button type="button" onClick={()=>go(5)}>워크플로에서 배정 수정</button></div>}
 {tab===3&&<div className="toolcard" role="tabpanel" aria-labelledby="tool-tab-3"><h2>작업 이력 · {slug||'선택 필요'}</h2>{events.map((e,i)=><details key={i}><summary>{[e.at,e.type,e.step,e.status].filter(Boolean).join(' · ')}</summary><pre>{JSON.stringify(e,null,2)}</pre></details>)}{slug&&<Profiler key={slug} slug={slug}/>}</div>}
 <div hidden={tab!==4} role="tabpanel" aria-labelledby="tool-tab-4"><Lab key={slug} jump={labJump} slug={slug} host={host} skills={chosen}/></div>
 <div hidden={tab!==5} role="tabpanel" aria-labelledby="tool-tab-5">{workspace?<Flow key={draftKey} draftKey={draftKey}/>:<p>프로젝트 확인 중</p>}</div></div>
}
