import { StrictMode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import Tools from './Tools';
import './styles.css';
import {DashboardMenu,Icon,metrics,tools,useDashboard} from './Dashboard';
import './dashboard.css';
import './scroll.css';
import './studio-surface.css';

type Run = {
  documents?: Record<string,string|null>;
  slug: string;
  stage: string;
  request: string;
  updatedAt: string | null;
  revision: string | number;
  problems: string[];
  failedSteps: unknown;
  ledger: unknown;
  cost: unknown;
};

type Snapshot = {
  root: string;
  runs: Run[];
  totals: unknown;
  problems: string[];
  freshness: string;
};

type DocKind = 'analysis' | 'design' | 'tasks' | 'trace';
type TabKey = 'overview' | DocKind | 'tools';
type Conn = 'connecting' | 'live' | 'offline';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: '개요' },
  { key: 'analysis', label: '분석' },
  { key: 'design', label: '설계' },
  { key: 'tasks', label: '작업' },
  { key: 'trace', label: '추적성' },
  { key: 'tools', label: '도구' },
];

const STAGES = ['analysis', 'design', 'implement', 'test', 'review', 'report', 'done'];
const STAGE_LABEL: Record<string, string> = {
  intake: '접수',
  analysis: '분석',
  design: '설계',
  tasks: '작업',
  implement: '구현',
  test: '테스트', review: '검토', report: '보고',
  done: '완료',
};

/* ---------- helpers ---------- */

function isSnapshot(v: unknown): v is Snapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as Snapshot).runs);
}

function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function str(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function countOf(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return 0;
}

function formatTime(iso: string | null): string {
  if (!iso) return '기록 없음';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return d.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' });
}

function relTime(iso: string | null): string {
  if (!iso) return '기록 없음';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

function formatCost(v: unknown): string {
  if (typeof v === 'number') return `$${v.toFixed(v < 1 ? 4 : 2)}`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const n = o.knownUSD ?? o.usd ?? o.total ?? o.amount;
    if (typeof n === 'number') return `$${n.toFixed(n < 1 ? 4 : 2)}` + (o.unknownCost ? ' + 미상 '+str(o.unknownCost)+'건' : '');
  }
  return v == null || v === '' ? '—' : str(v);
}

function stageIndex(stage: string): number {
  return STAGES.indexOf((stage || '').toLowerCase());
}

function readHash(): { slug: string; tab: TabKey; tool:number } {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/');
  let slug = '';
  try { slug=decodeURIComponent(parts[0]||'') } catch { /* keep selection on invalid URLs */ }
  const tab = (TABS.find((t) => t.key === parts[1])?.key ?? 'overview') as TabKey;
  return { slug, tab, tool:tools.findIndex((_,i)=>String(i)===parts[2]) };
}

/* ---------- data hooks ---------- */

function useSnapshot() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string>('');
  const [conn, setConn] = useState<Conn>('connecting');

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/v1/runs', { signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: unknown = await res.json();
      if (!isSnapshot(json)) throw new Error('응답 형식이 올바르지 않습니다');
      setData(json);
      setError('');
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setError((e as Error).message || '불러오기 실패');
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/v1/events');
      es.onopen = () => setConn('live');
      es.onerror = () => setConn(es && es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
      es.addEventListener('snapshot', (ev) => {
        try {
          const json: unknown = JSON.parse((ev as MessageEvent<string>).data);
          if (isSnapshot(json)) {
            setData(json);
            setError('');
            setConn('live');
          }
        } catch {
          /* ignore malformed event */
        }
      });
    } else {
      setConn('offline');
    }
    return () => {
      ac.abort();
      es?.close();
    };
  }, [load]);

  return { data, error, conn, reload: () => load() };
}

type ArtifactState = { status: 'idle' | 'loading' | 'ok' | 'error'; text: string; error: string };

