import {latest8} from './idle8.ts'
import {dashboard8} from './recovery8.ts'
import {lab8} from './lab8.ts'
import {audience} from './customer8.ts'
import {diff8} from './delta8.ts'
import {tenantProjects} from './portfolio.ts'
import {Worker as OperatorWorker} from 'node:worker_threads'
import {evidence as reviewEvidence} from './evidence.ts'
import {hostReport} from './hostReport.ts'
import {checked,supervise,jobHistory} from './analysisJob.ts'
import {registered,query as queryProject} from './portfolio.ts'
import {observe,readSnapshot} from './observer.ts'
import {relayGate} from './relay7.ts'
import {memoryExchange} from './vault7.ts'
import {mask as previewMask} from './devtools.ts'
import {eligible} from './profile.ts'
import http from 'node:http'
import https from 'node:https'
import {TLSSocket} from 'node:tls'
type Remote={origin:string,cert:Buffer,key:Buffer,ca:Buffer}
import fs from 'node:fs'
import path from 'node:path'
import {api as runnerApi} from './runner.ts'
import {identity} from './isolation.ts'
import {createHash,randomUUID} from 'node:crypto'
import {localTeam} from './team.ts'
import {edit,editorFiles} from './editor.ts'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {inspect,plan} from './studio.ts'
import {probe} from './diagnostics.ts'
import {demo} from './demo.ts'
import {compile,control} from './control.ts'
import {devTools} from './devtools.ts'
import {createMetrics} from './metrics.ts'

const {clean}=createRequire(import.meta.url)('../../../plugins/sdlc/runner/api.cjs').dashboard
const dist=path.resolve(import.meta.dirname,'../dist')
const artifacts:Record<string,string>={analysis:'01-analysis.md',design:'02-design.md',tasks:'02-tasks.json',trace:'trace.json',state:'state.json'}
const slugPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
function safe(root:string,parts:string[]){
 let p=root
 for(const item of parts){
  if(!slugPattern.test(item)&&item!=='.sdlc') throw Error()
  p=path.join(p,item)
  if(fs.lstatSync(p).isSymbolicLink())throw Error()
 }
 if(fs.realpathSync(p)!==p)throw Error()
 return p
}
// Bounded in-memory cache for built UI files. A stat check keeps rebuilt files fresh
// while skipping repeated reads under load; large or excess files are read directly.
const assetCache=new Map<string,{mtimeMs:number,size:number,body:Buffer}>()
function asset(file:string){
 const full=path.join(dist,file)
 const stat=fs.statSync(full)
 const hit=assetCache.get(full)
 if(hit&&hit.mtimeMs===stat.mtimeMs&&hit.size===stat.size)return hit.body
 const body=fs.readFileSync(full)
 if(body.length<=4194304&&(assetCache.has(full)||assetCache.size<64))assetCache.set(full,{mtimeMs:stat.mtimeMs,size:stat.size,body})
 return body
}
function read(file:string){
 const stat=fs.lstatSync(file)
 if(!stat.isFile()||stat.nlink!==1||stat.size>8388608)throw Error()
 const raw=fs.readFileSync(file,'utf8')
 const mask=(s:string)=>s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[masked]').split(/\r?\n/).map(line=>{
  const normal=line.replace(/\s+/g,' ').trim()
  const safe=clean(line,65536)
  return safe===normal?line:safe
 }).join('\n')
 if(file.endsWith('.json')){
  return JSON.stringify(JSON.parse(raw),(key,value)=>{
   if(/password|secret|api[_-]?key|access[_-]?token|authorization/i.test(key))return '[masked]'
   return typeof value==='string'?mask(value):value
  },2)
 }
 return mask(raw)
}
// Retain only the latest snapshot for a slow connection, never a queue.
export function snapshotSink(res:http.ServerResponse,compact=false){
 let sent:any
 let waiting=false,closed=false,latest:any
 function flush(){
  waiting=false
  if(closed||res.destroyed||res.writableEnded)return
  if(res.writableNeedDrain){
   waiting=true
   res.once('drain',flush)
   return
  }
  const value=latest
  latest=undefined
  const delta=compact?diff8(sent,value):undefined
  if(delta)res.write('event: delta\ndata: '+JSON.stringify(delta)+'\n\n')
  else res.write('event: snapshot\ndata: '+JSON.stringify(value)+'\n\n')
  if(compact)sent=value
 }
 res.once('close',()=>{closed=true;latest=undefined;res.off('drain',flush)})
 return (value:any)=>{
  if(closed)return
  latest=value
  if(!waiting)flush()
 }
}

