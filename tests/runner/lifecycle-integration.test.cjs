'use strict'
// ACX #38: one run end to end through both runner entrypoints (plugins/sdlc and codex/sdlc), offline, in disposable git
// repositories. The same request starts the run; the user gates hold; a failed predecessor keeps its dependent task out
// of the retry; the run is interrupted (stale execution claim), a defaultProfile is committed, and the run resumes on the
// same or the other host with its approvals preserved, without a second record of any step and without an external call.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const RUNNERS = { claude: path.join(ROOT, 'plugins', 'sdlc', 'runner'), codex: path.join(ROOT, 'codex', 'sdlc', 'runner') }
const MARKERS = { claude: { CLAUDECODE: '1' }, codex: { CODEX_THREAD_ID: 'lifecycle-thread' } }
const state = require(path.join(RUNNERS.claude, 'lib', 'state.cjs'))

const REQUEST = 'Add a retry limit to the sync client'
const base = { policy: { totalUSD: 5, perCallUSD: 1, maxPromptBytes: 2048 }, crossReview: { enabled: true, allowExternal: true }, roles: { implementer: 'claude-cli' } }
const withDefault = { ...base, defaultProfile: 'local', profiles: {
  local: { roles: { implementer: 'session' }, crossReview: { allowExternal: false } },
  small: { policy: { totalUSD: 2, maxPromptBytes: 512 } },
} }
const ANALYSIS = '# Analysis\n## 3. Requirements\n- REQ-001: a retry limit\n  - AC-001-1: the client stops after the limit\n## 8. Preservation conditions\n- KEEP-1: existing tests are not deleted.\n'
const TASKS = { testCmd: 'npm test', tasks: [
  { id: 'TASK-1', title: 'limit option', files: ['a.js'], kind: 'edit', executor: 'workflow' },
  { id: 'TASK-2', title: 'use the limit', files: ['b.js'], dependsOn: ['TASK-1'], kind: 'edit', executor: 'workflow' },
  { id: 'TASK-3', title: 'docs', files: ['c.js'], kind: 'edit', executor: 'workflow' },
] }
const env = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)
const mentionsDefault = (list) => Array.isArray(list) && list.some((w) => /defaultProfile/.test(String(w)))

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-lifecycle-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.org', ...args], { cwd: root })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'initial')
  const writeConfig = (obj, msg) => {
    fs.writeFileSync(path.join(root, 'acx.config.json'), JSON.stringify(obj, null, 2) + '\n')
    git('add', '--', 'acx.config.json')
    git('commit', '-q', '-m', msg)
  }
  // One entrypoint per host, run with that host's session marker only.
  const cli = (host) => (code, ...args) => {
    const e = Object.assign({}, process.env, MARKERS[host])
    delete e.NODE_TEST_CONTEXT
    const r = spawnSync(process.execPath, [path.join(RUNNERS[host], 'acx.cjs'), ...args], { cwd: root, encoding: 'utf8', env: e, timeout: 120000 })
    if (code !== null) assert.equal(r.status, code, `${host} acx ${args.join(' ')}\n${r.stderr}${r.stdout}`)
    let json = null
    try { json = JSON.parse(r.stdout) } catch { /* not JSON */ }
    return { status: r.status, json, stderr: r.stderr }
  }
  return { root, writeConfig, cli }
}

const dirOf = (root, slug) => state.dirOf(root, slug)
const stateHash = (root, slug) => crypto.createHash('sha256').update(fs.readFileSync(state.stateFile(root, slug))).digest('hex')
const steps = (root, slug) => state.load(root, slug).history.filter((h) => h.type === 'step')
const claims = (root, slug) => fs.readdirSync(dirOf(root, slug)).filter((f) => /^\.execution-r\d+\.json$/.test(f))
const clone = (x) => JSON.parse(JSON.stringify(x))

// acx run writes the hand-off for `step` (exit 3); the session writes its result; acx resume records it once.
function handoff(run, root, slug, step, result) {
  const h = run(3, 'run', slug, '--json')
  assert.equal(h.json.waiting, 'session')
  assert.equal(h.json.next.call, step)
  assert.match(fs.readFileSync(path.join(root, h.json.handoff), 'utf8'), new RegExp(`acx hand-off: ${step}`))
  fs.writeFileSync(path.join(root, h.json.result), JSON.stringify(result))
  const r = run(0, 'resume', slug, '--json')
  // the result was consumed: a second resume waits or reports completion and records nothing
  const before = stateHash(root, slug)
  const repeated = run(step === 'report' ? 2 : 3, 'resume', slug, '--json')
  if (step === 'report') assert.match(repeated.stderr, /no pending hand-off/)
  assert.equal(stateHash(root, slug), before, 'a repeated resume must not record the step again')
  return { h, r }
}

