import {type TabKey, TABS, STAGE_LABEL, asArray, str, countOf, formatCost, readHash, Empty, ErrorBox} from './WorkspaceCommon';
import {Sidebar,StatusDot} from './RunNavigation';
import {Overview,Attention} from './RunDetails';
import {DocumentPanel} from './Documents';
import {useSnapshot,type Run} from './workspaceData';
import { StrictMode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import Integration from './Integration'
import Assistant from './Assistant'
import Tools from './Tools';
import {lazy,Suspense} from 'react';
const Editor=lazy(()=>import('./Editor'));
import type {Health} from '../metrics.ts'
function HealthPanel(){
 const [info,setInfo]=useState<Health>()
 const [error,setError]=useState(false)
 async function refresh(){
  try{
   const res=await fetch('/v1/health',{cache:'no-store'})
   if(!res.ok)throw Error()
   setInfo(await res.json())
   setError(false)
  }catch{setError(true)}
 }
 return <details className="server-health" onToggle={e=>{if(e.currentTarget.open)void refresh()}}>
  <summary>서버 상태</summary>
  <button onClick={refresh}>다시 측정</button>
  {error?<p role="alert">상태 조회 실패</p>:info&&<p role="status">
   {info.status==='ok'?'정상':'점검 필요'} · 가동 {Math.floor(info.uptimeSeconds)}초 · 요청 {info.requests.total}건 · 서버 오류 {info.errors.total}건 ·
   응답 시간 p95 {info.latencyMs.p95??'–'} ms · 메모리 {Math.round(info.memory.rssBytes/1048576)} MiB
  </p>}
 </details>
}
import AgentPlan from './AgentPlan'
const DevTools=lazy(()=>import('./DevTools'));
import Team from './Team';
import './styles.css';
import {DashboardMenu,Icon,metrics,tools,useDashboard} from './Dashboard';
import './dashboard.css';
import './scroll.css';
import './studio-surface.css';

function NewRun(){
 const [enabled,set]=useState(false),[message,show]=useState('')
 useEffect(()=>{void fetch('/v1/capabilities').then(r=>r.json()).then(r=>set(r.enabled===true && r.role!=='reviewer')).catch(()=>set(false))},[])
 if(!enabled)return <details className="access-note"><summary className="read-mode">읽기 전용</summary><p>승인과 작업 생성을 사용하려면 신뢰하는 저장소에서 Studio를 <code>--control</code> 옵션으로 시작하세요. 데모에서는 변경할 수 없습니다.</p></details>
 return <details className="toolcard new-run"><summary>새 작업 만들기</summary>
 <form onSubmit={async e=>{
   e.preventDefault()
   const form=e.currentTarget
   if(!confirm('현재 Git 저장소에 개발 요청을 기록할까요?'))return
   try{
    const res=await fetch('/v1/runs',{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))})
    const data=await res.json()
    if(!res.ok){show(data.error);return}
    form.reset();show(data.slug+' · 작업 목록에 반영 중')
   }catch{show('작업 상태를 확인한 뒤 다시 시도하세요.')}
 }}>
 <label>작업 ID <input name="slug" required pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,62}"/></label>
 <label>개발 요청 <input name="request" required maxLength={4000}/></label>
 <button>분석 단계로 등록</button></form><div role="status">{message}</div></details>
}

const TAB_ICON: Record<TabKey, number> = { overview: 10, analysis: 9, design: 8, tasks: 7, trace: 5, tools: 4 };

