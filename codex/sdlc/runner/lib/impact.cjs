'use strict'
// Local lexical candidates, not a language server. No source text leaves this module.
const fs = require('node:fs')
const path = require('node:path')
const { git, AcxError } = require('./util.cjs')
const { secretPath, ambiguousPath } = require('./exporter.cjs')
const testPath = /(^|\/)(__tests__|tests?|specs?)\/|(^|\/)test_|[._](test|spec)\./i
const source = /\.(?:[cm]?[jt]sx?|py)$/i
// Extended (impact-only) languages. Detection keeps the default JS/TS/Python + package.json inventory.
const java = /\.java$/i
const jsp = /\.jspf?$/i
const xml = /\.xml$/i
const javaTest = /(?:Tests?|IT)\.java$/
const excludedDir = /(^|\/)(\.git|\.acx|\.sdlc|\.claude|\.codex|node_modules|dist|vendor|build)\//i
const excludedExtended = /(^|\/)target\//i
const NAMESPACE = /<mapper\b[^>]*?\bnamespace\s*=\s*["']([^"']+)["']/
const STATEMENT = /<(select|insert|update|delete|sql|resultMap)\b[^>]*?\bid\s*=\s*["']([^"']+)["']/

function isTest(file) { return testPath.test(file) || javaTest.test(file) }

function inventory(root, base, opts) {
  if (!/^[a-f0-9]{7,64}$/i.test(base)) throw new AcxError('expected a base commit hash', 2)
  if (opts !== undefined && (opts === null || typeof opts !== 'object')) throw new AcxError('inventory options must be an object', 2)
  const extended = opts?.extended === true
  const kindOf = file => source.test(file) ? 'script'
    : !extended ? null : java.test(file) ? 'java' : jsp.test(file) ? 'jsp' : xml.test(file) ? 'xml' : null
  const excluded = file => excludedDir.test(file) || (extended && excludedExtended.test(file))
  const names = (...args) => git(root, args).split('\0').filter(Boolean)
  const tracked = names('ls-files', '-z')
  const added = names('ls-files', '-z', '--others', '--exclude-standard')
  const changed = new Set([...names('diff', '--no-renames', '--name-only', '-z', base, '--'), ...added])
  const files = new Map()
  const skipped = []
  let total = 0
  const real = fs.realpathSync(root)
  for (const file of new Set([...tracked, ...added])) {
    if (!kindOf(file) && !/(^|\/)package\.json$/.test(file)) continue
    if (ambiguousPath(file) || excluded(file) || secretPath(file)) continue
    const f = path.join(real, file)
    const stat = fs.lstatSync(f, { throwIfNoEntry: false })
    if (!stat?.isFile() || fs.realpathSync(f) !== f || stat.size > 524288 || total + stat.size > 33554432) {
      skipped.push(file)
      continue
    }
    total += stat.size
    const text = fs.readFileSync(f, 'utf8')
    if (text.includes('\0')) { skipped.push(file); continue }
    // Only MyBatis mapper XML is analysed; other XML is read for this check and dropped.
    if (kindOf(file) === 'xml' && !NAMESPACE.test(text)) { if (changed.has(file)) files.set(file, text); continue }
    files.set(file, text)
  }
  const skippedSet = new Set(skipped)
  const lines = new Map()
  const deleted = []
  const gaps = new Map()
  const unsupported = []
  const analyzed = []
  let withheld = 0
  const fresh = new Set(added)
  for (const file of changed) {
    // Sensitive, internal, generated or unreadable-by-name paths are counted, never named.
    if (ambiguousPath(file) || secretPath(file) || excluded(file)) { withheld++; continue }
    if (skippedSet.has(file)) continue
    const kind = kindOf(file)
    if (!kind) { unsupported.push(file); continue }
    if (isTest(file)) { analyzed.push(file); continue }
    let diff = null
    const readDiff = () => (diff ??= git(root, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', base, '--', file]))
    if (kind === 'xml') {
      const text = files.get(file) ?? (fresh.has(file) ? '' : readDiff())
      if (!NAMESPACE.test(text)) { files.delete(file); unsupported.push(file); continue }
    }
    const touched = new Set()
    if (fresh.has(file)) {
      if (!files.has(file)) continue
      files.get(file).split('\n').forEach((_, i) => touched.add(i))
    } else {
      readDiff()
      for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
        // A deletion-only hunk has no new lines. Keep the seam for mapper
        // ownership, without mutating an unchanged line in detection.
        if (kind === 'xml' && m[4] === '0') {
          if (!gaps.has(file)) gaps.set(file, [])
          gaps.get(file).push(Number(m[3]))
        }
        for (let i = 0; i < Number(m[4] ?? 1); i++) touched.add(Number(m[3]) - 1 + i)
      }
      const ns = kind === 'xml' ? NAMESPACE.exec(files.get(file) || diff)?.[1] : null
      for (const line of diff.split('\n')) if (line.startsWith('-') && !line.startsWith('---')) {
        if (kind === 'xml') {
          const id = STATEMENT.exec(line)?.[2]
          if (ns && id) deleted.push({ file, symbol: qualify(ns, id), kind: 'mapper' })
          continue
        }
        const symbol = definitionFor(file, line.slice(1))
        if (symbol) deleted.push(kind === 'java' ? { file, symbol, kind: 'java' } : { file, symbol })
      }
    }
    analyzed.push(file)
    if (files.has(file)) lines.set(file, touched)
  }
  return { files, changed, lines, deleted, gaps, skipped, unsupported, analyzed, withheld }
}

function definition(line) {
  return /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|def|class)\s+([\w$]+)/.exec(line)?.[1] ||
    /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/.exec(line)?.[1]
}
const JAVA_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'throw', 'throws', 'else', 'case', 'do', 'try',
  'synchronized', 'assert', 'yield', 'super', 'this', 'instanceof', 'import', 'package'])
