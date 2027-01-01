// Process death at the Studio receipt boundary. The outbox simulates a remote
// effect. No provider is contacted and no uncertain receipt is replayed.
import {spawnSync} from 'node:child_process'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {failureKey} from '../src/control.ts'
test('failure grouping ignores changing details and respects stage, host, error type',()=>{
 const key=failureKey('test|codex|run',Error('pid1'))
 assert.equal(key,failureKey('test|codex|run',Error('pid2')))
 for(const step of ['implement|codex|run','test|claude|run','test|codex|resume'])assert.notEqual(key,failureKey(step,Error()))
 assert.notEqual(key,failureKey('test|codex|run',new TypeError()))
})
import {pauseRepeated} from '../src/control.ts'
test('manual resume does not erase repeated failures but runner success does',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'breaker-'))
 const c=control(root,true,root)
 const db=new DatabaseSync(path.join(root,'studio.sqlite'))
 t.after(()=>{db.close();c.close();fs.rmSync(root,{recursive:true,force:true})})
 db.exec("INSERT INTO runs(slug) VALUES('s')")
 const add=(action,status)=>db.prepare("INSERT INTO events(slug,action,status,detail) VALUES('s',?,?,'x')").run(action,status)
 const fail=()=>{add('failure','error');return pauseRepeated(db,'s','x')}
 for(const command of ['run','resume']){
  add(command,'finished')
  assert.equal(fail(),false)
  add('resume','ok')
  assert.equal(fail(),false)
  assert.equal(fail(),true)
  assert.ok(c.view('s',docs).paused)
  db.exec("INSERT INTO leases VALUES('s','stale',0)")
  for(const action of ['reconcile','resume'])await c.apply('s',{action,confirm:'stale',operationId:randomUUID(),token:c.view('s',docs).token},()=>docs)
  assert.equal(c.view('s',docs).paused,false)
 }
})
import {control} from '../src/control.ts'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
const docs={state:JSON.stringify({stage:'analysis',revision:1})}
test('restart reconciles simulated receipt boundaries without replay',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'acx-restart-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}))
 const file=path.join(root,'studio.sqlite')
 control(root,true,root).close()
 for(let i=0;i<50;i++){
  const slug='s'+i,id=randomUUID(),phase=i%5
  const effect=path.join(root,slug)
  const child=spawnSync(process.execPath,['-e',`
  const [file,slug,id,effect,p]=process.argv.slice(1)
  const db=new (require('node:sqlite').DatabaseSync)(file)
  if(+p===0)process.exit(71)
  db.exec('BEGIN IMMEDIATE')
  db.prepare('INSERT INTO runs(slug) VALUES(?)').run(slug)
  db.prepare("INSERT INTO receipts VALUES(?,?,'synthetic','pending')").run(id,slug)
  db.prepare('INSERT INTO leases VALUES(?,?,0)').run(slug,id)
  db.exec('COMMIT')
  if(+p===1)process.exit(71)
  require('node:fs').appendFileSync(effect,'1')
  if(+p===2)process.exit(71)
  db.prepare("UPDATE receipts SET status='done' WHERE id=?").run(id)
  if(+p===3)process.exit(71)
  db.prepare('DELETE FROM leases WHERE id=?').run(id)
  process.exit(71)`,file,slug,id,effect,String(phase)],{windowsHide:true})
  assert.equal(child.status,71,child.stderr.toString())
  const c=control(root,true,root)
  try{
   const v=c.view(slug,docs)
   assert.equal(!!v.lease,phase>0&&phase<4)
   if(phase)await assert.rejects(c.apply(slug,{action:'step',operationId:id,token:v.token},()=>docs))
   if(phase===3){
    for(const action of ['pause','reconcile'])await c.apply(slug,{action,confirm:id,operationId:randomUUID(),token:c.view(slug,docs).token},()=>docs)
    assert.equal(c.view(slug,docs).lease,undefined)
   }
   assert.equal(fs.existsSync(effect)?fs.readFileSync(effect,'utf8'):'',phase>1?'1':'')
  }finally{c.close()}
  const db=new DatabaseSync(file)
  try{if(phase>=3)assert.equal(db.prepare('SELECT status FROM receipts WHERE id=?').get(id).status,'done')}finally{db.close()}
 }
})
