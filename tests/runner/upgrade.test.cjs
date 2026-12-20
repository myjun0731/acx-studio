'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const lib = '../../plugins/sdlc/runner/lib/'
const { route } = require(lib + 'routing.cjs')
const { plan } = require(lib + 'job.cjs')
const { decide } = require(lib + 'transitions.cjs')

test('intent, stage and stack routing are deterministic and capped', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acx-route-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(route(dir, 'unknown', 'design'), [])
  fs.writeFileSync(path.join(dir, 'Dockerfile'), '')
  assert.deepEqual(route(dir, '브라우저 QA', 'test').map(x => x.reason), ['test','request','Dockerfile'])
  const hints = route(dir, 'PostgreSQL 느린 쿼리 API 설계', 'review')
  assert.equal(hints.length, 3)
  assert.equal(hints[1].skill, 'data-db:postgres-patterns')
})

const task = (id, file, ...dependsOn) => ({ id, files: [file], dependsOn })
test('dependent implementation work prefers orchestration and target languages', () => {
  const tasks = [task('a','a.py'), task('b','b.ts','a')]
  assert.deepEqual(route(__dirname, 'port', 'implement', tasks).map(h => h.skill), [
    'agentic:team-agent-orchestration', 'lang-toolkit:python-patterns', 'lang-toolkit:typescript-patterns'
  ])
})
test('plan serializes file aliases, caps parallelism and respects retry subsets', () => {
  const tasks = [task('a','Src/F'), task('b','src\\f'), task('c','z'), task('d','y','b')]
  assert.deepEqual(plan(tasks), [['a','c'],['b'],['d']])
  assert.deepEqual(plan(tasks, ['d']), [['d']])
  assert.deepEqual(plan(Array.from('abcdef', x => task(x,x))).map(b => b.length), [4,2])
})
test('invalid graphs cannot reach execution', () => {
  assert.throws(() => plan([task('a','x','z')]), /Unknown/)
  assert.throws(() => plan([task('a','x'),task('a','y')]), /Duplicate/)
  assert.throws(() => plan([task('a','x','b'),task('b','y','a')]), /Cyclic/)
})
test('missing retest, failed statuses and unknown gate statuses cannot complete', () => {
  const suite = { status:'ok', passed:true, mode:'full', testFiles:['x'] }
  const review = { status:'ok', unresolvedHigh:0, testsPass:true }
  const after = decide('test',suite).loop
  for (const field of [{testsPass:undefined},{status:'error'},{status:'degraded'}]) {
    assert.equal(decide('review',{...review,...field},after).id,'review.recycle')
  }
  for (const loop of [decide('test',{...suite,status:'error'}).loop,
    decide('test',suite,null,{gate:{status:'other'}}).loop]) {
    assert.equal(decide('review',review,loop).id,'review.recycle')
  }
  assert.equal(decide('implement',{status:'error',buildOk:true}).id,'implement.blocked')
})
