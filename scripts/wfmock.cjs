#!/usr/bin/env node
'use strict'
/*
wfmock: run a Workflow-tool script (plugins/<p>/workflows/<name>.js) under node with mocked runtime hooks.

The runtime globals `agent`, `workflow`, `phase`, `log`, `parallel`, `pipeline`, `args` and `budget` are replaced.
agent()/workflow() return recorded replies (a replies DIR) or, when no rule matches, a value synthesized from the
call's JSON schema. Every call is written to a trace; the trace can be recorded as a golden file and later compared
with a new run after applying a rename table (old plugin:name -> new plugin:name).

Usage
  node scripts/wfmock.cjs --workflow FILE [--args JSON|@FILE] [--replies DIR] [--missing a:b[,c:d]]...
                          [--inline] [--cap N] [--record OUT --commit SHA] [--compare GOLDEN [--renames FILE]]

  --workflow FILE   workflow script (repo-relative or absolute)
  --args            value of the `args` global: inline JSON or @file (default: undefined)
  --replies DIR     DIR/replies.json = {"rules": [RULE, ...]} (default: no rules, every reply synthesized)
  --missing NAME    agentType / workflow name that is "not installed": agent() throws
                    "agent type 'NAME' not found", workflow() throws "workflow 'NAME' not found" (repeatable, comma list)
  --cap N           agent() calls allowed in one run, children included (default 1000); call N+1 throws
                    "agent call limit N reached" (see Assumptions)
  --inline          run workflow('<plugin>:<name>') children from <repo>/plugins/<plugin>/workflows/<name>.js
                    instead of answering them from replies (one nesting level, as the runtime does)
  --record OUT      write the trace (golden) to OUT; --commit SHA is stored as source.commit
  --compare GOLDEN  compare (label, agentType, workflow, phase) of every call with GOLDEN after --renames
  --calls           add `calls` [{seq, type, label, agentType, workflow, phase, parent, reply}] to the output
  --prompts RE      add `prompts` to the output: {seq, label, prompt} for the agent calls whose label matches RE and
                    {seq, workflow, args} for the workflow calls whose name matches RE

RULE (first unexhausted match wins; every given matcher must match; regex matchers, null value matches as "")
  {"type": "agent"|"workflow", "label": RE, "agentType": RE, "workflow": RE, "phase": RE, "prompt": RE,
   "times": N,                       # consumed after N matches (default unlimited)
   "reply": VALUE,                   # agent with schema: deep-merged over the synthesized value unless "merge": false
   "null": true,                     # resolve to null (agent died / user skipped)
   "throw": "message"}               # reject with Error(message)
  An agent reply is validated against its schema (type, required, enum, bounds); a mismatch is a runner error.

Output: one JSON object on stdout (status, resultType, counts, result, compare). counts.maxInFlightPerPhase is the
largest number of agent() calls of one phase that were pending at the same time (a fan-out's width); counts.maxInFlight
is the same over the whole run (every phase and inline child together); counts.cap is the --cap in force. Exit 0 ok,
1 compare differs, 2 usage/input error, 3 the workflow threw or a reply violated its schema. No timestamps or absolute
paths are written.

Assumptions (observed runtime behaviour, not a documented contract; re-check them when the runtime changes)
  - A missing agentType makes agent() throw. The message wfmock uses, "agent type 'NAME' not found", follows the text
    seen in the runtime ("Agent type 'NAME' not found. Available agents: ..."); workflows that recognise it should match
    case-insensitively and on the "not found" part only, so both forms agree.
  - The runtime queues agent() calls above its concurrency limit (global, about min(16, CPU count - 2)) instead of
    failing them. wfmock runs every call at once, so maxInFlight / maxInFlightPerPhase measure the width the script
    asks for, not what the runtime runs at the same time. A cost estimate must apply the limit and --cap itself.
  - A run has an agent call limit (1000 by default); wfmock models it as a throw from the call over the limit, which a
    workflow sees like any other failed agent.
*/
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const REPO = path.resolve(__dirname, '..')
const TRACE_SCHEMA = 'wfmock.trace.v1'
const NAME_RE = /[a-z0-9][a-z0-9_-]*:[a-z0-9][a-z0-9_-]*/g

