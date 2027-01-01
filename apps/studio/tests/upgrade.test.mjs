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
  const marker=path.join(root,'before-4','studio-4.json')
  const meta=JSON.parse(fs.readFileSync(marker,'utf8'))
  fs.writeFileSync(marker,JSON.stringify({...meta,created:Date.now()-31*86400000}))
 }finally{old.close();current.close()}
 open().close()
 assert.equal(fs.existsSync(backup),false)
 open().close()
 assert.equal(fs.existsSync(backup),false)
 const unknown=new DatabaseSync(file)
 try{unknown.exec('PRAGMA user_version=99')}finally{unknown.close()}
 assert.throws(open,/Unknown Studio store/)
})
