import test from 'node:test'
import assert from 'node:assert/strict'
import {reconcile} from '../src/agentPolicy.ts'
test('review votes preserve source, context and scale even when totals match',()=>{
 const a='READY\n총액=1만원 [출처: 장부@3]\n시간=1초 [출처: 측정@1]'
 const b=a.replace('1만원','10000원').replace('1초','1000ms')
 assert.equal(reconcile(a,b),'READY')
 for(const s of [b.replace('3','4'),b.replace('총액','비용'),b.replace('1000ms','1001ms'),'READY\n확인'])assert.equal(reconcile(a,s),'ASK')
 const conflict=a+'\n총액=3원 [출처: 장부@3]'
 assert.equal(reconcile(conflict,conflict),'ASK')
 assert.equal(reconcile('READY\n300ms','READY\n400ms'),'ASK')
})