function javaDefinition(line) {
  const t = line.replace(/^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)+/, '')
  const type = /^\s*(?:(?:public|protected|private|static|final|abstract|sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([\w$]+)/.exec(t)
  if (type) return type[1]
  const m = /^\s*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]*>\s*)?([\w$][\w$.]*(?:<[^()]*>)?(?:\[\])*)\s+([\w$]+)\s*\(/.exec(t)
  if (!m || JAVA_WORDS.has(m[1]) || JAVA_WORDS.has(m[2])) return undefined
  return m[2]
}
// JSP/JSPF definitions are the JavaScript functions in their script blocks.
function definitionFor(file, line) { return java.test(file) ? javaDefinition(line) : definition(line) }
function qualify(ns, id) { return id.includes('.') ? id : `${ns}.${id}` }
function families(file) { return source.test(file) ? ['script'] : java.test(file) ? ['jvm'] : jsp.test(file) ? ['script', 'jvm'] : [] }
const definitionFamily = file => (java.test(file) ? 'jvm' : 'script')

function lineIndex(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return off => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1 }
    return lo
  }
}
function parseMapper(text) {
  const ns = NAMESPACE.exec(text)?.[1]
  if (!ns) return null
  const lineAt = lineIndex(text)
  const ranges = []
  for (const m of text.matchAll(/<(select|insert|update|delete|sql|resultMap)\b([^>]*?)(\/?)>/g)) {
    const id = /\bid\s*=\s*["']([^"']+)["']/.exec(m[2])?.[1]
    if (!id) continue
    let end = m.index + m[0].length
    if (!m[3]) { const close = text.indexOf(`</${m[1]}`, end); end = close < 0 ? text.length : close }
    ranges.push({ full: qualify(ns, id), start: lineAt(m.index), end: lineAt(end) })
  }
  const inside = i => ranges.filter(r => r.start <= i && i <= r.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]
  const refs = []
  for (const m of text.matchAll(/<include\b[^>]*?\brefid\s*=\s*["']([^"']+)["']|\bresultMap\s*=\s*["']([^"']+)["']/g)) {
    const line = lineAt(m.index)
    refs.push({ target: qualify(ns, m[1] || m[2]), line, owner: inside(line)?.full || null })
  }
  return { ns, inside, refs }
}

