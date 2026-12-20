import test from 'node:test'
import assert from 'node:assert/strict'
import {orchestrate, validateTasks, OrchestrationError} from '../src/orchestrate.ts'

const task = (id, dependsOn = [], extra = {}) => ({id, role: 'dev', host: 'claude', prompt: 'p:' + id, dependsOn, ...extra})
const delay = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')) }, {once: true})
})
const rejectsWith = (promise, code) => assert.rejects(promise, e => e instanceof OrchestrationError && e.code === code)

test('runs a diamond DAG and passes direct dependency results', async () => {
  const seen = {}
  const tasks = [task('a'), task('b', ['a'], {host: 'codex', role: 'review'}), task('c', ['a']), task('d', ['b', 'c'])]
  const res = await orchestrate(tasks, async (t, deps, signal) => {
    assert.ok(signal instanceof AbortSignal)
    assert.ok(Object.isFrozen(t) && Object.isFrozen(deps))
    seen[t.id] = {...deps}
    return t.id.toUpperCase() + '(' + Object.values(deps).join(',') + ')'
  })
  assert.equal(res.status, 'succeeded')
  assert.deepEqual(seen.a, {})
  assert.deepEqual(seen.b, {a: 'A()'})
  assert.deepEqual(seen.d, {b: 'B(A())', c: 'C(A())'})
  assert.equal(res.tasks.d.output, 'D(B(A()),C(A()))')
  assert.equal(res.tasks.b.host, 'codex')
  assert.equal(res.tasks.b.role, 'review')
  assert.equal(res.order[0], 'a')
  assert.equal(res.order.at(-1), 'd')
})

test('bounds concurrency and really runs tasks in parallel', async () => {
  for (const limit of [1, 2, 3]) {
    let active = 0, peak = 0
    const tasks = Array.from({length: 7}, (_, i) => task('t' + i))
    const res = await orchestrate(tasks, async t => {
      peak = Math.max(peak, ++active)
      await delay(15)
      active--
      return t.id
    }, {concurrency: limit})
    assert.equal(res.status, 'succeeded')
    assert.equal(peak, limit)
  }
})

test('a dependent never starts before its dependencies succeed', async () => {
  const done = new Set()
  const tasks = [task('slow'), task('fast'), task('join', ['slow', 'fast'])]
  const res = await orchestrate(tasks, async t => {
    if (t.id === 'join') assert.deepEqual([...done].sort(), ['fast', 'slow'])
    await delay(t.id === 'slow' ? 30 : 1)
    done.add(t.id)
    return t.id
  }, {concurrency: 3})
  assert.equal(res.status, 'succeeded', res.tasks.join.error)
})

test('rejects invalid graphs before calling the worker', async () => {
  let calls = 0
  const w = async () => { calls++; return '' }
  await rejectsWith(orchestrate([task('a', ['b']), task('b', ['c']), task('c', ['a'])], w), 'CYCLE')
  await assert.rejects(orchestrate([task('a', ['b']), task('b', ['a'])], w), /a -> b -> a|b -> a -> b/)
  await rejectsWith(orchestrate([task('a', ['a'])], w), 'CYCLE')
  await rejectsWith(orchestrate([task('a', ['zz'])], w), 'UNKNOWN_DEPENDENCY')
  await rejectsWith(orchestrate([task('a'), task('a')], w), 'DUPLICATE_ID')
  await rejectsWith(orchestrate([task('a', [], {host: 'gpt'})], w), 'INVALID_HOST')
  await rejectsWith(orchestrate([task('a', [], {role: ''})], w), 'INVALID_ROLE')
  await rejectsWith(orchestrate([task('a', [], {role: 'ops'})], w, {roles: ['dev', 'review']}), 'INVALID_ROLE')
  await rejectsWith(orchestrate([task('a', [], {dependsOn: 'b'})], w), 'INVALID_TASK')
  await rejectsWith(orchestrate([task('a', [], {prompt: 1})], w), 'INVALID_TASK')
  await rejectsWith(orchestrate('nope', w), 'INVALID_TASKS')
  for (const concurrency of [0, -1, 1.5, NaN]) await rejectsWith(orchestrate([task('a')], w, {concurrency}), 'INVALID_CONCURRENCY')
  await rejectsWith(orchestrate([task('a')], null), 'INVALID_WORKER')
  assert.equal(calls, 0)
})

