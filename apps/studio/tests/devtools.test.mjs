import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {devTools,parseDiagnostics,parseStatus,testPlan,diagnosticsPlan,mask,childEnv} from '../src/devtools.ts'
import {studio} from '../src/server.ts'
import {launch} from '../launch.mjs'

function repo(t,cleanup=true){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'studio-devtools-')))
 if(cleanup)t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:200}))
 const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:root}).toString()
 const write=(name,text)=>{fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),text)}
 git('init','-q')
 write('a.ts','export const v = 1\n')
 write('secret.txt','hidden-before\n')
 write('package.json',JSON.stringify({scripts:{test:'node t.js'}}))
 write('t.js',"console.log('canary:'+(process.env.ACX_DEVTOOLS_CANARY??'absent'));console.log('token=abcdef123456');console.log('ok-test')\n")
 git('add','.')
 git('-c','user.name=t','-c','user.email=t@t','commit','-qm','init')
 write('a.ts','export const v = 2\n')
 write('secret.txt','hidden-after\n')
 return {root,git,write}
}

test('status and diff are read only, hide private paths and never touch the index',async t=>{
 const {root,git}=repo(t)
 const index=fs.statSync(path.join(root,'.git','index')).mtimeMs
 const tools=devTools(root)
 const status=await tools.run('status')
 assert.equal(status.ok,true,status.output)
 assert.deepEqual(status.entries.map(e=>e.path),['a.ts'])
 assert.equal(status.hidden,1)
 assert.doesNotMatch(status.output,/secret/)
 const diff=await tools.run('diff')
 assert.equal(diff.ok,true,diff.output)
 assert.deepEqual(diff.files,['a.ts'])
 assert.match(diff.output,/^\+export const v = 2$/m)
 assert.doesNotMatch(diff.output,/hidden-after/)
 assert.equal(fs.statSync(path.join(root,'.git','index')).mtimeMs,index)
 assert.equal(git('diff','--cached','--name-only'),'')
 await assert.rejects(tools.run('rm -rf /'),{code:'action'})
})

test('repositories with filter drivers are refused before git runs them',async t=>{
 const {root,git}=repo(t)
 const marker=path.join(root,'ran.txt')
 git('config','filter.x.clean',`node -e "require('fs').writeFileSync('ran.txt','x')"`)
 fs.writeFileSync(path.join(root,'.gitattributes'),'*.ts filter=x\n')
 const tools=devTools(root)
 for(const action of ['status','diff']){
  const r=await tools.run(action)
  assert.equal(r.ok,false)
  assert.match(r.output,/filter/)
 }
 assert.equal(fs.existsSync(marker),false)
})

test('test runner uses a fixed command, minimal env, masking, time and output bounds',async t=>{
 const {root,write}=repo(t)
 assert.equal(testPlan(root).label,'npm test')
 process.env.ACX_DEVTOOLS_CANARY='leaked'
 t.after(()=>{delete process.env.ACX_DEVTOOLS_CANARY})
 assert.equal(childEnv().ACX_DEVTOOLS_CANARY,undefined)
 const tools=devTools(root,{test:60000})
 const r=await tools.run('test')
 assert.equal(r.ok,true,r.output)
 assert.match(r.output,/canary:absent/)
 assert.match(r.output,/ok-test/)
 assert.doesNotMatch(r.output,/abcdef123456/)

 write('hang.js','setInterval(()=>{},1000)\n')
 write('package.json',JSON.stringify({scripts:{test:'node hang.js'}}))
 const slow=devTools(root,{test:1500})
 const started=Date.now()
 const pending=slow.run('test')
 await assert.rejects(slow.run('status'),{code:'busy'})
 const timed=await pending
 assert.equal(timed.timedOut,true)
 assert.equal(timed.ok,false)
 assert.ok(Date.now()-started<15000)

 write('loud.js',"process.stdout.write('x'.repeat(1<<20));setInterval(()=>{},1000)\n")
 write('package.json',JSON.stringify({scripts:{test:'node loud.js'}}))
 const bounded=await devTools(root,{output:4096,test:60000}).run('test')
 assert.equal(bounded.truncated,true)
 assert.equal(bounded.ok,false)
 assert.ok(bounded.output.length<4096+200)
})

