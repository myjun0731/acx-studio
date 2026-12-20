import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from 'react'
import './Editor.css'

const lf=(s:string)=>s.replace(/\r\n/g,'\n')
const originalEol=(original:string,s:string)=>original.includes('\r\n') ? s.replace(/\n/g,'\r\n') : s
type Doc = { path: string; text: string; revision: string; base: string }
type DiffLine = { kind: ' ' | '+' | '-'; text: string }

const CONTROL = { 'X-Studio': 'control', 'Content-Type': 'application/json', Accept: 'application/json' }
const DIFF_LIMIT = 4_000_000 // LCS 셀 상한 (줄 수 곱)

function isDoc(v: unknown): v is Doc {
  const d = v as Doc
  return !!d && typeof d.path === 'string' && typeof d.text === 'string' && typeof d.revision === 'string' && typeof d.base === 'string'
}

async function readError(res: Response, fallback: string) {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown }
    const msg = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : ''
    return `${fallback} (${res.status}${msg ? `: ${msg}` : ''})`
  } catch {
    return `${fallback} (${res.status})`
  }
}

function lineDiff(a: string, b: string): DiffLine[] | null {
  if (a === b) return []
  const x = a.split('\n')
  const y = b.split('\n')
  let s = 0
  while (s < x.length && s < y.length && x[s] === y[s]) s++
  let ex = x.length
  let ey = y.length
  while (ex > s && ey > s && x[ex - 1] === y[ey - 1]) { ex--; ey-- }
  const xs = x.slice(s, ex)
  const ys = y.slice(s, ey)
  const n = xs.length
  const m = ys.length
  if (n * m > DIFF_LIMIT || n+m>10000) return null
  const w = m + 1
  const t = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      t[i * w + j] = xs[i] === ys[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
  const out: DiffLine[] = []
  const ctx = Math.min(s, 3)
  for (let k = s - ctx; k < s; k++) out.push({ kind: ' ', text: x[k] })
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (xs[i] === ys[j]) { out.push({ kind: ' ', text: xs[i] }); i++; j++ }
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) out.push({ kind: '-', text: xs[i++] })
    else out.push({ kind: '+', text: ys[j++] })
  }
  while (i < n) out.push({ kind: '-', text: xs[i++] })
  while (j < m) out.push({ kind: '+', text: ys[j++] })
  for (let k = ex; k < Math.min(x.length, ex + 3); k++) out.push({ kind: ' ', text: x[k] })
  return out
}

