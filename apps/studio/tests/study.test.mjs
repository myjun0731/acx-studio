import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const html=readFileSync(new URL('../study.html',import.meta.url),'utf8')
const scripts=Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>m[1])
new vm.Script(scripts.join('\n'))
const evaluate=vm.runInNewContext(scripts[0]+'\nevaluate')
test('synthetic pairs only: no verdict for small or unbalanced samples, reject invalid rows',()=>{
 const rows=Array.from({length:5},(_,i)=>{
  const runs=[{version:'4.0.0',ms:10000,elapsed:10000,success:true},{version:'6.0.0',ms:8000,elapsed:9000,success:true}]
  return {protocol:'ACX6-1',id:i+1,consent:true,existing:true,runs:i%2?runs.reverse():runs}
 })
 assert.equal(evaluate(rows.slice(1)).median,undefined)
 assert.equal(evaluate(rows).median,20)
 assert.equal(evaluate(rows).status,'표본 내 목표 충족')
 assert.equal(evaluate(rows.map((r,i)=>({...r,id:i*2+1,runs:rows[0].runs}))).median,undefined)
 assert.throws(()=>evaluate([...rows,rows[0]]))
 rows[0].runs[1].elapsed=900000
 assert.throws(()=>evaluate(rows))
 rows[0].runs[1].success=false
 assert.equal(evaluate(rows).status,'표본 내 목표 미충족')
 rows[0].consent=false
 assert.throws(()=>evaluate(rows))
 rows[0].consent=true
 rows[0].runs[0].ms=0
 assert.throws(()=>evaluate(rows))
})
