'use strict'
// One exclusive claim per run revision, held until state and hand-off are both durable.
// A killed process leaves its claim even after the adapter timeout.
// The claim records its phase: "validation" (no job or call side effects yet) and then "executing". recoveryStatus() reads
// claims, state, jobs and the call ledger to explain an interrupted run; it never removes a claim or changes live work.
const fs = require('node:fs')
const path = require('node:path')
const state = require('./state.cjs')
const ledger = require('./ledger.cjs')
const { AcxError, sha256File } = require('./util.cjs')

const CLAIM_RE = /^\.execution-r(\d+)\.json$/
const CLAIM_TMP_RE = /^\.execution-r(\d+)\.json\.\d+\.tmp$/
const CLAIM_MAX_BYTES = 64 * 1024
const CALL_STALE_MS = 15 * 60 * 1000 // same as ledger.cjs: adapters time out at 10 minutes

function claimPath(root, slug, revision) {
  return path.join(state.dirOf(root, slug), '.execution-r' + revision + '.json')
}

function guarded(root, slug, action, fn) {
  const file = state.stateFile(root, slug)
  const before = snapshot(root, slug, file)
  const claim = claimPath(root, slug, before.revision)
  const body = { action, pid: process.pid, at: new Date().toISOString(), ...before }
  try {
    fs.writeFileSync(claim, JSON.stringify({ ...body, phase: 'validation' }), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    throw new AcxError('active or interrupted execution: ' + claim + '. Wait for active work. If interrupted inspect calls and job list, rollback partial jobs if needed, then state rewind with a reason. See acx state recovery ' + slug + ' for a read-only diagnosis.', 2)
  }
  // Validation has no job or call side effects. Only retain a claim after execution starts.
  let release = true
  try {
    if (sha256File(file) !== before.hash) {
      throw new AcxError('state changed, check next before continuing', 2)
    }
    const v = state.verify(root, slug)
    if (!v.ok) {
      throw new AcxError('Run verification failed. Restore changed settings; changed approved files require re-approval:\n  ' + v.problems.join('\n  '), 2)
    }
    // Mark the claim before any side effect. If marking fails nothing has happened yet: release and stop.
    markExecuting(claim, body)
    const count = () => ledger.rows(root).filter(r => r.slug === slug).length
    const prior = count()
    release = false
    try {
      const r = fn(v.state, v.warnings)
      release = true
      return r
    } catch (e) {
      // Waiting for a result or correcting input must not strand the run.
      release = count() === prior && sha256File(file) === before.hash
      throw e
    }
  } finally {
    if (release) fs.unlinkSync(claim)
  }
}

// Atomic replace: a reader sees the validation claim or the executing claim, never a partial file.
function markExecuting(claim, body) {
  const tmp = claim + '.' + process.pid + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...body, phase: 'executing', executingAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, claim)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* nothing written or already renamed */ }
    throw new AcxError('could not mark the execution claim (' + (e.code || e.message) + '); nothing was executed', 2)
  }
}

function snapshot(root, slug, file) {
  if (!fs.existsSync(file)) state.load(root, slug)
  const hash = sha256File(file)
  const st = state.load(root, slug)
  return { revision: st.revision, stage: st.stage, hash }
}

// ---------------------------------------------------------------------------------------------------------------------
// Read-only recovery diagnosis (acx state recovery <slug> --json). Never writes, renames or deletes anything.

function rel(root, p) { return path.relative(root, p).split(path.sep).join('/') }

function pidStatus(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown'
  if (pid === process.pid) return 'live'
  try { process.kill(pid, 0); return 'live' } catch (e) {
    if (e.code === 'ESRCH') return 'dead'
    if (e.code === 'EPERM') return 'live'
    return 'unknown'
  }
}