export default function Editor() {
  const [files, setFiles] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [doc, setDoc] = useState<Doc | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const pendingSel = useRef<number | null>(null)

  const dirty = !!doc && text !== lf(doc.text)
  const mixed = !!doc && (/\r(?!\n)/.test(doc.text) || (doc.text.includes('\r\n') && /(^|[^\r])\n/.test(doc.text)))

  const loadFiles = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/v1/editor', { signal, cache: 'no-store', headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error(await readError(res, '파일 목록을 불러오지 못했습니다'))
      const body = (await res.json()) as { files?: unknown }
      const list = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === 'string') : []
      setFiles(list.sort((a, b) => a.localeCompare(b)))
      setError('')
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message || '파일 목록을 불러오지 못했습니다')
    }
  }, [])

  useEffect(() => {
    const ac = new AbortController()
    void loadFiles(ac.signal)
    return () => ac.abort()
  }, [loadFiles])

  useEffect(() => {
    if (!dirty) return
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [dirty])

  useEffect(() => {
    if (pendingSel.current !== null && areaRef.current) {
      areaRef.current.selectionStart = areaRef.current.selectionEnd = pendingSel.current
      pendingSel.current = null
    }
  }, [text])

  const open = useCallback(async (path: string, force = false) => {
    if (!force && doc?.path === path) return
    if (!force && dirty && !window.confirm('저장하지 않은 변경 사항이 있습니다. 버리고 다른 파일을 열까요?')) return
    setBusy(true)
    setNotice('')
    try {
      const res = await fetch('/v1/editor', { method: 'POST', headers: CONTROL, body: JSON.stringify({ path }) })
      if (!res.ok) throw new Error(await readError(res, '파일을 열지 못했습니다'))
      const body: unknown = await res.json()
      if (!isDoc(body)) throw new Error('서버 응답 형식이 올바르지 않습니다')
      setDoc(body)
      setText(lf(body.text))
      setConflict(false)
      setError('')
    } catch (e) {
      setError((e as Error).message || '파일을 열지 못했습니다')
    } finally {
      setBusy(false)
    }
  }, [doc?.path, dirty])

  const save = useCallback(async () => {
    if (!doc || busy || !dirty || mixed) return
    setBusy(true)
    setNotice('')
    try {
      const res = await fetch('/v1/editor', {
        method: 'PUT',
        headers: CONTROL,
        body: JSON.stringify({ path: doc.path, text:originalEol(doc.text,text), revision: doc.revision }),
      })
      if (res.status === 409) {
        setConflict(true)
        throw new Error('다른 곳에서 파일이 변경되었습니다. 다시 불러온 뒤 저장하세요')
      }
      if (!res.ok) throw new Error(await readError(res, '저장하지 못했습니다'))
      const body: unknown = await res.json()
      if (!isDoc(body) || body.path !== doc.path) throw new Error('서버 응답 형식이 올바르지 않습니다')
      setDoc(body)
      setText(prev => (prev === text ? lf(body.text) : prev))
      setConflict(false)
      setError('')
      setNotice('저장했습니다')
    } catch (e) {
      setError((e as Error).message || '저장하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }, [doc, busy, dirty, text, mixed])

  const reload = () => {
    if (!doc) return
    if (dirty && !window.confirm('현재 편집 내용을 버리고 최신 내용을 불러올까요?')) return
    void open(doc.path, true)
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void save()
      return
    }
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return
    e.preventDefault()
    const el = e.currentTarget
    const { selectionStart: s, selectionEnd: end, value } = el
    const lineStart = value.lastIndexOf('\n', s - 1) + 1
    if (!e.shiftKey && s === end) {
      setText(value.slice(0, s) + '  ' + value.slice(end))
      pendingSel.current = s + 2
      return
    }
    const block = value.slice(lineStart, end)
    const lines = block.split('\n')
    const next = e.shiftKey ? lines.map(l => l.replace(/^( {1,2}|\t)/, '')) : lines.map(l => '  ' + l)
    const joined = next.join('\n')
    setText(value.slice(0, lineStart) + joined + value.slice(end))
    pendingSel.current = lineStart + joined.length
  }

  const syncScroll = (e: UIEvent<HTMLTextAreaElement>) => {
    if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop
  }

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? files.filter(f => f.toLowerCase().includes(q)) : files
  }, [files, filter])

  const lineCount = useMemo(() => text.split('\n').length, [text])
  const gutter = useMemo(() => Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'), [lineCount])
  const diff = useMemo(() => (showDiff && doc ? lineDiff(lf(doc.base), text) : []), [showDiff, doc, text])
  const stats = useMemo(() => {
    if (!diff) return null
    let add = 0
    let del = 0
    for (const d of diff) { if (d.kind === '+') add++; else if (d.kind === '-') del++ }
    return { add, del }
  }, [diff])

  return (
    <section className="ed" aria-label="코드 편집기">
      <aside className="ed-side">
        <div className="ed-side-head">
          <h3>프로젝트 파일</h3>
          <button type="button" className="ed-btn ed-btn-sm" onClick={() => void loadFiles()} title="목록 새로 고침">↻</button>
        </div>
        <input
          className="ed-filter"
          type="search"
          placeholder="파일 이름으로 찾기"
          value={filter}
          onChange={e => setFilter(e.target.value)}
          aria-label="파일 필터"
        />
        <p className="ed-count">{shown.length} / {files.length}개 · git 추적 파일</p>
        <ul className="ed-files" role="listbox" aria-label="파일 목록">
          {shown.map(f => (
            <li key={f}>
              <button
                type="button"
                role="option"
                aria-selected={doc?.path === f}
                className={doc?.path === f ? 'ed-file is-active' : 'ed-file'}
                onClick={() => void open(f)}
                title={f}
                disabled={busy}
              >
                <span className="ed-file-name">{f.slice(f.lastIndexOf('/') + 1)}</span>
                <span className="ed-file-dir">{f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.'}</span>
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="ed-empty">일치하는 파일이 없습니다</li>}
        </ul>
      </aside>

      <div className="ed-main">
        <header className="ed-bar">
          <div className="ed-title">
            {doc ? (
              <>
                <code>{doc.path}</code>
                {dirty && <span className="ed-dot" title="저장하지 않음">● 수정됨</span>}
              </>
            ) : (
              <span className="ed-muted">왼쪽에서 파일을 선택하세요</span>
            )}
          </div>
          <div className="ed-actions">
            <button type="button" className={showDiff ? 'ed-btn is-on' : 'ed-btn'} disabled={!doc} onClick={() => setShowDiff(v => !v)}>
              HEAD 비교
            </button>
            <button type="button" className="ed-btn" disabled={!doc || busy} onClick={reload}>다시 불러오기</button>
            <button type="button" className="ed-btn ed-btn-primary" disabled={!dirty || busy || mixed} onClick={() => void save()}>
              {busy ? '처리 중…' : '저장 (Ctrl+S)'}
            </button>
          </div>
        </header>

        {error && (
          <div className={conflict ? 'ed-msg ed-msg-warn' : 'ed-msg ed-msg-err'} role="alert">
            <span>{error}</span>
            {conflict && <button type="button" className="ed-btn ed-btn-sm" onClick={reload}>최신 내용 불러오기</button>}
            <button type="button" className="ed-x" aria-label="닫기" onClick={() => setError('')}>×</button>
          </div>
        )}
        {mixed && <div className="ed-msg ed-msg-warn" role="status">원본의 줄바꿈 형식을 보존하기 위해 읽기 전용으로 열었습니다. 외부 편집기에서 LF 또는 CRLF로 통일한 뒤 다시 불러오세요.</div>}
        {notice && !error && <div className="ed-msg ed-msg-ok" role="status">{notice}</div>}

        <div className={showDiff && doc ? 'ed-body is-split' : 'ed-body'}>
          <div className="ed-code">
            <div className="ed-gutter" ref={gutterRef} aria-hidden="true">{gutter}</div>
            <textarea
              ref={areaRef}
              className="ed-area"
              value={text}
              onChange={e => setText(e.target.value)}
              onKeyDown={mixed ? undefined : onKeyDown}
              readOnly={mixed}
              onScroll={syncScroll}
              disabled={!doc || busy}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              wrap="off"
              aria-label="파일 내용"
            />
          </div>
          {showDiff && doc && (
            <div className="ed-diff" aria-label="HEAD 대비 변경">
              <div className="ed-diff-head">
                HEAD 대비 {stats ? <><b className="add">+{stats.add}</b> <b className="del">−{stats.del}</b></> : null}
              </div>
              {diff === null ? (
                <p className="ed-muted ed-pad">파일이 커서 비교를 표시하지 않습니다</p>
              ) : diff.length === 0 ? (
                <p className="ed-muted ed-pad">HEAD와 같습니다</p>
              ) : (
                <pre className="ed-diff-body">
                  {diff.map((d, i) => (
                    <div key={i} className={d.kind === '+' ? 'add' : d.kind === '-' ? 'del' : 'ctx'}>
                      <span className="sign">{d.kind}</span>{d.text || ' '}
                    </div>
                  ))}
                </pre>
              )}
            </div>
          )}
        </div>

        <footer className="ed-status">
          <span>{doc ? `${lineCount}줄` : ''}</span>
          <span>{doc ? `rev ${doc.revision.slice(0, 12)}` : ''}</span>
        </footer>
      </div>
    </section>
  )
}