function useArtifact(slug: string, kind: DocKind | null, revision: string) {
  const cache = useRef(new Map<string, ArtifactState>());
  const [state, setState] = useState<ArtifactState>({ status: 'idle', text: '', error: '' });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!slug || !kind) {
      setState({ status: 'idle', text: '', error: '' });
      return;
    }
    const key = `${slug}|${kind}|${revision}`;
    const hit = cache.current.get(key);
    if (hit && nonce === 0) {
      setState(hit);
      return;
    }
    const ac = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: '' }));
    fetch(`/v1/runs/${encodeURIComponent(slug)}/artifacts/${kind}`, {
      signal: ac.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          /* non-json */
        }
        const b = (body ?? {}) as { text?: unknown; error?: unknown };
        let next: ArtifactState;
        if (typeof b.error === 'string' && b.error) next = { status: 'error', text: '', error: b.error };
        else if (!res.ok) next = { status: 'error', text: '', error: `HTTP ${res.status}` };
        else next = { status: 'ok', text: typeof b.text === 'string' ? b.text : '', error: '' };
        if (next.status === 'ok') cache.current.set(key, next);
        setState(next);
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setState({ status: 'error', text: '', error: e.message || '불러오기 실패' });
      });
    return () => ac.abort();
  }, [slug, kind, revision, nonce]);

  return { ...state, retry: () => setNonce((n) => n + 1) };
}

/* ---------- small components ---------- */

function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <div className="empty-icon" aria-hidden>
        {icon}
      </div>
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-box" role="alert">
      <strong>오류</strong>
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          다시 시도
        </button>
      )}
    </div>
  );
}

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

function StatusDot({ conn }: { conn: Conn }) {
  const label = conn === 'live' ? '실시간' : conn === 'connecting' ? '연결 중' : '오프라인';
  return (
    <span className={`conn conn-${conn}`} title={`이벤트 스트림: ${label}`}>
      <span className="dot" aria-hidden />
      {label}
    </span>
  );
}

/* ---------- sidebar ---------- */

