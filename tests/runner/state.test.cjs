'use strict'
// `acx state` and the runner CLI in throwaway git repositories (design 4.4, M3a completion items 2, 4, 6).
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ACX = path.join(__dirname, '..', '..', 'plugins', 'sdlc', 'runner', 'acx.cjs')

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-state-'))
  const g = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' })
  g('init', '-q')
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  return dir
}

function acx(dir, args, input) {
  const r = spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', input })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, json, stderr: r.stderr }
}

const ANALYSIS = '# Analysis\n## 3. Requirements\n- REQ-001: a feature\n  - AC-001-1: it works\n## 8. Preservation conditions\n- KEEP-1: existing tests are not deleted.\n'

const env = (extra) => Object.assign({ status: 'ok', artifacts: [], signals: {}, degraded: [], error: null }, extra)

function approved(dir, slug = 'feat') {
  assert.equal(acx(dir, ['state', 'init', slug, '--request', 'add a feature']).code, 0)
  const d = path.join(dir, '.sdlc', slug)
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  assert.equal(acx(dir, ['state', 'approve', slug, '--stage', 'analysis', '--score', '90', '--target', '85', '--rounds', '1']).code, 0)
  fs.writeFileSync(path.join(d, '02-design.md'), '# design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 't', files: ['a.js'], kind: 'edit', executor: 'workflow' }] }))
  assert.equal(acx(dir, ['state', 'approve', slug, '--stage', 'design']).code, 0)
  return d
}

function record(dir, step, result, slug = 'feat') {
  const f = path.join(dir, `.r-${step}.json`)
  fs.writeFileSync(f, JSON.stringify(result))
  return acx(dir, ['state', 'record', slug, '--step', step, '--result', f])
}

test('init registers the excludes, writes .sdlc/.gitignore and keeps .sdlc out of git add -A', () => {
  const dir = repo()
  approved(dir)
  const ex = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8')
  assert.match(ex, /^\.sdlc\/$/m)
  assert.match(ex, /^\.acx\/$/m)
  assert.equal(fs.readFileSync(path.join(dir, '.sdlc', '.gitignore'), 'utf8'), '*\n')
  spawnSync('git', ['add', '-A'], { cwd: dir })
  const staged = spawnSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }).stdout
  assert.doesNotMatch(staged, /\.sdlc|\.acx/)
})

test('init goes on with a warning when .git/info/exclude cannot be written (the Codex sandbox)', () => {
  const dir = repo()
  const ex = path.join(dir, '.git', 'info', 'exclude')
  fs.rmSync(ex, { force: true })
  fs.mkdirSync(ex, { recursive: true }) // a folder in its place: the append fails like a refused write
  const r = acx(dir, ['state', 'init', 'feat', '--request', 'x'])
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.json.warnings.some((w) => /could not write .* \.git\/info\/exclude/.test(w)), JSON.stringify(r.json.warnings))
  assert.equal(fs.readFileSync(path.join(dir, '.sdlc', '.gitignore'), 'utf8'), '*\n')
})

test('each step records the host of the session that ran it (a run moved from Codex to Claude)', () => {
  const dir = repo()
  const run = (args, env) => spawnSync(process.execPath, [ACX, ...args, '--json'], { cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, env) })
  assert.equal(run(['state', 'init', 'feat', '--request', 'x'], { CODEX_THREAD_ID: 't1' }).status, 0)
  const d = path.join(dir, '.sdlc', 'feat')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  assert.equal(run(['state', 'approve', 'feat', '--stage', 'analysis']).status, 0)
  fs.writeFileSync(path.join(d, '02-design.md'), '# design\n')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test', tasks: [{ id: 'TASK-1', title: 't', files: ['a.js'], kind: 'edit', executor: 'workflow' }] }))
  assert.equal(run(['state', 'approve', 'feat', '--stage', 'design']).status, 0)
  const f = path.join(dir, '.r.json')
  fs.writeFileSync(f, JSON.stringify(env({ phase: 'implementation', buildOk: true, failed: [] })))
  assert.equal(run(['state', 'record', 'feat', '--step', 'implement', '--result', f], { CLAUDECODE: '1' }).status, 0)
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  assert.equal(st.host, 'codex')
  assert.deepEqual(st.history.filter((h) => h.type !== 'approve').map((h) => h.host), ['codex', 'claude'])
})

