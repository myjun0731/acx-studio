// Explicit opt-in. Synthetic local workspace and observer only. No real home or services.
import {DatabaseSync} from 'node:sqlite'
import {watcher,advise} from '../src/watch7.mjs'
import {readSnapshot} from '../src/observer.ts'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const full=process.argv[2]==='--24h'
if(!full&&process.argv[2]!=='--short')throw Error('--short or --24h')
const duration=full?86400000:3000,interval=full?30000:250
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'acx-soak-')))
console.log('Evidence',root)
const dir=path.join(root,'.sdlc','demo')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(root,'test.sqlite')
const db=new DatabaseSync(file),other=new DatabaseSync(file)
const owner=watcher(db),competitor=watcher(other)
let n=0,published=0,maxGap=0,prior=performance.now()
const started=Date.now(),start=performance.now()
function log(status){
 fs.appendFileSync(path.join(root,'evidence.jsonl'),JSON.stringify({status,started,now:Date.now(),elapsed:Math.floor(performance.now()-start),n,published,maxGap,version:process.version,rss:process.memoryUsage().rss})+'\n')
}
try{
 for(;;){
  const now=Date.now(),time=performance.now()
  maxGap=Math.max(maxGap,time-prior);prior=time
  assert.ok(maxGap<(full?65000:10000))
  assert.ok(Math.abs(now-started-(time-start))<5000)
  const revision=1+Math.floor(n/4)
  fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({revision,stage:'analysis',history:[],request:'synthetic'}))
  const runs=readSnapshot(root).runs
  assert.equal(runs[0].revision,revision)
  assert.ok(owner.claim('first',now))
  assert.ok(!competitor.claim('second',now))
  const sent=owner.publish('first',Date.now(),advise(runs,3,[],now))
  assert.equal(sent,n%4===0)
  if(sent)published++
  n++;log('running')
  if(time-start>=duration&&now-started>=duration)break
  await sleep(interval)
 }
 owner.stop()
 assert.ok(!competitor.claim('second',Date.now()))
 log(full?'24h-observer-pass':'short-only')
 console.log('PASS',full?'24h':'short only',n,published,maxGap)
}catch(e){log('failed');throw e}finally{db.close();other.close()}