class UsageError extends Error {}
class ReplyError extends Error {}

// ------------------------------------------------------------------ cli

function parseArgv(argv) {
  const o = { missing: [], inline: false, prompts: null, calls: false, cap: 1000 }
  const need = (i, k) => { if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`); return argv[i + 1] }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    switch (k) {
      case '--workflow': o.workflow = need(i, k); i++; break
      case '--args': o.args = need(i, k); i++; break
      case '--replies': o.replies = need(i, k); i++; break
      case '--missing': o.missing.push(...need(i, k).split(',').map((s) => s.trim()).filter(Boolean)); i++; break
      case '--inline': o.inline = true; break
      case '--cap': {
        const v = need(i, k)
        if (!/^[1-9][0-9]*$/.test(v)) throw new UsageError('--cap needs a positive integer')
        o.cap = parseInt(v, 10); i++; break
      }
      case '--calls': o.calls = true; break
      case '--record': o.record = need(i, k); i++; break
      case '--commit': o.commit = need(i, k); i++; break
      case '--compare': o.compare = need(i, k); i++; break
      case '--renames': o.renames = need(i, k); i++; break
      case '--prompts':
        try { o.prompts = new RegExp(need(i, k)) } catch (e) { throw new UsageError(`--prompts: ${e.message}`) }
        i++; break
      case '-h': case '--help': o.help = true; break
      default: throw new UsageError(`unknown option ${k}`)
    }
  }
  if (!o.help && !o.workflow) throw new UsageError('--workflow is required')
  if (o.renames && !o.compare) throw new UsageError('--renames needs --compare')
  return o
}

const abs = (p) => (path.isAbsolute(p) ? p : path.join(process.cwd(), p))
const rel = (p) => {
  const r = path.relative(REPO, abs(p))
  return (r.startsWith('..') || path.isAbsolute(r)) ? path.basename(p) : r.split(path.sep).join('/')
}

function readJson(file, what) {
  let text
  try { text = fs.readFileSync(abs(file), 'utf8') } catch (e) { throw new UsageError(`cannot read ${what} ${rel(file)}: ${e.code || e.message}`) }
  try { return JSON.parse(text.replace(/^﻿/, '')) } catch (e) { throw new UsageError(`bad JSON in ${what} ${rel(file)}: ${e.message}`) }
}

function loadArgs(v) {
  if (v === undefined) return undefined
  if (v.startsWith('@')) return readJson(v.slice(1), 'args')
  try { return JSON.parse(v) } catch (e) { throw new UsageError(`--args is not JSON: ${e.message}`) }
}

function loadRules(dir) {
  if (!dir) return []
  const data = readJson(path.join(dir, 'replies.json'), 'replies')
  const rules = Array.isArray(data) ? data : data && data.rules
  if (!Array.isArray(rules)) throw new UsageError('replies.json needs a "rules" array')
  return rules.map((r, i) => {
    if (!r || typeof r !== 'object') throw new UsageError(`rule #${i} is not an object`)
    const m = {}
    for (const k of ['label', 'agentType', 'workflow', 'phase', 'prompt']) {
      if (r[k] !== undefined) {
        try { m[k] = new RegExp(String(r[k])) } catch (e) { throw new UsageError(`rule #${i} ${k}: ${e.message}`) }
      }
    }
    return { i: i, type: r.type || null, m: m, left: (typeof r.times === 'number') ? r.times : Infinity, raw: r }
  })
}

// ------------------------------------------------------------------ schema helpers

function synth(schema) {
  if (!schema || typeof schema !== 'object') return null
  if (Array.isArray(schema.enum) && schema.enum.length) return clone(schema.enum[0])
  const t = Array.isArray(schema.type) ? schema.type[0] : schema.type
  switch (t) {
    case 'object': {
      const o = {}
      for (const k of schema.required || []) o[k] = synth((schema.properties || {})[k])
      return o
    }
    case 'array': {
      const n = schema.minItems || 0
      const out = []
      for (let i = 0; i < n; i++) out.push(synth(schema.items))
      return out
    }
    case 'string': return 'mock'
    case 'integer': case 'number': return (typeof schema.minimum === 'number') ? schema.minimum : 0
    case 'boolean': return false
    default: return null
  }
}

