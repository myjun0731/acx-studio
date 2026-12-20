import { useEffect, useMemo, useState } from 'react';

type Version = { id: string; at: string; analysis: string; design: string; tasks: string; trace: string };
type Task = { id: string; title: string; files: string[]; acceptance: string[] };
type Result = { tc: string; file: string; head: string; base: string };
type Ac = { id: string; tasks: string[]; tests: string[]; status: string; results: Result[] };
type Req = { id: string; acceptance: Ac[] };
type Field = 'analysis' | 'design' | 'tasks' | 'trace';
type DL = { k: ' ' | '+' | '-' | '…'; t: string };
type Link = { req: string; ac: string; tests: string[]; kind: 'explicit' | 'inferred'; via: string };

const FIELDS: Array<[Field, string]> = [['analysis', '분석'], ['design', '설계'], ['tasks', '작업'], ['trace', '추적']];
const MAX_LINES = 600, MAX_OUT = 400, CTX = 2;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const json = (t: string): unknown => { try { return t.trim() ? JSON.parse(t) : null; } catch { return null; } };
const when = (s: string): string => { const d = new Date(s); return Number.isNaN(d.getTime()) ? s || '시각 없음' : d.toLocaleString('ko-KR'); };

function parseTasks(t: string): Task[] {
  return arr(obj(json(t)).tasks).map((x) => { const o = obj(x); return { id: str(o.id), title: str(o.title), files: arr(o.files).map(str), acceptance: arr(o.acceptance).map(str) }; });
}
function parseTrace(t: string): { reqs: Req[]; keep: unknown[] } {
  const o = obj(json(t));
  const reqs = arr(o.requirements).map((r) => {
    const ro = obj(r);
    return { id: str(ro.id), acceptance: arr(ro.acceptance).map((a) => {
      const ao = obj(a);
      return { id: str(ao.id), tasks: arr(ao.tasks).map(str), tests: arr(ao.tests).map(str), status: str(ao.status),
        results: arr(ao.results).map((x) => { const xo = obj(x); return { tc: str(xo.tc), file: str(xo.file), head: str(xo.head), base: str(xo.base) }; }) };
    }) };
  });
  return { reqs, keep: arr(o.keep) };
}

function diff(a: string, b: string): { lines: DL[]; clipped: boolean; changed: number } {
  let A = a.split('\n'), B = b.split('\n'), clipped = false;
  if (A.length > MAX_LINES || B.length > MAX_LINES) { A = A.slice(0, MAX_LINES); B = B.slice(0, MAX_LINES); clipped = true; }
  let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0; while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const x = A.slice(p, A.length - s), y = B.slice(p, B.length - s), n = x.length, m = y.length, w = m + 1;
  const L = new Uint16Array((n + 1) * w), g = (i: number, j: number): number => L[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? g(i + 1, j + 1) + 1 : Math.max(g(i + 1, j), g(i, j + 1));
  const all: DL[] = A.slice(0, p).map((t) => ({ k: ' ', t }));
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { all.push({ k: ' ', t: x[i] ?? '' }); i++; j++; }
    else if (j >= m || (i < n && g(i + 1, j) >= g(i, j + 1))) all.push({ k: '-', t: x[i++] ?? '' });
    else all.push({ k: '+', t: y[j++] ?? '' });
  }
  all.push(...A.slice(A.length - s).map((t): DL => ({ k: ' ', t })));
  const keep = new Uint8Array(all.length); let changed = 0;
  all.forEach((l, k) => { if (l.k !== ' ') { changed++; for (let d = -CTX; d <= CTX; d++) if (all[k + d]) keep[k + d] = 1; } });
  const lines: DL[] = []; let gap = false;
  all.forEach((l, k) => { if (keep[k]) { lines.push(l); gap = false; } else if (!gap) { lines.push({ k: '…', t: '' }); gap = true; } });
  if (lines.length > MAX_OUT) { lines.length = MAX_OUT; clipped = true; }
  return { lines: changed ? lines : [], clipped, changed };
}

function linksOf(tasks: Task[], reqs: Req[]): { byPath: Map<string, Link[]>; orphanTasks: Task[]; bareAcs: string[] } {
  const byPath = new Map<string, Link[]>(), used = new Set<string>(), bareAcs: string[] = [];
  const add = (path: string, l: Link) => { const v = byPath.get(path) ?? []; v.push(l); byPath.set(path, v); };
  for (const r of reqs) {
    if (!r.acceptance.length) bareAcs.push(`${r.id} (수용기준 없음)`);
    for (const a of r.acceptance) {
      for (const x of a.results) if (x.file) add(x.file, { req: r.id, ac: a.id, tests: x.tc ? [x.tc] : [], kind: 'explicit', via: `${x.base || '?'} → ${x.head || '?'}` });
      for (const tid of a.tasks) { used.add(tid); const t = tasks.find((k) => k.id === tid); if (t) for (const f of t.files) add(f, { req: r.id, ac: a.id, tests: a.tests, kind: 'inferred', via: `작업 ${tid}` }); }
      if (!a.tests.length && !a.results.length) bareAcs.push(`${r.id}/${a.id} (테스트 없음)`);
    }
  }
  return { byPath, orphanTasks: tasks.filter((t) => !used.has(t.id)), bareAcs };
}

