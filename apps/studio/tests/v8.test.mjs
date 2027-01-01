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
