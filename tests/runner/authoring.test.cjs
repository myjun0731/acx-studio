'use strict'
// Codex-side analyze and design (M3b): the hand-off carries the Workflow format and criteria, the session drafts and
// self-scores, the other model family's scores replace the self-scores when export is allowed, and the stage stops at the
// user's approval. Fake `claude`/`codex` programs stand in for the external scorer (no real call).
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const RUNNER = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner')
const ACX = path.join(RUNNER, 'acx.cjs')
const C = require(path.join(RUNNER, 'schemas', 'constants.json'))

const FAKE = `'use strict'
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.readFileSync(0, 'utf8')
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, args[0] + '\\n')
const reply = JSON.parse(process.env.FAKE_REPLY)
const session = args[args.indexOf('--session-id') + 1]
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: session, uuid: 'req-1', total_cost_usd: 0.01, usage: {}, modelUsage: { 'claude-fake': {} }, structured_output: reply }))
`

function fakeBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-fakebin-'))
  fs.writeFileSync(path.join(dir, 'fake.js'), FAKE)
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'claude.cmd'), '@ECHO off\r\n"%dp0%\\fake.js" %*\r\n')
  else { fs.writeFileSync(path.join(dir, 'claude'), `#!/usr/bin/env node\nrequire(${JSON.stringify(path.join(dir, 'fake.js'))})\n`); fs.chmodSync(path.join(dir, 'claude'), 0o755) }
  return dir
}

function acx(dir, args, env) {
  const e = Object.assign({}, process.env, env || {})
  // Windows inherits Path as well as PATH. Only dispatch to the fixture.
  if (env && env.PATH) {
    if (process.platform === 'win32') for (const key of Object.keys(e)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete e[key]
    const hit = require(path.join(RUNNER, 'lib', 'adapters.cjs')).resolve('claude', e)
    assert.equal(hit?.dir, env.PATH.split(path.delimiter)[0])
  }
  delete e.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', env: e, timeout: 120000 })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, json, stderr: r.stderr }
}

function demo() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-auth-')), 'demo')
  assert.equal(acx(path.dirname(dir), ['demo', '--dir', dir]).code, 0)
  return dir
}

const scores = (v, gap = '') => ({ scores: C.authoring.analysis.criteria.map((c) => ({ key: c.key, score: v, gap })) })
const designScores = (v) => ({ scores: C.authoring.design.criteria.map((c) => ({ key: c.key, score: v, gap: '' })) })
const env = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)
const ANALYSIS = '# Analysis\n## 1. Request summary and goals\nmaxLength\n## 3. Requirements\n- REQ-001: maxLength\n  - AC-001-1: cut at the last dash\n'
const KEEP = '## 8. Preservation conditions\n- KEEP-1: Existing test cases are not deleted.\n'

// One round: acx run (hand-off), the session's document and result, acx resume.
function round(dir, slug, write, result, e) {
  const h = acx(dir, ['run', slug], e)
  assert.equal(h.code, 3, h.stderr)
  write()
  fs.writeFileSync(path.join(dir, h.json.result), JSON.stringify(result))
  return Object.assign(acx(dir, ['resume', slug], e), { handoff: fs.readFileSync(path.join(dir, h.json.handoff), 'utf8') })
}

