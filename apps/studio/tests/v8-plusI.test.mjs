import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {completed8} from '../src/continue8.ts'
test('a failed grant preserves the completed analysis and signals a separate warning',()=>{
 const db=new DatabaseSync(':memory:')
 try{
  db.exec("CREATE TABLE jobs(id TEXT,slug TEXT,status TEXT); INSERT INTO jobs VALUES('x','a','done'); PRAGMA query_only=ON")
  const answers=[{id:'summary',status:'succeeded',output:JSON.stringify({decision:'ACCEPT',reason:'test'})}]
  const result=completed8(db,'x',{slug:'a',revision:'r',until:Date.now()+10000},{answers,status:'succeeded',continuation:'untrusted'})
  assert.equal(result.status,'succeeded')
  assert.equal(result.answers,answers)
  assert.equal(result.continuation,undefined)
  assert.match(result.continuationWarning,/분석 완료/)
  assert.equal(db.prepare('SELECT status FROM jobs').get().status,'done')
 }finally{db.close()}
})
