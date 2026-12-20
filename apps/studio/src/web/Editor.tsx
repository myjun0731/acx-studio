import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type UIEvent } from 'react'
import './Editor.css'

const lf=(s:string)=>s.replace(/\r\n/g,'\n')
const originalEol=(original:string,s:string)=>original.includes('\r\n') ? s.replace(/\n/g,'\r\n') : s
type Doc = { path: string; text: string; revision: string; base: string }
type DiffLine = { kind: ' ' | '+' | '-'; text: string }
type Tab = { doc: Doc; text: string; conflict: boolean }

const CONTROL = { 'X-Studio': 'control', 'Content-Type': 'application/json', Accept: 'application/json' }
const DIFF_LIMIT = 4_000_000 // LCS 셀 상한 (줄 수 곱)
export const MAX_TABS = 12 // 열린 버퍼 상한 (메모리 보호)
const TREE_ROW_LIMIT = 3000 // 한 번에 그리는 트리 행 상한
export const SEARCH_LIMIT = 10_000 // 파일 내 검색 결과 상한
export const HL_MAX_CHARS = 300_000 // 구문 강조 파일 크기 상한
export const HL_MAX_LINES = 8_000
export const HL_MAX_LINE = 4_000 // 이보다 긴 줄은 강조하지 않음

function isDoc(v: unknown): v is Doc {
  const d = v as Doc
  return !!d && typeof d.path === 'string' && typeof d.text === 'string' && typeof d.revision === 'string' && typeof d.base === 'string'
}

const isDirty = (t: Tab) => t.text !== lf(t.doc.text)
const isMixed = (raw: string) => /\r(?!\n)/.test(raw) || (raw.includes('\r\n') && /(^|[^\r])\n/.test(raw))
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1)

async function readError(res: Response, fallback: string) {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown }
    const msg = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : ''
    return `${fallback} (${res.status}${msg ? `: ${msg}` : ''})`
  } catch {
    return `${fallback} (${res.status})`
  }
}

export function lineDiff(a: string, b: string): DiffLine[] | null {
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

/* ── 폴더 트리 ─────────────────────────────────────────── */

export type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] }
export type TreeRow = { node: TreeNode; depth: number }

export function buildTree(files: string[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] }
  const dirs = new Map<string, TreeNode>([['', root]])
  for (const f of files) {
    const parts = f.split('/').filter(Boolean)
    if (parts.length === 0) continue
    let parent = root
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/')
      let d = dirs.get(p)
      if (!d) {
        d = { name: parts[i], path: p, dir: true, children: [] }
        dirs.set(p, d)
        parent.children.push(d)
      }
      parent = d
    }
    parent.children.push({ name: parts[parts.length - 1], path: parts.join('/'), dir: false, children: [] })
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
    for (const c of n.children) if (c.dir) sort(c)
  }
  sort(root)
  return root
}

/** 펼친 폴더만 따라 보이는 행을 만든다. openAll이면 모든 폴더를 펼친다. */
export function visibleRows(root: TreeNode, expanded: ReadonlySet<string>, openAll = false, limit = TREE_ROW_LIMIT): { rows: TreeRow[]; truncated: boolean } {
  const rows: TreeRow[] = []
  let truncated = false
  const walk = (n: TreeNode, depth: number) => {
    for (const c of n.children) {
      if (rows.length >= limit) { truncated = true; return }
      rows.push({ node: c, depth })
      if (c.dir && (openAll || expanded.has(c.path))) walk(c, depth + 1)
    }
  }
  walk(root, 0)
  return { rows, truncated }
}

