import test from 'node:test'
import assert from 'node:assert/strict'
import {studio} from '../src/server.ts'
import {once} from 'node:events'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'

for(const enabled of [false,true]) test('developer actions require local owner, origin and explicit activation '+enabled,async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'studio-editor-')))
 const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:root})
 git('init','-q')
 fs.writeFileSync(path.join(root,'a.ts'),'export const testValue = 1')
 git('add','.')
 git('-c','user.name=t','-c','user.email=t@t','commit','-qm','init')
 fs.writeFileSync(path.join(root,'a.ts'),'export const testValue = 2')
 const {server,ticket}=studio(root,false,true,root,undefined,true,enabled)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(async()=>{
  server.closeAllConnections()
  server.close()
  await once(server,'close')
  fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
 })
 const url='http://127.0.0.1:'+server.address().port
 const login=async key=>(await fetch(url+'/session',{method:'POST',headers:{'x-token':key}})).headers.get('set-cookie').split(';')[0]
 const owner=await login(ticket)
 const call=(method,body,cookie=owner,route='editor')=>fetch(url+'/v1/'+route,{method,headers:{cookie,origin:url,'x-studio':'control'},body:JSON.stringify(body)})
 const guest=await login((await (await call('POST',{role:'operator',name:'user'},owner,'team')).json()).ticket)
 const dev=(action,cookie=owner)=>call('POST',{action},cookie,'dev-tools')
 assert.equal((await dev('status',guest)).status,403)
 const noOrigin=await fetch(url+'/v1/dev-tools',{method:'POST',headers:{cookie:owner,'x-studio':'control'},body:'{"action":"status"}'})
 assert.equal(noOrigin.status,403)
 if(!enabled){
   assert.equal((await dev('status')).status,403)
   return
 }
 assert.ok((await dev('unknown')).status>=400)
 for(const action of ['status','diff']){
   const result=await dev(action)
   assert.equal(result.status,200)
   assert.match(await result.text(),/a\.ts/)
 }
 assert.equal(git('diff','--cached','--name-only').length,0)
})
