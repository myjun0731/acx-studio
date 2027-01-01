import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {watcher,advise} from '../src/watch7.mjs'
test('lease fencing, stale owner, dedup, emergency stop and reset',()=>{
 const db=new DatabaseSync(':memory:')
 try{
  const a=watcher(db),b=watcher(db)
  assert.ok(a.claim('a',1))
  assert.ok(!b.claim('b',2))
  assert.ok(a.publish('a',3,[1]))
  assert.ok(!a.publish('a',4,[1]))
  assert.ok(b.claim('b',90001))
  assert.ok(!a.publish('a',90002,[2]))
  a.stop()
  assert.ok(!b.publish('b',90003,[2]))
  assert.ok(!b.claim('b',90004))
  a.reset()
  assert.ok(b.claim('b',90005))
  const r={slug:'x',problems:[],failedSteps:2,request:'SECRET'}
  assert.ok(!JSON.stringify(advise([r],3,[],0)).includes('SECRET'))
  assert.deepEqual(advise([r],2,['x'],0),[])
  assert.throws(()=>advise([r],4,[],0))
  const snapshot=[{...r,revision:2}]
  a.grant('x',2,100000,90005)
  assert.ok(!a.run('a',snapshot,90006))
  assert.ok(!b.run('b',[{...r,revision:3}],90006))
  assert.ok(!b.run('b',snapshot,100000))
  assert.ok(b.run('b',snapshot,90006))
  assert.ok(!b.run('b',snapshot,90007))
  assert.ok(!b.result().result.includes('SECRET'))
  a.stop()
  assert.equal(b.result(),undefined)
 }finally{db.close()}
})
