import {control} from '../src/control.ts'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
test('preserve pre-cleanup events once and reject unknown versions',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'acx-upgrade-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const open=()=>control(root,true,root)
 open().close()
 const file=path.join(root,'studio.sqlite')
 const db=new DatabaseSync(file)
 try{db.exec("INSERT INTO events(at,slug) VALUES('2001','demo')")}finally{db.close()}
 const backup=path.join(root,'before-4','copy.sqlite')
 control(root,false,root).close()
 assert.equal(fs.existsSync(backup),false)
 open().close()
 open().close()
 const old=new DatabaseSync(backup,{readOnly:true})
 const current=new DatabaseSync(file)
 try{
  assert.equal(old.prepare('SELECT slug FROM events').get().slug,'demo')
  assert.equal(current.prepare('SELECT slug FROM events').get(),undefined)
  current.exec('PRAGMA user_version=99')
 }finally{old.close();current.close()}
 assert.throws(open,/Unknown Studio store/)
})
