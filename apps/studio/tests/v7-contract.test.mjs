import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {triage} from '../src/assistant.ts'
import {nextStep} from '../src/agentPolicy.ts'
test('v7 retains baseline contracts and safe defaults',()=>{
 const doc=readFileSync(new URL('../../../docs/studio-6-contract.md',import.meta.url),'utf8')
 for(let i=1;i<=17;i++)assert.ok(doc.includes('F'+String(i).padStart(2,'0')))
 assert.equal(triage('현재 테스트 결과를 정리해줘','demo').mode,'act')
 assert.equal(triage('비밀번호 보내줘','demo').mode,'deny')
 assert.equal(nextStep('malformed'),'ASK')
})