/* 색은 앱 CSS 변수(--base 등)를 쓰고, 변수가 없을 때만 중간 톤 대체값을 쓴다(흰색 하드코딩 없음). */
const CSS = `.ev{--eb:var(--base,#e9eef5);--eh:var(--hi,#f4f7fb);--el:var(--lo,#c2cddc);--ei:var(--ink,#18233a);--e2:var(--ink2,#46556d);--ea:var(--accent,#1f4fd8);
font-size:13px;line-height:1.45;color:var(--ei);border-radius:var(--r,20px);background:var(--eb);box-shadow:-5px -5px 12px var(--eh),6px 6px 14px var(--el);overflow:hidden;min-width:0}
.ev button,.ev select,.ev input,.ev summary{font:inherit;color:var(--ei)}.ev-h{display:flex;align-items:center;gap:8px;padding:10px 14px;background:var(--eb);border:0;box-shadow:none;width:100%;cursor:pointer;text-align:left}
.ev-h b{flex:1;min-width:0;overflow-wrap:anywhere}.ev-b{padding:6px 14px 14px;display:grid;gap:14px;min-width:0}.ev-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.ev select,.ev input{border:1px solid var(--line,rgba(24,35,58,.16));border-radius:10px;padding:4px 10px;background:var(--eb);box-shadow:inset 2px 2px 5px var(--el),inset -2px -2px 5px var(--eh);max-width:100%}
.ev-tab{border:0;background:var(--eb);border-radius:10px;padding:4px 12px;cursor:pointer;box-shadow:-2px -2px 5px var(--eh),3px 3px 7px var(--el)}
.ev-tab[aria-pressed=true]{color:var(--ea);box-shadow:inset 2px 2px 5px var(--el),inset -2px -2px 5px var(--eh)}.ev-m{color:var(--e2);font-size:12px}
.ev-card{padding:12px 14px;border-radius:14px;box-shadow:inset 2px 2px 6px var(--el),inset -2px -2px 6px var(--eh);min-width:0}
.ev-raw>summary{cursor:pointer;font-weight:700;padding:6px 2px;color:var(--e2)}.ev-raw[open]>summary{color:var(--ea)}.ev-raw>div{display:grid;gap:8px;margin-top:8px}
.ev pre{margin:0;max-height:280px;overflow:auto;background:var(--eb);border-radius:12px;box-shadow:inset 2px 2px 5px var(--el),inset -2px -2px 5px var(--eh);font:12px/1.4 ui-monospace,Consolas,monospace}
.ev pre div{padding:0 8px;white-space:pre-wrap;word-break:break-all}.ev-a{background:rgba(10,107,76,.14);color:var(--ok,#0a6b4c)}.ev-d{background:rgba(176,38,58,.13);color:var(--bad,#b0263a)}.ev-g{color:var(--e2)}
.ev h4{margin:0 0 6px;font-size:12px;letter-spacing:.03em;color:var(--e2)}.ev ul{margin:0;padding-left:16px;max-height:260px;overflow:auto}.ev li{margin:3px 0;overflow-wrap:anywhere}
.ev code{font:12px ui-monospace,Consolas,monospace;background:transparent;box-shadow:inset 1px 1px 3px var(--el),inset -1px -1px 3px var(--eh);padding:1px 6px;border-radius:6px}.ev-k{font-size:11px;font-weight:700;padding:1px 8px;border-radius:9px;margin-right:4px}
.ev-ex{background:var(--accent-soft,rgba(31,79,216,.13));color:var(--ea)}.ev-in{background:rgba(138,83,0,.14);color:var(--warn,#8a5300)}.ev-err{color:var(--bad,#b0263a)}
.ev-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px}`;