/** 실제 totals(done/active/broken)를 100 기준 호(arc)로 그리는 입체 링. 라벨 텍스트는 CSS attr()로만 그려 DOM 중복을 피한다. */
function StatusRing({ totals, fallback }: { totals: Record<string, unknown>; fallback: number }) {
  const fid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const num = (k: string) => { const v = Number(totals[k]); return Number.isFinite(v) && v > 0 ? v : 0; };
  const total = Object.hasOwn(totals, 'runs') && Number.isFinite(Number(totals.runs)) ? Number(totals.runs) : fallback;
  const parts = [
    { k: 'done', v: num('done'), label: '완료' },
    { k: 'active', v: num('active'), label: '진행 중' },
    { k: 'broken', v: num('broken'), label: '판독 오류' },
  ];
  const den = Math.max(total, parts.reduce((a, p) => a + p.v, 0), 1);
  let off = 0;
  return (
    <figure className="ring" role="group" aria-label={`프로젝트 ${total}건 · ${parts.map((p) => `${p.label} ${p.v}`).join(' · ')}`}>
      <div className="ring-art">
        <svg viewBox="0 0 120 120" aria-hidden focusable="false">
          <defs>
            <filter id={`rf${fid}`} x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="-2" dy="-2" stdDeviation="2" style={{ floodColor: 'var(--hi)' }} />
              <feDropShadow dx="3" dy="3" stdDeviation="3" style={{ floodColor: 'var(--lo)' }} />
            </filter>
          </defs>
          <circle className="ring-track" cx="60" cy="60" r="44" pathLength="100" />
          <g filter={`url(#rf${fid})`} transform="rotate(-90 60 60)">
            {parts.map((p) => {
              const len = (p.v / den) * 100;
              const el = len > 0 && (
                <circle key={p.k} className={`ring-arc ring-${p.k}`} cx="60" cy="60" r="44" pathLength="100"
                  strokeDasharray={`${Math.max(len - (len > 3 ? 1.2 : 0), 0.5)} 100`} strokeDashoffset={-off} />
              );
              off += len;
              return el;
            })}
          </g>
        </svg>
        <div className="ring-core"><b>{total}</b></div>
      </div>
      <ul className="ring-legend" aria-hidden>
        {parts.map((p) => <li key={p.k} className={`ring-${p.k}`} data-label={p.label}>{p.v}</li>)}
      </ul>
    </figure>
  );
}

