'use strict'
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const lib = path.resolve(__dirname, '../../plugins/sdlc/runner/lib')
const state = require(path.join(lib, 'state.cjs'))
const usage = require(path.join(lib, 'usage.cjs'))
const { memory } = require(path.join(lib, 'records.cjs'))

function setup(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'acx-quality-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  const write = (name, body) => fs.writeFileSync(path.join(root, name), body)
  write('service.js', 'function valid(x) {\n  return x > 18\n}\nfunction signup(x) { return valid(x) }\nmodule.exports = { signup }\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-qm', 'base')
  state.init(root, 'q', { request: 'fixture' })
  const run = (cmd, status = 0, ...args) => {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const r = spawnSync(process.execPath, [path.join(lib, '../acx.cjs'), cmd, 'q', '--json', ...args], { cwd: root, env, encoding: 'utf8' })
    assert.equal(r.status, status, r.stderr)
    return JSON.parse(r.stdout)
  }
  return { root, write, run }
}
test('impact follows a changed function through the caller to a new test', t => {
  const { write, run } = setup(t)
  write('service.js', 'function valid(x) {\n  return x >= 18\n}\nfunction signup(x) { return valid(x) }\nmodule.exports = { signup }\n')
  write('service.test.js', 'signup(18)')
  const item = run('impact').symbols.find(x => x.symbol === 'valid')
  assert.equal(item.callers[0].caller, 'signup')
  assert.deepEqual(item.tests, ['service.test.js'])
})
test('isolated detection distinguishes boundary assertions from surviving changes', t => {
  const { root, write, run } = setup(t)
  const text = 'function valid(x) {\n  return x >= 18\n}\nfunction other() {\n return true\n}\nmodule.exports = { valid, other }\n'
  write('service.js', text)
  assert.equal(run('detection').rate, null)
  write('service.test.js', "require('node:test')('boundary', () => require('node:assert/strict').equal(require('./service').valid(18), true))")
  const r = run('detection')
  assert.equal(r.detected, 1)
  assert.equal(r.survived, 1)
  assert.equal(r.rate, 0.5)
  assert.equal(fs.readFileSync(path.join(root, 'service.js'), 'utf8'), text)
})
test('skill metrics count only declared use and distinguish retries from reapproval', () => {
  const skillsUsed = usage.used({ skillsUsed: ['qa:test', 'qa:test'] })
  assert.throws(() => usage.used({ skillsUsed: ['../bad'] }), /skillsUsed/)
  const h = { type: 'step', step: 'test', status: 'ok', skillsUsed }
  const r = usage.summarize([{ ...h, gate: 'fail' }, h, { type: 'rewind' }, h, { type: 'step', step: 'review' }])
  assert.equal(r.unreported, 1)
  assert.equal(r.skills[0].uses, 3)
  assert.equal(r.skills[0].retries, 1)
  assert.equal(r.skills[0].successRate, 2 / 3)
})
test('external implementation targets exclude internal paths and linked parents', t => {
  const { root } = setup(t)
  const { safeRel } = require(path.join(lib, 'job.cjs'))
  for (const f of ['.SDLC/a', 'sub/.git/config', '.claude/settings.json', '.codex/config.toml', './.acx/x']) {
    assert.equal(safeRel(root, f), null)
  }
  fs.mkdirSync(path.join(root, 'real'))
  fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'junction')
  assert.equal(safeRel(root, 'alias/new.js'), null)
  assert.equal(safeRel(root, 'real/new.js'), 'real/new.js')
})
test('invalid memory is isolated on get, list and purge and never silently replaced', t => {
  const { root, write } = setup(t)
  memory(root, ['put', 'valid'], { text: 'keep' })
  write('.git/acx/memory/note-bad.json', '{')
  assert.equal(memory(root, ['get', 'valid'], {}).text, 'keep')
  assert.deepEqual(memory(root, ['list'], {}).invalid, ['bad'])
  assert.deepEqual(memory(root, ['purge'], {}).invalid, ['bad'])
  assert.throws(() => memory(root, ['put', 'bad'], { text: 'x' }), /invalid memory/)
  assert.equal(memory(root, ['delete', 'bad'], {}).deleted, true)
})
test('rewind removes dead claims but preserves live, unknown and future claims', t => {
  const { root, write } = setup(t)
  const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid
  const file = n => '.sdlc/q/.execution-r' + n + '.json'
  write(file(1), JSON.stringify({ revision: 1, pid: dead }))
  write(file(3), JSON.stringify({ revision: 3, pid: dead }))
  state.rewind(root, 'q', { to: 'analysis', reason: 'checked' })
  assert.equal(fs.existsSync(path.join(root, file(1))), false)
  assert.equal(fs.existsSync(path.join(root, file(3))), true)
  write(file(1), JSON.stringify({ revision: 1, pid: process.pid }))
  write(file(2), '{')
  state.rewind(root, 'q', { to: 'analysis', reason: 'checked' })
  for (const n of [1, 2, 3]) assert.equal(fs.existsSync(path.join(root, file(n))), true)
})

const simple = 'function valid(x) {\n return x >= 18\n}\nmodule.exports = valid\n'
test('detection counts only executed valid mutations and copies referenced JSON', t => {
  const { write, run } = setup(t)
  write('service.js', simple + 'function unused() {\n return true\n}\n')
  write('data.json', '{"age":18}')
  write('other.json', '{}')
  write('service.test.js', "const data=require('./data.json'); require('node:test')('age',()=>require('node:assert/strict').ok(require('./service')(data.age)))")
  const r = run('detection', 0, '--limit', '1')
  assert.deepEqual(r.environment.fixtures, ['data.json'])
  assert.deepEqual([r.candidates,r.attempted,r.untested,r.valid,r.detected,r.rate,r.status],[2,1,1,1,1,1,'partial'])
})
test('detection separates load failure, unavailable dependency, oversized files and excluded fixtures', t => {
  const { write, run } = setup(t)
  write('service.js', simple)
  write('large.js', 'x'.repeat(600000))
  write('secret.json', '{"key":"never print me"}')
  write('service.test.js', "require('missing-acx-package'); require('./secret.json'); require('./absent.json')")
  const r = run('detection', 2)
  assert.deepEqual([r.status,r.attempted,r.valid,r.rate],['control-failed',0,0,null])
  assert.ok(r.skipped.includes('large.js'))
  assert.deepEqual(r.environment.externalImports,['missing-acx-package'])
  assert.equal(r.environment.omitted.length,2)
  assert.deepEqual(r.environment.fixtures,[])
  assert.doesNotMatch(JSON.stringify(r),/never print me/)
})
test('mutation runtime errors are excluded from the detection denominator', t => {
  const { write, run } = setup(t)
  write('service.js', simple)
  write('service.test.js', "require('node:test')('age',()=>{if(!require('./service')(18)) throw Error('unexpected')})")
  const r = run('detection')
  assert.deepEqual([r.status,r.invalid,r.valid,r.rate],['no-valid-mutations',1,0,null])
  assert.equal(r.mutations[0].reason,'execution-error')
})
test('detection differentiates no candidates from a failing control', t => {
  const { write, run } = setup(t)
  write('service.test.js', "require('node:test')('bad',()=>require('node:assert').fail())")
  assert.equal(run('detection').status,'no-candidates')
  write('service.js', simple)
  const r = run('detection',2)
  assert.equal(r.control.problem,'test-failed')
  assert.equal(r.rate,null)
})