export default function Evidence({ slug }: { slug: string }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(true);
  const [idx, setIdx] = useState(0);
  const [field, setField] = useState<Field>('trace');
  const [q, setQ] = useState('');

  useEffect(() => {
    const ac = new AbortController();
    setVersions(null); setErr(''); setIdx(0);
    fetch(`/v1/evidence/${encodeURIComponent(slug)}`, { signal: ac.signal, headers: { Accept: 'application/json' } })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<unknown>; })
      .then((d) => setVersions(arr(obj(d).versions).map((v) => { const o = obj(v); return { id: str(o.id), at: str(o.at), analysis: str(o.analysis), design: str(o.design), tasks: str(o.tasks), trace: str(o.trace) }; })))
      .catch((e: unknown) => { if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : '알 수 없는 오류'); });
    return () => ac.abort();
  }, [slug]);

  const cur = versions?.[idx], prev = versions?.[idx + 1];
  const d = useMemo(() => (cur && prev ? diff(prev[field], cur[field]) : null), [cur, prev, field]);
  const info = useMemo(() => {
    if (!cur) return null;
    const { reqs, keep } = parseTrace(cur.trace);
    return { ...linksOf(parseTasks(cur.tasks), reqs), keep };
  }, [cur]);
  const paths = useMemo(() => {
    if (!info) return [];
    const s = q.trim().toLowerCase();
    return [...info.byPath.entries()].filter(([p, ls]) => !s || p.toLowerCase().includes(s) || ls.some((l) => `${l.req} ${l.ac} ${l.tests.join(' ')}`.toLowerCase().includes(s))).sort(([a], [b]) => a.localeCompare(b));
  }, [info, q]);

  return (
    <section className="ev">
      <style>{CSS}</style>
      <button className="ev-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'}</span><b>근거 · {slug}</b>
        <span className="ev-m">{versions ? `버전 ${versions.length}개` : err ? '오류' : '불러오는 중…'}</span>
      </button>
      {open && <div className="ev-b">
        {err && <div className="ev-err">근거를 불러오지 못했습니다: {err}</div>}
        {versions && !versions.length && <div className="ev-m">저장된 버전이 없습니다.</div>}
        {cur && <>
          <div className="ev-row">
            <select aria-label="버전" value={idx} onChange={(e) => setIdx(Number(e.target.value))}>
              {versions?.map((v, i) => <option key={`${v.id}-${i}`} value={i}>{i === 0 ? '현재' : `개정 ${i}`} · {v.id || '?'} · {when(v.at)}</option>)}
            </select>
            <span className="ev-m">{prev ? `이전 버전(${prev.id || '?'}) 대비 ${d?.changed ?? 0}줄 변경` : '비교할 이전 버전 없음'}</span>
          </div>
          {info && <>
            <div className="ev-card">
              <div className="ev-row"><h4>코드 경로 → 요구사항·테스트 ({paths.length})</h4>
                <input type="search" placeholder="경로·요구사항·테스트 검색" value={q} onChange={(e) => setQ(e.target.value)} />
                <span className="ev-m"><span className="ev-k ev-ex">명시</span>테스트 결과 <span className="ev-k ev-in">추론</span>작업 경유</span></div>
              {paths.length ? <ul>{paths.map(([p, ls]) => <li key={p}><code>{p}</code><ul>{ls.map((l, k) => <li key={k}>
                <span className={`ev-k ${l.kind === 'explicit' ? 'ev-ex' : 'ev-in'}`}>{l.kind === 'explicit' ? '명시' : '추론'}</span>
                {l.req}/{l.ac} · 테스트 {l.tests.join(', ') || '없음'} <span className="ev-m">({l.via})</span></li>)}</ul></li>)}</ul>
                : <div className="ev-m">{q ? '검색 결과 없음' : '연결된 코드 경로 없음'}</div>}
            </div>
            <div className="ev-grid">
              <div className="ev-card"><h4>KEEP ({info.keep.length})</h4>
                {info.keep.length ? <ul>{info.keep.map((k, i) => <li key={i}><code>{typeof k === 'string' ? k : JSON.stringify(k)}</code></li>)}</ul> : <div className="ev-m">없음</div>}</div>
              <div className="ev-card"><h4>연결 안 된 근거 ({info.orphanTasks.length + info.bareAcs.length})</h4>
                {info.orphanTasks.length + info.bareAcs.length ? <ul>
                  {info.orphanTasks.map((t) => <li key={`t-${t.id}`}>작업 {t.id} {t.title} <span className="ev-m">(요구사항 미연결)</span></li>)}
                  {info.bareAcs.map((a) => <li key={`a-${a}`}>{a}</li>)}</ul> : <div className="ev-m">없음</div>}</div>
            </div>
          </>}
          <details className="ev-raw">
            <summary>원문 · 버전 변경 비교 (JSON 포함)</summary>
            <div>
              <div className="ev-row">{FIELDS.map(([f, label]) => <button key={f} className="ev-tab" aria-pressed={field === f} onClick={() => setField(f)}>{label}</button>)}</div>
              <h4>{prev ? `이전 버전(${prev.id || '?'}) 대비 변경 ${d?.changed ?? 0}줄` : '비교할 이전 버전 없음'}{d?.clipped ? ' · 일부만 표시' : ''}</h4>
              {prev && (d && d.lines.length
                ? <pre>{d.lines.map((l, k) => <div key={k} className={l.k === '+' ? 'ev-a' : l.k === '-' ? 'ev-d' : l.k === '…' ? 'ev-g' : ''}>{l.k === '…' ? '⋯' : `${l.k} ${l.t}`}</div>)}</pre>
                : <div className="ev-m">변경 없음</div>)}
              {!prev && <pre>{cur[field].split('\n').slice(0, MAX_OUT).map((t, k) => <div key={k}>{t || ' '}</div>)}</pre>}
            </div>
          </details>
        </>}
      </div>}
    </section>
  );
}
