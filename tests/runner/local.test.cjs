'use strict'
require('./_hostenv.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync, execFileSync } = require('node:child_process')
const lib = path.resolve(__dirname, '../../plugins/sdlc/runner/lib')
const { benchmark, memory } = require(path.join(lib, 'records.cjs'))
const state = require(path.join(lib, 'state.cjs'))
const { guarded } = require(path.join(lib, 'execution.cjs'))

function repo(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'acx-local-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base'], { cwd: root })
  return root
}

test('benchmark isolates exact inputs, groups repeated measurements and rejects invalid scores', t => {
  const root = repo(t)
  const input = path.join(root, 'case.txt')
  fs.writeFileSync(input, 'private case')
  const add = (score, model = 'a', version = '1') => benchmark(root, ['record'], { input, model, version, score })
  add('80'); add('90'); add('60', 'b'); add('99', 'a', '2')
  assert.throws(() => add('101'), /score/)
  const rows = benchmark(root, ['compare'], { input })
  assert.equal(rows.groups.length, 3)
  assert.deepEqual(rows.groups[0], { model: 'a', version: '1', count: 2, mean: 85, min: 80, max: 90 })
  assert.doesNotMatch(fs.readFileSync(path.join(root, '.git/acx/benchmarks', rows.input + '.jsonl'), 'utf8'), /private case/)
  const log = path.join(root, '.git/acx/benchmarks', rows.input + '.jsonl')
  fs.appendFileSync(log, '\n{"model":"a","version":"1","score":false}\n{"model":')
  add('100', ' a ')
  const repaired = benchmark(root, ['compare'], { input, model: 'a', version: '1' })
  assert.equal(repaired.invalidRows, 2)
  assert.equal(repaired.groups[0].mean, 90)
  fs.appendFileSync(input, '!')
  assert.deepEqual(benchmark(root, ['compare'], { input }).groups, [])
})

test('memory is local, expires at its boundary, can be erased, and refuses traversal', t => {
  const root = repo(t)
  const other = repo(t)
  const note = { text: 'fixture', days: 1 }
  memory(root, ['put', 'test'], note, 0)
  assert.equal(memory(other, ['get', 'test'], {}, 1).found, false)
  assert.equal(memory(root, ['get', 'test'], {}, 86399999).text, 'fixture')
  assert.equal(memory(root, ['purge'], {}, 86400000).expired, 1)
  assert.equal(memory(root, ['get', 'test'], {}).found, false)
  memory(root, ['put', 'test'], note)
  assert.equal(memory(root, ['delete', 'test'], {}).deleted, true)
  assert.deepEqual(memory(root, ['list'], {}).active, [])
  assert.throws(() => memory(root, ['put', '../escape'], note), /key/)
  assert.throws(() => memory(root, ['put', 'test'], { ...note, days: 0 }), /days/)
})

test('a process killed after a call or partial write blocks both CLI paths until rewind', t => {
  const root = repo(t)
  const cli = path.resolve(lib, '../acx.cjs')
  for (const slug of ['call', 'partial']) {
    state.init(root, slug, { request: 'test' })
    const run = path.join(root, '.sdlc', slug, 'run/handoff')
    fs.mkdirSync(run, { recursive: true })
    fs.writeFileSync(path.join(run, 'analyze.result.json'), '{}')
    const child = spawnSync(process.execPath, ['-e', `
      const p = require('node:path')
      const lib = process.argv[1]
      const slug = process.argv[2]
      const root = process.cwd()
      require(p.join(lib, 'execution.cjs')).guarded(root, slug, 'run', () => {
        const ledger = require(p.join(lib, 'ledger.cjs'))
        const r = ledger.reserve(root, { slug, step: 'implement', policy: { totalUSD: 2, perCallUSD: 1 } })
        ledger.complete(root, r, { ok: true, usd: 0.1 })
        if (slug === 'partial') require('node:fs').writeFileSync('partial.txt', 'first')
        process.exit(91)
      })`, lib, slug], { cwd: root })
    assert.equal(child.status, 91, child.stderr.toString())
    for (const args of [['run', slug], ['resume', slug], ['state', 'record', slug, '--step', 'review']]) {
      const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
      assert.equal(result.status, 2)
      assert.match(result.stderr, /interrupted execution/)
    }
    assert.equal(require(path.join(lib, 'ledger.cjs')).rows(root).filter(r => r.slug === slug).length, 2)
    if (slug === 'partial') assert.equal(fs.readFileSync(path.join(root, 'partial.txt'), 'utf8'), 'first')
    const dir = path.join(root, '.git/acx/memory')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'note-test.json.' + child.pid + '.1.tmp'), 'torn note')
    assert.equal(memory(root, ['purge'], {}).orphaned, 1)
    state.rewind(root, slug, { to: 'analysis', reason: 'checked' })
    assert.equal(fs.existsSync(run), false)
    assert.equal(guarded(root, slug, 'run', st => st.revision), 2)
  }
})

test('waiting releases the claim but concurrent attempts cannot enter', t => {
  const root = repo(t)
  state.init(root, 'one', { request: 'test' })
  const run = fn => guarded(root, 'one', 'resume', fn)
  assert.throws(() => run(() => { throw new Error('waiting') }), /waiting/)
  run(() => {
    assert.throws(() => run(() => assert.fail()), /active or interrupted/)
    assert.throws(() => state.rewind(root, 'one', { to: 'analysis', reason: 'busy' }), /active execution/)
  })
})

test('benchmark separates host, profile and rubric and never charges missing costs as zero', t => {
  const root = repo(t)
  const input = path.join(root, 'case.txt')
  fs.writeFileSync(input, 'input')
  const common = { input, model: 'm', version: '1', score: '80' }
  const ctx = { host: 'claude', profile: 'local', rubric: 'v1' }
  const record = extra => benchmark(root, ['record'], { ...common, ...extra })
  record({})
  record(ctx)
  record({ ...ctx, cost: '0' })
  record({ ...ctx, cost: '0.50', score: '95' })
  record({ ...ctx, host: 'codex' })
  record({ ...ctx, profile: 'other' })
  record({ ...ctx, rubric: 'v2' })
  assert.equal(benchmark(root, ['compare'], { input }).groups.length, 5)
  const [g] = benchmark(root, ['compare'], { input, ...ctx }).groups
  assert.equal(g.count, 3)
  assert.equal(g.mean, 85)
  assert.deepEqual(g.cost, { known: 2, unknown: 1, totalUSD: .5, meanUSD: .25 })
  for (const bad of [{ cost: '-1' }, { cost: 'NaN' }, { host: 'unknown' }, { rubric: '../bad' }]) assert.throws(() => record(bad))
  const r = spawnSync(process.execPath, [path.join(lib,'../acx.cjs'),'benchmark','compare','--input',input,'--host','codex','--json'], {cwd:root})
  assert.equal(r.status,0)
  assert.deepEqual(JSON.parse(r.stdout).groups.map(x => x.host), ['codex'])
})
