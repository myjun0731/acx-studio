import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {checkpoint} from '../src/checkpoints.ts'

test('checkpoint forks and stages recovery without overwriting source edits',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-checkpoint-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const root=path.join(base,'repo')
 fs.mkdirSync(root)
 const run=(...args)=>execFileSync('git',args,{cwd:root})
 const file=path.join(root,'hello')
 const commit=()=>{run('add','hello');run('-c','user.name=test','-c','user.email=test@example.org','commit','-qm','change')}
 run('init','-q')
 fs.writeFileSync(file,'before')
 commit()
 const doIt=(action,token)=>checkpoint(root,action,'demo',token)
 const save=doIt('save')
 assert.equal(save.applied,false)
 doIt('save',save.token)
 const stale=doIt('recover')
 fs.writeFileSync(file,'after')
 assert.throws(()=>doIt('recover',stale.token),/Preserve/)
 commit()
 assert.throws(()=>doIt('recover',stale.token),/changed/)
 for(const action of ['fork','recover']){
  const preview=doIt(action)
  assert.match(preview.patch,/\+before/)
  assert.equal(fs.existsSync(preview.target),false)
  const result=doIt(action,preview.token)
  assert.equal(fs.readFileSync(path.join(result.target,'hello'),'utf8'),'before')
  assert.equal(fs.readFileSync(file,'utf8'),'after')
  assert.throws(()=>doIt(action,preview.token),/already exists/)
 }
})
