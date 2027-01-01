'use strict'
// Call ledger and cost meter (design D5 "ledger protection", 10.3 meter.cjs absorbed).
// The ledger of record is `git rev-parse --git-path acx/calls.jsonl` (outside the working tree, written only here);
// .sdlc/<slug>/run/calls.jsonl is a copy for reading. Every row carries the hash of the row before it (a hash chain) and
// the service's request id. A call is two rows: "reserve" (written before the call starts, with the full per-call limit
// charged) and "done" (cost, request id, output hash). A broken chain, or a copy that differs from the ledger, lowers the
// votes it backs to "cross review (unverified)".
// Threat model: a model at work in the working tree must not forge or edit the record. A user who edits .git/ on purpose
// is out of scope.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { AcxError, gitPath, now } = require('./util.cjs')

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const GENESIS = '0'.repeat(64)
const STALE_MS = 15 * 60 * 1000  // adapters time out at 10 minutes

function file(root) { return gitPath(root, 'acx/calls.jsonl') }
function copyFile(root, slug) { return path.join(root, '.sdlc', slug, 'run', 'calls.jsonl') }

function readLines(p) {
  if (!fs.existsSync(p)) return []
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim())
}

function rows(root) {
  return readLines(file(root)).map((l) => { try { return JSON.parse(l) } catch { return { broken: l } } })
}

function append(root, row) {
  const p = file(root)
  const lines = readLines(p)
  let prev = GENESIS
  if (lines.length) { try { prev = JSON.parse(lines[lines.length - 1]).hash || GENESIS } catch { prev = GENESIS } }
  const body = Object.assign({ seq: lines.length + 1, prev }, row)
  delete body.hash
  const full = Object.assign({}, body, { hash: sha(prev + JSON.stringify(body)) })
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.appendFileSync(p, JSON.stringify(full) + '\n')
  if (row.slug) writeCopy(root, row.slug)
  return full
}

function writeCopy(root, slug) {
  const dir = path.join(root, '.sdlc', slug)
  if (!fs.existsSync(dir)) return
  const mine = readLines(file(root)).filter((l) => { try { return JSON.parse(l).slug === slug } catch { return false } })
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true })
  fs.writeFileSync(copyFile(root, slug), mine.length ? mine.join('\n') + '\n' : '')
}

// The calls of one run (slug) merged: {callId -> {reserve, done}}.
function calls(all, slug) {
  const m = new Map()
  for (const r of all) {
    if (!r.callId || (slug && r.slug !== slug)) continue
    const c = m.get(r.callId) || {}
    c[r.phase] = r
    m.set(r.callId, c)
  }
  return m
}

// Dollars left in this run (policy.totalUSD is per run). A call without a known cost counts at its full limit.
function balance(all, slug, policy) {
  if (!(policy && policy.totalUSD > 0)) return 0
  let left = Math.round(policy.totalUSD * 1e6)
  for (const c of calls(all, slug).values()) {
    const usd = c.done && Number.isFinite(c.done.usd) && c.done.usd >= 0 ? c.done.usd : (c.reserve ? c.reserve.limit : 0)
    left -= Math.ceil((usd || 0) * 1e6 - 1e-8)
  }
  return Math.max(0, left) / 1e6
}

function reserve(root, o) { return reserveOne(root, o) }

function reservePair(root, pair) {
  const [a,b] = pair
  if (pair.length !== 2 || a.slug !== b.slug || a.policy !== b.policy || a.adapter === b.adapter) throw Error('Invalid pair')
  const cost = Math.ceil(a.policy.perCallUSD * 1e6 - 1e-8)
  if (!(cost > 0) || balance(rows(root), a.slug, a.policy) < cost * 2 / 1e6) throw Error('Insufficient pair budget')
  const first = reserveOne(root, a)
  return [first, reserveOne(root, b, first.callId)]
}

