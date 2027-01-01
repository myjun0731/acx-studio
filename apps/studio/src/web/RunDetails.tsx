import {parseTrace,resultClass} from './Documents';
import {useEffect, useRef, useState} from 'react';
import {useArtifact, type Run} from './workspaceData';
import {STAGES, STAGE_LABEL, asArray, str, countOf, formatTime, formatCost, stageIndex, ErrorBox} from './WorkspaceCommon';

function Timeline({ stage }: { stage: string | null }) {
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
export function Attention({runs,jump}:{runs:Run[];jump:(slug:string,tc?:string)=>void}){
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

export function Overview({ run, widgets }: { run: Run; widgets:number[] }) {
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
