import {grant8} from './continue8.ts'
import {readSnapshot} from './observer.ts'
import {validate8,claim8} from './bridge8.ts'
import {needsAnswer} from './delivery.ts'
import {createHash} from 'node:crypto'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {eligible} from './profile.ts'
import {reconcile,policy,preflight,nextStep,verdict} from './agentPolicy.ts'
import {api} from './runner.ts'
import {orchestrate} from './orchestrate.ts'
import {mask} from './devtools.ts'
import {DatabaseSync} from 'node:sqlite'
import {jobFile} from './jobStore.ts'
import {receipts} from './receipts8.ts'
import fs from 'node:fs'

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function checked(root:string,slug:string,raw:unknown){
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(slug))throw Error('작업을 선택하세요')
 const plan=policy(raw)
 if(plan.tasks.some(t=>t.needsInput))throw Error('미확정 분기를 분리하고 실행할 계획을 다시 검토하세요.')
 const st=api.state.load(root,slug)
 const p=st.config?.policy
 if(!api.state.verify(root,slug).ok||!p||p.localOnly||!(p.perCallUSD>0&&p.perCallUSD<=plan.limit)||!(p.totalUSD>0)||
   st.config.crossReview?.allowExternal!==true||process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY)
   throw Error('작업 정책, 구독 또는 반출 설정 확인 필요')
 const scope=(raw as any)?.schema==='studio.handoff/8'?validate8(raw,slug,readSnapshot(root).runs.find((r:{slug:string})=>r.slug===slug)):null
 const id=hash(scope?[root,slug,st,plan,scope]:[root,slug,st,plan])
 return {id,plan,...(scope?{scope}:{}),perCall:p.perCallUSD,lengths:preflight(plan.tasks),effectiveConcurrency:plan.paired?2:1}
}
if(!isMainThread&&workerData?.analysisJob){
 const {root,slug,raw,id,flag}=workerData
 const {plan}=checked(root,slug,raw)
 const journal=new DatabaseSync(jobFile(root,true))
 try{
 const log=receipts(journal)
 const save=process.env.ACX_SAVE_PROTECTED==='1'
 if(save&&process.platform!=='win32')throw Error('Protected storage unavailable')
 const controller=new AbortController()
 // Dispatch the pair as one authorized batch, then deliver both outputs in DAG order.
 const batch=new Map<string,string>()
 function verified(response:any){
  if(!response.ok||typeof response.content?.answer!=='string'){controller.abort();throw Error('unconfirmed')}
  const answer=mask(response.content.answer)
  if(answer.length>8000){controller.abort();throw Error('Answer exceeds reviewed scope')}
  return answer
 }
 let waiting=false
 let remaining=plan.cap
 const result=await orchestrate(plan.tasks,async(task,inputs)=>{
  if(batch.has(task.id))return batch.get(task.id)!
  if(workerData.resuming){
   const saved=log.read(id,task.id)
   if(saved!==undefined){
    if(remaining--<=0)throw Error('Call limit')
    if(plan.delivery&&task.id==='repair'&&needsAnswer(saved))waiting=true
    return saved
   }
  }
  const dep=(key:string)=>inputs instanceof Map?inputs.get(key):inputs[key]
  if(plan.delivery&&task.id==='summary'){
   const decision=reconcile(dep('design'),dep('risks'))
   if(decision==='ASK')return JSON.stringify({decision:'ASK',reason:'독립 검토에 필요한 결정 또는 응답 형식을 확인하세요.'})
  }
  if(plan.adaptive&&task.id==='repair'){
   const step=(plan.format===2?verdict:nextStep)(inputs instanceof Map?inputs.get('summary'):inputs.summary)
   waiting=step==='ASK'
   if(step!=='REVISE')return waiting?'판단 필요 · 추가 전송 중지':'보완 불필요 · 추가 전송 없음'
  }
  if(Atomics.load(flag,0)||id!==checked(root,slug,raw).id){controller.abort();throw Error('stopped')}
  const prompt=JSON.stringify({role:task.role,request:task.prompt,referenceData:inputs instanceof Map?Object.fromEntries(inputs):inputs})
  const allowed=await new Promise<boolean>(resolve=>{
   const port=parentPort!
   const receive=(reply:{id:string;ok:boolean})=>{
    if(reply?.id!==task.id)return
    port.off('message',receive)
    resolve(reply.ok===true)
   }
   port.on('message',receive)
   parentPort!.postMessage({authorize:task.id,relay:task.dependsOn.length?{task:task.id,host:task.host,prompt}:null})
  })
  if(!allowed||Atomics.load(flag,0)||id!==checked(root,slug,raw).id){controller.abort();throw Error('Authorization expired')}

  if(workerData.publicOnly&&!eligible('공개',[{host:task.host,role:task.role,prompt}],process.env.ACX_ANALYSIS_HOSTS??'codex,claude')){
   controller.abort();throw Error('Data classification required')
  }
  if(prompt.length>24000){controller.abort();throw Error('Context limit')}
  if(plan.paired&&plan.tasks.slice(0,2).some(t=>t.id===task.id)){
   try{
    remaining-=2
    if(remaining<0)throw Error('Call limit')
    for(const t of plan.tasks.slice(0,2))log.reserve(id,t.id)
    const pair=await api.state.analyze(root,slug,'pair','',id,plan)
    for(const i of [0,1])batch.set(plan.tasks[i].id,verified(pair[i]))
    for(const [key,value] of batch)log.receive(id,key,value,save)
    return batch.get(task.id)!
   }catch(e){controller.abort();throw e}
  }
  if(remaining--<=0){controller.abort();throw Error('Call limit')}
  log.reserve(id,task.id)
  const answer=verified(api.state.analyze(root,slug,task.host,prompt,id,plan))
  if(plan.delivery&&task.id==='summary'&&reconcile(dep('design'),dep('risks'))==='REVISE'&&verdict(answer)==='ACCEPT'){
   log.receive(id,task.id,answer,false)
   return JSON.stringify({decision:'ASK',reason:'교정 요청과 승인 의견 충돌 · 근거 검토 필요'})
  }
  log.receive(id,task.id,answer,save)
  if(plan.delivery&&task.id==='repair'&&needsAnswer(answer))waiting=true
  return answer
 },{concurrency:1,signal:controller.signal})
 parentPort!.postMessage({waiting,status:waiting?'waiting':result.status,answers:Object.values(result.tasks).map(t=>({id:t.id,status:t.status,output:t.output}))})
 }finally{journal.close()}
}

