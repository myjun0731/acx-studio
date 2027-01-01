import {archive8} from './idle8.ts'
import {rule8,prepare8,publish8} from './rules8.mjs'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {readSnapshot} from './observer.ts'
import {jobFile} from './jobStore.ts'
import {watcher,advise} from './watch7.mjs'
const [action,mode='1',...exclude]=process.argv.slice(2)
if(!['once','watch','stop','reset','status','grant','revoke'].includes(action)||action!=='grant'&&!['1','2','3','4'].includes(mode)||mode==='4'&&exclude.length>0)throw Error('once|watch [1..4] [excluded slugs...] | grant slug | revoke | stop | reset | status')
const root=fs.realpathSync(process.cwd())
const db=new DatabaseSync(jobFile(root,true)),w=watcher(db),id=randomUUID()
const rule=mode==='3'&&process.env.ACX_PREPARE_RULE?rule8(process.env.ACX_PREPARE_RULE):null
let timer, failures=0
function finish(){clearTimeout(timer);w.release(id);db.close()}
async function tick(){
 try{
  if(!w.claim(id,Date.now()))throw Error('중지됨 또는 다른 관찰자 실행 중')
  const hour=new Date().getHours()
  if(action==='watch'&&mode==='3'&&hour>=18&&hour<21&&process.env.ACX_IDLE_REVIEW==='1'&&process.env.ACX_REVIEW_HISTORY==='1'){
   const snapshot=readSnapshot(root)
   if(!snapshot.problems?.length)archive8(db,id,snapshot.runs.filter(r=>!exclude.includes(r.slug)&&!rule?.exclude.includes(r.slug)))
  }
  if(action==='once'||hour>=8&&hour<21){
   if(mode==='4'){
    if(w.run(id,readSnapshot(root).runs))console.log(w.result().result)
   }else if(rule){
    const data=await prepare8(rule,readSnapshot(root).runs.filter(r=>!exclude.includes(r.slug)),new Date())
    if(action==='once'||publish8(db,id,data,rule,new Date()))console.log(JSON.stringify(data??{scheduled:false}))
   }else{
   const data=advise(readSnapshot(root).runs,Number(mode),exclude,Date.now())
   if(w.publish(id,Date.now(),data))console.log(JSON.stringify(data))
   }
  }
  failures=0
  if(action==='watch')timer=setTimeout(tick,30000)
  else finish()
 }catch(e){
  if(action==='watch'&&(['EAGAIN','EBUSY','EMFILE','ETIMEDOUT'].includes(e.code)||e.code==='ERR_SQLITE_ERROR'&&[5,6].includes(e.errcode))&&++failures<=3){
   console.error('관찰 일시 실패 · 재시도',failures,e.code)
   timer=setTimeout(tick,failures*5000)
   return
  }
  finish();throw e
 }
}
if(['once','watch'].includes(action)){
 process.once('SIGINT',()=>{finish();process.exit()})
 process.once('SIGTERM',()=>{finish();process.exit()})
 tick()
}else{
 if(action==='grant'){
  const row=readSnapshot(root).runs.find(r=>r.slug===mode)
  if(!process.stdin.isTTY||!row?.revision||row.problems.length)throw Error('직접 승인과 유효한 작업 필요')
  const tty=(await import('node:readline/promises')).createInterface({input:process.stdin,output:process.stdout})
  try{
   const next=new Date()
   if(next.getHours()>=21)next.setDate(next.getDate()+1)
   if(next.getHours()<8||next.getHours()>=21)next.setHours(8,0,0,0)
   if(w.status().stopped)throw Error('중지 상태 · reset 필요')
   console.log(JSON.stringify({root,slug:mode,revision:row.revision,next:next.toISOString()}))
   if(+next>=Date.now()+3600000)console.warn('자동 관찰 전 위임 만료 · 1시간 내 once 4만 가능')
   if(await tty.question('1시간 내 로컬 실패 수와 근거 문서 유무 1회 점검 위임 (YES) ')!=='YES')throw Error('취소')
   w.grant(mode,row.revision,Date.now()+3600000)
  }finally{tty.close()}
 }else if(action!=='status')w[action]()
 console.log(JSON.stringify({...w.status(),delegation:w.result()}))
 db.close()
}
