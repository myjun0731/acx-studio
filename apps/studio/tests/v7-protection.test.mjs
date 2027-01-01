import test from 'node:test'
import assert from 'node:assert/strict'
import {eligible,classes} from '../src/profile.ts'
test('public-only host filter, normalized role and follow-up secrets',()=>{
 const ok=(label,role,prompt,hosts='claude')=>eligible(label,[{host:'claude',role,prompt}],hosts)
 for(const label of classes)assert.equal(ok(label,'QA','review'),label==='공개')
 assert.ok(!ok('공개','QA','review','codex'))
 assert.ok(!ok('공개','ＰＡＳＳＷＯＲＤ=demo','review'))
 assert.ok(!ok('공개','QA','{"answer":"Bea\u200brer example"}'))
})
