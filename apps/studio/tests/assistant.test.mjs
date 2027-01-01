import test from 'node:test'
import assert from 'node:assert/strict'
import cases from './intent-cases.json' with {type:'json'}
import {inbox,triage} from '../src/assistant.ts'
for(const [mode,items] of Object.entries(cases))for(const text of items)
 test(text,()=>assert.equal(triage(text,'demo').mode,mode))
test('priority queue with twenty runs',()=>{
 const runs=Array.from({length:20},(_,i)=>({slug:String(i),stage:'design',problems:i===17?['bad']:[],failedSteps:i===8?[1]:[]}))
 assert.deepEqual(inbox(runs).slice(0,2).map(r=>r.slug),['17','8'])
 assert.equal(inbox(runs).length,20)
})