function validate(v, s, at, errs) {
  if (!s || typeof s !== 'object') return errs
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
    errs.push(`${at}: ${JSON.stringify(v)} not in enum`)
    return errs
  }
  const t = Array.isArray(s.type) ? s.type : (s.type ? [s.type] : [])
  const typeOk = (x) => {
    switch (x) {
      case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v)
      case 'array': return Array.isArray(v)
      case 'string': return typeof v === 'string'
      case 'integer': return Number.isInteger(v)
      case 'number': return typeof v === 'number' && isFinite(v)
      case 'boolean': return typeof v === 'boolean'
      case 'null': return v === null
      default: return true
    }
  }
  if (t.length && !t.some(typeOk)) { errs.push(`${at}: expected ${t.join('|')}`); return errs }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) errs.push(`${at}: < minimum ${s.minimum}`)
    if (typeof s.maximum === 'number' && v > s.maximum) errs.push(`${at}: > maximum ${s.maximum}`)
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`)
    v.forEach((x, i) => validate(x, s.items, `${at}[${i}]`, errs))
  } else if (v !== null && typeof v === 'object') {
    for (const k of s.required || []) if (!(k in v)) errs.push(`${at}.${k}: required`)
    const props = s.properties || {}
    for (const k of Object.keys(v)) if (props[k]) validate(v[k], props[k], `${at}.${k}`, errs)
  }
  return errs
}

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)) }

function merge(base, over) {
  if (over === null || typeof over !== 'object' || Array.isArray(over) || base === null || typeof base !== 'object' || Array.isArray(base)) return clone(over)
  const out = Object.assign({}, base)
  for (const k of Object.keys(over)) out[k] = merge(base[k], over[k])
  return out
}

// ------------------------------------------------------------------ runtime

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const PARAMS = ['agent', 'workflow', 'phase', 'log', 'parallel', 'pipeline', 'args', 'budget', 'Date', 'Math']

// Same restriction as the runtime: Date.now(), argless new Date() and Math.random() throw (they would break resume).
const MockMath = Object.create(Math)
MockMath.random = () => { throw new Error('Math.random() is not available in workflow scripts') }
function makeDate() {
  const D = function (...a) {
    if (!new.target) throw new Error('Date() is not available in workflow scripts')
    if (!a.length) throw new Error('new Date() without arguments is not available in workflow scripts')
    return new Date(...a)
  }
  D.now = () => { throw new Error('Date.now() is not available in workflow scripts') }
  D.UTC = Date.UTC
  D.parse = Date.parse
  D.prototype = Date.prototype
  return D
}

function compile(file) {
  let src
  try { src = fs.readFileSync(file, 'utf8') } catch (e) { throw new UsageError(`cannot read workflow ${rel(file)}: ${e.code || e.message}`) }
  const body = src.replace(/^﻿/, '').replace(/^export\s+const\s+meta\s*=/m, 'const meta =')
  try {
    return { fn: new AsyncFunction(...PARAMS, body), sha256: crypto.createHash('sha256').update(src, 'utf8').digest('hex') }
  } catch (e) {
    throw new UsageError(`workflow ${rel(file)} does not parse: ${e.message}`)
  }
}

function makeRuntime(opt) {
  const calls = []
  const phases = []
  const logs = []
  const missing = new Set(opt.missing)
  const rules = opt.rules
  const prompts = []
  const inFlight = Object.create(null)
  const maxInFlight = Object.create(null)
  const total = { inFlight: 0, maxInFlight: 0, agents: 0 }
  const tick = () => new Promise((r) => setImmediate(r))
  let synthCount = 0

  function pick(type, rec, prompt) {
    for (const r of rules) {
      if (r.left <= 0 || (r.type && r.type !== type)) continue
      let ok = true
      for (const k of Object.keys(r.m)) {
        const v = k === 'prompt' ? prompt : rec[k]
        if (!r.m[k].test(v == null ? '' : String(v))) { ok = false; break }
      }
      if (ok) { r.left--; return r }
    }
    return null
  }

  function makeScope(parent) {
    let cur = null
    const S = {}

    S.phase = (title) => {
      cur = String(title)
      phases.push(parent ? `${parent} > ${cur}` : cur)
    }
    S.log = (msg) => { logs.push((parent ? `[${parent}] ` : '') + String(msg)) }

    S.agent = async (prompt, opts) => {
      const o = (opts && typeof opts === 'object') ? opts : {}
      const rec = {
        seq: calls.length, type: 'agent', label: o.label == null ? null : String(o.label),
        agentType: o.agentType == null ? null : String(o.agentType), workflow: null,
        phase: o.phase == null ? cur : String(o.phase), model: o.model || null, effort: o.effort || null,
        schema: !!o.schema, parent: parent || null, reply: null,
      }
      calls.push(rec)
      if (opt.prompts && opt.prompts.test(rec.label == null ? '' : rec.label)) prompts.push({ seq: rec.seq, label: rec.label, prompt: String(prompt) })
      total.agents++
      if (total.agents > opt.cap) {
        rec.reply = 'cap'
        await tick()
        throw new Error(`agent call limit ${opt.cap} reached`)
      }
      const ph = rec.phase == null ? '' : rec.phase
      inFlight[ph] = (inFlight[ph] || 0) + 1
      if (inFlight[ph] > (maxInFlight[ph] || 0)) maxInFlight[ph] = inFlight[ph]
      total.inFlight++
      if (total.inFlight > total.maxInFlight) total.maxInFlight = total.inFlight
      try {
        return await answerAgent(rec, prompt, o)
      } finally {
        inFlight[ph]--
        total.inFlight--
      }
    }

    async function answerAgent(rec, prompt, o) {
      await tick()
      if (rec.agentType && missing.has(rec.agentType)) {
        rec.reply = 'missing'
        throw new Error(`agent type '${rec.agentType}' not found`)
      }
      const r = pick('agent', rec, String(prompt))
      if (r && r.raw.throw !== undefined) { rec.reply = `rule#${r.i}:throw`; throw new Error(String(r.raw.throw)) }
      if (r && r.raw.null === true) { rec.reply = `rule#${r.i}:null`; return null }
      let value
      if (r && 'reply' in r.raw) {
        rec.reply = `rule#${r.i}`
        value = (o.schema && r.raw.merge !== false) ? merge(synth(o.schema), r.raw.reply) : clone(r.raw.reply)
      } else {
        rec.reply = 'synth'
        synthCount++
        value = o.schema ? synth(o.schema) : `mock reply: ${rec.label || 'agent'}`
      }
      if (o.schema) {
        const errs = validate(value, o.schema, '$', [])
        if (errs.length) throw new ReplyError(`reply for agent '${rec.label}' violates its schema: ${errs.slice(0, 5).join('; ')}`)
      }
      return value
    }

    S.workflow = async (ref, childArgs) => {
      const name = (ref && typeof ref === 'object') ? `scriptPath:${path.basename(String(ref.scriptPath || ''))}` : String(ref)
      const rec = {
        seq: calls.length, type: 'workflow', label: null, agentType: null, workflow: name, phase: cur,
        model: null, effort: null, schema: false, parent: parent || null, reply: null,
      }
      calls.push(rec)
      if (opt.prompts && opt.prompts.test(name)) prompts.push({ seq: rec.seq, workflow: name, args: childArgs === undefined ? null : clone(childArgs) })
      await tick()
      if (parent) { rec.reply = 'nested'; throw new Error('workflow() cannot be nested more than one level') }
      if (missing.has(name)) { rec.reply = 'missing'; throw new Error(`workflow '${name}' not found`) }
      const r = pick('workflow', rec, '')
      if (r && r.raw.throw !== undefined) { rec.reply = `rule#${r.i}:throw`; throw new Error(String(r.raw.throw)) }
      if (r && r.raw.null === true) { rec.reply = `rule#${r.i}:null`; return null }
      if (r && 'reply' in r.raw) { rec.reply = `rule#${r.i}`; return clone(r.raw.reply) }
      if (opt.inline && /^[a-z0-9-]+:[a-z0-9-]+$/.test(name)) {
        const [p, n] = name.split(':')
        const file = path.join(REPO, 'plugins', p, 'workflows', `${n}.js`)
        if (!fs.existsSync(file)) { rec.reply = 'missing'; throw new Error(`workflow '${name}' not found`) }
        rec.reply = 'inline'
        const child = compile(file)
        return run(child.fn, makeScope(name), clone(childArgs))
      }
      rec.reply = 'synth'
      synthCount++
      return {}
    }

    S.parallel = async (thunks) => {
      if (!Array.isArray(thunks)) throw new TypeError('parallel() needs an array of functions')
      return Promise.all(thunks.map((t) => Promise.resolve().then(() => t()).then((v) => v, (e) => {
        if (e instanceof ReplyError) throw e
        return null
      })))
    }

    S.pipeline = async (items, ...stages) => {
      if (!Array.isArray(items)) throw new TypeError('pipeline() needs an array of items')
      return Promise.all(items.map(async (item, idx) => {
        let prev = item
        for (const st of stages) {
          try { prev = await st(prev, item, idx) } catch (e) {
            if (e instanceof ReplyError) throw e
            return null
          }
        }
        return prev
      }))
    }
    return S
  }

  function run(fn, S, a) {
    const budget = { total: null, spent: () => 0, remaining: () => Infinity }
    return fn(S.agent, S.workflow, S.phase, S.log, S.parallel, S.pipeline, a, budget, makeDate(), MockMath)
  }

  return { calls, phases, logs, prompts, maxInFlight, total, makeScope, run, synthCount: () => synthCount }
}