function readStateRaw(root, slug) {
  const file = state.stateFile(root, slug)
  const out = { present: false, valid: false, revision: null, stage: null, hash: null, problems: [] }
  let st = null
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) { out.problems.push('state.json is missing'); return { out, st } }
    out.present = true
    if (!stat.isFile()) { out.problems.push('state.json is not a regular file'); return { out, st } }
    out.hash = sha256File(file)
  } catch (e) { out.problems.push('state.json unreadable: ' + (e.code || e.message)); return { out, st } }
  try {
    st = state.load(root, slug)
    out.valid = true
  } catch (e) {
    out.problems.push(String(e.message).split('\n')[0])
    // Best effort: a schema-invalid file may still name its revision, which locates the claim.
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (Number.isSafeInteger(raw?.revision) && raw.revision > 0) out.revision = raw.revision
      if (typeof raw?.stage === 'string') out.stage = raw.stage
    } catch { /* not JSON */ }
  }
  if (st) { out.revision = st.revision; out.stage = st.stage }
  return { out, st }
}

function readClaim(root, file, nameRevision) {
  const c = { file: rel(root, file), revision: nameRevision, status: 'unknown', malformed: false, problems: [],
    phase: 'unknown', action: null, pid: null, at: null, executingAt: null, claimedStage: null, claimedHash: null }
  let stat
  try { stat = fs.lstatSync(file) } catch (e) { c.malformed = true; c.problems.push('unreadable: ' + (e.code || e.message)); return c }
  if (!stat.isFile()) { c.malformed = true; c.problems.push('not a regular file'); return c }
  if (stat.size > CLAIM_MAX_BYTES) { c.malformed = true; c.problems.push('larger than ' + CLAIM_MAX_BYTES + ' bytes'); return c }
  let body
  try { body = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {
    c.malformed = true; c.problems.push('not complete JSON (interrupted before the claim was published)'); return c
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) { c.malformed = true; c.problems.push('not a JSON object'); return c }
  if (typeof body.action === 'string') c.action = body.action.slice(0, 40)
  if (typeof body.at === 'string' && !Number.isNaN(Date.parse(body.at))) c.at = body.at
  if (typeof body.executingAt === 'string' && !Number.isNaN(Date.parse(body.executingAt))) c.executingAt = body.executingAt
  if (typeof body.stage === 'string') c.claimedStage = body.stage.slice(0, 40)
  if (typeof body.hash === 'string' && /^[0-9a-f]{64}$/.test(body.hash)) c.claimedHash = body.hash
  // Claims written before phases existed carry no phase: treat them as possibly executing.
  if (body.phase === 'validation' || body.phase === 'executing') c.phase = body.phase
  else c.problems.push('no phase recorded (older claim): treated as possibly executing')
  if (body.revision !== nameRevision) { c.malformed = true; c.problems.push('revision inside the claim does not match its file name') }
  if (!c.at) { c.malformed = true; c.problems.push('missing or invalid start time') }
  if (Number.isSafeInteger(body.pid) && body.pid > 0) {
    c.pid = body.pid
    c.status = pidStatus(body.pid)
  } else {
    c.malformed = true
    c.problems.push('missing or invalid pid: owner cannot be checked')
  }
  return c
}

function listClaims(root, slug) {
  const dir = state.dirOf(root, slug)
  let names = []
  try { names = fs.readdirSync(dir) } catch { return { claims: [], temps: [] } }
  const claims = []
  const temps = []
  for (const name of names.sort()) {
    const m = CLAIM_RE.exec(name)
    if (m) claims.push(readClaim(root, path.join(dir, name), Number(m[1])))
    else if (CLAIM_TMP_RE.test(name)) temps.push(rel(root, path.join(dir, name)))
  }
  return { claims, temps }
}

function jobEvidence(root, slug, since) {
  const out = { ok: true, problem: null, total: 0, notRolledBack: 0, sinceClaim: [], items: [] }
  let list
  try { list = require('./job.cjs').list(root, slug, true) } catch (e) {
    out.ok = false; out.problem = 'job list unreadable: ' + String(e.message).split('\n')[0]; return out
  }
  for (const m of list) {
    const item = { jobId: String(m.jobId), task: m.task ?? null, at: typeof m.at === 'string' ? m.at : null,
      files: Array.isArray(m.files) ? m.files.length : 0, rolledBack: m.rolledBack || null, callId: m.callId || null }
    out.items.push(item)
    if (!item.rolledBack) out.notRolledBack++
    const t = Date.parse(item.at)
    // A job without a readable time is evidence too: it cannot be excluded.
    if (since !== null && (Number.isNaN(t) || t >= since)) out.sinceClaim.push(item.jobId)
  }
  out.total = out.items.length
  return out
}

function callEvidence(root, slug, since) {
  const out = { ok: true, problem: null, ledgerOk: null, ledgerProblems: 0, total: 0, pending: [], sinceClaim: [] }
  let all
  try { all = ledger.rows(root) } catch (e) {
    out.ok = false; out.problem = 'call ledger unreadable: ' + String(e.message).split('\n')[0]; return out
  }
  try {
    const v = ledger.verify(root, slug)
    out.ledgerOk = v.ok; out.ledgerProblems = v.problems.length
  } catch { out.ledgerOk = null }
  const now = Date.now()
  if (!out.ledgerOk) {
    out.ok = false
    out.problem = 'call ledger integrity could not be confirmed'
  }
  for (const [callId, c] of ledger.calls(all.filter(Boolean), slug)) {
    out.total++
    const first = c.reserve || c.done
    const t = Date.parse(first?.at)
    if (since !== null && (Number.isNaN(t) || t >= since || (c.done && Date.parse(c.done.at) >= since))) out.sinceClaim.push(callId)
    if (c.reserve && !c.done) {
      const age = Number.isNaN(t) ? null : now - t
      out.pending.push({ callId, step: c.reserve.step ?? null, adapter: c.reserve.adapter ?? null, at: c.reserve.at ?? null,
        ageMs: age, stale: age === null ? null : age > CALL_STALE_MS })
    }
  }
  return out
}

function handoffEvidence(root, slug) {
  const dir = path.join(state.dirOf(root, slug), 'run', 'handoff')
  try { return { present: true, files: fs.readdirSync(dir).sort().slice(0, 50) } } catch { return { present: false, files: [] } }
}

function recoveryStatus(root, slug) {
  const dir = state.dirOf(root, slug) // validates the slug
  const { out: st } = readStateRaw(root, slug)
  const { claims, temps } = listClaims(root, slug)
  const current = st.revision === null ? null : claims.find(c => c.revision === st.revision) || null
  const others = claims.filter(c => c !== current)
  const claim = current
    ? { ...current, stateChangedSinceClaim: current.claimedHash && st.hash ? current.claimedHash !== st.hash : null }
    : { status: st.revision === null ? 'unknown' : 'none', file: st.revision === null ? null : rel(root, claimPath(root, slug, st.revision)),
      revision: st.revision, malformed: false, problems: st.revision === null ? ['current revision unknown: cannot locate its claim'] : [],
      phase: null, pid: null, at: null, stateChangedSinceClaim: null }
  const since = current && current.at ? Date.parse(current.at) : (current ? 0 : null)
  const jobs = jobEvidence(root, slug, since)
  const calls = callEvidence(root, slug, since)
  const handoff = handoffEvidence(root, slug)

  const sideEffects = !!(jobs.sinceClaim.length || calls.sinceClaim.length || claim.stateChangedSinceClaim)
  const evidenceKnown = jobs.ok && calls.ok && st.valid && (!current || claim.stateChangedSinceClaim !== null)
  let verdict
  if (claim.status === 'none') verdict = st.valid && evidenceKnown ? 'clear' : 'unknown'
  else if (claim.status === 'live') verdict = 'active'
  else if (claim.status === 'dead') verdict = claim.phase === 'validation' && !sideEffects && evidenceKnown && !claim.malformed ? 'interrupted-validation' : 'interrupted'
  else verdict = 'unknown'

  const g = []
  const rewind = `acx state rewind ${slug} --to design --reason "<why>"`
  if (verdict === 'clear') {
    g.push('No execution claim for the current revision. Continue with acx next ' + slug + '.')
  } else if (verdict === 'active') {
    g.push(`An execution (pid ${claim.pid}, ${claim.phase}) holds this revision. Wait for it to finish; do not remove the claim or rewind (rewind refuses while the owner is alive).`)
    g.push('Liveness is a same-host pid check. If you are certain the pid now belongs to an unrelated process, stop that acx work first, then run this diagnosis again.')
  } else if (verdict === 'unknown') {
    if (claim.status === 'none') g.push('No current claim, but state, job or call evidence is incomplete. Check state, jobs and calls before continuing.')
    else if (claim.malformed) g.push(`Claim ${claim.file} is malformed (${claim.problems.join('; ')}); its owner cannot be checked. Confirm no acx process is working on ${slug} before any recovery.`)
    else if (st.revision === null) g.push('state.json cannot be read, so the current revision is unknown. Restore state.json (only acx state writes it) before recovery.')
    else g.push(`The owner of ${claim.file} could not be checked (pid ${claim.pid}). Confirm no acx process is working on ${slug} before any recovery.`)
  } else {
    g.push(`The process that held ${claim.file} (pid ${claim.pid}) is gone; the claim is left as evidence and is not removed automatically.`)
    if (verdict === 'interrupted-validation') {
      g.push('It stopped during validation: no job, external call or state change was recorded after the claim. No rollback is needed.')
    } else {
      if (!evidenceKnown) g.push('State hash, job or ledger evidence is incomplete; treat the run as possibly modified.')
      if (claim.phase !== 'validation') g.push(`It stopped while ${claim.phase === 'executing' ? 'executing' : 'possibly executing'} ${claim.action || 'a step'}.`)
      if (calls.sinceClaim.length || calls.pending.length) g.push(`Inspect external calls: acx calls ${slug}` + (calls.pending.length ? ` (${calls.pending.length} reserved without a result; a stale one is closed as ABANDONED by the next reservation)` : ''))
      if (jobs.sinceClaim.length) g.push(`Inspect jobs written after the claim: acx job list ${slug}; restore partial work with acx job rollback ${slug} <jobId> (files changed since a job are left alone).`)
      if (claim.stateChangedSinceClaim) g.push(`state.json changed after the claim; verify whether the step was recorded. Check acx state show ${slug} and acx next ${slug} before rewinding.`)
      if (handoff.present) g.push(`A hand-off is present (run/handoff: ${handoff.files.length} file(s)); rewind archives it so a later revision never consumes it.`)
    }
    g.push(`Then start a new revision: ${rewind} (or --to analysis). Rewind archives step outputs and removes claims of dead owners from older revisions.`)
  }
  if (calls.pending.length && verdict !== 'interrupted') g.push('Inspect pending reservations before retrying: acx calls ' + slug)
  if (others.some(c => c.status === 'live')) g.push('A claim of another revision has a live owner; leave it alone.')
  if (temps.length) g.push(`Leftover claim marker file(s) from an interrupted phase change: ${temps.join(', ')}. They lock nothing and can be removed by hand once no acx process is running.`)
  if (calls.ledgerOk === false) g.push(`The call ledger check reports ${calls.ledgerProblems} problem(s); see acx calls ${slug}.`)

  return {
    schema: 'acx.sdlc.recovery/1',
    slug,
    dir: rel(root, dir),
    readOnly: true,
    verdict,
    state: st,
    claim,
    otherClaims: others.map(c => ({ file: c.file, revision: c.revision, status: c.status, phase: c.phase, malformed: c.malformed })),
    claimMarkers: temps,
    sideEffectsSinceClaim: claim.status === 'none' ? null : sideEffects,
    jobs,
    calls,
    handoff,
    guidance: g,
  }
}

module.exports = { guarded, recoveryStatus }
