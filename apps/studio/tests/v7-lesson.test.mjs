import test from 'node:test'
import assert from 'node:assert/strict'
import {encode,decode,selectLesson} from '../src/lesson7.ts'
test('two-device encrypted preference log, conflict and revocation',async()=>{
 const a={value:1,device:'A',seq:1,previous:'',at:Date.now()}
 const b={...a,device:'B',seq:2,previous:'A-1',value:null}
 const pass='synthetic-passphrase'
 const file=await encode(a,pass,'one')
 assert.deepEqual(await decode(file,pass,'one'),a)
 await assert.rejects(decode(file,pass,'two'))
 await assert.rejects(decode(file,pass+'x','one'))
 assert.equal(selectLesson([b,a]).value,null)
 assert.throws(()=>selectLesson([a,b,{...b,device:'A'}]))
 assert.throws(()=>selectLesson([b]))
 assert.throws(()=>selectLesson([a,a]))
})
