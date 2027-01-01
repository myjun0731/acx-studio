import {type ReactNode} from 'react';
import {type DocKind} from './workspaceData';
import {tools} from './Dashboard';

export type TabKey = 'overview' | DocKind | 'tools';
export const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: '개요' },
  { key: 'analysis', label: '분석' },
  { key: 'design', label: '설계' },
  { key: 'tasks', label: '작업' },
  { key: 'trace', label: '추적성' },
  { key: 'tools', label: '도구' },
];

import {timeline} from '../stages.ts';
export const STAGES: readonly string[] = timeline;
export const STAGE_LABEL: Record<string, string> = {
  intake: '접수',
  analysis: '분석',
  design: '설계',
  tasks: '작업',
  implement: '구현',
  test: '테스트', review: '검토', report: '보고',
  done: '완료',
};

/* ---------- helpers ---------- */

export function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export function str(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function countOf(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return 0;
}

export function formatTime(iso: string | null): string {
  if (!iso) return '기록 없음';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return d.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' });
}

export function relTime(iso: string | null): string {
  if (!iso) return '기록 없음';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

export function formatCost(v: unknown): string {
  if (typeof v === 'number') return `$${v.toFixed(v < 1 ? 4 : 2)}`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const n = o.knownUSD ?? o.usd ?? o.total ?? o.amount;
    if (typeof n === 'number') return `$${n.toFixed(n < 1 ? 4 : 2)}` + (o.unknownCost ? ' + 미상 '+str(o.unknownCost)+'건' : '');
  }
  return v == null || v === '' ? '—' : str(v);
}

export function stageIndex(stage: string): number {
  return STAGES.indexOf((stage || '').toLowerCase());
}

export function readHash(): { slug: string; tab: TabKey; tool:number } {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/');
  let slug = '';
  try { slug=decodeURIComponent(parts[0]||'') } catch { /* keep selection on invalid URLs */ }
  const tab = (TABS.find((t) => t.key === parts[1])?.key ?? 'overview') as TabKey;
  return { slug, tab, tool:tools.findIndex((_,i)=>String(i)===parts[2]) };
}

/* ---------- small components ---------- */

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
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

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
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

export function Highlight({ text, q }: { text: string; q: string }) {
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
