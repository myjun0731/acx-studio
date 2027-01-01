import {profile,eligible,classes} from '../src/profile.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
test('separate owner analysis from project changes',()=>{
 const p=profile(['open','--profile=analysis'])
 assert.ok(p.analysis&&!p.control&&!p.editor)
 assert.throws(()=>profile(['open','--profile=analysis','--editor']))
 const request=[{host:'claude',role:'review',prompt:'review'}]
 for(const c of classes)assert.equal(eligible(c,request,'claude'),c==='공개')
 assert.ok(!eligible('공개',request,'codex'))
 assert.ok(!eligible('공개',[{...request[0],prompt:'기밀 문서'}],'claude'))
})
