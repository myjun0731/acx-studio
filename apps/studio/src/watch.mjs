import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {readSnapshot} from './observer.ts'
import {jobFile} from './jobStore.ts'
import {watcher,advise} from './watch7.mjs'
const [action,mode='1',...exclude]=process.argv.slice(2)
if(!['once','watch','stop','reset','status'].includes(action)||!['1','2','3'].includes(mode))throw Error('once|watch [1..3] [excluded slugs...] | stop | reset | status')
const root=fs.realpathSync(process.cwd())
const db=new DatabaseSync(jobFile(root,true)),w=watcher(db),id=randomUUID()
let timer
function finish(){clearTimeout(timer);w.release(id);db.close()}
function tick(){
 try{
  if(!w.claim(id,Date.now()))throw Error('중지됨 또는 다른 관찰자 실행 중')
  const hour=new Date().getHours()
  if(action==='once'||hour>=8&&hour<21){
   const data=advise(readSnapshot(root).runs,Number(mode),exclude,Date.now())
   if(w.publish(id,Date.now(),data))console.log(JSON.stringify(data))
  }
  if(action==='watch')timer=setTimeout(tick,30000)
  else finish()
 }catch(e){finish();throw e}
}
if(['once','watch'].includes(action)){
 process.once('SIGINT',()=>{finish();process.exit()})
 process.once('SIGTERM',()=>{finish();process.exit()})
 tick()
}else{
 if(action!=='status')w[action]()
 console.log(JSON.stringify(w.status()))
 db.close()
}
