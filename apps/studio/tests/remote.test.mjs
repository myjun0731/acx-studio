import test from 'node:test'
import {studio} from '../src/server.ts'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import https from 'node:https'

test('mutual TLS, one-use project invite and certificate-bound access',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'studio-tls-'))
 const read=name=>fs.readFileSync(path.join(base,name))
 const ssl=(...args)=>execFileSync('openssl',args,{cwd:base,stdio:'pipe'})
 const root=path.join(base,'repo')
 fs.mkdirSync(root)
 const servers=[]
 t.after(async()=>{
  for(const s of servers){s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}
  fs.rmSync(base,{recursive:true,force:true,maxRetries:4})
 })
 ssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=Test CA','-keyout','ca.key','-out','ca.pem','-addext','basicConstraints=critical,CA:TRUE')
 for(const name of ['server','guest','other']){
  ssl('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.csr')
  fs.writeFileSync(path.join(base,'ext'),name==='server'?'subjectAltName=IP:127.0.0.1,DNS:studio.test':'extendedKeyUsage=clientAuth')
  ssl('x509','-req','-in',name+'.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-days','1','-out',name+'.pem','-extfile','ext')
 }
 const creds=name=>({cert:read(name+'.pem'),key:read(name+'.key'),ca:read('ca.pem')})
 const origin='https://studio.test'
 const {server,secure,ticket}=studio(root,false,false,base,undefined,false,false,{origin,...creds('server')})
 for(const s of [server,secure]){s.listen(0,'127.0.0.1');await once(s,'listening');servers.push(s)}
 const local='http://127.0.0.1:'+server.address().port
 const remote=(name,route,token,cookie)=>new Promise((resolve,reject)=>{
  const req=https.request({hostname:'127.0.0.1',port:secure.address().port,agent:false,
   ...(name?creds(name):{ca:read('ca.pem')}),path:route,method:token?'POST':'GET',
   headers:{host:'studio.test',origin,'x-token':token||'',cookie:cookie||''}},res=>{
    res.resume()
    res.on('end',()=>resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0]}))
   })
  req.on('error',reject)
  req.end()
 })
 await assert.rejects(remote(null,'/'))
 assert.equal((await remote('guest','/session',ticket)).status,401)
 const owner=(await fetch(local+'/session',{method:'POST',headers:{'x-token':ticket}})).headers.get('set-cookie').split(';')[0]
 const headers={cookie:owner,origin:local,'x-studio':'control'}
 const invite=await (await fetch(local+'/v1/team',{method:'POST',headers,body:JSON.stringify({name:'user',role:'viewer'})})).json()
 assert.equal(invite.origin,origin)
 const login=await remote('guest','/session',invite.ticket)
 assert.equal(login.status,200)
 assert.match(login.cookie,/Secure/)
 const cookie=login.cookie.split(';')[0]
 assert.equal((await remote('guest','/session',invite.ticket)).status,401)
 assert.equal((await remote('guest','/v1/runs',null,cookie)).status,200)
 assert.equal((await remote('guest','/v1/editor',null,cookie)).status,403)
 const view=await (await fetch(local+'/v1/team',{headers})).json()
 const id=view.members[0].id
 const grant=role=>fetch(local+'/v1/team',{headers,method:'PATCH',body:JSON.stringify({id,role})})
 assert.equal((await grant('owner')).status,400)
 assert.equal((await grant('reviewer')).status,200)
 const updated=await (await fetch(local+'/v1/team',{headers})).json()
 assert.equal(updated.members[0].role,'reviewer')
 assert.equal((await remote('other','/v1/runs',null,cookie)).status,401)
 assert.equal((await remote('guest','/v1/runs',null,owner)).status,401)
 assert.equal((await fetch(local+'/v1/runs',{headers:{cookie}})).status,401)
})
