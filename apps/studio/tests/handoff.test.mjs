import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {handoffStatus} from '../src/handoff.ts'
test('handoff metadata is read-only and rejects linked results',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'handoff-view-')))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const dir=path.join(root,'.sdlc','demo','run','handoff')
 fs.mkdirSync(dir,{recursive:true})
 const view=()=>handoffStatus(root,'demo','analysis')
 assert.equal(view(),'none')
 fs.writeFileSync(path.join(dir,'analyze.md'),'')
 assert.equal(view(),'waiting')
 const alias=path.join(root,'alias')
 fs.symlinkSync(root,alias,process.platform==='win32'?'junction':'dir')
 assert.equal(handoffStatus(alias,'demo','analysis'),'waiting')
 fs.unlinkSync(alias)
 const result=path.join(dir,'analyze.result.json')
 fs.writeFileSync(result,'invalid result')
 assert.equal(view(),'received')
 fs.linkSync(result,result+'.copy')
 assert.equal(view(),'blocked')
 assert.equal(fs.readFileSync(result,'utf8'),'invalid result')
})
