import test from 'node:test'
import assert from 'node:assert/strict'
import {nextStep,policy,proposal} from '../src/agentPolicy.ts'
test('adaptive scopes require explicit fourth call and validated review routing',()=>{
 const plan=structuredClone(proposal('check','lead',true,true,true,4,true))
 assert.deepEqual(policy(plan),plan)
 assert.throws(()=>policy({...plan,cap:3}))
 plan.tasks[3].dependsOn.push('design')
 assert.throws(()=>policy(plan))
 assert.equal(nextStep('REVISE\nfix'), 'REVISE')
 assert.equal(nextStep('ACCEPT\r\nok'), 'ACCEPT')
 for(const s of ['REVISE','REVISE\n ','REVISE\nASK','ask','REVISE more','untrusted'])assert.equal(nextStep(s),'ASK')
})
