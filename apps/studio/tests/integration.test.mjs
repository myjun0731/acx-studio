import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {integrate} from '../src/integration.ts'
function setup(t,conflict=false,fail=false){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-int-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const root=path.join(base,'repo')
 fs.mkdirSync(root)
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
 git('init','-q','-b','main')
 git('config','user.name','Test')
 git('config','user.email','test@example.org')
 fs.writeFileSync(path.join(root,'unit.test.js'),fail?'throw Error("failed")':'console.log("OK")')
 git('add','.')
 git('commit','-qm','base')
 for(const id of ['a','b']){
  git('switch','-q','-c','studio/task-'+id,'main')
  fs.writeFileSync(path.join(root,conflict?'same':id),id)
  git('add','.')
  git('commit','-qm',id)
 }
 git('switch','-q','main')
 return {root,run:(action,token)=>integrate(root,action,['a','b'],token),git}
}
test('parallel integration requires clean candidate, passing tests and exact approval',t=>{
 const {run,git}=setup(t)
 const {head,candidate}=run('prepare')
 assert.throws(()=>run('merge',head),/approval/)
 const {approval}=run('test',head)
 assert.throws(()=>run('merge','wrong'),/approval/)
 run('merge',approval)
 assert.equal(git('rev-parse','HEAD'),head)
 assert.equal(run('status').integrated,true)
 const kept=path.join(candidate,'uncommitted')
 fs.writeFileSync(kept,'keep')
 assert.throws(()=>run('cleanup',head),/Uncommitted/)
 fs.unlinkSync(kept)
 run('cleanup',head)
 assert.ok(!fs.existsSync(candidate))
})
test('conflicts do not alter main',t=>{
 const {run,git}=setup(t,true)
 const base=git('rev-parse','HEAD')
 assert.throws(()=>run('prepare'),/CONFLICT/)
 assert.equal(git('rev-parse','HEAD'),base)
})
test('failed tests or stale tips block integration',t=>{
 const {run,git}=setup(t,false,true)
 const {head}=run('prepare')
 assert.throws(()=>run('test',head),/Tests failed/)
 assert.equal(run('status').passed,false)
 git('commit','--allow-empty','-qm','changed')
 assert.throws(()=>run('merge','wrong'),/Source changed/)
})

test('explicit test-files handles host workflows, preserves failure gate and invalidates old approval',t=>{
 const {run,git}=setup(t)
 const root=git('rev-parse','--show-toplevel')
 fs.writeFileSync(path.join(root,'test.js'),'throw Error("host workflow")')
 git('add','test.js')
 git('commit','-qm','host workflow')
 const {head}=run('prepare')
 assert.throws(()=>run('test',head),/Tests failed/)
 const {approval,suite}=run('test-files',head)
 assert.equal(suite,'**/*.test.{js,cjs,mjs}')
 assert.throws(()=>run('test',head),/Tests failed/)
 assert.throws(()=>run('merge',approval),/approval/)
 const bad=setup(t,false,true).run
 assert.throws(()=>bad('test-files',bad('prepare').head),/Tests failed/)
})
test('integration lock recovery never steals a live or changed lock',t=>{
 const {root,run}=setup(t)
 const lock=path.join(root,'.git','acx-integration.lock')
 fs.writeFileSync(lock,String(process.pid))
 const {confirmation}=run('inspect-lock')
 assert.throws(()=>run('recover-lock',confirmation),/Live/)
 assert.throws(()=>run('prepare'),/EEXIST/)
})
