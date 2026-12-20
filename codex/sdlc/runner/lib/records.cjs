'use strict'
// Local only. Never include these records in model input or in tracked artifacts.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { AcxError, gitPath, readJson } = require('./util.cjs')

function check(ok, message) { if (!ok) throw new AcxError(message, 2) }
function folder(root, kind) {
  const base = gitPath(root, 'acx')
  for (const dir of [base, path.join(base, kind)]) {
    try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    check(fs.lstatSync(dir).isDirectory(), 'local store must be a directory, not a link')
  }
  return path.join(base, kind)
}

function memory(root, [action, key], opt, time = Date.now()) {
  check(['put', 'get', 'list', 'delete', 'purge'].includes(action), 'unknown memory command')
  const valid = k => typeof k === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(k)
  if (!['list', 'purge'].includes(action)) check(valid(key), 'invalid memory key')
  const dir = folder(root, 'memory')
  const file = k => path.join(dir, 'note-' + k + '.json')
  const names = fs.readdirSync(dir)
  let orphaned = 0
  if (action === 'purge') {
    for (const name of names) {
      const m = /^note-[a-z0-9][a-z0-9_-]{0,63}\.json\.(\d+)\.\d+\.tmp$/.exec(name)
      if (!m) continue
      try { process.kill(Number(m[1]), 0) } catch (e) {
        if (e.code === 'ESRCH') { fs.unlinkSync(path.join(dir, name)); orphaned++ }
      }
    }
  }
  const keys = names.map(n => /^note-(.+)\.json$/.exec(n)?.[1]).filter(valid)
  const invalid = []
  const active = []
  let expired = 0
  for (const k of keys) {
    const f = file(k)
    if (action === 'delete' && k === key) { fs.unlinkSync(f); return { deleted: true } }
    let row
    try {
      const stat = fs.lstatSync(f)
      if (stat.isFile() && stat.size <= 32768) row = readJson(f)
    } catch { /* malformed or unreadable notes are retained for explicit deletion */ }
    if (!row || row.key !== k || !Number.isSafeInteger(row.expiresAt) || typeof row.text !== 'string') {
      if (k === key && (action === 'get' || action === 'put')) throw new AcxError('invalid memory record: ' + k + '; inspect or delete it first', 2)
      invalid.push(k)
      continue
    }
    if (row.expiresAt <= time) { fs.unlinkSync(f); expired++; continue }
    if (action === 'get' && key === k) return row
    active.push({ key: k, expiresAt: row.expiresAt })
  }
  if (action === 'list') return { active, invalid }
  if (action === 'purge') return { expired, orphaned, invalid }
  if (action === 'delete') return { deleted: false }
  if (action === 'get') return { found: false }
  const days = Number(opt.days ?? 30)
  check(Number.isInteger(days) && days >= 1 && days <= 365, 'days must be 1..365')
  check(typeof opt.text === 'string' && opt.text.trim() && Buffer.byteLength(opt.text) <= 4096, 'provide --text (1..4096 bytes)')
  const expiresAt = time + days * 86400000
  const tmp = file(key) + '.' + process.pid + '.' + Date.now() + '.tmp'
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, JSON.stringify({ key, expiresAt, text: opt.text })) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file(key))
  } finally { fs.rmSync(tmp, { force: true }) }
  return { key, expiresAt }
}

const dimensions = ['host', 'profile', 'rubric']
function validDimension(key, value) {
  return typeof value === 'string' && (key === 'host' ? ['claude','codex','cli'].includes(value)
    : /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value))
}

function benchmark(root, [action], opt) {
  check(['record', 'compare'].includes(action) && opt.input, 'benchmark record|compare --input FILE')
  const context = {}
  for (const k of dimensions) {
    if (opt[k] === undefined) continue
    check(validDimension(k, opt[k]), 'invalid --' + k)
    context[k] = opt[k]
  }
  if (opt.cost !== undefined) {
    check(action === 'record' && typeof opt.cost === 'string' && /^\d+(?:\.\d+)?$/.test(opt.cost) &&
      Number.isFinite(Number(opt.cost)), 'provide a nonnegative --cost in USD when recording')
    context.costUSD = Number(opt.cost)
  }
  const input = crypto.createHash('sha256').update(fs.readFileSync(path.resolve(opt.input))).digest('hex')
  const dir = folder(root, 'benchmarks')
  const f = path.join(dir, input + '.jsonl')
  const stat = fs.lstatSync(f, { throwIfNoEntry: false })
  check(!stat || stat.isFile(), 'invalid benchmark file')
  if (action === 'record') {
    const model = opt.model?.trim()
    const version = opt.version?.trim()
    const score = Number(opt.score)
    check([model, version].every(v => typeof v === 'string' && v.trim() && v.length <= 128), 'provide --model and --version')
    check(opt.score?.trim() && Number.isFinite(score) && score >= 0 && score <= 100, 'score must be 0..100')
    const row = { model, version, score, ...context, at: new Date().toISOString() }
    // Separate a new observation from any torn final record.
    let prefix = ''
    if (stat?.size) {
      const fd = fs.openSync(f, 'r')
      const last = Buffer.alloc(1)
      try { fs.readSync(fd, last, 0, 1, stat.size - 1) } finally { fs.closeSync(fd) }
      if (last[0] !== 10) prefix = '\n'
    }
    fs.appendFileSync(f, prefix + JSON.stringify(row) + '\n', { mode: 0o600 })
    return { input, ...row }
  }
  const groups = new Map()
  let invalidRows = 0
  for (const line of stat ? fs.readFileSync(f, 'utf8').trimEnd().split('\n') : []) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { invalidRows++; continue }
    const { model, version, score } = row ?? {}
    if (![model, version].every(v => typeof v === 'string' && v.trim() && v.length <= 128) ||
        !Number.isFinite(score) || score < 0 || score > 100) { invalidRows++; continue }
    if ((opt.model && opt.model.trim() !== model) || (opt.version && opt.version.trim() !== version)) continue
    if (dimensions.some(k => row[k] !== undefined && !validDimension(k, row[k])) ||
        (row.costUSD !== undefined && (!Number.isFinite(row.costUSD) || row.costUSD < 0))) {
      invalidRows++
      continue
    }
    if (dimensions.some(k => context[k] !== undefined && row[k] !== context[k])) continue
    const key = JSON.stringify([model, version, ...dimensions.map(k => row[k])])
    if (!groups.has(key)) groups.set(key, { model, version, count: 0, mean: 0, min: 100, max: 0 })
    const g = groups.get(key)
    for (const k of dimensions) if (row[k] !== undefined) g[k] = row[k]
    // Preserve the legacy result shape when no observation includes cost or context.
    if (row.costUSD !== undefined || dimensions.some(k => row[k] !== undefined) || g.cost) {
      g.cost ??= { known: 0, unknown: g.count, totalUSD: 0, meanUSD: null }
      if (row.costUSD === undefined) g.cost.unknown++
      else {
        g.cost.totalUSD += row.costUSD
        g.cost.meanUSD = g.cost.totalUSD / ++g.cost.known
      }
    }
    g.mean += (score - g.mean) / ++g.count
    g.min = Math.min(g.min, score)
    g.max = Math.max(g.max, score)
  }
  return { input, invalidRows, groups: [...groups.values()] }
}

module.exports = { memory, benchmark, folder }
