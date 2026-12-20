import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync,spawnSync} from 'node:child_process'
import {inspectWriter,releaseWriter} from '../src/writer-recovery.ts'

test('manual recovery rejects unsafe, live, or changed writer and confirms actual child exit',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'studio-recover-'))
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
 execFileSync('git',['init','-q'],{cwd})
 fs.mkdirSync(path.join(cwd,'.sdlc'))
 const file=path.join(cwd,'.sdlc','.task.writer')
 const inspect=()=>inspectWriter(cwd,'task')
 const release=token=>releaseWriter(cwd,'task',token)
 assert.throws(()=>inspectWriter(cwd,'../other'),/Invalid slug/)
 fs.writeFileSync(file,'0')
 // Elevated Windows runners can assign new objects to the Administrators group.
 // Set only these disposable fixtures to the owner required by the recovery contract.
 if(process.platform==='win32'){
  const sid=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
   '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],{encoding:'utf8'}).trim()
  assert.match(sid,/^S-1-[0-9-]+$/)
  for(const item of [path.dirname(file),file])
   execFileSync('icacls.exe',[item,'/setowner','*'+sid],{windowsHide:true})
 }
 assert.throws(inspect,/Invalid PID/)
 fs.writeFileSync(file,String(process.pid))
 const live=inspect()
 assert.equal(live.stale,false)
 assert.throws(()=>release(live.digest),/alive/)
 const dead=spawnSync(process.execPath,['-e','process.exit(0)'])
 assert.equal(dead.status,0)
 fs.writeFileSync(file,String(dead.pid))
 const stale=inspect()
 assert.equal(stale.stale,true)
 assert.throws(()=>release(live.digest),/changed/)
 try{
  fs.linkSync(file,file+'.copy')
  assert.throws(inspect,/regular writer/)
  fs.unlinkSync(file+'.copy')
 }catch(e){if(e.code!=='EPERM')throw e;t.diagnostic('Hard links unavailable on this volume')}
 release(inspect().digest)
 assert.equal(fs.existsSync(file),false)
})
