import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {inspect,execute} from '../src/goal7.ts'
test('18 observations with three held, bounded retry, revision, dependencies, approval',()=>{
 const db=new DatabaseSync(':memory:')
 const units=Array.from({length:18},(_,i)=>({id:'a'+i,slug:'demo',revision:'1',check:'stage',after:[],...(i<3?{question:'자료?'}:{})}))
 const p={schema:'studio.goal/1',id:'demo',goal:'check',level:0,until:Date.now()+60000,cap:16,replans:1,batches:[units.slice(0,12),units.slice(12)]}
 const run=(token=inspect(p,'w'),rev='1')=>execute(db,p,'w',token,()=>({revision:rev,stage:'design'}))
 try{
  const old=inspect(p,'w')
  assert.equal(run().used,15)
  assert.equal(run().pending.length,3)
  assert.equal(run(old,'2').observations.length,0)
  units[5].after=['a0']
  delete units[1].question
  assert.throws(()=>run(old))
  assert.equal(run().used,16)
  assert.equal(run().pending.length,3)
  p.goal='new'
  assert.throws(()=>run(),/재계획/)
  units[0].after=['a5']
  assert.throws(()=>inspect(p,'w'))
 }finally{db.close()}
})