// ------------------------------------------------------------------ renames / compare

function parseRenames(file) {
  const text = (() => {
    try { return fs.readFileSync(abs(file), 'utf8').replace(/^﻿/, '') } catch (e) { throw new UsageError(`cannot read renames ${rel(file)}: ${e.code || e.message}`) }
  })()
  const pairs = new Map()
  const add = (a, b) => { if (a && b && a !== b) pairs.set(a, b) }
  if (/\.json$/i.test(file)) {
    let data
    try { data = JSON.parse(text) } catch (e) { throw new UsageError(`bad JSON in renames ${rel(file)}: ${e.message}`) }
    const obj = (data && data.pairs) || data
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new UsageError('renames JSON must be {"old": "new"} or {"pairs": {...}}')
    for (const k of Object.keys(obj)) add(k, String(obj[k]))
    return pairs
  }
  // Markdown table: a cell "old → new" (or "->") gives one pair; otherwise a row whose plugin:name tokens are exactly
  // two distinct names with the same element name is read as (old, new) in column order.
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*\|/.test(line) || /^\s*\|[\s:|-]+\|\s*$/.test(line)) continue
    const cells = line.trim().replace(/^\||\|$/g, '').split('|')
    let arrow = false
    for (const c of cells) {
      const m = c.split(/→|->/)
      if (m.length === 2) {
        const l = m[0].match(NAME_RE)
        const r = m[1].match(NAME_RE)
        if (l && r) { add(l[l.length - 1], r[0]); arrow = true }
      }
    }
    if (arrow) continue
    const toks = []
    for (const t of line.match(NAME_RE) || []) if (toks.indexOf(t) < 0) toks.push(t)
    if (toks.length === 2 && toks[0].split(':')[1] === toks[1].split(':')[1]) add(toks[0], toks[1])
  }
  return pairs
}

