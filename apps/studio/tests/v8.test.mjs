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
import {DatabaseSync} from 'node:sqlite'
import {receipts} from '../src/receipts8.ts'
test('reservations survive reopen, never store plaintext or repeat unknown',()=>{
 const db=new DatabaseSync(':memory:')
 const log=receipts(db)
 log.reserve('first','design')
 assert.throws(()=>receipts(db).reserve('first','design'))
 assert.equal(log.summary('first')[0].state,'inflight')
 log.receive('first','design','private')
 assert.equal(log.read('first','design'),undefined)
 log.reserve('second','summary')
 log.closeUnknown('second')
 assert.equal(log.summary('second')[0].state,'unknown')
 assert.throws(()=>log.receive('first','design','again'))
 db.close()
})
import {sections} from '../src/sections8.ts'
import {watcher} from '../src/watch7.mjs'
test('section boundaries, surrogate pairs, escaped lines and expired delegation',()=>{
 for(const n of [7999,8000,8001,23999,24000,24001]){
  const source='😀"한\n'.repeat(n).slice(0,n-2)+'끝!'
  const a=sections(source)
  assert.equal(a.join(''),source)
  assert.ok(a.every(s=>JSON.stringify(s).length<=3800))
 }
 const db=new DatabaseSync(':memory:'),w=watcher(db)
 w.grant('a',1,10,1)
 assert.throws(()=>w.grant('b',1,12,2))
 w.grant('b',1,14,10)
 assert.equal(w.result().slug,'b')
 db.close()
})
import {bridge,claim8,revision8,validate8} from '../src/bridge8.ts'
test('goal handoff isolates slug, pins revision and reserves one delivery budget',()=>{
 const row={revision:2,stage:'design',problems:[],documents:{}}
 const plan={id:'g',goal:'review',until:Date.now()+60000,batches:[[{id:'a',slug:'a',revision:revision8(row)}]]}
 const raw=bridge(plan,{observations:[{id:'a',summary:'ok'},{id:'b',summary:'other-tenant'}]},'a','업무 보고서')
 assert.ok(!JSON.stringify(raw).includes('other-tenant'))
 assert.equal(validate8(raw,'a',row).id,'g')
 assert.throws(()=>validate8(raw,'a',{...row,revision:3}))
 const db=new DatabaseSync(':memory:')
 claim8(db,'g','job')
 claim8(db,'g','job')
 assert.throws(()=>claim8(db,'g','job2'))
 db.close()
})
import {rule8,prepare8,publish8} from '../src/rules8.mjs'
test('one local digest per day with independent bounded tasks',async()=>{
 const now=new Date(2026,0,1,9)
 const runs=Array.from({length:18},(_,i)=>({slug:'r'+i,stage:i?'test':'done',failedSteps:1,problems:[]}))
 const db=new DatabaseSync(':memory:'),w=watcher(db)
 w.claim('a',+now)
 for(const parallel of [1,2,4]){
  const rule=rule8(JSON.stringify({days:[now.getDay()],hour:9,until:+now+3600000,skip:[],exclude:['r1'],parallel}))
  const result=await prepare8(rule,runs,now)
  assert.equal(result.rows.length,16)
  assert.equal(publish8(db,'a',result,rule,now),parallel===1)
  assert.equal(await prepare8(rule,runs,new Date(+now+3600000)),undefined)
 }
 db.close()
})
import {timeline} from '../src/review7.ts'
test('previous day evidence and distinct review sources',()=>{
 const now=new Date(2026,5,5,12)
 const events=['error','ok'].map((outcome,i)=>({kind:'step',stage:'test',outcome,at:new Date(+now+i).toISOString()}))
 const rows=[{slug:'x',events,request:'never'}]
 assert.equal(timeline(rows,8).filter(s=>s.includes('x/test')).length,1)
 assert.match(timeline(rows,6).join(''),/이벤트 없음/)
 assert.doesNotMatch(timeline(rows,0,new Date(2026,5,6)).join(''),/x\/test/)
 assert.match(timeline(rows,0,now).join(''),/error/)
})
import {rotateLesson,decode,lessonIssue} from '../src/lesson7.ts'
test('rotate active preference into isolated first record with new key',async()=>{
 const pass='synthetic-key-for-tests'
 const file=await rotateLesson(1,pass,'new','B')
 assert.equal((await decode(file,pass,'new')).seq,1)
 await assert.rejects(()=>decode(file,pass,'old'))
 await assert.rejects(()=>decode(file,pass+'2','new'))
 assert.match(lessonIssue(Error('limit')),/32/)
 assert.match(lessonIssue(Error('duplicate')),/동시/)
})
import {agenda} from '../src/agenda8.ts'
import {tenantProjects} from '../src/portfolio.ts'
import path from 'node:path'
test('customer allowlist and local agenda at 10k rows',()=>{
 const [a,b,c]=['a','b','c'].map(s=>path.resolve(s))
 assert.deepEqual(tenantProjects(a,[b,c],JSON.stringify({[a]:'x',[b]:'x',[c]:'y'})),[b])
 assert.throws(()=>tenantProjects(a,[c],'{}'))
 for(const n of [100,1000,10000]){
  const rows=Array.from({length:n},(_,i)=>({slug:String(i),stage:i?'test':'done'}))
  const tabs=agenda(rows,new Map([['1',{due:'2026-03-01'}],['2',{due:'2026-02-28'}]]),new Date(2026,2,1))
  assert.equal(tabs['오늘'].length,1)
  assert.equal(tabs['기한 초과'].length,1)
  assert.equal(tabs['미완료'].length,n-1)
 }
})
import {mock8} from '../src/issue8.ts'
test('offline comment approval is single use and invalidated by changes',()=>{
 const mock=mock8(),raw='{"id":"x","title":"demo","revision":1}'
 const t=mock.preview(raw,'ok')
 assert.throws(()=>mock.consume(t.id,raw,'changed'))
 const u=mock.preview(raw,'ok')
 assert.match(mock.consume(u.id,raw,'ok'),/demo/)
 assert.throws(()=>mock.consume(u.id,raw,'ok'))
 const v=mock.preview(raw,'ok')
 mock.cancel()
 assert.throws(()=>mock.consume(v.id,raw,'ok'))
})
test('partial resume needs every response and one exclusive claim',()=>{
 const db=new DatabaseSync(':memory:')
 db.exec("CREATE TABLE jobs(id TEXT PRIMARY KEY,status TEXT); INSERT INTO jobs VALUES('job','interrupted8')")
 const log=receipts(db)
 assert.equal(log.resume('job',['design']),false)
 log.reserve('job','design')
 assert.equal(log.resume('job',['design']),false)
 log.receive('job','design','test')
 assert.equal(log.resume('job',['design']),false)
 db.exec("UPDATE steps8 SET body='mock'")
 assert.equal(log.resume('job',['other']),false)
 assert.ok(log.resume('job',['design']))
 assert.equal(log.resume('job',['design']),false)
 db.close()
})
test('protected answer stays scoped on Windows', {skip:process.platform!=='win32'},()=>{
 const db=new DatabaseSync(':memory:'),log=receipts(db)
 log.reserve('id','step')
 log.receive('id','step','테스트',true)
 assert.equal(log.read('id','step'),'테스트')
 db.exec("UPDATE steps8 SET step='other'")
 assert.throws(()=>log.read('id','other'))
 db.close()
})
import {assemble8,checkpoint8} from '../src/sections8.ts'
test('manual checkpoint restoration checks scope and missing segments',()=>{
 const text='x'.repeat(4000)
 const raw=JSON.stringify({schema:'studio.sections/8',slug:'x',text,answers:['one','two']})
 const value=checkpoint8(raw,'x')
 assert.equal(assemble8(sections(text),value.answers),'one\n\ntwo')
 assert.equal(assemble8(sections(text),{1:'two'}),'')
 assert.throws(()=>checkpoint8(raw,'y'))
 assert.throws(()=>checkpoint8(raw.replace(',"two"',''),'x'))
})
import {diff8,apply8} from '../src/delta8.ts'
test('compact stream over coalesced changes, deletion, reorder and restart',()=>{
 const base={seq:1,epoch:'A',freshness:'live',runs:Array.from({length:10000},(_,i)=>({slug:String(i),stage:'test'}))}
 const next={...base,seq:4,runs:[{slug:'new'},...base.runs.slice(1).reverse()]}
 const delta=diff8(base,next)
 assert.equal(delta.updates.length,1)
 assert.deepEqual(apply8(base,delta),next)
 assert.throws(()=>apply8(next,delta))
 assert.equal(diff8(base,{...next,epoch:'B'}),undefined)
 assert.equal(diff8(base,{...next,seq:15}),undefined)
 assert.equal(diff8(base,{...next,seq:31}),undefined)
 const same=diff8(base,{...base,seq:2})
 assert.ok(JSON.stringify(same).length<200)
})
import {snapshotSink} from '../src/server.ts'
import {EventEmitter} from 'node:events'
test('old SSE always sends full frames, compact clients can recover after gaps',()=>{
 for(const compact of [false,true]){
  const frames=[]
  const send=snapshotSink(Object.assign(new EventEmitter(),{write:x=>frames.push(x)}),compact)
  for(const seq of [1,2,17])send({seq,epoch:'x',freshness:'live',runs:[{slug:'a'}]})
  assert.deepEqual(frames.map(f=>f.split('\n')[0]),['event: snapshot',compact?'event: delta':'event: snapshot','event: snapshot'])
 }
})
