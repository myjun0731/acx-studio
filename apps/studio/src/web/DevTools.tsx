import { useCallback, useState } from 'react'
import './Editor.css'
import './DevTools.css'

export const ACTIONS = [
  { key: 'status', label: 'Git 상태' },
  { key: 'diff', label: 'HEAD 비교' },
  { key: 'test', label: '테스트 실행' },
  { key: 'diagnostics', label: '진단' },
  { key: 'help', label: '도움말' },
] as const
export type ActionKey = typeof ACTIONS[number]['key']

export type Diagnostic = { file: string; line: number; col: number; severity: string; code: string; message: string }
export type Entry = { x: string; y: string; path: string }
export type Result = {
  action: ActionKey; ok: boolean; command: string; exitCode: number | null; timedOut: boolean; truncated: boolean; ms: number; output: string
  branch?: string; entries?: Entry[]; diagnostics?: Diagnostic[]; hidden?: number; more?: number
}

const CONTROL = { 'X-Studio': 'control', 'Content-Type': 'application/json', Accept: 'application/json' }
export const OUTPUT_LINES = 5000 // 터미널에 그리는 줄 상한

export function isResult(v: unknown): v is Result {
  const r = v as Result
  return !!r && ACTIONS.some(a => a.key === r.action) && typeof r.ok === 'boolean' && typeof r.output === 'string' &&
    typeof r.command === 'string' && typeof r.ms === 'number' && (r.exitCode === null || typeof r.exitCode === 'number')
}

/** 출력 줄을 색 구분용 클래스로 분류한다. 내용은 그대로 텍스트로만 그린다. */
export function lineClass(action: ActionKey, line: string): string {
  if (action === 'diff') {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) return 'dt-meta'
    if (line.startsWith('@@')) return 'dt-hunk'
    if (line.startsWith('+')) return 'dt-add'
    if (line.startsWith('-')) return 'dt-del'
    return ''
  }
  if (action === 'diagnostics') return /\berror TS\d+/.test(line) ? 'dt-err' : /\bwarning TS\d+/.test(line) ? 'dt-warn' : ''
  if (action === 'status') return line.startsWith('##') ? 'dt-meta' : /^\?\?/.test(line) ? 'dt-new' : /^.?D|^D/.test(line) ? 'dt-del' : ''
  if (action === 'test') return /\b(?:fail(?:ed|ure)?|not ok|error)\b/i.test(line) ? 'dt-err' : /\b(?:pass(?:ed)?|ok)\b/i.test(line) ? 'dt-ok' : ''
  return ''
}

export function summary(r: Result): string {
  const sec = (r.ms / 1000).toFixed(1) + '초'
  const parts = [r.ok ? '성공' : r.timedOut ? '시간 초과' : r.truncated ? '출력 한도 초과' : r.exitCode === null ? '실행 안 됨' : `종료 코드 ${r.exitCode}`, sec]
  if (r.diagnostics) parts.push(`진단 ${r.diagnostics.length}${r.more ? '+' : ''}`)
  if (r.entries) parts.push(`변경 ${r.entries.length}${r.more ? '+' : ''}`)
  if (r.hidden) parts.push(`숨김 ${r.hidden}`)
  return parts.join(' · ')
}

export function clip(text: string, limit = OUTPUT_LINES): { lines: string[]; clipped: number } {
  const lines = text.split('\n')
  return lines.length > limit ? { lines: lines.slice(0, limit), clipped: lines.length - limit } : { lines, clipped: 0 }
}

async function readError(res: Response) {
  try {
    const body = (await res.json()) as { error?: unknown }
    return typeof body.error === 'string' ? `${body.error} (${res.status})` : `요청 실패 (${res.status})`
  } catch { return `요청 실패 (${res.status})` }
}

export default function DevTools() {
  const [running, setRunning] = useState<ActionKey | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')

  const run = useCallback(async (action: ActionKey) => {
    if (running) return
    setRunning(action)
    setError('')
    try {
      const res = await fetch('/v1/dev-tools', { method: 'POST', headers: CONTROL, body: JSON.stringify({ action }) })
      if (!res.ok) throw new Error(await readError(res))
      const body: unknown = await res.json()
      if (!isResult(body) || body.action !== action) throw new Error('서버 응답 형식이 올바르지 않습니다')
      setResult(body)
    } catch (e) {
      setError((e as Error).message || '요청 실패')
    } finally {
      setRunning(null)
    }
  }, [running])

  const view = result ? clip(result.output) : null

  return (
    <section className="ed dt" aria-label="개발 도구">
      <header className="dt-head">
        <div>
          <h3>개발 도구</h3>
          <p className="ed-count">로컬 소유자 전용 · 정해진 명령만 실행 · 임의 셸 없음</p>
        </div>
        <div className="ed-actions" role="toolbar" aria-label="개발 도구 작업">
          {ACTIONS.map(a => (
            <button
              key={a.key}
              type="button"
              className={result?.action === a.key ? 'ed-btn is-on' : 'ed-btn'}
              disabled={running !== null}
              aria-busy={running === a.key}
              onClick={() => void run(a.key)}
            >
              {running === a.key ? '실행 중…' : a.label}
            </button>
          ))}
        </div>
      </header>

      {error && (
        <div className="ed-msg ed-msg-err" role="alert">
          <span>{error}</span>
          <button type="button" className="ed-x" aria-label="닫기" onClick={() => setError('')}>×</button>
        </div>
      )}

      <div className="dt-term" aria-live="polite">
        {!result && !running && <p className="ed-muted ed-pad">작업을 선택하면 결과가 여기에 표시됩니다.</p>}
        {running && !result && <p className="ed-muted ed-pad">실행 중…</p>}
        {result && view && (
          <>
            <div className={result.ok ? 'dt-bar is-ok' : 'dt-bar is-fail'}>
              <code>$ {result.command || result.action}</code>
              <span>{summary(result)}</span>
            </div>
            {result.diagnostics && result.diagnostics.length > 0 && (
              <table className="dt-diag">
                <thead><tr><th>위치</th><th>종류</th><th>내용</th></tr></thead>
                <tbody>
                  {result.diagnostics.map((d, i) => (
                    <tr key={i} className={d.severity === 'error' ? 'dt-err' : 'dt-warn'}>
                      <td><code>{d.file || '(프로젝트)'}{d.line ? `:${d.line}:${d.col}` : ''}</code></td>
                      <td>{d.code}</td>
                      <td>{d.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <pre className="dt-out">
              {view.lines.map((line, i) => <div key={i} className={lineClass(result.action, line) || undefined}>{line || ' '}</div>)}
              {view.clipped > 0 && <div className="dt-meta">… {view.clipped}줄 더 있음 (표시 한도)</div>}
            </pre>
          </>
        )}
      </div>
    </section>
  )
}
