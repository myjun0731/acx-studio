import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, Ref } from "react";
import "./ConsoleFeedback.css";

type Ev = { at: string; action: string; status: string; detail: string };
type Plan = { level: number; hash: string; remaining: number; units:number; revision:number;deadline:number; roles: Record<string, string> };
type Preview={commit?:string;previewId:string;hash:string;level:number;units:number;remaining:number;host:string;limit:number}
type State = {
  handoff?:'none'|'blocked'|'received'|'waiting';
  budget?:{total:number|null;perCall:number|null;localOnly:boolean};
  role?: string;
  lease?: {id:string,pid:number};
  enabled: boolean; stage: string; revision: number; token: string; documents: Record<string, string>;
  events: Ev[]; plan: null | Plan; paused: boolean; host: string;
};
type Action = "bind" | "approve" | "step" | "continue" | "pause" | "resume" | "checkpoint" | "verify" | "recovery" | "reconcile";
type FeedbackKind = "rejected" | "unknown" | "stale" | "busy" | "load" | "general";
type Feedback = { kind: FeedbackKind; text: string };

const LABELS: Record<Action, string> = {
  reconcile:"미확정 결과 확인",
  bind: "흐름 연결", approve: "승인", step: "한 단계 실행", continue: "사람 게이트까지 계속",
  pause: "일시정지", resume: "재개", checkpoint: "체크포인트", verify: "검증", recovery: "복구",
};
const ACTIONS = Object.keys(LABELS) as Action[];

import {approvals} from '../stages.ts';
const APPROVAL_STAGES = new Set<string>(approvals);

// 서버(control.ts) 오류 문구를 복구 안내 유형으로 분류한다. 새 동작은 없고 기존 버튼만 안내한다.
function classify(msg: string): FeedbackKind {
  if (/승인 거절/.test(msg)) return "rejected";
  if (/결과 미확인|상태 미확인|응답 확인 필요|recovery 확인/.test(msg)) return "unknown";
  if (/다른 세션에서 변경|새로고침 필요|동시 요청 충돌|실행 직전 상태 변경|원본 불일치/.test(msg)) return "stale";
  if (/작업 진행 중/.test(msg)) return "busy";
  return "general";
}

const UNKNOWN_STEPS = (slug: string) => [
  `[${LABELS.pause}]으로 새 배정을 먼저 막으세요.`,
  `[${LABELS.recovery}]로 실행기 기록을 조회하고 .sdlc/${slug}/ 의 실제 파일과 대조하세요.`,
  `남아 있는 실행 프로세스가 없음을 확인한 뒤 [${LABELS.reconcile}]으로 작업 예약을 해제하세요.`,
  "결과가 반영되지 않았다면 그다음에 같은 작업을 새 요청으로 다시 실행하세요.",
];

const GUIDE: Record<FeedbackKind, { title: string; steps: (slug: string) => string[] }> = {
  rejected: {
    title: "승인이 거절되었습니다",
    steps: () => [
      "아래 이력에서 거절 기록(상태 error)을 확인하세요.",
      "원본 문서(01-analysis.md 또는 02-design.md · 02-tasks.json)를 수정하세요.",
      `[새로고침]으로 수정본을 불러와 전체를 다시 검토하고 확인란을 다시 선택하세요.`,
      `거절된 요청은 다시 전송되지 않습니다. [${LABELS.approve}]을 누르면 새 요청으로 처리됩니다.`,
    ],
  },
  unknown: {
    title: "요청 결과를 확인할 수 없습니다 — 자동 재시도하지 않았습니다",
    steps: (slug) => ["같은 버튼을 바로 다시 누르지 마세요. 이중 실행될 수 있습니다.", ...UNKNOWN_STEPS(slug)],
  },
  stale: {
    title: "다른 세션에서 상태가 바뀌었습니다",
    steps: () => [
      "최신 상태를 다시 불러왔습니다. 위의 단계·리비전과 아래 이력을 확인하세요.",
      "승인 대상이었다면 바뀐 문서를 다시 검토하고 확인란을 다시 선택하세요(토큰이 바뀌면 해제됩니다).",
      "변경 내용이 의도와 맞을 때만 작업을 다시 실행하세요.",
    ],
  },
  busy: {
    title: "다른 작업이 진행 중입니다",
    steps: () => [
      "진행 중인 작업이 끝난 뒤 [새로고침]으로 상태를 확인하세요.",
      `멈춰야 하면 [${LABELS.pause}]을 사용하세요. 다음 배정부터 적용됩니다.`,
    ],
  },
  load: {
    title: "상태를 불러오지 못했습니다",
    steps: () => [
      "Studio 서버가 실행 중인지 확인하세요.",
      "[새로고침] 또는 브라우저 새로 고침으로 다시 시도하세요. 이 동안 실행 요청은 보내지 않았습니다.",
    ],
  },
  general: { title: "요청을 처리하지 못했습니다", steps: () => [] },
};