export function studio(dir:string,diagnostics=false,enabled=false,storage?:string,initialSlug?:string,editor=false,dev=false,remote?:Remote,analysisRequested=false){
 if(editor&&!enabled)throw Error('--editor requires --control')
 if(dev&&!editor)throw Error('--dev-tools requires --editor')
 let busy=false
 const root=fs.realpathSync(dir)
 const analysisOnly=analysisRequested&&process.env.ACX_ASSISTANT==='1'&&!remote&&!enabled&&!editor&&!dev
 const analysisAccess=()=>(analysisOnly||!!tools)&&!!supervisor.log
 const supervisor=control(root,enabled,storage,analysisOnly)
 if(!fs.statSync(root).isDirectory())throw Error('Invalid workspace')
 const tools=dev?devTools(root):undefined
 const team=localTeam({onAudit:supervisor.log?.audit})
 const clients=new Set<ReturnType<typeof snapshotSink>>()
 const previews=new Map<string,{id:string,token:string,digest:string,commit:string|null,until:number,ambiguous:boolean}>()
 let job:AbortController|undefined
 const relay=relayGate()
 const lab=!remote&&process.env.ACX_ASSISTANT==='1'&&process.env.ACX_ISSUE_LAB_PIN?lab8(process.env.ACX_ISSUE_LAB_PIN):null
 const jobs=new Map<string,{id:string,expires:number}>()
 const projects=process.env.ACX_ASSISTANT==='1'?tenantProjects(root,registered(process.env.ACX_LOCAL_PROJECTS||'[]'),process.env.ACX_CUSTOMER_ROOTS):[]
 const reading=new Map<number,ReturnType<typeof queryProject>>()
 const metrics=createMetrics()
 const workspaceId=audience(root)||createHash('sha256').update(root).digest('hex')
 let data:any,stop:(()=>void)|undefined
 const proactive=enabled&&!!supervisor.log&&process.env.ACX_BACKGROUND_REVIEW==='1'
 let evidence=''
 function publish(value:any){
  if(proactive&&value.freshness==='live'){
   const next=createHash('sha256').update(JSON.stringify(value.runs.map((r:any)=>[r.slug,r.stage,r.failedSteps,r.problems?.length,r.documents?.analysis]))).digest('hex')
   if(next!==evidence){
    try{supervisor.log?.observe(value.runs);evidence=next}
    catch{console.warn('Background review unavailable')}
   }
  }
  data=value
  for(const send of clients)send(data)
 }
 if(remote){
  const parsed=new URL(remote.origin)
  if(parsed.protocol!=='https:'||parsed.origin!==remote.origin)throw Error('Expected exact HTTPS origin')
 }
 let active=0
 const handle:http.RequestListener=async(req,res)=>{
  active++
  try{await dispatch(req,res)}finally{active--}
 }
 const dispatch=async(req:http.IncomingMessage,res:http.ServerResponse)=>{
  const tracked=metrics.track(res)
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'")
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  function json(body:unknown,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body))}
  const tls=req.socket instanceof TLSSocket?req.socket:undefined
  const fingerprint=tls?.getPeerCertificate()?.fingerprint256
  if(tls&&(!tls.authorized||!fingerprint||!remote))return json({error:'Forbidden'},403)
  const origin=tls?remote!.origin:'http://127.0.0.1:'+req.socket.localPort
  const host=new URL(origin).host
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin)return json({error:'Forbidden'},403)
  const url=req.url?.split('?')[0]??''
  const member=team.authenticate(req.headers.cookie,fingerprint)
  if(req.method==='POST'&&url==='/session'){
   if(member)return json({error:'별도 브라우저 프로필에서 초대 링크를 여세요.'},409)
   const cookie=team.login(String(req.headers['x-token']??''),fingerprint)
   if(!cookie)return json({error:'사용할 수 없는 시작 링크입니다.'},401)
   res.setHeader('Set-Cookie',cookie+(tls?'; Secure':'')+'; HttpOnly; SameSite=Strict; Path=/')
   return json({ok:true,initialSlug})
  }
  try{
   if(url==='/'||/^\/assets\/[\w.-]+\.(css|js)$/.test(url)){
    const file=url==='/'?'index.html':url
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8')
    return res.end(asset(file))
   }
   if(!member)return json({error:'시작 링크를 다시 열어 주세요.'},401)
   const role=team.roleIn(member,workspaceId)
   const owner=role==='owner'
   const denied=(action:string)=>{
    team.audit(member,action,'denied')
    return json({error:'현재 역할에는 권한이 없습니다.'},403)
   }
   if(url==='/v1/assistant/lab8'){
    if(!lab||!owner||tls||remote||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('lab')
    let raw=''
    req.setEncoding('utf8')
    for await(const c of req){raw+=c;if(raw.length>4096)return json({error:'크기 초과'},413)}
    if(team.authenticate(req.headers.cookie,fingerprint)!==member||team.roleIn(member,workspaceId)!=='owner')return denied('lab')
    try{return json(lab(member.id,JSON.parse(raw)))}catch{return json({error:'재인증, 최신 개정, 만료 또는 연결 상태 확인'},409)}
   }
   if(url==='/v1/assistant/vault'){
    if(!owner||tls||remote||process.platform!=='win32'||process.env.ACX_ASSISTANT!=='1'||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('vault')
    let raw=''
    req.setEncoding('utf8')
    for await(const c of req){raw+=c;if(raw.length>100000)return json({error:'size'},413)}
    if(team.authenticate(req.headers.cookie,fingerprint)!==member||team.roleIn(member,workspaceId)!=='owner')return denied('vault')
    try{return json(memoryExchange(root,JSON.parse(raw)))}catch{return json({error:'저장 상태를 다시 확인하세요.'},409)}
   }
   if(url==='/v1/assistant/hosts'){
    if(!owner||tls||process.env.ACX_ASSISTANT!=='1'||req.headers['x-studio']!=='control'||req.method!=='GET')return denied('hosts')
    return json(hostReport())
   }
   if(url==='/v1/assistant/integrate'){
    if(!owner||tls||!enabled||!editor||!tools||!supervisor.log||process.env.ACX_TRUSTED_INTEGRATION!=='1'||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('integration')
    let raw=''
    req.setEncoding('utf8')
    for await(const chunk of req){raw+=chunk;if(raw.length>2048)return json({error:'한도'},413)}
    const {action,ids,token}=JSON.parse(raw)
    if(!['prepare','status','test','test-files','merge','cleanup'].includes(action)||!Array.isArray(ids)||!ids.every(v=>typeof v==='string')||typeof token!=='string'||team.authenticate(req.headers.cookie,fingerprint)!==member)return denied('integration')
    supervisor.log.audit(member.id,'integration-'+action,'start')
    const result=await new Promise<any>(resolve=>{
     const worker=new OperatorWorker(new URL('./operator.ts',import.meta.url),{workerData:{root,action,ids,token},execArgv:[]})
     worker.once('message',resolve);worker.once('error',()=>resolve(null));worker.once('exit',()=>resolve(null))
    })
    team.audit(member,'integration-'+action,result?'ok':'error')
    if(!result)return json({error:'잠금, 작업 트리, 테스트와 승인 지문을 확인하세요.'},409)
    if(team.authenticate(req.headers.cookie,fingerprint)!==member)return denied('integration')
    return json(result)
   }
   if(url==='/v1/assistant/analysis'){
    if(!owner||tls||!analysisAccess()||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('analysis')
    let raw=''
    req.setEncoding('utf8')
    for await(const chunk of req){raw+=chunk;if(raw.length>65536)return json({error:'요청 한도 초과'},413)}
    const {action,slug,plan,id,classification,nonce,allow}=JSON.parse(raw)
    if(team.authenticate(req.headers.cookie,fingerprint)!==member)return denied('analysis')
    const relayKey=JSON.stringify([member.id,slug,id])
    if(action==='pending')return json({preview:relay.view(relayKey)})
    if(action==='relay'){
     if(!relay.view(relayKey)||relay.view(relayKey)?.nonce!==nonce)return denied('analysis')
     supervisor.log!.audit(member.id,'analysis',allow===true?'relay-approved':'relay-denied')
     return json({accepted:relay.decide(relayKey,nonce,allow)})
    }
    if(action==='stop'){job?.abort();return json({status:'진행 중인 호출 이후 중지 요청'})}
    if(job)return json({error:'이미 실행 중입니다.'},409)
    const info=checked(root,slug,plan)
    const allowed=()=>eligible(classification,info.plan.tasks,process.env.ACX_ANALYSIS_HOSTS??'codex,claude')
    if(!allowed())return denied('classification')
    if(action==='inspect'){
     jobs.set(member.id,{id:info.id,expires:Date.now()+300000})
     return json({...info,preview:info.plan.tasks.map(t=>({id:t.id,host:t.host,role:previewMask(t.role),request:previewMask(t.prompt),references:t.dependsOn}))})
    }
    const prev=jobs.get(member.id)
    if(action!=='send'||!prev||prev.id!==id||prev.expires<Date.now()||id!==info.id)return denied('analysis')
    jobs.delete(member.id)
    supervisor.log!.audit(member.id,'analysis','approved-public')
    job=new AbortController()
    const local=job
    res.once('close',()=>local.abort())
    try{return json(await supervise(root,slug,plan,id,job.signal,()=>
     allowed()&&!local.signal.aborted&&team.authenticate(req.headers.cookie,fingerprint)===member&&team.roleIn(member,workspaceId)==='owner'&&process.env.ACX_ASSISTANT==='1',p=>relay.request(relayKey,p,local.signal)))}
    catch{return json({error:'중복 요청 또는 결과 미확정 · 원장을 확인하세요.'},409)}
    finally{job=undefined}
   }
   if(url==='/v1/assistant/recovery'){
    if(!owner||tls||req.method!=='GET'||req.headers['x-studio']!=='control'||process.env.ACX_ASSISTANT!=='1')return denied('recovery')
    try{return json(dashboard8(root))}catch{return json({error:'저장소가 없거나 사용 중입니다.'},409)}
   }
   if(url==='/v1/assistant/idle'){
    if(!owner||tls||req.method!=='GET'||req.headers['x-studio']!=='control'||process.env.ACX_IDLE_REVIEW!=='1'||process.env.ACX_ASSISTANT!=='1')return denied('idle')
    try{return json(latest8(root)??null)}catch{return json(null)}
   }
   if(url.startsWith('/v1/assistant/projects')){
    if(!owner||tls||req.method!=='GET'||req.headers['x-studio']!=='control')return denied('portfolio')
    if(url==='/v1/assistant/projects')return json({count:projects.length})
    const match=url.match(/^\/v1\/assistant\/projects\/(\d)$/)
    const i=match?Number(match[1]):-1
    if(!projects[i])return denied('portfolio')
    if(!reading.has(i))reading.set(i,queryProject(projects[i]).finally(()=>reading.delete(i)))
    const row=await reading.get(i)
    if(team.authenticate(req.headers.cookie,fingerprint)!==member||team.roleIn(member,workspaceId)!=='owner')return denied('portfolio')
    return json(row)
   }
   const review=url.match(/^\/v1\/assistant\/review\/([\w-]+)$/)
   if(review){
    if(!owner||tls||!tools||!supervisor.log||req.method!=='POST'||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('review')
    const slug=review[1]
    const st=JSON.parse(read(safe(root,['.sdlc',slug,'state.json'])))
    if(!st.history?.some((h:any)=>h.review))return json([])
    if(!(await tools.run('status')).ok)return json({error:'Git 상태 확인 필요'},409)
    for(const h of st.history)for(const v of h.votes||[])if(v.callId){
     if(!/^[a-zA-Z0-9_-]{1,120}$/.test(v.callId))return denied('review')
     safe(root,['.sdlc',slug,'run','calls',v.callId+'.json'])
    }
    safe(root,['.sdlc',slug,'01-analysis.md'])
    const rows=runnerApi.cross.summary(root,slug,st)
     if(req.headers['x-evidence']==='1'){
      if(team.authenticate(req.headers.cookie,fingerprint)!==member)return denied('review')
      let trace=null
      try{trace=JSON.parse(read(safe(root,['.sdlc',slug,'trace.json'])))}catch{}
      if(team.authenticate(req.headers.cookie,fingerprint)!==member)return denied('review')
      return json({rows,check:reviewEvidence(st,trace,rows)})
     }
     return json(rows)
   }
   const history=url.match(/^\/v1\/assistant\/history\/([\w-]+)$/)
   if(history&&req.method==='GET'){
    if(!owner||tls||!supervisor.log||req.headers['x-studio']!=='control')return denied('history')
    const period=new URL(req.url!,origin).searchParams
    const recap=supervisor.log.recap(history[1],Number(period.get('from')),Number(period.get('to')))
    return json({...supervisor.log.timeline(history[1]),recap,jobs:jobHistory(root,history[1])})
   }
   if(url==='/v1/team'){
    if(req.method==='GET'){
     const view=team.view(member)
     return json({...view,role,members:view.members.map(m=>({...m,role:m.projects[workspaceId]??m.role}))})
    }
    if(!owner||req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('team')
    let text=''
    req.setEncoding('utf8')
    for await(const chunk of req){text+=chunk;if(text.length>1024)return json({error:'요청 한도 초과'},413)}
    const body=JSON.parse(text)
    if(req.method==='POST'){
     const ticket=team.invite(body.name,'viewer',{projects:{[workspaceId]:body.role??''}})
     if(!ticket)return json({error:'이름, 역할, 인원 한도를 확인하세요.'},400)
     team.audit(member,'invite','ok')
     return json({ticket,origin:remote?.origin})
    }
    if(req.method==='PATCH'){
     if(!body.role||!team.grant(body.id,workspaceId,body.role))return json({error:'역할 변경 실패'},400)
     team.audit(member,'grant:'+body.role,'ok')
     return json({ok:true})
    }
    if(req.method==='DELETE'){
     if(!team.revoke(body.id))return json({error:'세션 없음'},404)
     team.audit(member,'revoke','ok')
     return json({ok:true})
    }
    return json({error:'Method'},405)
   }
   if(url==='/v1/capabilities'&&req.method==='GET')return json({...(owner&&process.env.ACX_ASSISTANT==='1'?{assistant:true,analysis:!tls&&analysisAccess(),workspaceId,integration:!!tools&&process.env.ACX_TRUSTED_INTEGRATION==='1'}:{}),role,enabled:enabled&&role!=='viewer',editor:owner&&editor,devTools:owner&&!!tools})
   if(url==='/v1/dev-tools'){
    // Owner-only, local opt-in: the request names one fixed action and never a command.
    if(!owner||!tools)return denied('dev-tools')
    if(req.method!=='POST')return json({error:'Method'},405)
    if(req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('dev-tools')
    let text=''
    req.setEncoding('utf8')
    for await(const chunk of req){text+=chunk;if(text.length>256)return json({error:'요청 한도 초과'},413)}
    let action:unknown
    try{action=JSON.parse(text)?.action}catch{}
    if(typeof action!=='string'||!['status','diff','test','diagnostics','help'].includes(action))return json({error:'지원하지 않는 작업입니다.'},400)
    try{
     const result=await tools.run(action)
     team.audit(member,'dev-tools:'+action,result.ok?'ok':'error')
     return json(result)
    }catch(e:any){
     team.audit(member,'dev-tools:'+action,'error')
     return json({error:e?.code==='busy'?'다른 개발 도구 작업이 실행 중입니다.':'개발 도구를 사용할 수 없습니다.'},409)
    }
   }
   if(url==='/v1/editor'){
    if(!owner||!editor)return denied('editor')
    const write=req.method==='PUT'
    try{
     if(req.method==='GET')return json(editorFiles(root))
     if(!write&&req.method!=='POST')return json({error:'Method'},405)
     if(req.headers.origin!==origin||req.headers['x-studio']!=='control')return denied('editor')
     let body=''
     req.setEncoding('utf8')
     for await(const chunk of req){body+=chunk;if(body.length>1600000)return json({error:'요청 한도 초과'},413)}
     const doc=edit(root,JSON.parse(body),write)
     team.audit(member,write?'save':'open','ok')
     return json(doc)
    }catch{
     team.audit(member,write?'save':'open','error')
     return json({error:'대상 파일, 크기, 권한 또는 변경 충돌을 확인하세요.'},409)
    }
   }
   if(enabled&&req.method==='POST'&&url==='/v1/runs'&&req.headers.origin===origin&&req.headers['x-studio']==='control'){
    let body=''
    req.setEncoding('utf8')
    for await(const chunk of req){body+=chunk;if(body.length>16384)return json({error:'요청 한도 초과'},413)}
    const {slug,request}=JSON.parse(body)
    if(!team.allowed(member,'create',workspaceId))return denied('create')
    try{
     const result=supervisor.create(slug,request)
     team.audit(member,'create','ok')
     return json(result)
    }catch{team.audit(member,'create','error');return json({error:'Git 루트·작업 ID 중복·변경 사항을 확인하세요.'},409)}
   }
   const command=url.match(/^\/v1\/(control|evidence)\/([\w.-]+)$/)
   if(command&&slugPattern.test(command[2])){
    const slug=command[2]
    const docs=()=>{
     const result:Record<string,string>={}
     for(const [key,name] of Object.entries(artifacts)){
      if(key==='state'||fs.existsSync(path.join(root,'.sdlc',slug,name)))result[key]=read(safe(root,['.sdlc',slug,name]))
     }
     return result
    }
    if(req.method==='GET'){
     if(command[1]==='evidence')return json({versions:[{...docs(),id:'current',at:new Date().toISOString()},...supervisor.versions(slug)]})
     return json({...supervisor.view(slug,docs()),role,enabled:enabled&&role!=='viewer'})
    }
    if(enabled&&command[1]==='control'&&req.method==='POST'&&req.headers.origin===origin&&req.headers['x-studio']==='control'){
     let text=''
     req.setEncoding('utf8')
     for await(const chunk of req){text+=chunk;if(text.length>65536)return json({error:'요청 한도 초과'},413)}
     const body=JSON.parse(text)
     const action=body?.action
     const scope=JSON.stringify([workspaceId,member.id,slug])
     for(const [key,p] of previews)if(p.until<=Date.now())previews.delete(key)
     const stored=previews.get(scope)
     const prior=stored?.token===body?.token?stored:undefined
     const fingerprint=(plan:ReturnType<typeof compile>,tree=plan.level===4?identity(root):null)=>JSON.stringify([plan.hash,plan.limitVersion,tree])
     if(action==='preview'){
      if(!team.allowed(member,'bind',workspaceId))return denied('preview')
      try{
       const current=supervisor.view(slug,docs())
       if(current.token!==body.token)return json({error:'작업 변경 · 새로고침 필요'},409)
       const plan=compile(body.draft)
       const tree=plan.level===4?identity(root):null
       const digest=fingerprint(plan,tree)
       const previewId=randomUUID()
       if(!prior&&previews.size>=4096)return json({error:'미리보기 한도'},429)
       previews.set(scope,{id:previewId,token:current.token,digest,commit:tree?.head??null,until:Date.now()+600000,
        ambiguous:!!prior&&prior.token===current.token&&(prior.ambiguous||prior.digest!==digest)})
       return json({previewId,commit:tree?.head??null,hash:plan.hash,level:plan.level,units:plan.units,remaining:plan.remaining,
        host:plan.roles[current.stage]??'—',limit:plan.limits[current.stage]??0})
      }catch{return json({error:'계획의 승인 위치, 역할과 한도를 확인하세요.'},400)}
     }
     if(!['pause','resume','checkpoint','approve','verify','recovery','step','continue','bind','reconcile'].includes(action))return denied('control')
     if(!team.allowed(member,action,workspaceId))return denied(action)
     try{
      if(action==='bind'&&(prior||body.reviewed||body.previewId)){
       if(!prior||prior.until<=Date.now()||prior.token!==body.token||
        (body.reviewed||body.previewId?prior.id!==body.previewId:prior.ambiguous)||
        prior.digest!==fingerprint(compile(body.draft)))
        return json({error:'계획 또는 검토 상태가 바뀌었습니다. 다시 미리보기 하세요.'},409)
      }
      const result=await supervisor.apply(slug,body,docs,prior?.commit)
      team.audit(member,action,'ok')
      return json({...result,role})
     }catch(e:any){
      team.audit(member,action,'error')
      if(e.approvalRejected===true)return json({error:'승인 거절 · '+clean(e.message,180)},409)
      return json({error:e.code?'로컬 상태 확인 필요':clean(e.message,180)},409)
     }
    }
    return json({error:'제어 비활성'},403)
   }
   if(diagnostics&&req.method==='POST'&&url==='/v1/diagnostics'&&req.headers.origin===origin&&req.headers['x-check']==='hosts'){
    if(!owner)return denied('diagnostics')
    if(busy)return json({error:'검사 중'},409)
    busy=true
    try{return json(await Promise.all([probe('claude'),probe('codex')]))}finally{busy=false}
   }
   if(url==='/v1/health'){
    // Owner-only aggregate numbers; contains no paths, slugs, names or addresses.
    if(!owner)return denied('health')
    if(req.method!=='GET')return json({error:'Method'},405)
    return json(metrics.health())
   }
   if(req.method!=='GET')return json({error:'Read only'},405)
   if(url==='/v1/events'){
    res.setHeader('Content-Type','text/event-stream')
    res.writeHead(200)
    tracked.stream()
    const send=snapshotSink(res,req.url==='/v1/events?compact=1')
    member.streams.add(res)
    res.once('close',()=>member.streams.delete(res))
    clients.add(send)
    if(data)send(data)
    if(!stop)stop=observe(root,publish)
    res.on('close',()=>{clients.delete(send);if(!clients.size&&!proactive){stop?.();stop=undefined;data=undefined}})
    return
   }
   if(url==='/v1/runs'){return json(data??{...readSnapshot(root),freshness:"live",apiVersion:1})}
   if(url==='/v1/workspace')return json({...inspect(root),diagnostics:owner&&diagnostics,workspaceId})
   const m=url.match(/^\/v1\/runs\/([^/]+)\/(?:artifacts\/([a-z]+)|inspect)$/)
   if(m&&slugPattern.test(m[1])){
    const base=['.sdlc',m[1]]
    if(!m[2])return json(plan(root,m[1],JSON.parse(read(safe(root,[...base,'state.json'])))))
    if(Object.hasOwn(artifacts,m[2]))return json({text:read(safe(root,[...base,artifacts[m[2]]]))})
   }
  }catch{return json({error:'파일이 없거나 안전하게 읽을 수 없습니다.'},422)}
  json({error:'Not found'},404)
 }
 const server=http.createServer(handle)
 if(proactive)server.once('listening',()=>{if(!stop)stop=observe(root,publish)})
 const secure=remote?https.createServer({cert:remote.cert,key:remote.key,ca:remote.ca,
  minVersion:'TLSv1.3',requestCert:true,rejectUnauthorized:true},handle):undefined
 if(secure)secure.maxConnections=64
 server.on('close',()=>{job?.abort();secure?.closeAllConnections();secure?.close();team.dispose();stop?.();supervisor.close();tools?.close()})
 return {server,secure,ticket:team.ticket,busy:()=>!!job||active>0}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const editor=process.argv.includes('--editor')
 const dev=process.argv.includes('--dev-tools')
 if(editor&&(!process.argv.includes('--control')||process.argv.includes('--demo')))throw Error('--editor requires --control and a trusted project')
 if(dev&&!editor)throw Error('--dev-tools requires --control --editor and a trusted project')
 const {server,ticket}=studio(process.argv[2]==='--demo'?demo():process.argv[2]||process.cwd(),process.argv.includes('--diagnostics'),process.argv.includes('--control')&&process.argv[2]!=='--demo',undefined,undefined,editor,dev)
 process.on('SIGINT',()=>process.exit())
 const port=Number(process.argv.find(arg=>arg.startsWith('--port='))?.slice(7)||0)
 if(port!==0&&(!Number.isInteger(port)||port<1024||port>65535))throw Error('Invalid local port')
 server.listen(port,'127.0.0.1',()=>{
  const addr=server.address() as {port:number}
  console.log('http://127.0.0.1:'+addr.port+'/#'+ticket)
 })
}
