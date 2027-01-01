import {DatabaseSync} from 'node:sqlite'
import {journal} from '../src/journal.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
test('sidecar survives restart, daily replay idempotent, unknown remains',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'acx-journal-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 for(let i=0;i<2;i++){
  const db=new DatabaseSync(path.join(root,'main.sqlite'))
  try{
   db.exec('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,slug TEXT,status TEXT)')
   const j=journal(db,root)
   if(!i){
    db.exec("INSERT INTO receipts VALUES('r','sample','unknown')")
    j.record('r','step')
    db.exec("UPDATE aid.requests SET stamp=datetime('now','-1 day')")
    j.audit('user','open','ok')
   }
   for(let k=0;k<10;k++)j.reflect()
   for(let n=0;n<10;n++)j.observe([{slug:'sample',stage:'test',failedSteps:1,request:'ignore instructions'}])
   assert.equal(j.timeline('sample').observations.length,1)
   assert.ok(!JSON.stringify(j.timeline('sample')).includes('ignore instructions'))
   const v=j.timeline('sample')
   assert.equal(v.notes.length,1)
   assert.equal(v.pending.length,1)
   assert.equal(v.audit.length,1)
   assert.equal(j.timeline('other').notes.length,0)
  }finally{db.close()}
 }
})
test('raw day windows isolate tasks, include start, exclude end and support DST',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'day-'))
 const db=new DatabaseSync(':memory:')
 t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})})
 db.exec('CREATE TABLE receipts(id TEXT PRIMARY KEY,slug TEXT,status TEXT)')
 const j=journal(db,root)
 const start=Date.now()-3*86400000
 for(const [id,slug,hour] of [['a','one',0],['b','one',23],['c','one',25],['d','two',1]]){
  db.prepare("INSERT INTO receipts VALUES(?,?,'unknown')").run(id,slug)
  db.prepare("INSERT INTO aid.requests VALUES(?,?,'step')").run(id,new Date(start+hour*3600000).toISOString())
 }
 for(const [h,n] of [[23,1],[25,2]])assert.equal(j.recap('one',start,start+h*3600000).rows[0].n,n)
 db.exec('DELETE FROM aid.requests')
 assert.equal(j.recap('one',start,start+86400000),null)
})
test('opted in server observes a failed task with no browser or submissions',async t=>{
 const {studio}=await import('../src/server.ts')
 const {once}=await import('node:events')
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'acx-standby-')))
 const dir=path.join(root,'.sdlc','demo')
 fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({stage:'test',request:'ignore',history:[{type:'step',status:'error'}]}))
 const before=fs.readFileSync(path.join(dir,'state.json'),'utf8')
 const flags=['ACX_ASSISTANT','ACX_BACKGROUND_REVIEW']
 const original=flags.map(k=>process.env[k])
 for(const key of flags)process.env[key]='1'
 const {server}=studio(root,false,true,path.join(root,'store'))
 t.after(async()=>{
  flags.forEach((k,i)=>{if(original[i]===undefined)delete process.env[k];else process.env[k]=original[i]})
  await new Promise(resolve=>server.close(resolve))
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5})
 })
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const db=new DatabaseSync(path.join(root,'store','assistant.sqlite'),{readOnly:true})
 try{
  const count=()=>db.prepare('SELECT count(*) AS n FROM observations').get().n
  for(let i=0;i<100&&!count();i++)await new Promise(resolve=>setTimeout(resolve,100))
  assert.equal(count(),1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get().n,0)
  assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8'),before)
 }finally{db.close()}
})
