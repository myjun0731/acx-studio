import test from 'node:test'
import assert from 'node:assert/strict'
import {lab8} from '../src/lab8.ts'
test('local lab atomically rejects stale, revoked, expired or duplicated writes',()=>{
 let t=1
 const code='synthetic-lab-only-code'
 const act=lab8(code,()=>t)
 const preview=()=>act('a',{action:'preview',text:'demo',revision:1}).ticket
 const send=(id,pin=code,actor='a')=>act(actor,{action:'approve',id,code:pin})
 const first=preview()
 assert.throws(()=>send(first,'wrong'))
 const stale=preview()
 t+=60000
 assert.throws(()=>send(stale))
 const x=preview(),y=preview()
 assert.throws(()=>send(x,code,'b'))
 assert.equal(send(x).confirmed,2)
 assert.throws(()=>send(x))
 assert.throws(()=>send(y))
 assert.equal(act('a',{action:'receipt',id:x}).confirmed,2)
 assert.deepEqual(act('a',{action:'read'}).comments,['demo'])
 act('a',{action:'revoke'})
 assert.throws(()=>act('a',{action:'read'}))
})