const INCLUDE = /<%@\s*include\s+file\s*=\s*["']([^"']+)["']|<jsp:include\b[^>]*?\bpage\s*=\s*["']([^"']+)["']|<c:import\b[^>]*?\burl\s*=\s*["']([^"']+)["']/g
const CALL_SKIP = new Set(['if', 'while', 'for', 'switch', 'catch', 'require', 'return', 'new', 'super', 'this', 'synchronized', 'throw', 'assert'])

function impact(root, base, opts) {
  const extended = opts?.extended !== false
  const { files, changed, lines, deleted, gaps, skipped, unsupported = [], analyzed = [], withheld = 0 } = inventory(root, base, { extended })
  const reverse = new Map()
  const literals = new Map()
  const types = new Map()
  const includes = []
  const mapperRefs = new Map()
  const unresolved = []
  const seeds = new Map()
  const seed = (file, symbol, kind) => seeds.set(JSON.stringify([kind || '', file, symbol]), kind ? { file, symbol, kind } : { file, symbol })
  const add = (map, key, ref) => { if (!map.has(key)) map.set(key, []); map.get(key).push(ref) }
  for (const { file, symbol, kind } of deleted) seed(file, symbol, kind)
  for (const [file, text] of files) {
    if (xml.test(file)) {
      if (isTest(file)) continue
      const mapper = parseMapper(text)
      if (!mapper) continue
      for (const r of mapper.refs) add(mapperRefs, r.target, { file, line: r.line + 1, caller: r.owner, test: false, next: r.owner && { t: 'mapper', name: r.owner } })
      const touched = lines.get(file)
      for (const gap of gaps.get(file) || []) {
        const owner = mapper.inside(gap - 1)
        if (owner && owner === mapper.inside(gap)) seed(file, owner.full, 'mapper')
        else if (!deleted.some(d => d.file === file) && !unresolved.includes(file)) unresolved.push(file)
      }
      if (touched?.size) {
        let outside = false
        for (const i of touched) { const r = mapper.inside(i); if (r) seed(file, r.full, 'mapper'); else outside = true }
        if (outside && !unresolved.includes(file)) unresolved.push(file)
      }
      continue
    }
    const fam = families(file)
    if (!fam.length) continue
    const test = isTest(file)
    const jvmText = java.test(file) || jsp.test(file)
    if (java.test(file)) {
      const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(text)?.[1]
      const name = /\b(?:interface|class)\s+([\w$]+)/.exec(text)?.[1]
      if (name) types.set(pkg ? `${pkg}.${name}` : name, file)
    }
    let owner
    text.split('\n').forEach((line, i) => {
      const def = definitionFor(file, line)
      if (def) owner = def
      if (lines.get(file)?.has(i) && owner && !test) seed(file, owner, java.test(file) ? 'java' : undefined)
      for (const [, name] of line.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (name === def || CALL_SKIP.has(name)) continue
        add(reverse, name, { file, line: i + 1, caller: owner || null, test, fam })
      }
      if (!jvmText) return
      for (const [, lit] of line.matchAll(/"([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)"/g)) {
        add(literals, lit, { file, line: i + 1, caller: owner || null, test, fam })
      }
      if (jsp.test(file)) for (const m of line.matchAll(INCLUDE)) includes.push({ from: file, target: m[1] || m[2] || m[3], line: i + 1, test })
    })
  }
  for (const file of analyzed) if (jsp.test(file) && !isTest(file)) seed(file, file, 'page')

  // JSP include graph: included page -> includers. Dynamic targets (EL, scriptlets) are not followed.
  const pages = [...files.keys()].filter(f => jsp.test(f))
  const pageRefs = new Map()
  for (const inc of includes) {
    const t = inc.target.split('?')[0]
    if (/[<$%{\\]/.test(t)) continue
    let targets
    if (t.startsWith('/')) {
      const tail = t.replace(/^\/+/, '')
      targets = pages.filter(f => f === tail || f.endsWith('/' + tail))
    } else {
      const p = path.posix.normalize(path.posix.join(path.posix.dirname(inc.from), t))
      targets = p.startsWith('..') ? [] : pages.filter(f => f === p)
    }
    for (const target of targets) add(pageRefs, target, { file: inc.from, line: inc.line, caller: null, test: inc.test })
  }

  const mentions = new Map()
  const mentionsType = (file, simple) => {
    const key = `${file}\0${simple}`
    if (!mentions.has(key)) mentions.set(key, new RegExp(`(?<![\\w$])${simple.replace(/\$/g, '\\$')}(?![\\w$])`).test(files.get(file) || ''))
    return mentions.get(key)
  }
  function refsOf(node) {
    if (node.t === 'sym') return (reverse.get(node.name) || []).filter(r => r.fam.includes(node.fam))
    if (node.t === 'page') return pageRefs.get(node.name) || []
    const dot = node.name.lastIndexOf('.')
    const ns = node.name.slice(0, dot)
    const id = node.name.slice(dot + 1)
    const simple = ns.slice(ns.lastIndexOf('.') + 1)
    const out = [...(mapperRefs.get(node.name) || [])]
    for (const key of new Set([node.name, `${simple}.${id}`])) out.push(...(literals.get(key) || []))
    const iface = types.get(ns)
    if (iface && /^[\w$]+$/.test(simple)) {
      for (const r of reverse.get(id) || []) {
        if (r.fam.includes('jvm') && r.file !== iface && mentionsType(r.file, simple)) out.push(r)
      }
    }
    const seen = new Set()
    return out.filter(r => { const k = `${r.file}:${r.line}:${r.caller}`; return !seen.has(k) && seen.add(k) })
  }
  const start = item => item.kind === 'page' ? { t: 'page', name: item.file }
    : item.kind === 'mapper' ? { t: 'mapper', name: item.symbol }
      : { t: 'sym', name: item.symbol, fam: item.kind === 'java' ? 'jvm' : 'script' }
  const nodeKey = n => `${n.t}:${n.fam || ''}:${n.name}`

  let truncated = false
  const symbols = []
  for (const item of seeds.values()) {
    if (symbols.length >= 250) { truncated = true; break }
    const queue = [start(item)]
    const seen = new Set(queue.map(nodeKey))
    const push = n => { const k = nodeKey(n); if (!seen.has(k)) { seen.add(k); queue.push(n) } }
    const callers = []
    const tests = new Set()
    for (const node of queue) {
      for (const ref of refsOf(node)) {
        if (callers.length + tests.size >= 300) { truncated = true; break }
        if (ref.test) { tests.add(ref.file); continue }
        callers.push({ file: ref.file, line: ref.line, caller: ref.caller, test: ref.test, calls: node.name })
        if (ref.next) push(ref.next)
        else if (ref.caller) push({ t: 'sym', name: ref.caller, fam: definitionFamily(ref.file) })
        else if (jsp.test(ref.file)) push({ t: 'page', name: ref.file })
      }
    }
    symbols.push({ ...item, callers, tests: [...tests] })
  }
  const complete = !unsupported.length && !skipped.length && !withheld && !unresolved.length && !truncated
  const status = symbols.length ? 'candidates'
    : !analyzed.length && complete ? 'unchanged'
      : complete ? 'none' : 'incomplete'
  return {
    base, method: 'lexical', truncated, symbols, changedSources: [...lines.keys()], skipped,
    status, complete, analyzed, unsupported, unresolved, withheld,
  }
}
module.exports = { inventory, impact, testPath }
