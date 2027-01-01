import test from 'node:test'
import assert from 'node:assert/strict'
import {conflict8,selectLesson,rotateLesson,decode} from '../src/lesson7.ts'
test('two synthetic replicas, concurrent reset, rotate and isolate revoked key',async()=>{
 const a={device:'A',seq:1,value:1,at:Date.now(),previous:''}
 const b={...a,device:'B',seq:2,previous:'A-1',value:null}
 const c={...b,device:'A',value:2}
 const rows=[a,b,c]
 assert.throws(()=>selectLesson(rows))
 assert.deepEqual(conflict8(rows),[b,c])
 const key='synthetic-new-passphrase'
 const original=await rotateLesson(c.value,'synthetic-old-passphrase','fresh','B')
 assert.equal((await decode(original,'synthetic-old-passphrase','fresh')).value,c.value)
 const fresh=await rotateLesson(b.value,key,'fresh','A')
 assert.equal((await decode(fresh,key,'fresh')).value,null)
 await assert.rejects(()=>decode(fresh,'synthetic-old-passphrase','fresh'))
 assert.equal(rows.length,3)
})
