import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
test('compatibility registry',()=>{
 const doc=fs.readFileSync(new URL('../../../docs/studio-8-contract.md',import.meta.url),'utf8')
 for(let i=1;i<=7;i++)assert.ok(doc.includes('V7-0'+i))
 const registry=[['v7-goal'],['v7-delivery'],['agent-policy'],['v7-watch'],['v7-writer','v7-mode'],['v7-lesson','v7-vault'],['v7-outline','cross.test.cjs']]
 registry.forEach((names,i)=>{
  const row=doc.split('\n').find(line=>line.includes('V7-0'+(i+1)))
  for(const name of names){
   assert.ok(row.includes(name))
   assert.ok(fs.existsSync(new URL(name.endsWith('.cjs')?'../../../tests/runner/'+name:name+'.test.mjs',import.meta.url)))
  }
 })
})
import {outline} from '../src/outline.ts'
import {canPlan} from '../src/assistant.ts'
test('target mismatch, correction and document intent',()=>{
 const runs=['search','billing'].map(slug=>({slug,updatedAt:null}))
 assert.deepEqual(outline('검색 쪽 로그인 안 돼','billing',runs).candidates,['search'])
 assert.equal(outline('검색 말고 다른 거','search',runs).target,'')
 assert.equal(canPlan('어제 하던 거 이어서 해','무관한 값','billing'),false)
 for(const goal of ['실행 계획 작성해줘','오류 수정 방안 정리']){
  assert.equal(outline(goal,'search',runs).mode,'draft')
  assert.ok(canPlan(goal,'','search'))
 }
})
import {reconcile} from '../src/agentPolicy.ts'
import {resultFile} from '../src/delivery.ts'
test('hold conflicting quantities and question-only repair',()=>{
 assert.equal(reconcile('READY\n3건','READY\n4건'),'ASK')
 assert.equal(reconcile('READY\n3만원','READY\n3원'),'ASK')
 const rows=['design','risks','summary','repair'].map((id,i)=>({id,status:'succeeded',output:['READY\nx','READY\nx','{"decision":"REVISE","reason":"fix"}','ASK\n확인 필요'][i]}))
 assert.equal(resultFile('succeeded',rows),undefined)
 rows[3].output='READY\n수정 3건'
 assert.match(resultFile('succeeded',rows).warning,/출처/)
})
