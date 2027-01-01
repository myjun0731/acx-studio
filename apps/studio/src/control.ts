import {pin8} from './customer8.ts'
import {allowed8,consume8} from './continue8.ts'
import {journal} from './journal.ts'
import {identity} from './isolation.ts'
import {stageLimit} from './limits.ts'
import {preserveStore} from './upgrade.ts'
import { DatabaseSync } from 'node:sqlite'
import {createHash} from 'node:crypto'
import {handoffStatus} from './handoff.ts'
import {api,invokeRunner,RunnerFailure} from './runner.ts'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const {state,dashboard:{clean}}=api
import {executable as stages} from './stages.ts'
const roles=['analyst','architect','developer','tester','reviewer','reporter']
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function ensure(condition:unknown,message:string):asserts condition{
 if(!condition)throw new Error(message)
}
import {delegation,permits} from './delegation.ts'
export function compile(d:any){
 ensure(d&&Array.isArray(d.nodes)&&d.nodes.length<=64&&d.roles,'계획 형식 오류')
 const bounded=(n:number,min:number,max:number)=>Number.isInteger(n)&&n>=min&&n<=max
 ensure(bounded(d.autonomy,0,4)&&bounded(d.globalMaxCalls,1,200)&&bounded(d.budgetUnits,1,10000),'정책 한도 오류')
 const expected=['analysis','approval','design','approval',...stages.slice(2)]
 const ids=new Set()
 const bindings:Record<string,string>={}
 const before:Record<string,string[]>={}
 const limits:Record<string,number>={}
 let pending:string[]=[]
 for(const n of d.nodes){
  ensure(typeof n.id==='string'&&!ids.has(n.id)&&!n.requestsExternalSend,'노드 중복 또는 외부 전송 요청')
  ids.add(n.id)
  if(['diagnostic','checkpoint'].includes(n.kind)){pending.push(n.kind);continue}
  ensure(expected.shift()===n.kind,'단계 순서 또는 승인 관문 오류')
  if(n.kind==='approval'){
   ensure(n.guards===(expected.length===6?'analysis':'design')&&!pending.length,'승인 위치 오류')
   continue
  }
  const role=roles[stages.indexOf(n.kind)]
  ensure(['claude','codex'].includes(d.roles[role])&&bounded(n.retries,0,3)&&bounded(n.maxCalls,1,20),'역할 또는 재시도 한도 오류')
  bindings[n.kind]=d.roles[role]
  before[n.kind]=pending
  pending=[]
  limits[n.kind]=stageLimit(d.delegation&&n.kind==='implement'?Math.min(n.retries,2):n.retries,n.maxCalls)
 }
 ensure(!expected.length&&!pending.length,'미완성 계획')
 const window=delegation(d.delegation)
 return {delegation:window,limitVersion:2,hash:hash(d),level:d.autonomy,roles:bindings,before,limits,remaining:d.globalMaxCalls,units:d.budgetUnits,used:{} as Record<string,number>,deadline:window?.until??Date.now()+86400000}
}
type Plan=ReturnType<typeof compile>&{revision:number,isolation?:ReturnType<typeof identity>|null}
// Older controllers must see L0 if they cannot enforce the window.
function encodePlan(p:Plan){
 return JSON.stringify(p.delegation?{...p,windowLevel:p.level,level:0}:p)
}
function decodePlan(raw:string):Plan{
 const p=JSON.parse(raw)
 if(p.windowLevel!==undefined){
  ensure(p.level===0&&Number.isInteger(p.windowLevel)&&p.windowLevel>=0&&p.windowLevel<=4&&
   delegation(p.delegation)?.until===p.deadline&&!!p.delegation,'위임 저장 형식 오류')
  p.level=p.windowLevel
  delete p.windowLevel
 }
 return p
}
export function failureKey(executing:string,cause:unknown){
 return hash([executing,cause instanceof Error?cause.name:'error',cause instanceof RunnerFailure?'runner':'other'])
}
export function pauseRepeated(db:DatabaseSync,slug:string,fingerprint:string){
 const last=db.prepare("SELECT action,detail FROM events WHERE slug=? AND (action='failure' OR (action IN ('resume','run') AND status='finished')) ORDER BY seq DESC LIMIT 3").all(slug)
 if(last.length!==3||!last.every(r=>r.action==='failure'&&r.detail===fingerprint))return false
 db.prepare('UPDATE runs SET paused=1 WHERE slug=?').run(slug)
 return true
}
export function control(root:string,enabled:boolean,storage?:string,auditOnly=false){
 const persistent=enabled||auditOnly
 const base=storage||path.join(os.homedir(),'.config','act','studio',hash(root))
 if(persistent)fs.mkdirSync(base,{recursive:true,mode:0o700})
 pin8(root,base,persistent)
 const db=new DatabaseSync(persistent?path.join(base,'studio.sqlite'):':memory:')
 try{
 db.exec('PRAGMA busy_timeout=3000')
 if(persistent)preserveStore(base,db)
 db.exec(`
 CREATE TABLE IF NOT EXISTS runs(slug TEXT PRIMARY KEY,plan TEXT,paused INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,slug TEXT,at TEXT,action TEXT,status TEXT,detail TEXT);
 CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,slug TEXT,digest TEXT,status TEXT);
 CREATE TABLE IF NOT EXISTS leases(slug TEXT PRIMARY KEY,id TEXT,pid INTEGER);
 CREATE TABLE IF NOT EXISTS versions(id TEXT,slug TEXT,at TEXT,body TEXT,PRIMARY KEY(slug,id));
 DELETE FROM events WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days');
 DELETE FROM versions WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days');`)
 }catch(error){db.close();throw error}
 const log=persistent&&process.env.ACX_ASSISTANT==='1'?journal(db,base):undefined
 const timer=log?setInterval(()=>{try{log.reflect()}catch{console.warn('Review refresh deferred')}},3600000).unref():undefined
 const active=new Set<string>()
 const event=(slug:string,action:string,status:string,detail:string)=>db.prepare('INSERT INTO events(slug,at,action,status,detail) VALUES(?,?,?,?,?)').run(slug,new Date().toISOString(),action,status,clean(detail,350))
 const config=(slug:string)=>db.prepare('SELECT * FROM runs WHERE slug=?').get(slug)
 function versions(slug:string){return db.prepare('SELECT id,at,body FROM versions WHERE slug=? ORDER BY rowid DESC LIMIT 12').all(slug).map(r=>({id:r.id,at:r.at,...JSON.parse(String(r.body))}))}
 function view(slug:string,docs:Record<string,string>){
  const s=JSON.parse(docs.state||'{}')
  const row=config(slug), plan:Plan|null=row?.plan?decodePlan(String(row.plan)):null
  const documents:Record<string,string>={}
  if(s.stage==='analysis'&&docs.analysis)documents['01-analysis.md']=docs.analysis
  if(s.stage==='design'&&docs.design&&docs.tasks){
   documents['02-design.md']=docs.design;documents['02-tasks.json']=docs.tasks
  }
  let reviewToken=''
  if(enabled&&Object.keys(documents).length){
   try{reviewToken=state.preview(root,slug,{stage:s.stage}).reviewToken}catch{}
  }
  const events=db.prepare('SELECT seq,at,action,status,detail FROM events WHERE slug=? ORDER BY seq DESC LIMIT 250').all(slug)
  const lease=db.prepare('SELECT id,pid FROM leases WHERE slug=?').get(slug)
  const handoff=handoffStatus(root,slug,s.stage)
  const policy=s.config?.policy
  const cap=(n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>0?n:null
  const budget={total:cap(policy?.totalUSD),perCall:cap(policy?.perCallUSD),localOnly:policy?.localOnly===true}
  return {enabled,handoff,budget,stage:s.stage,revision:s.revision,token:hash([slug,docs,plan,row?.paused,events[0]?.seq,reviewToken,lease,handoff]),documents,events,plan,paused:!!row?.paused,host:plan?.roles[s.stage]||'session',reviewToken,lease}
 }
 function checkpoint(slug:string,docs:Record<string,string>){
  const {analysis='',design='',tasks='',trace=''}=docs
  const body=JSON.stringify({analysis,design,tasks,trace})
  ensure(Buffer.byteLength(body)<4194304,'기록 크기 한도 초과')
  db.prepare('INSERT OR IGNORE INTO versions VALUES(?,?,?,?)').run(hash(body),slug,new Date().toISOString(),body)
 }
 const invoke=(args:string[])=>invokeRunner(root,args)
 async function apply(slug:string,input:any,read:()=>Record<string,string>,reviewedHead?:string|null){
  ensure(enabled,'제어 비활성')
  const {action,operationId:id,token}=input
  ensure(typeof id==='string'&&/^[a-zA-Z0-9-]{8,80}$/.test(id),'요청 ID 오류')
  const digest=hash(input)
  const receipt=db.prepare('SELECT * FROM receipts WHERE id=?').get(id)
  if(receipt){
   if(receipt.slug===slug&&receipt.digest===digest&&receipt.status==='rejected')throw Error('승인 거절 · 문서 수정 후 새 요청 필요')
   ensure(receipt.slug===slug&&receipt.digest===digest&&receipt.status==='done','중복 요청 또는 결과 미확인')
   return view(slug,read())
  }
  const docs=read(),v=view(slug,docs)
  ensure(action==='pause'||v.token===token,'다른 세션에서 변경됨 · 새로고침 필요')
  ensure(!active.has(slug)||action==='pause','작업 진행 중')
  ensure(['pause','resume','checkpoint','approve','verify','recovery','step','continue','bind','reconcile'].includes(action),'알 수 없는 요청')
  const owns=!['pause','reconcile','recovery','verify'].includes(action)
  db.exec('BEGIN IMMEDIATE')
  try{
   ensure(action==='pause'||view(slug,read()).token===token,'동시 요청 충돌')
   if(owns)db.prepare('INSERT INTO leases VALUES(?,?,?)').run(slug,id,process.pid)
   db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(id,slug,digest,'pending')
   if(action!=='pause')log?.record(id,action)
   db.prepare('INSERT OR IGNORE INTO runs(slug) VALUES(?)').run(slug)
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
  if(action!=='pause')active.add(slug)
  let uncertain=false
  let executing=''
  function trip(cause:unknown){
   const fingerprint=failureKey(executing,cause)
   event(slug,'failure','error',fingerprint)
   if(pauseRepeated(db,slug,fingerprint)){
    event(slug,'pause','ok','동일 실행 오류 3회 · 원장과 실패 원인을 확인하고 직접 재개하세요.')
   }
  }
  try{
   let detail=String(v.stage)
   if(action==='reconcile'){
    ensure(v.lease&&v.paused,'먼저 중지 후 미확정 요청을 확인하세요')
    if(v.lease.pid!==0){
     let gone=false
     try{process.kill(Number(v.lease.pid),0)}catch(e:any){gone=e.code==='ESRCH'}
     ensure(gone,'다른 실행 세션이 살아 있거나 상태 미확인')
    }
    // Reconciliation acknowledges the Studio receipt only. Runner writer and
    // execution claims remain intact and continue blocking unsafe writes.
    ensure(input.confirm===v.lease.id,'요청 확인 필요')
    db.exec('BEGIN IMMEDIATE')
    try{
     ensure(db.prepare('DELETE FROM leases WHERE slug=? AND id=? AND pid=?').run(slug,v.lease.id,v.lease.pid).changes===1,'실행 상태 변경')
     db.prepare("UPDATE receipts SET status=? WHERE id=? AND status!='done'").run('inspected',v.lease.id)
     db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
    detail='사용자가 결과 확인 · 자동 재실행 없음'
   }else if(action==='pause'||action==='resume'){
    db.prepare('UPDATE runs SET paused=? WHERE slug=?').run(action==='pause'?1:0,slug)
    detail=action==='pause'?'신규 배정 중지 · 실행 중인 단계는 경계에서 정지':'중지 해제'
   }else if(action==='bind'){
    ensure(!v.plan||v.paused,'계획 교체 전 중지 필요')
    const p:Plan={...compile(input.draft),revision:v.revision,isolation:input.draft?.autonomy===4?identity(root):null}
    if(p.delegation)ensure(p.delegation.slug===slug&&p.deadline>Date.now()&&p.deadline<=Date.now()+86400000,'작업 또는 만료 시각 확인 필요')
    if(reviewedHead)ensure(p.isolation?.head===reviewedHead,'검토한 커밋이 변경되었습니다.')
    const old=v.plan
    const refresh=old&&old.level===4&&p.level===4&&old.hash===p.hash&&old.revision===v.revision&&old.deadline>Date.now()&&hash(old.isolation||null)!==hash(p.isolation)
    if(refresh&&old){
     ensure(hash(old.delegation??null)===hash(p.delegation??null)&&(!p.delegation||p.delegation.until===old.deadline),'위임 변경 · 새 계획 필요')
     ensure(reviewedHead&&input.reviewed&&input.previewId,'L4 변경 후 새 미리보기 필요')
     Object.assign(p,{remaining:old.remaining,units:old.units,deadline:old.deadline,used:old.used,limits:old.limits,limitVersion:old.limitVersion})
    }
    ensure(!v.plan||refresh||v.plan.revision!==v.revision||v.plan.deadline<Date.now()||v.plan.remaining===0||v.plan.units<3||v.plan.used[v.stage]>=v.plan.limits[v.stage],'진행 중 계획은 버전 고정')
    db.prepare('UPDATE runs SET plan=? WHERE slug=?').run(encodePlan(p),slug)
    detail=p.hash
   }else if(action==='checkpoint')checkpoint(slug,docs)
   else if(action==='approve'){
    ensure(v.reviewToken&&!v.paused&&!JSON.stringify(v.documents).includes('[masked]'),'전체 문서 검토 필요')
    for(const [name,text] of Object.entries(v.documents)){
     const raw=fs.readFileSync(path.join(root,'.sdlc',slug,name),'utf8')
     ensure(name.endsWith('.json')?JSON.stringify(JSON.parse(raw))===JSON.stringify(JSON.parse(text)):raw.replace(/\r\n/g,'\n')===text,'표시 내용과 원본 불일치')
    }
    checkpoint(slug,docs)
    uncertain=true
    state.approve(root,slug,{stage:v.stage,reviewToken:v.reviewToken,operationId:id})
    uncertain=false
   }else if(action==='verify'||action==='recovery'){
    const r=await invoke(['state',action,slug])
    detail=JSON.stringify(r).slice(0,300)
   }else{
    const p=v.plan
    ensure(p&&p.level>0&&!v.paused,'계획과 실행 권한 확인 필요')
    ensure(p.revision===v.revision,'개정 변경 · 중지 후 계획 재연결 필요')
    if(action==='continue')ensure(p.level>=3,'L3 이상 필요')
    if(p.level===4)ensure(p.isolation&&hash(identity(root))===hash(p.isolation),'L4 작업 트리 변경 · 재검토 필요')
    const until=input.continuation!==undefined&&action==='continue'?consume8(root,input.continuation,slug):p.deadline
    for(let i=0;i<(action==='step'?1:16);i++){
     if(config(slug)?.paused){detail='중지됨';break}
     if(p.level===4)ensure(hash(identity(root))===hash(p.isolation),'격리 상태 변경')
     const current=read()
     const {stage}=JSON.parse(current.state)
     if(stage==='done'){detail='완료';break}
     const host=p.roles[stage]
     ensure(permits(p.delegation,slug,stage,host),'위임 기간, 단계 또는 호스트 범위 밖')
     ensure(host&&Date.now()<p.deadline,'작업 기한 만료')
     const cost=host==='claude'?3:2
     const step=stage==='analysis'?'analyze':stage
     const folder=path.join(root,'.sdlc',slug,'run','handoff')
     const result=path.join(folder,step+'.result.json')
     ensure(handoffStatus(root,slug,stage)!=='blocked','인계 파일 또는 경로 확인 필요')
     ensure(Date.now()<until&&allowed8(process.env.ACX_STAGE_GRANTS,stage,host,'next'),'인계 기한 또는 조회 역할 확인 필요')
     const next=await invoke(['next',slug,'--host',host])
     if(next.call==='session'&&!fs.existsSync(result)){detail='세션 작업 대기 중';break}
     if(next.call==='approve'||next.next?.call==='approve'){detail='사용자 승인 필요';break}
     const consuming=fs.existsSync(result)
     if(fs.existsSync(folder))ensure(!path.relative(folder,fs.realpathSync(folder)),'연결된 인계 경로 거절')
     if(consuming)ensure(fs.lstatSync(result).isFile()&&fs.statSync(result).nlink===1,'인계 파일 오류')
     if(!consuming&&fs.existsSync(path.join(folder,step+'.md'))&&p.used[stage]&&
        !fs.readdirSync(folder).some(name=>name.startsWith(step+'.result.json.')&&name.endsWith('.recorded'))){
       detail=host+' 세션 결과 대기 중';break
     }
     if(!consuming&&p.before[stage].includes('checkpoint')&&action==='continue'){detail='중단점 · 단일 단계 실행 필요';break}
     if(!consuming&&p.before[stage].includes('diagnostic'))await invoke(['state','verify',slug])
     if(config(slug)?.paused){detail='중지됨';break}
     ensure(state.verify(root,slug).ok,'승인된 파일 또는 정책 변경 감지')
     ensure(hash(current)===hash(read()),'실행 직전 상태 변경')
     ensure(allowed8(process.env.ACX_STAGE_GRANTS,stage,host,consuming?'resume':'run'),'역할별 실행 권한 없음')
     checkpoint(slug,current)
     if(!consuming){
      ensure(p.remaining>0&&p.units>=cost&&(p.used[stage]||0)<p.limits[stage],'예산 또는 반복 한도 소진')
      p.remaining--;p.units-=cost;p.used[stage]=(p.used[stage]||0)+1
      db.prepare('UPDATE runs SET plan=? WHERE slug=?').run(encodePlan(p),slug)
     }
     const command=consuming?'resume':'run'
     if(Date.now()>=Math.min(until,p.deadline)||!permits(p.delegation,slug,stage,host)){
      uncertain=false
      throw Error('실행 전 위임 만료')
     }
     event(slug,command,'started',stage+' · '+host)
     executing=stage+'|'+host+'|'+command
     uncertain=true
     const r=await invoke([command,slug,'--host',host])
     uncertain=false
     executing=''
     detail=[stage,host,r.waiting||r.next?.call||r.transition||'finished'].join(' · ')
     event(slug,command,'finished',detail)
     if(r.waiting||r.done||r.next?.call==='approve'||!consuming&&fs.existsSync(path.join(folder,step+'.md')))break
    }
   }
   event(slug,action,'ok',detail)
   db.prepare("UPDATE receipts SET status='done' WHERE id=?").run(id)
   if(owns)db.prepare('DELETE FROM leases WHERE slug=? AND id=?').run(slug,id)
   return view(slug,read())
  }catch(err){
   const rejected=action==='approve'&&err instanceof Error&&'approvalRejected' in err&&err.approvalRejected===true
   if(rejected) uncertain=false
   db.prepare('UPDATE receipts SET status=? WHERE id=?').run(rejected?'rejected':uncertain?'unknown':'failed',id)
   if(owns&&uncertain)db.prepare('UPDATE leases SET pid=? WHERE slug=? AND id=?').run(err instanceof RunnerFailure?err.pid:0,slug,id)
   else if(owns)db.prepare('DELETE FROM leases WHERE slug=? AND id=?').run(slug,id)
   if(executing){
    try{db.exec('BEGIN IMMEDIATE');trip(err);db.exec('COMMIT')}
    catch{if(db.isTransaction)db.exec('ROLLBACK');console.warn('Failure logging unavailable')}
   }
   event(slug,action,'error',err instanceof RunnerFailure?err.message:rejected?'승인 거절 · 문서 수정 후 새 요청 필요':'실행 중단 · 상태 확인 필요')
   throw err
  }finally{if(action!=='pause')active.delete(slug)}
 }
 function create(slug:string,request:string){
  ensure(enabled&&typeof slug==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(slug),'작업 ID 오류')
  ensure(typeof request==='string'&&request.trim()&&request.length<=4000,'요청 내용 오류')
  ensure(fs.existsSync(path.join(root,'.git')),'Git 루트에서만 작업을 생성할 수 있습니다')
  const r=state.init(root,slug,{request:request.trim(),host:'cli'})
  if(!r.resumed)event(slug,'init','ok','analysis')
  return {slug,resumed:r.resumed}
 }
 return {apply,view,versions,create,log,close:()=>{clearInterval(timer);db.close()}}
}
