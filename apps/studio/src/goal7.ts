import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
type Unit={id:string,slug:string,revision:string,check:'stage'|'failures'|'evidence',after:string[],question?:string}
type Plan={schema:'studio.goal/1',level:0,id:string,goal:string,until:number,cap:number,replans:number,batches:Unit[][]}

export function inspect(plan:Plan,workspace:string,now=Date.now()){
 if(plan?.schema!=='studio.goal/1'||plan.level!==0||'tasks' in plan||typeof plan.id!=='string'||!/^[-a-z0-9]{1,60}$/.test(plan.id)||typeof plan.goal!=='string'||!plan.goal.trim()||
 !Number.isSafeInteger(plan.until)||plan.until<=now||plan.until-now>86400000||!Number.isInteger(plan.cap)||plan.cap<1||plan.cap>120||
 ![0,1,2].includes(plan.replans)||!Array.isArray(plan.batches)||!plan.batches.length||plan.batches.length>10)throw Error('계획 범위 오류')
 const seen=new Set<string>()
 for(const batch of plan.batches){
  if(!Array.isArray(batch)||!batch.length||batch.length>12)throw Error('묶음 한도')
  for(const u of batch){
   if(typeof u.id!=='string'||!/^[-a-z0-9]{1,60}$/.test(u.id)||seen.has(u.id)||typeof u.slug!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(u.slug)||
    typeof u.revision!=='string'||!u.revision||!['stage','failures','evidence'].includes(u.check)||
    !Array.isArray(u.after)||!u.after.every((x:string)=>seen.has(x))||u.question!==undefined&&(typeof u.question!=='string'||!u.question.trim()))throw Error('작업 범위 또는 의존성 오류')
   seen.add(u.id)
  }
 }
 return hash([workspace,plan])
}

// Local observations only. No shell, model call, or project mutation.
export function execute(db:DatabaseSync,plan:Plan,workspace:string,approval:string,read:(slug:string)=>{revision:string,stage:string,failures:number,evidence:boolean},stopped=()=>false){
 const stamp=inspect(plan,workspace)
 if(approval!==stamp)throw Error('재승인 필요')
 db.exec('CREATE TABLE IF NOT EXISTS goal7(id TEXT PRIMARY KEY, spec TEXT, state TEXT)')
 db.exec('BEGIN IMMEDIATE')
 try{
  const prior=db.prepare('SELECT spec,state FROM goal7 WHERE id=?').get(plan.id)
  const state:{used:number,changes:number,limits:number,until:number,results:Record<string,{key:string,summary:string}>}=prior?JSON.parse(String(prior.state)):{used:0,changes:0,limits:plan.replans,until:plan.until,results:{}}
  if(prior&&prior.spec!==stamp&&++state.changes>Math.min(state.limits,plan.replans))throw Error('재계획 상한')
  if(prior&&state.until!==plan.until)throw Error('기한 변경 불가')
  state.limits=Math.min(state.limits,plan.replans)
  const max=prior?Number(JSON.parse(String(prior.state)).cap):plan.cap
  if(plan.cap>max||plan.cap<state.used)throw Error('총한도 변경 불가')
  const pending=[],valid=new Set<string>(),keys=new Map<string,string>()
  for(const batch of plan.batches)for(const u of batch){
   if(stopped()||Date.now()>=state.until)throw Error('중지 또는 만료')
   if(u.question||u.after.some(id=>!valid.has(id))){pending.push({id:u.id,reason:u.question||'선행 대기'});continue}
   const key=hash([plan.goal,u,u.after.map(id=>keys.get(id))])
   keys.set(u.id,key)
   if(state.results[u.id]?.key!==key&&state.used>=plan.cap){pending.push({id:u.id,reason:'총한도 소진'});continue}
   const row=read(u.slug)
   if(row.revision!==u.revision){pending.push({id:u.id,reason:'개정 변경'});continue}
   if(state.results[u.id]?.key!==key){
    state.used++
    state.results[u.id]={key,summary:u.check==='stage'?row.stage:u.check==='failures'?'실패 '+row.failures+'건':row.evidence?'근거 있음':'근거 확인 필요'}
   }
   valid.add(u.id)
  }
  if(stopped()||Date.now()>=state.until)throw Error('중지 또는 만료')
  db.prepare('INSERT OR REPLACE INTO goal7 VALUES(?,?,?)').run(plan.id,stamp,JSON.stringify({...state,cap:plan.cap,approvedAt:Date.now()}))
  db.exec('COMMIT')
  return {used:state.used,pending,observations:[...valid].map(id=>({id,summary:state.results[id].summary}))}
 }catch(e){db.exec('ROLLBACK');throw e}
}
