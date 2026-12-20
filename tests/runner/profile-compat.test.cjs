'use strict'
// Runs started before a profile existed stay usable when a valid defaultProfile is added later: verify passes with a
// warning, local steps continue, the stored snapshot is kept, external calls stay off, and new runs take the default.
// Real drift of the base settings and a changed named profile are still refused.
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const src = path.resolve(__dirname, '../../plugins/sdlc/runner')
const config = require(path.join(src, 'lib/config.cjs'))
const state = require(path.join(src, 'lib/state.cjs'))
const runner = path.join(src, 'acx.cjs')

const base = { policy: { totalUSD: 5, perCallUSD: 1, maxPromptBytes: 2048 }, crossReview: { enabled: true, allowExternal: true }, roles: { implementer: 'claude-cli' } }
const profiles = {
  local: { roles: { implementer: 'session' }, crossReview: { allowExternal: false } },
  small: { policy: { totalUSD: 2, maxPromptBytes: 512 } },
}
const withDefault = { ...base, profiles, defaultProfile: 'local' }

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-profile-compat-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.org', ...args], { cwd: root })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'initial')
  const write = obj => fs.writeFileSync(path.join(root, 'acx.config.json'), JSON.stringify(obj, null, 2) + '\n')
  const commit = msg => { git('add', '--', 'acx.config.json'); git('commit', '-q', '-m', msg) }
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8' })
    let json = null
    try { json = JSON.parse(r.stdout) } catch { /* not JSON (refusal on stderr) */ }
    return { status: r.status, json, stderr: r.stderr }
  }
  return { root, write, commit, cli }
}

const stored = (root, slug) => JSON.stringify(state.load(root, slug).config)
const mentionsDefault = list => Array.isArray(list) && list.some(w => /defaultProfile/.test(String(w)))
// Refused either by a thrown error or by ok: false (both stop record/run).
function refused(fn) {
  try { return fn().ok === false } catch { return true }
}

// The old run keeps working after the default appears: library verify, CLI verify, a local run, snapshot unchanged,
// external calls denied for the changed file, and a new run picks the default profile.
function expectCompatible(env, slug, configMsg) {
  const { root, cli } = env
  const before = stored(root, slug)
  assert.equal(state.load(root, slug).config.profile, undefined)

  const v = state.verify(root, slug)
  assert.equal(v.ok, true, JSON.stringify(v.problems))
  assert.ok(mentionsDefault(v.warnings), 'state.verify warnings should mention defaultProfile: ' + JSON.stringify(v.warnings))

  const c = cli('state', 'verify', slug, '--json')
  assert.equal(c.status, 0, c.stderr)
  assert.equal(c.json.ok, true)
  assert.ok(mentionsDefault(c.json.warnings), 'CLI state verify --json warnings should mention defaultProfile: ' + JSON.stringify(c.json))

  const r = cli('run', slug, '--json')
  assert.equal(r.status, 3, r.stderr)
  assert.equal(r.json.waiting, 'session')
  assert.ok(mentionsDefault(r.json.warnings))
  assert.ok(mentionsDefault(cli('next', slug, '--json').json.warnings))
  assert.ok(mentionsDefault(cli('request', '--slug', slug, '--json', '--', 'old run').json.warnings))

  assert.equal(stored(root, slug), before, 'stored run config must not change')
  assert.equal(state.load(root, slug).config.profile, undefined)

  const ext = config.externalCheck(root, state.load(root, slug), 'claude-cli')
  assert.equal(ext.allowed, false)
  assert.ok(ext.missing.some(m => configMsg.test(m)), 'externalCheck should name the changed config: ' + JSON.stringify(ext.missing))

  const fresh = state.init(root, slug + '-new', { request: 'new run' }).state
  assert.equal(fresh.config.profile, 'local')
  assert.equal(fresh.config.roles.implementer, 'session')
  assert.equal(fresh.config.crossReview.allowExternal, false)
}

test('old unprofiled run survives a committed defaultProfile', t => {
  const env = setup(t)
  env.write(base); env.commit('base config')
  state.init(env.root, 'old', { request: 'old run' })
  env.write(withDefault); env.commit('add profiles and default')
  expectCompatible(env, 'old', /differs from the snapshot/)
})

test('old unprofiled run survives an uncommitted profile-only change to tracked config', t => {
  const env = setup(t)
  env.write(base); env.commit('base config')
  state.init(env.root, 'old', { request: 'old run' })
  env.write(withDefault)
  expectCompatible(env, 'old', /differs from (HEAD|the snapshot)/)
})

test('old run started without a config survives a new config with defaultProfile', t => {
  const env = setup(t)
  state.init(env.root, 'old', { request: 'old run' })
  assert.equal(state.load(env.root, 'old').config.configBlob, null)
  env.write(withDefault)
  expectCompatible(env, 'old', /differs from (HEAD|the snapshot)/)
})

test('uncommitted drift of tracked base settings is still refused', t => {
  for (const next of [
    { ...base, policy: { ...base.policy, totalUSD: 3 } },
    { ...withDefault, policy: { ...base.policy, totalUSD: 3 } },
    { ...withDefault, roles: { implementer: 'codex-cli' } },
  ]) {
    const env = setup(t)
    env.write(base); env.commit('base config')
    state.init(env.root, 'old', { request: 'old run' })
    const before = stored(env.root, 'old')
    env.write(next)
    assert.ok(refused(() => state.verify(env.root, 'old')), 'verify must refuse: ' + JSON.stringify(next))
    assert.equal(env.cli('state', 'verify', 'old', '--json').status, 2)
    assert.equal(env.cli('run', 'old', '--json').status, 2)
    assert.equal(stored(env.root, 'old'), before)
    assert.equal(config.externalCheck(env.root, state.load(env.root, 'old'), 'claude-cli').allowed, false)
  }
})

