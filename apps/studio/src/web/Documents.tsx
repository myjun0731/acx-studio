import {useMemo, useState} from 'react';
import {useArtifact, type DocKind, type Run} from './workspaceData';
import {asArray, str, Empty, ErrorBox, Highlight} from './WorkspaceCommon';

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

export function parseTrace(text: string): { reqs: ReqNode[] } | { error: string } {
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

export function resultClass(r: string): string {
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

export function DocumentPanel({ run, kind, tc }: { run: Run; kind: DocKind;tc?:string }) {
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
