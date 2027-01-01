import {useRef, type ReactNode} from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {type Conn, type Run} from './workspaceData';
import {STAGE_LABEL, asArray, countOf, relTime, Empty, Highlight} from './WorkspaceCommon';

export function StatusDot({ conn }: { conn: Conn }) {
  const label = conn === 'live' ? '실시간' : conn === 'connecting' ? '연결 중' : '오프라인';
  return (
    <span className={`conn conn-${conn}`} title={`이벤트 스트림: ${label}`}>
      <span className="dot" aria-hidden />
      {label}
    </span>
  );
}

/* ---------- sidebar ---------- */

export function Sidebar(props: {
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