function Sidebar(props: {
  controls: ReactNode;
  runs: Run[];
  selected: string;
  query: string;
  setQuery: (q: string) => void;
  onSelect: (slug: string) => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
  loading: boolean;
}) {
  const { runs, selected, query, setQuery, onSelect, searchRef, loading } = props;
  const listRef = useRef<HTMLUListElement>(null);

  const onListKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    const idx = runs.findIndex((r) => r.slug === selected);
    let next = -1;
    if (e.key === 'ArrowDown') next = Math.min(runs.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = runs.length - 1;
    if (next >= 0 && runs[next]) {
      e.preventDefault();
      onSelect(runs[next].slug);
      requestAnimationFrame(() => {
        listRef.current?.querySelector<HTMLElement>(`[data-slug="${CSS.escape(runs[next].slug)}"]`)?.focus();
      });
    }
  };

  return (
    <aside className="sidebar" aria-label="실행 목록">
      {props.controls}
      <div className="search">
        <input
          ref={searchRef}
          type="search"
          placeholder="실행 검색  ( / )"
          aria-label="실행 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
            if (e.key === 'ArrowDown' && runs[0]) {
              e.preventDefault();
              onSelect(runs[0].slug);
              listRef.current?.querySelector<HTMLElement>('[data-slug]')?.focus();
            }
          }}
        />
      </div>
      {loading ? (
        <ul className="run-list" aria-busy>
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="skeleton" />
          ))}
        </ul>
      ) : runs.length === 0 ? (
        <Empty icon="∅" title={query ? '검색 결과가 없습니다' : '실행이 없습니다'}>
          {query ? '다른 검색어를 입력해 보세요.' : '새 실행이 생성되면 여기에 표시됩니다.'}
        </Empty>
      ) : (
        <ul className="run-list" role="listbox" aria-label="실행" ref={listRef} onKeyDown={onListKey}>
          {runs.map((r) => {
            const active = r.slug === selected;
            const probs = asArray(r.problems).length;
            const failed = countOf(r.failedSteps);
            return (
              <li key={r.slug}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-slug={r.slug}
                  tabIndex={active || (r===runs[0]&&!runs.some(x=>x.slug===selected)) ? 0 : -1}
                  className={`run-item${active ? ' active' : ''}`}
                  onClick={() => onSelect(r.slug)}
                >
                  <span className="run-top">
                    <span className="run-slug">
                      <Highlight text={r.slug} q={query} />
                    </span>
                    <span className={`stage-pill s-${(r.stage || '').toLowerCase()}`}>
                      {STAGE_LABEL[(r.stage || '').toLowerCase()] ?? r.stage ?? '—'}
                    </span>
                  </span>
                  <span hidden={r.request===r.slug} className="run-req">
                    <Highlight text={r.request || '(요청 없음)'} q={query} />
                  </span>
                  <span className="run-meta">
                    <span>{relTime(r.updatedAt)}</span>
                    {probs > 0 && <span className="badge warn">문제 {probs}</span>}
                    {failed > 0 && <span className="badge bad">실패 {failed}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

/* ---------- overview ---------- */

function Timeline({ stage }: { stage: string }) {
  if (!stage) return <p className="bad">단계를 확인할 수 없습니다.</p>;
  const cur = stageIndex(stage);
  const list = cur < 0 && stage ? [...STAGES, stage] : STAGES;
  const curIdx = cur < 0 ? list.length - 1 : cur;
  return (
    <ol className="timeline" aria-label="단계 진행">
      {list.map((s, i) => {
        const state = i < curIdx ? 'done' : i === curIdx ? 'current' : 'todo';
        return (
          <li key={s} className={`tl-step ${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="tl-dot" aria-hidden>
              {state === 'done' ? '✓' : i + 1}
            </span>
            <span className="tl-label">{STAGE_LABEL[s] ?? s}</span>
          </li>
        );
      })}
    </ol>
  );
}

function KeyValue({ value }: { value: unknown }) {
  if (value == null || value === '') return <span className="muted">—</span>;
  if (typeof value !== 'object') return <span>{str(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="muted">없음</span>;
    return (
      <ul className="kv-list">
        {value.slice(0, 50).map((v, i) => (
          <li key={i}>{typeof v === 'object' ? <KeyValue value={v} /> : str(v)}</li>
        ))}
        {value.length > 50 && <li className="muted">… 외 {value.length - 50}개</li>}
      </ul>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <span className="muted">없음</span>;
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <div key={k} className="kv-row">
          <dt>{k}</dt>
          <dd>{typeof v === 'object' && v !== null ? <KeyValue value={v} /> : str(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function failedCases(text:string){
  const parsed=parseTrace(text)
  if('error' in parsed)throw Error(parsed.error)
  return [...new Set(parsed.reqs.flatMap(r=>r.acceptance.flatMap(a=>
    a.tests.filter(t=>resultClass(t.result)==='fail').map(t=>t.id))))]
}

type TraceSummary={slug:string; ids:string[]; unreadable?:boolean}
function Attention({runs,jump}:{runs:Run[];jump:(slug:string,tc?:string)=>void}){
  // Keep only IDs. Re-read changed artifacts, at most two requests at once.
  const [retry,reload]=useState(0)
  const cache=useRef(new Map<string,TraceSummary>())
  const targets=runs.filter(r=>r.documents?.trace).map(r=>[r.slug,r.documents!.trace,r.revision])
  const key=JSON.stringify(targets)
  const [report,reportSet]=useState<{key:string;rows:TraceSummary[]}>({key:'',rows:[]})
  useEffect(()=>{
    const ac=new AbortController()
    const queue=JSON.parse(key) as [string,string,number|string][]
    const next=new Map<string,TraceSummary>()
    async function worker(){
      while(queue.length&&!ac.signal.aborted){
        const item=queue.shift()!
        const [slug]=item,k=JSON.stringify(item)
        const hit=cache.current.get(k)
        if(hit&&!hit.unreadable){next.set(k,hit);continue}
        try{
          const response=await fetch('/v1/runs/'+encodeURIComponent(slug)+'/artifacts/trace',{signal:ac.signal})
          if(!response.ok)throw Error()
          const art=await response.json()
          if(typeof art.text!=='string'||art.error)throw Error()
          next.set(k,{slug,ids:failedCases(art.text)})
        }catch{if(!ac.signal.aborted)next.set(k,{slug,ids:[],unreadable:true})}
      }
    }
    void Promise.all([worker(),worker()]).then(()=>{
      if(ac.signal.aborted)return
      cache.current=next
      reportSet({key,rows:[...next.values()].sort((a,b)=>a.slug.localeCompare(b.slug))})
    })
    return ()=>ac.abort()
  },[key,retry])
  const pending=report.key!==key
  const rows=pending?[]:report.rows
  const fails=rows.flatMap(r=>r.ids.map(tc=>({tc,slug:r.slug})))
  const errors=rows.filter(r=>r.unreadable)
  const missing=runs.filter(r=>r.stage==='design').flatMap(r=>
    [!r.documents?.design?'02-design.md':'',!r.documents?.tasks?'02-tasks.json':''].filter(Boolean).map(file=>({slug:r.slug,file})))
  if(!runs.length||(!pending&&!fails.length&&!errors.length&&!missing.length))return null
  return <section className="attention" aria-label="확인이 필요한 항목">
    <div className="attention-fail" data-count={pending?undefined:fails.length}><h3 className="bad">실패 테스트 <b>{pending?'…':fails.length+'건'}</b></h3>
      {pending?<span>추적성 확인 중…</span>:fails.length===0&&<span>{rows.length===errors.length?'확인 가능한 테스트 기록 없음':'판독한 기록에서 실패 없음'}</span>}
      {fails.map(({slug,tc})=><button key={slug+':'+tc} onClick={()=>jump(slug,tc)}><span>{slug}</span><strong>{tc}</strong><span aria-hidden>→</span></button>)}
      {errors.length>0&&<button onClick={()=>reload(n=>n+1)}>추적성 판독 불가 · {errors.length}건 다시 확인</button>}
    </div>
    <div className="attention-missing" data-count={missing.length}><h3 className="warn">누락 문서 <b>{missing.length}개</b></h3>
      {!missing.length&&<span>설계 단계에서 누락된 문서 없음</span>}
      {missing.map(({slug,file})=><button key={slug+file} onClick={()=>jump(slug)}><span>{slug}</span><strong>{file}</strong><span aria-hidden>→</span></button>)}
    </div>
  </section>
}

function TraceFailures({run}:{run:Run}){
  const art=useArtifact(run.slug,'trace',str(run.revision)+':'+str(run.documents?.trace))
  if(art.status==='error')return <ErrorBox message={art.error} onRetry={art.retry}/>
  if(art.status!=='ok')return null
  try{
    const failures=failedCases(art.text)
    if(!failures.length)return null
    return <p className="bad">실패한 테스트 · <a href={`#/${encodeURIComponent(run.slug)}/trace`}>{failures.join(', ')}</a></p>
  }catch{return <ErrorBox message="추적성 문서를 읽을 수 없습니다."/>}
}

function Overview({ run, widgets }: { run: Run; widgets:number[] }) {
  const problems = asArray<string>(run.problems);
  const failed = run.failedSteps;
  return (
    <div className="overview">
      <section hidden={!widgets.includes(0)} className="card">
        <h3>요청</h3>
        <p className="request">{run.request || <span className="muted">(요청 없음)</span>}</p>
      </section>
      <section className="card">
        <h3>단계</h3>
        <Timeline stage={run.stage} />
        {run.documents?.trace && <TraceFailures key={run.slug} run={run} />}
        {run.stage==='design' && (!run.documents?.design||!run.documents?.tasks) && <p tabIndex={-1} className="warn missing-docs">누락 문서 · {!run.documents?.design && '02-design.md '}{!run.documents?.tasks && '02-tasks.json'}</p>}
        {run.stage && run.stage!=='done' && <p>현재 단계 · {STAGE_LABEL[run.stage] || run.stage} <span className="muted">승인 및 인계 상태는 acx next로 확인</span></p>}
      </section>
      <div hidden={!widgets.includes(1)} className="stats">
        <div className="stat">
          <span className="stat-label">리비전</span>
          <span className="stat-value">{str(run.revision) || '—'}</span>
        </div>
        <div className="stat">
          <span className="stat-label">비용</span>
          <span className="stat-value">{formatCost(run.cost)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">누적 실패 단계</span>
          <span className={`stat-value${countOf(failed) ? ' bad' : ''}`}>{countOf(failed)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">갱신</span>
          <span className="stat-value small" title={run.updatedAt ?? undefined}>
            {formatTime(run.updatedAt)}
          </span>
        </div>
      </div>
      <section className="card">
        <h3>문제 {problems.length > 0 && <span className="badge warn">{problems.length}</span>}</h3>
        {problems.length === 0 ? (
          <p className="ok-line">✓ 상태 파일 판독 오류가 없습니다</p>
        ) : (
          <ul className="problems">
            {problems.map((p, i) => (
              <li key={i}>{p === 'unknown stage' ? '상태 파일에 알 수 없는 단계가 있습니다.' : str(p)}</li>
            ))}
          </ul>
        )}
      </section>
      {countOf(failed) > 0 && (
        <section className="card">
          <h3>실패 단계</h3>
          <KeyValue value={failed} />
        </section>
      )}
      <section hidden={!widgets.includes(2)} className="card">
        <h3>원장(Ledger)</h3>
        <KeyValue value={run.ledger} />
      </section>
      {widgets.includes(3) && run.cost !== null && typeof run.cost === 'object' && (
        <section className="card">
          <h3>비용 상세</h3>
          <KeyValue value={run.cost} />
        </section>
      )}
    </div>
  );
}

/* ---------- documents ---------- */

function DocView({ text }: { text: string }) {
  const [q, setQ] = useState('');
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  const hits = q ? lines.filter((l) => l.toLowerCase().includes(q.toLowerCase())).length : 0;
  if (!text.trim()) return <Empty icon="📄" title="문서가 비어 있습니다" />;
  return (
    <div className="doc">
      <div className="doc-toolbar">
        <input
          type="search"
          placeholder="문서 내 검색"
          aria-label="문서 내 검색"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
        />
        {q && <span className="muted">{hits}줄 일치</span>}
        <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(text)}>
          복사
        </button>
      </div>
      <div className="doc-body">
        {lines.map((line, i) => {
          const m = /^(#{1,6})\s+(.*)$/.exec(line);
          const match = q && line.toLowerCase().includes(q.toLowerCase());
          const cls = `doc-line${m ? ` h${m[1].length}` : ''}${match ? ' hit' : ''}${q && !match ? ' dim' : ''}`;
          return (
            <div key={i} className={cls}>
              <span className="ln" aria-hidden>
                {i + 1}
              </span>
              <span className="lt">
                <Highlight text={m ? m[2] : line || ' '} q={q} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type TestNode = { id: string; title: string; result: string };
type AcNode = { id: string; title: string; tests: TestNode[] };
type ReqNode = { id: string; title: string; acceptance: AcNode[] };

function pickId(o: Record<string, unknown>, fallback: string): string {
  return str(o.id ?? o.key ?? o.code ?? o.name ?? fallback);
}
function pickTitle(o: Record<string, unknown>): string {
  return str(o.title ?? o.text ?? o.description ?? o.summary ?? o.name ?? '');
}

function normalizeResult(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? 'pass' : 'fail';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return normalizeResult(o.status ?? o.result ?? o.outcome ?? o.passed);
  }
  return String(v).toLowerCase();
}

function parseTrace(text: string): { reqs: ReqNode[] } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: '추적성 데이터가 JSON 형식이 아닙니다' };
  }
  const root = (raw ?? {}) as Record<string, unknown>;
  const resultMap = new Map<string, unknown>();
  const results = root.results;
  if (Array.isArray(results)) {
    for (const r of results) {
      if (r && typeof r === 'object') {
        const o = r as Record<string, unknown>;
        const id = str(o.test ?? o.testId ?? o.id ?? o.name);
        if (id) resultMap.set(id, o);
      }
    }
  } else if (results && typeof results === 'object') {
    for (const [k, v] of Object.entries(results)) resultMap.set(k, v);
  }
  const reqs = asArray<Record<string, unknown>>(root.requirements).map((r, ri) => {
    const rObj = (r && typeof r === 'object' ? r : { id: str(r) }) as Record<string, unknown>;
    return {
      id: pickId(rObj, `REQ-${ri + 1}`),
      title: pickTitle(rObj),
      acceptance: asArray<unknown>(rObj.acceptance).map((a, ai) => {
        const aObj = (a && typeof a === 'object' ? a : { id: str(a) }) as Record<string, unknown>;
        return {
          id: pickId(aObj, `AC-${ai + 1}`),
          title: [pickTitle(aObj),str(aObj.status),asArray(aObj.tasks).join(', ')].filter(Boolean).join(' · '),
          tests: asArray<unknown>(aObj.tests).map((t, ti) => {
            const tObj = (t && typeof t === 'object' ? t : { id: str(t) }) as Record<string, unknown>;
            const id = pickId(tObj, `TC-${ti + 1}`);
            const own = tObj.result ?? tObj.status ?? tObj.outcome;
            const evidence = asArray<Record<string,unknown>>(aObj.results).filter(item=>item?.tc===id)
            const latest = evidence.some(e=>e.head==='fail')?'fail':evidence.length&&evidence.every(e=>e.head==='pass')?'pass':undefined
            const title = [pickTitle(tObj) === id ? '' : pickTitle(tObj), ...evidence.map(e=>[str(e.file),str(e.test),str(e.base)+' → '+str(e.head)].filter(Boolean).join(' · '))].filter(Boolean).join(' / ')
            return { id, title, result: normalizeResult(latest ?? own ?? resultMap.get(id)) };
          }),
        };
      }),
    };
  });
  return { reqs };
}

function resultClass(r: string): string {
  if (['pass', 'passed', 'ok', 'success', 'green'].includes(r)) return 'pass';
  if (['fail', 'failed', 'error', 'red', 'broken'].includes(r)) return 'fail';
  if (['skip', 'skipped', 'pending', 'todo'].includes(r)) return 'skip';
  return 'none';
}
const RESULT_LABEL: Record<string, string> = { pass: '통과', fail: '실패', skip: '건너뜀', none: '결과 없음' };

function TraceTree({ text, tc }: { text: string; tc?:string }) {
  const parsed = useMemo(() => parseTrace(text), [text]);
  const [q, setQ] = useState(tc||'');
  const [filter, setFilter] = useState<'all' | 'pass' | 'fail' | 'none'>(tc?'fail':'all');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  if ('error' in parsed) return <ErrorBox message={parsed.error} />;
  const { reqs } = parsed;
  if (reqs.length === 0) return <Empty icon="🧭" title="요구사항이 없습니다">trace.requirements 가 비어 있습니다.</Empty>;

  const allTests = reqs.flatMap((r) => r.acceptance.flatMap((a) => a.tests));
  const sum = { pass: 0, fail: 0, skip: 0, none: 0 } as Record<string, number>;
  allTests.forEach((t) => (sum[resultClass(t.result)] += 1));
  const acTotal = reqs.reduce((n, r) => n + r.acceptance.length, 0);
  const acUncovered = reqs.reduce((n, r) => n + r.acceptance.filter((a) => a.tests.length === 0).length, 0);

  const ql = q.trim().toLowerCase();
  const m = (s: string) => !ql || s.toLowerCase().includes(ql);
  const testOk = (t: TestNode) => filter === 'all' || resultClass(t.result) === filter || (filter === 'none' && resultClass(t.result) === 'skip');

  const view = reqs
    .map((r) => {
      const reqHit = m(r.id) || m(r.title);
      const acs = r.acceptance
        .map((a) => {
          const acHit = reqHit || m(a.id) || m(a.title);
          const tests = a.tests.filter((t) => testOk(t) && (acHit || m(t.id) || m(t.title)));
          const keep = filter === 'all' ? acHit || tests.length > 0 : tests.length > 0;
          return keep ? { ...a, tests } : null;
        })
        .filter((a): a is AcNode => a !== null);
      return reqHit && filter === 'all' ? { ...r, acceptance: acs } : acs.length ? { ...r, acceptance: acs } : null;
    })
    .filter((r): r is ReqNode => r !== null);

  const toggle = (k: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const forceOpen = !!ql || filter !== 'all';

  return (
    <div className="trace">
      <div className="trace-summary">
        <span>요구사항 <b>{reqs.length}</b></span>
        <span>인수조건 <b>{acTotal}</b>{acUncovered > 0 && <em className="warn-text"> (미커버 {acUncovered})</em>}</span>
        <span>테스트 <b>{allTests.length}</b></span>
        <span className="r pass">통과 {sum.pass}</span>
        <span className="r fail">실패 {sum.fail}</span>
        <span className="r none">미실행 {sum.none + sum.skip}</span>
        {allTests.length > 0 && (
          <span className="bar" aria-label={`통과율 ${Math.round((sum.pass / allTests.length) * 100)}%`}>
            <span className="bar-pass" style={{ width: `${(sum.pass / allTests.length) * 100}%` }} />
            <span className="bar-fail" style={{ width: `${(sum.fail / allTests.length) * 100}%` }} />
          </span>
        )}
      </div>
      <div className="doc-toolbar">
        <input
          type="search"
          placeholder="REQ / AC / TC 검색"
          aria-label="추적성 검색"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
        />
        <div className="seg" role="group" aria-label="결과 필터">
          {(['all', 'pass', 'fail', 'none'] as const).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? '전체' : RESULT_LABEL[f]}
            </button>
          ))}
        </div>
        <button type="button" className="btn" onClick={() => setCollapsed(new Set())}>
          모두 펼치기
        </button>
        <button type="button" className="btn" onClick={() => setCollapsed(new Set(reqs.map((r) => `r:${r.id}`)))}>
          모두 접기
        </button>
      </div>
      {view.length === 0 ? (
        <Empty icon="🔍" title="일치하는 항목이 없습니다" />
      ) : (
        <ul className="tree" role="tree" aria-label="요구사항 추적 트리">
          {view.map((r) => {
            const rk = `r:${r.id}`;
            const rOpen = forceOpen || !collapsed.has(rk);
            return (
              <li key={rk} role="treeitem" aria-expanded={rOpen} className="node req">
                <button type="button" className="node-head" onClick={() => toggle(rk)}>
                  <span className="caret" aria-hidden>{rOpen ? '▾' : '▸'}</span>
                  <span className="tag tag-req">REQ</span>
                  <span className="node-id"><Highlight text={r.id} q={ql} /></span>
                  <span className="node-title"><Highlight text={r.title} q={ql} /></span>
                  <span className="muted small">AC {r.acceptance.length}</span>
                </button>
                {rOpen && (
                  <ul role="group">
                    {r.acceptance.map((a) => {
                      const ak = `a:${r.id}:${a.id}`;
                      const aOpen = forceOpen || !collapsed.has(ak);
                      return (
                        <li key={ak} role="treeitem" aria-expanded={aOpen} className="node ac">
                          <button type="button" className="node-head" onClick={() => toggle(ak)}>
                            <span className="caret" aria-hidden>{aOpen ? '▾' : '▸'}</span>
                            <span className="tag tag-ac">AC</span>
                            <span className="node-id"><Highlight text={a.id} q={ql} /></span>
                            <span className="node-title"><Highlight text={a.title} q={ql} /></span>
                            {a.tests.length === 0 && <span className="badge warn">테스트 없음</span>}
                          </button>
                          {aOpen && a.tests.length > 0 && (
                            <ul role="group">
                              {a.tests.map((t) => {
                                const rc = resultClass(t.result);
                                return (
                                  <li key={t.id} role="treeitem" className="node tc">
                                    <div className="node-head static">
                                      <span className="tag tag-tc">TC</span>
                                      <span className="node-id"><Highlight text={t.id} q={ql} /></span>
                                      <span className="node-title"><Highlight text={t.title} q={ql} /></span>
                                      <span className={`result r-${rc}`} title={t.result || undefined}>{RESULT_LABEL[rc]}</span>
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function DocumentPanel({ run, kind, tc }: { run: Run; kind: DocKind;tc?:string }) {
  const unavailable = run.documents?.[kind] === null;
  const art = useArtifact(run.slug, unavailable ? null : kind, str(run.revision)+':'+str(run.documents?.[kind]));
  if (unavailable) {
    const filename = {analysis:'01-analysis.md', design:'02-design.md', tasks:'02-tasks.json', trace:'trace.json'}[kind];
    const base = '#/' + encodeURIComponent(run.slug);
    return <section className="doc-empty">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h5"/></svg>
      <div><strong>{filename} 문서를 열 수 없습니다</strong>
      <p>실행 폴더에 파일이 있는지, 안전하게 읽을 수 있는 일반 파일인지 확인해 주세요.</p>
      <a href={base+'/overview'}>실행 개요 보기</a>
      {kind!=='trace' && run.documents?.trace && <a href={base+'/trace'}>추적성 보기</a>}</div>
    </section>;
  }
  if (art.status === 'loading' || art.status === 'idle')
    return (
      <div className="loading" aria-busy>
        <span className="spinner" aria-hidden /> 문서를 불러오는 중…
      </div>
    );
  if (art.status === 'error') return <ErrorBox message={art.error} onRetry={art.retry} />;
  return kind === 'trace' ? <TraceTree text={art.text} tc={tc} /> : <DocView text={art.text} />;
}

/* ---------- app ---------- */

function NewRun(){
 const [enabled,set]=useState(false),[message,show]=useState('')
 useEffect(()=>{void fetch('/v1/capabilities').then(r=>r.json()).then(r=>set(r.enabled===true)).catch(()=>set(false))},[])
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

          <StatusDot conn={conn} />
          <button type="button" className="btn" onClick={reload} title="새로고침">
            ↻
          </button>
        </div>
      </header>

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
              <Tools slug={run?.slug ?? ''} initialTool={tool} labJump={labJump} onToolChange={setTool}/>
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
