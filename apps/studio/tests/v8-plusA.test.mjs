import test from 'node:test'
import assert from 'node:assert/strict'
import {checkClaims,digest8,budget8} from '../src/facts8.ts'
import {outline} from '../src/outline.ts'
test('source revision, units, precision, temporal context, unresolved claims',()=>{
 const src='1월 매출 = 2만원 [출처: 장부@3]'
 const ok='1월 매출 = 20000원 [출처: 장부@3]'
 assert.deepEqual(checkClaims(src,ok),{checked:1,held:0})
 for(const a of [ok.replace('1월','2월'),ok.replace('@3','@4'),ok.replace('20000','20001'),'불명 1건'])assert.equal(checkClaims(src,a).held,1)
 assert.equal(checkClaims(src+'\n'+src.replace('2만원','3만원'),ok).held,1)
 assert.equal(digest8(src,{0:ok,1:'위험 A\n위험 A'},3).items.length,2)
 assert.deepEqual(budget8(3,4,'0.100001'),{calls:12,usd:'1.200012'})
 assert.equal(outline('search에서 지금 오류','billing',[{slug:'search'}]).target,'')
})
