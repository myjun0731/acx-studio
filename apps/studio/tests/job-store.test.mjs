import {jobFile,restrictedAcl} from '../src/jobStore.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
test('Windows DACL rejects broad writes and malformed entries',()=>{
 assert.ok(restrictedAcl('D:AI(A;ID;FA;;;SY)(A;ID;0x1200a9;;;BU)(A;;FRFX;;;AU)'))
 for(const sid of ['BU','AU','WD','S-1-1-0','S-1-5-11','S-1-5-32-545'])
  for(const right of ['FA','FW','GW','0x1301bf','0x10000000','0x2'])assert.ok(!restrictedAcl('D:(A;;'+right+';;;'+sid+')'))
 for(const x of ['','D:NO_ACCESS_CONTROL','D:(XA;;FA;;;WD)','D:()'])assert.ok(!restrictedAcl(x))
})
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
