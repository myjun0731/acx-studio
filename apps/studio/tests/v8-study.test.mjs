import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const html=readFileSync(new URL('../study-7-8.html',import.meta.url),'utf8')
const scripts=Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>m[1])
new vm.Script(scripts.join('\n'))
const evaluate=vm.runInNewContext(scripts[0]+'\nevaluate')
test('synthetic pairs only: no verdict for small or unbalanced samples, reject invalid rows',()=>{
 const rows=Array.from({length:5},(_,i)=>{
  const runs=[{version:'7.0.0',ms:10000,elapsed:10000,success:true},{version:'8.0.0',ms:8000,elapsed:9000,success:true}]
  return {task:'T1',sample:'participant',protocol:'ACX8-pilot-1',id:i+1,consent:true,existing:true,runs:i%2?runs.reverse():runs}
 })
 assert.throws(()=>evaluate(rows.map(r=>({...r,protocol:'ACX6-1'}))))
 assert.equal(evaluate(rows.slice(1)).median,undefined)
 assert.equal(evaluate(rows).median,20)
 assert.match(evaluate(rows).status,/Wilson/)
 assert.match(evaluate(rows).status,/성공 전환 0명/)
 assert.equal(evaluate(rows).calls,null)
 for(const r of rows)for(const run of r.runs){
  run.calls=run.version==='7.0.0'?10:7
  run.cost=0
 }
 assert.equal(Math.round(evaluate(rows).calls),30)
 assert.equal(evaluate(rows).cost,null)
 rows[0].runs[0].calls=-1
 assert.throws(()=>evaluate(rows))
 rows[0].runs[0].calls=null
 assert.equal(evaluate(rows).calls,null)
 assert.match(evaluate(rows).status,/확증 판정 보류.*호출 누락 1쌍/)
 assert.equal(evaluate(rows.map((r,i)=>({...r,id:i*2+1,runs:rows[0].runs}))).median,undefined)
 assert.throws(()=>evaluate([...rows,rows[0]]))
 rows[0].runs[1].elapsed=900000
 assert.throws(()=>evaluate(rows))
 rows[0].runs[1].success=false
 assert.equal(evaluate(rows).median,undefined)
 rows[0].consent=false
 assert.throws(()=>evaluate(rows))
 rows[0].consent=true
 rows[0].runs[1].elapsed=9000
 rows[0].runs[1].success=true
 rows[0].runs[0].ms=0
 assert.equal(evaluate(rows).median,undefined)
 assert.throws(()=>evaluate(rows.map(r=>({...r,sample:'simulation'}))))
 assert.throws(()=>evaluate(rows.map(r=>({...r,task:'T2'}))))
})