export function ancestors(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

/* ── 파일 내 검색 (리터럴 일치만, 정규식 미사용) ──────────── */

export function findMatches(text: string, query: string, caseSensitive = false, limit = SEARCH_LIMIT): number[] {
  if (!query) return []
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  // toLowerCase가 길이를 바꾸면 위치가 어긋나므로 그런 경우 대소문자 구분으로 처리
  const fold = !caseSensitive && hay.length === text.length && needle.length === query.length
  const h = fold ? hay : text
  const q = fold ? needle : query
  const out: number[] = []
  let i = h.indexOf(q)
  while (i !== -1 && out.length < limit) {
    out.push(i)
    i = h.indexOf(q, i + Math.max(q.length, 1))
  }
  return out
}

/* ── 구문 강조 (선형 스캐너, HTML 주입 없음) ──────────────── */

export type TokKind = 'kw' | 'str' | 'num' | 'com' | 'lit' | 'txt'
export type Tok = { k: TokKind; v: string }
type Lang = { id: string; line: string[]; hashLine?: boolean; block?: [string, string]; quotes: string; kw: ReadonlySet<string>; lit: ReadonlySet<string> }

const words = (s: string) => new Set(s.split(' '))
const JS_KW = words('as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of private protected public readonly return set static super switch this throw try type typeof var void while with yield satisfies keyof declare abstract')
const JS_LIT = words('true false null undefined NaN Infinity')
const PY_KW = words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self')
const PY_LIT = words('True False None')
const SH_KW = words('if then else elif fi for while until do done case esac function in return local export set unset echo exit break continue param foreach')
const C_KW = words('abstract assert break case catch class const continue default do else enum extends final finally for func go goto if implements import interface let match mod mut new package private protected public pub return static struct super switch this throw throws try type use var void while fn impl trait where val fun object int long short byte char float double boolean bool string')
const C_LIT = words('true false null nil None')
const NONE = new Set<string>()

const LANGS: Record<string, Lang> = {
  js: { id: 'JavaScript/TypeScript', line: ['//'], block: ['/*', '*/'], quotes: '\'"`', kw: JS_KW, lit: JS_LIT },
  json: { id: 'JSON', line: [], quotes: '"', kw: NONE, lit: words('true false null') },
  css: { id: 'CSS', line: [], block: ['/*', '*/'], quotes: '\'"', kw: NONE, lit: words('important inherit initial unset none auto') },
  py: { id: 'Python', line: [], hashLine: true, quotes: '\'"', kw: PY_KW, lit: PY_LIT },
  sh: { id: 'Shell', line: [], hashLine: true, quotes: '\'"', kw: SH_KW, lit: words('true false') },
  yaml: { id: 'YAML/TOML', line: [], hashLine: true, quotes: '\'"', kw: NONE, lit: words('true false null yes no on off') },
  c: { id: 'C 계열', line: ['//'], block: ['/*', '*/'], quotes: '\'"`', kw: C_KW, lit: C_LIT },
}
const EXT: Record<string, keyof typeof LANGS> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js',
  json: 'json', jsonc: 'js', css: 'css', scss: 'css', less: 'css',
  py: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', ps1: 'sh',
  yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml',
  java: 'c', kt: 'c', go: 'c', rs: 'c', c: 'c', h: 'c', cpp: 'c', hpp: 'c', cs: 'c', swift: 'c',
}

export function langOf(path: string): Lang | null {
  const name = baseName(path).toLowerCase()
  const dot = name.lastIndexOf('.')
  if (dot < 0) return name === 'dockerfile' || name === 'makefile' ? LANGS.sh : null
  const key = EXT[name.slice(dot + 1)]
  return key ? LANGS[key] : null
}

const isIdStart = (c: string) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$'
const isDigit = (c: string) => c >= '0' && c <= '9'
const isIdPart = (c: string) => isIdStart(c) || isDigit(c)