function reserveOne(root, o, partner) {
  const pol = o.policy || {}
  if (!(pol.perCallUSD > 0) || !(pol.totalUSD > 0)) throw new AcxError('no dollar limit: no external call', 2)
  let all = rows(root)
  // A reservation without its "done" row: the process died during the call. Past the adapter timeout it is closed as
  // ABANDONED (charged at its full limit, like any call without a reported cost); a younger one may still be running.
  const pending = [...calls(all, o.slug).values()].filter((c) => c.reserve && !c.done)
  for (const c of pending) {
    if (partner && partner === c.reserve.callId) continue
    if (Date.now() - Date.parse(c.reserve.at) > STALE_MS) complete(root, c.reserve, { ok: false, failure: 'ABANDONED' })
    else throw new AcxError(`an earlier external call is still running (${c.reserve.callId}, started ${c.reserve.at})`, 2)
  }
  if (pending.length) all = rows(root)
  const left = balance(all, o.slug, pol)
  if (left < pol.perCallUSD) throw new AcxError(`dollar limit reached for this run: ${left} left, ${pol.perCallUSD} needed per call`, 2)
  return append(root, { phase: 'reserve', callId: crypto.randomUUID(), slug: o.slug, step: o.step, purpose: o.purpose, adapter: o.adapter, model: o.model || null, binary: o.binary || null, at: now(), limit: pol.perCallUSD, inputHash: o.inputHash, inputBytes: o.inputBytes, masked: o.masked || 0, excluded: o.excluded || [] })
}

function complete(root, reserved, o) {
  return append(root, { phase: 'done', callId: reserved.callId, slug: reserved.slug, step: reserved.step, adapter: reserved.adapter, at: now(), ok: !!o.ok, failure: o.failure || null, requestId: o.requestId || null, session: o.session || null, model: o.model || reserved.model || null, usd: Number.isFinite(o.usd) ? o.usd : null, usdSource: Number.isFinite(o.usd) ? (o.usdSource || 'reported') : null, overLimit: Number.isFinite(o.usd) ? o.usd > reserved.limit : false, outputHash: o.outputHash || null, metrics: o.metrics || null, durationMs: o.durationMs })
}

// The chain over the whole ledger, and the run's copy against it.
function verify(root, slug) {
  const problems = []
  const lines = readLines(file(root))
  let prev = GENESIS
  lines.forEach((l, i) => {
    let r
    try { r = JSON.parse(l) } catch { problems.push(`row ${i + 1}: not JSON`); prev = null; return }
    const body = Object.assign({}, r)
    delete body.hash
    if (r.prev !== prev) problems.push(`row ${i + 1}: chain broken (prev does not match)`)
    if (sha(r.prev + JSON.stringify(body)) !== r.hash) problems.push(`row ${i + 1}: hash does not match its content`)
    if (r.seq !== i + 1) problems.push(`row ${i + 1}: sequence ${r.seq}`)
    prev = r.hash
  })
  if (slug) {
    const want = lines.filter((l) => { try { return JSON.parse(l).slug === slug } catch { return false } })
    const have = readLines(copyFile(root, slug))
    if (have.join('\n') !== want.join('\n')) problems.push(`.sdlc/${slug}/run/calls.jsonl differs from the ledger`)
  }
  return { ok: problems.length === 0, problems }
}

function usage(all, slug) {
  const groups = new Map()
  for (const { reserve, done } of calls(all, slug).values()) {
    const row = done || reserve
    if (!row) continue
    const { adapter, step } = row
    const key = JSON.stringify([adapter, step])
    if (!groups.has(key)) groups.set(key, { adapter, step, calls: 0, inputBytes: 0, inputTokens: 0, outputTokens: 0, unknownTokens: 0, knownUSD: 0, unknownCost: 0 })
    const group = groups.get(key)
    group.calls++
    group.inputBytes += reserve?.inputBytes || 0
    const m = done?.metrics
    if (Number.isFinite(m?.input) && Number.isFinite(m?.output)) {
      group.inputTokens += m.input
      group.outputTokens += m.output
    } else group.unknownTokens++
    if (Number.isFinite(done?.usd)) group.knownUSD = Math.round((group.knownUSD + done.usd) * 1e6) / 1e6
    else group.unknownCost++
  }
  return [...groups.values()]
}

// Acquire once per public mutation, including budget checks and both reservations.
// Never guess that a crashed owner's lock is safe to steal.
function serialized(fn) {
  return function (root, ...args) {
    const lock = file(root) + '.writer'
    fs.mkdirSync(path.dirname(lock), { recursive: true })
    const wait = new Int32Array(new SharedArrayBuffer(4))
    for (let retry = 0; ; retry++) {
      try { fs.mkdirSync(lock); break } catch (err) {
        if (err.code !== 'EEXIST' || retry >= 500) throw err
        Atomics.wait(wait, 0, 0, 20)
      }
    }
    try { return fn(root, ...args) } finally { fs.rmdirSync(lock) }
  }
}
module.exports = { file, rows, calls, balance, verify, sha, usage,
  append: serialized(append), reservePair: serialized(reservePair), reserve: serialized(reserve),
  complete: serialized(complete), writeCopy: serialized(writeCopy) }
