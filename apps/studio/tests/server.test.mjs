import test from 'node:test'
import assert from 'node:assert/strict'
import {studio} from '../src/server.ts'
import {operate} from '../src/ops.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'

test('real local service',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-작업 '))
 const {server,ticket}=studio(root)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true})})
 const url='http://127.0.0.1:'+server.address().port
 const login=()=>fetch(url+'/session',{method:'POST',headers:{'X-Token':ticket}})
 const headers={cookie:(await login()).headers.get('set-cookie').split(';')[0]}
 const get=p=>fetch(url+'/v1/'+p,{headers})
 await t.test('one use and same origin', async()=>{
  assert.equal((await login()).status,401)
  assert.equal((await fetch(url+'/v1/runs')).status,401)
  assert.equal((await fetch(url+'/v1/runs',{headers:{...headers,origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(url+'/v1/runs',{headers,method:'POST'})).status,405)
 })
 await t.test('empty repository remains empty',async()=>{
  assert.deepEqual((await (await get('runs')).json()).runs,[])
  assert.deepEqual(fs.readdirSync(root),[])
 })
 const dir=path.join(root,'.sdlc','demo')
 fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({stage:'test',request:'demo',history:[]}))
 fs.writeFileSync(path.join(dir,'01-analysis.md'),'hello password=abcdef')
 fs.mkdirSync(path.join(root,'.sdlc','broken'))
 fs.writeFileSync(path.join(root,'.sdlc','broken','state.json'),'{')
 await t.test('broken state isolated, supported host filtering',async()=>{
  const data=await (await get('runs')).json()
  assert.equal(data.apiVersion,1)
  assert.equal(data.totals.broken,1)
  assert.equal(data.runs.find(s=>s.slug==='broken').stage,null)
  assert.equal((await get('control/demo')).status,200)
  assert.equal((await get('evidence/demo')).status,200)
  assert.equal((await (await get('capabilities')).json()).enabled,false)
  assert.equal(data.runs.find(s=>s.slug==='demo').stage,'test')
  const info=await (await get('workspace')).json()
  assert.ok(info.skills.some(s=>s.hosts.includes('codex')))
  assert.ok(info.skills.some(s=>s.hosts.includes('claude')&&!s.hosts.includes('codex')))
 })
 await t.test('artifact restrictions',async()=>{
  assert.equal((await get('runs/demo/artifacts/secret')).status,404)
  assert.equal((await get('runs/demo/artifacts/trace')).status,422)
  assert.doesNotMatch(await (await get('runs/demo/artifacts/analysis')).text(),/abcdef/)
  assert.equal((await get('runs/demo/inspect')).status,200)
  assert.throws(()=>operate(root,'compare','../bad'))
 })
 await t.test('both tabs receive snapshots',async()=>{
  for(const res of await Promise.all([get('events'),get('events')])){
   const r=res.body.getReader()
   assert.match(new TextDecoder().decode((await r.read()).value),/^event: snapshot/)
   await r.cancel()
  }
 })
 await t.test('directory junction and hard link cannot serve external documents',async()=>{
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),'studio-outside-'))
  try{
   const original=path.join(outside,'01-analysis.md')
   fs.writeFileSync(original,'not for disclosure')
   fs.symlinkSync(outside,path.join(root,'.sdlc','junction'),'junction')
   fs.linkSync(original,path.join(dir,'02-design.md'))
   assert.equal((await get('runs/junction/artifacts/analysis')).status,422)
   assert.equal((await get('runs/demo/artifacts/design')).status,422)
  }finally{fs.rmSync(outside,{recursive:true,force:true,maxRetries:4})}
 })
})
