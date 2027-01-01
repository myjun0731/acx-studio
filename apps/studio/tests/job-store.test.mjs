import {jobFile} from '../src/jobStore.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
test('isolated analysis store rejects shared files and linked ancestors',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'store6-')))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 t.mock.method(os,'homedir',()=>root)
 const file=jobFile(root,true)
 fs.writeFileSync(file,'')
 fs.linkSync(file,file+'-copy')
 assert.throws(()=>jobFile(root,false))
 fs.renameSync(path.join(root,'.config'),path.join(root,'old'))
 fs.symlinkSync(path.join(root,'old'),path.join(root,'.config'),'junction')
 assert.throws(()=>jobFile(root,true))
})