test('topological validation handles long chains without recursion', () => {
  const tasks = Array.from({length: 20000}, (_, i) => task('n' + i, i ? ['n' + (i - 1)] : []))
  const order = validateTasks(tasks.reverse())
  assert.equal(order[0].id, 'n0')
  assert.equal(order.at(-1).id, 'n19999')
})

test('propagates failure to transitive dependents while independent work continues', async () => {
  const started = []
  const events = []
  const tasks = [task('a'), task('b', ['a']), task('c', ['b']), task('d'), task('e', ['d']), task('f', ['b', 'e'])]
  const res = await orchestrate(tasks, async t => {
    started.push(t.id)
    if (t.id === 'a') throw new Error('boom')
    await delay(5)
    return t.id
  }, {concurrency: 2, onEvent: e => { events.push(e.type + ':' + e.id); throw new Error('observer bug ignored') }})
  assert.equal(res.status, 'failed')
  assert.equal(res.tasks.a.status, 'failed')
  assert.equal(res.tasks.a.error, 'boom')
  for (const id of ['b', 'c', 'f']) {
    assert.equal(res.tasks[id].status, 'skipped')
    assert.equal(res.tasks[id].blockedBy, 'a')
  }
  assert.equal(res.tasks.d.status, 'succeeded')
  assert.equal(res.tasks.e.status, 'succeeded')
  assert.deepEqual(started.sort(), ['a', 'd', 'e'])
  assert.ok(events.includes('failed:a') && events.includes('skipped:c') && events.includes('succeeded:e'))
})

test('treats synchronous throws and non-string results as failures', async () => {
  const res = await orchestrate([task('sync'), task('num'), task('after', ['num'])], t => {
    if (t.id === 'sync') throw new Error('sync fail')
    return Promise.resolve(42)
  })
  assert.equal(res.tasks.sync.error, 'sync fail')
  assert.match(res.tasks.num.error, /expected string/)
  assert.equal(res.tasks.after.status, 'skipped')
})

test('cancellation aborts running workers and cancels pending tasks', async () => {
  const ac = new AbortController()
  const signals = []
  let calls = 0
  const tasks = [task('a'), task('b'), task('c'), task('d', ['a'])]
  const pending = orchestrate(tasks, async (t, _d, signal) => {
    calls++
    signals.push(signal)
    await delay(1000, signal)
    return t.id
  }, {concurrency: 2, signal: ac.signal})
  await delay(10)
  ac.abort(new Error('user stop'))
  const res = await pending
  assert.equal(res.status, 'cancelled')
  assert.equal(calls, 2)
  assert.ok(signals.every(s => s.aborted))
  assert.equal(signals[0].reason.message, 'user stop')
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(res.tasks[id].status, 'cancelled')
})

test('does not hang on workers that ignore the signal and ignores late results', async () => {
  const ac = new AbortController()
  let release
  const gate = new Promise(r => { release = r })
  const pending = orchestrate([task('stubborn'), task('next', ['stubborn'])], async () => { await gate; return 'late' }, {signal: ac.signal})
  await delay(5)
  ac.abort()
  const res = await pending
  release()
  await delay(5)
  assert.equal(res.status, 'cancelled')
  assert.equal(res.tasks.stubborn.status, 'cancelled')
  assert.equal(res.tasks.stubborn.output, undefined)
})

test('an already aborted signal starts nothing', async () => {
  let calls = 0
  const res = await orchestrate([task('a')], async () => { calls++; return '' }, {signal: AbortSignal.abort()})
  assert.equal(res.status, 'cancelled')
  assert.equal(calls, 0)
})

test('empty task list succeeds immediately', async () => {
  const res = await orchestrate([], async () => '')
  assert.deepEqual(res, {status: 'succeeded', order: [], tasks: {}})
})
