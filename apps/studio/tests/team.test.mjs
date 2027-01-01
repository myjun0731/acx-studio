import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {studio} from '../src/server.ts'
import {localTeam} from '../src/team.ts'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'

test('team role boundaries, one-time links and revocation on real local server',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-team-'))
 execFileSync('git',['init','-q'],{cwd:root})
 execFileSync('git',['-c','user.name=t','-c','user.email=t@t','commit','--allow-empty','-qm','init'],{cwd:root})
 const {server,ticket}=studio(root,true,true,root)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(async()=>{
  server.closeAllConnections()
  server.close()
  await once(server,'close')
  fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
 })
 const url='http://127.0.0.1:'+server.address().port
 const login=(key,cookie='')=>fetch(url+'/session',{method:'POST',headers:{cookie,'x-token':key}})
 const cookie=async key=>(await login(key)).headers.get('set-cookie').split(';')[0]
 const owner=await cookie(ticket)
 const call=(key,body,route='team',method=body?'POST':'GET')=>fetch(url+'/v1/'+route,{method,headers:{cookie:key,origin:url,'x-studio':'control','x-check':'hosts'},body:JSON.stringify(body)})
 const invite=async role=>(await (await call(owner,{role,name:role})).json()).ticket
 assert.equal((await call(owner,{role:'owner',name:'second'})).status,400)
 const key=await invite('viewer')
 assert.equal((await login(key,owner)).status,409)
 const viewer=await cookie(key)
 assert.equal((await login(key)).status,401)
 const operator=await cookie(await invite('operator'))
 const reviewer=await cookie(await invite('reviewer'))
 for(const user of [viewer,operator,reviewer]){
  assert.deepEqual((await (await call(user)).json()).members,[])
  assert.equal((await call(user,{name:'bad',role:'operator'})).status,403)
  assert.equal((await call(user,{},'diagnostics')).status,403)
 }
 const create={slug:'demo',request:'demo'}
 for(const user of [viewer,reviewer])assert.equal((await call(user,create,'runs')).status,403)
 assert.equal((await call(operator,create,'runs')).status,200)
 const view=await (await call(viewer,undefined,'control/demo')).json()
 assert.equal(view.role,'viewer')
 assert.equal(view.enabled,false)
 const preview={action:'preview',token:view.token,draft:{}}
 for(const user of [viewer,reviewer])assert.equal((await call(user,preview,'control/demo')).status,403)
 for(const user of [operator,owner]){
  assert.equal((await call(user,preview,'control/demo')).status,400)
  assert.equal((await call(user,{...preview,token:'stale'},'control/demo')).status,409)
 }
 const after=await (await call(owner,undefined,'control/demo')).json()
 assert.deepEqual(after.events,view.events)
 assert.equal(after.token,view.token)
 assert.equal(after.plan,null)
 fs.writeFileSync(path.join(root,'.sdlc','demo','01-analysis.md'),'incomplete')
 const review=await (await call(reviewer,undefined,'control/demo')).json()
 const request={action:'approve',token:review.token,operationId:'review-1'}
 for(let attempt=0;attempt<2;attempt++){
  const rejected=await call(reviewer,request,'control/demo')
  assert.equal(rejected.status,409)
  assert.match((await rejected.json()).error,/승인 거절/)
 }
 for(const [user,action] of [[operator,'approve'],[operator,'reconcile'],[reviewer,'pause'],[viewer,'verify']]){
  assert.equal((await call(user,{action},'control/demo')).status,403)
 }
 const team=await (await call(owner)).json()
 assert.ok(team.events.some(e=>e.name==='operator'&&e.action==='approve'&&e.status==='denied'))
 const id=team.members.find(m=>m.name==='viewer').id
 assert.equal((await call(owner,{id},'team','DELETE')).status,200)
 assert.equal((await call(viewer)).status,401)
})

test('reviewers only verify or approve, events bounded and open streams closed on revoke',()=>{
 const team=localTeam()
 const reviewer=team.authenticate(team.login(team.invite('guest','reviewer')))
 for(const action of ['approve','verify'])assert.ok(team.allowed(reviewer,action))
 for(let n=0;n<200;n++)team.audit(reviewer,'verify','ok')
 assert.equal(team.view(reviewer).events.length,100)
 let closed=false
 reviewer.streams.add({destroy(){closed=true}})
 assert.ok(team.revoke(reviewer.id))
 assert.ok(closed)
 assert.equal(team.allowed(reviewer,'approve'),false)
})
