import test from 'node:test'
import assert from 'node:assert/strict'
import {journal,forms} from '../src/review7.ts'
test('local midnight, duplicate IDs and no request or error body',()=>{
 const now=new Date(2026,3,1,0,0,1)
 const r={slug:'alpha',failedSteps:2,problems:['SECRET'],request:'SECRET',updatedAt:now.toISOString()}
 for(const i of forms.keys())assert.doesNotMatch(journal([r],i,now),/SECRET/)
 assert.equal(journal([r,r],0,now).split('alpha').length,2)
 assert.doesNotMatch(journal([{...r,updatedAt:new Date(+now-2000).toISOString()}],0,now),/alpha/)
 assert.doesNotMatch(journal([r],3,now),/alpha/)
 assert.match(journal([r],4,now),/alpha/)
})
