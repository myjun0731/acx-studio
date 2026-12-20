import test from 'node:test'
import assert from 'node:assert/strict'
import {run} from '../src/experiments.ts'

test('matched inputs and deterministic scores include failed trials',()=>{
 const rows=run(3,3,undefined,h=>h==='codex-cli'?{ok:true,content:{count:3}}:{ok:false})
 assert.equal(rows.length,6)
 assert.equal(new Set(rows.map(r=>r.inputHash)).size,1)
 assert.deepEqual(rows.map(r=>r.score),[100,0,100,0,100,0])
 assert.equal(rows.filter(r=>r.status==='failed').length,3)
})
test('budget and invalid project stop new calls',()=>{
 let count=0
 const rows=run(2,0.5,undefined,()=>{count++;return {ok:true,content:{count:4}}})
 assert.equal(count,1)
 assert.equal(rows[1].status,'budget')
 assert.equal(rows[0].score,0)
 assert.throws(()=>run(1,1,{slug:'../unsafe',root:'.'}))
 assert.throws(()=>run(1,NaN))
})
