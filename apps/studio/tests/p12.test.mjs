import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {studio} from '../src/server.ts'

for(const [from,to] of [['claude','codex'],['codex','claude']]){
 test('P12 HTTP handoff '+from+' to '+to+' (local synthetic result)',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'p12-'))
  const root=path.join(base,'project')
  fs.mkdirSync(root)
  const git=(...args)=>execFileSync('git',args,{cwd:root})
  git('init','-q')
  git('-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-qm','initial')
  const runner=path.resolve(import.meta.dirname,'../../../plugins/sdlc/runner/acx.cjs')
  execFileSync(process.execPath,[runner,'state','init','task','--request','local smoke','--host',from],{cwd:root})
  const dir=path.join(root,'.sdlc','task')
  const write=(file,text)=>fs.writeFileSync(path.join(dir,file),text)
  const read=file=>fs.readFileSync(path.join(dir,file),'utf8')
  let server,origin,headers
  async function stop(){
   server.closeAllConnections()
   await new Promise(resolve=>server.close(resolve))
  }
  async function start(){
   const instance=studio(root,false,true,path.join(base,'storage'))
   server=instance.server
   server.listen(0,'127.0.0.1')
   await once(server,'listening')
   origin='http://127.0.0.1:'+server.address().port
   const cookie=(await fetch(origin+'/session',{method:'POST',headers:{'x-token':instance.ticket}})).headers.get('set-cookie').split(';')[0]
   headers={cookie,origin,'x-studio':'control','content-type':'application/json'}
  }
  await start()
  t.after(async()=>{await stop();fs.rmSync(base,{recursive:true,force:true})})
  const get=async(route='control')=>(await fetch(origin+'/v1/'+route+'/task',{headers})).json()
  async function send(action,extra={},status=200){
   const body=JSON.stringify({action,token:(await get()).token,operationId:randomUUID(),...extra})
   const r=await fetch(origin+'/v1/control/task',{method:'POST',headers,body})
   const data=await r.json()
   assert.equal(r.status,status,JSON.stringify(data))
   return data
  }
  write('01-analysis.md','## 8. Preservation conditions\n- KEEP-1: preserve tests\n')
  const old=await get()
  write('01-analysis.md',read('01-analysis.md')+'\nNew scope\n')
  await send('approve',{token:old.token},409)
  const approval={operationId:randomUUID(),token:(await get()).token}
  assert.equal((await send('approve',approval)).stage,'design')
  assert.equal((await send('approve',approval)).stage,'design')
  write('02-design.md','# design\n')
  write('02-tasks.json',JSON.stringify({testCmd:'npm test',tasks:[{id:'TASK-1',title:'t',files:['a.js'],kind:'edit',executor:'workflow'}]}))
  assert.equal((await send('approve')).stage,'implement')
  assert.ok((await get('evidence')).versions.length>=3)
  const exhaust=from==='codex'
  const draft={autonomy:2,globalMaxCalls:exhaust?1:20,budgetUnits:exhaust?2:100,
   roles:{analyst:from,architect:from,developer:from,tester:to,reviewer:to,reporter:to},
   nodes:['analysis','approval','design','approval','implement','test','review','report'].map((kind,i)=>({
    id:String(i),kind,guards:i===1?'analysis':'design',retries:0,maxCalls:1
   }))}
  await send('bind',{draft:{...draft,nodes:draft.nodes.filter(n=>n.kind!=='approval')}},409)
  assert.equal((await get()).plan,null)
  if(from==='codex'){
   const {previewId}=await send('preview',{draft})
   await send('bind',{draft:{...draft,budgetUnits:999},previewId},409)
   await send('bind',{draft,reviewed:true,previewId:'stale'},409)
   assert.equal((await send('bind',{draft,previewId})).host,from)
  }else assert.equal((await send('bind',{draft})).host,from)
  await send('pause')
  await send('step',{},409)
  assert.ok(!fs.existsSync(path.join(dir,'run/handoff/implement.md')))
  await send('resume')
  const request={operationId:randomUUID(),token:(await get()).token}
  const dispatched=await send('step',request)
  assert.equal(dispatched.plan.used.implement,1)
  await stop()
  await start()
  const replay=await send('step',request)
  assert.deepEqual(replay.plan,dispatched.plan)
  assert.deepEqual(replay.events,dispatched.events)
  assert.match(read('run/handoff/implement.md'),/acx hand-off: implement/)
  write('run/handoff/implement.result.json',JSON.stringify({phase:'implementation',buildOk:true,failed:[],status:'ok',artifacts:[],signals:{},degraded:[],error:null}))
  const next=await send('step')
  assert.equal(next.stage,'test')
  assert.equal(next.host,to)
  assert.equal(JSON.parse(read('state.json')).history.find(h=>h.step==='implement').host,from)
  if(exhaust){
   assert.equal(next.plan.remaining,0)
   assert.equal(next.plan.units,0)
   await send('step',{},409)
   assert.ok(!fs.existsSync(path.join(dir,'run/handoff/test.md')))
  }else{
   await send('step')
   assert.match(read('run/handoff/test.md'),/acx hand-off: test/)
  }
 })
}
