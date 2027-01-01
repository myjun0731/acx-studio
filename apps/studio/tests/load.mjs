import {studio} from '../src/server.ts'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-load-'))
const dir=path.join(root,'.sdlc')
const {server,ticket}=studio(root)
try{
 for(let i=0;i<100;i++){
  const d=path.join(dir,'run-'+i)
  fs.mkdirSync(d,{recursive:true})
  fs.writeFileSync(path.join(d,'state.json'),JSON.stringify({stage:'analysis',request:'test',history:[],padding:'x'.repeat(49000)}))
 }
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const url='http://127.0.0.1:'+server.address().port
 const res=await fetch(url+'/session',{method:'POST',headers:{'X-Token':ticket}})
 const cookie=res.headers.get('set-cookie').split(';')[0]
 const times=[]
 for(let i=-5;i<100;i++){
  const start=performance.now()
  const data=await (await fetch(url+'/v1/runs',{headers:{cookie}})).json()
  assert.equal(data.runs.length,100)
  if(i>=0)times.push(performance.now()-start)
 }
 times.sort((a,b)=>a-b)
 console.log({p95:times[94],median:times[49],max:times[99]})
 assert.ok(times[94]<3000)
}finally{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true})}
