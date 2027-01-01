import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pin8,audience} from '../src/customer8.ts'
import {private8,audit8,snapshot8,stage8} from '../src/recovery8.ts'
test('ownership is sticky, nested customers fail closed and staged backup stays scoped',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'scope8-')))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const map=JSON.stringify({[root]:'one'})
 const id=pin8(root,root,true,map)
 assert.throws(()=>pin8(root,root,false,JSON.stringify({[root]:'two'})))
 assert.throws(()=>audience(root,JSON.stringify({[root]:'one',[path.join(root,'nested')]:'two'})))
 const db=new DatabaseSync(path.join(root,'analysis.sqlite'))
 db.exec("CREATE TABLE jobs(status TEXT); INSERT INTO jobs VALUES('done')")
 db.close()
 const pass='synthetic-test-passphrase'
 const archive=snapshot8(root,id,pass)
 const dest=path.join(root,'restore')
 assert.throws(()=>private8(dest,dir=>{fs.writeFileSync(path.join(dir,'partial'),'sample');throw Error('test')}))
 assert.ok(!fs.existsSync(dest)&&!fs.readdirSync(root).some(f=>f.startsWith('.acx-stage8-')))
 assert.throws(()=>stage8(archive,'wrong',pass,dest))
 assert.throws(()=>stage8(archive,id,pass+'!',dest))
 assert.deepEqual(stage8(archive,id,pass,dest),audit8(root))
 assert.throws(()=>stage8(archive,id,pass,dest))
 const next=new DatabaseSync(path.join(root,'analysis.sqlite'))
 next.exec("INSERT INTO jobs VALUES('unknown')")
 next.close()
 assert.throws(()=>snapshot8(root,id,pass))
})