const S: Record<string, CSSProperties> = {
  root: { font: "13px/1.5 system-ui, sans-serif", color: "#1f2328", display: "grid", gap: 12, padding: 12, maxWidth: 960 },
  card: { border: "1px solid #d0d7de", borderRadius: 6, padding: 10, display: "grid", gap: 8 },
  row: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" },
  btn: { padding: "4px 10px", border: "1px solid #d0d7de", borderRadius: 4, background: "#f6f8fa", cursor: "pointer" },
  meta: { color: "#57606a", fontSize: 12 },
  err: { color: "#cf222e", background: "#ffebe9", padding: 8, borderRadius: 4 },
  ok: { color: "#1a7f37", background: "#dafbe1", padding: 8, borderRadius: 4 },
  pre: { margin: 0, whiteSpace: "pre-wrap", maxHeight: 240, overflow: "auto", background: "#f6f8fa", padding: 8, borderRadius: 4 },
  ev: { display: "grid", gridTemplateColumns: "20px 150px 110px 80px 1fr", gap: 6, alignItems: "start", fontSize: 12 },
  diff: { background: "#fff8c5" },
};

function isState(x: unknown): x is State {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.enabled === "boolean" && typeof o.stage === "string" && typeof o.revision === "number"
    && typeof o.token === "string" && typeof o.paused === "boolean" && Array.isArray(o.events)
    && typeof o.documents === "object" && o.documents !== null;
}

function readDraft(DRAFT_KEY:string): { ok: true; draft: unknown } | { ok: false; reason: string } {
  try {
    const draft: unknown = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    return draft === null ? { ok: false, reason: "저장된 흐름 초안이 없습니다. 먼저 흐름을 편집하세요." } : { ok: true, draft };
  } catch {
    return { ok: false, reason: "흐름 초안을 읽을 수 없습니다(JSON 오류). 흐름을 다시 편집하세요." };
  }
}

function changesOf(a: State, b: State): string[] {
  const out: string[] = [];
  if (a.stage !== b.stage) out.push(`단계 ${a.stage} → ${b.stage}`);
  if (a.revision !== b.revision) out.push(`리비전 ${a.revision} → ${b.revision}`);
  if (a.paused !== b.paused) out.push(b.paused ? "일시정지됨" : "일시정지 해제");
  if (a.token !== b.token) out.push("토큰 갱신");
  if (a.events.length !== b.events.length) out.push(`이벤트 +${b.events.length - a.events.length}`);
  return out;
}

