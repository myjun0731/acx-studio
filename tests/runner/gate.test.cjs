'use strict'
// The test gate (design 4.3), roles and export consent (D5) and the example repository (M3a completion items 1-6),
// on the real project that `acx demo` writes. These tests run node --test inside throwaway repositories.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ACX = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner', 'acx.cjs')

let HOST_ENV = {}  // the host markers of the session a test plays (CLAUDECODE=1 or CODEX_*)
function acx(dir, args, input) {
  const env = Object.assign({}, process.env, HOST_ENV)
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', input, env, timeout: 300000 })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr }
}

const ANALYSIS = `# Analysis
## 1. Request summary and goals
maxLength for slugify.
## 3. Requirements
- REQ-001: slugify takes an optional maxLength
  - AC-001-1: a longer slug is cut at the last "-" within maxLength
  - AC-001-2: without the option the result does not change
## 8. Preservation conditions
- KEEP-1: existing tests are not deleted. Unavoidable removals are named here with the reason.
`

const IMPL = `'use strict'
function slugify(text, opts = {}) {
  let s = String(text).normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const max = opts.maxLength
  if (Number.isInteger(max) && max > 0 && s.length > max) {
    const cut = s.slice(0, max + 1).lastIndexOf('-')
    s = (cut > 0 ? s.slice(0, cut) : s.slice(0, max)).replace(/-+$/, '')
  }
  return s
}
module.exports = { slugify }
`

const NEW_TESTS = `'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { slugify } = require('../src/slug.js')
test('TC-01 cuts at the last dash within maxLength', () => {
  assert.strictEqual(slugify('one two three', { maxLength: 9 }), 'one-two')
})
test('TC-02 without maxLength nothing changes', () => {
  assert.strictEqual(slugify('one two three'), 'one-two-three')
})
`

const PLAN = { units: [{ id: 'TC-01', ac: ['AC-001-1'], testFile: 'test/maxlength.test.js' }, { id: 'TC-02', ac: ['AC-001-2'], testFile: 'test/maxlength.test.js', behaviour: 'existing' }] }

const env = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)

// The demo repository, its run approved up to the design (as the Claude session leaves it), and node_modules with a marker.
function approvedDemo() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acx-gate-')), 'demo')
  assert.equal(acx(path.dirname(dir), ['demo', '--dir', dir]).code, 0)
  assert.equal(acx(dir, ['state', 'init', 'maxlen', '--request', 'add maxLength', '--host', 'claude']).code, 0)
  const d = path.join(dir, '.sdlc', 'maxlen')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  assert.equal(acx(dir, ['state', 'approve', 'maxlen', '--stage', 'analysis']).code, 0)
  fs.writeFileSync(path.join(d, '02-design.md'), '# Design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 'maxLength', files: ['src/slug.js'], acceptance: ['AC-001-1', 'AC-001-2'], kind: 'edit', executor: 'workflow' }] }))
  assert.equal(acx(dir, ['state', 'approve', 'maxlen', '--stage', 'design']).code, 0)
  fs.mkdirSync(path.join(dir, 'node_modules', 'keep-me'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'node_modules', 'keep-me', 'index.js'), 'module.exports = 1\n')
  return { dir, d }
}

function implement(dir) {
  fs.writeFileSync(path.join(dir, 'src', 'slug.js'), IMPL)
  const r = handoffStep(dir, 'implement', env({ phase: 'implementation', buildOk: true, failed: [], baseline: { ok: true, failures: [], failedCount: 0 } }))
  assert.equal(r.json.transition, 'implement.ok', r.stderr)
}

// The Codex path: acx run writes the hand-off (exit 3), the session writes the result, acx resume records it.
function handoffStep(dir, step, result) {
  const h = acx(dir, ['run', 'maxlen'])
  assert.equal(h.code, 3, h.stderr)
  assert.match(fs.readFileSync(path.join(dir, h.json.handoff), 'utf8'), new RegExp(`acx hand-off: ${step}`))
  fs.writeFileSync(path.join(dir, h.json.result), JSON.stringify(result))
  return acx(dir, ['resume', 'maxlen'])
}

const testResult = (extra) => env(Object.assign({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, testFiles: ['test/maxlength.test.js'], testPlan: PLAN }, extra))

