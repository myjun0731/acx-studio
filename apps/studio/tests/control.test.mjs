import {test} from 'node:test'
import assert from 'node:assert/strict'
import {control,compile} from '../src/control.ts'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
const draft={roles:{analyst:'claude',architect:'claude',developer:'codex',tester:'codex',reviewer:'claude',reporter:'codex'},autonomy:3,globalMaxCalls:4,budgetUnits:15,nodes:['analysis','approval','design','approval','implement','test','review','report'].map((kind,i)=>({kind,id:String(i),guards:i===1?'analysis':'design',maxCalls:1,retries:0}))}
test('limited plans persist as L0 for legacy readers',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-'))
 const c=control(root,true,root)
 const db=new DatabaseSync(path.join(root,'studio.sqlite'))
 t.after(()=>{db.close();c.close();fs.rmSync(root,{recursive:true,force:true})})
 const docs={state:JSON.stringify({stage:'analysis',revision:1})}
 const starts=Date.now()
 await c.apply('demo',{action:'bind',operationId:randomUUID(),token:c.view('demo',docs).token,draft:{...draft,delegation:{version:1,slug:'demo',hosts:['claude'],steps:['analysis'],starts,until:starts+3600000}}},()=>docs)
 assert.equal(JSON.parse(db.prepare('SELECT plan FROM runs').get().plan).level,0)
 assert.equal(c.view('demo',docs).plan.level,3)
})
test('deny bypass and unsupported external nodes',()=>{
 for(const change of [{nodes:draft.nodes.slice(1)},{nodes:[...draft.nodes,draft.nodes[0]]},{nodes:draft.nodes.map(n=>({...n,requestsExternalSend:true}))},{autonomy:5},{globalMaxCalls:201}])assert.throws(()=>compile({...draft,...change}))
})
test('shared SQLite lease survives restart and requires explicit reconciliation',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-lease-'))
 const init=()=>control(root,true,root)
 const a=init(),b=init()
 const db=new DatabaseSync(path.join(root,'studio.sqlite'))
 t.after(()=>{a.close();b.close();db.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:4})})
 const docs={state:JSON.stringify({stage:'analysis',revision:1})}
 const apply=(c,action,extra={})=>c.apply('demo',{action,operationId:randomUUID(),token:c.view('demo',docs).token,...extra},()=>docs)
 const old=a.view('demo',docs)
 await apply(b,'bind',{draft})
 await assert.rejects(apply(a,'checkpoint',{token:old.token}))
 db.prepare('INSERT INTO leases VALUES(?,?,?)').run('demo','uncertain',0)
 await assert.rejects(apply(b,'step'))
 await assert.rejects(apply(a,'reconcile',{confirm:'uncertain'}))
 await apply(b,'pause')
 await assert.rejects(apply(a,'reconcile',{confirm:'other'}))
 await apply(a,'reconcile',{confirm:'uncertain'})
 await apply(b,'checkpoint')
 await assert.rejects(apply(a,'bind',{draft}))
 docs.state=JSON.stringify({stage:'analysis',revision:2})
 const updated=await apply(b,'bind',{draft})
 assert.equal(updated.plan.revision,2)
 assert.equal(updated.paused,true)
})

test('rejected approval releases the lease and preserves rejection on retry',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-reject-'))
 const {execFileSync}=await import('node:child_process')
 const git=(...args)=>execFileSync('git',args,{cwd:root})
 git('init','-q')
 git('-c','user.name=test','-c','user.email=t@t','commit','--allow-empty','-qm','init')
 const c=control(root,true,root)
 t.after(()=>{c.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:4})})
 c.create('demo','demo')
 const docs={state:JSON.stringify({stage:'analysis',revision:1}),analysis:'incomplete'}
 fs.writeFileSync(path.join(root,'.sdlc','demo','01-analysis.md'),docs.analysis)
 const request={action:'approve',operationId:randomUUID(),token:c.view('demo',docs).token}
 await assert.rejects(c.apply('demo',request,()=>docs),/KEEP-n/)
 assert.ok(!c.view('demo',docs).lease)
 await assert.rejects(c.apply('demo',request,()=>docs),/승인 거절/)
})