function FeedbackPanel({ fb, slug, focusRef }: { fb: Feedback; slug: string; focusRef?: Ref<HTMLDivElement> }) {
  const g = GUIDE[fb.kind];
  const steps = g.steps(slug);
  return (
    <div ref={focusRef} tabIndex={-1} role="alert" aria-atomic="true" className={`cf-alert cf-${fb.kind}`}>
      <p className="cf-title">오류: {g.title}</p>
      <p className="cf-detail">{fb.text}</p>
      {steps.length > 0 && (
        <ol className="cf-steps" aria-label="복구 방법">
          {steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
      )}
    </div>
  );
}

export default function Console({ slug,draftKey }: { slug: string;draftKey:string }) {
  const url = `/v1/control/${encodeURIComponent(slug)}`;
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<Feedback | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [continuation,setContinuation]=useState('')
  const [approveChecked, setApproveChecked] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [preview,setPreview]=useState<{key:string;data:Preview}|null>(null)
  const [windowLimit,setLimit]=useState<{starts:number;hours:number;host:string;step:string}|null>(null)
  function scoped(d:unknown){
    if(!windowLimit)return d
    const {starts,hours,host,step}=windowLimit
    return {...(d as object),delegation:{version:1,slug,starts,until:starts+hours*3600000,
      hosts:host?[host]:['claude','codex'],steps:step?[step]:['analysis','design','implement','test','review','report']}}
  }
  async function inspectDraft(){
    if(!state||busy)return
    setPreview(null)
    setError(null)
    const draft=readDraft(draftKey)
    if(!draft.ok){fail(draft.reason);return}
    setBusy(true)
    try{
      const res=await fetch(url,{method:'POST',headers:{'X-Studio':'control','Content-Type':'application/json'},
       body:JSON.stringify({action:'preview',token:state.token,draft:scoped(draft.draft)})})
      const data=await res.json()
      if(!res.ok||typeof data.hash!=='string'){fail(data.error||'계획 조회 실패');return}
      setPreview({key:url+state.token,data})
    }catch{fail('계획을 확인하지 못했습니다. 실행 요청은 보내지 않았습니다.')}
    finally{setBusy(false)}
  }
  const errorRef = useRef<HTMLDivElement>(null);

  const fail = (text: string, kind: FeedbackKind = classify(text)) => setError({ kind, text });

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch(url, { signal });
      const body: unknown = await res.json();
      if (isState(body)) { setState(body); return; }
      const msg = (body as { error?: unknown } | null)?.error;
      setError({ kind: "load", text: typeof msg === "string" ? msg : `상태 조회 실패 (HTTP ${res.status})` });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError({ kind: "load", text: "상태를 불러오지 못했습니다." });
    }
  }, [url]);

  useEffect(() => { const c = new AbortController(); void load(c.signal); return () => c.abort(); }, [load]);
  useEffect(() => { setApproveChecked(false); }, [state?.token]);
  // 오류가 생기면 안내로 포커스를 옮겨 키보드·스크린리더 사용자가 바로 확인하게 한다.
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  const docs = state ? Object.entries(state.documents) : [];
  const emptyDocs = docs.filter(([, v]) => v.trim() === "").map(([k]) => k);
  const approvable = !!state && state.role!=='operator' && APPROVAL_STAGES.has(state.stage) && docs.length > 0 && emptyDocs.length === 0;

  const disabled = (a: Action): boolean => {
    if(a==='bind'&&(!state||!preview?.data.previewId||preview.key!==url+state.token))return true;
    if (state?.role==='reviewer' && !['approve','verify'].includes(a)) return true;
    if (state?.role==='operator' && ['approve','reconcile'].includes(a)) return true;
    if (!state || (busy && a !== 'pause')) return true;
    if (a === "approve") return !approvable || !approveChecked;
    if (a === "reconcile") return !state.lease || !state.paused;
    if (a === "pause") return state.paused;
    if (a === "resume") return !state.paused;
    if (a === "step" || a === "continue") return state.paused;
    return false;
  };

  const run = async (action: Action) => {
    if (!state || (busy && action !== 'pause')) return;
    setError(null); setNotice(null);
    let draft: unknown;
    if (action === "bind") {
      const d = readDraft(draftKey);
      if (!d.ok) { fail(d.reason, "general"); return; }
      draft = scoped(d.draft);
    }
    if (action === "approve") {
      if (!approvable) { fail("분석/설계 단계에서 모든 문서가 채워져 있어야 승인할 수 있습니다.", "general"); return; }
      if (!approveChecked) { fail("문서를 모두 검토했다는 확인란을 선택하세요.", "general"); return; }
    }
    const extra = action === "approve" ? `\n문서 ${docs.length}건(${docs.map(([k]) => k).join(", ")})을 승인합니다.` : ['step','continue'].includes(action) ? '\n기존 실행기의 파일 변경·테스트와 프로젝트 정책으로 허용된 외부 호출이 실행될 수 있습니다.' : "";
    if (!window.confirm(`[${LABELS[action]}] 실행할까요?\n단계: ${state.stage} · 리비전 ${state.revision}${extra}`)) return;
    if(action==='reconcile'&&!window.confirm('복구 조회와 실제 파일을 대조하고 남아 있는 프로세스가 없음을 확인했습니까? 작업 예약만 해제합니다.'))return;
    const before = state;
    if(action!=='pause')setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "X-Studio": "control", "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(action==='continue'&&continuation.trim()?{continuation:continuation.trim()}:{}), token: before.token, operationId: crypto.randomUUID(), confirm:action==='reconcile'?before.lease?.id:undefined, ...(draft !== undefined ? { draft,previewId:preview?.data.previewId,reviewed:true } : {}) }),
      });
      const body: unknown = await res.json();
      if (isState(body)) {
        setState(body);
        const ch = changesOf(before, body);
        setNotice(ch.length ? `${LABELS[action]} 완료 — ${ch.join(", ")}` : `${LABELS[action]}: 실제 변경 없음`);
      } else {
        const msg = (body as { error?: unknown } | null)?.error;
        const text = typeof msg === "string" ? msg : `HTTP ${res.status}`;
        fail(`${LABELS[action]} 실패: ${text} (자동 재시도 안 함)`, typeof msg === "string" ? classify(msg) : "general");
        await load();
      }
    } catch {
      fail(`${LABELS[action]} 요청 결과를 확인할 수 없습니다. 재시도하지 않고 최신 상태를 다시 불러왔습니다.`, "unknown");
      await load();
    } finally {
      if(action!=='pause')setBusy(false);
    }
  };

  const events = state?.events ?? [];
  const statuses = useMemo(() => [...new Set(events.map((e) => e.status))], [events]);
  const shown = events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => (!status || e.status === status)
      && (!query || `${e.action} ${e.detail}`.toLowerCase().includes(query.toLowerCase())));
  const toggle = (i: number) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i].slice(-2)));
  const pair = picked.length === 2 ? picked.map((i) => events[i]).filter((e): e is Ev => !!e) : [];

  if (!state) {
    return (
      <div className="control-view" style={S.root} aria-busy={!error}>
        {error ? <FeedbackPanel fb={error} slug={slug} focusRef={errorRef} /> : <div role="status">불러오는 중…</div>}
      </div>
    );
  }
  if (!state.enabled) {
    return <div className="control-view" style={S.root}><div role="alert" style={S.err}>제어 기능이 꺼져 있습니다. 서버를 <code>--control</code> 옵션으로 실행해야 합니다.</div></div>;
  }

  const sample=preview?.key===url+state.token?preview.data:null
  const handoff={none:'인계 없음',blocked:'인계 경로 확인 필요',waiting:'세션 결과 대기',received:'결과 수신 · 검증 전'}[state.handoff??'none']
  const blocked=state.lease?'기존 요청 확인 필요':state.paused?'일시정지':state.stage==='done'?'완료':
   !state.plan?'계획 연결 필요':state.plan.revision!==state.revision?'개정 변경 · 재연결 필요':
   state.plan.level===0?'L0 · 실행 금지':Date.now()>state.plan.deadline?'기한 만료':
   state.handoff==='blocked'?'경로 확인 필요':state.handoff!=='received'&&
    (!state.plan.remaining||state.plan.units<(state.host==='claude'?3:2))?'예산 또는 횟수 확인 필요':'실행 시 정책 재검증'
  const live = busy ? "처리 중… (중복 실행 차단)" : notice ?? "";

  return (
    <div className="control-view" style={S.root}>
      <div className="control-card" style={S.card} aria-busy={busy}>
        {state.lease && (state.lease.pid === 0 ? (
          <div role="status" className="cf-alert cf-unknown">
            <p className="cf-title">이전 요청의 결과가 확정되지 않았습니다 · {state.lease.id}</p>
            <ol className="cf-steps" aria-label="미확정 결과 정리 방법">
              {UNKNOWN_STEPS(slug).map((s) => <li key={s}>{s}</li>)}
            </ol>
          </div>
        ) : (
          <div role="status" className="cf-alert cf-busy">
            <p className="cf-title">실행 중이거나 결과 미확인 작업이 있습니다 · {state.lease.id}</p>
            <p className="cf-detail">완료될 때까지 기다리세요. 실행 세션이 이미 끝났다면 [{LABELS.pause}] → [{LABELS.recovery}] → [{LABELS.reconcile}] 순서로 정리합니다.</p>
          </div>
        ))}
        <div style={S.row}>
          <strong>{slug}</strong>
          <span style={S.meta}>단계 {state.stage} · 리비전 {state.revision} · {state.host}{state.paused ? " · ⏸ 일시정지" : ""}</span>
          <button style={S.btn} disabled={busy} onClick={() => void load()}>새로고침</button>
        </div>
        <section className="execution-summary" aria-label="실행 전 확인">
          <div><strong>{handoff}</strong> · {blocked}</div>
          <div>{APPROVAL_STAGES.has(state.stage)?'문서 승인 단계':'현재 단계'} · {state.host} · 남은 가상 예산 {state.plan?.units??'—'} 단위</div>
          <div>외부 호출 한도 · {state.budget?.localOnly?'로컬 전용':
            '회당 USD '+(state.budget?.perCall??'미설정')+' / 총 USD '+(state.budget?.total??'미설정')} · 반출 동의 별도 확인</div>
          {state.role!=='reviewer'&&<fieldset><legend>위임 제한 · {slug}</legend>
          <label><input type="checkbox" checked={!!windowLimit} onChange={e=>{setPreview(null);setLimit(e.target.checked?{starts:Date.now(),hours:1,host:'',step:''}:null)}}/> 이번 연결에 추가 제한 적용</label>
          {windowLimit&&<div>
           <label>유효 시간 <select value={windowLimit.hours} onChange={e=>{setPreview(null);setLimit({...windowLimit,hours:Number(e.target.value)})}}>{[1,2,4,8,24].map(n=><option key={n}>{n}</option>)}</select></label>
           <label>호스트 <select value={windowLimit.host} onChange={e=>{setPreview(null);setLimit({...windowLimit,host:e.target.value})}}><option value="">기존 역할 유지</option><option>codex</option><option>claude</option></select></label>
           <label>단계 <select value={windowLimit.step} onChange={e=>{setPreview(null);setLimit({...windowLimit,step:e.target.value})}}><option value="">기존 단계 유지</option>{['analysis','design','implement','test','review','report'].map(x=><option key={x}>{x}</option>)}</select></label>
           <p>{new Date(windowLimit.starts+windowLimit.hours*3600000).toLocaleString()} 만료 · 범위 밖 단계는 중지합니다.</p>
          </div>}</fieldset>}
          {state.role!=='reviewer'&&<button style={S.btn} onClick={inspectDraft} disabled={busy}>초안 미리보기</button>}
          {!sample&&state.role!=='reviewer'&&<small> 흐름 연결 전 초안을 미리보세요. 이전 공용 초안은 플로 편집기의 ‘공용 초안 가져오기’로 복사할 수 있습니다.</small>}
          {sample&&<output>조회 시점 초안 {sample.hash.slice(0,12)} {sample.commit&&"· 기준 "+sample.commit} · L{sample.level} · {sample.host} · 전체 {sample.remaining}회 · 현 단계 최대 {sample.limit}회 · {sample.units}단위</output>}
          {state.events.find(e=>e.status==='error')&&<details><summary>최근 오류 기록</summary>
           {state.events.find(e=>e.status==='error')?.detail}</details>}
        </section>
        {state.plan && (
          <div style={S.meta}>
            계획 L{state.plan.level} · {state.plan.hash.slice(0, 12)} · 남은 작업 {state.plan.remaining} ·{" "}
            {Object.entries(state.plan.roles).map(([r, a]) => `${r}=${a}`).join(", ")}
          </div>
        )}
          {state.plan&&state.plan.level>=3&&<label>감독 결과 인계 ID (선택) <input maxLength={36} value={continuation} onChange={e=>setContinuation(e.target.value)}/> 계속 실행 시 한 번 사용합니다. 모델 본문은 실행하지 않습니다. 기존 계획·승인·예산이 적용됩니다.</label>}
          <div style={S.row} role="group" aria-label="실행 제어">
          {ACTIONS.map((a) => (
            <button key={a} style={{ ...S.btn, opacity: disabled(a) ? 0.5 : 1 }} disabled={disabled(a)} onClick={() => void run(a)}>
              {LABELS[a]}
            </button>
          ))}
        </div>
        <div style={S.meta}>세션 인계 시 표시된 호스트에서 .sdlc/{slug}/run/handoff/ 안의 지시서를 처리하세요. 결과 파일을 작성한 뒤 한 단계 실행으로 반영합니다. 중지는 다음 배정부터 적용됩니다.</div>
        {error && <FeedbackPanel fb={error} slug={slug} focusRef={errorRef} />}
        <div role="status" aria-live="polite" aria-atomic="true"
          className={`cf-live ${busy ? "cf-live--busy" : notice ? "cf-live--ok" : ""}`}>{live}</div>
      </div>

      {APPROVAL_STAGES.has(state.stage) && (
        <div className="control-card" style={S.card}>
          <strong>승인 대상 문서 ({docs.length})</strong>
          {docs.length === 0 && <div style={S.err}>문서가 없어 승인할 수 없습니다.</div>}
          {docs.map(([name, text]) => (
            <div key={name}>
              <div style={S.meta}>{name}{text.trim() === "" ? " — 비어 있음" : ""}</div>
              <pre style={S.pre}>{text || "(빈 문서)"}</pre>
            </div>
          ))}
          {emptyDocs.length > 0 && <div style={S.err}>빈 문서: {emptyDocs.join(", ")}</div>}
          <label style={S.row}>
            <input type="checkbox" checked={approveChecked} disabled={!approvable}
              onChange={(e) => setApproveChecked(e.target.checked)} />
            위 문서를 모두 검토했으며 승인합니다 (토큰이 바뀌면 해제됩니다)
          </label>
        </div>
      )}

      <div className="control-card" style={S.card}>
        <div style={S.row}>
          <strong>이력</strong>
          <input placeholder="action/detail 검색" aria-label="이력 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="상태 필터" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체 상태</option>
            {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <span style={S.meta}>{shown.length}/{events.length} · 비교할 이벤트 2개 선택</span>
        </div>
        {shown.map(({ e, i }) => (
          <label key={i} className="control-row" style={S.ev}>
            <input type="checkbox" checked={picked.includes(i)} onChange={() => toggle(i)} />
            <span>{e.at}</span><span>{e.action}</span><span>{e.status}</span><span>{e.detail}</span>
          </label>
        ))}
        {pair.length === 2 && (
          <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
            <tbody>
              {(["at", "action", "status", "detail"] as const).map((k) => (
                <tr key={k} style={pair[0][k] !== pair[1][k] ? S.diff : undefined}>
                  <th style={{ textAlign: "left", padding: 4 }}>{k}</th>
                  <td style={{ padding: 4 }}>{pair[0][k]}</td>
                  <td style={{ padding: 4 }}>{pair[1][k]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