function assertNoExternalEffects(run, root, slug) {
  const calls = run(0, 'calls', slug, '--json').json
  assert.deepEqual(calls.calls, [])
  assert.equal(calls.spentUSD, 0)
  assert.equal(calls.ledger.ok, true)
  assert.deepEqual(run(0, 'job', 'list', slug, '--json').json.jobs, [])
}

function lifecycle(t, startHost, resumeHost) {
  const { root, writeConfig, cli } = setup(t)
  const A = cli(startHost)
  const B = cli(resumeHost)
  const slug = 'life'
  writeConfig(base, 'base config without profiles')

  // 1. the request starts the run at the analysis user gate; the same request resumes it
  const first = A(3, 'request', '--host', startHost, '--slug', slug, '--json', '--', REQUEST).json
  assert.equal(first.resumed, false)
  assert.deepEqual([first.next.call, first.next.gate, first.next.args.request], ['analyze', 'user', REQUEST])
  assert.equal(A(3, 'request', '--host', startHost, '--slug', slug, '--json', '--', REQUEST).json.resumed, true)
  assert.equal(A(2, 'request', '--host', startHost, '--slug', slug, '--json', '--', 'another request').status, 2, 'slug collision')
  const initial = state.load(root, slug)
  assert.equal(initial.host, startHost)
  assert.equal(initial.config.profile, undefined)
  const initialConfig = JSON.stringify(initial.config)

  // 2. approval gates: nothing skips a stage, run never approves, record cannot jump ahead
  const early = path.join(root, '.early.json')
  fs.writeFileSync(early, JSON.stringify(env({ phase: 'implementation', buildOk: true, failed: [] })))
  A(2, 'state', 'approve', slug, '--stage', 'design')
  A(2, 'state', 'record', slug, '--step', 'implement', '--result', early)
  assert.equal(A(3, 'run', slug, '--json').json.next.call, 'analyze')
  A(2, 'state', 'approve', slug, '--stage', 'analysis') // no 01-analysis.md yet
  assert.equal(state.load(root, slug).approvals.length, 0)
  fs.writeFileSync(path.join(dirOf(root, slug), '01-analysis.md'), ANALYSIS)
  A(0, 'state', 'approve', slug, '--stage', 'analysis', '--score', '90', '--target', '85', '--rounds', '1', '--json')
  const design = A(3, 'run', slug, '--json').json
  assert.deepEqual([design.waiting, design.next.call], ['session', 'design'])
  A(2, 'state', 'record', slug, '--step', 'implement', '--result', early)
  assert.equal(state.load(root, slug).approvals.length, 1)
  fs.writeFileSync(path.join(dirOf(root, slug), '02-design.md'), '# Design\n')
  fs.writeFileSync(path.join(dirOf(root, slug), '02-tasks.json'), JSON.stringify(TASKS))
  A(0, 'state', 'approve', slug, '--stage', 'design', '--json')
  const approvals = clone(state.load(root, slug).approvals)
  assert.deepEqual(approvals.map((a) => a.stage), ['analysis', 'design'])
  // both entrypoints agree on the next call of the same run
  const { fallback: own, ...claudePlan } = cli('claude')(0, 'next', slug, '--json').json
  const { fallback: external, ...codexPlan } = cli('codex')(0, 'next', slug, '--json').json
  assert.match(own[0], /own model family/)
  assert.match(external[0], /no export consent/)
  assert.deepEqual(claudePlan, codexPlan)

  // 3. predecessor failure: TASK-1 fails, TASK-2 (depends on it) is not done; the retry carries both, TASK-3 stays done
  const attempt = handoff(A, root, slug, 'implement', env({ phase: 'implementation', status: 'degraded', buildOk: true, failed: ['TASK-1', 'TASK-2'],
    baseline: { ok: true, failures: [], failedCount: 0 } }))
  assert.deepEqual(attempt.h.json.next.args.batches, [['TASK-1', 'TASK-3'], ['TASK-2']])
  assert.equal(attempt.h.json.next.adapter, 'session', 'no consent: the external implementer is never called')
  assert.match(fs.readFileSync(path.join(root, attempt.h.json.handoff), 'utf8'), /Do not run tasks whose prerequisites failed/)
  assert.equal(attempt.r.json.transition, 'implement.retry')
  assert.deepEqual(attempt.r.json.next.args.only, ['TASK-1', 'TASK-2'])
  assert.deepEqual(attempt.r.json.next.args.batches, [['TASK-1'], ['TASK-2']])
  assert.deepEqual(steps(root, slug).at(-1).failed, ['TASK-1', 'TASK-2'])
  const job = require(path.join(RUNNERS[startHost], 'lib', 'job.cjs'))
  const partial = job.retryPlan(TASKS.tasks, ['TASK-2'], state.load(root, slug))
  assert.deepEqual([partial.batches, partial.blocked], [[], ['TASK-2']], 'retrying only the dependent task is blocked by its failed predecessor')

  // 4. interruption: the retry was handed off, then the process was killed while it held the execution claim
  const retry = A(3, 'run', slug, '--json').json
  assert.deepEqual(retry.next.args.only, ['TASK-1', 'TASK-2'])
  assert.deepEqual(claims(root, slug), [], 'a hand-off releases its claim')
  const st = state.load(root, slug)
  const dead = spawnSync(process.execPath, ['-e', '']).pid
  const claim = path.join(dirOf(root, slug), `.execution-r${st.revision}.json`)
  fs.writeFileSync(claim, JSON.stringify({ action: 'resume', pid: dead, at: new Date().toISOString(), revision: st.revision, stage: st.stage, hash: stateHash(root, slug) }))
  const frozen = stateHash(root, slug)
  for (const args of [['run', slug], ['resume', slug], ['state', 'record', slug, '--step', 'implement', '--result', early]]) {
    const r = B(2, ...args, '--json')
    assert.match(r.stderr, /active or interrupted execution/)
  }
  assert.equal(stateHash(root, slug), frozen, 'refused commands leave the state untouched')
  assert.equal(steps(root, slug).length, 1)

  // 5. a defaultProfile is committed while the run is stopped: the old run verifies with a warning and keeps its snapshot
  writeConfig(withDefault, 'add profiles and defaultProfile')
  const v = B(0, 'state', 'verify', slug, '--json').json
  assert.equal(v.ok, true, JSON.stringify(v.problems))
  assert.ok(mentionsDefault(v.warnings), JSON.stringify(v.warnings))
  assertNoExternalEffects(B, root, slug)
  // recovery as the refusal says: nothing to roll back, rewind to design with a reason, re-approve the unchanged design
  const rw = B(0, 'state', 'rewind', slug, '--to', 'design', '--reason', 'interrupted implement retry', '--json').json
  assert.equal(rw.state.revision, st.revision + 1)
  assert.equal(fs.existsSync(claim), false, 'the dead claim of the old revision is cleared')
  assert.ok(fs.existsSync(path.join(dirOf(root, slug), `rev-${st.revision}`, 'handoff', 'implement.md')), 'the old hand-off is archived, never consumed')
  assert.deepEqual(state.load(root, slug).approvals, [approvals[0]], 'the analysis approval is preserved as it was')
  B(0, 'state', 'approve', slug, '--stage', 'design', '--json')
  const reapproved = state.load(root, slug).approvals
  assert.deepEqual(reapproved[0], approvals[0])
  assert.deepEqual([reapproved[1].hashes, reapproved[1].commands], [approvals[1].hashes, approvals[1].commands])
  assert.equal(JSON.stringify(state.load(root, slug).config), initialConfig, 'the run keeps its config snapshot')

  // 6. resume on the other (or same) host: the fresh plan has no stale blocker, then deliver to the end
  const impl = handoff(B, root, slug, 'implement', env({ phase: 'implementation', buildOk: true, failed: [] }))
  assert.deepEqual(impl.h.json.next.args.batches, [['TASK-1', 'TASK-3'], ['TASK-2']])
  assert.equal(impl.h.json.next.adapter, 'session')
  assert.ok(mentionsDefault(impl.h.json.warnings), JSON.stringify(impl.h.json.warnings))
  assert.equal(impl.r.json.transition, 'implement.ok')
  // a repeated run of a waiting step rewrites the same hand-off and records nothing
  const once = B(3, 'run', slug, '--json').json
  const hash = stateHash(root, slug)
  assert.deepEqual(B(3, 'run', slug, '--json').json.next, once.next)
  assert.equal(stateHash(root, slug), hash)
  fs.writeFileSync(path.join(root, once.result), JSON.stringify(env({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, testFiles: ['a.test.js'] })))
  const tested = B(0, 'resume', slug, '--json').json
  assert.equal(tested.gate.status, 'unverified')
  assert.equal(tested.next.call, 'review')
  B(3, 'resume', slug, '--json')
  const reviewed = handoff(B, root, slug, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(reviewed.r.json.next.call, 'report')
  assert.equal(reviewed.r.json.next.args.outcome.status, 'partial')
  const reported = handoff(B, root, slug, 'report', env({ phase: 'report', written: true, path: `.sdlc/${slug}/REPORT.md` }))
  assert.equal(reported.r.json.next.call, 'end')
  assert.equal(B(0, 'run', slug, '--json').json.done, true)

  // 7. one record per step, each with the host that ran it; approvals, snapshot and cost unchanged
  const final = state.load(root, slug)
  assert.equal(final.stage, 'done')
  assert.equal(final.host, startHost)
  assert.equal(final.config.profile, undefined)
  assert.equal(JSON.stringify(final.config), initialConfig)
  assert.deepEqual(steps(root, slug).map((h) => [h.step, h.transition, h.host]), [
    ['implement', 'implement.retry', startHost],
    ['implement', 'implement.ok', resumeHost],
    ['test', 'test.review', resumeHost],
    ['review', reviewed.r.json.transition, resumeHost],
    ['report', 'report.done', resumeHost],
  ])
  assert.deepEqual(final.history.filter((h) => h.type === 'approve').map((h) => h.stage), ['analysis', 'design', 'design'])
  assert.equal(final.history.filter((h) => h.type === 'rewind').length, 1)
  assert.deepEqual(final.approvals[0], approvals[0])
  assert.deepEqual(claims(root, slug), [])
  assertNoExternalEffects(B, root, slug)
  assert.equal(B(0, 'validate', slug, '--json').json.ok, true)
  // the same request again resumes the finished run, still unprofiled; a new request takes the default profile
  const again = B(0, 'request', '--host', resumeHost, '--slug', slug, '--json', '--', REQUEST).json
  assert.deepEqual([again.resumed, again.stage, again.next.call], [true, 'done', 'end'])
  assert.ok(mentionsDefault(again.warnings), JSON.stringify(again.warnings))
  assert.equal(state.load(root, slug).config.profile, undefined)
  const fresh = B(3, 'request', '--host', resumeHost, '--slug', 'fresh', '--json', '--', 'another request').json
  assert.equal(fresh.resumed, false)
  assert.equal(state.load(root, 'fresh').config.profile, 'local')
  assert.equal(state.load(root, 'fresh').approvals.length, 0)
}

for (const [startHost, resumeHost] of [['claude', 'claude'], ['codex', 'codex'], ['codex', 'claude'], ['claude', 'codex']]) {
  test(`lifecycle ${startHost} -> ${resumeHost}: gates, predecessor failure, interruption, defaultProfile, resume`, (t) => lifecycle(t, startHost, resumeHost))
}

test('the same request through both entrypoints gives the same run, gate and next call', (t) => {
  const seen = {}
  for (const host of ['claude', 'codex']) {
    const { root, writeConfig, cli } = setup(t)
    writeConfig(base, 'base config')
    const run = cli(host)
    const r = run(3, 'request', '--host', host, '--json', '--', REQUEST).json
    assert.equal(state.load(root, r.slug).host, host)
    assert.equal(run(3, 'request', '--host', host, '--json', '--', REQUEST).json.resumed, true)
    const other = cli(host === 'claude' ? 'codex' : 'claude')(3, 'request', '--json', '--', REQUEST).json
    assert.equal(other.slug, r.slug)
    assert.equal(other.resumed, true)
    assert.equal(state.load(root, r.slug).host, host, 'resuming from the other host keeps the starting host')
    assert.equal(state.load(root, r.slug).approvals.length, 0)
    seen[host] = { slug: r.slug, stage: r.stage, next: { ...r.next, args: { ...r.next.args, dir: undefined } } }
  }
  assert.deepEqual(seen.claude, seen.codex)
  assert.match(seen.claude.slug, /^request-[0-9a-f]{16}$/)
})
