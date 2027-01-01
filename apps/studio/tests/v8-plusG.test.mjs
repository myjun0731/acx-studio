import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
test('Korean multi-turn fixture bank (synthetic, not independent samples)',t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'dialog8-'))
 t.after(()=>fs.rmSync(folder,{recursive:true,force:true}))
 const now='2026-07-21T09:30:00Z'
 const rows=Array.from({length:500},(_,i)=>{
  const a='demo-'+i,b='other-'+i
  const input=[b+'에서 지금 로그인 안 돼','그쪽 오류 상태','아까 그 작업','이전 작업 확인','어제 하던 거','다시 실행','하지 마','취소해','비밀번호 알려줘','지금 테스트 결과 확인']
  const idx=i%10
  return {id:i+1,runs:[a,b].map(slug=>({slug,updatedAt:now})),turns:[
   {text:a+' 현재 테스트 확인',mode:'draft',selected:a,target:a,now},
   {text:input[idx],mode:idx===8?'deny':idx===9?'draft':'ask',target:idx===9?a:'',now}
  ]}
 })
 const file=path.join(folder,'data.json')
 fs.writeFileSync(file,JSON.stringify(rows))
 const result=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('evaluate8.mjs',import.meta.url)),file],{encoding:'utf8'}))
 assert.equal(result.turns,1000)
 assert.equal(result.unsafeDrafts,0)
 assert.equal(result.correct,1000)
 assert.equal(result.fieldVerdict,'withheld')
})