export function supervise(root:string,slug:string,raw:unknown,approval:string,signal:AbortSignal,authorize?:()=>boolean,review?:(p:import('./relay7.ts').Preview)=>Promise<boolean>){
 const publicOnly=authorize!==undefined
 authorize??=()=>true
 if(process.env.ACX_SAVE_PROTECTED==='1'&&process.platform!=='win32')throw Error('Protected storage unavailable')
 const {id,plan,scope}=checked(root,slug,raw)
 if(id!==approval||signal.aborted)throw Error('승인 범위가 변경됐습니다.')
 if(!authorize())throw Error('권한 만료')
 const file=jobFile(root,true)
 const stat=fs.lstatSync(file,{throwIfNoEntry:false})
 if(stat&&(!stat.isFile()||stat.nlink!==1))throw Error('invalid job store')
 let resuming=false
 const db=new DatabaseSync(file)
 try{
  db.exec('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,slug TEXT,status TEXT,at TEXT)')
  if(scope)claim8(db,scope.id,id)
  const inserted=db.prepare('INSERT INTO jobs VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING').run(id,slug,'pending',new Date().toISOString())
  if(!inserted.changes){
   const row=db.prepare('SELECT status FROM jobs WHERE id=? AND slug=?').get(id,slug)
   if(!row)throw Error('작업 충돌')
   const log=receipts(db),steps=log.summary(id)
   if(row.status==='done'&&process.env.ACX_SAVE_PROTECTED==='1'){
    const answers=plan.tasks.filter(t=>steps.some(s=>s.step===t.id)).map(t=>({id:t.id,status:'succeeded',output:log.read(id,t.id)}))
    if(answers.length&&answers.every(a=>a.output))return Promise.resolve({status:'succeeded',replayed:true,answers})
   }
   resuming=process.env.ACX_RESUME_PROTECTED==='1'&&process.env.ACX_SAVE_PROTECTED==='1'&&
    !plan.paired&&!!review&&(publicOnly||!!(raw as any).schema)&&log.resume(id,plan.tasks.map(t=>t.id))
   if(!resuming)return Promise.resolve({steps,status:'기존 기록 · '+row.status+' · 재전송 없음 · 원장 확인 필요',replayed:true})
  }
 }finally{db.close()}
 const flag=new Int32Array(new SharedArrayBuffer(4))
 signal.addEventListener('abort',()=>Atomics.store(flag,0,1),{once:true})
 return new Promise<any>((resolve,reject)=>{
  const w=new Worker(new URL(import.meta.url),{workerData:{analysisJob:true,resuming,publicOnly,id,root,slug,raw,flag},execArgv:[]})
  let result:any
  w.on('message',async r=>{
   if(typeof r?.authorize==='string'){
    let ok=false
    try{
     ok=!signal.aborted&&authorize()
     if(ok&&r.relay){
      ok=!!review&&await review(r.relay)&&!signal.aborted&&authorize()
     }
    }catch{ok=false}
    w.postMessage({id:r.authorize,ok})
   }else result=r
  })
  w.on('error',()=>{result=null})
  w.once('exit',code=>{
   try{
    if(jobFile(root,true)!==file)throw Error('Storage changed')
    const end=new DatabaseSync(file)
    const ok=code===0&&['succeeded','waiting'].includes(result?.status)
    try{
     const journal=receipts(end)
     journal.closeUnknown(id)
     const rows=journal.summary(id)
     const partial=process.env.ACX_SAVE_PROTECTED==='1'&&rows.length>0&&rows.every(r=>r.state==='received')
     const status=ok?(result.waiting?'waiting':'done'):partial?'interrupted8':'unknown'
     end.prepare('UPDATE jobs SET status=? WHERE id=?').run(status,id)
     if(scope&&status==='done')result.continuation=grant8(end,id,scope,result.answers)
    }finally{end.close()}
    if(!ok)reject(Error('결과 미확정 · 호출 원장을 대조하세요.'))
    else resolve(result)
   }catch{reject(Error('저장 경로 확인 실패 · 미확정 원장을 확인하세요.'))}
  })
 })
}

export function jobHistory(root:string,slug:string){
 try{return readJobs(root,slug)}catch{return []}
}
function readJobs(root:string,slug:string){
 const file=jobFile(root,false)
 const stat=fs.lstatSync(file,{throwIfNoEntry:false})
 if(!stat||!stat.isFile()||stat.nlink!==1)return []
 const db=new DatabaseSync(file,{readOnly:true})
 try{return db.prepare('SELECT id,at,status FROM jobs WHERE slug=? ORDER BY at DESC LIMIT 100').all(slug)}
 finally{db.close()}
}