function renamed(v, pairs, inText) {
  if (v == null || !pairs.size) return v
  if (!inText) return pairs.has(v) ? pairs.get(v) : v
  return String(v).replace(NAME_RE, (t) => (pairs.has(t) ? pairs.get(t) : t))
}

const project = (c) => [c.label, c.agentType, c.workflow, c.phase]

function compare(golden, calls, pairs) {
  const want = (golden.calls || []).map((c) => project({
    label: renamed(c.label, pairs, true), agentType: renamed(c.agentType, pairs, false),
    workflow: renamed(c.workflow, pairs, false), phase: c.phase,
  }))
  const got = calls.map(project)
  const diff = []
  const n = Math.max(want.length, got.length)
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(want[i]) !== JSON.stringify(got[i])) diff.push({ seq: i, want: want[i] || null, got: got[i] || null })
  }
  return { same: diff.length === 0, wantCalls: want.length, gotCalls: got.length, diff: diff.slice(0, 20), diffCount: diff.length }
}

// ------------------------------------------------------------------ output

function stable(v) {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === 'object') {
    const o = {}
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = stable(v[k])
    return o
  }
  return v
}

const dump = (v) => JSON.stringify(stable(v), null, 2) + '\n'

function perPhase(calls) {
  const o = {}
  for (const c of calls) if (c.type === 'agent') { const k = c.phase == null ? '' : c.phase; o[k] = (o[k] || 0) + 1 }
  return o
}

