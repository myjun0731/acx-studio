// Synthetic local lifecycle only. Refuse to touch an operator profile.
import {DatabaseSync} from 'node:sqlite'
import {watcher,advise} from '../src/watch7.mjs'
import {readSnapshot} from '../src/observer.ts'
import {archive8} from '../src/idle8.ts'
import {studio} from '../src/server.ts'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const long=process.argv[2]==='--24h'
if(!long&&process.argv[2]!=='--short')throw Error('--short or --24h')
for(const key of ['ACX_CUSTOMER_ROOTS','ACX_ASSISTANT','ACX_LOCAL_PROJECTS','ACX_BACKGROUND_REVIEW'])delete process.env[key]
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'acx8-drill-')))
const dir=path.join(root,'.sdlc','demo')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(root,'watch.sqlite'),start=performance.now()
const event=path.join(root,'observations.jsonl')
const period=long?30000:250
let n=0,previous=start,maximum=0
console.log('Evidence',event)
for(let phase=0;phase<2;phase++){
 const db=new DatabaseSync(file),owner='sim'+phase,w=watcher(db)
 const {server,ticket}=studio(root)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 try{
  const url='http://127.0.0.1:'+server.address().port
  const session=await fetch(url+'/session',{method:'POST',headers:{'X-Token':ticket}})
  const cookie=session.headers.get('set-cookie').split(';')[0]
  do{
   const tick=performance.now(),now=Date.now()
   maximum=Math.max(maximum,tick-previous);previous=tick
   assert.ok(maximum<(long?65000:10000))
   assert.ok(w.claim(owner,now))
   assert.equal(w.claim('competitor',now),false)
   const revision=++n
   fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({revision,stage:'test',history:[{type:'step',step:'test',status:'error',at:new Date(now-3600000).toISOString()}]}))
   const runs=readSnapshot(root).runs
   assert.equal((await (await fetch(url+'/v1/runs',{headers:{cookie}})).json()).runs[0].revision,revision)
   const items=advise(runs,3,[],now)
   assert.ok(w.publish(owner,now,items))
   assert.equal(w.publish(owner,now,items),false)
   archive8(db,owner,runs,Date.now())
   fs.appendFileSync(event,JSON.stringify({phase,n,now,maximum})+'\n')
   await wait(period)
  }while(performance.now()-start<(phase+1)*(long?43200000:1500))
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM idle8').get().n)
  w.release(owner)
 }finally{server.closeAllConnections();server.close();db.close()}
}
console.log('PASS',long?'24h only':'short only',{n,maximum,restarts:1})
