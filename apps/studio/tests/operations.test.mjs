import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {once,operate} from '../src/ops.ts'
import {parse} from '../src/diagnostics.ts'
test('diagnostics normalizes without disclosing commands',()=>{
 const c=parse('claude','plugin:example:tool: node PRIVATE - √ Connected\nother: url - ! Needs authentication')
 assert.equal(c[0].status,'연결됨')
 assert.equal(c[1].status,'인증 필요')
 assert.ok(!JSON.stringify(c).includes('PRIVATE'))
 assert.equal(parse('codex','[{"name":"a","enabled":true}]')[0].status,'등록됨 · 연결 미검사')
})
test('uncertain result cannot be replayed',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'acx-once-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 let n=0
 const op=()=>once(base,'a'.repeat(64),()=>{n++;throw Error('lost')})
 assert.throws(op,/lost/)
 assert.throws(op,/EEXIST/)
 assert.equal(n,1)
})
test('real git worktree and runner handoff preview',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'acx-ops-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const root=path.join(base,'repo')
 fs.mkdirSync(root)
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
 git('init','-q')
 git('-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-qm','base')
 const preview=operate(root,'isolate','a')
 assert.ok(!fs.existsSync(preview.target))
 const lease=operate(root,'isolate','a',preview.head)
 assert.ok(fs.existsSync(lease.target))
 assert.deepEqual(operate(root,'compare','a').conflicts,[])
 const runner=path.resolve(import.meta.dirname,'../../../plugins/sdlc/runner/acx.cjs')
 execFileSync(process.execPath,[runner,'state','init','demo','--request','test','--repo',root],{cwd:root})
 const original=operate(root,'handoff','demo')
 fs.writeFileSync(path.join(root,'.sdlc/demo/01-analysis.md'),'updated')
 const changed=operate(root,'handoff','demo',original.token)
 assert.notEqual(original.token,changed.token)
 assert.ok(!fs.existsSync(path.join(root,'.sdlc/demo/run/handoff/analyze.md')))
})
