import {observe} from '../src/observer.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

test('observer preserves last snapshot across failure, restarts and stops', {timeout:18000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'acx-watch-'))
 const base=path.join(root,'.sdlc'), dir=path.join(base,'demo')
 fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(path.join(dir,'state.json'),'{"stage":"design"}')
 const events=[]
 const stop=observe(root,s=>events.push(s))
 t.after(()=>{stop();fs.rmSync(root,{recursive:true,force:true})})
 async function next(){
  for(let i=0;i<160;i++){
   if(events.length)return events.shift()
   await delay(40)
  }
  assert.fail('No snapshot')
 }
 const first=await next()
 assert.equal(first.freshness,'live')
 assert.equal(first.runs[0].documents.design,null)
 fs.renameSync(base,path.join(root,'backup'))
 fs.writeFileSync(base,'invalid')
 const stale=await next()
 assert.equal(stale.freshness,'stale')
 assert.deepEqual(stale.runs,first.runs)
 fs.unlinkSync(base)
 fs.renameSync(path.join(root,'backup'),base)
 fs.writeFileSync(path.join(dir,'02-design.md'),'design')
 const recovered=await next()
 assert.notEqual(recovered.epoch,first.epoch)
 assert.equal(recovered.freshness,'live')
 assert.ok(recovered.seq>stale.seq)
 assert.ok(recovered.runs[0].documents.design)
 stop()
 await delay(2100)
 assert.equal(events.length,0)
})
