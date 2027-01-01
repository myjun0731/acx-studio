import test from 'node:test'
import assert from 'node:assert/strict'
import {orchestrate} from '../src/orchestrate.ts'
const task=(id,extra={})=>({id,role:'inspect',host:'codex',prompt:'test',dependsOn:[],...extra})
test('hold only input-dependent branches and serialize overlapping keys',async()=>{
 const tasks=[task('a',{needsInput:true}),task('b',{dependsOn:['a']}),task('c',{exclusive:['x','y']}),task('d',{exclusive:['y']}),task('e')]
 const active=new Set()
 let overlap=false
 const result=await orchestrate(tasks,async t=>{
  if(t.id==='d')assert.ok(!active.has('c'))
  if(t.id==='e')overlap=active.has('c')
  active.add(t.id)
  await new Promise(r=>setTimeout(r,10))
  active.delete(t.id)
  return 'ok'
 })
 assert.equal(result.status,'failed')
 assert.equal(result.tasks.a.error,'Input required')
 assert.equal(result.tasks.b.blockedBy,'a')
 assert.deepEqual(result.order.sort(),['c','d','e'])
 assert.ok(overlap)
})
test('malformed flags fail before work',async()=>{
 for(const extra of [{needsInput:'no'},{exclusive:['']}])await assert.rejects(orchestrate([task('a',extra)],async()=>''),/invalid/)
})