test('Codex path: deliver from the design approval to report, with the test gate passing (fail -> pass, counts, links)', () => {
  const { dir, d } = approvedDemo()
  implement(dir)
  fs.writeFileSync(path.join(dir, 'test', 'maxlength.test.js'), NEW_TESTS)
  const t = handoffStep(dir, 'test', testResult())
  assert.equal(t.code, 0, t.stderr)
  assert.equal(t.json.gate.status, 'pass', JSON.stringify(t.json.gate.problems))
  const trace = JSON.parse(fs.readFileSync(path.join(d, 'trace.json'), 'utf8'))
  assert.deepEqual(trace.gate.counts, { base: { files: 1, cases: 3 }, head: { files: 2, cases: 5 } })
  const acs = trace.requirements[0].acceptance
  assert.deepEqual(acs.map((a) => [a.id, a.status]), [['AC-001-1', 'met'], ['AC-001-2', 'met']])
  assert.deepEqual(acs[0].results[0], { tc: 'TC-01', test: 'TC-01 cuts at the last dash within maxLength', file: 'test/maxlength.test.js', kind: 'new', base: 'fail', baseFailure: 'assert', head: 'pass' })
  assert.equal(acs[1].results[0].kind, 'preserve')
  assert.equal(typeof trace.gate.separateRun.ms, 'number')
  const r = handoffStep(dir, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r.json.next.call, 'report')
  assert.equal(r.json.next.args.outcome.status, 'completed')
  assert.equal(handoffStep(dir, 'report', env({ phase: 'report', written: true, path: '.sdlc/maxlen/REPORT.md' })).json.next.call, 'end')
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  const steps = st.history.filter((h) => h.type === 'step')
  assert.deepEqual(steps.map((h) => [h.step, h.role, h.adapter]), [['implement', 'implementer', 'session'], ['test', 'author', 'session'], ['review', 'reviewer', 'session'], ['report', 'manager', 'session']])
  assert.equal(steps[2].review, 'single')
  assert.equal(acx(dir, ['validate', 'maxlen']).code, 0)
  // baseRef is read without writing under .git (the Codex sandbox refuses that) and the real node_modules is untouched
  assert.equal(spawnSync('git', ['worktree', 'list'], { cwd: dir, encoding: 'utf8' }).stdout.trim().split(/\r?\n/).length, 1)
  assert.ok(!fs.existsSync(path.join(dir, '.git', 'worktrees')))
  assert.ok(fs.existsSync(path.join(dir, 'node_modules', 'keep-me', 'index.js')))
})

test('a hand-off inside the cycle: Codex fails the gate and recycles, Claude runs cycle 2 to the report; each step keeps its host', () => {
  const { dir, d } = approvedDemo()
  try {
    HOST_ENV = { CODEX_THREAD_ID: 'thread-1' }
    implement(dir)
    // cycle 1 on Codex: the plan names tests that were never written -> the gate fails, the review sends the cycle back
    const t1 = handoffStep(dir, 'test', testResult())
    assert.equal(t1.json.gate.status, 'fail')
    const r1 = handoffStep(dir, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: false }))
    assert.equal(r1.json.transition, 'review.recycle', r1.stderr)
    assert.equal(r1.json.next.call, 'test')  // recycle: write the tests again (needFull), the product code stays
    // the user stops Codex here and opens Claude Code in the same folder: cycle 2 goes on from the state
    HOST_ENV = { CLAUDECODE: '1' }
    assert.equal(acx(dir, ['next', 'maxlen']).json.call, 'test')
    fs.writeFileSync(path.join(dir, 'test', 'maxlength.test.js'), NEW_TESTS)
    const t2 = handoffStep(dir, 'test', testResult())
    assert.equal(t2.json.gate.status, 'pass', JSON.stringify(t2.json.gate.problems))
    assert.equal(handoffStep(dir, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: true })).json.next.call, 'report')
    assert.equal(handoffStep(dir, 'report', env({ phase: 'report', written: true, path: '.sdlc/maxlen/REPORT.md' })).json.next.call, 'end')
    const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
    assert.equal(st.host, 'claude')  // the run was started by the Claude session of approvedDemo (--host claude)
    assert.deepEqual(st.history.filter((h) => h.type === 'step').map((h) => [h.step, h.host]),
      [['implement', 'codex'], ['test', 'codex'], ['review', 'codex'], ['test', 'claude'], ['review', 'claude'], ['report', 'claude']])
    assert.equal(acx(dir, ['validate', 'maxlen']).code, 0)
    assert.equal(acx(dir, ['state', 'verify', 'maxlen']).json.ok, true)
  } finally { HOST_ENV = {} }
})

