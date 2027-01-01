import {preflight} from '../src/agentPolicy.ts'
import {proposal,policy} from '../src/agentPolicy.ts'
import {orchestrate} from '../src/orchestrate.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
test('disabled hosts never enter plan, limits block before scheduling',async()=>{
 for(const c of [true,false]){
  const p=proposal('check','review',c,!c,true,1)
  assert.deepEqual(p.tasks.map(t=>t.host),[c?'codex':'claude'])
 }
 for(const flags of [[false,false,2],[true,true,2]]) assert.throws(()=>proposal('check','review',flags[0],flags[1],true,flags[2]))
 const p=proposal('check','review',true,true,false,3)
 assert.equal(p.concurrency,1)
 assert.deepEqual(p.tasks[1].dependsOn,['design'])
 assert.throws(()=>policy({...p,tasks:[{...p.tasks[0],dependsOn:['design']}]}))
 const task=p.tasks[2]
 const fixed=preflight([task])[0].estimate-task.prompt.length
 const limit=24000-fixed
 for(const n of [limit-1,limit])assert.equal(preflight([{...task,prompt:'가'.repeat(n)}])[0].estimate,fixed+n)
 for(const n of [limit+1,8000])assert.throws(()=>preflight([{...task,prompt:'x'.repeat(n)}]))
 assert.equal((await orchestrate(p.tasks,async()=> 'dry run')).status,'succeeded')
})