async function main() {
  let opt
  try { opt = parseArgv(process.argv.slice(2)) } catch (e) {
    process.stdout.write(dump({ status: 'usage', error: e.message }))
    return 2
  }
  if (opt.help) { process.stdout.write(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*/, '') + '\n'); return 0 }
  let wf, rt, a, golden, pairs
  try {
    wf = compile(abs(opt.workflow))
    a = loadArgs(opt.args)
    rt = makeRuntime({ missing: opt.missing, rules: loadRules(opt.replies), inline: opt.inline, prompts: opt.prompts, cap: opt.cap })
    if (opt.compare) golden = readJson(opt.compare, 'golden')
    pairs = opt.renames ? parseRenames(opt.renames) : new Map()
  } catch (e) {
    process.stdout.write(dump({ status: 'usage', error: e.message }))
    return 2
  }
  let result, error = null
  try {
    result = await rt.run(wf.fn, rt.makeScope(null), clone(a))
  } catch (e) {
    error = `${e instanceof ReplyError ? 'reply' : 'workflow'} error: ${e && e.message ? e.message : String(e)}`
  }
  const calls = rt.calls
  const out = {
    wfmock: 1,
    workflow: rel(opt.workflow),
    status: error ? 'error' : 'ok',
    error: error,
    resultType: error ? null : (result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result),
    counts: {
      calls: calls.length,
      agents: calls.filter((c) => c.type === 'agent').length,
      workflows: calls.filter((c) => c.type === 'workflow').length,
      synthesized: rt.synthCount(),
      agentsPerPhase: perPhase(calls),
      maxInFlightPerPhase: Object.assign({}, rt.maxInFlight),
      maxInFlight: rt.total.maxInFlight,
      cap: opt.cap,
    },
    result: error ? null : (result === undefined ? null : result),
  }
  if (opt.calls) out.calls = calls.map((c) => ({ seq: c.seq, type: c.type, label: c.label, agentType: c.agentType, workflow: c.workflow, phase: c.phase, parent: c.parent, reply: c.reply }))
  if (opt.prompts) out.prompts = rt.prompts
  if (opt.record) {
    const trace = {
      schema: TRACE_SCHEMA,
      workflow: rel(opt.workflow),
      source: { commit: opt.commit || null, sha256: wf.sha256 },
      args: a === undefined ? null : a,
      missing: opt.missing.slice().sort(),
      calls: calls.map((c) => ({ seq: c.seq, type: c.type, label: c.label, agentType: c.agentType, workflow: c.workflow, phase: c.phase, model: c.model, effort: c.effort, schema: c.schema, parent: c.parent, reply: c.reply })),
      phases: rt.phases,
      logs: rt.logs,
      status: out.status,
      error: error,
      result: out.result,
    }
    fs.mkdirSync(path.dirname(abs(opt.record)), { recursive: true })
    fs.writeFileSync(abs(opt.record), dump(trace), 'utf8')
    out.recorded = rel(opt.record)
  }
  let code = error ? 3 : 0
  if (golden && !error) {
    out.compare = Object.assign({ golden: rel(opt.compare), renames: opt.renames ? `${rel(opt.renames)} (${pairs.size} pairs)` : 'none', goldenCommit: (golden.source && golden.source.commit) || null }, compare(golden, calls, pairs))
    if (!out.compare.same) code = 1
  }
  process.stdout.write(dump(out))
  return code
}

main().then((c) => { process.exitCode = c }, (e) => {
  process.stdout.write(dump({ status: 'error', error: `runner crash: ${e && e.stack ? e.stack : e}` }))
  process.exitCode = 3
})
