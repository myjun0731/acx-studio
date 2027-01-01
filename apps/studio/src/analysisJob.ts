import {createHash} from 'node:crypto'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {policy} from './agentPolicy.ts'
import {api} from './runner.ts'
import {orchestrate} from './orchestrate.ts'
import {mask} from './devtools.ts'
import {DatabaseSync} from 'node:sqlite'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function checked(root:string,slug:string,raw:unknown){
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(slug))throw Error('작업을 선택하세요')
 const plan=policy(raw)
 const st=api.state.load(root,slug)
 const p=st.config?.policy
 if(!api.state.verify(root,slug).ok||!p||p.localOnly||!(p.perCallUSD>0&&p.perCallUSD<=plan.limit)||!(p.totalUSD>0)||
   st.config.crossReview?.allowExternal!==true||process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY)
   throw Error('작업 정책, 구독 또는 반출 설정 확인 필요')
 const id=hash([root,slug,st,plan])
 return {id,plan,perCall:p.perCallUSD}
}
if(!isMainThread&&workerData?.analysisJob){
 const {root,slug,raw,id,flag}=workerData
 const {plan}=checked(root,slug,raw)
 const controller=new AbortController()
 // The v4 external ledger admits only one outstanding reservation per run.
 const result=await orchestrate(plan.tasks,async(task,inputs)=>{
  if(Atomics.load(flag,0)||id!==checked(root,slug,raw).id){controller.abort();throw Error('stopped')}
  const prompt=JSON.stringify({role:task.role,request:task.prompt,referenceData:inputs instanceof Map?Object.fromEntries(inputs):inputs})
  if(prompt.length>24000)throw Error('Context limit')
  const response=api.state.analyze(root,slug,task.host,prompt,id,plan)
  if(!response.ok||typeof response.content?.answer!=='string'){controller.abort();throw Error('unconfirmed')}
  return mask(response.content.answer.slice(0,8000))
 },{concurrency:1,signal:controller.signal})
 parentPort!.postMessage({status:result.status,answers:Object.values(result.tasks).map(t=>({id:t.id,status:t.status,output:t.output}))})
}

export function supervise(root:string,slug:string,raw:unknown,approval:string,signal:AbortSignal){
 const {id}=checked(root,slug,raw)
 if(id!==approval||signal.aborted)throw Error('승인 범위가 변경됐습니다.')
 const folder=path.join(os.homedir(),'.config','act','studio',hash(root))
 fs.mkdirSync(folder,{recursive:true,mode:0o700})
 const file=path.join(folder,'analysis.sqlite')
 const stat=fs.lstatSync(file,{throwIfNoEntry:false})
 if(stat&&(!stat.isFile()||stat.nlink!==1))throw Error('invalid job store')
 const db=new DatabaseSync(file)
 try{
  db.exec('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,slug TEXT,status TEXT,at TEXT)')
  db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(id,slug,'pending',new Date().toISOString())
 }finally{db.close()}
 const flag=new Int32Array(new SharedArrayBuffer(4))
 signal.addEventListener('abort',()=>Atomics.store(flag,0,1),{once:true})
 return new Promise<any>((resolve,reject)=>{
  const w=new Worker(new URL(import.meta.url),{workerData:{analysisJob:true,id,root,slug,raw,flag},execArgv:[]})
  let result:any
  w.on('message',r=>{result=r})
  w.on('error',()=>{result=null})
  w.once('exit',code=>{
   try{
    const end=new DatabaseSync(file)
    const ok=code===0&&result?.status==='succeeded'
    try{end.prepare('UPDATE jobs SET status=? WHERE id=?').run(ok?'done':'unknown',id)}finally{end.close()}
    if(!ok)reject(Error('결과 미확정 · 호출 원장을 대조하세요.'))
    else resolve(result)
   }catch(e){reject(e)}
  })
 })
}

export function jobHistory(root:string,slug:string){
 try{return readJobs(root,slug)}catch{return []}
}
function readJobs(root:string,slug:string){
 const file=path.join(os.homedir(),'.config','act','studio',hash(root),'analysis.sqlite')
 const stat=fs.lstatSync(file,{throwIfNoEntry:false})
 if(!stat||!stat.isFile()||stat.nlink!==1)return []
 const db=new DatabaseSync(file,{readOnly:true})
 try{return db.prepare('SELECT id,at,status FROM jobs WHERE slug=? ORDER BY at DESC LIMIT 100').all(slug)}
 finally{db.close()}
}
