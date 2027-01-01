import test from 'node:test'
import assert from 'node:assert/strict'
import {encode,conflict8,selectLesson,rotateLesson,decode} from '../src/lesson7.ts'
test('two synthetic replicas, concurrent reset, rotate selected head and retain originals',async()=>{
 const a={device:'A',seq:1,value:1,at:Date.now(),previous:''}
 const b={...a,device:'B',seq:2,previous:'A-1',value:null}
 const c={...b,device:'A',value:2}
 const rows=[a,b,c]
 assert.throws(()=>selectLesson(rows))
 assert.deepEqual(conflict8(rows),[b,c])
 const key='synthetic-new-passphrase'
 const old='synthetic-old-passphrase'
 const files=await Promise.all(rows.map(row=>encode(row,old,'prior')))
 const recovered=await Promise.all(files.map(blob=>decode(blob,old,'prior')))
 const selected=conflict8(recovered).find(row=>row.device==='B')
 assert.deepEqual(selected,b)
 const fresh=await rotateLesson(selected.value,key,'fresh','A')
 assert.deepEqual(await decode(files[1],old,'prior'),b)
 await assert.rejects(()=>decode(fresh,key,'prior'))
 assert.equal((await decode(fresh,key,'fresh')).value,null)
 await assert.rejects(()=>decode(fresh,'synthetic-old-passphrase','fresh'))
 assert.equal(rows.length,3)
})