function App() {
  const [workspace,identify]=useState('')
  const [integration,enableIntegration]=useState(false)
  const [analysis,setAnalysis]=useState(false)
  const [assistant,enableAssistant]=useState(false)
  const [isOwner,setOwner]=useState(false)
  const [editorEnabled,enableEditor] = useState(false)
  const [devToolsEnabled,enableDevTools] = useState(false)
  useEffect(()=>{
    const ac=new AbortController()
    fetch('/v1/capabilities',{signal:ac.signal}).then(res=>res.json())
      .then(v=>{setOwner(v.role==='owner');identify(v.workspaceId||'');setAnalysis(v.analysis===true);enableAssistant(v.assistant===true);enableIntegration(v.integration===true);enableEditor(v.editor===true);enableDevTools(v.editor===true&&v.devTools===true)}).catch(()=>{})
    return ()=>ac.abort()
  },[])
  const { data, error, conn, reload } = useSnapshot();
  const initial = useMemo(readHash, []);
  const [selected, setSelected] = useState(initial.slug);
  const [tab, setTab] = useState<TabKey>(initial.tab);
  const [query, setQuery] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const mainRef=useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const settings=useDashboard()
  const {config:c,change}=settings
  const [tool,setTool]=useState(initial.tool<0?c.start:initial.tool)
  const [filter,setFilter]=useState('all')
  const [collapsed,collapse]=useState(()=>window.innerWidth<700)
  const [focusCase,focusOn]=useState<{slug:string;tc?:string}>()
  useEffect(()=>{if(focusCase&&(selected!==focusCase.slug||tab!=='trace'))focusOn(undefined)},[selected,tab])
  const jumpIssue=(slug:string,tc?:string)=>{
    setSelected(slug);setTab(tc?'trace':'overview');focusOn({slug,tc});setNavOpen(false)
    requestAnimationFrame(()=>{
      const el=document.querySelector<HTMLElement>(tc?'#tabpanel':'.missing-docs')
      el?.focus({preventScroll:true});el?.scrollIntoView({block:'center'})
    })
  }
  const [visitedTools,setVisitedTools]=useState(false)
  useEffect(()=>{if(tab==='tools')setVisitedTools(true)},[tab])
  const [labJump,jumpToLab]=useState<{tab:'ctx'|'wiki'|'exp'}>()
  const openTool=(id:number)=>{
    if(id>=8&&id<13){
      setTab(TABS[id-8].key);setNavOpen(false)
      requestAnimationFrame(()=>{tabRefs.current[id-8]?.focus({preventScroll:true});mainRef.current?.scrollTo(0,0)})
      return
    }
    if(id>=13){jumpToLab({tab:id===13?'wiki':id===14?'ctx':'exp'});id=4}
    setTab('tools');setTool(id);setNavOpen(false)
    requestAnimationFrame(()=>{document.getElementById('tool-tab-'+id)?.focus({preventScroll:true});mainRef.current?.scrollTo(0,0)})
  }
  useEffect(()=>{
    const active=tab==='tools'?[document.getElementById('tab-tools'),document.getElementById('tool-tab-'+tool)]:[document.getElementById('tab-'+tab)]
    for(const button of active){
      const bar=button?.parentElement
      if(button&&bar&&bar.scrollWidth>bar.clientWidth)bar.scrollLeft=button.offsetLeft-bar.offsetLeft-(bar.clientWidth-button.offsetWidth)/2
    }
  },[tab,tool])
  const runs = useMemo(() => {
    const list = [...(data?.runs ?? [])].filter(r=>filter==='all'||(filter==='issues'?(r.problems.length||countOf(r.failedSteps)):r.stage===filter))
    const issues=(r:Run)=>r.problems.length+countOf(r.failedSteps)
    list.sort((a,b)=>c.sort==='name'?a.slug.localeCompare(b.slug):(c.sort==='issues'?issues(b)-issues(a):0)||(b.updatedAt||'').localeCompare(a.updatedAt||''))
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((r) => [r.slug, r.request, r.stage].some((s) => (s || '').toLowerCase().includes(q)));
  }, [data, query,filter,c.sort]);

  const run = data?.runs.find((r) => r.slug === selected) ?? null;

  useEffect(() => {
    if (!data) return;
    if (!selected || !data.runs.some((r) => r.slug === selected)) {
      const first = [...data.runs].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0];
      setSelected(first?.slug ?? '');
    }
  }, [data, selected]);

  useEffect(() => {
    const h = selected ? `#/${encodeURIComponent(selected)}/${tab}${tab==='tools'?'/'+tool:''}` : '';
    if (window.location.hash !== h) window.history.replaceState(null, '', h || window.location.pathname);
  }, [selected, tab, tool]);

  useEffect(() => {
    const onHash = () => {
      const h = readHash();
      if (h.slug) setSelected(h.slug);
      setTab(h.tab);if(h.tool>=0)setTool(h.tool);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if(document.querySelector('dialog[open]')||t.tagName==='SELECT'||e.isComposing)return
      const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        if(!c.sidebar)change({sidebar:true})
        setNavOpen(true);
        requestAnimationFrame(()=>searchRef.current?.focus());
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-6]$/.test(e.key)) {
        setTab(TABS[Number(e.key) - 1].key);
      } else if (e.key === 'j' || e.key === 'k') {
        const i = runs.findIndex((r) => r.slug === selected);
        const n = e.key === 'j' ? Math.min(runs.length - 1, i + 1) : Math.max(0, i - 1);
        if (runs[n]) select(runs[n].slug);
      } else if (e.key === 'Escape') {
        setNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runs, selected,c]);

  const onTabKey = (e: ReactKeyboardEvent, i: number) => {
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = TABS.length - 1;
    if (n >= 0) {
      e.preventDefault();
      setTab(TABS[n].key);
      tabRefs.current[n]?.focus();
    }
  };

  const select = (slug: string) => {
    setSelected(slug);
    mainRef.current?.scrollTo(0,0);
    setNavOpen(false);
  };

  const globalProblems = asArray<string>(data?.problems);
  const loading = !data && !error;

  return (
    <div data-accent={c.accent} data-compact={c.compact} data-sidebar={c.sidebar} className={`app${navOpen ? ' nav-open' : ''}`}>
      <header className="topbar">
        <button type="button" className="nav-toggle" aria-label="실행 목록 열기" aria-expanded={navOpen} onClick={() => setNavOpen((v) => !v)}>
          ☰
        </button>
        <button className="fold" aria-label="실행 목록 전환" aria-expanded={c.sidebar} onClick={()=>change({sidebar:!c.sidebar})}><Icon id={10}/></button>
        <div className="brand">
          <svg aria-hidden className="logo" width="31" height="31" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="currentColor"/><path d="M7 22L15 8h2l8 14M12 19h8" stroke="white" fill="none" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
          <span>ACX Studio</span>
        </div>
        {data?.root && (
          <code className="root" title={data.root}>
            {data.root}
          </code>
        )}
        <div className="topbar-right">
          <DashboardMenu settings={settings} openTool={openTool}/>
          {data && data.freshness !== 'live' && <span className="muted small" title="데이터 신선도">오래된 정보</span>}

          <StatusDot conn={data?.freshness === "stale" ? "connecting" : conn} />
          <button type="button" className="btn" onClick={reload} title="새로고침">
            ↻
          </button>
        </div>
      </header>

      {!error && data?.freshness === "stale" && <ErrorBox message="마지막으로 확인한 상태입니다. 자동 재연결 중이니 승인 전에 최신 상태를 확인하세요." onRetry={reload} />}
      {error && <ErrorBox message={`실행 목록을 불러오지 못했습니다: ${error}`} onRetry={reload} />}
      {globalProblems.length > 0 && (
        <div className="banner" role="status">
          <strong>⚠ 전역 문제 {globalProblems.length}</strong>
          <ul>
            {globalProblems.slice(0, 5).map((p, i) => (
              <li key={i}>{p === 'unknown stage' ? '상태 파일에 알 수 없는 단계가 있습니다.' : str(p)}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="layout">
        <Sidebar controls={<>
          <Team/>
          <div className="side-title">빠른 실행</div>
          <nav className="pins" aria-label="빠른 실행">{c.pins.map(i=><button key={i} aria-label={'바로 열기 '+tools[i]} aria-current={tab==='tools'&&tool===i?'page':undefined} onClick={()=>openTool(i)}><Icon id={i}/>{tools[i]}</button>)}
          <button onClick={()=>{setNavOpen(false);document.querySelector<HTMLButtonElement>('.cmd')?.click()}}><Icon id={9}/>모든 도구 보기</button></nav>
          <div className="side-title">실행 목록 · {runs.length}</div>
          <div className="side-filters"><select aria-label="단계 필터" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">전체 단계</option><option value="issues">문제 있음</option>{Object.entries(STAGE_LABEL).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <select aria-label="정렬 순서" value={c.sort} onChange={e=>change({sort:e.target.value})}><option value="recent">최신순</option><option value="name">이름순</option><option value="issues">문제순</option></select></div>
          </>} runs={runs} selected={selected} query={query} setQuery={setQuery} onSelect={select} searchRef={searchRef} loading={loading} />
        <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden />
        <main ref={mainRef} tabIndex={0} aria-label="프로젝트 작업 영역" className="main">
          <div className="dash-title"><div><span className="eyebrow">WORKSPACE</span><h2>프로젝트 현황 {c.metrics.length>0&&<button className="metric-toggle" aria-label="현황 지표 전환" aria-expanded={!collapsed} onClick={()=>collapse(!collapsed)}>{collapsed?'펼치기 ＋':'접기 −'}</button>}</h2></div><NewRun/></div>
          {isOwner && <HealthPanel/>}
          {assistant&&isOwner&&<Assistant agents={analysis} control={()=>openTool(6)} workspace={workspace} key={workspace+run?.slug} run={run} runs={data?.runs??[]} jump={jumpIssue} live={conn==='live'}/>}
          <Attention runs={data?.runs??[]} jump={jumpIssue}/>
          {c.metrics.length>0 && data?.totals != null && typeof data.totals === 'object' && Object.keys(data.totals as object).length > 0 && (
            <div hidden={collapsed} className="totals">
              <StatusRing totals={data.totals as Record<string,unknown>} fallback={data.runs.length}/>
              <div className="total-list">
              {c.metrics.filter(k=>Object.hasOwn(data.totals as object,k)).map(k=>{const v=(data.totals as Record<string,unknown>)[k];return (
                <div key={k} className="total" data-metric={k} data-alert={Number(v)>0}>
                  <span className="stat-label">{metrics[k]}</span>
                  <span className="stat-value">{k.endsWith('USD') ? formatCost(v) : typeof v === 'object' ? countOf(v) : str(v)}</span>
                </div>
              )})}
              </div>
            </div>
          )}

          {editorEnabled && <Suspense fallback={<p>편집기 준비 중…</p>}><Editor/></Suspense>}
          {devToolsEnabled&&integration&&isOwner&&<Integration/>}
          {(devToolsEnabled||analysis) && <AgentPlan key={assistant?run?.slug:undefined} assistant={assistant} slug={run?.slug}/>}
          {devToolsEnabled && <Suspense fallback={<p>개발 도구 준비 중…</p>}><DevTools/></Suspense>}
          {run && (
            <div className="run-header">
              <h1>{run.slug}</h1>
              <span className={`stage-pill s-${(run.stage || '').toLowerCase()}`}>
                {STAGE_LABEL[(run.stage || '').toLowerCase()] ?? run.stage}
              </span>
              <span className="muted small">rev {str(run.revision)}</span>
              <button className="primary" onClick={()=>openTool(6)} aria-label="실행 제어 열기"><Icon id={6}/>실행 제어</button>
            </div>
          )}

          <div className="tabs" role="tablist" aria-label="문서">
            {TABS.map((t, i) => (
              <button
                key={t.key}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${t.key}`}
                aria-selected={tab === t.key}
                aria-controls="tabpanel"
                tabIndex={tab === t.key ? 0 : -1}
                className={`tab${tab === t.key ? ' active' : ''}`}
                onClick={() => {if(t.key==='tools'&&tab!=='tools')setTool(c.start);setTab(t.key)}}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                <Icon id={TAB_ICON[t.key]}/>{t.label}
                <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>

          <section id="tabpanel" tabIndex={-1} role="tabpanel" aria-labelledby={`tab-${tab}`} className="panel">
            {(visitedTools || tab==='tools') && <div hidden={tab!=='tools'}>
              <Tools workspace={assistant?workspace:""} slug={run?.slug ?? ''} initialTool={tool} labJump={labJump} onToolChange={setTool}/>
            </div>}
            {tab==='tools' ? null : loading ? (
              <div className="loading" aria-busy>
                <span className="spinner" aria-hidden /> 불러오는 중…
              </div>
            ) : !run ? (
              <Empty icon="🗂" title={data && data.runs.length === 0 ? '아직 실행이 없습니다' : '실행을 선택하세요'}>
                왼쪽 목록에서 실행을 고르거나 <kbd>/</kbd> 로 검색하세요.
              </Empty>
            ) : tab === 'overview' ? (
              <Overview run={run} widgets={c.widgets} />
            ) : (
              <DocumentPanel tc={focusCase?.tc} key={`${run.slug}-${tab}-${run.updatedAt}-${focusCase?.tc}`} run={run} kind={tab} />
            )}
          </section>

          <footer hidden={!c.widgets.includes(4)} className="hint muted small">
            <kbd>/</kbd> 검색 · <kbd>j</kbd>/<kbd>k</kbd> 실행 이동 · <kbd>1</kbd>–<kbd>6</kbd> 탭 · <kbd>←</kbd>/<kbd>→</kbd> 탭 이동 · <kbd>Esc</kbd> 닫기
          </footer>
        </main>
      </div>
    </div>
  );
}

const el = document.getElementById('root');
if (el) {
  createRoot(el).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