test('counter-example: an existing test deleted during implement fails the gate (criterion 3); a KEEP exception names it', () => {
  const { dir, d } = approvedDemo()
  implement(dir)
  fs.writeFileSync(path.join(dir, 'test', 'maxlength.test.js'), NEW_TESTS)
  const orig = fs.readFileSync(path.join(dir, 'test', 'slug.test.js'), 'utf8')
  fs.writeFileSync(path.join(dir, 'test', 'slug.test.js'), orig.replace(/\ntest\('trims separators[\s\S]*$/, '\n'))
  const t = handoffStep(dir, 'test', testResult())
  assert.equal(t.json.gate.status, 'fail')
  assert.match(t.json.gate.problems.join('\n'), /tests removed without a KEEP exception .*: test\/slug\.test\.js::trims separators at both ends/)
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  assert.deepEqual([st.loop.lastTest.passed, st.loop.lastTest.gate, st.loop.needFull], [false, 'fail', true])
  const rv = handoffStep(dir, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(rv.json.transition, 'review.recycle', 'a failed gate is never a clean cycle')
  // the gate itself accepts a removal named in the preservation conditions (in a real run that is a revised analysis)
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS + '- KEEP-2: "trims separators at both ends" is removed: covered by TC-01.\n')
  const g = acx(dir, ['trace', 'maxlen'])
  assert.doesNotMatch(JSON.stringify(g.json.problems), /without a KEEP exception/)
})

test('a new test that already passes at baseRef, an unlinked AC and a load failure at baseRef', () => {
  const { dir, d } = approvedDemo()
  implement(dir)
  fs.writeFileSync(path.join(dir, 'test', 'maxlength.test.js'), NEW_TESTS)
  const plan = { units: [{ id: 'TC-02', ac: ['AC-001-1'], testFile: 'test/maxlength.test.js' }] }
  const t = handoffStep(dir, 'test', testResult({ testPlan: plan }))
  const p = t.json.gate.problems.join('\n')
  assert.match(p, /TC-02: passes at baseRef too/)
  assert.match(p, /AC-001-2: no test unit is linked to it/)
  // a test file that needs a module the change adds fails to load at baseRef: counted as a failure of kind load
  fs.writeFileSync(path.join(dir, 'src', 'cut.js'), 'module.exports = (s, n) => s.slice(0, n)\n')
  fs.writeFileSync(path.join(dir, 'test', 'cut.test.js'), "const test = require('node:test'); const assert = require('node:assert'); const cut = require('../src/cut.js')\ntest('TC-03 cut keeps the head', () => assert.strictEqual(cut('abc', 2), 'ab'))\n")
  fs.writeFileSync(path.join(d, 'run', 'test-plan.json'), JSON.stringify({ units: PLAN.units.concat([{ id: 'TC-03', ac: ['AC-001-1'], testFile: 'test/cut.test.js' }]) }))
  const g = acx(dir, ['trace', 'maxlen'])
  assert.equal(g.json.status, 'pass', JSON.stringify(g.json.problems))
  const trace = JSON.parse(fs.readFileSync(path.join(d, 'trace.json'), 'utf8'))
  const tc3 = trace.requirements[0].acceptance[0].results.find((r) => r.tc === 'TC-03')
  assert.deepEqual([tc3.base, tc3.baseFailure], ['fail', 'load'])
})

test('an AC no test can check sits under checks: linked, reported manual; checks alone or without a reason are refused', () => {
  const { dir, d } = approvedDemo()
  implement(dir)
  fs.writeFileSync(path.join(dir, 'test', 'maxlength.test.js'), NEW_TESTS)
  assert.equal(handoffStep(dir, 'test', testResult()).json.gate.status, 'pass')
  const planFile = path.join(d, 'run', 'test-plan.json')
  const check = { ac: ['AC-001-2'], how: 'review', reason: 'calls without options keep their output: confirmed in review' }
  fs.writeFileSync(planFile, JSON.stringify({ units: [PLAN.units[0]], checks: [check] }))
  const g = acx(dir, ['trace', 'maxlen'])
  assert.equal(g.json.status, 'pass', JSON.stringify(g.json.problems))
  assert.ok(g.json.warnings.some((w) => /AC-001-2 \(review\)/.test(w)))
  const ac = JSON.parse(fs.readFileSync(path.join(d, 'trace.json'), 'utf8')).requirements[0].acceptance
  assert.deepEqual(ac.map((a) => [a.id, a.status]), [['AC-001-1', 'met'], ['AC-001-2', 'manual']])
  assert.equal(acx(dir, ['validate', 'maxlen']).code, 0)
  fs.writeFileSync(planFile, JSON.stringify({ units: [], checks: [{ ac: ['AC-001-1', 'AC-001-2'], how: 'manual', reason: 'nothing here can be tested at all' }] }))
  assert.match(acx(dir, ['trace', 'maxlen']).json.problems.join('\n'), /at least one AC must be checked by a test/)
  fs.writeFileSync(planFile, JSON.stringify({ units: [PLAN.units[0]], checks: [{ ac: ['AC-001-2'], how: 'review', reason: '' }] }))
  const bad = acx(dir, ['trace', 'maxlen']).json.problems.join('\n')
  assert.match(bad, /needs ac, how .* and a reason/)
  assert.match(bad, /AC-001-2: no test unit is linked to it/)
})

test('a repository without node tests is "unverified", never a pass', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-nt-'))
  spawnSync('git', ['init', '-q'], { cwd: dir })
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'i'], { cwd: dir })
  acx(dir, ['state', 'init', 'x', '--request', 'r'])
  const g = acx(dir, ['trace', 'x'])
  assert.equal(g.code, 2)
  assert.equal(g.json.status, 'unverified')
})

