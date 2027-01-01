'use strict'
// Local terminal dashboard over every run in .sdlc/ (read only). snapshot(root) gathers plain data; render(snapshot) turns
// it into text safe to print: no control characters or escape sequences from run files reach the terminal, free text is
// cut short and secret-looking values are masked. Malformed state or ledger rows are reported, never thrown.
const fs = require('node:fs')
const path = require('node:path')

const STAGES = ['analysis', 'design', 'implement', 'test', 'review', 'report', 'done']
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_FILE = 8 * 1024 * 1024
const SECRET = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:bearer|token|password|passwd|pwd|secret|api[_-]?key)\s*[:=]\s*\S+/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/g,
]

function stagesList() {
  try {
    const s = require('./transitions.cjs').constants().stages
    if (Array.isArray(s) && s.length && s.every((x) => typeof x === 'string')) return s
  } catch { /* fall back */ }
  return STAGES
}

// Text from run files: masked, single line, printable only, bounded.
function clean(v, max = 80) {
  if (v === null || v === undefined) return ''
  let s = String(v)
  s = s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
  for (const r of SECRET) s = s.replace(r, '[masked]')
  s = s.replace(/\s+/g, ' ').trim()
  if (s.length > max) s = s.slice(0, Math.max(0, max - 1)) + '\u2026'
  return s
}

function readText(p) {
  try {
    const st = fs.lstatSync(p)
    if (!st.isFile() || st.size > MAX_FILE) return null
    return fs.readFileSync(p, 'utf8')
  } catch { return null }
}

function jsonl(text) {
  const out = { rows: [], broken: 0 }
  if (!text) return out
  for (const l of text.split('\n')) {
    if (!l.trim()) continue
    try {
      const r = JSON.parse(l)
      if (r && typeof r === 'object' && !Array.isArray(r)) out.rows.push(r)
      else out.broken++
    } catch { out.broken++ }
  }
  return out
}

// The ledger of record (outside the working tree); null when git is unavailable or the file is absent.
function recordRows(root) {
  try {
    const p = require('./ledger.cjs').file(root)
    const text = readText(p)
    return text === null ? null : jsonl(text)
  } catch { return null }
}

const num = (x) => typeof x === 'number' && Number.isFinite(x)
const round6 = (x) => Math.round(x * 1e6) / 1e6
const time = (x) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : null)

function costs(rows) {
  const m = new Map()
  for (const r of rows) {
    if (typeof r.callId !== 'string' || (r.phase !== 'reserve' && r.phase !== 'done')) continue
    const c = m.get(r.callId) || {}
    c[r.phase] = r
    m.set(r.callId, c)
  }
  const o = { calls: 0, done: 0, pending: 0, failed: 0, knownUSD: 0, unknownCost: 0, pendingUSD: 0, overLimit: 0 }
  for (const { reserve, done } of m.values()) {
    o.calls++
    if (!done) {
      o.pending++
      if (num(reserve?.limit) && reserve.limit > 0) o.pendingUSD += reserve.limit
      continue
    }
    o.done++
    if (done.ok !== true) o.failed++
    if (done.overLimit === true) o.overLimit++
    if (num(done.usd) && done.usd >= 0) o.knownUSD += done.usd
    else o.unknownCost++
  }
  o.knownUSD = round6(o.knownUSD)
  o.pendingUSD = round6(o.pendingUSD)
  return o
}

