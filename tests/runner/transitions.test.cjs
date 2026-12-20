'use strict'
// Contract test (b) of design 4.4: one case per row of schemas/sdlc/constants.json `transitions`.
// node --test "tests/runner/*.test.cjs"
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { decide, freshLoop, constants } = require(path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner', 'lib', 'transitions.cjs'))

const env = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)
const impl = (extra) => env(Object.assign({ phase: 'implementation', buildOk: true, failed: [] }, extra))
const tst = (extra) => env(Object.assign({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, partialWrite: false, testFiles: ['a.test.js'] }, extra))
const rev = (extra) => env(Object.assign({ phase: 'review', unresolvedHigh: 0, testsPass: true }, extra))
const afterTest = (t, loop) => decide('test', t, loop || freshLoop()).loop

const CASES = {
  'implement.session-only': () => decide('implement', impl({ stopReason: 'session-only', sessionTasks: ['TASK-1'] })),
  'implement.dry-run': () => decide('implement', impl({ stopReason: 'dry-run' })),
  'implement.no-tasks': () => decide('implement', impl({ stopReason: 'no-tasks', buildOk: false })),
  'implement.retry': () => decide('implement', impl({ failed: ['TASK-2'] })),
  'implement.blocked': () => decide('implement', impl({ buildOk: false, failed: ['TASK-2'] }), Object.assign(freshLoop(), { implementRetried: true })),
  'implement.ok': () => decide('implement', impl({})),
  'test.env': () => decide('test', tst({ passed: false, stopReason: 'env' })),
  'test.review': () => decide('test', tst({ passed: false })),
  'review.clean': () => decide('review', rev({}), afterTest(tst({}))),
  'review.recycle': () => decide('review', rev({ unresolvedHigh: 2 }), afterTest(tst({}))),
  'review.exhausted': () => decide('review', rev({ unresolvedHigh: 1 }), afterTest(tst({}), afterTest(tst({})))),
  'report.done': () => decide('report', env({ phase: 'report' })),
}

test('every transition row has a case and every case hits its row', () => {
  const ids = constants().transitions.map((t) => t.id)
  assert.deepEqual(Object.keys(CASES).sort(), [...ids].sort())
  for (const [id, run] of Object.entries(CASES)) assert.equal(run().id, id, id)
})

test('implement retry passes only the failed ids, then a still-failing build blocks', () => {
  const a = decide('implement', impl({ failed: ['TASK-2', 'TASK-3'] }))
  assert.deepEqual(a.next.args, { only: ['TASK-2', 'TASK-3'] })
  const b = decide('implement', impl({ buildOk: false, failed: ['TASK-2'] }), a.loop)
  assert.equal(b.id, 'implement.blocked')
  assert.equal(b.next.args.outcome.status, 'blocked')
})

test('failed tasks left after the retry with a passing build carry partial into the report', () => {
  const a = decide('implement', impl({ failed: ['TASK-2'] }))
  const b = decide('implement', impl({ failed: ['TASK-2'] }), a.loop)
  assert.equal(b.id, 'implement.ok')
  const t = decide('test', tst({}), b.loop)
  const r = decide('review', rev({}), t.loop)
  assert.equal(r.next.outcome, 'partial')
  assert.match(r.next.args.outcome.blocker, /TASK-2/)
})

test('a full run that wrote no tests keeps the next cycle in full mode (never verify)', () => {
  const t = decide('test', tst({ planFailed: true, passed: true }))
  assert.equal(t.loop.needFull, true)
  const r = decide('review', rev({}), t.loop)
  assert.equal(r.id, 'review.recycle')
  assert.equal(r.next.args.mode, 'full')
})

test('after a full run wrote tests, failures re-cycle in verify mode', () => {
  const t = decide('test', tst({ passed: false }))
  const r = decide('review', rev({}), t.loop)
  assert.equal(r.next.args.mode, 'verify')
})

test('partialWrite never ends completed', () => {
  const t = decide('test', tst({ partialWrite: true, writeErrors: ['unit-3: timeout'] }))
  const r = decide('review', rev({}), t.loop)
  assert.equal(r.id, 'review.clean')
  assert.equal(r.next.outcome, 'partial')
})

test('verify-only pass of the old suite cannot end completed while no full run wrote tests', () => {
  const t1 = decide('test', tst({ writeFailed: true }))
  const t2 = decide('test', tst({ mode: 'verify', testFiles: undefined }), t1.loop)
  const r = decide('review', rev({}), t2.loop)
  assert.notEqual(r.next.outcome, 'completed')
})

test('maxCycles bounds the loop', () => {
  const one = decide('review', rev({ unresolvedHigh: 1 }), afterTest(tst({})), { maxCycles: 1 })
  assert.equal(one.id, 'review.exhausted')
})
