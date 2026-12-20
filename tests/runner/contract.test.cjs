'use strict'
// Contract conformance (design 4.4 "verification", part (가)): the Claude Workflow results of the sdlc steps, produced by
// scripts/wfmock.cjs with synthesized agent replies, match schemas/sdlc/stage-result.schema.json, carry the fields the state
// tool's transition table reads, and go through `transitions.decide` like a Codex session result does. Part (나) is
// transitions.test.cjs.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const REPO = path.join(__dirname, '..', '..')
const schema = require(path.join(REPO, 'plugins', 'sdlc', 'runner', 'lib', 'schema.cjs'))
const transitions = require(path.join(REPO, 'plugins', 'sdlc', 'runner', 'lib', 'transitions.cjs'))

function wfmock(step, args, rules) {
  const argv = [path.join(REPO, 'scripts', 'wfmock.cjs'), '--workflow', `plugins/sdlc/workflows/${step}.js`, '--args', JSON.stringify(args)]
  if (rules) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-replies-'))
    fs.writeFileSync(path.join(dir, 'replies.json'), JSON.stringify({ rules }))
    argv.push('--replies', dir)
  }
  const r = spawnSync(process.execPath, argv, { cwd: REPO, encoding: 'utf8', timeout: 120000 })
  const out = JSON.parse(r.stdout)
  assert.equal(out.status, 'ok', r.stderr)
  return out.result
}

const CASES = {
  implement: { args: { dir: '.sdlc/x', checkpointCmd: 'npm test' }, fields: ['buildOk'], phase: 'implementation' },
  test: { args: { dir: '.sdlc/x', mode: 'full', testCmd: 'npm test' }, fields: ['mode', 'passed', 'planFailed', 'writeFailed', 'partialWrite', 'testFiles'], phase: 'test' },
  review: { args: { dir: '.sdlc/x', baseRef: 'HEAD', testCmd: 'npm test' }, fields: ['unresolvedHigh'], phase: 'review' },
  report: { args: { dir: '.sdlc/x', baseRef: 'HEAD', outcome: { status: 'completed', blocker: null }, history: [] }, fields: ['written', 'path'], phase: 'report' },
}

for (const [step, c] of Object.entries(CASES)) {
  test(`${step}: the Workflow result matches stage-result.schema.json and feeds the transition table`, () => {
    const r = wfmock(step, c.args)
    assert.deepEqual(schema.validate(schema.load('stage-result.schema.json'), r), [])
    assert.equal(r.phase, c.phase)
    for (const f of c.fields) assert.ok(Object.prototype.hasOwnProperty.call(r, f), `${step} result lacks ${f}`)
    const d = transitions.decide(step, r, transitions.freshLoop())
    assert.ok(transitions.constants().transitions.some((t) => t.id === d.id), d.id)
  })
}

test('test: the plan\'s TC ids come back as testPlan matching test-plan.schema.json', () => {
  const rules = [{ type: 'agent', label: '^test plan$', reply: { testCmd: 'npm test', units: [{ testFile: 'test/max.test.js', cases: ['TC-01: covers AC-001-1 — cut', 'TC-02: covers AC-001-2 — unchanged'], tcs: [{ id: 'TC-01', ac: ['AC-001-1'] }, { id: 'TC-02', ac: ['AC-001-2'], behaviour: 'existing' }] }] }, merge: false }]
  const r = wfmock('test', CASES.test.args, rules)
  assert.deepEqual(schema.validate(schema.load('test-plan.schema.json'), r.testPlan), [])
  assert.deepEqual(r.testPlan.units.map((u) => [u.id, u.ac, u.testFile, u.behaviour]), [['TC-01', ['AC-001-1'], 'test/max.test.js', undefined], ['TC-02', ['AC-001-2'], 'test/max.test.js', 'existing']])
})

test('analyze: the analysis template asks for the preservation conditions read by the gate', () => {
  const src = fs.readFileSync(path.join(REPO, 'plugins', 'sdlc', 'workflows', 'analyze.js'), 'utf8')
  const { KEEP_HEADING } = require(path.join(REPO, 'plugins', 'sdlc', 'runner', 'lib', 'analysis.cjs'))
  const line = /'(## 8\. Preservation conditions[^']*)'/.exec(src)
  assert.ok(line, 'section 8 missing from the analyze template')
  assert.match(line[1], KEEP_HEADING)
})

test('constants.json authoring (the Codex runner\'s analyze/design format and criteria) equals the Workflow sources', () => {
  const C = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'sdlc', 'constants.json'), 'utf8'))
  for (const [stage, file] of [['analysis', 'analyze.js'], ['design', 'design.js']]) {
    const s = fs.readFileSync(path.join(REPO, 'plugins', 'sdlc', 'workflows', file), 'utf8')
    const ti = s.indexOf('const TEMPLATE =')
    const template = new Function(`return (${s.slice(ti + 'const TEMPLATE ='.length, s.indexOf('\n\nconst roundPath', ti))})`)()
    const ci = s.indexOf('const DEFAULT_CRITERIA = [')
    const criteria = new Function(`return (${s.slice(ci + 'const DEFAULT_CRITERIA ='.length, s.indexOf('\n]\n', ci) + 2)})`)()
    assert.equal(C.authoring[stage].template, template, `${file} TEMPLATE changed: update constants.json authoring.${stage}`)
    assert.deepEqual(C.authoring[stage].criteria, criteria, `${file} DEFAULT_CRITERIA changed: update constants.json authoring.${stage}`)
  }
})