test('slug collision with another request is refused', () => {
  const dir = repo()
  assert.equal(acx(dir, ['state', 'init', 'feat', '--request', 'one']).code, 0)
  assert.equal(acx(dir, ['state', 'init', 'feat', '--request', 'one']).json.resumed, true)
  const r = acx(dir, ['state', 'init', 'feat', '--request', 'two'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /slug collision/)
})

test('approval needs the stage that just ran and stores hashes and commands', () => {
  const dir = repo()
  acx(dir, ['state', 'init', 'feat', '--request', 'x'])
  assert.equal(acx(dir, ['state', 'approve', 'feat', '--stage', 'design']).code, 2)
  approved(repo())
  const d2 = repo()
  const d = approved(d2)
  const st = JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'))
  assert.equal(st.stage, 'implement')
  assert.equal(st.approvals.find((a) => a.stage === 'design').commands.testCmd, 'npm test')
  assert.match(st.approvals[0].hashes['01-analysis.md'], /^[0-9a-f]{64}$/)
})

test('a newline in testCmd is refused at design approval', () => {
  const dir = repo()
  acx(dir, ['state', 'init', 'feat', '--request', 'x'])
  const d = path.join(dir, '.sdlc', 'feat')
  fs.writeFileSync(path.join(d, '01-analysis.md'), ANALYSIS)
  assert.equal(acx(dir, ['state', 'approve', 'feat', '--stage', 'analysis']).code, 0)
  fs.writeFileSync(path.join(d, '02-design.md'), 'd')
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test\nrm -rf x', tasks: [{ id: 'TASK-1', title: 't', files: [] }] }))
  assert.equal(acx(dir, ['state', 'approve', 'feat', '--stage', 'design']).code, 2)
})

test('changing testCmd or an approved document after approval stops the next step', () => {
  const dir = repo()
  const d = approved(dir)
  fs.writeFileSync(path.join(d, '02-tasks.json'), JSON.stringify({ testCmd: 'npm test -- --forceExit', tasks: [{ id: 'TASK-1', title: 't', files: ['a.js'] }] }))
  const v = acx(dir, ['state', 'verify', 'feat'])
  assert.equal(v.code, 2)
  assert.ok(v.json.problems.some((p) => /testCmd differs/.test(p)))
  const r = record(dir, 'implement', env({ phase: 'implementation', buildOk: true, failed: [] }))
  assert.equal(r.code, 2)
  assert.match(r.stderr, /re-approval/)
})

test('record walks implement -> test -> review -> report -> done and next follows it', () => {
  const dir = repo()
  approved(dir)
  assert.equal(record(dir, 'test', env({ phase: 'test', passed: true, planFailed: false, writeFailed: false })).code, 2, 'out-of-order step refused')
  let r = record(dir, 'implement', env({ phase: 'implementation', buildOk: true, failed: [], skillsUsed: ['build:git-workflow'], baseline: { ok: true, failures: [], failedCount: 0 } }))
  assert.equal(r.json.transition, 'implement.ok')
  const stats = acx(dir, ['skill-stats', 'feat']).json
  assert.equal(stats.skills[0].skill, 'build:git-workflow')
  assert.equal(stats.skills[0].successRate, 1)
  const n = acx(dir, ['next', 'feat']).json
  assert.deepEqual([n.call, n.args.mode, n.args.testCmd], ['test', 'full', 'npm test'])
  r = record(dir, 'test', env({ phase: 'test', mode: 'full', passed: true, planFailed: false, writeFailed: false, testFiles: ['a.test.js'] }))
  assert.equal(r.json.next.call, 'review')
  // this repository has no node test: the gate reports "unverified" and the run can end partial at best (design 4.3)
  assert.equal(r.json.gate.status, 'unverified')
  r = record(dir, 'review', env({ phase: 'review', unresolvedHigh: 0, testsPass: true }))
  assert.equal(r.json.next.outcome, 'partial')
  const o = acx(dir, ['next', 'feat']).json.args.outcome
  assert.equal(o.status, 'partial')
  assert.match(o.blocker, /Traceability unverified/)
  r = record(dir, 'report', env({ phase: 'report' }))
  assert.equal(r.json.state.stage, 'done')
})

test('a result that does not match stage-result.schema.json is refused', () => {
  const dir = repo()
  approved(dir)
  const r = record(dir, 'implement', env({ phase: 'implementation', buildOk: true, stopReason: 'made-up' }))
  assert.equal(r.code, 2)
  assert.match(r.stderr, /stage-result/)
})

test('session-only hands off with exit 3 and advance continues after the session work', () => {
  const dir = repo()
  approved(dir)
  record(dir, 'implement', env({ phase: 'implementation', buildOk: true, failed: [], stopReason: 'session-only', sessionTasks: ['TASK-1'] }))
  assert.equal(acx(dir, ['next', 'feat']).code, 3)
  assert.equal(acx(dir, ['state', 'advance', 'feat', '--to', 'test', '--reason', 'session tasks done']).code, 0)
  assert.equal(acx(dir, ['state', 'advance', 'feat', '--to', 'implement']).code, 2)
})

test('rewind archives later artifacts, clears the loop and drops later approvals', () => {
  const dir = repo()
  const d = approved(dir)
  record(dir, 'implement', env({ phase: 'implementation', buildOk: true, failed: [] }))
  fs.writeFileSync(path.join(d, '03-implementation.md'), 'x')
  fs.writeFileSync(path.join(d, 'REPORT.md'), 'x')
  const r = acx(dir, ['state', 'rewind', 'feat', '--to', 'design', '--reason', 'spec changed'])
  assert.equal(r.code, 0)
  assert.ok(fs.existsSync(path.join(d, 'rev-1', '03-implementation.md')))
  assert.ok(fs.existsSync(path.join(d, 'rev-1', 'REPORT.md')))
  const st = r.json.state
  assert.deepEqual([st.stage, st.revision, st.approvals.map((a) => a.stage), st.loop.cycle, st.next], ['design', 2, ['analysis'], 0, null])
  assert.equal(acx(dir, ['state', 'rewind', 'feat', '--to', 'implement', '--reason', 'x']).code, 2)
})

test('guard: allows a plain command, refuses a line break, holds a risky delete (exit 3 or 2)', () => {
  const dir = repo()
  const ok = spawnSync(process.execPath, [ACX, 'guard', '--', 'git', 'status'], { cwd: dir, encoding: 'utf8' })
  assert.equal(ok.status, 0, ok.stdout + ok.stderr)
  const nl = spawnSync(process.execPath, [ACX, 'guard', '--', 'echo a\nrm -rf /'], { cwd: dir, encoding: 'utf8' })
  assert.equal(nl.status, 2)
  const rm = spawnSync(process.execPath, [ACX, 'guard', '--', 'rm', '-rf', '/'], { cwd: dir, encoding: 'utf8' })
  assert.ok([2, 3].includes(rm.status), rm.stdout)
})

test('run writes a hand-off and exits 3; resume records the session result and moves on', () => {
  const dir = repo()
  approved(dir)
  const r = acx(dir, ['run', 'feat'])
  assert.equal(r.code, 3, r.stderr)
  const md = path.join(dir, r.json.handoff)
  assert.match(fs.readFileSync(md, 'utf8'), /acx hand-off: implement/)
  assert.equal(acx(dir, ['resume', 'feat']).code, 3, 'waiting while no result file')
  fs.writeFileSync(path.join(dir, r.json.result), JSON.stringify(env({ phase: 'implementation', buildOk: true, failed: [] })))
  const s = acx(dir, ['resume', 'feat'])
  assert.equal(s.code, 0, s.stderr)
  assert.equal(s.json.transition, 'implement.ok')
  assert.deepEqual([s.json.next.call, s.json.next.args.mode], ['test', 'full'])
  const t = acx(dir, ['run', 'feat'])
  assert.equal(t.code, 3)
  assert.match(fs.readFileSync(path.join(dir, t.json.handoff), 'utf8'), /"mode": "full"/)
})

test('analysis approval needs the KEEP section (design 4.2)', () => {
  const dir = repo()
  acx(dir, ['state', 'init', 'feat', '--request', 'x'])
  fs.writeFileSync(path.join(dir, '.sdlc', 'feat', '01-analysis.md'), '# Analysis\n## 3. Requirements\n- AC-001-1: x\n')
  const r = acx(dir, ['state', 'approve', 'feat', '--stage', 'analysis'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /Preservation conditions/)
})

test('run hands analyze to the session (M3b) and never records an approval itself', () => {
  const dir = repo()
  acx(dir, ['state', 'init', 'feat', '--request', 'x'])
  const r = acx(dir, ['run', 'feat'])
  assert.equal(r.code, 3)
  assert.equal(r.json.next.call, 'analyze')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.sdlc', 'feat', 'state.json'), 'utf8')).approvals.length, 0)
})

test('conditional approval binds document and stage, serializes legacy writers and survives process restart', () => {
  const dir = repo()
  const call = (...args) => acx(dir, ['state', ...args])
  assert.equal(call('init','feature','--request','feature').code, 0)
  const file = path.join(dir,'.sdlc','feature','01-analysis.md')
  fs.writeFileSync(file, ANALYSIS)
  const preview = () => call('preview','feature','--stage','analysis').json.reviewToken
  const approve = token => call('approve','feature','--stage','analysis','--review-token',token,'--operation-id','ticket-1')
  const previous = preview()
  fs.appendFileSync(file,'changed')
  assert.equal(approve(previous).code,2)
  const current = preview()
  const lock = path.join(dir,'.sdlc','.feature.writer')
  fs.writeFileSync(lock,'1')
  assert.equal(call('approve','feature','--stage','analysis').code,2)
  fs.unlinkSync(lock)
  assert.equal(approve(current).code,0)
  const replay = approve(current).json
  assert.equal(replay.replayed,true)
  assert.equal(replay.state.approvals.length,1)
  assert.equal(approve(previous).code,2)
})

test('approval rejection replays without advancing state; corrected input needs a new ID', () => {
  const dir = repo()
  const call = (...args) => acx(dir, ['state', ...args])
  assert.equal(call('init','feature','--request','feature').code, 0)
  const file = path.join(dir,'.sdlc','feature','01-analysis.md')
  const preview = () => call('preview','feature','--stage','analysis').json.reviewToken
  const approve = (token,id) => call('approve','feature','--stage','analysis','--review-token',token,'--operation-id',id)
  fs.writeFileSync(file,'incomplete')
  const token=preview()
  for(let i=0;i<2;i++) assert.match(approve(token,'reject-1').stderr,/KEEP-n/)
  fs.writeFileSync(file, ANALYSIS)
  const next=preview()
  assert.equal(approve(next,'reject-1').code,2)
  assert.equal(approve(next,'accept-1').code,0)
})