test('diagnostics run the project TypeScript checker without emitting and hide private files',async t=>{
 const {root,write}=repo(t)
 const tools=devTools(root)
 const none=await tools.run('diagnostics')
 assert.equal(none.ok,false)
 assert.match(none.output,/tsconfig/)
 write('tsconfig.json','{}')
 assert.match(diagnosticsPlan(root).unavailable,/typescript/)
 write('node_modules/typescript/bin/tsc',[
  "if(!process.argv.includes('--noEmit'))process.exit(9)",
  "console.log('a.ts(1,14): error TS2322: Type \\'string\\' is not assignable to type \\'number\\'.')",
  "console.log('config.ts(2,1): error TS1005: hidden')",
  "console.log('error TS5083: Cannot read file x.')",
  'process.exit(2)'
 ].join('\n'))
 const r=await tools.run('diagnostics')
 assert.equal(r.ok,false)
 assert.equal(r.exitCode,2)
 assert.deepEqual(r.diagnostics.map(d=>[d.file,d.line,d.col,d.code]),[['a.ts',1,14,'TS2322'],['',0,0,'TS5083']])
 assert.equal(r.hidden,1)
 assert.doesNotMatch(r.output,/hidden/)
 const help=await tools.run('help')
 assert.equal(help.ok,true)
 assert.equal(help.test,'npm test')
 assert.equal(help.checker,'tsc --noEmit')
})

test('parsers and masking are bounded and literal',()=>{
 const s=parseStatus('## main...origin/main [ahead 1]\0 M src/a.ts\0?? .env\0?? new.ts\0 M bad\u202ename.ts\0')
 assert.equal(s.branch,'main...origin/main [ahead 1]')
 assert.deepEqual(s.entries,[{x:' ',y:'M',path:'src/a.ts'},{x:'?',y:'?',path:'new.ts'}])
 assert.equal(s.hidden,2)
 const root=path.resolve('/repo')
 const d=parseDiagnostics(path.join(root,'src','x.ts')+'(3,4): warning TS6133: unused\n'+path.resolve('/elsewhere/y.ts')+'(1,1): error TS1: e',root)
 assert.deepEqual(d.diagnostics.map(x=>x.file),['src/x.ts','(외부) y.ts'])
 assert.equal(mask('\x1b[31mred\x1b[0m\tkeep'),'red\tkeep')
 assert.match(mask('password=hunter2'),/\[masked\]/)
 const empty=fs.mkdtempSync(path.join(os.tmpdir(),'studio-empty-'))
 try{assert.equal(testPlan(empty),null)}finally{fs.rmSync(empty,{recursive:true,force:true})}
})

test('dev tools need an explicit flag on top of the editor, in the server and launcher',async t=>{
 const {root}=repo(t,false)
 let active
 t.after(async()=>{
  if(active){active.closeAllConnections();await new Promise(resolve=>active.close(resolve))}
  fs.rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:200})
 })
 assert.throws(()=>studio(root,false,true,root,undefined,false,true),/--dev-tools/)
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-launch-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 for(const flags of [['--dev-tools'],['--control','--dev-tools'],['--editor','--dev-tools']]){
  await assert.rejects(launch(['open','--project',root,...flags],{base,open:async()=>{throw Error('must not open')}}),/--dev-tools/)
 }
 const {server,ticket}=studio(root,false,true,root,undefined,true,true)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 active=server
 const url='http://127.0.0.1:'+server.address().port
 const cookie=(await fetch(url+'/session',{method:'POST',headers:{'x-token':ticket}})).headers.get('set-cookie').split(';')[0]
 const headers={cookie,origin:url,'x-studio':'control'}
 assert.deepEqual(await (await fetch(url+'/v1/capabilities',{headers})).json(),{role:'owner',enabled:true,editor:true,devTools:true})
 assert.equal((await fetch(url+'/v1/dev-tools',{headers})).status,405)
 assert.equal((await fetch(url+'/v1/dev-tools',{method:'POST',headers,body:'{"action":"shell","cmd":"whoami"}'})).status,400)
 assert.equal((await fetch(url+'/v1/dev-tools',{method:'POST',headers,body:JSON.stringify({action:'help',pad:'x'.repeat(400)})})).status,413)
 const help=await (await fetch(url+'/v1/dev-tools',{method:'POST',headers,body:'{"action":"help"}'})).json()
 assert.equal(help.action,'help')
 assert.equal(help.ok,true)
})
