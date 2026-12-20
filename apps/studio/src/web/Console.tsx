import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";

type Ev = { at: string; action: string; status: string; detail: string };
type Plan = { level: number; hash: string; remaining: number; roles: Record<string, string> };
type State = {
  lease?: {id:string,pid:number};
  enabled: boolean; stage: string; revision: number; token: string; documents: Record<string, string>;
  events: Ev[]; plan: null | Plan; paused: boolean; host: string;
};
type Action = "bind" | "approve" | "step" | "continue" | "pause" | "resume" | "checkpoint" | "verify" | "recovery" | "reconcile";

const LABELS: Record<Action, string> = {
  reconcile:"미확정 결과 확인",
  bind: "흐름 연결", approve: "승인", step: "한 단계 실행", continue: "사람 게이트까지 계속",
  pause: "일시정지", resume: "재개", checkpoint: "체크포인트", verify: "검증", recovery: "복구",
};
const ACTIONS = Object.keys(LABELS) as Action[];
const DRAFT_KEY = "acx.flow.draft.v1";
const APPROVAL_STAGES = new Set(["analysis", "design"]);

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

function readDraft(): { ok: true; draft: unknown } | { ok: false; reason: string } {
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

export default function Console({ slug }: { slug: string }) {
  const url = `/v1/control/${encodeURIComponent(slug)}`;
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [approveChecked, setApproveChecked] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPicked] = useState<number[]>([]);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch(url, { signal });
      const body: unknown = await res.json();
      if (isState(body)) { setState(body); return; }
      const msg = (body as { error?: unknown } | null)?.error;
      setError(typeof msg === "string" ? msg : `상태 조회 실패 (HTTP ${res.status})`);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError("상태를 불러오지 못했습니다.");
    }
  }, [url]);

  useEffect(() => { const c = new AbortController(); void load(c.signal); return () => c.abort(); }, [load]);
  useEffect(() => { setApproveChecked(false); }, [state?.token]);

  const docs = state ? Object.entries(state.documents) : [];
  const emptyDocs = docs.filter(([, v]) => v.trim() === "").map(([k]) => k);
  const approvable = !!state && APPROVAL_STAGES.has(state.stage) && docs.length > 0 && emptyDocs.length === 0;

  const disabled = (a: Action): boolean => {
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
      const d = readDraft();
      if (!d.ok) { setError(d.reason); return; }
      draft = d.draft;
    }
    if (action === "approve") {
      if (!approvable) { setError("분석/설계 단계에서 모든 문서가 채워져 있어야 승인할 수 있습니다."); return; }
      if (!approveChecked) { setError("문서를 모두 검토했다는 확인란을 선택하세요."); return; }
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
        body: JSON.stringify({ action, token: before.token, operationId: crypto.randomUUID(), confirm:action==='reconcile'?before.lease?.id:undefined, ...(draft !== undefined ? { draft } : {}) }),
      });
      const body: unknown = await res.json();
      if (isState(body)) {
        setState(body);
        const ch = changesOf(before, body);
        setNotice(ch.length ? `${LABELS[action]} 완료 — ${ch.join(", ")}` : `${LABELS[action]}: 실제 변경 없음`);
      } else {
        const msg = (body as { error?: unknown } | null)?.error;
        setError(`${LABELS[action]} 실패: ${typeof msg === "string" ? msg : `HTTP ${res.status}`} (자동 재시도 안 함)`);
        await load();
      }
    } catch {
      setError(`${LABELS[action]} 요청 결과를 확인할 수 없습니다. 재시도하지 않고 최신 상태를 다시 불러왔습니다.`);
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

  if (!state) return <div className="control-view" style={S.root}>{error ? <div style={S.err}>{error}</div> : "불러오는 중…"}</div>;
  if (!state.enabled) {
    return <div className="control-view" style={S.root}><div style={S.err}>제어 기능이 꺼져 있습니다. 서버를 <code>--control</code> 옵션으로 실행해야 합니다.</div></div>;
  }

  return (
    <div className="control-view" style={S.root}>
      <div className="control-card" style={S.card}>
        {state.lease&&<div style={S.err}>실행 중 또는 결과 미확인 · {state.lease.id} · 중지 후 복구 조회로 확인하세요.</div>}
        <div style={S.row}>
          <strong>{slug}</strong>
          <span style={S.meta}>단계 {state.stage} · 리비전 {state.revision} · {state.host}{state.paused ? " · ⏸ 일시정지" : ""}</span>
          <button style={S.btn} disabled={busy} onClick={() => void load()}>새로고침</button>
        </div>
        {state.plan && (
          <div style={S.meta}>
            계획 L{state.plan.level} · {state.plan.hash.slice(0, 12)} · 남은 작업 {state.plan.remaining} ·{" "}
            {Object.entries(state.plan.roles).map(([r, a]) => `${r}=${a}`).join(", ")}
          </div>
        )}
        <div style={S.row}>
          {ACTIONS.map((a) => (
            <button key={a} style={{ ...S.btn, opacity: disabled(a) ? 0.5 : 1 }} disabled={disabled(a)} onClick={() => void run(a)}>
              {LABELS[a]}
            </button>
          ))}
        </div>
        <div style={S.meta}>세션 인계 시 표시된 호스트에서 .sdlc/{slug}/run/handoff/ 안의 지시서를 처리하세요. 결과 파일을 작성한 뒤 한 단계 실행으로 반영합니다. 중지는 다음 배정부터 적용됩니다.</div>
        {busy && <div style={S.meta}>처리 중… (중복 실행 차단)</div>}
        {error && <div style={S.err}>{error}</div>}
        {notice && <div style={S.ok}>{notice}</div>}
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
          <input placeholder="action/detail 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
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
