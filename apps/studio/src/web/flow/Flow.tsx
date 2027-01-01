import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import './flow.css';

/* ────────────────────────────────────────────────────────────
 * 워크플로 편집기 — 로컬 초안 · 검증 · 시뮬레이션 전용
 * 실제 명령 실행, 네트워크 요청, 외부 데이터 전송을 절대 하지 않는다.
 * ──────────────────────────────────────────────────────────── */

import {executable as STAGES, approvals as GATED} from '../../stages.ts';
type StageKind = (typeof STAGES)[number];
type GatedStage = 'analysis' | 'design';

type InsertKind = 'diagnostic' | 'checkpoint';
type NodeKind = StageKind | 'approval' | InsertKind;
const NODE_KINDS: readonly NodeKind[] = [...STAGES, 'approval', 'diagnostic', 'checkpoint'];

const MODELS = ['claude', 'codex'] as const;
type Model = (typeof MODELS)[number];
const ROLES = ['analyst', 'architect', 'developer', 'tester', 'reviewer', 'reporter'] as const;
type Role = (typeof ROLES)[number];
type Autonomy = 0 | 1 | 2 | 3 | 4;
const AUTONOMY_LEVELS: readonly Autonomy[] = [0, 1, 2, 3, 4];

type Scenario = 'best' | 'worst';
type Decision = 'pending' | 'approve' | 'reject';

const MAX_RETRIES = 3;
const MAX_NODE_CALLS = 20;
const MAX_GLOBAL_CALLS = 200;
const MAX_BUDGET = 10000;
const MAX_LABEL = 40;
const COST_PER_CALL: Readonly<Record<Model, number>> = { claude: 3, codex: 2 };
import {stageLimit} from '../../limits';
const DRAFT_KEY = 'acx.flow.draft.v1';
const VERSIONS_KEY = 'acx.flow.versions.v1';

const KIND_LABEL: Readonly<Record<NodeKind, string>> = {
  analysis: '분석',
  design: '설계',
  implement: '구현',
  test: '테스트',
  review: '리뷰',
  report: '보고',
  approval: '승인',
  diagnostic: '진단',
  checkpoint: '리뷰 체크포인트',
};
const ROLE_LABEL: Readonly<Record<Role, string>> = {
  analyst: '분석가',
  architect: '설계자',
  developer: '개발자',
  tester: '테스터',
  reviewer: '리뷰어',
  reporter: '보고자',
};
const MODEL_LABEL: Readonly<Record<Model, string>> = { claude: 'Claude', codex: 'Codex' };
const KIND_ROLE: Readonly<Record<NodeKind, Role | null>> = {
  analysis: 'analyst',
  design: 'architect',
  implement: 'developer',
  test: 'tester',
  review: 'reviewer',
  report: 'reporter',
  approval: null,
  diagnostic: 'tester',
  checkpoint: 'reviewer',
};
const AUTONOMY_INFO: Readonly<Record<Autonomy, { name: string; desc: string }>> = {
  0: { name: '수동', desc: '모든 단계를 사람이 직접 시작합니다.' },
  1: { name: '보조', desc: '에이전트는 제안만 하고 사람이 확인 후 진행합니다.' },
  2: { name: '부분 자율', desc: '단계는 자동 진행, 승인 노드에서 반드시 정지합니다.' },
  3: { name: '조건부 자율', desc: '재시도까지 자동, 승인 노드에서 반드시 정지합니다.' },
  4: { name: '고자율', desc: '최대 자동화. 승인·정책 게이트는 여전히 강제됩니다.' },
};

interface FlowNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly label: string;
  readonly retries: number;
  readonly maxCalls: number;
  readonly role: Role | null;
  readonly guards: GatedStage | null;
  readonly requestsExternalSend: boolean;
}

interface Draft {
  readonly name: string;
  readonly nodes: readonly FlowNode[];
  readonly roles: Readonly<Record<Role, Model>>;
  readonly autonomy: Autonomy;
  readonly globalMaxCalls: number;
  readonly budgetUnits: number;
}

interface Version {
  readonly version: number;
  readonly note: string;
  readonly publishedAt: string;
  readonly hash: string;
  readonly snapshot: Draft;
}

interface Issue {
  readonly level: 'error' | 'warn';
  readonly message: string;
  readonly nodeId: string | null;
}

interface SimEvent {
  readonly tone: 'ok' | 'info' | 'warn' | 'block';
  readonly text: string;
  readonly nodeId: string | null;
}

interface SimResult {
  readonly hash: string;
  readonly outcome: 'completed' | 'halted' | 'blocked';
  readonly reason: string;
  readonly calls: number;
  readonly cost: number;
  readonly events: readonly SimEvent[];
}

/* ── 유틸 ─────────────────────────────────────────────────── */

