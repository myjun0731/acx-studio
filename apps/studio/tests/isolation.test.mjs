import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {identity} from '../src/isolation.ts'
import {stageLimit} from '../src/limits.ts'
test('L4 requires registered linked worktree and a stable revision',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-tree-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:4}))
 const main=path.join(base,'main'),linked=path.join(base,'work tree')
 const git=(...args)=>execFileSync('git',['-c','user.email=t@example.invalid','-c','user.name=t',...args])
 git('init','-q','--separate-git-dir='+path.join(base,'repo'),main)
 git('-C',main,'commit','--allow-empty','-qm','base')
 assert.throws(()=>identity(main))
 git('-C',main,'worktree','add','-q','-b','isolated',linked)
 const before=identity(linked)
 git('-C',linked,'commit','--allow-empty','-qm','advance')
 assert.notEqual(identity(linked).head,before.head)
 assert.equal(stageLimit(2,4),3)
})
