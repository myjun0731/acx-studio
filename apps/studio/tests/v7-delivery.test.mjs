import test from 'node:test'
import assert from 'node:assert/strict'
import {delivery,formats,resultFile} from '../src/delivery.ts'
import {reconcile,policy,preflight} from '../src/agentPolicy.ts'
test('deliverables keep independent drafts and explicit holds',()=>{
 for(const f of formats){
  const p=policy(delivery('공개 예시',f,4))
  assert.equal(preflight(p.tasks).length,4)
  assert.deepEqual(p.tasks.map(t=>t.prompt.includes('READY(')),[true,true,false,false])
  assert.deepEqual(p.tasks[1].dependsOn,[])
  const rows=p.tasks.map(t=>({id:t.id,status:'succeeded',output:'ok'}))
  assert.equal(resultFile('succeeded',rows),undefined)
  rows[2].output='{"decision":"ACCEPT","reason":"body"}'
  assert.equal(resultFile('waiting',rows),undefined)
  assert.equal(resultFile('succeeded',rows).text,'body')
 }
 const plan=delivery('x',formats[0],4)
 assert.ok(policy(plan).delivery)
 plan.payload.tasks[1].dependsOn=['design']
 assert.throws(()=>policy(plan))
 assert.equal(reconcile('READY\na','REVISE\nb'),'REVISE')
 assert.equal(reconcile('READY\na','READY\nb'),'READY')
 for(const bad of ['ASK\nwhy','READY','READY\na\nASK',''])assert.equal(reconcile('READY\na',bad),'ASK')
 assert.throws(()=>delivery('x',formats[0],3))
})