test('commit exclusion: git add -A and npm pack --dry-run leave .sdlc/ out (criterion 4)', () => {
  const { dir } = approvedDemo()
  spawnSync('git', ['add', '-A'], { cwd: dir })
  assert.doesNotMatch(spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }).stdout, /\.sdlc|\.acx/)
  const npm = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' })
  if (npm.status !== 0) { test.skip?.('npm not available'); return }
  const files = JSON.parse(npm.stdout)[0].files.map((f) => f.path)
  assert.ok(files.includes('src/slug.js'))
  assert.ok(!files.some((f) => /^\.sdlc|^\.acx/.test(f)), files.join(','))
})

test('export consent: refused outside a terminal; external adapters fall back to the session with every missing item', () => {
  const { dir } = approvedDemo()
  const g = acx(dir, ['config', 'consent', '--grant'])
  assert.equal(g.code, 2)
  assert.match(g.stderr, /interactive terminal only/)
  assert.equal(acx(dir, ['config', 'consent', '--show']).json.valid, false)
  // roles asks for an external implementer: without consent, allowExternal and limits it stays the session, and says why
  const cfg = path.join(dir, 'acx.config.json')
  fs.writeFileSync(cfg, JSON.stringify({ roles: { implementer: 'claude-cli' }, crossReview: { enabled: true, allowExternal: true }, policy: { totalUSD: 5, perCallUSD: 1 } }))
  assert.equal(acx(dir, ['config', 'check']).code, 0)
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'cfg'], { cwd: dir })
  acx(dir, ['state', 'init', 'ext', '--request', 'ext'])
  const d = path.join(dir, '.sdlc', 'ext')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  acx(dir, ['state', 'approve', 'ext', '--stage', 'analysis'])
  fs.writeFileSync(path.join(d, '02-design.md'), 'd')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 't', files: [] }] }))
  acx(dir, ['state', 'approve', 'ext', '--stage', 'design'])
  const n = acx(dir, ['next', 'ext']).json
  assert.deepEqual([n.role, n.adapter], ['implementer', 'session'])
  assert.ok(n.fallback.some((m) => /no export consent/.test(m)))
  assert.ok(!n.fallback.some((m) => /dollar limit|allowExternal/.test(m)), 'limits and allowExternal are set')
  // with exports off, the setting is the first reason shown, before a missing program
  const off = require('../../plugins/sdlc/runner/lib/config.cjs').externalCheck(dir, { config: { crossReview: { enabled: true, allowExternal: false } } }, 'claude-cli')
  assert.match(off.missing[0], /allowExternal/)
  // an invalid role setting is refused when a run starts
  fs.writeFileSync(cfg, JSON.stringify({ roles: { reviewer: 'mock' } }))
  assert.equal(acx(dir, ['state', 'init', 'bad', '--request', 'b']).code, 2)
})