let idSeq = 0;
function newId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq.toString(36)}`;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function cloneDraft(d: Draft): Draft {
  return JSON.parse(JSON.stringify(d)) as Draft;
}

function hashDraft(d: Draft): string {
  const text = JSON.stringify(d);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function isInsertable(kind: NodeKind): kind is InsertKind {
  return kind === 'diagnostic' || kind === 'checkpoint';
}

function makeNode(kind: NodeKind, guards: GatedStage | null = null): FlowNode {
  const approval = kind === 'approval';
  return {
    id: newId(kind),
    kind,
    label: approval && guards ? `${KIND_LABEL[guards]} 승인` : KIND_LABEL[kind],
    retries: approval ? 0 : kind === 'implement' || kind === 'test' ? 2 : 1,
    maxCalls: approval ? 0 : kind === 'implement' ? 6 : 4,
    role: KIND_ROLE[kind],
    guards,
    requestsExternalSend: false,
  };
}

function makeInitialDraft(): Draft {
  const nodes: FlowNode[] = [];
  for (const stage of STAGES) {
    nodes.push(makeNode(stage));
    if (stage === 'analysis' || stage === 'design') nodes.push(makeNode('approval', stage));
  }
  return {
    name: '새 워크플로',
    nodes,
    roles: {
      analyst: 'claude',
      architect: 'claude',
      developer: 'codex',
      tester: 'codex',
      reviewer: 'claude',
      reporter: 'claude',
    },
    autonomy: 2,
    globalMaxCalls: 40,
    budgetUnits: 120,
  };
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ko-KR');
}

/* ── 로컬 저장 (브라우저 localStorage 전용, 외부 전송 없음) ── */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isNode(v: unknown): v is FlowNode {
  if (!isRecord(v)) return false;
  return (
    typeof v.id === 'string' &&
    typeof v.kind === 'string' &&
    (NODE_KINDS as readonly string[]).includes(v.kind) &&
    typeof v.label === 'string' &&
    typeof v.retries === 'number' &&
    typeof v.maxCalls === 'number' &&
    (v.role === null || (typeof v.role === 'string' && (ROLES as readonly string[]).includes(v.role))) &&
    (v.guards === null || v.guards === 'analysis' || v.guards === 'design') &&
    typeof v.requestsExternalSend === 'boolean'
  );
}

function isDraft(v: unknown): v is Draft {
  if (!isRecord(v) || !isRecord(v.roles)) return false;
  const roles = v.roles;
  return (
    typeof v.name === 'string' &&
    Array.isArray(v.nodes) &&
    v.nodes.every(isNode) &&
    ROLES.every((r) => typeof roles[r] === 'string' && (MODELS as readonly string[]).includes(roles[r] as string)) &&
    typeof v.autonomy === 'number' &&
    (AUTONOMY_LEVELS as readonly number[]).includes(v.autonomy) &&
    typeof v.globalMaxCalls === 'number' &&
    typeof v.budgetUnits === 'number'
  );
}

function isVersion(v: unknown): v is Version {
  return (
    isRecord(v) &&
    typeof v.version === 'number' &&
    typeof v.note === 'string' &&
    typeof v.publishedAt === 'string' &&
    typeof v.hash === 'string' &&
    isDraft(v.snapshot)
  );
}

function readStorage(key: string): unknown {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 저장 실패는 무시 — 메모리 초안은 유지된다 */
  }
}

function loadDraft(key:string): Draft {
  const stored = readStorage(key);
  return isDraft(stored) ? stored : makeInitialDraft();
}

function loadVersions(): readonly Version[] {
  const stored = readStorage(VERSIONS_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.filter(isVersion).map((v) => deepFreeze(v));
}

/* ── 리듀서 ───────────────────────────────────────────────── */

type NodePatch = Partial<Pick<FlowNode, 'label' | 'retries' | 'maxCalls' | 'requestsExternalSend'>>;

type Action =
  | { type: 'name'; value: string }
  | { type: 'moveTo'; id: string; index: number }
  | { type: 'insert'; node: FlowNode; afterId: string }
  | { type: 'remove'; id: string }
  | { type: 'patch'; id: string; patch: NodePatch }
  | { type: 'role'; role: Role; model: Model }
  | { type: 'autonomy'; value: Autonomy }
  | { type: 'globalMax'; value: number }
  | { type: 'budget'; value: number }
  | { type: 'load'; draft: Draft };

function reducer(s: Draft, a: Action): Draft {
  switch (a.type) {
    case 'name':
      return { ...s, name: a.value.slice(0, 80) };
    case 'moveTo': {
      const from = s.nodes.findIndex((n) => n.id === a.id);
      const node = s.nodes[from];
      if (from < 0 || !node) return s;
      const rest = s.nodes.filter((n) => n.id !== a.id);
      const to = clampInt(a.index, 0, rest.length);
      return { ...s, nodes: [...rest.slice(0, to), node, ...rest.slice(to)] };
    }
    case 'insert': {
      if (!isInsertable(a.node.kind)) return s;
      const idx = s.nodes.findIndex((n) => n.id === a.afterId);
      const at = idx < 0 ? s.nodes.length : idx + 1;
      return { ...s, nodes: [...s.nodes.slice(0, at), a.node, ...s.nodes.slice(at)] };
    }
    case 'remove':
      return { ...s, nodes: s.nodes.filter((n) => n.id !== a.id || !isInsertable(n.kind)) };
    case 'patch':
      return {
        ...s,
        nodes: s.nodes.map((n) => {
          if (n.id !== a.id) return n;
          const p = a.patch;
          const approval = n.kind === 'approval';
          return {
            ...n,
            label: p.label !== undefined ? p.label.slice(0, 60) : n.label,
            retries: approval ? 0 : p.retries !== undefined ? clampInt(p.retries, 0, MAX_RETRIES) : n.retries,
            maxCalls: approval ? 0 : p.maxCalls !== undefined ? clampInt(p.maxCalls, 1, MAX_NODE_CALLS) : n.maxCalls,
            requestsExternalSend:
              isInsertable(n.kind) && p.requestsExternalSend !== undefined ? p.requestsExternalSend : n.requestsExternalSend,
          };
        }),
      };
    case 'role':
      return { ...s, roles: { ...s.roles, [a.role]: a.model } };
    case 'autonomy':
      return { ...s, autonomy: a.value };
    case 'globalMax':
      return { ...s, globalMaxCalls: clampInt(a.value, 1, MAX_GLOBAL_CALLS) };
    case 'budget':
      return { ...s, budgetUnits: clampInt(a.value, 1, MAX_BUDGET) };
    case 'load':
      return a.draft;
    default:
      return s;
  }
}

/* ── 검증 ─────────────────────────────────────────────────── */

function nodeCost(d: Draft, n: FlowNode): { calls: number; cost: number } {
  if (n.kind === 'approval') return { calls: 0, cost: 0 };
  const calls = stageLimit(n.retries,n.maxCalls);
  const model = n.role ? d.roles[n.role] : 'claude';
  return { calls, cost: calls * COST_PER_CALL[model] };
}

function worstCase(d: Draft): { calls: number; cost: number } {
  return d.nodes.reduce(
    (acc, n) => {
      const c = nodeCost(d, n);
      return { calls: acc.calls + c.calls, cost: acc.cost + c.cost };
    },
    { calls: 0, cost: 0 },
  );
}

function validate(d: Draft): Issue[] {
  const out: Issue[] = [];
  const err = (message: string, nodeId: string | null = null): void => {
    out.push({ level: 'error', message, nodeId });
  };
  const warn = (message: string, nodeId: string | null = null): void => {
    out.push({ level: 'warn', message, nodeId });
  };

  if (!d.name.trim()) err('워크플로 이름이 비어 있습니다.');

  let prevStage: StageKind | null = null;
  let prevPos = -1;
  for (const stage of STAGES) {
    const positions = d.nodes.flatMap((n, i) => (n.kind === stage ? [i] : []));
    const pos = positions[0];
    if (pos === undefined) {
      err(`필수 단계 '${KIND_LABEL[stage]}'이(가) 없습니다.`);
      continue;
    }
    if (positions.length > 1) err(`필수 단계 '${KIND_LABEL[stage]}'이(가) ${positions.length}개 있습니다. 1개만 허용됩니다.`);
    if (prevStage && pos < prevPos) {
      err(`'${KIND_LABEL[stage]}'은(는) '${KIND_LABEL[prevStage]}' 뒤에 와야 합니다.`, d.nodes[pos]?.id ?? null);
    }
    prevStage = stage;
    prevPos = pos;
  }

  for (const g of GATED) {
    const gates = d.nodes.filter((n) => n.kind === 'approval' && n.guards === g);
    if (gates.length !== 1) err(`'${KIND_LABEL[g]} 승인' 노드는 정확히 1개여야 합니다.`);
    const pos = d.nodes.findIndex((n) => n.kind === g);
    if (pos >= 0) {
      const next = d.nodes[pos + 1];
      if (!next || next.kind !== 'approval' || next.guards !== g) {
        err(`'${KIND_LABEL[g]}' 바로 다음에 '${KIND_LABEL[g]} 승인' 노드가 있어야 합니다 (승인 우회 금지).`, d.nodes[pos]?.id ?? null);
      }
    }
  }

  for (const n of d.nodes) {
    const label = n.label.trim();
    if (!label) err('노드 이름이 비어 있습니다.', n.id);
    else if (label.length > MAX_LABEL) err(`'${label.slice(0, 12)}…' 이름이 ${MAX_LABEL}자를 넘습니다.`, n.id);
    if (n.kind === 'approval') {
      if (!n.guards) err('대상 단계가 없는 승인 노드입니다.', n.id);
      continue;
    }
    if (n.retries < 0 || n.retries > MAX_RETRIES) err(`'${label}' 재시도는 0~${MAX_RETRIES}회만 허용됩니다.`, n.id);
    if (n.maxCalls < 1 || n.maxCalls > MAX_NODE_CALLS) err(`'${label}' 최대 호출은 1~${MAX_NODE_CALLS}회입니다.`, n.id);
    if (1 + n.retries > n.maxCalls) err(`'${label}' 재시도 포함 호출(${1 + n.retries})이 노드 최대 호출(${n.maxCalls})을 넘습니다.`, n.id);
    if (n.requestsExternalSend) err(`'${label}'이(가) 외부 전송을 요청합니다. 정책상 외부 전송은 금지됩니다.`, n.id);
  }

  const wc = worstCase(d);
  if (wc.calls > d.globalMaxCalls) err(`최악 시나리오 호출 ${wc.calls}회가 전체 최대 호출 ${d.globalMaxCalls}회를 넘습니다.`);
  if (wc.cost > d.budgetUnits) warn(`최악 시나리오 비용 ${wc.cost}이(가) 예산 ${d.budgetUnits}을(를) 넘습니다. 시뮬레이션이 중단될 수 있습니다.`);
  if (d.autonomy === 4 && !d.nodes.some((n) => n.kind === 'checkpoint')) warn('L4 자율성에서는 리뷰 체크포인트를 1개 이상 두는 것을 권장합니다.');
  const diag = d.nodes.filter((n) => n.kind === 'diagnostic').length;
  if (diag > 5) warn(`진단 노드가 ${diag}개입니다. 흐름이 과도하게 길어질 수 있습니다.`);
  return out;
}

/* ── 시뮬레이션 (가상 실행 — 어떠한 명령·전송도 하지 않음) ── */

function simulate(d: Draft, scenario: Scenario, decision: Decision): SimResult {
  const hash = hashDraft(d);
  const events: SimEvent[] = [
    { tone: 'info', text: '시뮬레이션 시작 — 실제 명령 실행·데이터 전송 없음', nodeId: null },
    { tone: 'info', text: `자율성 L${d.autonomy} (${AUTONOMY_INFO[d.autonomy].name}) · ${scenario === 'worst' ? '최악' : '최선'} 시나리오`, nodeId: null },
  ];
  let calls = 0;
  let cost = 0;
  const stop = (outcome: 'halted' | 'blocked', reason: string): SimResult => ({ hash, outcome, reason, calls, cost, events });

  for (const [i, n] of d.nodes.entries()) {
    const step = `${i + 1}. ${n.label || KIND_LABEL[n.kind]}`;
    if (n.kind === 'approval') {
      if (d.autonomy >= 3) {
        events.push({ tone: 'warn', nodeId: n.id, text: `${step}: L${d.autonomy} 자동 승인 시도 → 정책에 의해 거부 (승인 우회 금지)` });
      }
      if (decision === 'pending') {
        events.push({ tone: 'warn', nodeId: n.id, text: `${step}: 사람 승인 대기에서 정지` });
        return stop('halted', `'${n.label}'에서 사람 승인을 기다립니다.`);
      }
      if (decision === 'reject') {
        events.push({ tone: 'block', nodeId: n.id, text: `${step}: 사람이 반려(가상) — 이후 단계 진행 안 함` });
        return stop('halted', `'${n.label}'에서 반려되었습니다.`);
      }
      events.push({ tone: 'ok', nodeId: n.id, text: `${step}: 사람 승인(가상) 완료` });
      continue;
    }
    if (n.requestsExternalSend) {
      events.push({ tone: 'block', nodeId: n.id, text: `${step}: 외부 전송 요청 → 정책 차단` });
      return stop('blocked', '외부 전송은 정책상 금지됩니다.');
    }
    const model = n.role ? d.roles[n.role] : 'claude';
    const used = scenario === 'worst' ? stageLimit(n.retries,n.maxCalls) : 1;
    const stepCost = used * COST_PER_CALL[model];
    if (calls + used > d.globalMaxCalls) {
      events.push({ tone: 'block', nodeId: n.id, text: `${step}: 전체 최대 호출 ${d.globalMaxCalls}회 초과 예정 → 중단` });
      return stop('blocked', '전체 최대 호출 수 한도에 도달했습니다.');
    }
    if (cost + stepCost > d.budgetUnits) {
      events.push({ tone: 'block', nodeId: n.id, text: `${step}: 예산 ${d.budgetUnits} 초과 예정 → 중단` });
      return stop('blocked', '예산 한도에 도달했습니다.');
    }
    calls += used;
    cost += stepCost;
    if (d.autonomy === 0) events.push({ tone: 'info', nodeId: n.id, text: `${step}: 사람이 수동 시작(가상)` });
    if (d.autonomy === 1) events.push({ tone: 'info', nodeId: n.id, text: `${step}: 제안 검토 후 사람이 확인(가상)` });
    const roleText = n.role ? `${ROLE_LABEL[n.role]} → ${MODEL_LABEL[model]}` : MODEL_LABEL[model];
    events.push({
      tone: used > 1 ? 'warn' : 'ok',
      nodeId: n.id,
      text: `${step}: ${roleText}, 호출 ${used}회${used > 1 ? ` (재시도 ${used - 1})` : ''}, 비용 ${stepCost} — 가상 실행`,
    });
  }
  events.push({ tone: 'ok', nodeId: null, text: '모든 단계를 가상으로 통과했습니다.' });
  return { hash, outcome: 'completed', reason: '정책 위반 없이 완료(가상).', calls, cost, events };
}

/* ── 컴포넌트 ─────────────────────────────────────────────── */

export default function Flow({draftKey}:{draftKey:string}) {
  const uid = useId();
  const [draft, dispatch] = useReducer(reducer, draftKey, loadDraft);
  const [versions, setVersions] = useState<readonly Version[]>(loadVersions);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [insertKind, setInsertKind] = useState<InsertKind>('diagnostic');
  const [insertAfter, setInsertAfter] = useState('');
  const [scenario, setScenario] = useState<Scenario>('worst');
  const [decision, setDecision] = useState<Decision>('pending');
  const [sim, setSim] = useState<SimResult | null>(null);
  const [note, setNote] = useState('');
  const [validatedAt, setValidatedAt] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const focusRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<string | null>(null);
  const dragId = useRef<string | null>(null);

  const issues = useMemo(() => validate(draft), [draft]);
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warn');
  const hash = useMemo(() => hashDraft(draft), [draft]);
  const wc = useMemo(() => worstCase(draft), [draft]);
  const latest = versions.length > 0 ? versions[versions.length - 1] : undefined;
  const dirty = !latest || latest.hash !== hash;
  const selected = draft.nodes.find((n) => n.id === selectedId) ?? null;
  const lastNodeId = draft.nodes[draft.nodes.length - 1]?.id ?? '';
  const effectiveAfter = draft.nodes.some((n) => n.id === insertAfter) ? insertAfter : lastNodeId;
  const issuesByNode = useMemo(() => {
    const map = new Map<string, Issue[]>();
    for (const i of issues) {
      if (!i.nodeId) continue;
      map.set(i.nodeId, [...(map.get(i.nodeId) ?? []), i]);
    }
    return map;
  }, [issues]);

  useEffect(() => writeStorage(draftKey, draft), [draft,draftKey]);
  useEffect(() => writeStorage(VERSIONS_KEY, versions), [versions]);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    focusRefs.current.get(id)?.focus();
  }, [draft.nodes]);

  const move = useCallback(
    (id: string, index: number) => {
      const from = draft.nodes.findIndex((n) => n.id === id);
      const node = draft.nodes[from];
      if (!node) return;
      const to = clampInt(index, 0, draft.nodes.length - 1);
      if (from === to) {
        setAnnounce(to === 0 ? '이미 첫 번째 위치입니다.' : '이미 마지막 위치입니다.');
        return;
      }
      pendingFocus.current = id;
      dispatch({ type: 'moveTo', id, index: to });
      setAnnounce(`'${node.label}'을(를) ${to + 1}번째 위치로 옮겼습니다.`);
    },
    [draft.nodes],
  );

  const focusAt = (index: number): void => {
    const target = draft.nodes[clampInt(index, 0, draft.nodes.length - 1)];
    if (target) focusRefs.current.get(target.id)?.focus();
  };

  const onNodeKey = (e: KeyboardEvent<HTMLButtonElement>, id: string, idx: number): void => {
    const up = e.key === 'ArrowUp';
    if (up || e.key === 'ArrowDown') {
      e.preventDefault();
      if (e.altKey) move(id, idx + (up ? -1 : 1));
      else focusAt(idx + (up ? -1 : 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusAt(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusAt(draft.nodes.length - 1);
    } else if (e.key === 'Delete') {
      const node = draft.nodes[idx];
      if (node && isInsertable(node.kind)) {
        e.preventDefault();
        removeNode(node);
      }
    }
  };

  const insertNode = (): void => {
    const node = makeNode(insertKind);
    pendingFocus.current = node.id;
    dispatch({ type: 'insert', node, afterId: effectiveAfter });
    setSelectedId(node.id);
    const after = draft.nodes.find((n) => n.id === effectiveAfter);
    setAnnounce(`'${node.label}' 노드를 ${after ? `'${after.label}' 뒤에` : '끝에'} 삽입했습니다.`);
  };

  function removeNode(node: FlowNode): void {
    if (!isInsertable(node.kind)) return;
    const idx = draft.nodes.findIndex((n) => n.id === node.id);
    const neighbour = draft.nodes[idx + 1] ?? draft.nodes[idx - 1];
    if (neighbour) pendingFocus.current = neighbour.id;
    dispatch({ type: 'remove', id: node.id });
    if (selectedId === node.id) setSelectedId(null);
    setAnnounce(`'${node.label}' 노드를 삭제했습니다.`);
  }

  const onDragStart = (e: DragEvent<HTMLLIElement>, id: string): void => {
    dragId.current = id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  };
  const onDragOver = (e: DragEvent<HTMLLIElement>, idx: number): void => {
    if (!dragId.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropIndex !== idx) setDropIndex(idx);
  };
  const onDrop = (e: DragEvent<HTMLLIElement>, idx: number): void => {
    e.preventDefault();
    const id = dragId.current;
    dragId.current = null;
    setDropIndex(null);
    if (id) move(id, idx);
  };
  const onDragEnd = (): void => {
    dragId.current = null;
    setDropIndex(null);
  };

  const runValidate = (): void => {
    setValidatedAt(new Date().toISOString());
    setAnnounce(
      errors.length === 0
        ? `검증 통과. 경고 ${warnings.length}건.`
        : `검증 실패. 오류 ${errors.length}건, 경고 ${warnings.length}건.`,
    );
  };

  const runSimulate = (): void => {
    const result = simulate(draft, scenario, decision);
    setSim(result);
    setAnnounce(`시뮬레이션 ${result.outcome === 'completed' ? '완료' : '중단'}: ${result.reason}`);
  };

  const publish = (): void => {
    if (errors.length > 0 || !dirty) return;
    const snapshot = deepFreeze(cloneDraft(draft));
    const v: Version = deepFreeze({
      version: (latest?.version ?? 0) + 1,
      note: note.trim().slice(0, 120) || '(메모 없음)',
      publishedAt: new Date().toISOString(),
      hash,
      snapshot,
    });
    setVersions((prev) => [...prev, v]);
    setNote('');
    setAnnounce(`v${v.version}을(를) 게시했습니다. 게시본은 변경할 수 없습니다.`);
  };

  const restore = (v: Version): void => {
    dispatch({ type: 'load', draft: cloneDraft(v.snapshot) });
    setSelectedId(null);
    setSim(null);
    setAnnounce(`v${v.version} 스냅샷을 초안으로 불러왔습니다. 게시본은 그대로 유지됩니다.`);
  };

  const resetDraft = (): void => {
    dispatch({ type: 'load', draft: makeInitialDraft() });
    setSelectedId(null);
    setSim(null);
    setAnnounce('초안을 기본 템플릿으로 초기화했습니다.');
  };

  const hintId = `${uid}-hint`;
  const simStale = sim !== null && sim.hash !== hash;

  return (
    <div className="flw">
      <p className="flw-sr" role="status" aria-live="polite">
        {announce}
      </p>

      <header className="flw-header">
        <div className="flw-header__title">
          <h1 className="flw-h1">워크플로 편집기</h1>
          <label className="flw-sr" htmlFor={`${uid}-name`}>
            워크플로 이름
          </label>
          <input
            id={`${uid}-name`}
            className="flw-input flw-input--title"
            value={draft.name}
            onChange={(e) => dispatch({ type: 'name', value: e.target.value })}
            maxLength={80}
          />
        </div>
        <div className="flw-header__badges">
          <span className="flw-badge flw-badge--draft">로컬 초안</span>
          <span className="flw-badge">{latest ? `최신 v${latest.version}` : '게시본 없음'}</span>
          <span className={`flw-badge ${dirty ? 'flw-badge--warn' : 'flw-badge--ok'}`}>
            {dirty ? '미게시 변경 있음' : '최신 게시본과 동일'}
          </span>
          <span className={`flw-badge ${errors.length ? 'flw-badge--error' : 'flw-badge--ok'}`}>
            {errors.length ? `오류 ${errors.length}` : '유효'}
          </span>
        </div>
      </header>

      <p className="flw-safety" role="note">
        <strong>검증·시뮬레이션 전용</strong> — 이 편집기는 실제 명령을 실행하거나 데이터를 외부로 보내지 않습니다. 초안은 이
        브라우저에만 저장되며, 승인 노드는 어떤 자율성 수준에서도 건너뛸 수 없습니다.
      </p>

      <div className="flw-layout">
        <section className="flw-panel flw-timeline" aria-labelledby={`${uid}-tl`}>
          <div className="flw-panel__head">
            <h2 id={`${uid}-tl`} className="flw-h2">
              타임라인 <span className="flw-muted">({draft.nodes.length}개 노드)</span>
            </h2>
          </div>
          <p id={hintId} className="flw-hint">
            ↑/↓ 노드 이동 포커스 · Alt+↑/↓ 순서 변경 · Home/End 처음/끝 · Delete 삽입 노드 삭제 · 끌어다 놓기 지원
          </p>

          <div className="flw-insert" role="group" aria-label="노드 삽입">
            <label className="flw-field flw-field--inline">
              <span>종류</span>
              <select className="flw-input" value={insertKind} onChange={(e) => setInsertKind(e.target.value === 'checkpoint' ? 'checkpoint' : 'diagnostic')}>
                <option value="diagnostic">진단</option>
                <option value="checkpoint">리뷰 체크포인트</option>
              </select>
            </label>
            <label className="flw-field flw-field--inline">
              <span>위치</span>
              <select className="flw-input" value={effectiveAfter} onChange={(e) => setInsertAfter(e.target.value)}>
                {draft.nodes.map((n, i) => (
                  <option key={n.id} value={n.id}>
                    {i + 1}. {n.label || KIND_LABEL[n.kind]} 뒤
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="flw-btn flw-btn--primary" onClick={insertNode}>
              삽입
            </button>
          </div>

          <ol className="flw-list" aria-label="워크플로 노드 순서">
            {draft.nodes.map((n, idx) => {
              const nodeIssues = issuesByNode.get(n.id) ?? [];
              const hasError = nodeIssues.some((i) => i.level === 'error');
              const model = n.role ? draft.roles[n.role] : null;
              const isSel = n.id === selectedId;
              const name = n.label || KIND_LABEL[n.kind];
              return (
                <li
                  key={n.id}
                  className={[
                    'flw-node',
                    `flw-node--${n.kind}`,
                    isSel ? 'is-selected' : '',
                    hasError ? 'is-invalid' : '',
                    dropIndex === idx ? 'is-drop' : '',
                  ].join(' ')}
                  draggable
                  onDragStart={(e) => onDragStart(e, n.id)}
                  onDragOver={(e) => onDragOver(e, idx)}
                  onDragLeave={() => setDropIndex((d) => (d === idx ? null : d))}
                  onDrop={(e) => onDrop(e, idx)}
                  onDragEnd={onDragEnd}
                >
                  <span className="flw-node__rail" aria-hidden="true">
                    <span className="flw-node__dot">{idx + 1}</span>
                  </span>
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) focusRefs.current.set(n.id, el);
                      else focusRefs.current.delete(n.id);
                    }}
                    className="flw-node__main"
                    aria-pressed={isSel}
                    aria-describedby={hintId}
                    aria-label={`${idx + 1}번째, ${KIND_LABEL[n.kind]}: ${name}${hasError ? ', 오류 있음' : ''}`}
                    onClick={() => setSelectedId(isSel ? null : n.id)}
                    onKeyDown={(e) => onNodeKey(e, n.id, idx)}
                  >
                    <span className="flw-node__top">
                      <span className={`flw-kind flw-kind--${n.kind}`}>{KIND_LABEL[n.kind]}</span>
                      {!isInsertable(n.kind) && (
                        <span className="flw-lock" title="필수 노드">
                          필수
                        </span>
                      )}
                      {hasError && <span className="flw-node__err">오류</span>}
                    </span>
                    <span className="flw-node__label">{name}</span>
                    <span className="flw-node__meta">
                      {n.kind === 'approval' ? (
                        <>사람 승인 · 우회 불가</>
                      ) : (
                        <>
                          {n.role ? ROLE_LABEL[n.role] : ''} → {model ? MODEL_LABEL[model] : '-'} · 재시도 {n.retries} · 최대 {n.maxCalls}회
                          {n.requestsExternalSend ? ' · 외부 전송 요청(차단)' : ''}
                        </>
                      )}
                    </span>
                  </button>
                  <span className="flw-node__actions">
                    <button type="button" className="flw-icon" aria-label={`${name} 위로 이동`} disabled={idx === 0} onClick={() => move(n.id, idx - 1)}>
                      ▲
                    </button>
                    <button
                      type="button"
                      className="flw-icon"
                      aria-label={`${name} 아래로 이동`}
                      disabled={idx === draft.nodes.length - 1}
                      onClick={() => move(n.id, idx + 1)}
                    >
                      ▼
                    </button>
                    {isInsertable(n.kind) && (
                      <button type="button" className="flw-icon flw-icon--danger" aria-label={`${name} 삭제`} onClick={() => removeNode(n)}>
                        ✕
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          {draftKey!==DRAFT_KEY&&isDraft(readStorage(DRAFT_KEY)) && <button type="button" className="flw-btn" onClick={()=>{const d=readStorage(DRAFT_KEY);if(isDraft(d)&&confirm('현재 초안을 기존 공용 초안 사본으로 교체할까요?'))dispatch({type:'load',draft:d})}}>공용 초안 가져오기</button>}
          <button type="button" className="flw-btn flw-btn--ghost" onClick={resetDraft}>
            초안 초기화
          </button>
        </section>

        <div className="flw-side">
          <section className="flw-panel" aria-labelledby={`${uid}-ed`}>
            <h2 id={`${uid}-ed`} className="flw-h2">
              노드 설정
            </h2>
            {selected ? (
              <div className="flw-form">
                <p className="flw-muted">
                  {KIND_LABEL[selected.kind]}
                  {selected.role ? ` · ${ROLE_LABEL[selected.role]} → ${MODEL_LABEL[draft.roles[selected.role]]}` : ' · 사람 승인'}
                  {!isInsertable(selected.kind) && ' · 필수 노드(삭제 불가)'}
                </p>
                <label className="flw-field">
                  <span>이름 (최대 {MAX_LABEL}자)</span>
                  <input
                    className="flw-input"
                    value={selected.label}
                    onChange={(e) => dispatch({ type: 'patch', id: selected.id, patch: { label: e.target.value } })}
                  />
                </label>
                {selected.kind !== 'approval' ? (
                  <div className="flw-row">
                    <label className="flw-field">
                      <span>재시도 (0~{MAX_RETRIES})</span>
                      <input
                        className="flw-input"
                        type="number"
                        min={0}
                        max={MAX_RETRIES}
                        value={selected.retries}
                        onChange={(e) => dispatch({ type: 'patch', id: selected.id, patch: { retries: e.target.valueAsNumber } })}
                      />
                    </label>
                    <label className="flw-field">
                      <span>노드 최대 호출 (1~{MAX_NODE_CALLS})</span>
                      <input
                        className="flw-input"
                        type="number"
                        min={1}
                        max={MAX_NODE_CALLS}
                        value={selected.maxCalls}
                        onChange={(e) => dispatch({ type: 'patch', id: selected.id, patch: { maxCalls: e.target.valueAsNumber } })}
                      />
                    </label>
                  </div>
                ) : (
                  <p className="flw-callout">승인 노드는 모델을 호출하지 않으며 재시도·자동 통과가 불가능합니다.</p>
                )}
                {isInsertable(selected.kind) && (
                  <label className="flw-check">
                    <input
                      type="checkbox"
                      checked={selected.requestsExternalSend}
                      onChange={(e) => dispatch({ type: 'patch', id: selected.id, patch: { requestsExternalSend: e.target.checked } })}
                    />
                    <span>외부 알림/전송 요청 (정책 테스트용 — 항상 차단됨)</span>
                  </label>
                )}
                {(issuesByNode.get(selected.id) ?? []).map((i, k) => (
                  <p key={k} className={`flw-issue flw-issue--${i.level}`}>
                    {i.message}
                  </p>
                ))}
              </div>
            ) : (
              <p className="flw-muted">타임라인에서 노드를 선택하세요.</p>
            )}
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-roles`}>
            <h2 id={`${uid}-roles`} className="flw-h2">
              역할별 모델
            </h2>
            <div className="flw-roles">
              {ROLES.map((role) => (
                <fieldset key={role} className="flw-seg">
                  <legend className="flw-seg__legend">{ROLE_LABEL[role]}</legend>
                  {MODELS.map((m) => (
                    <label key={m} className={`flw-seg__opt ${draft.roles[role] === m ? 'is-on' : ''}`}>
                      <input
                        type="radio"
                        name={`${uid}-role-${role}`}
                        value={m}
                        checked={draft.roles[role] === m}
                        onChange={() => dispatch({ type: 'role', role, model: m })}
                      />
                      <span>{MODEL_LABEL[m]}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-auto`}>
            <h2 id={`${uid}-auto`} className="flw-h2">
              자율성 수준
            </h2>
            <fieldset className="flw-autonomy">
              <legend className="flw-sr">자율성 L0~L4</legend>
              {AUTONOMY_LEVELS.map((lv) => (
                <label key={lv} className={`flw-autonomy__opt ${draft.autonomy === lv ? 'is-on' : ''}`}>
                  <input
                    type="radio"
                    name={`${uid}-autonomy`}
                    checked={draft.autonomy === lv}
                    onChange={() => dispatch({ type: 'autonomy', value: lv })}
                  />
                  <span className="flw-autonomy__lv">L{lv}</span>
                  <span className="flw-autonomy__name">{AUTONOMY_INFO[lv].name}</span>
                </label>
              ))}
            </fieldset>
            <p className="flw-muted">{AUTONOMY_INFO[draft.autonomy].desc}</p>
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-budget`}>
            <h2 id={`${uid}-budget`} className="flw-h2">
              예산 · 호출 한도
            </h2>
            <div className="flw-row">
              <label className="flw-field">
                <span>전체 최대 호출 (1~{MAX_GLOBAL_CALLS})</span>
                <input
                  className="flw-input"
                  type="number"
                  min={1}
                  max={MAX_GLOBAL_CALLS}
                  value={draft.globalMaxCalls}
                  onChange={(e) => dispatch({ type: 'globalMax', value: e.target.valueAsNumber })}
                />
              </label>
              <label className="flw-field">
                <span>예산 (가상 단위)</span>
                <input
                  className="flw-input"
                  type="number"
                  min={1}
                  max={MAX_BUDGET}
                  value={draft.budgetUnits}
                  onChange={(e) => dispatch({ type: 'budget', value: e.target.valueAsNumber })}
                />
              </label>
            </div>
            <div className="flw-meter">
              <span>
                최악 호출 {wc.calls} / {draft.globalMaxCalls}
              </span>
              <meter min={0} max={draft.globalMaxCalls} value={Math.min(wc.calls, draft.globalMaxCalls)} high={draft.globalMaxCalls * 0.85} optimum={0} />
            </div>
            <div className="flw-meter">
              <span>
                최악 비용 {wc.cost} / {draft.budgetUnits}
              </span>
              <meter min={0} max={draft.budgetUnits} value={Math.min(wc.cost, draft.budgetUnits)} high={draft.budgetUnits * 0.85} optimum={0} />
            </div>
            <p className="flw-muted">
              호출당 가상 비용: Claude {COST_PER_CALL.claude} · Codex {COST_PER_CALL.codex}
            </p>
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-val`}>
            <div className="flw-panel__head">
              <h2 id={`${uid}-val`} className="flw-h2">
                검증
              </h2>
              <button type="button" className="flw-btn" onClick={runValidate}>
                검증 실행
              </button>
            </div>
            {validatedAt && <p className="flw-muted">마지막 검증: {formatTime(validatedAt)}</p>}
            {issues.length === 0 ? (
              <p className="flw-issue flw-issue--ok">모든 규칙을 통과했습니다.</p>
            ) : (
              <ul className="flw-issues">
                {issues.map((i, k) => (
                  <li key={k} className={`flw-issue flw-issue--${i.level}`}>
                    <span className="flw-sr">{i.level === 'error' ? '오류: ' : '경고: '}</span>
                    {i.nodeId ? (
                      <button type="button" className="flw-link" onClick={() => i.nodeId && (setSelectedId(i.nodeId), focusRefs.current.get(i.nodeId)?.focus())}>
                        {i.message}
                      </button>
                    ) : (
                      i.message
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-sim`}>
            <div className="flw-panel__head">
              <h2 id={`${uid}-sim`} className="flw-h2">
                정책 시뮬레이터
              </h2>
              <button type="button" className="flw-btn flw-btn--primary" onClick={runSimulate}>
                시뮬레이션
              </button>
            </div>
            <div className="flw-row">
              <label className="flw-field">
                <span>시나리오</span>
                <select className="flw-input" value={scenario} onChange={(e) => setScenario(e.target.value === 'best' ? 'best' : 'worst')}>
                  <option value="worst">최악 (재시도 모두 소진)</option>
                  <option value="best">최선 (1회 성공)</option>
                </select>
              </label>
              <label className="flw-field">
                <span>가상 사람 승인</span>
                <select
                  className="flw-input"
                  value={decision}
                  onChange={(e) => setDecision(e.target.value === 'approve' ? 'approve' : e.target.value === 'reject' ? 'reject' : 'pending')}
                >
                  <option value="pending">대기</option>
                  <option value="approve">승인</option>
                  <option value="reject">반려</option>
                </select>
              </label>
            </div>
            {sim && (
              <div className={`flw-sim flw-sim--${sim.outcome}`}>
                {simStale && <p className="flw-callout">초안이 바뀌었습니다. 다시 시뮬레이션하세요.</p>}
                <p className="flw-sim__summary">
                  <strong>{sim.outcome === 'completed' ? '완료' : sim.outcome === 'halted' ? '정지' : '차단'}</strong> — {sim.reason} (호출 {sim.calls} ·
                  비용 {sim.cost})
                </p>
                <ol className="flw-sim__log">
                  {sim.events.map((ev, k) => (
                    <li key={k} className={`flw-sim__ev flw-sim__ev--${ev.tone}`}>
                      {ev.text}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>

          <section className="flw-panel" aria-labelledby={`${uid}-pub`}>
            <h2 id={`${uid}-pub`} className="flw-h2">
              버전 게시
            </h2>
            <label className="flw-field">
              <span>변경 메모</span>
              <input className="flw-input" value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} placeholder="예: 진단 노드 추가" />
            </label>
            <button type="button" className="flw-btn flw-btn--primary" disabled={errors.length > 0 || !dirty} onClick={publish}>
              v{(latest?.version ?? 0) + 1} 게시 (불변 스냅샷)
            </button>
            {errors.length > 0 && <p className="flw-muted">오류를 해결해야 게시할 수 있습니다.</p>}
            {!dirty && <p className="flw-muted">최신 게시본과 차이가 없습니다.</p>}
            {versions.length > 0 && (
              <ol className="flw-versions" reversed>
                {[...versions].reverse().map((v) => (
                  <li key={v.version} className="flw-version">
                    <div>
                      <strong>v{v.version}</strong> <code className="flw-code">{v.hash}</code>
                      <div className="flw-muted">
                        {formatTime(v.publishedAt)} · 노드 {v.snapshot.nodes.length} · L{v.snapshot.autonomy}
                      </div>
                      <div>{v.note}</div>
                    </div>
                    <button type="button" className="flw-btn flw-btn--ghost" onClick={() => restore(v)}>
                      초안으로 불러오기
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
