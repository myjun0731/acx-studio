import test from 'node:test'
import assert from 'node:assert/strict'
import {studio} from '../src/server.ts'
import {once} from 'node:events'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {execFileSync} from 'node:child_process'

test('editor opt-in owner, tracked text, base, concurrent edits and mode',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'studio-editor-')))
 const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd:root})
 git('init','-q')
 const write=(name,text)=>fs.writeFileSync(path.join(root,name),text)
 for(const name of ['a.ts','config.js','secret.py','.hidden.md','test.json','dup.ts'])write(name,'before')
 git('add','.')
 git('-c','user.name=t','-c','user.email=t@t','commit','-qm','init')
 fs.linkSync(path.join(root,'dup.ts'),path.join(root,'dup2.ts'))
 write('other.ts','untracked')
 write('a.ts','after')
 const file=path.join(root,'a.ts')
 const mode=fs.statSync(file).mode
 assert.throws(()=>studio(root,false,false,root,undefined,true))
 const {server,ticket}=studio(root,false,true,root,undefined,true)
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
 assert.deepEqual(await (await call('GET')).json(),{files:['a.ts']})
 const guest=await login((await (await call('POST',{role:'operator',name:'user'},owner,'team')).json()).ticket)
 assert.equal((await call('GET',undefined,guest)).status,403)
 const doc=await (await call('POST',{path:'a.ts'})).json()
 assert.equal(doc.text,'after')
 assert.equal(doc.base,'before')
 for(const name of ['config.js','../a.ts','other.ts','dup.ts'])assert.equal((await call('POST',{path:name})).status,409)
 const update={...doc,text:'수정'}
 assert.equal((await call('PUT',update,guest)).status,403)
 const saved=await (await call('PUT',update)).json()
 assert.equal(saved.text,'수정')
 assert.equal(fs.statSync(file).mode,mode)
 assert.equal((await call('PUT',update)).status,409)
 write('a.ts','concurrent')
 assert.equal((await call('PUT',{...saved,text:'new'})).status,409)
 assert.equal(fs.readFileSync(file,'utf8'),'concurrent')
 for(const text of ['one\r\ntwo\n','one\rtwo\r']){
  write('a.ts',text)
  const mixed=await (await call('POST',{path:'a.ts'})).json()
  assert.equal(mixed.text,text)
  assert.equal((await call('PUT',{...mixed,text:'replacement'})).status,409)
  assert.equal(fs.readFileSync(file,'utf8'),text)
 }
})
