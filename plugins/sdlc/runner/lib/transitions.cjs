'use strict'
// Step result -> next call, ported from plugins/sdlc/workflows/deliver.js and the pipeline SKILL.md gate table (design 4.4).
// Rows live in schemas/sdlc/constants.json `transitions`; this module picks the row and fills its $placeholders.
// Pure: takes the loop state and returns the new one. `acx state record` stores it; `acx next` reads it.
const schema = require('./schema.cjs')

function constants() { return schema.load('constants.json') }

function freshLoop() {
  return {
    cycle: 0, needFull: true, unwrittenUnits: [], implementRetried: false,
    baseline: null, lastTest: null, lastReview: null,
    carry: { partial: false, blocked: false, blockers: [] },
  }
}

function row(id) {
  const r = constants().transitions.find((t) => t.id === id)
  if (!r) throw new Error(`transition row ${id} missing from constants.json`)
  return r
}

function clone(x) { return JSON.parse(JSON.stringify(x)) }

// Returns { id, next: {call, args?, outcome?, stage}, loop }.
function decide(step, result, loopIn, opts = {}) {
  const maxCycles = Math.max(1, Math.floor(Number.isFinite(opts.maxCycles) ? opts.maxCycles : constants().deliver.maxCycles))
  const loop = clone(loopIn || freshLoop())
  const r = result || {}
  const failed = Array.isArray(r.failed) ? r.failed : []
  let id
  const fill = {}
  const blockers = []

  if (step === 'implement') {
    if (r.baseline && typeof r.baseline === 'object' && typeof r.baseline.ok === 'boolean' && !loop.baseline) {
      loop.baseline = { ok: r.baseline.ok, failures: Array.isArray(r.baseline.failures) ? r.baseline.failures : [],
        failedCount: Number.isInteger(r.baseline.failedCount) ? r.baseline.failedCount : 0 }
    }
    const checkpointFailed = r.stopReason === 'checkpoint-failed' || !!(r.signals && r.signals.checkpointsOk === false)
    if (r.stopReason === 'session-only') id = 'implement.session-only'
    else if (r.stopReason === 'dry-run') id = 'implement.dry-run'
    else if (r.stopReason === 'no-tasks' || r.stopReason === 'bad-args') {
      id = 'implement.no-tasks'
      loop.carry.blocked = true
      loop.carry.blockers.push(`Implementation did not start: ${r.note || r.error || r.stopReason}`)
    } else if (failed.length && !loop.implementRetried && !r.recoveryConflict) {
      id = 'implement.retry'
      loop.implementRetried = true
      fill.failed = failed
      if (checkpointFailed) { loop.carry.partial = true; loop.carry.blockers.push('Regression checkpoint failed in the first implementation run') }
    } else if (!r.buildOk || r.status === 'error') {
      id = 'implement.blocked'
      loop.carry.blocked = true
      loop.carry.blockers.push(`Implementation/build failed: ${r.buildErrors || failed.join(', ') || r.error || r.stopReason || 'cause not reported'}`)
    } else {
      id = 'implement.ok'
      if (failed.length) { loop.carry.partial = true; loop.carry.blockers.push(`Failed implementation tasks remain (build passed): ${failed.join(', ')}`) }
      if (checkpointFailed) { loop.carry.partial = true; loop.carry.blockers.push('Regression checkpoint failed') }
    }
  } else if (step === 'test') {
    loop.cycle += 1
    const wroteTests = !(r.planFailed || r.writeFailed || (r.mode === 'full' && Array.isArray(r.testFiles) && !r.testFiles.length))
    loop.lastTest = { mode: r.mode === 'verify' ? 'verify' : 'full', passed: r.status !== 'error' && r.passed === true, planFailed: !!r.planFailed,
      writeFailed: !!r.writeFailed, partialWrite: !!r.partialWrite, stopReason: r.stopReason || null, wroteTests }
    if (loop.lastTest.mode === 'full' && wroteTests) {
      loop.needFull = false
      loop.unwrittenUnits = r.partialWrite ? (r.writeErrors || []).map(String).slice(0, 50) : []
    }
    const g = opts.gate
    if (g) {
      loop.lastTest.gate = g.status
      loop.lastTest.gateProblems = (g.problems || []).slice(0, 5).map(String)
      if (g.status !== 'pass' && g.status !== 'unverified') {
        // the suite may pass while tests were removed, ACs are unlinked or a new test shows no fail -> pass: not passed, and the
        // next cycle writes tests again (design 4.3)
        loop.lastTest.passed = false
        loop.needFull = true
      } else if (g.status === 'unverified') {
        loop.carry.partial = true
        const b = `Traceability unverified: ${(g.problems || [])[0] || 'no test collector'}`
        if (!loop.carry.blockers.includes(b)) loop.carry.blockers.push(b)
      }
    }
    if (r.stopReason === 'env') {
      id = 'test.env'
      loop.carry.blocked = true
      loop.carry.blockers.push('Test environment problem')
    } else id = 'test.review'
  } else if (step === 'review') {
    loop.lastReview = { unresolvedHigh: Number.isInteger(r.unresolvedHigh) ? r.unresolvedHigh : 1, testsPass: r.testsPass === true }
    const t = loop.lastTest
    // needFull: no full run has written new tests yet, so a passing verify run of the old suite is not clean (deliver.js only
    // avoids this by never choosing verify then; a session calling the steps itself could).
    if (!t?.passed) blockers.push('test run did not pass')
    if (!t?.wroteTests || loop.needFull) blockers.push('full test evidence missing')
    if (r.status !== 'ok') blockers.push('review did not finish successfully')
    if (loop.lastReview.unresolvedHigh !== 0) blockers.push('high severity findings unresolved')
    if (!loop.lastReview.testsPass) blockers.push('review retest not confirmed')
    if (opts.crossVerdict !== undefined && opts.crossVerdict !== 'pass') blockers.push('independent review rejected the change')
    const clean = blockers.length === 0
    if (clean) {
      id = 'review.clean'
      const partial = loop.carry.partial || loop.unwrittenUnits.length > 0
      if (loop.unwrittenUnits.length) loop.carry.blockers.push(`Some planned test units were not written (their ACs are untested): ${loop.unwrittenUnits.slice(0, 3).join(' | ')}`)
      fill.completedOrPartial = partial ? 'partial' : 'completed'
    } else if (loop.cycle < maxCycles) {
      id = 'review.recycle'
      fill.fullOrVerify = loop.needFull ? 'full' : 'verify'
    } else {
      id = 'review.exhausted'
      loop.carry.blockers.push('Unresolved within the cycle limit: ' + blockers.join('; '))
      if (t && t.gate === 'fail') loop.carry.blockers.push(`Test gate failed: ${(t.gateProblems || []).slice(0, 3).join(' | ')}`)
    }
  } else if (step === 'report') {
    id = 'report.done'
  } else {
    throw new Error(`no transition for step ${step}`)
  }

  const next = clone(row(id).next)
  if (next.args) for (const [k, v] of Object.entries(next.args)) if (typeof v === 'string' && v.startsWith('$')) next.args[k] = fill[v.slice(1)]
  if (typeof next.outcome === 'string' && next.outcome.startsWith('$')) next.outcome = fill[next.outcome.slice(1)]
  if (next.call === 'report') next.args = { outcome: { status: next.outcome, blocker: loop.carry.blockers.join(' / ') || null } }
  return step === 'review' ? { id, next, loop, blockers } : { id, next, loop }
}

module.exports = { decide, freshLoop, constants }