test('named profile mismatch is still refused', t => {
  const env = setup(t)
  env.write(withDefault); env.commit('profiles')
  state.init(env.root, 'pinned', { request: 'pinned run', profile: 'small' })
  assert.equal(state.verify(env.root, 'pinned').ok, true)
  env.write({ ...withDefault, profiles: { ...profiles, small: { policy: { totalUSD: 1, maxPromptBytes: 512 } } } })
  env.commit('narrow small')
  assert.ok(refused(() => state.verify(env.root, 'pinned')))
  assert.equal(env.cli('state', 'verify', 'pinned', '--json').status, 2)
  assert.equal(env.cli('run', 'pinned', '--json').status, 2)
  assert.equal(state.load(env.root, 'pinned').config.profile, 'small')
  assert.throws(() => state.init(env.root, 'pinned', { request: 'pinned run', profile: 'local' }), /fixed/)
})

test('a rejected profile check never leaves a claim; correction can resume the same run', t => {
  const env = setup(t)
  env.write(base)
  env.commit('initial config')
  state.init(env.root, 'old', { request: 'old run' })
  env.write({ ...withDefault, defaultProfile: 'missing' })
  const rejected = env.cli('run', 'old', '--json')
  assert.equal(rejected.status, 2)
  assert.match(rejected.stderr, /defaultProfile/)
  assert.equal(fs.existsSync(path.join(state.dirOf(env.root, 'old'), '.execution-r1.json')), false)
  env.write(withDefault)
  assert.equal(env.cli('run', 'old', '--json').status, 3)
})

test('changing just defaultProfile does not rebind an existing named profile', t => {
  const env = setup(t)
  env.write({ ...withDefault, defaultProfile: 'small' })
  env.commit('default small')
  const pinned = state.init(env.root, 'work', { request: 'work' }).state
  env.write(withDefault)
  env.commit('default local')
  assert.equal(state.verify(env.root, 'work').ok, true)
  assert.equal(pinned.config.profile, 'small')
  assert.equal(state.load(env.root, 'work').config.profile, 'small')
  assert.equal(state.init(env.root, 'fresh', { request: 'fresh' }).state.config.profile, 'local')
})


test('committed policy drift is refused before and after default selection', t => {
  const e = setup(t)
  e.write(base); e.commit('initial')
  const initial = state.init(e.root, 'work', { request: 'keep' }).state.config
  assert.deepEqual([initial.budget, initial.limit], [12000, 2])
  for (const raw of [base, withDefault]) {
    e.write({ ...raw, policy: { ...base.policy, totalUSD: 4 } }); e.commit('change')
    assert.match(state.verify(e.root, 'work').problems.join(' '), /Base settings changed .*policy/)
  }
  e.write({ ...withDefault, budget: 8000, limit: 1 }); e.commit('limits')
  assert.match(state.verify(e.root, 'work').problems.join(' '), /budget, limit/)
  const old = { ...initial }
  delete old.budget
  delete old.limit
  const check = config.checkRun(e.root, old)
  assert.deepEqual(check.problems, [])
  assert.match(check.warnings.join(' '), /no saved budget, limit/)
  assert.equal(old.limit, undefined)
})

test('invalid unused profiles fail validation without changing pinned state', t => {
  const e = setup(t)
  e.write(withDefault); e.commit('base')
  state.init(e.root, 'p', { request: 'keep', profile: 'small' })
  const before = stored(e.root, 'p')
  e.write({ ...withDefault, profiles: { ...profiles, broken: { limit: 6 } } })
  assert.throws(() => state.verify(e.root, 'p'), /broken/)
  assert.equal(stored(e.root, 'p'), before)
})

test('saved limits govern approval, handoff and retry; old approved plans remain usable', t => {
  const e = setup(t)
  e.write({ profiles: { small: { budget: 500, limit: 1 } } }); e.commit('limits')
  const st = state.init(e.root, 'p', { request: 'implement', profile: 'small' }).state
  const dir = path.join(e.root, st.dir)
  fs.writeFileSync(path.join(dir, '01-analysis.md'), '# Analysis\n## 8. Preservation conditions\n- KEEP-1: keep tests\n')
  state.approve(e.root, 'p', { stage: 'analysis' })
  fs.writeFileSync(path.join(dir, '02-design.md'), 'design')
  const tasks = ['a','b'].map((x,i) => ({ id: 'TASK-' + i, title: x, files: [x + '.js'] }))
  const approve = () => {
    fs.writeFileSync(path.join(dir, '02-tasks.json'), JSON.stringify({ tasks }))
    state.approve(e.root, 'p', { stage: 'design' })
  }
  const job = require(path.join(src, 'lib/job.cjs'))
  assert.equal(job.retryPlan(tasks, null, st).limits.estimatedTokens, null)
  assert.throws(approve, /estimated tokens/)
  tasks[0].tokens = 300
  assert.throws(approve, /estimated tokens/)
  tasks[1].tokens = 201
  assert.throws(approve, /exceed saved budget/)
  assert.equal(state.load(e.root, 'p').stage, 'design')
  tasks[1].tokens = 200
  approve()
  const next = e.cli('next', 'p', '--json').json
  assert.deepEqual(next.args.limits, { budget: 500, estimatedTokens: 500, limit: 1 })
  assert.deepEqual(next.args.batches, [['TASK-0'], ['TASK-1']])
  assert.deepEqual(job.retryPlan(tasks, tasks.map(t => t.id), st).batches, next.args.batches)
  assert.deepEqual(job.retryPlan(tasks, null, { config: { limit: 2 } }).batches, [['TASK-0','TASK-1']])
})
