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