function runOf(root, slug, stages, record) {
  const dir = path.join(root, '.sdlc', slug)
  const run = { slug, stage: null, stageIndex: -1, stages: stages.length, revision: null, request: '', updatedAt: null, last: null, problems: [], cost: null, ledger: 'none' }
  const text = readText(path.join(dir, 'state.json'))
  let st = null
  if (text === null) run.problems.push('state.json missing or unreadable')
  else {
    try { st = JSON.parse(text) } catch { run.problems.push('state.json is not JSON') }
    if (st !== null && (typeof st !== 'object' || Array.isArray(st))) { run.problems.push('state.json is not an object'); st = null }
  }
  if (st) {
    if (typeof st.stage === 'string' && stages.includes(st.stage)) {
      run.stage = st.stage
      run.stageIndex = stages.indexOf(st.stage)
    } else run.problems.push('unknown stage')
    if (Number.isInteger(st.revision) && st.revision > 0) run.revision = st.revision
    run.request = clean(st.request, 200)
    const hist = Array.isArray(st.history) ? st.history.filter((h) => h && typeof h === 'object') : []
    run.failedSteps = hist.filter(h => h.type === 'step' && (h.status === 'error' || h.gate === 'fail' ||
      h.recoveryConflict || h.failed?.length || ['review.exhausted', 'implement.blocked'].includes(h.transition))).length
    if(process.env.ACX_REVIEW_HISTORY==='1'){
      run.events = hist.slice(-64).map(h=>({
        at:time(h.at),
        kind:['approve','reject','rewind','step','start','handoff'].includes(h.type)?h.type:'other',
        stage:['analysis','design','tasks','implement','review','test','done'].includes(h.step)?h.step:'other',
        outcome:h.status==='error'||h.gate==='fail'||h.failed?.length||h.recoveryConflict?'error':h.status==='ok'||h.status==='success'?'ok':'recorded'
      })).filter(e=>e.at)
      run.truncated = hist.length>64
    }
    const h = hist[hist.length - 1]
    if (h) {
      run.last = { type: clean(h.type, 20) || null, step: clean(h.step, 20) || null, status: clean(h.status, 20) || null, at: time(h.at) }
      run.updatedAt = run.last.at
    }
    if (!run.updatedAt) for (let i = hist.length - 1; i >= 0 && !run.updatedAt; i--) run.updatedAt = time(hist[i].at)
  }
  let rows = null
  if (record) {
    rows = record.rows.filter((r) => r.slug === slug)
    run.ledger = 'record'
  } else {
    const copy = readText(path.join(dir, 'run', 'calls.jsonl'))
    if (copy !== null) {
      const parsed = jsonl(copy)
      rows = parsed.rows.filter((r) => r.slug === undefined || r.slug === slug)
      if (parsed.broken) run.problems.push(`${parsed.broken} unreadable ledger row(s)`)
      run.ledger = 'copy'
    }
  }
  run.cost = costs(rows || [])
  return run
}

function snapshot(root, opts = {}) {
  const at = opts.now ? new Date(opts.now).toISOString() : new Date().toISOString()
  const out = { at, root: clean(path.basename(path.resolve(root)), 60), runs: [], totals: null, problems: [] }
  const base = path.join(root, '.sdlc')
  let names = []
  try {
    if (fs.lstatSync(base).isDirectory()) names = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch { /* no runs */ }
  const skipped = names.filter((n) => !SLUG.test(n)).length
  if (skipped) out.problems.push(`${skipped} run folder(s) with unusual names skipped`)
  names = names.filter((n) => SLUG.test(n)).sort()
  const record = opts.ledger === false ? null : recordRows(root)
  if (record?.broken) out.problems.push(`${record.broken} unreadable row(s) in the call ledger`)
  const stages = stagesList()
  for (const slug of names) {
    try { out.runs.push(runOf(root, slug, stages, record)) } catch (e) { out.runs.push({ slug, stage: null, stageIndex: -1, stages: stages.length, revision: null, request: '', updatedAt: null, last: null, problems: ['could not read: ' + clean(e && e.message, 60)], cost: costs([]), ledger: 'none' }) }
  }
  out.runs.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.slug.localeCompare(b.slug))
  const t = { runs: out.runs.length, failedSteps: 0, active: 0, done: 0, broken: 0, calls: 0, pending: 0, failed: 0, knownUSD: 0, unknownCost: 0, pendingUSD: 0 }
  for (const r of out.runs) {
    if (r.stage === 'done') t.done++
    else if (r.stage) t.active++
    t.failedSteps += r.failedSteps || 0
    if (r.problems.length) t.broken++
    for (const k of ['calls', 'pending', 'failed', 'knownUSD', 'unknownCost', 'pendingUSD']) t[k] += r.cost[k]
  }
  t.knownUSD = round6(t.knownUSD)
  t.pendingUSD = round6(t.pendingUSD)
  out.totals = t
  return out
}

