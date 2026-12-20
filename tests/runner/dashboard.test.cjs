'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const lib = '../../plugins/sdlc/runner/lib/'
const dashboard = require(lib + 'dashboard.cjs')
const ledger = require(lib + 'ledger.cjs')

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-dashboard-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const writeRun = (root, slug, state, calls) => {
  const dir = path.join(root, '.sdlc', slug)
  fs.mkdirSync(path.join(dir, 'run'), { recursive: true })
  if (state !== undefined) fs.writeFileSync(path.join(dir, 'state.json'), typeof state === 'string' ? state : JSON.stringify(state))
  if (calls) fs.writeFileSync(path.join(dir, 'run', 'calls.jsonl'), calls.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n')
}
const row = (phase, callId, extra) => Object.assign({ phase, callId, slug: 'alpha', at: '2026-12-01T00:00:00.000Z' }, extra)
const fakeKey = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('-')

test('empty or missing .sdlc gives an empty snapshot that renders', (t) => {
  const root = temp(t)
  const snap = dashboard.snapshot(root, { ledger: false })
  assert.equal(snap.runs.length, 0)
  assert.equal(snap.totals.runs, 0)
  assert.match(dashboard.render(snap), /no runs in \.sdlc\//)
})

test('stage, progress and run-copy costs including unknown, pending and failures', (t) => {
  const root = temp(t)
  writeRun(root, 'alpha', { stage: 'test', revision: 2, request: 'add login', history: [{ type: 'step', step: 'implement', status: 'ok', at: '2026-12-02T00:00:00.000Z' }] }, [
    row('reserve', 'c1', { limit: 1 }), row('done', 'c1', { ok: true, usd: 0.25 }),
    row('reserve', 'c2', { limit: 1 }), row('done', 'c2', { ok: true, usd: null }),
    row('reserve', 'c3', { limit: 1 }), row('done', 'c3', { ok: false, failure: 'TIMEOUT', usd: null }),
    row('reserve', 'c4', { limit: 0.5 }),
    'not json',
  ])
  writeRun(root, 'beta', { stage: 'done', history: [{ type: 'step', status: 'error' }, { type: 'advance', at: '2026-12-01T00:00:00.000Z' }] })
  const snap = dashboard.snapshot(root, { ledger: false })
  const a = snap.runs.find((r) => r.slug === 'alpha')
  assert.equal(a.stage, 'test')
  assert.equal(a.stageIndex, 3)
  assert.equal(a.revision, 2)
  assert.equal(a.ledger, 'copy')
  assert.deepEqual(
    { calls: a.cost.calls, done: a.cost.done, pending: a.cost.pending, failed: a.cost.failed, knownUSD: a.cost.knownUSD, unknownCost: a.cost.unknownCost, pendingUSD: a.cost.pendingUSD },
    { calls: 4, done: 3, pending: 1, failed: 1, knownUSD: 0.25, unknownCost: 2, pendingUSD: 0.5 })
  assert.ok(a.problems.some((p) => /unreadable ledger row/.test(p)))
  assert.equal(snap.runs[0].slug, 'alpha', 'most recently updated first')
  assert.equal(snap.totals.failedSteps, 1)
  assert.equal(snap.totals.active, 1)
  assert.equal(snap.totals.done, 1)
  const text = dashboard.render(snap)
  assert.match(text, /alpha .*test r2 +4\/7/)
  assert.match(text, /pending 1 +failed 1 +known \$0\.25 +unknown 2/)
  assert.match(text, /beta .*done +7\/7/)
})

test('malformed state is reported, not thrown', (t) => {
  const root = temp(t)
  writeRun(root, 'bad-json', '{oops')
  writeRun(root, 'array', '[1,2]')
  writeRun(root, 'nostate', undefined)
  writeRun(root, 'weird', { stage: 42, revision: 'x', history: 'nope', request: { a: 1 } })
  fs.mkdirSync(path.join(root, '.sdlc', '..bad name'), { recursive: true })
  const snap = dashboard.snapshot(root, { ledger: false })
  assert.equal(snap.runs.length, 4)
  for (const r of snap.runs) assert.ok(r.problems.length, r.slug)
  assert.ok(snap.problems.some((p) => /unusual names/.test(p)))
  assert.equal(snap.totals.broken, 4)
  assert.doesNotThrow(() => dashboard.render(snap))
  assert.doesNotThrow(() => dashboard.render(null))
  assert.doesNotThrow(() => dashboard.render({ runs: [null, 5, { cost: 'x', last: 3 }] }))
})

test('render is terminal safe and masks secrets', (t) => {
  const root = temp(t)
  const request = `fix \x1b[31mred\x1b[0m\x1b]0;title\x07 bell\x07 nl\nrtl\u202e use ${fakeKey} and password=hunter2 at 192.0.2.3`
  writeRun(root, 'alpha', { stage: 'design', request, history: [{ type: '\x1b[2Jstep', at: '2026-12-02T00:00:00.000Z' }] })
  const text = dashboard.render(dashboard.snapshot(root, { ledger: false }))
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/)
  assert.ok(!text.includes(fakeKey))
  assert.ok(!text.includes('hunter2'))
  assert.ok(!text.includes('192.0.2.3'))
  assert.match(text, /\[masked\]/)
  for (const line of dashboard.render(dashboard.snapshot(root, { ledger: false }), { width: 60 }).split('\n')) assert.ok(line.length <= 60)
})

test('ledger of record takes precedence over the run copy', (t) => {
  const root = temp(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  ledger.append(root, row('reserve', 'r1', { limit: 2 }))
  ledger.append(root, row('done', 'r1', { ok: true, usd: 1.5 }))
  ledger.append(root, Object.assign(row('reserve', 'o1', { limit: 3 }), { slug: 'other' }))
  // A run copy that disagrees with the record (written after, so append does not refresh it).
  writeRun(root, 'alpha', { stage: 'implement', history: [] }, [row('reserve', 'x9', { limit: 9 })])
  const snap = dashboard.snapshot(root)
  const a = snap.runs[0]
  assert.equal(a.ledger, 'record')
  assert.equal(a.cost.calls, 1)
  assert.equal(a.cost.knownUSD, 1.5)
  assert.equal(a.cost.pending, 0)
  assert.equal(snap.totals.pendingUSD, 0, 'rows of runs without a .sdlc folder are not shown')
})
