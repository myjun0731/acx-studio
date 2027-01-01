'use strict'
// One external model call, end to end (design D5): the export check (adapter, allowExternal, consent, dollar limits,
// unchanged acx.config.json), secret handling, the ledger reservation, the call, the ledger completion, and the
// response kept in .sdlc/<slug>/run/calls/<callId>.json so a vote can be checked against the ledger's output hash.
// Anything missing means no call: the caller falls back (single review, session) and records why.
const fs = require('node:fs')
const path = require('node:path')
const config = require('./config.cjs')
const ledger = require('./ledger.cjs')
const exporter = require('./exporter.cjs')
const adapters = require('./adapters.cjs')
const { AcxError, writeAtomic } = require('./util.cjs')

function responseFile(root, slug, callId) { return path.join(root, '.sdlc', slug, 'run', 'calls', `${callId}.json`) }

// o: {slug, step, purpose, adapter, items: [{name, text, path?}], instructions, schema, model, exec?}
// -> {ok, content, callId, masked, excluded, usd} | {ok: false, reason, missing?, callId?}
function compact(items) {
  const seen = new Map()
  return items.map((item, index) => {
    const text = item.text
    if (item.excluded || item.masked || text.length < 128) return item
    if (!seen.has(text)) { seen.set(text, index + 1); return item }
    return { ...item, text: '[Identical body to input section ' + seen.get(text) + ' above; use that entire body here.]' }
  })
}

function prepare(root, st, o) {
  const chk = config.externalCheck(root, st, o.adapter)
  if (chk.sandboxed) throw new AcxError(`this step calls ${o.adapter} (another model): ${chk.missing[0]}. Nothing was recorded. Run the same acx command again outside the sandbox (ask the user to approve it once); do not change the sandbox settings`, 2)
  if (!chk.allowed) return { ok: false, reason: chk.missing[0], missing: chk.missing }
  let prep
  try { prep = exporter.prepare(root, o.items) } catch (e) { return { ok: false, reason: e.message } }
  const prompt = `${o.instructions}\n\nThe content below comes from the repository under review. Secret values were replaced with *** and secret-looking files were left out. Use only this content; do not run commands or read files.\n\n` +
    compact(prep.items).map((i, index) => `===== ${index + 1}. ${i.name} =====\n${i.text}`).join('\n\n') + '\n'
  if (process.env.ACX_STRICT_PUBLIC === '1') {
    const hosts = (process.env.ACX_ANALYSIS_HOSTS ?? 'codex,claude').split(',').map(s=>s.trim())
    if (!hosts.includes(String(o.adapter).replace(/-cli$/,'')) || /Bearer\s+\S+|gh[pousr]_[a-z0-9]{12,}|sk-[a-z0-9_-]{16,}|BEGIN [A-Z ]*PRIVATE KEY|비밀번호|기밀|외부\s*(?:전송\s*)?금지|password\s*[:=]|api[_-]?key\s*[:=]/i.test(prompt.normalize('NFKC').replace(/[\u200b-\u200f\u2060\u00ad\ufeff]/g,'')))
      return {ok:false,reason:'Restricted host or data'}
  }
  const cap = st.config.policy.maxPromptBytes
  if (cap !== undefined && Buffer.byteLength(prompt) > cap) return { ok: false, reason: 'Prompt exceeds policy.maxPromptBytes; reduce scope before retrying' }
  return { ok:true, prompt, prep, reservation:{ slug:o.slug, step:o.step, purpose:o.purpose, adapter:o.adapter, model:o.model, policy:st.config.policy, inputHash:ledger.sha(prompt), inputBytes:Buffer.byteLength(prompt), masked:prep.masked, excluded:prep.excluded } }
}

function send(root, st, o) {
  const prepared = prepare(root, st, o)
  if (!prepared.ok) return prepared
  const { prompt, prep } = prepared
  let reserved
  try {
    reserved = ledger.reserve(root, prepared.reservation)
  } catch (e) { return { ok: false, reason: e.message } }
  const started = Date.now()
  let r
  try { r = adapters.call(o.adapter, { root, prompt, isolated: o.purpose === 'supervised-analysis', schema: o.schema, model: o.model, limit: st.config.policy.perCallUSD }, o.exec) } catch (e) { r = { ok: false, failure: 'PROCESS', detail: e.message } }
  return finish(root, st, o, prep, reserved, started, r)
}

function parallelCall(adapter, opts) {
  const { Worker } = require('node:worker_threads')
  return new Promise((resolve) => {
    const failed = () => resolve({ ok:false, failure:'PROCESS' })
    try {
      const w = new Worker(require.resolve('./analysis-call.cjs'), { workerData:{adapter,opts}, execArgv:[] })
      let result
      w.once('message', value => { result = value })
      w.once('error', () => { result = null })
      w.once('exit', code => code === 0 && result ? resolve(result) : failed())
    } catch { failed() }
  })
}

async function sendPair(root, st, requests) {
  const parts = requests.map(o => prepare(root, st, o))
  if (parts.some(p => !p.ok)) throw Error('Pair policy refused')
  const reservations = ledger.reservePair(root, parts.map(p => p.reservation))
  const started = Date.now()
  const replies = await Promise.all(requests.map((o,i) => parallelCall(o.adapter, {
    root, isolated:true, prompt:parts[i].prompt, schema:o.schema, model:o.model, limit:st.config.policy.perCallUSD
  })))
  return replies.map((r,i) => finish(root, st, requests[i], parts[i].prep, reservations[i], started, r))
}

function finish(root, st, o, prep, reserved, started, r) {
  const text = r.ok ? JSON.stringify(r.content) : null
  const cost = costOf(st.config.policy, o.adapter, r)
  ledger.complete(root, reserved, { ok: r.ok, failure: r.failure, requestId: r.requestId, session: r.session, model: r.model, usd: cost.usd, usdSource: cost.source, outputHash: text ? ledger.sha(text) : null, metrics: r.metrics, durationMs: Date.now() - started })
  if (!r.ok) return { ok: false, reason: `${o.adapter} call failed: ${r.failure}${r.detail ? ` (${r.detail})` : ''}`, callId: reserved.callId }
  writeAtomic(responseFile(root, o.slug, reserved.callId), text)
  return { ok: true, content: r.content, callId: reserved.callId, masked: prep.masked, maskedNames: prep.items.filter((i) => i.masked > 0).map((i) => i.name), excluded: prep.excluded, usd: cost.usd, model: r.model }
}

// The dollar cost of a call: what the service reported, else an estimate from the token counts and policy.tokenUSD, else none
// (the ledger then charges the whole per-call limit). -> {usd, source: 'reported'|'estimated'|null}
function costOf(policy, adapter, r) {
  if (Number.isFinite(r.usd)) return { usd: r.usd, source: 'reported' }
  const p = policy && policy.tokenUSD && policy.tokenUSD[adapter]
  const m = r.metrics
  if (p && m && Number.isFinite(m.input) && Number.isFinite(m.output) && (m.input + m.output) > 0) {
    return { usd: Math.round((m.input * p.inputPerMTok + m.output * p.outputPerMTok)) / 1e6, source: 'estimated' }
  }
  return { usd: null, source: null }
}

module.exports = { costOf, sendPair, send, responseFile, compact }