function usd(x) { return '$' + (num(x) ? x : 0).toFixed(x > 0 && x < 0.01 ? 4 : 2) }

function bar(i, n, width = 14) {
  if (!(n > 0) || i < 0) return '[' + '?'.repeat(width) + ']'
  const fill = Math.round(((i + 1) / n) * width)
  return '[' + '#'.repeat(fill) + '.'.repeat(width - fill) + ']'
}

function pad(s, n) { s = String(s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length) }

function render(snap, opts = {}) {
  const width = Math.max(60, Math.min(200, Number(opts.width) || 100))
  const lines = []
  const s = snap && typeof snap === 'object' ? snap : {}
  const runs = Array.isArray(s.runs) ? s.runs : []
  const t = s.totals && typeof s.totals === 'object' ? s.totals : {}
  const n = (x) => (num(x) ? x : 0)
  lines.push(`acx dashboard  ${clean(s.root, 40)}  ${clean(s.at, 30)}`)
  lines.push(`runs ${n(t.runs)} (active ${n(t.active)}, done ${n(t.done)}, problems ${n(t.broken)})  calls ${n(t.calls)}  pending ${n(t.pending)}  failed ${n(t.failed)}`)
  lines.push(`cost known ${usd(n(t.knownUSD))}  unknown ${n(t.unknownCost)} call(s)  reserved by pending ${usd(n(t.pendingUSD))}`)
  lines.push(`failed steps ${n(t.failedSteps)}`)
  lines.push('-'.repeat(width))
  if (!runs.length) lines.push('no runs in .sdlc/')
  for (const r0 of runs) {
    const r = r0 && typeof r0 === 'object' ? r0 : {}
    const c = r.cost && typeof r.cost === 'object' ? r.cost : {}
    const total = Number.isInteger(r.stages) && r.stages > 0 ? r.stages : STAGES.length
    const idx = Number.isInteger(r.stageIndex) ? r.stageIndex : -1
    const stage = clean(r.stage, 12) || '?'
    const prog = idx >= 0 ? `${idx + 1}/${total}` : `?/${total}`
    const rev = Number.isInteger(r.revision) ? ` r${r.revision}` : ''
    lines.push(`${pad(clean(r.slug, 28) || '?', 28)} ${bar(idx, total)} ${pad(stage + rev, 14)} ${pad(prog, 5)} ${clean(r.updatedAt, 24)}`)
    const last = r.last && typeof r.last === 'object' ? [clean(r.last.type, 20), clean(r.last.step, 20), clean(r.last.status, 20)].filter(Boolean).join(' ') : ''
    const cost = `calls ${n(c.calls)}  pending ${n(c.pending)}  failed ${n(c.failed)}  known ${usd(n(c.knownUSD))}  unknown ${n(c.unknownCost)}` +
      (n(c.pendingUSD) ? `  reserved ${usd(n(c.pendingUSD))}` : '') + (n(c.overLimit) ? `  over-limit ${n(c.overLimit)}` : '') +
      (r.ledger === 'copy' ? '  (run copy)' : '')
    lines.push('  ' + cost)
    if (r.failedSteps) lines.push(`  failed steps ${n(r.failedSteps)}`)
    if (last) lines.push('  last: ' + last)
    if (r.request) lines.push('  ' + clean(r.request, width - 2))
    for (const p of Array.isArray(r.problems) ? r.problems.slice(0, 5) : []) lines.push('  ! ' + clean(p, width - 4))
  }
  for (const p of Array.isArray(s.problems) ? s.problems.slice(0, 5) : []) lines.push('! ' + clean(p, width - 2))
  // Every piece was cleaned above; keep the padding and only bound the line.
  return lines.map((l) => (l.length > width ? l.slice(0, width - 1) + '\u2026' : l)).join('\n') + '\n'
}

module.exports = { snapshot, render, clean }