test('Codex path: analysis and design drafted round by round, self-scored, stopping at the user gate', () => {
  const dir = demo()
  const d = path.join(dir, '.sdlc', 'm')
  assert.equal(acx(dir, ['state', 'init', 'm', '--request', 'add maxLength to slugify', '--host', 'codex', '--quality-analysis', 'standard']).code, 0)
  // round 1: no preservation conditions -> not passed whatever the score; the gap names section 8
  const r1 = round(dir, 'm', () => fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS), env({ phase: 'analysis', path: '.sdlc/m/01-analysis.md', quality: scores(95) }))
  assert.equal(r1.code, 0, r1.stderr)
  assert.match(r1.handoff, /## 8\. Preservation conditions/)
  assert.match(r1.handoff, /completeness \(3\)/)
  assert.match(r1.handoff, /add maxLength to slugify/)
  assert.equal(r1.json.draft.passed, false)
  assert.equal(r1.json.draft.scoring, 'single')
  assert.match(r1.json.draft.gaps[0], /Preservation conditions/)
  assert.equal(r1.json.next.call, 'analyze')
  assert.equal(r1.json.next.args.round, 2)
  // round 2: with KEEP, scores over the standard target (75/60) -> the user gate
  const r2 = round(dir, 'm', () => fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS + KEEP), env({ phase: 'analysis', quality: scores(80) }))
  assert.match(r2.handoff, /close these gaps/)
  assert.equal(r2.code, 3)
  assert.equal(r2.json.next.call, 'approve')
  assert.equal(r2.json.next.score, 80)
  assert.ok(fs.existsSync(path.join(d, 'run', 'rounds', '01-analysis.r1.md')))
  const w = acx(dir, ['run', 'm'])
  assert.equal(w.code, 3)
  assert.equal(w.json.waiting, 'user')
  // the user approves (here: the test), then design
  assert.equal(acx(dir, ['state', 'approve', 'm', '--stage', 'analysis', '--score', '80', '--target', '75', '--rounds', '2', '--scoring', 'single']).code, 0)
  const bad = round(dir, 'm', () => {
    fs.writeFileSync(path.join(d, '02-design.md'), '# Design\n')
    fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ tasks: [{ title: 'no id' }] }))
  }, env({ phase: 'design', quality: designScores(90) }))
  assert.equal(bad.code, 2)
  assert.match(bad.stderr, /02-tasks\.json does not match/)
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 'maxLength', files: ['src/slug.js'], acceptance: ['AC-001-1'], kind: 'edit', executor: 'workflow' }] }))
  const ok = acx(dir, ['resume', 'm'])
  assert.equal(ok.code, 3, ok.stderr)
  assert.equal(ok.json.next.call, 'approve')
  assert.equal(acx(dir, ['state', 'approve', 'm', '--stage', 'design']).code, 0)
  assert.equal(acx(dir, ['next', 'm']).json.call, 'implement')
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  assert.deepEqual(st.history.filter((h) => h.type === 'draft').map((h) => [h.stage, h.round, h.passed]), [['analysis', 1, false], ['analysis', 2, true], ['design', 1, true]])
  assert.equal(acx(dir, ['validate', 'm']).code, 0)
})

test('a stalled score ends the drafting at the user gate (not passed)', () => {
  const dir = demo()
  const d = path.join(dir, '.sdlc', 'm')
  acx(dir, ['state', 'init', 'm', '--request', 'r', '--host', 'codex'])
  let last
  for (let i = 0; i < 3; i++) last = round(dir, 'm', () => fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS + KEEP), env({ phase: 'analysis', quality: scores(50, 'thin') }))
  assert.equal(last.json.next.call, 'approve')
  assert.equal(last.json.next.passed, false)
  assert.match(last.json.next.note, /score stopped improving/)
})

test('with export allowed the other model family scores the document, and its scores count', () => {
  const dir = demo()
  const d = path.join(dir, '.sdlc', 'm')
  fs.writeFileSync(path.join(dir, 'acx.config.json'), JSON.stringify({ crossReview: { enabled: true, allowExternal: true }, policy: { totalUSD: 1, perCallUSD: 0.2 } }))
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'cfg'], { cwd: dir })
  require(path.join(RUNNER, 'lib', 'config.cjs')).grantConsent(require(path.join(RUNNER, 'lib', 'util.cjs')).repoRoot(dir), { interactive: true })
  acx(dir, ['state', 'init', 'm', '--request', 'r', '--host', 'codex'])
  const bin = fakeBin()
  const log = path.join(bin, 'log')
  const e = { PATH: bin + path.delimiter + process.env.PATH, FAKE_LOG: log, FAKE_REPLY: JSON.stringify(scores(40, 'no evidence')) }
  const r = round(dir, 'm', () => fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS + KEEP), env({ phase: 'analysis', quality: scores(99) }), e)
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.json.draft.scoring, 'cross')
  assert.equal(r.json.draft.score, 40)
  assert.ok(r.json.draft.callId)
  assert.equal(fs.readFileSync(log, 'utf8').trim(), '-p')
  assert.equal(acx(dir, ['calls', 'm'], e).json.calls[0].purpose, 'score')
})