/** 한 줄을 토큰으로 나눈다. inBlock은 여러 줄 주석이 이어지는지 여부. */
export function tokenizeLine(line: string, lang: Lang, inBlock = false): { toks: Tok[]; inBlock: boolean } {
  const toks: Tok[] = []
  const push = (k: TokKind, v: string) => {
    if (!v) return
    const last = toks[toks.length - 1]
    if (last && last.k === k) last.v += v
    else toks.push({ k, v })
  }
  let i = 0
  const n = line.length
  if (inBlock && lang.block) {
    const end = line.indexOf(lang.block[1])
    if (end < 0) return { toks: [{ k: 'com', v: line }], inBlock: true }
    push('com', line.slice(0, end + lang.block[1].length))
    i = end + lang.block[1].length
  }
  while (i < n) {
    const c = line[i]
    if (lang.block && line.startsWith(lang.block[0], i)) {
      const end = line.indexOf(lang.block[1], i + lang.block[0].length)
      if (end < 0) { push('com', line.slice(i)); return { toks, inBlock: true } }
      push('com', line.slice(i, end + lang.block[1].length))
      i = end + lang.block[1].length
      continue
    }
    if (lang.line.some(p => line.startsWith(p, i)) || (lang.hashLine && c === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t'))) {
      push('com', line.slice(i))
      break
    }
    if (lang.quotes.includes(c)) {
      let j = i + 1
      while (j < n && line[j] !== c) j += line[j] === '\\' ? 2 : 1
      j = Math.min(j + 1, n)
      push('str', line.slice(i, j))
      i = j
      continue
    }
    if (isDigit(c) && (i === 0 || !isIdPart(line[i - 1]))) {
      let j = i + 1
      while (j < n && (isIdPart(line[j]) || line[j] === '.')) j++
      push('num', line.slice(i, j))
      i = j
      continue
    }
    if (isIdStart(c)) {
      let j = i + 1
      while (j < n && isIdPart(line[j])) j++
      const w = line.slice(i, j)
      push(lang.kw.has(w) ? 'kw' : lang.lit.has(w) ? 'lit' : 'txt', w)
      i = j
      continue
    }
    push('txt', c)
    i++
  }
  return { toks, inBlock: false }
}

/** 파일 전체 토큰. 상한을 넘으면 null(강조 끔). */
export function highlight(text: string, lang: Lang | null): Tok[][] | null {
  if (!lang || text.length > HL_MAX_CHARS) return null
  const lines = text.split('\n')
  if (lines.length > HL_MAX_LINES) return null
  let inBlock = false
  return lines.map((l): Tok[] => {
    if (l.length > HL_MAX_LINE) return [{ k: 'txt', v: l }]
    const r = tokenizeLine(l, lang, inBlock)
    inBlock = r.inBlock
    return r.toks
  })
}

const HlLine = memo(function HlLine({ toks }: { toks: Tok[] }) {
  return <>{toks.map((t, i) => (t.k === 'txt' ? t.v : <span key={i} className={`tk-${t.k}`}>{t.v}</span>))}{'\n'}</>
}, (a, b) => a.toks.length === b.toks.length && a.toks.every((t, i) => t.k === b.toks[i].k && t.v === b.toks[i].v))

let measureCtx: CanvasRenderingContext2D | null = null
function charWidth(el: HTMLElement) {
  try {
    measureCtx ??= document.createElement('canvas').getContext('2d')
    if (!measureCtx) return 8
    measureCtx.font = getComputedStyle(el).font
    return measureCtx.measureText('0000000000').width / 10 || 8
  } catch { return 8 }
}

/* ── 컴포넌트 ─────────────────────────────────────────── */

export default function Editor() {
  const [files, setFiles] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [showDiff, setShowDiff] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [matchIdx, setMatchIdx] = useState(0)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const hlRef = useRef<HTMLPreElement>(null)
  const marksRef = useRef<HTMLPreElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const pendingSel = useRef<number | null>(null)

  const tab = tabs.find(t => t.doc.path === active) ?? null
  const doc = tab?.doc ?? null
  const text = tab?.text ?? ''
  const busy = busyPath !== null
  const dirty = !!tab && isDirty(tab)
  const mixed = !!doc && isMixed(doc.text)
  const conflict = !!tab?.conflict
  const anyDirty = tabs.some(isDirty)
  const dirtyCount = tabs.filter(isDirty).length

  const patchTab = useCallback((path: string, fn: (t: Tab) => Tab) => {
    setTabs(ts => ts.map(t => (t.doc.path === path ? fn(t) : t)))
  }, [])
  const setText = useCallback((v: string) => { if (active) patchTab(active, t => ({ ...t, text: v })) }, [active, patchTab])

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
    if (!anyDirty) return
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [anyDirty])

  useEffect(() => {
    if (pendingSel.current !== null && areaRef.current) {
      areaRef.current.selectionStart = areaRef.current.selectionEnd = pendingSel.current
      pendingSel.current = null
    }
  }, [text])

  // 탭 전환 시 스크롤 위치를 맨 위로 맞추고 레이어를 동기화
  useEffect(() => {
    const el = areaRef.current
    if (!el) return
    el.scrollTop = 0
    el.scrollLeft = 0
    syncLayers(el)
    setMatchIdx(0)
  }, [active])

  // 활성 파일이 트리에서 보이도록 상위 폴더를 펼침
  useEffect(() => {
    if (!active) return
    setExpanded(prev => {
      const need = ancestors(active).filter(a => !prev.has(a))
      if (need.length === 0) return prev
      const next = new Set(prev)
      for (const a of need) next.add(a)
      return next
    })
  }, [active])

  const open = useCallback(async (path: string, force = false) => {
    setNotice('')
    if (!force && tabs.some(t => t.doc.path === path)) { setActive(path); return }
    if (!force && tabs.length >= MAX_TABS) {
      setError(`탭은 최대 ${MAX_TABS}개까지 열 수 있습니다. 사용하지 않는 탭을 닫은 뒤 다시 여세요`)
      return
    }
    setBusyPath(path)
    try {
      const res = await fetch('/v1/editor', { method: 'POST', headers: CONTROL, body: JSON.stringify({ path }) })
      if (!res.ok) throw new Error(await readError(res, '파일을 열지 못했습니다'))
      const body: unknown = await res.json()
      if (!isDoc(body) || body.path !== path) throw new Error('서버 응답 형식이 올바르지 않습니다')
      const fresh: Tab = { doc: body, text: lf(body.text), conflict: false }
      setTabs(ts => (ts.some(t => t.doc.path === path) ? ts.map(t => (t.doc.path === path ? fresh : t)) : [...ts, fresh]))
      setActive(path)
      setError('')
    } catch (e) {
      setError((e as Error).message || '파일을 열지 못했습니다')
    } finally {
      setBusyPath(null)
    }
  }, [tabs])

  const close = (path: string) => {
    const t = tabs.find(x => x.doc.path === path)
    if (!t) return
    if (isDirty(t) && !window.confirm(`${baseName(path)}에 저장하지 않은 변경 사항이 있습니다. 버리고 탭을 닫을까요?`)) return
    const idx = tabs.indexOf(t)
    const rest = tabs.filter(x => x !== t)
    setTabs(rest)
    if (active === path) setActive(rest.length ? rest[Math.min(idx, rest.length - 1)].doc.path : null)
  }

  const save = useCallback(async () => {
    if (!tab || busy || !isDirty(tab) || isMixed(tab.doc.text)) return
    const { doc: d, text: sent } = tab
    setBusyPath(d.path)
    setNotice('')
    try {
      const res = await fetch('/v1/editor', {
        method: 'PUT',
        headers: CONTROL,
        body: JSON.stringify({ path: d.path, text: originalEol(d.text, sent), revision: d.revision }),
      })
      if (res.status === 409) {
        patchTab(d.path, t => ({ ...t, conflict: true }))
        throw new Error(`다른 곳에서 파일이 변경되었습니다. 다시 불러온 뒤 저장하세요 (${d.path})`)
      }
      if (!res.ok) throw new Error(await readError(res, '저장하지 못했습니다'))
      const body: unknown = await res.json()
      if (!isDoc(body) || body.path !== d.path) throw new Error('서버 응답 형식이 올바르지 않습니다')
      patchTab(d.path, t => ({ doc: body, text: t.text === sent ? lf(body.text) : t.text, conflict: false }))
      setError('')
      setNotice(`저장했습니다 · ${baseName(d.path)}`)
    } catch (e) {
      setError((e as Error).message || '저장하지 못했습니다')
    } finally {
      setBusyPath(null)
    }
  }, [tab, busy, patchTab])

  const reload = () => {
    if (!tab) return
    if (isDirty(tab) && !window.confirm('현재 편집 내용을 버리고 최신 내용을 불러올까요?')) return
    void open(tab.doc.path, true)
  }

  /* ── 검색 ── */
  const matches = useMemo(() => (searchOpen && tab ? findMatches(text, query, caseSensitive) : []), [searchOpen, tab, text, query, caseSensitive])
  const current = matches.length ? Math.min(matchIdx, matches.length - 1) : -1

  const revealMatch = useCallback((idx: number, focusArea = false) => {
    const el = areaRef.current
    if (!el || idx < 0 || idx >= matches.length) return
    const at = matches[idx]
    const before = text.slice(0, at)
    const line = before.split('\n').length - 1
    const col = at - (before.lastIndexOf('\n') + 1)
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20
    el.scrollTop = Math.max(0, line * lh - el.clientHeight / 2)
    const cw = charWidth(el)
    const x = col * cw
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - el.clientWidth / 3)
    el.setSelectionRange(at, at + query.length)
    if (focusArea) el.focus()
    syncLayers(el)
  }, [matches, text, query])

  useEffect(() => { if (searchOpen && current >= 0) revealMatch(current) }, [current, query, caseSensitive]) // eslint-disable-line react-hooks/exhaustive-deps

  const step = (d: 1 | -1) => {
    if (!matches.length) return
    setMatchIdx(((current < 0 ? 0 : current) + d + matches.length) % matches.length)
  }

  const openSearch = (fromArea?: HTMLTextAreaElement) => {
    if (fromArea) {
      const sel = fromArea.value.slice(fromArea.selectionStart, fromArea.selectionEnd)
      if (sel && !sel.includes('\n') && sel.length <= 200) setQuery(sel)
    }
    setSearchOpen(true)
    requestAnimationFrame(() => { searchRef.current?.focus(); searchRef.current?.select() })
  }
  const closeSearch = () => {
    setSearchOpen(false)
    if (current >= 0) revealMatch(current, true)
    else areaRef.current?.focus()
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
    else if (e.key === 'Escape') { e.preventDefault(); closeSearch() }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); e.currentTarget.select() }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(e.currentTarget); return }
    if (e.key === 'F3') { e.preventDefault(); if (searchOpen) step(e.shiftKey ? -1 : 1); else openSearch(e.currentTarget); return }
    if (e.key === 'Escape' && searchOpen) { e.preventDefault(); setSearchOpen(false); return }
    if (mixed) return
    if (mod && e.key.toLowerCase() === 's') {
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

  function syncLayers(el: HTMLTextAreaElement) {
    if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop
    for (const layer of [hlRef.current, marksRef.current]) {
      if (layer) { layer.scrollTop = el.scrollTop; layer.scrollLeft = el.scrollLeft }
    }
  }
  const onScroll = (e: UIEvent<HTMLTextAreaElement>) => syncLayers(e.currentTarget)

  /* ── 트리 ── */
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? files.filter(f => f.toLowerCase().includes(q)) : files
  }, [files, filter])
  const tree = useMemo(() => buildTree(shown), [shown])
  const filtering = filter.trim() !== ''
  const { rows, truncated } = useMemo(() => visibleRows(tree, expanded, filtering), [tree, expanded, filtering])

  const toggleDir = (p: string, force?: boolean) => setExpanded(prev => {
    const has = prev.has(p)
    const want = force ?? !has
    if (want === has) return prev
    const next = new Set(prev)
    if (want) next.add(p); else next.delete(p)
    return next
  })
  const collapseAll = () => setExpanded(new Set())

  /* ── 파생 값 ── */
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
  const lang = useMemo(() => (doc ? langOf(doc.path) : null), [doc])
  const hl = useMemo(() => (doc ? highlight(text, lang) : null), [doc, text, lang])
  const marks = useMemo(() => {
    if (!matches.length) return null
    const parts: ReactNode[] = []
    let pos = 0
    matches.forEach((m, i) => {
      parts.push(text.slice(pos, m))
      parts.push(<mark key={m} className={i === current ? 'is-current' : undefined}>{text.slice(m, m + query.length)}</mark>)
      pos = m + query.length
    })
    parts.push(text.slice(pos), '\n')
    return parts
  }, [matches, text, query, current])

  // 레이어가 다시 그려진 뒤에도 스크롤 위치를 맞춤
  useEffect(() => { if (areaRef.current) syncLayers(areaRef.current) }, [hl, marks])

  return (
    <section className="ed" aria-label="코드 편집기">
      <aside className="ed-side">
        <div className="ed-side-head">
          <h3>프로젝트 파일</h3>
          <div className="ed-side-tools">
            <button type="button" className="ed-btn ed-btn-sm" onClick={collapseAll} title="모든 폴더 접기" aria-label="모든 폴더 접기" disabled={filtering}>⊟</button>
            <button type="button" className="ed-btn ed-btn-sm" onClick={() => void loadFiles()} title="목록 새로 고침" aria-label="목록 새로 고침">↻</button>
          </div>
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
        <ul className="ed-tree" role="tree" aria-label="파일 트리">
          {rows.map(({ node, depth }) => {
            const pad = { paddingLeft: `${8 + depth * 14}px` }
            if (node.dir) {
              const isOpen = filtering || expanded.has(node.path)
              return (
                <li key={`d:${node.path}`} role="none">
                  <button
                    type="button"
                    role="treeitem"
                    aria-level={depth + 1}
                    aria-expanded={isOpen}
                    className="ed-node ed-dir"
                    style={pad}
                    title={node.path}
                    disabled={filtering}
                    onClick={() => toggleDir(node.path)}
                    onKeyDown={e => {
                      if (e.key === 'ArrowRight') { e.preventDefault(); toggleDir(node.path, true) }
                      else if (e.key === 'ArrowLeft') { e.preventDefault(); toggleDir(node.path, false) }
                    }}
                  >
                    <span className="ed-caret" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                    <span className="ed-node-name">{node.name}</span>
                  </button>
                </li>
              )
            }
            const isActive = active === node.path
            const openTab = tabs.find(t => t.doc.path === node.path)
            return (
              <li key={`f:${node.path}`} role="none">
                <button
                  type="button"
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-selected={isActive}
                  className={isActive ? 'ed-node ed-leaf is-active' : openTab ? 'ed-node ed-leaf is-open' : 'ed-node ed-leaf'}
                  style={pad}
                  onClick={() => void open(node.path)}
                  title={node.path}
                  disabled={busy}
                >
                  <span className="ed-caret" aria-hidden="true" />
                  <span className="ed-node-name">{node.name}</span>
                  {openTab && isDirty(openTab) && <span className="ed-dot-sm" aria-label="저장하지 않음">●</span>}
                </button>
              </li>
            )
          })}
          {shown.length === 0 && <li className="ed-empty" role="none">일치하는 파일이 없습니다</li>}
          {truncated && <li className="ed-empty" role="none">항목이 많아 {TREE_ROW_LIMIT}개까지만 표시합니다. 필터를 좁히거나 폴더를 접으세요</li>}
        </ul>
      </aside>

      <div className="ed-main">
        {tabs.length > 0 && (
          <div className="ed-tabs" role="tablist" aria-label="열린 파일">
            {tabs.map(t => {
              const on = t.doc.path === active
              const d = isDirty(t)
              return (
                <div key={t.doc.path} className={on ? 'ed-tab is-active' : 'ed-tab'} title={t.doc.path}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className="ed-tab-btn"
                    onClick={() => { setNotice(''); setActive(t.doc.path) }}
                    onAuxClick={e => { if (e.button === 1) { e.preventDefault(); close(t.doc.path) } }}
                  >
                    <span className="ed-tab-name">{baseName(t.doc.path)}</span>
                    {d && <span className="ed-dot-sm" aria-label="저장하지 않음">●</span>}
                    {t.conflict && <span className="ed-tab-warn" aria-label="충돌">!</span>}
                  </button>
                  <button
                    type="button"
                    className="ed-tab-x"
                    aria-label={`${baseName(t.doc.path)} 탭 닫기`}
                    title="탭 닫기"
                    disabled={busyPath === t.doc.path}
                    onClick={() => close(t.doc.path)}
                  >×</button>
                </div>
              )
            })}
          </div>
        )}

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
            <button type="button" className={searchOpen ? 'ed-btn is-on' : 'ed-btn'} disabled={!doc} onClick={() => (searchOpen ? closeSearch() : openSearch(areaRef.current ?? undefined))}>
              찾기 (Ctrl+F)
            </button>
            <button type="button" className={showDiff ? 'ed-btn is-on' : 'ed-btn'} disabled={!doc} onClick={() => setShowDiff(v => !v)}>
              HEAD 비교
            </button>
            <button type="button" className="ed-btn" disabled={!doc || busy} onClick={reload}>다시 불러오기</button>
            <button type="button" className="ed-btn ed-btn-primary" disabled={!dirty || busy || mixed} onClick={() => void save()}>
              {busy ? '처리 중…' : '저장 (Ctrl+S)'}
            </button>
          </div>
        </header>

        {searchOpen && doc && (
          <div className="ed-search" role="search" aria-label="파일 내 검색">
            <input
              ref={searchRef}
              className="ed-filter ed-search-input"
              type="text"
              placeholder="파일 내용에서 찾기"
              value={query}
              onChange={e => { setQuery(e.target.value); setMatchIdx(0) }}
              onKeyDown={onSearchKey}
              aria-label="찾을 내용"
              maxLength={500}
            />
            <button type="button" className={caseSensitive ? 'ed-btn ed-btn-sm is-on' : 'ed-btn ed-btn-sm'} aria-pressed={caseSensitive} title="대소문자 구분" aria-label="대소문자 구분" onClick={() => { setCaseSensitive(v => !v); setMatchIdx(0) }}>Aa</button>
            <span className="ed-search-count" aria-live="polite">
              {query ? (matches.length ? `${current + 1} / ${matches.length}${matches.length >= SEARCH_LIMIT ? '+' : ''}` : '결과 없음') : ''}
            </span>
            <button type="button" className="ed-btn ed-btn-sm" disabled={!matches.length} onClick={() => step(-1)} title="이전 (Shift+Enter)" aria-label="이전 결과">↑</button>
            <button type="button" className="ed-btn ed-btn-sm" disabled={!matches.length} onClick={() => step(1)} title="다음 (Enter)" aria-label="다음 결과">↓</button>
            <button type="button" className="ed-x" aria-label="검색 닫기" onClick={closeSearch}>×</button>
          </div>
        )}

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
            <div className={hl ? 'ed-stack has-hl' : 'ed-stack'}>
              {marks && <pre className="ed-layer ed-marks" ref={marksRef} aria-hidden="true">{marks}</pre>}
              {hl && (
                <pre className="ed-layer ed-hl" ref={hlRef} aria-hidden="true">
                  {hl.map((toks, i) => <HlLine key={i} toks={toks} />)}
                </pre>
              )}
              <textarea
                ref={areaRef}
                className="ed-area"
                value={text}
                onChange={e => setText(e.target.value)}
                onKeyDown={onKeyDown}
                readOnly={mixed}
                onScroll={onScroll}
                disabled={!doc || busyPath === active}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                wrap="off"
                aria-label="파일 내용"
              />
            </div>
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
          <span>{doc ? `${lineCount}줄 · ${lang ? (hl ? `구문 강조: ${lang.id}` : '구문 강조 꺼짐 (큰 파일)') : '일반 텍스트'}` : ''}</span>
          <span>{tabs.length ? `탭 ${tabs.length}/${MAX_TABS}${dirtyCount ? ` · 수정 ${dirtyCount}` : ''}` : ''}</span>
          <span>{doc ? `rev ${doc.revision.slice(0, 12)}` : ''}</span>
        </footer>
      </div>
    </section>
  )
}
